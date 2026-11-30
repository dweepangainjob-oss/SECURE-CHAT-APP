# 🔐 Secure Chat App

A full-stack, encrypted chat application with real-time messaging, voice/video calls, cross-language translation, groups, stickers, WeRun step tracking, and admin dashboard. Built for security, scalability, and cloud deployment.

---

## 🚀 Features

### 🔐 Security & Authentication
- **JWT Authentication** – Secure login/registration with bcrypt password hashing
- **Hybrid Encryption** – AES-256-CBC + RSA-2048 with digital signatures (RSA-SHA256)
- **Role-based Access Control** – User/Admin roles with protected routes
- **Rate Limiting** – Express-rate-limit for API protection
- **Helmet.js** – Security headers for HTTP protection
- **Input Validation** – Server-side validation on all endpoints

### 💬 Messaging
- **Real-time Chat** – Socket.io WebSocket for instant messaging
- **End-to-End Encryption** – Messages encrypted before storage
- **Cross-Language Translation** – Real-time message translation via LibreTranslate/Google Translate
- **Message Types** – Text, Voice, Files, Stickers, Location
- **Message Status** – Delivery/read receipts, signature verification
- **Typing Indicators** – Real-time typing status

### 👥 Groups
- **Group Chats** – Create/manage groups with admin/member roles
- **Group Messaging** – Encrypted group messages with history
- **Group Management** – Add/remove members, promote/demote roles

### 📞 Calls (WebRTC)
- **Voice Calls** – Peer-to-peer audio calls
- **Video Calls** – Peer-to-peer video calls
- **Call Signaling** – WebSocket-based offer/answer/ICE exchange
- **STUN/TURN Support** – NAT traversal for reliable connections

### 📞 PSTN Calling (WeChat Out) – Free Alternatives
- **Mock Mode (Default)** – Simulated PSTN calls entirely in-browser, no external dependencies, perfect for development/testing
- **SIP Gateway** – Asterisk/FreeSWITCH via Docker (`docker-compose --profile pstn up`), real WebRTC-to-PSTN bridging
- **Twilio** – Production grade, requires account + public HTTPS webhook URL
- **Vonage** – Production grade, requires account + public HTTPS webhook URL
- **Prepaid Balance System** – Per-user wallets, auto-deduction, top-up API, admin adjustments
- **Call Recording** – Optional recording with playback
- **Real-time Status** – WebSocket events: initiated → ringing → answered → completed
- **Admin Dashboard** – Call logs, user balances, transaction history, balance adjustments

### 🎙 Voice & Media
- **Voice Messages** – Record/upload voice notes (WebM/Opus)
- **File Sharing** – Upload any file type to Google Cloud Storage
- **Location Sharing** – Share GPS coordinates with map links
- **Media Previews** – Audio players, file links, location maps

### 🎭 Stickers
- **Sticker Packs** – Organized sticker collections
- **Custom Stickers** – Admin upload with keyword tagging
- **Emoji Integration** – Built-in emoji picker

### 🏃 WeRun (Step Tracking)
- **Step Sync** – Daily step counting with distance/calories
- **Leaderboards** – Weekly rankings among friends
- **Challenges** – Admin-created step challenges with targets
- **Statistics** – Today/weekly totals, historical data

### 🛡 Admin Dashboard
- **User Management** – View/delete/promote users
- **Message Monitoring** – View all messages with encryption status
- **Voice/Files/Call Logs** – Complete audit trail
- **Group Management** – Oversee all groups
- **Sticker/Challenge Management** – Content moderation

### 📈 Monitoring & Observability
- **Prometheus Metrics** – HTTP latency, request counts, custom metrics
- **Grafana Dashboards** – Pre-configured dashboards
- **Winston Logging** – Structured JSON logs with rotation
- **Health Checks** – Docker health endpoints

### 🐳 DevOps & Deployment
- **Dockerized** – Multi-stage Dockerfile with non-root user
- **Docker Compose** – Full stack with MySQL, Redis, LibreTranslate, Prometheus, Grafana
- **CI/CD Pipeline** – GitHub Actions with test, build, deploy stages
- **Multi-platform Builds** – AMD64/ARM64 Docker images
- **Environment Config** – 12-factor app with .env support

---

## 🛠 Tech Stack

| Layer | Technology |
|-------|------------|
| **Frontend** | HTML5, CSS3, Vanilla JS, Socket.io Client, Emoji Button |
| **Backend** | Node.js 18, Express, Socket.io |
| **Database** | MySQL 8 (connection pooling) |
| **Cache** | Redis 7 |
| **Real-time** | Socket.io v4 |
| **Security** | bcryptjs, jsonwebtoken, helmet, crypto |
| **Encryption** | AES-256-CBC + RSA-2048 (Node.js crypto) |
| **Translation** | LibreTranslate / Google Translate API |
| **Voice/Video** | WebRTC (Simple Peer) |
| **Storage** | Google Cloud Storage / Multer |
| **Monitoring** | Prometheus, Grafana, Winston |
| **Containerization** | Docker, Docker Compose |
| **Testing** | Mocha, Chai, Chai-HTTP |
| **CI/CD** | GitHub Actions |

---

## 📦 Installation

### 1. Clone the repo
```bash
git clone https://github.com/your-username/secure-chat-app.git
cd secure-chat-app
```

### 2. Configure Environment
```bash
cp .env.example .env
# Edit .env with your values
```

**Required environment variables:**
```env
DB_HOST=localhost
DB_USER=root
DB_PASS=your_secure_password
DB_NAME=secure_chat
JWT_SECRET=your_very_long_random_secret_key_here_min_32_chars
GCS_PROJECT_ID=your-gcp-project-id
GCS_BUCKET_NAME=your-bucket-name
GCS_KEYFILE=./keys/gcs-service-account.json
TRANSLATION_API_URL=http://localhost:5000
FRONTEND_URL=http://localhost:3000
```

### 3. Run with Docker (Recommended)
```bash
docker-compose up --build
```

Services started:
- **App**: http://localhost:3000
- **Admin**: http://localhost:3000/admin.html
- **Prometheus**: http://localhost:9090
- **Grafana**: http://localhost:3001 (admin/admin)
- **LibreTranslate**: http://localhost:5000
- **MySQL**: localhost:3306
- **Redis**: localhost:6379

### 4. Manual Run (Development)
```bash
npm install
npm run dev
```

---

## 🔑 Key Generation

Generate RSA keys for encryption:
```bash
mkdir -p keys
openssl genrsa -out keys/private.pem 2048
openssl rsa -in keys/private.pem -pubout -out keys/public.pem
```

---

## 📞 PSTN Configuration (Free Options)

### Option 1: Mock Mode (Default - Zero Config)
Works out of the box! Simulates calls entirely in-memory:
```bash
# No additional setup needed
docker-compose up --build
# Visit http://localhost:3000 → Sidebar → 📞 PSTN → Make a call
```

### Option 2: SIP Gateway with Asterisk (Real WebRTC-to-PSTN)
For real SIP trunk integration:
```bash
# Start Asterisk SIP gateway
docker-compose --profile pstn up -d asterisk

# Configure .env for SIP mode
PSTN_PROVIDER=sip
SIP_WEBSOCKET_URL=wss://localhost:8090
SIP_USERNAME=1001
SIP_PASSWORD=securepassword123
SIP_DOMAIN=securechat.local
```

**Asterisk Services:**
- SIP Signaling: UDP/TCP 5060, TLS 5061
- WebSocket SIP: WS 8089, WSS 8090  
- ARI HTTP: 8088 (user: asterisk, pass: asterisk)
- RTP Media: UDP 10000-10100

**For Production PSTN:** Add a SIP trunk provider (Twilio Elastic SIP, Telnyx, Bandwidth, etc.) to `asterisk/pjsip.conf` and `asterisk/extensions.conf`.

### Option 3: Twilio/Vonage (Production)
Requires paid accounts and public HTTPS webhook URLs:
```env
PSTN_PROVIDER=twilio
TWILIO_ACCOUNT_SID=your_sid
TWILIO_AUTH_TOKEN=your_token
PSTN_WEBHOOK_BASE_URL=https://your-domain.com
```

---

## 📁 Project Structure

```
secure-chat-app/
├── server.js              # Main Express + Socket.io server
├── encrypt.js             # AES+RSA encryption utilities
├── logger.js              # Winston logger configuration
├── gcs.js                 # Google Cloud Storage client
├── SQL.sql                # Database schema
├── package.json
├── Dockerfile
├── docker-compose.yml
├── prometheus.yml         # Prometheus config
├── grafana-datasources.yml
├── .env.example
├── .gitignore
├── .dockerignore
├── keys/                  # RSA keys (gitignored except .pem)
│   ├── private.pem
│   └── public.pem
├── frontend/
│   ├── index.html         # Main chat UI
│   ├── admin.html         # Admin dashboard
│   ├── app.js             # Frontend logic
│   ├── admin.js           # Admin dashboard logic
│   └── style.css          # Styles
├── test/
│   └── api.test.js        # API integration tests
└── .github/workflows/     # CI/CD pipelines
```

---

## 🔌 API Endpoints

### Authentication
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/register` | ❌ | Register new user |
| POST | `/api/login` | ❌ | Login, returns JWT |
| GET | `/api/users/me` | ✅ | Get current user profile |
| PUT | `/api/users/me` | ✅ | Update profile (language, password) |

### Messages
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/messages` | ✅ | Load recent messages |
| WS | `chat_message` | ✅ | Send/receive real-time messages |

### Groups
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/groups` | ✅ | List user's groups |
| POST | `/api/groups` | ✅ | Create group |
| POST | `/api/groups/:id/members` | ✅ | Add member |
| DELETE | `/api/groups/:id/members/:userId` | ✅ | Remove member |
| GET | `/api/groups/:id/messages` | ✅ | Load group messages |

### Media
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/upload-voice` | ✅ | Upload voice message |
| POST | `/api/upload-file` | ✅ | Upload file |

### Stickers
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/stickers` | ❌ | List all stickers |
| POST | `/api/stickers` | Admin | Create sticker |

### Translation
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/translation/languages` | ❌ | Supported languages |
| POST | `/api/translation/translate` | ✅ | Translate text |

### WeRun
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/werun/steps` | ✅ | Sync steps |
| GET | `/api/werun/stats` | ✅ | User statistics |
| GET | `/api/werun/challenges` | ✅ | Active challenges |
| POST | `/api/werun/challenges/:id/join` | ✅ | Join challenge |

### Admin (require admin role)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/admin/users` | List all users |
| DELETE | `/api/admin/users/:id` | Delete user |
| POST | `/api/admin/users/:id/promote` | Promote to admin |
| GET | `/api/admin/messages` | All messages |
| GET | `/api/admin/voices` | All voice uploads |
| GET | `/api/admin/groups` | All groups |
| DELETE | `/api/admin/groups/:id` | Delete group |
| GET | `/api/admin/calls` | Call logs |
| GET | `/api/admin/werun/challenges` | All challenges |
| POST | `/api/admin/werun/challenges` | Create challenge |
| DELETE | `/api/admin/werun/challenges/:id` | Delete challenge |
| DELETE | `/api/admin/stickers/:id` | Delete sticker |

---

## 🌐 WebSocket Events

### Client → Server
| Event | Payload | Description |
|-------|---------|-------------|
| `chat_message` | `{ content, groupId?, type, metadata? }` | Send message |
| `join_group` | `groupId` | Join group room |
| `leave_group` | `groupId` | Leave group room |
| `webrtc_signal` | `{ targetUserId, signal }` | WebRTC signaling |
| `call_user` | `{ targetUserId, callType }` | Initiate call |
| `call_response` | `{ targetUserId, accepted }` | Answer call |
| `end_call` | `{ targetUserId }` | End call |
| `typing` | `{ groupId?, targetUserId? }` | Typing indicator |
| `update_language` | `languageCode` | Update user language |

### Server → Client
| Event | Payload | Description |
|-------|---------|-------------|
| `chat_message` | `{ id, user, user_id, content, type, metadata, timestamp, group_id? }` | New message |
| `incoming_call` | `{ fromUserId, fromUsername, callType }` | Incoming call |
| `call_response` | `{ fromUserId, accepted }` | Call answered/declined |
| `webrtc_signal` | `{ fromUserId, signal }` | WebRTC signal |
| `call_ended` | `{ fromUserId }` | Call ended |
| `user_typing` | `{ userId, username }` | User typing |

---

## 🧪 Testing

```bash
# Run all tests
npm test

# Watch mode
npm run test:watch
```

Tests cover:
- Encryption/decryption with signature verification
- User registration/login
- Message handling
- Admin endpoints
- Group management
- File uploads
- Translation
- WeRun features
- Database schema validation

---

## 📊 Monitoring

### Prometheus Metrics
- `http_request_duration_seconds` - HTTP latency histogram
- Custom metrics for messages, calls, active users

### Grafana Dashboards
Import pre-built dashboards for:
- API performance
- WebSocket connections
- Database queries
- Error rates

### Logging
Structured JSON logs in `logs/`:
- `app.log` - All requests
- `error.log` - Errors only

---

## 🔒 Production Checklist

- [ ] Generate strong `JWT_SECRET` (32+ chars)
- [ ] Use secure MySQL password
- [ ] Configure Google Cloud Storage credentials
- [ ] Set up SSL certificates (`keys/ssl-cert.pem`, `keys/ssl-key.pem`)
- [ ] Configure `FRONTEND_URL` for CORS
- [ ] Set `NODE_ENV=production`
- [ ] Configure TURN server for WebRTC
- [ ] Set up backup strategy for MySQL
- [ ] Configure log rotation
- [ ] Set up monitoring alerts
- [ ] Run security audit: `npm audit`

---

## 🤝 Contributing

1. Fork the repository
2. Create feature branch: `git checkout -b feature/amazing-feature`
3. Commit changes: `git commit -m 'Add amazing feature'`
4. Push to branch: `git push origin feature/amazing-feature`
5. Open Pull Request

---

## 📄 License

MIT License - see LICENSE file for details.

---

## 🙏 Acknowledgments

- [Socket.io](https://socket.io/) for real-time communication
- [LibreTranslate](https://libretranslate.com/) for free translation
- [Prometheus](https://prometheus.io/) & [Grafana](https://grafana.com/) for monitoring
- [Winston](https://github.com/winstonjs/winston) for logging
- [Emoji Button](https://github.com/joeattardi/emoji-button) for emoji picker