require('dotenv').config();
const express = require('express');
const http = require('http');
const https = require('https');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const logger = require('./logger');
const client = require('prom-client');
const bucket = require('./gcs');
const pstnService = require('./pstn');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();

let server;
let io;

const FRONTEND_URL = process.env.FRONTEND_URL || '*';

app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.socket.io", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https://storage.googleapis.com"],
      connectSrc: ["'self'", "ws:", "wss:", "https://cdn.socket.io", "https://storage.googleapis.com"],
      fontSrc: ["'self'", "https://cdn.jsdelivr.net"],
      mediaSrc: ["'self'", "https://storage.googleapis.com"],
    }
  }
}));
app.use(cors({
  origin: FRONTEND_URL,
  credentials: true
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

app.use(express.static(path.join(__dirname, 'frontend')));

const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 900000,
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
  message: { error: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api/', limiter);

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code']
});
app.use((req, res, next) => {
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => end({ method: req.method, route: req.path, status_code: res.statusCode }));
  next();
});
app.get('/metrics', async (req, res) => {
  res.set('Content-Type', client.register.contentType);
  res.end(await client.register.metrics());
});

app.get('/health', async (req, res) => {
  try {
    await dbPool.execute('SELECT 1');
    res.json({ 
      status: 'healthy', 
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      version: process.env.npm_package_version || '2.0.0',
      environment: process.env.NODE_ENV || 'development',
      pstnMode: process.env.PSTN_PROVIDER || 'mock'
    });
  } catch (err) {
    res.status(503).json({ 
      status: 'unhealthy', 
      timestamp: new Date().toISOString(),
      error: err.message 
    });
  }
});

let dbPool;
async function initDatabase() {
  dbPool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0
  });
  try {
    const conn = await dbPool.getConnection();
    logger.info('MySQL connected');
    conn.release();
  } catch (err) {
    logger.error('MySQL connection failed', { error: err.message });
    throw err;
  }
}

function authorizeRole(requiredRole) {
  return (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Missing token' });
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (requiredRole && decoded.role !== requiredRole) {
        return res.status(403).json({ error: 'Access denied' });
      }
      req.user = decoded;
      next();
    } catch (err) {
      logger.warn('Invalid token', { error: err.message });
      res.status(401).json({ error: 'Invalid token' });
    }
  };
}

const optionalAuth = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) {
    try {
      req.user = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      logger.warn('Invalid optional token', { error: err.message });
    }
  }
  next();
};

async function verifyGroupMembership(userId, groupId) {
  const [rows] = await dbPool.execute(
    'SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?',
    [groupId, userId]
  );
  return rows.length > 0;
}

async function verifyConversationParticipant(userId, conversationId) {
  const [rows] = await dbPool.execute(
    'SELECT 1 FROM conversations WHERE id = ? AND (user1_id = ? OR user2_id = ?)',
    [conversationId, userId, userId]
  );
  return rows.length > 0;
}

app.post('/api/register', async (req, res) => {
  try {
    const { username, password, language = 'en' } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }
    if (username.length < 3 || password.length < 6) {
      return res.status(400).json({ error: 'Username min 3 chars, password min 6 chars' });
    }
    const hashed = await bcrypt.hash(password, 12);
    const [result] = await dbPool.execute(
      'INSERT INTO users (username, password, role, language) VALUES (?, ?, "user", ?)',
      [username, hashed, language]
    );
    logger.info('User registered', { username, id: result.insertId });
    res.status(201).json({ message: 'User registered', userId: result.insertId });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Username already exists' });
    }
    logger.error('Registration error', { error: err.message });
    res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }
    const [rows] = await dbPool.execute('SELECT * FROM users WHERE username = ?', [username]);
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const user = rows[0];
    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const token = jwt.sign(
      { userId: user.id, username: user.username, role: user.role, language: user.language },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '1h' }
    );
    await dbPool.execute('UPDATE users SET is_online = TRUE, last_seen = NOW() WHERE id = ?', [user.id]);
    logger.info('User logged in', { username: user.username, userId: user.id });
    res.json({ token, user: { id: user.id, username: user.username, role: user.role, language: user.language } });
  } catch (err) {
    logger.error('Login error', { error: err.message });
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/logout', authorizeRole(), async (req, res) => {
  try {
    await dbPool.execute('UPDATE users SET is_online = FALSE, last_seen = NOW() WHERE id = ?', [req.user.userId]);
    res.json({ message: 'Logged out' });
  } catch (err) {
    logger.error('Logout error', { error: err.message });
    res.status(500).json({ error: 'Logout failed' });
  }
});

app.post('/api/keys/bundle', authorizeRole(), async (req, res) => {
  try {
    const { identityKey, signedPreKey, signedPreKeySignature, signedPreKeyId } = req.body;
    if (!identityKey || !signedPreKey || !signedPreKeySignature || !signedPreKeyId) {
      return res.status(400).json({ error: 'Missing key bundle parameters' });
    }
    await dbPool.execute(
      `INSERT INTO key_bundles (user_id, identity_key_public, signed_prekey_public, signed_prekey_signature, signed_prekey_id)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         identity_key_public = VALUES(identity_key_public),
         signed_prekey_public = VALUES(signed_prekey_public),
         signed_prekey_signature = VALUES(signed_prekey_signature),
         signed_prekey_id = VALUES(signed_prekey_id),
         updated_at = NOW()`,
      [req.user.userId, identityKey, signedPreKey, signedPreKeySignature, signedPreKeyId]
    );
    res.json({ message: 'Key bundle stored' });
  } catch (err) {
    logger.error('Store key bundle error', { error: err.message });
    res.status(500).json({ error: 'Failed to store key bundle' });
  }
});

app.get('/api/keys/bundle/:userId', authorizeRole(), async (req, res) => {
  try {
    const targetUserId = parseInt(req.params.userId);
    const [rows] = await dbPool.execute(
      'SELECT identity_key_public, signed_prekey_public, signed_prekey_signature, signed_prekey_id FROM key_bundles WHERE user_id = ?',
      [targetUserId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Key bundle not found' });
    }
    res.json(rows[0]);
  } catch (err) {
    logger.error('Get key bundle error', { error: err.message });
    res.status(500).json({ error: 'Failed to get key bundle' });
  }
});

app.post('/api/keys/prekeys', authorizeRole(), async (req, res) => {
  try {
    const { prekeys } = req.body;
    if (!Array.isArray(prekeys) || prekeys.length === 0) {
      return res.status(400).json({ error: 'Prekeys array required' });
    }
    for (const pk of prekeys) {
      await dbPool.execute(
        'INSERT IGNORE INTO prekeys (user_id, prekey_id, prekey_public) VALUES (?, ?, ?)',
        [req.user.userId, pk.id, pk.publicKey]
      );
    }
    res.json({ message: 'Prekeys stored', count: prekeys.length });
  } catch (err) {
    logger.error('Store prekeys error', { error: err.message });
    res.status(500).json({ error: 'Failed to store prekeys' });
  }
});

app.get('/api/keys/prekey/:userId', authorizeRole(), async (req, res) => {
  try {
    const targetUserId = parseInt(req.params.userId);
    const [rows] = await dbPool.execute(
      'SELECT prekey_id, prekey_public FROM prekeys WHERE user_id = ? AND used = FALSE LIMIT 1',
      [targetUserId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'No available prekeys' });
    }
    await dbPool.execute('UPDATE prekeys SET used = TRUE WHERE user_id = ? AND prekey_id = ?', [targetUserId, rows[0].prekey_id]);
    res.json({ prekeyId: rows[0].prekey_id, publicKey: rows[0].prekey_public });
  } catch (err) {
    logger.error('Get prekey error', { error: err.message });
    res.status(500).json({ error: 'Failed to get prekey' });
  }
});

app.post('/api/conversations', authorizeRole(), async (req, res) => {
  try {
    const { recipientId } = req.body;
    if (!recipientId) return res.status(400).json({ error: 'Recipient ID required' });
    if (recipientId === req.user.userId) return res.status(400).json({ error: 'Cannot create conversation with yourself' });
    
    const [existing] = await dbPool.execute(
      'SELECT id FROM conversations WHERE (user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?)',
      [req.user.userId, recipientId, recipientId, req.user.userId]
    );
    if (existing.length > 0) {
      return res.json({ conversationId: existing[0].id, exists: true });
    }
    
    const [result] = await dbPool.execute(
      'INSERT INTO conversations (user1_id, user2_id) VALUES (?, ?)',
      [req.user.userId, recipientId]
    );
    res.status(201).json({ conversationId: result.insertId, exists: false });
  } catch (err) {
    logger.error('Create conversation error', { error: err.message });
    res.status(500).json({ error: 'Failed to create conversation' });
  }
});

app.get('/api/conversations', authorizeRole(), async (req, res) => {
  try {
    const [rows] = await dbPool.execute(
      `SELECT c.id, 
        CASE WHEN c.user1_id = ? THEN c.user2_id ELSE c.user1_id END as other_user_id,
        u.username, u.avatar_url, u.is_online, u.last_seen
       FROM conversations c
       JOIN users u ON u.id = CASE WHEN c.user1_id = ? THEN c.user2_id ELSE c.user1_id END
       WHERE c.user1_id = ? OR c.user2_id = ?
       ORDER BY c.updated_at DESC`,
      [req.user.userId, req.user.userId, req.user.userId, req.user.userId]
    );
    res.json(rows);
  } catch (err) {
    logger.error('Load conversations error', { error: err.message });
    res.status(500).json({ error: 'Error loading conversations' });
  }
});

app.get('/api/conversations/:id/messages', authorizeRole(), async (req, res) => {
  try {
    const conversationId = parseInt(req.params.id);
    const isParticipant = await verifyConversationParticipant(req.user.userId, conversationId);
    if (!isParticipant) {
      return res.status(403).json({ error: 'Not a participant in this conversation' });
    }
    
    const [rows] = await dbPool.execute(
      `SELECT m.*, u.username FROM messages m
       JOIN users u ON m.sender_id = u.id
       WHERE m.conversation_id = ?
       ORDER BY m.timestamp DESC LIMIT 100`,
      [conversationId]
    );
    res.json(rows.reverse());
  } catch (err) {
    logger.error('Load messages error', { error: err.message });
    res.status(500).json({ error: 'Error loading messages' });
  }
});

app.post('/api/conversations/:id/messages', authorizeRole(), async (req, res) => {
  try {
    const conversationId = parseInt(req.params.id);
    const { ciphertext, messageType = 'text', senderKeyId, recipientKeyId, metadata } = req.body;
    
    if (!ciphertext) return res.status(400).json({ error: 'Ciphertext required' });
    
    const isParticipant = await verifyConversationParticipant(req.user.userId, conversationId);
    if (!isParticipant) {
      return res.status(403).json({ error: 'Not a participant in this conversation' });
    }
    
    const [conv] = await dbPool.execute(
      'SELECT user1_id, user2_id FROM conversations WHERE id = ?',
      [conversationId]
    );
    const recipientId = conv[0].user1_id === req.user.userId ? conv[0].user2_id : conv[0].user1_id;
    
    const [result] = await dbPool.execute(
      `INSERT INTO messages (conversation_id, sender_id, recipient_id, ciphertext, message_type, sender_key_id, recipient_key_id, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [conversationId, req.user.userId, recipientId, ciphertext, messageType, senderKeyId, recipientKeyId, JSON.stringify(metadata || {})]
    );
    
    await dbPool.execute('UPDATE conversations SET updated_at = NOW() WHERE id = ?', [conversationId]);
    
    const messageData = {
      id: result.insertId,
      conversationId,
      senderId: req.user.userId,
      recipientId,
      ciphertext,
      messageType,
      senderKeyId,
      recipientKeyId,
      metadata: metadata || {},
      timestamp: new Date()
    };
    
    const recipientSocketId = userSockets.get(recipientId);
    if (recipientSocketId) {
      io.to(recipientSocketId).emit('message', messageData);
    }
    
    const senderSocketId = userSockets.get(req.user.userId);
    if (senderSocketId) {
      io.to(senderSocketId).emit('message', messageData);
    }
    
    res.status(201).json({ messageId: result.insertId });
  } catch (err) {
    logger.error('Send message error', { error: err.message });
    res.status(500).json({ error: 'Failed to send message' });
  }
});

app.get('/api/groups', authorizeRole(), async (req, res) => {
  try {
    const [rows] = await dbPool.execute(
      `SELECT g.*, gm.role as user_role FROM \`groups\` g
       JOIN group_members gm ON g.id = gm.group_id
       WHERE gm.user_id = ?`,
      [req.user.userId]
    );
    res.json(rows);
  } catch (err) {
    logger.error('Load groups error', { error: err.message });
    res.status(500).json({ error: 'Error loading groups' });
  }
});

app.post('/api/groups', authorizeRole(), async (req, res) => {
  try {
    const { name, description, is_private = false } = req.body;
    if (!name) return res.status(400).json({ error: 'Group name required' });
    const [result] = await dbPool.execute(
      'INSERT INTO \`groups\` (name, description, is_private, creator_id) VALUES (?, ?, ?, ?)',
      [name, description, is_private, req.user.userId]
    );
    await dbPool.execute(
      'INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, "admin")',
      [result.insertId, req.user.userId]
    );
    logger.info('Group created', { groupId: result.insertId, creatorId: req.user.userId });
    res.status(201).json({ id: result.insertId, name, description, is_private });
  } catch (err) {
    logger.error('Create group error', { error: err.message });
    res.status(500).json({ error: 'Create group failed' });
  }
});

app.get('/api/groups/:id', authorizeRole(), async (req, res) => {
  try {
    const isMember = await verifyGroupMembership(req.user.userId, req.params.id);
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });
    
    const [rows] = await dbPool.execute('SELECT * FROM \`groups\` WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Group not found' });
    res.json(rows[0]);
  } catch (err) {
    logger.error('Get group error', { error: err.message });
    res.status(500).json({ error: 'Error loading group' });
  }
});

app.post('/api/groups/:id/members', authorizeRole(), async (req, res) => {
  try {
    const groupId = req.params.id;
    const isMember = await verifyGroupMembership(req.user.userId, groupId);
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });
    
    const [memberRole] = await dbPool.execute(
      'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, req.user.userId]
    );
    if (memberRole[0]?.role !== 'admin') {
      return res.status(403).json({ error: 'Only admins can add members' });
    }
    
    const { user_id, role = 'member' } = req.body;
    if (!user_id) return res.status(400).json({ error: 'User ID required' });
    if (role === 'admin') return res.status(400).json({ error: 'Cannot add admin directly' });
    
    await dbPool.execute(
      'INSERT IGNORE INTO group_members (group_id, user_id, role) VALUES (?, ?, ?)',
      [groupId, user_id, role]
    );
    logger.info('Group member added', { groupId, userId: user_id, role });
    res.json({ message: 'Member added' });
  } catch (err) {
    logger.error('Add group member error', { error: err.message });
    res.status(500).json({ error: 'Add member failed' });
  }
});

app.delete('/api/groups/:id/members/:userId', authorizeRole(), async (req, res) => {
  try {
    const groupId = req.params.id;
    const isMember = await verifyGroupMembership(req.user.userId, groupId);
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });
    
    const [memberRole] = await dbPool.execute(
      'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, req.user.userId]
    );
    const targetRole = await dbPool.execute(
      'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, req.params.userId]
    );
    
    if (memberRole[0]?.role !== 'admin' && req.user.userId !== parseInt(req.params.userId)) {
      return res.status(403).json({ error: 'Only admins can remove other members' });
    }
    if (targetRole[0]?.role === 'admin' && memberRole[0]?.role !== 'admin') {
      return res.status(403).json({ error: 'Cannot remove admin' });
    }
    
    await dbPool.execute(
      'DELETE FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, req.params.userId]
    );
    logger.info('Group member removed', { groupId, userId: req.params.userId });
    res.json({ message: 'Member removed' });
  } catch (err) {
    logger.error('Remove group member error', { error: err.message });
    res.status(500).json({ error: 'Remove member failed' });
  }
});

app.post('/api/groups/:id/keys', authorizeRole(), async (req, res) => {
  try {
    const groupId = req.params.id;
    const isMember = await verifyGroupMembership(req.user.userId, groupId);
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });
    
    const { senderKey, signature } = req.body;
    if (!senderKey || !signature) return res.status(400).json({ error: 'Sender key and signature required' });
    
    await dbPool.execute(
      `INSERT INTO group_key_bundles (group_id, user_id, sender_key, signature)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE sender_key = VALUES(sender_key), signature = VALUES(signature)`,
      [groupId, req.user.userId, senderKey, signature]
    );
    res.json({ message: 'Group sender key stored' });
  } catch (err) {
    logger.error('Store group key error', { error: err.message });
    res.status(500).json({ error: 'Failed to store group key' });
  }
});

app.get('/api/groups/:id/keys', authorizeRole(), async (req, res) => {
  try {
    const groupId = req.params.id;
    const isMember = await verifyGroupMembership(req.user.userId, groupId);
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });
    
    const [rows] = await dbPool.execute(
      'SELECT user_id, sender_key, signature FROM group_key_bundles WHERE group_id = ?',
      [groupId]
    );
    res.json(rows);
  } catch (err) {
    logger.error('Get group keys error', { error: err.message });
    res.status(500).json({ error: 'Failed to get group keys' });
  }
});

app.get('/api/groups/:id/messages', authorizeRole(), async (req, res) => {
  try {
    const groupId = req.params.id;
    const isMember = await verifyGroupMembership(req.user.userId, groupId);
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });
    
    const [rows] = await dbPool.execute(
      `SELECT gm.*, u.username FROM group_messages gm
       JOIN users u ON gm.sender_id = u.id
       WHERE gm.group_id = ?
       ORDER BY gm.timestamp DESC LIMIT 100`,
      [groupId]
    );
    res.json(rows.reverse());
  } catch (err) {
    logger.error('Load group messages error', { error: err.message });
    res.status(500).json({ error: 'Error loading group messages' });
  }
});

app.post('/api/groups/:id/messages', authorizeRole(), async (req, res) => {
  try {
    const groupId = req.params.id;
    const isMember = await verifyGroupMembership(req.user.userId, groupId);
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });
    
    const { ciphertext, messageType = 'text', senderKeyId, metadata } = req.body;
    if (!ciphertext) return res.status(400).json({ error: 'Ciphertext required' });
    
    const [result] = await dbPool.execute(
      `INSERT INTO group_messages (group_id, sender_id, ciphertext, message_type, sender_key_id, metadata)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [groupId, req.user.userId, ciphertext, messageType, senderKeyId, JSON.stringify(metadata || {})]
    );
    
    const messageData = {
      id: result.insertId,
      groupId,
      senderId: req.user.userId,
      ciphertext,
      messageType,
      senderKeyId,
      metadata: metadata || {},
      timestamp: new Date()
    };
    
    io.to(`group_${groupId}`).emit('group_message', messageData);
    res.status(201).json({ messageId: result.insertId });
  } catch (err) {
    logger.error('Send group message error', { error: err.message });
    res.status(500).json({ error: 'Failed to send group message' });
  }
});

app.get('/api/stickers', async (req, res) => {
  try {
    const [rows] = await dbPool.execute('SELECT * FROM stickers WHERE is_active = true');
    res.json(rows);
  } catch (err) {
    logger.error('Load stickers error', { error: err.message });
    res.status(500).json({ error: 'Error loading stickers' });
  }
});

app.post('/api/stickers', authorizeRole('admin'), upload.single('image'), async (req, res) => {
  try {
    const { name, pack, keywords } = req.body;
    if (!req.file) return res.status(400).json({ error: 'Image required' });
    const blob = bucket.file(`stickers/${Date.now()}${path.extname(req.file.originalname)}`);
    const stream = blob.createWriteStream({ resumable: false, contentType: req.file.mimetype });
    stream.on('finish', async () => {
      const publicUrl = `https://storage.googleapis.com/${bucket.name}/${blob.name}`;
      await dbPool.execute(
        'INSERT INTO stickers (name, pack, image_url, keywords) VALUES (?, ?, ?, ?)',
        [name, pack, publicUrl, keywords]
      );
      logger.info('Sticker created', { name, pack });
      res.status(201).json({ message: 'Sticker created', url: publicUrl });
    });
    stream.end(req.file.buffer);
  } catch (err) {
    logger.error('Create sticker error', { error: err.message });
    res.status(500).json({ error: 'Create sticker failed' });
  }
});

app.get('/api/users/me', authorizeRole(), async (req, res) => {
  try {
    const [rows] = await dbPool.execute(
      'SELECT id, username, role, language, avatar_url, created_at FROM users WHERE id = ?',
      [req.user.userId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (err) {
    logger.error('Get user error', { error: err.message });
    res.status(500).json({ error: 'Error loading user' });
  }
});

app.put('/api/users/me', authorizeRole(), async (req, res) => {
  try {
    const { language, password, avatar_url } = req.body;
    if (language) {
      await dbPool.execute('UPDATE users SET language = ? WHERE id = ?', [language, req.user.userId]);
    }
    if (password) {
      if (password.length < 6) return res.status(400).json({ error: 'Password min 6 chars' });
      const hashed = await bcrypt.hash(password, 12);
      await dbPool.execute('UPDATE users SET password = ? WHERE id = ?', [hashed, req.user.userId]);
    }
    if (avatar_url) {
      await dbPool.execute('UPDATE users SET avatar_url = ? WHERE id = ?', [avatar_url, req.user.userId]);
    }
    res.json({ message: 'Profile updated' });
  } catch (err) {
    logger.error('Update user error', { error: err.message });
    res.status(500).json({ error: 'Update failed' });
  }
});

app.get('/api/users/search', authorizeRole(), async (req, res) => {
  try {
    const { q } = req.query;
    if (!q || q.length < 2) return res.json([]);
    const [rows] = await dbPool.execute(
      'SELECT id, username, avatar_url, is_online FROM users WHERE username LIKE ? AND id != ? LIMIT 20',
      [`%${q}%`, req.user.userId]
    );
    res.json(rows);
  } catch (err) {
    logger.error('Search users error', { error: err.message });
    res.status(500).json({ error: 'Search failed' });
  }
});

const upload = multer({ 
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, '/tmp/uploads'),
    filename: (req, file, cb) => cb(null, `${Date.now()}-${file.originalname}`)
  }), 
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['image/', 'video/', 'audio/', 'application/pdf', 'text/'];
    const isAllowed = allowedTypes.some(type => file.mimetype.startsWith(type));
    cb(null, isAllowed);
  }
});

app.post('/api/upload-file', authorizeRole(), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { encryptedKey, iv } = req.body;
    if (!encryptedKey || !iv) return res.status(400).json({ error: 'Encrypted key and IV required for E2EE' });
    
    const ext = path.extname(req.file.originalname);
    const blob = bucket.file(`files/${req.user.userId}/${Date.now()}${ext}`);
    const stream = blob.createWriteStream({ resumable: false, contentType: req.file.mimetype });
    stream.on('finish', async () => {
      const publicUrl = `https://storage.googleapis.com/${bucket.name}/${blob.name}`;
      await dbPool.execute(
        'INSERT INTO files (user_id, file_url, encrypted_key, iv, file_name, file_type, file_size) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [req.user.userId, publicUrl, encryptedKey, iv, req.file.originalname, req.file.mimetype, req.file.size]
      );
      logger.info('File uploaded', { userId: req.user.userId, url: publicUrl });
      res.json({ url: publicUrl, name: req.file.originalname, type: req.file.mimetype, size: req.file.size });
    });
    stream.on('error', (err) => {
      logger.error('File upload stream error', { error: err.message });
      res.status(500).json({ error: 'Upload failed' });
    });
    const fs = require('fs');
    fs.createReadStream(req.file.path).pipe(stream);
  } catch (err) {
    logger.error('File upload error', { error: err.message });
    res.status(500).json({ error: 'Upload failed' });
  }
});

app.post('/api/upload-voice', authorizeRole(), upload.single('voice'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { encryptedKey, iv, duration } = req.body;
    if (!encryptedKey || !iv) return res.status(400).json({ error: 'Encrypted key and IV required for E2EE' });
    
    const blob = bucket.file(`voice/${req.user.userId}/${Date.now()}.webm`);
    const stream = blob.createWriteStream({ resumable: false, contentType: req.file.mimetype });
    stream.on('finish', async () => {
      const publicUrl = `https://storage.googleapis.com/${bucket.name}/${blob.name}`;
      await dbPool.execute(
        'INSERT INTO voices (user_id, file_url, encrypted_key, iv, duration) VALUES (?, ?, ?, ?, ?)',
        [req.user.userId, publicUrl, encryptedKey, iv, duration || 0]
      );
      logger.info('Voice uploaded', { userId: req.user.userId, url: publicUrl });
      res.json({ url: publicUrl });
    });
    stream.on('error', (err) => {
      logger.error('Voice upload stream error', { error: err.message });
      res.status(500).json({ error: 'Upload failed' });
    });
    const fs = require('fs');
    fs.createReadStream(req.file.path).pipe(stream);
  } catch (err) {
    logger.error('Voice upload error', { error: err.message });
    res.status(500).json({ error: 'Upload failed' });
  }
});

app.get('/api/admin/users', authorizeRole('admin'), async (req, res) => {
  try {
    const [rows] = await dbPool.execute('SELECT id, username, role, language, created_at FROM users');
    res.json(rows);
  } catch (err) {
    logger.error('Admin load users error', { error: err.message });
    res.status(500).json({ error: 'Error loading users' });
  }
});

app.delete('/api/admin/users/:id', authorizeRole('admin'), async (req, res) => {
  try {
    const [result] = await dbPool.execute('DELETE FROM users WHERE id = ?', [req.params.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'User not found' });
    logger.info('Admin deleted user', { userId: req.params.id, adminId: req.user.userId });
    res.json({ message: 'User deleted' });
  } catch (err) {
    logger.error('Admin delete user error', { error: err.message });
    res.status(500).json({ error: 'Delete failed' });
  }
});

app.get('/api/admin/conversations', authorizeRole('admin'), async (req, res) => {
  try {
    const [rows] = await dbPool.execute(
      `SELECT c.id, u1.username as user1, u2.username as user2, c.created_at
       FROM conversations c
       JOIN users u1 ON c.user1_id = u1.id
       JOIN users u2 ON c.user2_id = u2.id`
    );
    res.json(rows);
  } catch (err) {
    logger.error('Admin load conversations error', { error: err.message });
    res.status(500).json({ error: 'Error loading conversations' });
  }
});

app.get('/api/admin/groups', authorizeRole('admin'), async (req, res) => {
  try {
    const [rows] = await dbPool.execute(
      `SELECT g.*, u.username as creator_name FROM \`groups\` g JOIN users u ON g.creator_id = u.id`
    );
    res.json(rows);
  } catch (err) {
    logger.error('Admin load groups error', { error: err.message });
    res.status(500).json({ error: 'Error loading groups' });
  }
});

app.delete('/api/admin/groups/:id', authorizeRole('admin'), async (req, res) => {
  try {
    const [result] = await dbPool.execute('DELETE FROM \`groups\` WHERE id = ?', [req.params.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Group not found' });
    logger.info('Admin deleted group', { groupId: req.params.id, adminId: req.user.userId });
    res.json({ message: 'Group deleted' });
  } catch (err) {
    logger.error('Admin delete group error', { error: err.message });
    res.status(500).json({ error: 'Delete failed' });
  }
});

app.post('/api/admin/users/:id/promote', authorizeRole('admin'), async (req, res) => {
  try {
    await dbPool.execute('UPDATE users SET role = "admin" WHERE id = ?', [req.params.id]);
    res.json({ message: 'User promoted to admin' });
  } catch (err) {
    logger.error('Promote user error', { error: err.message });
    res.status(500).json({ error: 'Promote failed' });
  }
});

app.post('/api/werun/steps', authorizeRole(), async (req, res) => {
  try {
    const { date, steps, distance, calories } = req.body;
    const d = date || new Date().toISOString().split('T')[0];
    await dbPool.execute(
      `INSERT INTO user_steps (user_id, date, steps, distance, calories) 
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE steps = ?, distance = ?, calories = ?, updated_at = CURRENT_TIMESTAMP`,
      [req.user.userId, d, steps || 0, distance || 0, calories || 0, steps || 0, distance || 0, calories || 0]
    );
    res.json({ message: 'Steps synced' });
  } catch (err) {
    logger.error('Sync steps error', { error: err.message });
    res.status(500).json({ error: 'Sync failed' });
  }
});

app.get('/api/werun/stats', authorizeRole(), async (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().split('T')[0];
    
    const [todayRows] = await dbPool.execute(
      'SELECT steps FROM user_steps WHERE user_id = ? AND date = ?',
      [req.user.userId, today]
    );
    const [weekRows] = await dbPool.execute(
      'SELECT SUM(steps) as total FROM user_steps WHERE user_id = ? AND date >= ?',
      [req.user.userId, weekAgo]
    );
    const [rankRows] = await dbPool.execute(
      `SELECT COUNT(*) + 1 as rank FROM (
        SELECT user_id, SUM(steps) as total FROM user_steps WHERE date >= ? GROUP BY user_id
      ) t WHERE total > (SELECT SUM(steps) FROM user_steps WHERE user_id = ? AND date >= ?)`,
      [weekAgo, req.user.userId, weekAgo]
    );
    
    res.json({
      todaySteps: todayRows[0]?.steps || 0,
      weeklySteps: weekRows[0]?.total || 0,
      rank: rankRows[0]?.rank || 1
    });
  } catch (err) {
    logger.error('WeRun stats error', { error: err.message });
    res.status(500).json({ error: 'Stats failed' });
  }
});

app.get('/api/werun/challenges', authorizeRole(), async (req, res) => {
  try {
    const [rows] = await dbPool.execute(
      `SELECT c.*, cp.total_steps, cp.rank FROM werun_challenges c
       LEFT JOIN challenge_participants cp ON c.id = cp.challenge_id AND cp.user_id = ?
       WHERE c.is_active = true AND c.end_date >= CURDATE()`,
      [req.user.userId]
    );
    res.json(rows);
  } catch (err) {
    logger.error('Load challenges error', { error: err.message });
    res.status(500).json({ error: 'Error loading challenges' });
  }
});

app.post('/api/werun/challenges/:id/join', authorizeRole(), async (req, res) => {
  try {
    await dbPool.execute(
      'INSERT IGNORE INTO challenge_participants (challenge_id, user_id) VALUES (?, ?)',
      [req.params.id, req.user.userId]
    );
    res.json({ message: 'Joined challenge' });
  } catch (err) {
    logger.error('Join challenge error', { error: err.message });
    res.status(500).json({ error: 'Join failed' });
  }
});

app.get('/api/pstn/balance', authorizeRole(), async (req, res) => {
  try {
    const [rows] = await dbPool.execute('SELECT balance, currency FROM user_balances WHERE user_id = ?', [req.user.userId]);
    const balance = rows[0] || { balance: 0, currency: 'USD' };
    
    const [transactions] = await dbPool.execute(
      'SELECT * FROM payment_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
      [req.user.userId]
    );
    
    res.json({ ...balance, transactions });
  } catch (err) {
    logger.error('PSTN balance error', { error: err.message });
    res.status(500).json({ error: 'Error loading balance' });
  }
});

app.get('/api/pstn/calls', authorizeRole(), async (req, res) => {
  try {
    const [rows] = await dbPool.execute(
      'SELECT * FROM pstn_calls WHERE user_id = ? ORDER BY started_at DESC LIMIT 50',
      [req.user.userId]
    );
    res.json(rows);
  } catch (err) {
    logger.error('PSTN calls list error', { error: err.message });
    res.status(500).json({ error: 'Error loading calls' });
  }
});

app.post('/api/pstn/call', authorizeRole(), async (req, res) => {
  try {
    const { to_number, from_number, record = false } = req.body;
    if (!to_number) return res.status(400).json({ error: 'Destination number required' });

    const [balanceRows] = await dbPool.execute('SELECT balance FROM user_balances WHERE user_id = ?', [req.user.userId]);
    const balance = balanceRows[0]?.balance || 0;
    const estimatedCost = await pstnService.getPricing(to_number);
    
    if (balance < estimatedCost) {
      return res.status(402).json({ error: 'Insufficient balance', required: estimatedCost, available: balance });
    }

    const isMock = (process.env.PSTN_PROVIDER || 'mock') === 'mock';
    const webhookBase = process.env.PSTN_WEBHOOK_BASE_URL || `https://${req.get('host')}`;
    const webhookUrl = isMock 
      ? `${webhookBase}/api/pstn/mock/webhook/voice`
      : `${webhookBase}/api/pstn/webhook/voice`;
    
    const result = await pstnService.makeCall({
      from: from_number || process.env.PSTN_DEFAULT_FROM_NUMBER,
      to: to_number,
      userId: req.user.userId,
      webhookUrl,
      record
    });

    await dbPool.execute(
      `INSERT INTO pstn_calls (user_id, from_number, to_number, direction, status, provider, provider_call_sid) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.user.userId, from_number || process.env.PSTN_DEFAULT_FROM_NUMBER, to_number, 'outbound', 'initiated', process.env.PSTN_PROVIDER || 'mock', result.callSid]
    );

    logger.info('PSTN call initiated', { userId: req.user.userId, callSid: result.callSid, to: to_number, mode: isMock ? 'mock' : 'production' });
    res.json({ callSid: result.callSid, status: result.status, estimatedCost, mode: isMock ? 'mock' : 'production' });
  } catch (err) {
    logger.error('PSTN call error', { error: err.message });
    res.status(500).json({ error: 'Call failed', details: err.message });
  }
});

app.post('/api/pstn/hangup', authorizeRole(), async (req, res) => {
  try {
    const { call_sid } = req.body;
    if (!call_sid) return res.status(400).json({ error: 'Call SID required' });

    await pstnService.hangupCall(call_sid);
    await dbPool.execute('UPDATE pstn_calls SET status = "completed", ended_at = NOW() WHERE provider_call_sid = ? AND user_id = ?', [call_sid, req.user.userId]);
    
    res.json({ message: 'Call ended' });
  } catch (err) {
    logger.error('PSTN hangup error', { error: err.message });
    res.status(500).json({ error: 'Hangup failed' });
  }
});

function verifyTwilioSignature(req, res, next) {
  if (process.env.PSTN_PROVIDER !== 'twilio') return next();
  const twilio = require('twilio');
  const signature = req.headers['x-twilio-signature'];
  const url = `${process.env.PSTN_WEBHOOK_BASE_URL || `https://${req.get('host')}`}/api/pstn/webhook/voice`;
  const params = req.body;
  
  if (!twilio.validateExpressRequest(req, process.env.TWILIO_AUTH_TOKEN, { url, params })) {
    return res.status(403).json({ error: 'Invalid Twilio signature' });
  }
  next();
}

app.post('/api/pstn/webhook/voice', verifyTwilioSignature, async (req, res) => {
  try {
    const { CallSid, From, To, Direction } = req.body;
    const twiml = pstnService.generateVoiceResponse('Connecting your call...');
    res.type('text/xml').send(twiml);
  } catch (err) {
    logger.error('PSTN voice webhook error', { error: err.message });
    res.status(500).send(pstnService.generateVoiceResponse('An error occurred. Please try again.', true));
  }
});

app.post('/api/pstn/webhook/status', verifyTwilioSignature, async (req, res) => {
  try {
    const { CallSid, CallStatus, CallDuration, CallPrice, PriceUnit, RecordingUrl } = req.body;
    
    const updateData = { status: CallStatus.toLowerCase() };
    if (CallDuration) updateData.duration = parseInt(CallDuration);
    if (CallPrice) updateData.cost = parseFloat(CallPrice);
    if (PriceUnit) updateData.currency = PriceUnit;
    if (CallStatus === 'completed') updateData.ended_at = new Date();
    
    const setClause = Object.entries(updateData).map(([k, v]) => `${k} = ?`).join(', ');
    const values = [...Object.values(updateData), CallSid];
    
    await dbPool.execute(`UPDATE pstn_calls SET ${setClause} WHERE provider_call_sid = ?`, values);

    if (CallStatus === 'completed') {
      const [callRows] = await dbPool.execute('SELECT user_id, cost FROM pstn_calls WHERE provider_call_sid = ?', [CallSid]);
      if (callRows[0]) {
        await dbPool.execute('UPDATE user_balances SET balance = balance - ? WHERE user_id = ?', [callRows[0].cost || 0, callRows[0].user_id]);
        await dbPool.execute(
          'INSERT INTO payment_transactions (user_id, amount, currency, type, status, provider, provider_transaction_id, description) VALUES (?, ?, ?, "call", "completed", ?, ?, ?)',
          [callRows[0].user_id, callRows[0].cost || 0, 'USD', process.env.PSTN_PROVIDER || 'twilio', CallSid, `Call to ${callRows[0].to_number}`]
        );
      }
    }

    res.status(200).send('OK');
  } catch (err) {
    logger.error('PSTN status webhook error', { error: err.message });
    res.status(500).send('Error');
  }
});

app.post('/api/pstn/webhook/recording', verifyTwilioSignature, async (req, res) => {
  try {
    const { CallSid, RecordingUrl, RecordingSid, RecordingDuration } = req.body;
    await dbPool.execute('UPDATE pstn_calls SET recording_url = ? WHERE provider_call_sid = ?', [RecordingUrl, CallSid]);
    res.status(200).send('OK');
  } catch (err) {
    logger.error('PSTN recording webhook error', { error: err.message });
    res.status(500).send('Error');
  }
});

app.post('/api/pstn/mock/webhook/voice', (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Mock endpoints disabled in production' });
  }
  const twiml = pstnService.generateVoiceResponse('This is a simulated PSTN call. Press any key to end.');
  res.type('text/xml').send(twiml);
});

app.post('/api/pstn/mock/webhook/status', (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Mock endpoints disabled in production' });
  }
  res.status(200).send('OK');
});

app.post('/api/pstn/mock/webhook/recording', (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Mock endpoints disabled in production' });
  }
  res.status(200).send('OK');
});

app.get('/api/pstn/mock/calls', authorizeRole(), (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Mock endpoints disabled in production' });
  }
  res.json(pstnService.getAllMockCalls());
});

app.get('/api/pstn/mock/recording/:callSid.wav', (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Mock endpoints disabled in production' });
  }
  const { callSid } = req.params;
  const call = pstnService.mockCalls?.get(callSid);
  if (!call) return res.status(404).json({ error: 'Call not found' });
  
  const sampleRate = 8000;
  const duration = 1;
  const numSamples = sampleRate * duration;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  
  res.set({
    'Content-Type': 'audio/wav',
    'Content-Length': buffer.length,
    'Accept-Ranges': 'bytes'
  });
  res.send(buffer);
});

app.post('/api/pstn/mock/simulate-incoming', authorizeRole(), async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Mock endpoints disabled in production' });
  }
  
  const { from_number = '+15551234567' } = req.body;
  const callSid = pstnService.generateCallSid();
  
  const targetSocketId = userSockets.get(req.user.userId);
  if (targetSocketId) {
    io.to(targetSocketId).emit('pstn_incoming_call', {
      callSid,
      from: from_number,
      to: process.env.PSTN_DEFAULT_FROM_NUMBER || '+15551234567',
      direction: 'inbound'
    });
  }
  
  res.json({ callSid, message: 'Incoming call simulated' });
});

const userSockets = new Map();
const userLanguages = new Map();

io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) return next(new Error('Authentication required'));
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    socket.user = decoded;
    next();
  } catch (err) {
    next(new Error('Invalid token'));
  }
});

io.on('connection', (socket) => {
  const userId = socket.user.userId;
  userSockets.set(userId, socket.id);
  userLanguages.set(userId, socket.user.language || 'en');
  logger.info('User connected', { userId, username: socket.user.username });

  socket.on('join_conversation', (conversationId) => {
    socket.join(`conversation_${conversationId}`);
    logger.debug('User joined conversation', { userId, conversationId });
  });

  socket.on('leave_conversation', (conversationId) => {
    socket.leave(`conversation_${conversationId}`);
  });

  socket.on('join_group', async (groupId) => {
    const isMember = await verifyGroupMembership(userId, groupId);
    if (!isMember) {
      socket.emit('error', { message: 'Not a member of this group' });
      return;
    }
    socket.join(`group_${groupId}`);
    logger.debug('User joined group', { userId, groupId });
  });

  socket.on('leave_group', (groupId) => {
    socket.leave(`group_${groupId}`);
  });

  socket.on('message', async (data) => {
    try {
      const { conversationId, ciphertext, messageType = 'text', senderKeyId, recipientKeyId, metadata } = data;
      if (!conversationId || !ciphertext) return;

      const isParticipant = await verifyConversationParticipant(userId, conversationId);
      if (!isParticipant) {
        socket.emit('error', { message: 'Not a participant in this conversation' });
        return;
      }

      const [conv] = await dbPool.execute(
        'SELECT user1_id, user2_id FROM conversations WHERE id = ?',
        [conversationId]
      );
      const recipientId = conv[0].user1_id === userId ? conv[0].user2_id : conv[0].user1_id;

      const [result] = await dbPool.execute(
        `INSERT INTO messages (conversation_id, sender_id, recipient_id, ciphertext, message_type, sender_key_id, recipient_key_id, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [conversationId, userId, recipientId, ciphertext, messageType, senderKeyId, recipientKeyId, JSON.stringify(metadata || {})]
      );

      await dbPool.execute('UPDATE conversations SET updated_at = NOW() WHERE id = ?', [conversationId]);

      const messageData = {
        id: result.insertId,
        conversationId,
        senderId: userId,
        recipientId,
        ciphertext,
        messageType,
        senderKeyId,
        recipientKeyId,
        metadata: metadata || {},
        timestamp: new Date()
      };

      socket.emit('message', messageData);
      const recipientSocketId = userSockets.get(recipientId);
      if (recipientSocketId) {
        io.to(recipientSocketId).emit('message', messageData);
      }
    } catch (err) {
      logger.error('Chat message error', { error: err.message, userId });
    }
  });

  socket.on('group_message', async (data) => {
    try {
      const { groupId, ciphertext, messageType = 'text', senderKeyId, metadata } = data;
      if (!groupId || !ciphertext) return;

      const isMember = await verifyGroupMembership(userId, groupId);
      if (!isMember) {
        socket.emit('error', { message: 'Not a member of this group' });
        return;
      }

      const [result] = await dbPool.execute(
        `INSERT INTO group_messages (group_id, sender_id, ciphertext, message_type, sender_key_id, metadata)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [groupId, userId, ciphertext, messageType, senderKeyId, JSON.stringify(metadata || {})]
      );

      const messageData = {
        id: result.insertId,
        groupId,
        senderId: userId,
        ciphertext,
        messageType,
        senderKeyId,
        metadata: metadata || {},
        timestamp: new Date()
      };

      io.to(`group_${groupId}`).emit('group_message', messageData);
    } catch (err) {
      logger.error('Group message error', { error: err.message, userId });
    }
  });

  socket.on('webrtc_signal', (data) => {
    const { targetUserId, signal } = data;
    const targetSocketId = userSockets.get(targetUserId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('webrtc_signal', {
        fromUserId: userId,
        fromUsername: socket.user.username,
        signal
      });
    }
  });

  socket.on('call_user', (data) => {
    const { targetUserId, callType } = data;
    const targetSocketId = userSockets.get(targetUserId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('incoming_call', {
        fromUserId: userId,
        fromUsername: socket.user.username,
        callType
      });
    }
  });

  socket.on('call_response', (data) => {
    const { targetUserId, accepted } = data;
    const targetSocketId = userSockets.get(targetUserId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('call_response', { fromUserId: userId, accepted });
    }
  });

  socket.on('end_call', (data) => {
    const { targetUserId } = data;
    const targetSocketId = userSockets.get(targetUserId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('call_ended', { fromUserId: userId });
    }
  });

  socket.on('typing', (data) => {
    const { conversationId, groupId, targetUserId } = data;
    if (conversationId) {
      socket.to(`conversation_${conversationId}`).emit('user_typing', { userId, username: socket.user.username });
    } else if (groupId) {
      socket.to(`group_${groupId}`).emit('user_typing', { userId, username: socket.user.username });
    } else if (targetUserId) {
      const targetSocketId = userSockets.get(targetUserId);
      if (targetSocketId) {
        io.to(targetSocketId).emit('user_typing', { userId, username: socket.user.username });
      }
    }
  });

  socket.on('update_language', async (lang) => {
    userLanguages.set(userId, lang);
    await dbPool.execute('UPDATE users SET language = ? WHERE id = ?', [lang, userId]);
    socket.user.language = lang;
  });

  socket.on('disconnect', () => {
    userSockets.delete(userId);
    userLanguages.delete(userId);
    logger.info('User disconnected', { userId });
  });
});

pstnService.on('callCreated', (call) => {
  const targetSocketId = userSockets.get(call.userId);
  if (targetSocketId) {
    io.to(targetSocketId).emit('pstn_call_created', call);
  }
});

pstnService.on('statusUpdate', ({ callSid, status, call }) => {
  const targetSocketId = userSockets.get(call.userId);
  if (targetSocketId) {
    io.to(targetSocketId).emit('pstn_status_update', { callSid, status, call });
  }
});

pstnService.on('callEnded', (call) => {
  const targetSocketId = userSockets.get(call.userId);
  if (targetSocketId) {
    io.to(targetSocketId).emit('pstn_call_ended', call);
  }
});

pstnService.on('recording', ({ callSid, recordingUrl }) => {
  const call = pstnService.mockCalls.get(callSid);
  if (call) {
    const targetSocketId = userSockets.get(call.userId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('pstn_recording_ready', { callSid, recordingUrl });
    }
  }
});

async function startServer() {
  await initDatabase();

  const PORT = process.env.PORT || 3000;

  if (process.env.NODE_ENV === 'production' && fs.existsSync(process.env.SSL_KEY_PATH) && fs.existsSync(process.env.SSL_CERT_PATH)) {
    const httpsOptions = {
      key: fs.readFileSync(process.env.SSL_KEY_PATH),
      cert: fs.readFileSync(process.env.SSL_CERT_PATH)
    };
    server = https.createServer(httpsOptions, app);
    io = require('socket.io')(server, {
      cors: {
        origin: FRONTEND_URL,
        methods: ['GET', 'POST'],
        credentials: true
      }
    });
    server.listen(PORT, () => {
      logger.info(`HTTPS Server running on port ${PORT}`);
    });
  } else {
    server = http.createServer(app);
    io = require('socket.io')(server, {
      cors: {
        origin: FRONTEND_URL,
        methods: ['GET', 'POST'],
        credentials: true
      }
    });
    server.listen(PORT, () => {
      logger.info(`Server running on port ${PORT}`);
    });
  }
}

const gracefulShutdown = async (signal) => {
  logger.info(`${signal} received, shutting down gracefully`);
  io.close(() => {
    logger.info('Socket.io closed');
  });
  server.close(async () => {
    logger.info('HTTP server closed');
    await dbPool.end();
    logger.info('Database pool closed');
    process.exit(0);
  });
  setTimeout(() => {
    logger.error('Forced shutdown');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

startServer().catch(err => {
  logger.error('Failed to start server', { error: err.message });
  process.exit(1);
});

module.exports = { app, server, io };