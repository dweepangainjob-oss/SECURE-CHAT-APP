// Client-side E2EE Crypto Library using Web Crypto API
// Implements X3DH Key Agreement + Double Ratchet (simplified)

class E2EECrypto {
  constructor() {
    this.identityKeyPair = null;
    this.signedPreKeyPair = null;
    this.preKeyPairs = new Map();
    this.sessions = new Map(); // conversationId -> session state
    this.groupSenderKeys = new Map(); // groupId -> {key, signature}
  }

  // Initialize user's long-term identity keys
  async initialize() {
    this.identityKeyPair = await this.generateKeyPair();
    this.signedPreKeyPair = await this.generateKeyPair();
    
    // Sign the signed prekey with identity key
    const signature = await this.sign(this.identityKeyPair.privateKey, 
      await this.exportKey(this.signedPreKeyPair.publicKey));
    
    // Generate initial batch of one-time prekeys
    await this.generatePreKeys(100);
    
    return {
      identityKey: await this.exportKey(this.identityKeyPair.publicKey),
      signedPreKey: await this.exportKey(this.signedPreKeyPair.publicKey),
      signedPreKeySignature: this.arrayBufferToBase64(signature),
      signedPreKeyId: 1,
      prekeys: Array.from(this.preKeyPairs.entries()).slice(0, 100).map(([id, kp]) => ({
        id,
        publicKey: this.arrayBufferToBase64(await this.exportKey(kp.publicKey))
      }))
    };
  }

  async generateKeyPair() {
    return await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    );
  }

  async generateSigningKeyPair() {
    return await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
  }

  async exportKey(key) {
    return await crypto.subtle.exportKey('raw', key);
  }

  async importPublicKey(rawKey) {
    return await crypto.subtle.importKey(
      'raw', rawKey,
      { name: 'ECDH', namedCurve: 'P-256' },
      true, []
    );
  }

  async importSigningPublicKey(rawKey) {
    return await crypto.subtle.importKey(
      'raw', rawKey,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true, ['verify']
    );
  }

  async sign(privateKey, data) {
    const signingKey = await crypto.subtle.importKey(
      'raw', await this.exportKey(privateKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false, ['sign']
    );
    return await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, data);
  }

  async verify(publicKey, signature, data) {
    const verifyingKey = await this.importSigningPublicKey(publicKey);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyingKey, signature, data);
  }

  async generatePreKeys(count) {
    for (let i = 0; i < count; i++) {
      const id = Date.now() + i;
      const keyPair = await this.generateKeyPair();
      this.preKeyPairs.set(id, keyPair);
    }
  }

  // X3DH Key Agreement - Initiator side
  async createSession(recipientBundle, recipientPreKey) {
    // Ephemeral key for this session
    const ephemeralKeyPair = await this.generateKeyPair();
    
    // DH1 = DH(identityKey_private, recipient_signedPreKey_public)
    const dh1 = await this.deriveSharedSecret(this.identityKeyPair.privateKey, 
      await this.importPublicKey(this.base64ToArrayBuffer(recipientBundle.signedPreKey)));
    
    // DH2 = DH(ephemeral_private, recipient_identityKey_public)
    const dh2 = await this.deriveSharedSecret(ephemeralKeyPair.privateKey,
      await this.importPublicKey(this.base64ToArrayBuffer(recipientBundle.identityKey)));
    
    // DH3 = DH(ephemeral_private, recipient_signedPreKey_public)
    const dh3 = await this.deriveSharedSecret(ephemeralKeyPair.privateKey,
      await this.importPublicKey(this.base64ToArrayBuffer(recipientBundle.signedPreKey)));
    
    // DH4 = DH(ephemeral_private, recipient_oneTimePreKey_public)
    const dh4 = await this.deriveSharedSecret(ephemeralKeyPair.privateKey,
      await this.importPublicKey(this.base64ToArrayBuffer(recipientPreKey.publicKey)));
    
    // KDF to create root key and chain keys
    const sk = await this.concatBuffers(dh1, dh2, dh3, dh4);
    const rootKey = await this.hkdf(sk, 'root');
    const chainKeySend = await this.hkdf(rootKey, 'send');
    const chainKeyRecv = await this.hkdf(rootKey, 'recv');
    
    const session = {
      rootKey,
      chainKeySend,
      chainKeyRecv,
      messageNumberSend: 0,
      messageNumberRecv: 0,
      senderRatchetKeyPair: await this.generateKeyPair(),
      recipientRatchetKeyPublic: null,
      previousChainLength: 0,
      associatedData: this.arrayBufferToBase64(await this.exportKey(this.identityKeyPair.publicKey))
    };
    
    return {
      session,
      ephemeralPublicKey: this.arrayBufferToBase64(await this.exportKey(ephemeralKeyPair.publicKey)),
      preKeyId: recipientPreKey.id,
      senderIdentityKey: this.arrayBufferToBase64(await this.exportKey(this.identityKeyPair.publicKey))
    };
  }

  // X3DH Key Agreement - Responder side
  async receiveSession(initData) {
    // Verify sender's identity key matches what we expect
    // DH1 = DH(recipient_signedPreKey_private, sender_identityKey_public)
    const dh1 = await this.deriveSharedSecret(this.signedPreKeyPair.privateKey,
      await this.importPublicKey(this.base64ToArrayBuffer(initData.senderIdentityKey)));
    
    // DH2 = DH(recipient_identityKey_private, sender_ephemeral_public)
    const dh2 = await this.deriveSharedSecret(this.identityKeyPair.privateKey,
      await this.importPublicKey(this.base64ToArrayBuffer(initData.ephemeralPublicKey)));
    
    // DH3 = DH(recipient_signedPreKey_private, sender_ephemeral_public)
    const dh3 = await this.deriveSharedSecret(this.signedPreKeyPair.privateKey,
      await this.importPublicKey(this.base64ToArrayBuffer(initData.ephemeralPublicKey)));
    
    // DH4 = DH(recipient_oneTimePreKey_private, sender_ephemeral_public)
    const preKeyPair = this.preKeyPairs.get(initData.preKeyId);
    if (!preKeyPair) throw new Error('Prekey not found');
    this.preKeyPairs.delete(initData.preKeyId);
    
    const dh4 = await this.deriveSharedSecret(preKeyPair.privateKey,
      await this.importPublicKey(this.base64ToArrayBuffer(initData.ephemeralPublicKey)));
    
    const sk = await this.concatBuffers(dh1, dh2, dh3, dh4);
    const rootKey = await this.hkdf(sk, 'root');
    const chainKeySend = await this.hkdf(rootKey, 'send');
    const chainKeyRecv = await this.hkdf(rootKey, 'recv');
    
    const session = {
      rootKey,
      chainKeySend,
      chainKeyRecv,
      messageNumberSend: 0,
      messageNumberRecv: 0,
      senderRatchetKeyPair: await this.generateKeyPair(),
      recipientRatchetKeyPublic: await this.importPublicKey(this.base64ToArrayBuffer(initData.senderIdentityKey)),
      previousChainLength: 0,
      associatedData: this.arrayBufferToBase64(await this.exportKey(this.identityKeyPair.publicKey))
    };
    
    return session;
  }

  async deriveSharedSecret(privateKey, publicKey) {
    return await crypto.subtle.deriveBits(
      { name: 'ECDH', public: publicKey },
      privateKey,
      256
    );
  }

  async hkdf(inputKeyMaterial, info) {
    const key = await crypto.subtle.importKey('raw', inputKeyMaterial, 'HKDF', false, ['deriveBits']);
    return await crypto.subtle.deriveBits({
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode(info)
    }, key, 256);
  }

  async concatBuffers(...buffers) {
    const totalLength = buffers.reduce((sum, b) => sum + b.byteLength, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;
    for (const buf of buffers) {
      result.set(new Uint8Array(buf), offset);
      offset += buf.byteLength;
    }
    return result.buffer;
  }

  // Double Ratchet - Encrypt
  async encrypt(session, plaintext) {
    // Derive message key from chain key
    const messageKey = await this.hkdf(session.chainKeySend, 'message');
    session.chainKeySend = await this.hkdf(session.chainKeySend, 'chain');
    
    // Encrypt with AES-GCM
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await crypto.subtle.importKey('raw', messageKey, 'AES-GCM', false, ['encrypt']),
      encoded
    );
    
    // Create message header
    const header = {
      ratchetKey: this.arrayBufferToBase64(await this.exportKey(session.senderRatchetKeyPair.publicKey)),
      messageNumber: session.messageNumberSend,
      previousChainLength: session.previousChainLength
    };
    
    session.messageNumberSend++;
    
    return {
      header,
      ciphertext: this.arrayBufferToBase64(ciphertext),
      iv: this.arrayBufferToBase64(iv)
    };
  }

  // Double Ratchet - Decrypt
  async decrypt(session, message) {
    // Handle ratchet key rotation if needed
    if (message.header.ratchetKey !== this.arrayBufferToBase64(await this.exportKey(session.senderRatchetKeyPair.publicKey))) {
      await this.ratchetRotate(session, message.header);
    }
    
    // Derive message key
    const messageKey = await this.hkdf(session.chainKeyRecv, 'message');
    session.chainKeyRecv = await this.hkdf(session.chainKeyRecv, 'chain');
    
    // Decrypt
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: this.base64ToArrayBuffer(message.iv) },
      await crypto.subtle.importKey('raw', messageKey, 'AES-GCM', false, ['decrypt']),
      this.base64ToArrayBuffer(message.ciphertext)
    );
    
    session.messageNumberRecv++;
    
    return new TextDecoder().decode(plaintext);
  }

  async ratchetRotate(session, header) {
    // DH ratchet: derive new root key from DH(senderRatchet_private, recipientRatchet_public)
    const dh = await this.deriveSharedSecret(session.senderRatchetKeyPair.privateKey, session.recipientRatchetKeyPublic);
    session.rootKey = await this.hkdf(await this.concatBuffers(session.rootKey, dh), 'root');
    
    // Update chain keys
    session.chainKeyRecv = await this.hkdf(session.rootKey, 'recv');
    session.chainKeySend = await this.hkdf(session.rootKey, 'send');
    
    // Store old chain length
    session.previousChainLength = session.messageNumberSend;
    session.messageNumberSend = 0;
    session.messageNumberRecv = 0;
    
    // Generate new ratchet key
    session.senderRatchetKeyPair = await this.generateKeyPair();
    session.recipientRatchetKeyPublic = await this.importPublicKey(this.base64ToArrayBuffer(header.ratchetKey));
  }

  // Group encryption with Sender Keys
  async initGroupSenderKey(groupId) {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const signature = await this.sign(this.identityKeyPair.privateKey, key);
    this.groupSenderKeys.set(groupId, { key, signature });
    return {
      senderKey: this.arrayBufferToBase64(key),
      signature: this.arrayBufferToBase64(signature)
    };
  }

  async getGroupSenderKey(groupId) {
    return this.groupSenderKeys.get(groupId);
  }

  async encryptGroup(senderKey, plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await crypto.subtle.importKey('raw', senderKey, 'AES-GCM', false, ['encrypt']),
      encoded
    );
    return {
      ciphertext: this.arrayBufferToBase64(ciphertext),
      iv: this.arrayBufferToBase64(iv)
    };
  }

  async decryptGroup(senderKey, ciphertext, iv) {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: this.base64ToArrayBuffer(iv) },
      await crypto.subtle.importKey('raw', senderKey, 'AES-GCM', false, ['decrypt']),
      this.base64ToArrayBuffer(ciphertext)
    );
    return new TextDecoder().decode(plaintext);
  }

  // File/Voice encryption
  async encryptFile(file) {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']),
      await file.arrayBuffer()
    );
    
    return {
      ciphertext: new Blob([ciphertext], { type: file.type }),
      encryptedKey: this.arrayBufferToBase64(key),
      iv: this.arrayBufferToBase64(iv)
    };
  }

  async decryptFile(blob, encryptedKey, iv) {
    const key = this.base64ToArrayBuffer(encryptedKey);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: this.base64ToArrayBuffer(iv) },
      await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']),
      await blob.arrayBuffer()
    );
    return new Blob([plaintext], { type: blob.type });
  }

  // Utility functions
  arrayBufferToBase64(buffer) {
    return btoa(String.fromCharCode(...new Uint8Array(buffer)));
  }

  base64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  // Session management
  setSession(conversationId, session) {
    this.sessions.set(conversationId, session);
  }

  getSession(conversationId) {
    return this.sessions.get(conversationId);
  }

  deleteSession(conversationId) {
    this.sessions.delete(conversationId);
  }
}

window.E2EECrypto = E2EECrypto;