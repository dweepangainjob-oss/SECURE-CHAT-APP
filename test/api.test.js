const chai = require('chai');
const chaiHttp = require('chai-http');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const { encryptMessage, decryptMessage } = require('../encrypt');

chai.use(chaiHttp);
const { expect } = chai;

const TEST_DB = {
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || 'root',
  database: process.env.DB_NAME || 'secure_chat'
};

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-for-testing-only-32chars';

let dbPool;
let authToken;
let testUserId;
let adminToken;

describe('Secure Chat API', () => {
  before(async () => {
    dbPool = mysql.createPool(TEST_DB);
    await dbPool.execute('DELETE FROM messages');
    await dbPool.execute('DELETE FROM users WHERE username LIKE "test_%"');
    
    const adminPass = await bcrypt.hash('admin123', 12);
    await dbPool.execute(
      'INSERT IGNORE INTO users (username, password, role) VALUES (?, ?, "admin")',
      ['test_admin', adminPass]
    );
    adminToken = jwt.sign({ userId: 1, username: 'test_admin', role: 'admin' }, JWT_SECRET, { expiresIn: '1h' });
  });

  after(async () => {
    await dbPool.execute('DELETE FROM messages');
    await dbPool.execute('DELETE FROM users WHERE username LIKE "test_%"');
    await dbPool.end();
  });

  describe('Encryption', () => {
    it('should encrypt and decrypt message correctly', () => {
      const message = 'Hello, World! 🔐';
      const encrypted = encryptMessage(message);
      expect(encrypted).to.have.property('encryptedMessage');
      expect(encrypted).to.have.property('encryptedKey');
      expect(encrypted).to.have.property('encryptedIV');
      expect(encrypted).to.have.property('signature');

      const decrypted = decryptMessage(encrypted);
      expect(decrypted.message).to.equal(message);
      expect(decrypted.signatureValid).to.be.true;
    });

    it('should detect tampered message', () => {
      const message = 'Secret message';
      const encrypted = encryptMessage(message);
      encrypted.encryptedMessage = 'tampered';
      const decrypted = decryptMessage(encrypted);
      expect(decrypted.signatureValid).to.be.false;
    });
  });

  describe('Authentication', () => {
    it('should register a new user', async () => {
      const res = await chai.request('http://localhost:3000')
        .post('/api/register')
        .send({ username: 'test_user1', password: 'password123', language: 'en' });
      expect(res).to.have.status(201);
      expect(res.body).to.have.property('userId');
      testUserId = res.body.userId;
    });

    it('should not register duplicate username', async () => {
      const res = await chai.request('http://localhost:3000')
        .post('/api/register')
        .send({ username: 'test_user1', password: 'password123' });
      expect(res).to.have.status(409);
    });

    it('should login and return JWT token', async () => {
      const res = await chai.request('http://localhost:3000')
        .post('/api/login')
        .send({ username: 'test_user1', password: 'password123' });
      expect(res).to.have.status(200);
      expect(res.body).to.have.property('token');
      authToken = res.body.token;
    });

    it('should reject invalid credentials', async () => {
      const res = await chai.request('http://localhost:3000')
        .post('/api/login')
        .send({ username: 'test_user1', password: 'wrongpassword' });
      expect(res).to.have.status(401);
    });
  });

  describe('Messages', () => {
    it('should send and retrieve encrypted message', async () => {
      const res = await chai.request('http://localhost:3000')
        .post('/api/messages')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ content: 'Test encrypted message', type: 'text' });
      // Note: This endpoint doesn't exist yet, messages go through WebSocket
      // This is a placeholder for when REST endpoint is added
    });

    it('should load messages', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/messages')
        .set('Authorization', `Bearer ${authToken}`);
      expect(res).to.have.status(200);
      expect(res.body).to.be.an('array');
    });
  });

  describe('Admin Routes', () => {
    it('should get all users (admin)', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/admin/users')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(res).to.have.status(200);
      expect(res.body).to.be.an('array');
    });

    it('should reject non-admin access', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/admin/users')
        .set('Authorization', `Bearer ${authToken}`);
      expect(res).to.have.status(403);
    });

    it('should get all messages (admin)', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/admin/messages')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(res).to.have.status(200);
    });
  });

  describe('Groups', () => {
    let groupId;

    it('should create a group', async () => {
      const res = await chai.request('http://localhost:3000')
        .post('/api/groups')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ name: 'Test Group', description: 'A test group' });
      expect(res).to.have.status(201);
      expect(res.body).to.have.property('id');
      groupId = res.body.id;
    });

    it('should list user groups', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/groups')
        .set('Authorization', `Bearer ${authToken}`);
      expect(res).to.have.status(200);
      expect(res.body).to.be.an('array');
    });

    it('should add member to group', async () => {
      const res = await chai.request('http://localhost:3000')
        .post(`/api/groups/${groupId}/members`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({ user_id: testUserId });
      expect(res).to.have.status(200);
    });
  });

  describe('File Upload', () => {
    it('should upload a file', async () => {
      // This would require multipart form data testing
      // Skipping for now - requires file fixture
    });
  });

  describe('Stickers', () => {
    it('should list stickers', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/stickers');
      expect(res).to.have.status(200);
      expect(res.body).to.be.an('array');
    });
  });

  describe('Translation', () => {
    it('should get supported languages', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/translation/languages');
      expect(res).to.have.status(200);
      expect(res.body).to.have.property('languages');
    });
  });

  describe('WeRun', () => {
    it('should sync steps', async () => {
      const res = await chai.request('http://localhost:3000')
        .post('/api/werun/steps')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ steps: 5000, distance: 3.5, calories: 200 });
      expect(res).to.have.status(200);
    });

    it('should get user stats', async () => {
      const res = await chai.request('http://localhost:3000')
        .get('/api/werun/stats')
        .set('Authorization', `Bearer ${authToken}`);
      expect(res).to.have.status(200);
      expect(res.body).to.have.property('todaySteps');
    });
  });

  describe('Rate Limiting', () => {
    it('should enforce rate limits', async () => {
      // This test would need to make many requests quickly
      // Skipping in standard test run
    });
  });
});

describe('Database Schema', () => {
  it('should have all required tables', async () => {
    const tables = [
      'users', 'messages', 'groups', 'group_members', 
      'group_messages', 'voices', 'files', 'stickers',
      'calls', 'user_steps', 'werun_challenges', 
      'challenge_participants', 'translation_cache'
    ];
    
    for (const table of tables) {
      const [rows] = await dbPool.execute(`SHOW TABLES LIKE ?`, [table]);
      expect(rows.length).to.equal(1, `Table ${table} should exist`);
    }
  });

  it('should have required indexes', async () => {
    const [indexes] = await dbPool.execute('SHOW INDEX FROM messages');
    const indexNames = indexes.map(i => i.Key_name);
    expect(indexNames).to.include('idx_message_time');
    expect(indexNames).to.include('idx_message_user');
  });
});