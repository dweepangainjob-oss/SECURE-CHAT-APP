# Asterisk SIP Gateway Configuration

This directory contains Asterisk configuration for WebRTC-to-PSTN bridging.

## Quick Start

```bash
# Start with PSTN profile
docker-compose --profile pstn up -d asterisk

# Or start all services including PSTN
docker-compose --profile pstn up -d
```

## Services

- **SIP Signaling**: UDP/TCP 5060, TLS 5061
- **WebSocket SIP**: WS 8089, WSS 8090
- **ARI HTTP**: 8088 (user: asterisk, pass: asterisk)
- **ARI WebSocket**: 8089
- **RTP Media**: UDP 10000-10100

## WebRTC Client Setup (SIP.js)

```javascript
const session = new SIP.UA({
  uri: '1001@securechat.local',
  transportOptions: {
    server: 'wss://your-domain.com:8090',
    connectionTimeout: 10
  },
  authorizationUser: '1001',
  password: 'securepassword123',
  register: true
});

// Make a call
session.invite('sip:1002@securechat.local', {
  media: { audio: true, video: false }
});
```

## SSL Certificates

Generate self-signed certs for development:

```bash
mkdir -p asterisk/keys
openssl req -x509 -newkey rsa:2048 -keyout asterisk/keys/asterisk.key -out asterisk/keys/asterisk.pem -days 365 -nodes -subj "/CN=securechat.local"
cat asterisk/keys/asterisk.key asterisk/keys/asterisk.pem > asterisk/keys/asterisk.pem
cp asterisk/keys/asterisk.pem asterisk/keys/ca.pem
```

For production, use Let's Encrypt or proper CA-signed certificates.

## PSTN Trunk Configuration

To connect to a real SIP trunk provider:

1. Uncomment the `[pstn_trunk]` section in `pjsip.conf`
2. Update credentials with your provider's details
3. Add outbound route in `extensions.conf`:
   ```
   exten => _9.,1,Dial(PJSIP/${EXTEN:1}@pstn_trunk,60)
   ```

## Testing

```bash
# Check Asterisk status
docker exec securechat-asterisk asterisk -rx "core show version"

# Show SIP peers
docker exec securechat-asterisk asterisk -rx "pjsip show endpoints"

# Show active channels
docker exec securechat-asterisk asterisk -rx "core show channels"

# Test ARI
curl -u asterisk:asterisk http://localhost:8088/ari/endpoints
```

## Integration with Secure Chat App

The app's PSTN service can be configured to use SIP mode:

```env
PSTN_PROVIDER=sip
SIP_WEBSOCKET_URL=wss://your-domain.com:8090
SIP_USERNAME=1001
SIP_PASSWORD=securepassword123
SIP_DOMAIN=securechat.local
```

## Notes

- This is a **basic configuration** for development/testing
- For production PSTN, you need a SIP trunk provider (Twilio Elastic SIP, Telnyx, Bandwidth, etc.)
- The mock PSTN mode in the app works WITHOUT Asterisk
- Asterisk adds real SIP/WebRTC capabilities for advanced use cases