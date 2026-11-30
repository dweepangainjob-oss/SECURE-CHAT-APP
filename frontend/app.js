const socket = io('http://localhost:3000', { auth: { token: '' } });
let token = '';
let currentUser = null;
let currentChat = { type: 'direct', id: null };
let userLanguage = 'en';
let mediaRecorder = null;
let peerConnection = null;
let localStream = null;
const peerConnections = new Map();

let pstnCallActive = false;
let pstnCallSid = null;

const picker = new EmojiButton();
const emojiBtn = document.getElementById('emoji-btn');
picker.on('emoji', emoji => {
  document.getElementById('message').value += emoji;
});
emojiBtn.addEventListener('click', () => picker.togglePicker(emojiBtn));

function validateCredentials(username, password) {
  if (!username || !password) {
    alert("Username and password are required.");
    return false;
  }
  if (username.length < 3 || password.length < 6) {
    alert("Username must be at least 3 characters and password at least 6.");
    return false;
  }
  return true;
}

async function register() {
  const username = document.getElementById('username').value;
  const password = document.getElementById('password').value;
  const language = document.getElementById('reg-language').value;
  if (!validateCredentials(username, password)) return;

  try {
    const res = await fetch('http://localhost:3000/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, language })
    });
    const data = await res.json();
    if (res.ok) {
      alert('Registered successfully!');
    } else {
      alert(data.error || 'Registration failed');
    }
  } catch (err) {
    alert('Registration error: ' + err.message);
  }
}

async function login() {
  const username = document.getElementById('username').value;
  const password = document.getElementById('password').value;
  if (!validateCredentials(username, password)) return;

  try {
    const res = await fetch('http://localhost:3000/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (res.ok) {
      token = data.token;
      currentUser = data.user;
      userLanguage = data.user.language || 'en';
      socket.auth = { token };
      socket.connect();
      document.getElementById('auth').style.display = 'none';
      document.getElementById('chat').style.display = 'block';
      document.getElementById('current-user').textContent = data.user.username;
      loadMessages();
      loadGroups();
      loadStickers();
      loadLanguageSelector();
    } else {
      alert(data.error || 'Login failed');
    }
  } catch (err) {
    alert('Login error: ' + err.message);
  }
}

function parseJwt(token) {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(atob(base64).split('').map(c =>
      '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)
    ).join(''));
    return JSON.parse(json);
  } catch {
    return {};
  }
}

async function loadMessages() {
  try {
    const res = await fetch('http://localhost:3000/api/messages', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const messages = await res.json();
    renderMessages(messages);
  } catch (err) {
    console.error('Load messages error:', err);
  }
}

function renderMessages(messages) {
  const container = document.getElementById('messages');
  container.innerHTML = '';
  messages.forEach(msg => {
    appendMessage(msg);
  });
  container.scrollTop = container.scrollHeight;
}

function appendMessage(msg) {
  const container = document.getElementById('messages');
  const div = document.createElement('div');
  div.className = 'message';
  div.dataset.id = msg.id;

  const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  let contentHtml = '';

  switch (msg.type) {
    case 'text':
      contentHtml = `<span class="msg-text">${escapeHtml(msg.content)}</span>`;
      break;
    case 'voice':
      contentHtml = `<audio controls src="${msg.content}" class="msg-audio"></audio>`;
      break;
    case 'file':
      contentHtml = `<a href="${msg.content}" target="_blank" class="msg-file">
        <span class="file-icon">📎</span> ${msg.metadata?.name || 'File'} (${formatFileSize(msg.metadata?.size)})
      </a>`;
      break;
    case 'sticker':
      contentHtml = `<img src="${msg.content}" class="msg-sticker" alt="${msg.metadata?.name || 'sticker'}">`;
      break;
    case 'location':
      contentHtml = `<div class="msg-location">
        <a href="https://maps.google.com/?q=${msg.metadata.lat},${msg.metadata.lng}" target="_blank">
          📍 ${msg.metadata.name || 'Location'}
        </a>
      </div>`;
      break;
    default:
      contentHtml = `<span>${escapeHtml(msg.content)}</span>`;
  }

  const signatureIcon = msg.signature_valid !== undefined ? (msg.signature_valid ? '✅' : '❌') : '';
  div.innerHTML = `
    <div class="msg-header">
      <span class="msg-user">${escapeHtml(msg.user)}</span>
      <span class="msg-time">${time}</span>
    </div>
    <div class="msg-content">${contentHtml}</div>
    <div class="msg-footer">${signatureIcon}</div>
  `;
  container.appendChild(div);
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function formatFileSize(bytes) {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function sendMessage() {
  const msg = document.getElementById('message').value;
  if (!msg.trim()) return;
  socket.emit('chat_message', { content: msg, type: 'text' });
  document.getElementById('message').value = '';
}

async function recordVoice() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    const audioChunks = [];

    mediaRecorder.ondataavailable = e => audioChunks.push(e.data);

    mediaRecorder.onstop = async () => {
      const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
      const formData = new FormData();
      formData.append('voice', audioBlob, 'voiceMessage.webm');
      formData.append('duration', Math.round(audioBlob.size / 1000));

      try {
        const res = await fetch('http://localhost:3000/api/upload-voice', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData
        });
        const { url } = await res.json();
        socket.emit('chat_message', { content: url, type: 'voice', metadata: { duration: formData.get('duration') } });
      } catch (err) {
        alert('Voice upload failed: ' + err.message);
      }
      stream.getTracks().forEach(t => t.stop());
    };

    mediaRecorder.start();
    document.getElementById('voice-btn').textContent = '🔴 Recording...';
    document.getElementById('voice-btn').disabled = true;
    setTimeout(() => {
      mediaRecorder.stop();
      document.getElementById('voice-btn').textContent = '🎤 Voice';
      document.getElementById('voice-btn').disabled = false;
    }, 30000);
  } catch (err) {
    alert('Microphone access denied or unavailable.');
  }
}

async function uploadFile() {
  const input = document.getElementById('file-input');
  if (!input.files.length) return;
  const file = input.files[0];
  const formData = new FormData();
  formData.append('file', file);

  try {
    const res = await fetch('http://localhost:3000/api/upload-file', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData
    });
    const data = await res.json();
    socket.emit('chat_message', {
      content: data.url,
      type: 'file',
      metadata: { name: data.name, type: data.type, size: data.size }
    });
    input.value = '';
  } catch (err) {
    alert('File upload failed: ' + err.message);
  }
}

function sendSticker(stickerUrl, stickerName) {
  socket.emit('chat_message', {
    content: stickerUrl,
    type: 'sticker',
    metadata: { name: stickerName }
  });
}

async function shareLocation() {
  if (!navigator.geolocation) {
    alert('Geolocation not supported');
    return;
  }
  navigator.geolocation.getCurrentPosition(pos => {
    const { latitude, longitude } = pos.coords;
    socket.emit('chat_message', {
      content: `Location: ${latitude}, ${longitude}`,
      type: 'location',
      metadata: { lat: latitude, lng: longitude, name: 'Current Location' }
    });
  }, err => alert('Location access denied'));
}

async function loadGroups() {
  try {
    const res = await fetch('http://localhost:3000/api/groups', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const groups = await res.json();
    renderGroups(groups);
  } catch (err) {
    console.error('Load groups error:', err);
  }
}

function renderGroups(groups) {
  const container = document.getElementById('groups-list');
  container.innerHTML = '';
  groups.forEach(group => {
    const div = document.createElement('div');
    div.className = 'group-item';
    div.textContent = group.name;
    div.onclick = () => switchToGroup(group.id, group.name);
    container.appendChild(div);
  });
}

function switchToGroup(groupId, groupName) {
  currentChat = { type: 'group', id: groupId };
  document.getElementById('chat-title').textContent = groupName;
  loadGroupMessages(groupId);
  socket.emit('join_group', groupId);
}

async function loadGroupMessages(groupId) {
  try {
    const res = await fetch(`http://localhost:3000/api/groups/${groupId}/messages`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const messages = await res.json();
    renderMessages(messages);
  } catch (err) {
    console.error('Load group messages error:', err);
  }
}

async function createGroup() {
  const name = prompt('Group name:');
  if (!name) return;
  const description = prompt('Description (optional):');
  try {
    const res = await fetch('http://localhost:3000/api/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name, description })
    });
    const data = await res.json();
    if (res.ok) {
      loadGroups();
      switchToGroup(data.id, data.name);
    } else {
      alert(data.error || 'Create group failed');
    }
  } catch (err) {
    alert('Create group error: ' + err.message);
  }
}

async function loadStickers() {
  try {
    const res = await fetch('http://localhost:3000/api/stickers');
    const stickers = await res.json();
    renderStickers(stickers);
  } catch (err) {
    console.error('Load stickers error:', err);
  }
}

function renderStickers(stickers) {
  const container = document.getElementById('stickers-panel');
  container.innerHTML = '';
  stickers.forEach(sticker => {
    const img = document.createElement('img');
    img.src = sticker.image_url;
    img.className = 'sticker-item';
    img.alt = sticker.name;
    img.onclick = () => sendSticker(sticker.image_url, sticker.name);
    container.appendChild(img);
  });
}

async function loadLanguageSelector() {
  try {
    const res = await fetch('http://localhost:3000/api/translation/languages');
    const data = await res.json();
    const select = document.getElementById('language-select');
    select.innerHTML = '';
    data.languages.forEach(lang => {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = lang.name;
      if (lang.code === userLanguage) opt.selected = true;
      select.appendChild(opt);
    });
  } catch (err) {
    console.error('Load languages error:', err);
  }
}

async function translateMessage(text, targetLang) {
  try {
    const res = await fetch('http://localhost:3000/api/translation/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ text, target_lang: targetLang })
    });
    const data = await res.json();
    return data.translatedText;
  } catch (err) {
    console.error('Translation error:', err);
    return text;
  }
}

async function updateLanguage(lang) {
  userLanguage = lang;
  socket.emit('update_language', lang);
  const select = document.getElementById('language-select');
  if (select) select.value = lang;
}

async function startCall(targetUserId, callType) {
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: callType === 'video'
    });
    document.getElementById('local-video').srcObject = localStream;
    document.getElementById('call-modal').style.display = 'flex';

    peerConnection = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' }
      ]
    });

    localStream.getTracks().forEach(track => {
      peerConnection.addTrack(track, localStream);
    });

    peerConnection.onicecandidate = event => {
      if (event.candidate) {
        socket.emit('webrtc_signal', { targetUserId, signal: event.candidate });
      }
    };

    peerConnection.ontrack = event => {
      document.getElementById('remote-video').srcObject = event.streams[0];
    };

    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);
    socket.emit('webrtc_signal', { targetUserId, signal: offer });
    socket.emit('call_user', { targetUserId, callType });
  } catch (err) {
    alert('Call failed: ' + err.message);
  }
}

async function answerCall(callData) {
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: callData.callType === 'video'
    });
    document.getElementById('local-video').srcObject = localStream;
    document.getElementById('call-modal').style.display = 'flex';

    peerConnection = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });

    localStream.getTracks().forEach(track => {
      peerConnection.addTrack(track, localStream);
    });

    peerConnection.onicecandidate = event => {
      if (event.candidate) {
        socket.emit('webrtc_signal', { targetUserId: callData.fromUserId, signal: event.candidate });
      }
    };

    peerConnection.ontrack = event => {
      document.getElementById('remote-video').srcObject = event.streams[0];
    };

    await peerConnection.setRemoteDescription(callData.signal);
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    socket.emit('webrtc_signal', { targetUserId: callData.fromUserId, signal: answer });
    socket.emit('call_response', { targetUserId: callData.fromUserId, accepted: true });
  } catch (err) {
    alert('Answer call failed: ' + err.message);
    socket.emit('call_response', { targetUserId: callData.fromUserId, accepted: false });
  }
}

function endCall() {
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  document.getElementById('call-modal').style.display = 'none';
  socket.emit('end_call', { targetUserId: currentCallTarget });
  currentCallTarget = null;
}

let currentCallTarget = null;

socket.on('chat_message', async (data) => {
  let displayContent = data.content;
  if (data.user_id !== currentUser.userId && data.type === 'text') {
    displayContent = await translateMessage(data.content, userLanguage);
  }
  appendMessage({ ...data, content: displayContent });
  const container = document.getElementById('messages');
  container.scrollTop = container.scrollHeight;
});

socket.on('incoming_call', (data) => {
  currentCallTarget = data.fromUserId;
  const accept = confirm(`${data.fromUsername} is calling (${data.callType}). Accept?`);
  if (accept) {
    answerCall({ ...data, signal: null });
  } else {
    socket.emit('call_response', { targetUserId: data.fromUserId, accepted: false });
  }
});

socket.on('call_response', (data) => {
  if (data.accepted) {
    console.log('Call accepted');
  } else {
    alert('Call declined');
    endCall();
  }
});

socket.on('webrtc_signal', async (data) => {
  if (!peerConnection) return;
  try {
    if (data.signal.type === 'offer') {
      await peerConnection.setRemoteDescription(data.signal);
      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);
      socket.emit('webrtc_signal', { targetUserId: data.fromUserId, signal: answer });
    } else if (data.signal.type === 'answer') {
      await peerConnection.setRemoteDescription(data.signal);
    } else if (data.signal.candidate) {
      await peerConnection.addIceCandidate(data.signal);
    }
  } catch (err) {
    console.error('WebRTC signal error:', err);
  }
});

socket.on('call_ended', () => {
  alert('Call ended');
  endCall();
});

socket.on('user_typing', (data) => {
  showTypingIndicator(data.username);
});

function showTypingIndicator(username) {
  const indicator = document.getElementById('typing-indicator');
  indicator.textContent = `${username} is typing...`;
  indicator.style.display = 'block';
  clearTimeout(window.typingTimeout);
  window.typingTimeout = setTimeout(() => {
    indicator.style.display = 'none';
  }, 3000);
}

document.getElementById('message').addEventListener('input', () => {
  if (currentChat.type === 'group') {
    socket.emit('typing', { groupId: currentChat.id });
  }
});

socket.on('connect', () => {
  console.log('Connected to server');
});

socket.on('disconnect', () => {
  console.log('Disconnected from server');
});

socket.on('connect_error', (err) => {
  console.error('Connection error:', err.message);
});

async function loadPSTNBalance() {
  try {
    const res = await fetch('http://localhost:3000/api/pstn/balance', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await res.json();
    document.getElementById('pstn-balance').textContent = `$${data.balance.toFixed(2)}`;
    renderTransactions(data.transactions || []);
  } catch (err) {
    console.error('Load PSTN balance error:', err);
  }
}

function renderTransactions(transactions) {
  const container = document.getElementById('transactions-list');
  if (!container) return;
  container.innerHTML = '';
  transactions.forEach(t => {
    const div = document.createElement('div');
    div.className = 'transaction-item';
    const typeIcon = t.type === 'topup' ? '💰' : t.type === 'call' ? '📞' : '⚙️';
    div.innerHTML = `
      <span>${typeIcon} ${t.description || t.type} - $${t.amount.toFixed(2)}</span>
      <span class="tx-time">${new Date(t.created_at).toLocaleString()}</span>
    `;
    container.appendChild(div);
  });
}

async function makePSTNCall() {
  const toNumber = document.getElementById('pstn-number').value.trim();
  if (!toNumber) {
    alert('Please enter a phone number');
    return;
  }

  const record = document.getElementById('pstn-record').checked;

  try {
    const res = await fetch('http://localhost:3000/api/pstn/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ to_number: toNumber, record })
    });
    const data = await res.json();
    if (res.ok) {
      pstnCallActive = true;
      pstnCallSid = data.callSid;
      document.getElementById('pstn-call-status').textContent = `Calling ${toNumber}...`;
      document.getElementById('pstn-call-controls').style.display = 'flex';
      document.getElementById('pstn-dialer').style.display = 'none';
      loadPSTNBalance();
    } else {
      alert(data.error || 'Call failed');
    }
  } catch (err) {
    alert('Call error: ' + err.message);
  }
}

async function hangupPSTNCall() {
  if (!pstnCallSid) return;

  try {
    await fetch('http://localhost:3000/api/pstn/hangup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ call_sid: pstnCallSid })
    });
    pstnCallActive = false;
    pstnCallSid = null;
    document.getElementById('pstn-call-status').textContent = 'Call ended';
    document.getElementById('pstn-call-controls').style.display = 'none';
    document.getElementById('pstn-dialer').style.display = 'block';
    loadPSTNBalance();
  } catch (err) {
    alert('Hangup error: ' + err.message);
  }
}

async function addPSTNFunds() {
  const amount = parseFloat(document.getElementById('pstn-add-amount').value);
  if (!amount || amount < 1) {
    alert('Enter a valid amount (minimum $1)');
    return;
  }

  try {
    const res = await fetch('http://localhost:3000/api/pstn/add-funds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount })
    });
    const data = await res.json();
    if (res.ok) {
      alert(`Added $${amount.toFixed(2)} successfully!`);
      document.getElementById('pstn-add-amount').value = '';
      loadPSTNBalance();
    } else {
      alert(data.error || 'Failed to add funds');
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function loadPSTNCalls() {
  try {
    const res = await fetch('http://localhost:3000/api/pstn/calls', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const calls = await res.json();
    const container = document.getElementById('pstn-call-history');
    if (!container) return;
    container.innerHTML = '';
    calls.forEach(call => {
      const div = document.createElement('div');
      div.className = 'call-history-item';
      const duration = call.duration ? `${Math.floor(call.duration / 60)}:${(call.duration % 60).toString().padStart(2, '0')}` : '--:--';
      const cost = call.cost ? `$${parseFloat(call.cost).toFixed(4)}` : '---';
      div.innerHTML = `
        <div class="call-info">
          <span class="call-direction ${call.direction}">${call.direction === 'outbound' ? '➡️' : '⬅️'}</span>
          <span class="call-number">${call.to_number}</span>
          <span class="call-status ${call.status}">${call.status}</span>
        </div>
        <div class="call-meta">
          <span>${duration}</span>
          <span>${cost}</span>
          <span>${new Date(call.started_at).toLocaleString()}</span>
        </div>
      `;
      container.appendChild(div);
    });
  } catch (err) {
    console.error('Load PSTN calls error:', err);
  }
}

function showPSTNDialer() {
  document.getElementById('pstn-dialer').style.display = 'block';
  document.getElementById('pstn-call-controls').style.display = 'none';
}

function formatPhoneNumber(input) {
  let value = input.value.replace(/\D/g, '');
  if (value.startsWith('1') && value.length > 1) {
    value = '+' + value;
  } else if (!value.startsWith('+')) {
    value = '+' + value;
  }
  input.value = value;
}

// ============ MOCK PSTN REAL-TIME EVENT HANDLERS ============

socket.on('pstn_call_created', (call) => {
  console.log('[PSTN] Call created:', call);
  pstnCallSid = call.callSid;
  pstnCallActive = true;
  document.getElementById('pstn-call-status').textContent = `Calling ${call.to}... (${call.mode || 'mock'})`;
  document.getElementById('pstn-call-controls').style.display = 'flex';
  document.getElementById('pstn-dialer').style.display = 'none';
  loadPSTNBalance();
});

socket.on('pstn_status_update', ({ callSid, status, call }) => {
  console.log('[PSTN] Status update:', callSid, status);
  if (callSid !== pstnCallSid) return;
  
  const statusEl = document.getElementById('pstn-call-status');
  const statusLabels = {
    'initiated': 'Initiating...',
    'ringing': '📞 Ringing...',
    'answered': '✅ Connected - Call in progress',
    'completed': '📴 Call ended',
    'failed': '❌ Call failed',
    'busy': '🚫 Line busy',
    'no-answer': '📭 No answer'
  };
  
  if (statusEl) {
    statusEl.textContent = statusLabels[status] || `Status: ${status}`;
    statusEl.className = `pstn-call-status ${status}`;
  }
  
  if (status === 'answered') {
    // Start call timer
    startCallTimer(call.answeredAt);
  }
  
  if (['completed', 'failed', 'busy', 'no-answer'].includes(status)) {
    pstnCallActive = false;
    pstnCallSid = null;
    stopCallTimer();
    setTimeout(() => {
      document.getElementById('pstn-call-controls').style.display = 'none';
      document.getElementById('pstn-dialer').style.display = 'block';
      loadPSTNBalance();
      loadPSTNCalls();
    }, 2000);
  }
});

socket.on('pstn_call_ended', (call) => {
  console.log('[PSTN] Call ended:', call);
  if (call.callSid === pstnCallSid) {
    pstnCallActive = false;
    pstnCallSid = null;
    document.getElementById('pstn-call-status').textContent = `Call ended (${call.duration}s, $${call.cost?.toFixed(4) || '0.0000'})`;
    stopCallTimer();
    setTimeout(() => {
      document.getElementById('pstn-call-controls').style.display = 'none';
      document.getElementById('pstn-dialer').style.display = 'block';
      loadPSTNBalance();
      loadPSTNCalls();
    }, 2000);
  }
});

socket.on('pstn_recording_ready', ({ callSid, recordingUrl }) => {
  console.log('[PSTN] Recording ready:', callSid, recordingUrl);
  // Add recording link to call history
  loadPSTNCalls();
});

socket.on('pstn_incoming_call', (call) => {
  console.log('[PSTN] Incoming call:', call);
  const accept = confirm(`Incoming call from ${call.from}. Accept?`);
  if (accept) {
    // In mock mode, we just simulate answering
    alert('Call answered (simulated)');
  } else {
    // Reject call
    fetch('http://localhost:3000/api/pstn/hangup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ call_sid: call.callSid })
    });
  }
});

let callTimerInterval = null;
let callStartTime = null;

function startCallTimer(answeredAt) {
  callStartTime = answeredAt ? new Date(answeredAt) : new Date();
  callTimerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - callStartTime) / 1000);
    const mins = Math.floor(elapsed / 60).toString().padStart(2, '0');
    const secs = (elapsed % 60).toString().padStart(2, '0');
    const statusEl = document.getElementById('pstn-call-status');
    if (statusEl && statusEl.textContent.includes('Connected')) {
      statusEl.textContent = `✅ Connected - ${mins}:${secs}`;
    }
  }, 1000);
}

function stopCallTimer() {
  if (callTimerInterval) {
    clearInterval(callTimerInterval);
    callTimerInterval = null;
  }
  callStartTime = null;
}