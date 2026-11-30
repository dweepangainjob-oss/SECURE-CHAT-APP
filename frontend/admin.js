const API_BASE = 'http://localhost:3000';
let token = localStorage.getItem('adminToken');

function authHeaders() {
  return {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    }
  };
}

async function adminLogin() {
  const username = document.getElementById('admin-username').value;
  const password = document.getElementById('admin-password').value;
  try {
    const res = await fetch(`${API_BASE}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (res.ok && data.user.role === 'admin') {
      token = data.token;
      localStorage.setItem('adminToken', token);
      document.getElementById('admin-login').style.display = 'none';
      document.getElementById('admin-dashboard').style.display = 'block';
      loadAllData();
    } else {
      alert(data.error || 'Admin access required');
    }
  } catch (err) {
    alert('Login error: ' + err.message);
  }
}

async function loadAllData() {
  await Promise.all([
    loadUsers(),
    loadMessages(),
    loadVoices(),
    loadGroups(),
    loadStickers(),
    loadCalls(),
    loadWeRunChallenges(),
    loadPSTNCalls(),
    loadPSTNBalances(),
    loadPSTNTransactions()
  ]);
}

async function loadUsers() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/users`, authHeaders());
    const users = await res.json();
    renderList('user-list', users, u => `
      <div class="admin-item">
        <span>ID: ${u.id}, ${u.username} (${u.role}) - ${u.language}</span>
        <button onclick="deleteUser(${u.id}, this)">🗑 Delete</button>
        <button onclick="promoteUser(${u.id})">⬆ Promote</button>
      </div>
    `);
  } catch (err) {
    console.error('Load users error:', err);
  }
}

async function loadMessages() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/messages`, authHeaders());
    const messages = await res.json();
    renderList('message-list', messages, m => `
      <div class="admin-item">
        <span>${m.username}: ${m.content.substring(0,50)}... ${m.signature_valid ? '✅' : '❌'} (${new Date(m.timestamp).toLocaleString()})</span>
      </div>
    `);
  } catch (err) {
    console.error('Load messages error:', err);
  }
}

async function loadVoices() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/voices`, authHeaders());
    const voices = await res.json();
    renderList('voice-list', voices, v => `
      <div class="admin-item">
        <div>
          <span>${v.username} - ${new Date(v.timestamp).toLocaleString()}</span>
          <audio controls src="${v.file_url}" style="width:200px;margin-left:10px;"></audio>
        </div>
      </div>
    `);
  } catch (err) {
    console.error('Load voices error:', err);
  }
}

async function loadGroups() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/groups`, authHeaders());
    const groups = await res.json();
    renderList('group-list', groups, g => `
      <div class="admin-item">
        <span>${g.name} (${g.is_private ? 'Private' : 'Public'}) - Creator: ${g.creator_id}</span>
        <button onclick="deleteGroup(${g.id}, this)">🗑 Delete</button>
      </div>
    `);
  } catch (err) {
    console.error('Load groups error:', err);
  }
}

async function loadStickers() {
  try {
    const res = await fetch(`${API_BASE}/api/stickers`);
    const stickers = await res.json();
    renderList('sticker-list', stickers, s => `
      <div class="admin-item">
        <img src="${s.image_url}" style="width:40px;height:40px;vertical-align:middle;margin-right:10px;">
        <span>${s.name} (${s.pack})</span>
        <button onclick="deleteSticker(${s.id}, this)">🗑 Delete</button>
      </div>
    `);
  } catch (err) {
    console.error('Load stickers error:', err);
  }
}

async function loadCalls() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/calls`, authHeaders());
    const calls = await res.json();
    renderList('call-list', calls, c => `
      <div class="admin-item">
        <span>${c.caller_username} → ${c.callee_username} (${c.call_type}) - ${c.status} - ${c.duration}s - ${new Date(c.started_at).toLocaleString()}</span>
      </div>
    `);
  } catch (err) {
    console.error('Load calls error:', err);
  }
}

async function loadWeRunChallenges() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/werun/challenges`, authHeaders());
    const challenges = await res.json();
    renderList('challenge-list', challenges, c => `
      <div class="admin-item">
        <span>${c.name} (${c.start_date} to ${c.end_date}) - Target: ${c.target_steps}</span>
        <button onclick="deleteChallenge(${c.id}, this)">🗑 Delete</button>
      </div>
    `);
  } catch (err) {
    console.error('Load challenges error:', err);
  }
}

async function deleteUser(id, btn) {
  if (!confirm('Delete this user?')) return;
  try {
    const res = await fetch(`${API_BASE}/api/admin/users/${id}`, {
      method: 'DELETE',
      ...authHeaders()
    });
    if (res.ok) btn.closest('.admin-item').remove();
    else alert('Failed to delete user');
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function deleteGroup(id, btn) {
  if (!confirm('Delete this group?')) return;
  try {
    const res = await fetch(`${API_BASE}/api/admin/groups/${id}`, {
      method: 'DELETE',
      ...authHeaders()
    });
    if (res.ok) btn.closest('.admin-item').remove();
    else alert('Failed to delete group');
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function deleteSticker(id, btn) {
  if (!confirm('Delete this sticker?')) return;
  try {
    const res = await fetch(`${API_BASE}/api/admin/stickers/${id}`, {
      method: 'DELETE',
      ...authHeaders()
    });
    if (res.ok) btn.closest('.admin-item').remove();
    else alert('Failed to delete sticker');
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function deleteChallenge(id, btn) {
  if (!confirm('Delete this challenge?')) return;
  try {
    const res = await fetch(`${API_BASE}/api/admin/werun/challenges/${id}`, {
      method: 'DELETE',
      ...authHeaders()
    });
    if (res.ok) btn.closest('.admin-item').remove();
    else alert('Failed to delete challenge');
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function promoteUser(id) {
  try {
    const res = await fetch(`${API_BASE}/api/admin/users/${id}/promote`, {
      method: 'POST',
      ...authHeaders()
    });
    if (res.ok) loadUsers();
    else alert('Failed to promote user');
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

function renderList(containerId, items, renderer) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';
  items.forEach(item => {
    const div = document.createElement('div');
    div.innerHTML = renderer(item);
    container.appendChild(div.firstElementChild);
  });
}

document.getElementById('create-sticker-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const formData = new FormData(e.target);
  try {
    const res = await fetch(`${API_BASE}/api/stickers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData
    });
    if (res.ok) {
      e.target.reset();
      loadStickers();
    } else {
      alert('Failed to create sticker');
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
});

document.getElementById('create-challenge-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  try {
    const res = await fetch(`${API_BASE}/api/admin/werun/challenges`, {
      method: 'POST',
      ...authHeaders(),
      body: JSON.stringify(data)
    });
    if (res.ok) {
      e.target.reset();
      loadWeRunChallenges();
    } else {
      alert('Failed to create challenge');
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
});

async function loadPSTNCalls() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/pstn/calls`, authHeaders());
    const calls = await res.json();
    renderList('pstn-call-list', calls, c => `
      <div class="admin-item">
        <span>${c.username}: ${c.from_number} → ${c.to_number} (${c.direction}) - ${c.status} - ${c.duration}s - $${c.cost} - ${new Date(c.started_at).toLocaleString()}</span>
      </div>
    `);
  } catch (err) {
    console.error('Load PSTN calls error:', err);
  }
}

async function loadPSTNBalances() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/pstn/balances`, authHeaders());
    const balances = await res.json();
    renderList('pstn-balance-list', balances, b => `
      <div class="admin-item">
        <span>${b.username}: $${parseFloat(b.balance).toFixed(2)} ${b.currency}</span>
        <button onclick="adjustBalance(${b.user_id}, this)">💰 Adjust</button>
      </div>
    `);
  } catch (err) {
    console.error('Load PSTN balances error:', err);
  }
}

async function loadPSTNTransactions() {
  try {
    const res = await fetch(`${API_BASE}/api/admin/pstn/transactions`, authHeaders());
    const transactions = await res.json();
    renderList('pstn-transaction-list', transactions, t => `
      <div class="admin-item">
        <span>${t.username}: ${t.type} - $${parseFloat(t.amount).toFixed(2)} - ${t.status} - ${t.provider} - ${new Date(t.created_at).toLocaleString()}</span>
      </div>
    `);
  } catch (err) {
    console.error('Load PSTN transactions error:', err);
  }
}

async function adjustBalance(userId, btn) {
  const amount = parseFloat(prompt('Enter amount (positive to add, negative to subtract):'));
  if (isNaN(amount)) return;
  const reason = prompt('Reason for adjustment:') || 'Admin adjustment';
  try {
    const res = await fetch(`${API_BASE}/api/admin/pstn/balances/${userId}/adjust`, {
      method: 'POST',
      ...authHeaders(),
      body: JSON.stringify({ amount, reason })
    });
    if (res.ok) loadPSTNBalances();
    else alert('Failed to adjust balance');
  } catch (err) {
    alert('Error: ' + err.message);
  }
}