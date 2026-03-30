/* =============================================
   VideoVault — script.js
   Auth: register + login via IndexedDB
   Storage: IndexedDB (videos as Blobs)
============================================= */

// ── STATE ────────────────────────────────────
var currentRole = 'user';   // 'user' | 'admin'
var currentMode = 'login';  // 'login' | 'register'
var currentUser = null;
var selectedFile = null;
var deleteTargetId = null;
var db = null;
var urlCache = {};

// ── INDEXEDDB SETUP ──────────────────────────
function openDB() {
  return new Promise(function(resolve, reject) {
    var req = indexedDB.open('videovault_v2', 1);
    req.onupgradeneeded = function(e) {
      var d = e.target.result;
      // accounts store: { id, email, passwordHash, name, role }
      if (!d.objectStoreNames.contains('accounts')) {
        var accs = d.createObjectStore('accounts', { keyPath: 'id' });
        accs.createIndex('email_role', ['email', 'role'], { unique: true });
      }
      // videos store
      if (!d.objectStoreNames.contains('videos')) {
        d.createObjectStore('videos', { keyPath: 'id' });
      }
    };
    req.onsuccess = function(e) { resolve(e.target.result); };
    req.onerror   = function(e) { reject(e.target.error); };
  });
}

// ── ACCOUNT DB OPS ───────────────────────────
function dbFindAccount(email, role) {
  return new Promise(function(resolve, reject) {
    var tx  = db.transaction('accounts', 'readonly');
    var idx = tx.objectStore('accounts').index('email_role');
    var req = idx.get([email.toLowerCase(), role]);
    req.onsuccess = function() { resolve(req.result || null); };
    req.onerror   = function() { reject(req.error); };
  });
}

function dbSaveAccount(account) {
  return new Promise(function(resolve, reject) {
    var tx  = db.transaction('accounts', 'readwrite');
    var req = tx.objectStore('accounts').put(account);
    req.onsuccess = function() { resolve(); };
    req.onerror   = function() { reject(req.error); };
  });
}

// ── VIDEO DB OPS ─────────────────────────────
function dbGetAllVideos() {
  return new Promise(function(resolve, reject) {
    var tx  = db.transaction('videos', 'readonly');
    var req = tx.objectStore('videos').getAll();
    req.onsuccess = function() { resolve(req.result || []); };
    req.onerror   = function() { reject(req.error); };
  });
}

function dbPutVideo(record) {
  return new Promise(function(resolve, reject) {
    var tx  = db.transaction('videos', 'readwrite');
    var req = tx.objectStore('videos').put(record);
    req.onsuccess = function() { resolve(); };
    req.onerror   = function() { reject(req.error); };
  });
}

function dbDeleteVideo(id) {
  return new Promise(function(resolve, reject) {
    var tx  = db.transaction('videos', 'readwrite');
    var req = tx.objectStore('videos').delete(id);
    req.onsuccess = function() { resolve(); };
    req.onerror   = function() { reject(req.error); };
  });
}

// ── SIMPLE HASH (SHA-256 via WebCrypto) ──────
async function hashPassword(password) {
  var enc  = new TextEncoder();
  var data = enc.encode(password);
  var buf  = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf)).map(function(b) {
    return b.toString(16).padStart(2, '0');
  }).join('');
}

// ── SESSION ───────────────────────────────────
function getSession()   { try { return JSON.parse(sessionStorage.getItem('vv_user')); } catch { return null; } }
function saveSession(u) { sessionStorage.setItem('vv_user', JSON.stringify(u)); }
function clearSession() { sessionStorage.removeItem('vv_user'); }

// ── PAGE ROUTER ───────────────────────────────
function showPage(id) {
  document.querySelectorAll('.page').forEach(function(p) { p.classList.remove('active'); });
  document.getElementById(id).classList.add('active');
}

// ── ROLE SWITCH ───────────────────────────────
function switchRole(role) {
  currentRole = role;
  document.querySelectorAll('.tab-btn').forEach(function(b, i) {
    b.classList.toggle('active', (i === 0 && role === 'user') || (i === 1 && role === 'admin'));
  });
  clearAuthMessages();
}

// ── MODE SWITCH (login / register) ───────────
function switchMode(mode) {
  currentMode = mode;
  document.querySelectorAll('.mode-btn').forEach(function(b, i) {
    b.classList.toggle('active', (i === 0 && mode === 'login') || (i === 1 && mode === 'register'));
  });

  var isReg = mode === 'register';
  document.getElementById('nameGroup').style.display    = isReg ? 'block' : 'none';
  document.getElementById('confirmGroup').style.display = isReg ? 'block' : 'none';
  document.getElementById('authSubmitBtn').textContent  = isReg ? 'Create Account →' : 'Sign In →';
  document.getElementById('switchText').textContent     = isReg ? 'Already have an account?' : "Don't have an account?";
  document.getElementById('switchLink').textContent     = isReg ? 'Sign in' : 'Create one';
  document.getElementById('switchLink').onclick = function() {
    switchMode(isReg ? 'login' : 'register'); return false;
  };
  clearAuthMessages();
  // clear fields
  ['authName','authEmail','authPassword','authConfirm'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
}

function clearAuthMessages() {
  document.getElementById('authError').classList.add('hidden');
  document.getElementById('authSuccess').classList.add('hidden');
}

// ── PASSWORD TOGGLE ───────────────────────────
function togglePwd(inputId, btn) {
  var inp = document.getElementById(inputId);
  inp.type        = inp.type === 'password' ? 'text'  : 'password';
  btn.textContent = inp.type === 'password' ? 'Show'  : 'Hide';
}

// ── HANDLE AUTH (register OR login) ──────────
async function handleAuth() {
  var errEl  = document.getElementById('authError');
  var succEl = document.getElementById('authSuccess');
  errEl.classList.add('hidden');
  succEl.classList.add('hidden');

  var email    = (document.getElementById('authEmail').value    || '').trim().toLowerCase();
  var password =  document.getElementById('authPassword').value || '';

  if (!email)    { showErr(errEl, 'Please enter your email address.'); return; }
  if (!isValidEmail(email)) { showErr(errEl, 'Please enter a valid email address.'); return; }
  if (!password) { showErr(errEl, 'Please enter a password.'); return; }

  if (currentMode === 'register') {
    await doRegister(email, password, errEl, succEl);
  } else {
    await doLogin(email, password, errEl);
  }
}

async function doRegister(email, password, errEl, succEl) {
  var name    = (document.getElementById('authName').value    || '').trim();
  var confirm =  document.getElementById('authConfirm').value || '';

  if (!name)             { showErr(errEl, 'Please enter your full name.'); return; }
  if (password.length < 6) { showErr(errEl, 'Password must be at least 6 characters.'); return; }
  if (password !== confirm) { showErr(errEl, 'Passwords do not match.'); return; }

  // Check duplicate
  var existing = await dbFindAccount(email, currentRole);
  if (existing) { showErr(errEl, 'An account with this email already exists for ' + currentRole + '.'); return; }

  var hash = await hashPassword(password);
  var account = {
    id:           currentRole + '_' + Date.now(),
    email:        email,
    passwordHash: hash,
    name:         name,
    role:         currentRole
  };
  await dbSaveAccount(account);

  showSucc(succEl, 'Account created! You can now sign in.');
  // auto-switch to login
  setTimeout(function() { switchMode('login'); }, 1500);
}

async function doLogin(email, password, errEl) {
  var account = await dbFindAccount(email, currentRole);
  if (!account) { showErr(errEl, 'No ' + currentRole + ' account found with this email.'); shakeForm(); return; }

  var hash = await hashPassword(password);
  if (hash !== account.passwordHash) { showErr(errEl, 'Incorrect password. Please try again.'); shakeForm(); return; }

  currentUser = { id: account.id, email: account.email, name: account.name, role: account.role };
  saveSession(currentUser);
  enterApp();
}

function enterApp() {
  var greetName = currentUser.name || currentUser.email;
  if (currentUser.role === 'admin') {
    document.getElementById('adminGreet').textContent = '👤 ' + greetName;
    renderAdminGrid();
    showPage('adminPage');
  } else {
    document.getElementById('userGreet').textContent = '👤 ' + greetName;
    renderUserGrid();
    showPage('userPage');
  }
}

function shakeForm() {
  var form = document.querySelector('.login-form-wrap');
  form.style.animation = 'none';
  setTimeout(function() { form.style.animation = 'shake 0.4s ease'; }, 10);
}

document.addEventListener('keydown', function(e) {
  if (e.key === 'Enter' && document.getElementById('authPage').classList.contains('active')) handleAuth();
});

// ── LOGOUT ────────────────────────────────────
function logout() {
  currentUser = null; selectedFile = null;
  clearSession();
  showPage('authPage');
  switchMode('login');
}

// ── FILE SELECT & DRAG-DROP ───────────────────
function handleFileSelect(e) {
  var file = e.target.files[0];
  if (file) setSelectedFile(file);
}

function setSelectedFile(file) {
  if (!file.type.startsWith('video/')) { alert('Please select a valid video file (MP4, WebM, OGG).'); return; }
  selectedFile = file;
  var url = URL.createObjectURL(file);
  document.getElementById('filePreview').src = url;
  document.getElementById('fileName').textContent = file.name + '  —  ' + formatSize(file.size);
  document.getElementById('filePreviewWrap').classList.remove('hidden');
  document.getElementById('uploadError').classList.add('hidden');
  document.getElementById('uploadSuccess').classList.add('hidden');
}

window.addEventListener('DOMContentLoaded', function() {
  var dz = document.getElementById('dropZone');
  if (!dz) return;
  dz.addEventListener('dragover',  function(e) { e.preventDefault(); dz.classList.add('drag-over'); });
  dz.addEventListener('dragleave', function()  { dz.classList.remove('drag-over'); });
  dz.addEventListener('drop', function(e) {
    e.preventDefault(); dz.classList.remove('drag-over');
    var file = e.dataTransfer.files[0];
    if (file) setSelectedFile(file);
  });
});

// ── UPLOAD VIDEO ─────────────────────────────
async function uploadVideo() {
  var title  = document.getElementById('videoTitle').value.trim();
  var desc   = document.getElementById('videoDesc').value.trim();
  var errEl  = document.getElementById('uploadError');
  var succEl = document.getElementById('uploadSuccess');
  var btn    = document.querySelector('.upload-panel .btn-primary');

  errEl.classList.add('hidden');
  succEl.classList.add('hidden');

  if (!selectedFile) { showErr(errEl, 'Please select a video file first.'); return; }
  if (!title)         { showErr(errEl, 'Please enter a video title.'); return; }

  btn.disabled = true;
  btn.textContent = 'Reading file…';

  try {
    var blob = await readFileAsBlob(selectedFile, function(pct) {
      btn.textContent = pct < 100 ? 'Uploading… ' + pct + '%' : 'Saving…';
    });

    var record = {
      id:        'v_' + Date.now(),
      title:     title,
      desc:      desc,
      blob:      blob,
      type:      selectedFile.type,
      size:      selectedFile.size,
      uploadedBy: currentUser.email,
      date:      new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    };

    await dbPutVideo(record);

    document.getElementById('videoTitle').value     = '';
    document.getElementById('videoDesc').value      = '';
    document.getElementById('filePreview').src      = '';
    document.getElementById('filePreviewWrap').classList.add('hidden');
    document.getElementById('videoFileInput').value = '';
    selectedFile = null;
    btn.disabled = false;
    btn.textContent = 'Upload Video';
    showSucc(succEl, '"' + title + '" uploaded successfully!');
    renderAdminGrid();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Upload Video';
    showErr(errEl, 'Upload failed: ' + (err.message || 'Please try again.'));
    console.error(err);
  }
}

function readFileAsBlob(file, onProgress) {
  return new Promise(function(resolve, reject) {
    var reader = new FileReader();
    reader.onprogress = function(e) {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 90));
    };
    reader.onload = function(e) {
      onProgress(100);
      resolve(new Blob([e.target.result], { type: file.type }));
    };
    reader.onerror = function() { reject(new Error('Could not read file.')); };
    reader.readAsArrayBuffer(file);
  });
}

// ── DELETE ────────────────────────────────────
function askDelete(id) {
  deleteTargetId = id;
  document.getElementById('deleteModal').classList.remove('hidden');
}

async function confirmDelete() {
  if (!deleteTargetId) return;
  if (urlCache[deleteTargetId]) { URL.revokeObjectURL(urlCache[deleteTargetId]); delete urlCache[deleteTargetId]; }
  await dbDeleteVideo(deleteTargetId);
  deleteTargetId = null;
  closeDeleteModal();
  renderAdminGrid();
}

function closeDeleteModal() {
  document.getElementById('deleteModal').classList.add('hidden');
  deleteTargetId = null;
}

// ── BLOB URL CACHE ────────────────────────────
function getBlobUrl(video) {
  if (!urlCache[video.id]) urlCache[video.id] = URL.createObjectURL(video.blob);
  return urlCache[video.id];
}

// ── RENDER USER GRID ──────────────────────────
async function renderUserGrid() {
  var grid  = document.getElementById('userVideoGrid');
  var badge = document.getElementById('videoCount');
  grid.innerHTML = '<div class="empty-state">Loading videos…</div>';
  var videos = await dbGetAllVideos();
  badge.textContent = videos.length + ' video' + (videos.length !== 1 ? 's' : '');
  if (!videos.length) { grid.innerHTML = '<div class="empty-state">No videos available yet. Check back soon!</div>'; return; }
  grid.innerHTML = videos.map(function(v, i) {
    return '<div class="video-card" onclick="openModal(\'' + v.id + '\')" style="animation-delay:' + (i*0.07) + 's">'
      + '<div class="card-thumb"><video src="' + getBlobUrl(v) + '" muted preload="metadata"></video>'
      + '<div class="play-overlay"><div class="play-btn">&#9654;</div></div></div>'
      + '<div class="card-body"><div class="card-title">' + escHtml(v.title) + '</div>'
      + (v.desc ? '<div class="card-desc">' + escHtml(v.desc) + '</div>' : '')
      + '<div class="card-date">' + v.date + ' &middot; ' + formatSize(v.size) + '</div>'
      + '</div></div>';
  }).join('');
}

// ── RENDER ADMIN GRID ─────────────────────────
async function renderAdminGrid() {
  var grid  = document.getElementById('adminVideoGrid');
  var badge = document.getElementById('adminVideoCount');
  grid.innerHTML = '<div class="empty-state">Loading…</div>';
  var videos = await dbGetAllVideos();
  badge.textContent = videos.length + ' video' + (videos.length !== 1 ? 's' : '');
  if (!videos.length) { grid.innerHTML = '<div class="empty-state">No videos uploaded yet.</div>'; return; }
  grid.innerHTML = videos.map(function(v, i) {
    return '<div class="video-card" style="animation-delay:' + (i*0.07) + 's">'
      + '<div class="card-thumb" onclick="openAdminPreview(\'' + v.id + '\')">'
      + '<video src="' + getBlobUrl(v) + '" muted preload="metadata"></video>'
      + '<div class="play-overlay"><div class="play-btn">&#9654;</div></div></div>'
      + '<div class="card-body"><div class="card-title">' + escHtml(v.title) + '</div>'
      + (v.desc ? '<div class="card-desc">' + escHtml(v.desc) + '</div>' : '')
      + '<div class="card-date">' + v.date + ' &middot; ' + formatSize(v.size) + '</div></div>'
      + '<div class="card-actions"><button class="btn-delete" onclick="askDelete(\'' + v.id + '\')">&#128465; Delete</button></div>'
      + '</div>';
  }).join('');
}

// ── VIDEO MODAL ───────────────────────────────
async function openModal(id) {
  var videos = await dbGetAllVideos();
  var video  = videos.find(function(v) { return v.id === id; });
  if (!video) return;
  document.getElementById('modalVideo').src         = getBlobUrl(video);
  document.getElementById('modalTitle').textContent = video.title;
  document.getElementById('modalDesc').textContent  = video.desc || '';
  document.getElementById('videoModal').classList.remove('hidden');
  document.getElementById('modalVideo').play().catch(function() {});
}

function openAdminPreview(id) { openModal(id); }

function closeModal() {
  var vid = document.getElementById('modalVideo');
  vid.pause(); vid.src = '';
  document.getElementById('videoModal').classList.add('hidden');
}

document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') { closeModal(); closeDeleteModal(); }
});

// ── HELPERS ───────────────────────────────────
function showErr(el, msg)  { el.textContent = msg; el.classList.remove('hidden'); }
function showSucc(el, msg) {
  el.textContent = msg; el.classList.remove('hidden');
  setTimeout(function() { el.classList.add('hidden'); }, 4000);
}
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function isValidEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1048576)    return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
  return (bytes / 1073741824).toFixed(2) + ' GB';
}

// ── INIT ──────────────────────────────────────
(async function init() {
  try {
    db = await openDB();
  } catch (err) {
    alert('Browser storage unavailable. Please allow IndexedDB and reload.');
    console.error(err); return;
  }

  var session = getSession();
  if (session) {
    currentUser = session;
    enterApp();
  } else {
    showPage('authPage');
    switchMode('login');
  }
})();
