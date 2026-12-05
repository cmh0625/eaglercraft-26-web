// ============================================================
//  Eaglercraft 云存档系统 v5 — 三层密码架构
//  Layer 1 普通人：什么密码都没有，只能正常玩
//  Layer 2 好友：  按 Ctrl+Shift+M 输分享密码 → 能上传/下载存档
//  Layer 3 管理员：好友界面里点"管理员设置" → 输管理员密码 → 全部功能
// ============================================================

// 管理员配置 — 由 setup.html 生成
const ADMIN_CONFIG = {
  // 管理员密码（深密码）的 SHA-256 哈希
  ADMIN_PASSWORD_HASH: '20cf7d14947f64984c98ebf424aedf6aeafb3fb6220ff201a3e00b9ec9d0bd82a',
  // 用管理员密码加密后的 GitHub Token
  ENCRYPTED_TOKEN: '/dA/2QPf4Sn2RW1kdxDpISAyFBhzNiK2U1L+TXcorsoXcpE8G3MxzoNmv2YWpujiEI4FMBGryLITNCG10dnqa3F4HY=',
  GIST_ID: 'autocreate',
  GIST_OWNER: 'cmh0625',
  DB_NAME: 'eaglercraft-worlds',
};

// 分享密码（好友层，简单的短密码）
const SHARE_PASSWORD = 'eagle26';  // ← 改成你想要的短密码

(function () {
  'use strict';

  let db = null;
  let decryptedToken = null;
  let adminUnlocked = false;
  let friendUnlocked = false;

  // ---------- 加密工具 ----------
  async function sha256(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  async function deriveKey(pwd) {
    const mat = await crypto.subtle.importKey('raw', new TextEncoder().encode(pwd), { name: 'PBKDF2' }, false, ['deriveKey']);
    return crypto.subtle.deriveKey({
      name: 'PBKDF2', salt: new TextEncoder().encode('eaglercraft-cloud-save-salt-v1'),
      iterations: 100000, hash: 'SHA-256'
    }, mat, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function decryptAdminToken(pwd) {
    if (!ADMIN_CONFIG.ENCRYPTED_TOKEN) throw new Error('云同步未配置');
    const key = await deriveKey(pwd);
    const raw = atob(ADMIN_CONFIG.ENCRYPTED_TOKEN);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const iv = bytes.slice(0, 12);
    const ciphertext = bytes.slice(12);
    const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return new TextDecoder().decode(dec);
  }

  // ---------- 认证 ----------
  async function unlockFriend(pwd) {
    const hash = await sha256(pwd);
    if (hash !== await sha256(SHARE_PASSWORD)) throw new Error('分享密码错误');
    friendUnlocked = true;
  }
  async function unlockAdmin(pwd) {
    const hash = await sha256(pwd);
    if (hash !== ADMIN_CONFIG.ADMIN_PASSWORD_HASH) throw new Error('管理员密码错误');
    adminUnlocked = true;
    try { decryptedToken = await decryptAdminToken(pwd); } catch (e) { decryptedToken = null; }
  }
  function canUseCloud() { return friendUnlocked || adminUnlocked; }
  function canUseFullCloud() { return adminUnlocked; }

  // ---------- IndexedDB ----------
  function openDB() {
    if (db) return Promise.resolve(db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(ADMIN_CONFIG.DB_NAME, 1);
      req.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('worlds')) d.createObjectStore('worlds', { keyPath: 'id' });
      };
      req.onsuccess = () => { db = req.result; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }
  function saveWorld(world) {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction('worlds', 'readwrite');
      tx.objectStore('worlds').put({
        id: world.id || 'w-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        name: world.name || '世界',
        data: world.data || world,
        savedAt: Date.now()
      });
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    }));
  }
  function getAllWorlds() {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction('worlds', 'readonly');
      const req = tx.objectStore('worlds').getAll();
      req.onsuccess = () => resolve(req.result || []); req.onerror = () => reject(req.error);
    }));
  }
  function deleteWorld(id) {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction('worlds', 'readwrite');
      tx.objectStore('worlds').delete(id);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    }));
  }

  // ---------- GitHub Gist API ----------
  async function githubFetch(path, opts = {}) {
    if (!decryptedToken) throw new Error('管理员密码未解锁');
    const res = await fetch('https://api.github.com' + path, {
      ...opts,
      headers: {
        'Authorization': `Bearer ${decryptedToken}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(opts.headers || {})
      }
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`GitHub ${res.status}: ${body.slice(0, 200)}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }
  function genShareCode() {
    const chars = '23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
  }

  // ---------- 好友层：分享密码解锁后 ----------
  // 好友层也能上传下载 — 但只能通过取件码恢复，不能看管理员列表
  // ---------- 好友层：上传带密码 ----------
  // 上传时好友自己设密码 → 存档数据用密码 AES-GCM 加密
  // 下载时输入同一个密码才能解密
  async function encryptWithPassword(data, pwd) {
    const key = await deriveKey(pwd);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(data));
    const combined = new Uint8Array(iv.length + encrypted.byteLength);
    combined.set(iv, 0); combined.set(new Uint8Array(encrypted), iv.length);
    let binary = '';
    combined.forEach(b => binary += String.fromCharCode(b));
    return btoa(binary);
  }
  async function decryptWithPassword(b64, pwd) {
    const key = await deriveKey(pwd);
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const iv = bytes.slice(0, 12);
    const ciphertext = bytes.slice(12);
    const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return new TextDecoder().decode(dec);
  }

  async function uploadByFriend(world, sharePwd) {
    if (!canUseFullCloud()) throw new Error('请先由管理员解锁 Token');
    const code = genShareCode();
    const worldJson = JSON.stringify(world);
    const encryptedWorld = await encryptWithPassword(worldJson, sharePwd);
    const payload = { encrypted: true, world: encryptedWorld, code, createdAt: Date.now() };
    const filename = `save-${code}-${Date.now()}.json`;
    const gist = await githubFetch('/gists', {
      method: 'POST',
      body: JSON.stringify({
        description: `Eaglercraft 存档 [${code}]`,
        public: false,
        files: { [filename]: { content: JSON.stringify(payload) } }
      })
    });
    return { code, url: gist.html_url, gistId: gist.id };
  }
  async function recoverByCode(code, sharePwd) {
    if (!canUseFullCloud()) throw new Error('请先由管理员解锁 Token');
    const gists = await githubFetch(`/users/${ADMIN_CONFIG.GIST_OWNER}/gists?per_page=100`);
    const filenameMatch = new RegExp(`save-${code}-.*\\.json$`);
    for (const gist of gists) {
      const matchedFile = Object.keys(gist.files).find(f => filenameMatch.test(f));
      if (matchedFile) {
        const g = await githubFetch(`/gists/${gist.id}`);
        const payload = JSON.parse(g.files[matchedFile].content);
        if (payload.encrypted) {
          const json = await decryptWithPassword(payload.world, sharePwd);
          payload.world = JSON.parse(json);
        }
        return payload;
      }
    }
    throw new Error('取件码不存在');
  }

  // ---------- 管理员层 ----------
  async function listAllCloudSaves() {
    if (!canUseFullCloud()) throw new Error('需要管理员权限');
    const all = []; let page = 1;
    while (true) {
      const gists = await githubFetch(`/users/${ADMIN_CONFIG.GIST_OWNER}/gists?per_page=100&page=${page}`);
      all.push(...gists.filter(g => Object.keys(g.files).some(f => f.startsWith('save-'))));
      if (gists.length < 100) break;
      page++;
    }
    return all;
  }
  async function deleteCloudSave(id) {
    if (!canUseFullCloud()) throw new Error('需要管理员权限');
    return githubFetch(`/gists/${id}`, { method: 'DELETE' });
  }

  // ---------- 导出/导入 ----------
  function exportToFile() {
    return getAllWorlds().then(worlds => {
      const blob = new Blob([JSON.stringify(worlds, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `eaglercraft-saves-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      return worlds.length;
    });
  }
  function importFromFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          const worlds = Array.isArray(data) ? data : [data];
          Promise.all(worlds.map(w => saveWorld(w))).then(() => resolve(worlds.length)).catch(reject);
        } catch (e) { reject(new Error('文件格式错误')); }
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
  }

  // ---------- 游戏存档钩子 ----------
  function hookGameStorage() {
    try {
      const origSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        try {
          if (typeof key === 'string' && /(^|_|-)(world|save|level|chunk)(_|-|$)/i.test(key)) {
            saveWorld({ id: 'auto-' + key, name: '[自动] ' + key, data: typeof value === 'string' ? value : String(value) }).catch(() => {});
          }
        } catch (e) {}
        return origSet.apply(this, arguments);
      };
    } catch (e) {}
  }

  // ============================================================
  //  UI 面板
  // ============================================================
  function buildMainPanel() {
    // 如果已有面板，删掉重建
    const existing = document.getElementById('cloud-save-panel');
    if (existing) existing.remove();

    const panel = document.createElement('div');
    panel.id = 'cloud-save-panel';
    panel.innerHTML = `
      <style>
        #cloud-save-panel{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:400px;max-height:85vh;overflow-y:auto;background:rgba(15,15,18,.98);color:#eee;border:1px solid #444;border-radius:10px;padding:18px;font-family:monospace;font-size:13px;z-index:99999;box-shadow:0 8px 30px rgba(0,0,0,.8)}
        #cloud-save-panel button{background:#222;color:#eee;border:1px solid #444;padding:8px 12px;cursor:pointer;border-radius:5px;font-family:monospace;font-size:12px;width:100%;text-align:left;margin-bottom:6px;transition:background .15s}
        #cloud-save-panel button:hover{background:#333}
        #cloud-save-panel button.cloud{background:#154}
        #cloud-save-panel button.cloud:hover{background:#175}
        #cloud-save-panel button.admin{background:#323;border-color:#633}
        #cloud-save-panel button.admin:hover{background:#423}
        #cloud-save-panel button.danger{background:#522}
        #cloud-save-panel button.danger:hover{background:#622}
        #cloud-save-panel hr{border:none;border-top:1px solid #333;margin:12px 0}
        #cloud-save-panel input{width:100%;padding:8px;background:#111;border:1px solid #444;color:#eee;border-radius:5px;font-family:monospace;font-size:13px;box-sizing:border-box}
        #cloud-save-panel .code-box{background:#0a0a0a;border:2px dashed #2a6;border-radius:8px;padding:20px;text-align:center;margin:10px 0}
        #cloud-save-panel .code-num{font-size:36px;letter-spacing:8px;color:#2f8;font-weight:bold}
        #cloud-save-panel .tip{font-size:11px;color:#888;margin-top:6px}
        #cloud-save-panel .badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:10px;margin-left:6px}
        #cloud-save-panel .badge-friend{background:#246;color:#8cf}
        #cloud-save-panel .badge-admin{background:#423;color:#f88}
        #cloud-save-panel .badge-locked{background:#333;color:#888}
      </style>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
        <strong style="color:#9cf;font-size:15px">☁️ 存档中心 <span id="cs-badge"></span></strong>
        <button style="background:#555;border:none;color:#eee;padding:2px 10px;cursor:pointer;border-radius:4px;font-size:14px;width:auto;margin-bottom:0" id="cs-close">×</button>
      </div>
      <div id="cs-auth"></div>
      <div id="cs-body"></div>
      <input type="file" id="cs-fileinput" accept=".json" style="display:none">
    `;
    document.body.appendChild(panel);

    document.getElementById('cs-close').onclick = () => panel.remove();
    document.getElementById('cs-fileinput').onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      setStatus('⏳ 导入中...');
      importFromFile(f).then(n => { setStatus(`✅ 已导入 ${n} 个存档`); renderBody(); }).catch(err => setStatus('❌ ' + err.message));
    };

    renderPanel();
  }

  function setStatus(msg) {
    const el = document.getElementById('cs-status');
    if (el) el.textContent = msg;
  }

  function renderPanel() {
    if (!document.getElementById('cloud-save-panel')) return;
    const badge = document.getElementById('cs-badge');
    if (adminUnlocked) badge.innerHTML = '<span class="badge badge-admin">👑 管理员</span>';
    else if (friendUnlocked) badge.innerHTML = '<span class="badge badge-friend">👤 好友</span>';
    else badge.innerHTML = '<span class="badge badge-locked">🔒 锁定</span>';

    renderBody();
  }

  function renderBody() {
    const body = document.getElementById('cs-body');
    const authEl = document.getElementById('cs-auth');

    if (!friendUnlocked && !adminUnlocked) {
      // === Layer 1: 未解锁 ===
      authEl.innerHTML = `
        <div style="background:#1a1a1a;border:1px solid #333;padding:14px;border-radius:6px;margin-bottom:12px">
          <div style="color:#aaa;font-size:12px;margin-bottom:10px">🔑 输入分享密码解锁上传/下载功能：</div>
          <input id="cs-friend-pwd" type="password" placeholder="分享密码">
          <button id="cs-friend-unlock" class="cloud" style="margin-top:8px;text-align:center">🔓 解锁好友功能</button>
        </div>
      `;
      authEl.querySelector('#cs-friend-unlock').onclick = async () => {
        const pwd = authEl.querySelector('#cs-friend-pwd').value;
        setStatus('⏳ 验证中...');
        try { await unlockFriend(pwd); setStatus('✅ 好友功能已解锁'); renderPanel(); }
        catch (e) { setStatus('❌ ' + e.message); }
      };
      authEl.querySelector('#cs-friend-pwd').addEventListener('keydown', e => { if (e.key === 'Enter') authEl.querySelector('#cs-friend-unlock').click(); });
    } else {
      authEl.innerHTML = `
        <button id="cs-lock" style="width:auto;background:#444;border:none;color:#aaa;padding:4px 10px;cursor:pointer;border-radius:4px;font-size:11px;margin-bottom:10px">🔒 锁定</button>
      `;
      authEl.querySelector('#cs-lock').onclick = () => {
        friendUnlocked = false; adminUnlocked = false; decryptedToken = null;
        renderPanel();
      };

      // 好友层解锁后需要管理员 token 才能真正云端操作
      const needAdminToken = !decryptedToken;
      if (friendUnlocked && !adminUnlocked && needAdminToken) {
        authEl.innerHTML += `
          <div style="background:#2a1a1a;border:1px solid #633;padding:12px;border-radius:6px;margin-bottom:12px;font-size:11px;color:#f99">
            ⚠️ 还需要管理员解锁 Token 才能真正上传下载<br>
            <input id="cs-admin-pwd" type="password" placeholder="管理员深密码" style="margin-top:8px">
            <button id="cs-admin-unlock" class="admin" style="margin-top:8px;text-align:center">🔐 管理员解锁</button>
          </div>
        `;
        authEl.querySelector('#cs-admin-unlock').onclick = async () => {
          const pwd = authEl.querySelector('#cs-admin-pwd').value;
          setStatus('⏳ 验证中...');
          try { await unlockAdmin(pwd); setStatus('✅ 管理员已解锁'); renderPanel(); }
          catch (e) { setStatus('❌ ' + e.message); }
        };
        authEl.querySelector('#cs-admin-pwd').addEventListener('keydown', e => { if (e.key === 'Enter') authEl.querySelector('#cs-admin-unlock').click(); });
      } else if (adminUnlocked) {
        // 管理员层
      }
    }

    body.innerHTML = `
      <div id="cs-status" style="font-size:11px;color:#aaa;margin-bottom:10px">加载中...</div>
      ${canUseCloud() ? `
      <div style="background:#0e1a12;border:1px solid #1f4;margin-bottom:12px;border-radius:6px;padding:12px">
        <div style="color:#2f8;font-size:12px;margin-bottom:10px">☁️ 云端存储</div>
        <button data-cmd="cloud-upload" class="cloud">⬆️ 上传存档（生成取件码）</button>
        <button data-cmd="cloud-recover" class="cloud">🔑 凭取件码恢复</button>
      </div>
      ` : ''}
      ${adminUnlocked ? `
      <div style="background:#2a1a1a;border:1px solid #633;margin-bottom:12px;border-radius:6px;padding:12px">
        <div style="color:#f88;font-size:12px;margin-bottom:10px">👑 管理员功能</div>
        <button data-cmd="cloud-list" class="admin">📋 管理所有云端存档</button>
      </div>
      ` : ''}
      <hr>
      <div style="color:#aaa;font-size:12px;margin-bottom:8px">📁 本地存档</div>
      <div style="display:flex;gap:8px;margin-bottom:10px">
        <button data-cmd="export-file" style="flex:1">📤 导出文件</button>
        <button data-cmd="import-file" style="flex:1">📥 导入文件</button>
      </div>
      <div id="cs-local-list" style="max-height:200px;overflow-y:auto"></div>
    `;

    body.onclick = e => {
      const btn = e.target.closest('button[data-cmd]');
      if (!btn) return;
      const cmd = btn.dataset.cmd;
      if (cmd === 'export-file') exportToFile().then(n => setStatus(`✅ 导出 ${n} 个`)).catch(e => setStatus('❌ ' + e.message));
      else if (cmd === 'import-file') document.getElementById('cs-fileinput').click();
      else if (cmd === 'cloud-upload') showUpload();
      else if (cmd === 'cloud-recover') showRecover();
      else if (cmd === 'cloud-list') showAdminList();
    };

    refreshLocalList();
  }

  function refreshLocalList() {
    const listEl = document.getElementById('cs-local-list');
    if (!listEl) return;
    getAllWorlds().then(worlds => {
      if (!worlds.length) {
        listEl.innerHTML = '<div style="color:#666;font-size:11px;text-align:center;padding:16px">还没有存档</div>';
        setStatus(`共 0 个本地存档`); return;
      }
      setStatus(`共 ${worlds.length} 个本地存档`);
      listEl.innerHTML = worlds.map(w => `
        <div style="background:#1a1a1a;padding:6px 10px;margin-bottom:4px;border-radius:4px;display:flex;justify-content:space-between;align-items:center;font-size:11px">
          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:230px">${w.name} <span style="color:#666">(${new Date(w.savedAt||0).toLocaleDateString()})</span></div>
          <button data-del="${w.id}" style="background:#733;border:none;color:#fff;cursor:pointer;padding:2px 6px;border-radius:3px;font-size:10px;width:auto">🗑️</button>
        </div>
      `).join('');
      listEl.querySelectorAll('button[data-del]').forEach(btn => {
        btn.onclick = () => { if (confirm('删除这个存档？')) { deleteWorld(btn.dataset.del).then(refreshLocalList); } };
      });
    });
  }

  function showUpload() {
    if (!decryptedToken) { setStatus('❌ 需要管理员先解锁 Token'); return; }
    getAllWorlds().then(worlds => {
      if (!worlds.length) { alert('没有存档'); return; }
      const sel = prompt(`选择要上传的存档：\n${worlds.map((w,i)=>i+1+'. '+w.name).join('\n')}\n\n输入编号：`);
      if (!sel) return;
      const idx = parseInt(sel)-1;
      if (idx>=0 && idx<worlds.length) {
        const pwd = prompt('给这个存档设一个取件密码（下载时需要输入相同密码）：');
        if (!pwd) return;
        doUpload(worlds[idx], pwd);
      }
    });
  }
  function doUpload(world, pwd) {
    setStatus('⏳ 上传中...');
    uploadByFriend(world, pwd).then(r => {
      const body = document.getElementById('cs-body');
      body.innerHTML = `
        <div style="background:#0e1a12;border:1px solid #1f4;border-radius:10px;padding:20px;text-align:center">
          <div style="color:#2f8;font-size:12px;margin-bottom:8px">✅ 上传成功</div>
          <div style="background:#0a0a0a;border:2px dashed #2a6;border-radius:8px;padding:20px;margin:10px 0">
            <div style="color:#aaa;font-size:11px;margin-bottom:6px">取件码</div>
            <div style="font-size:36px;letter-spacing:8px;color:#2f8;font-weight:bold">${r.code}</div>
          </div>
          <div style="background:#222;border-radius:6px;padding:10px;margin:10px 0;font-size:11px;color:#f96">
            🔐 取件密码：<strong style="color:#fc6">${pwd}</strong><br>
            下载时需要同时输入取件码 <strong>和</strong> 这个密码
          </div>
          <button id="copy-code" style="text-align:center">📋 复制取件码</button>
          <button id="back" style="margin-top:8px;text-align:center">← 返回</button>
        </div>
      `;
      body.querySelector('#copy-code').onclick = () => navigator.clipboard.writeText(r.code + ' / 密码: ' + pwd).then(() => setStatus('✅ 已复制（含密码）'));
      body.querySelector('#back').onclick = renderBody;
    }).catch(e => setStatus('❌ ' + e.message));
  }

  function showRecover() {
    if (!decryptedToken) { setStatus('❌ 需要管理员先解锁 Token'); return; }
    const code = prompt('输入 6 位取件码：');
    if (!code) return;
    if (!/^\d{6}$/.test(code)) { alert('格式错误：6 位数字'); return; }
    const pwd = prompt('输入这个存档的取件密码：');
    if (!pwd) return;
    setStatus('⏳ 查找并解密中...');
    recoverByCode(code, pwd).then(saved => {
      saveWorld(saved.world).then(() => {
        alert('✅ 已恢复：' + saved.world.name);
        renderBody();
      });
    }).catch(e => {
      if (e.message.includes('decrypt') || e.message.includes('Ciphertext')) {
        setStatus('❌ 取件密码错误！');
      } else {
        setStatus('❌ ' + e.message);
      }
    });
  }

  function showAdminList() {
    const body = document.getElementById('cs-body');
    body.innerHTML = '<div id="cs-status">⏳ 加载云端存档...</div>';
    listAllCloudSaves().then(gists => {
      if (!gists.length) { setStatus('☁️ 无云端存档'); return; }
      body.innerHTML = `
        <div style="color:#f88;font-size:12px;margin-bottom:10px">👑 所有云端存档 (${gists.length})</div>
        ${gists.map(g => {
          const f = Object.keys(g.files)[0];
          const codeMatch = f.match(/save-(\d{6})-/);
          const code = codeMatch ? codeMatch[1] : '??';
          return `<div style="background:#1a1a1a;padding:8px 10px;margin-bottom:6px;border-radius:5px;display:flex;justify-content:space-between;font-size:11px">
            <div><span style="color:#2f8;font-weight:bold;letter-spacing:3px">${code}</span> <span style="color:#666">${new Date(g.created_at).toLocaleDateString()}</span></div>
            <button data-del="${g.id}" style="background:#533;border:none;color:#fff;cursor:pointer;padding:2px 6px;border-radius:3px;font-size:10px;width:auto">🗑️</button>
          </div>`;
        }).join('')}
        <button id="cs-back" style="margin-top:10px;text-align:center">← 返回</button>
      `;
      body.querySelectorAll('button[data-del]').forEach(btn => {
        btn.onclick = () => { if (confirm('删除？')) deleteCloudSave(btn.dataset.del).then(() => showAdminList()).catch(e => alert(e.message)); };
      });
      body.querySelector('#cs-back').onclick = renderBody;
    }).catch(e => setStatus('❌ ' + e.message));
  }

  // ---------- 触发 ----------
  function setupTriggers() {
    document.addEventListener('keydown', e => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        const existing = document.getElementById('cloud-save-panel');
        if (existing) existing.remove(); else buildMainPanel();
      }
    });
  }

  // ---------- 启动 ----------
  function init() {
    openDB().then(() => {
      hookGameStorage();
      setupTriggers();
      console.log('[CloudSave v5] Ctrl+Shift+M 打开存档中心');
    }).catch(e => console.error('[CloudSave] 启动失败:', e));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
