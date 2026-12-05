// ============================================================
//  Eaglercraft 云存档系统 v6 — 修复版
//  - 修复 canvas 劫持键盘导致 input 无法输入
//  - 清晰的三层密码入口
//  - 管理员入口明显化
// ============================================================

// 管理员配置 — 由 setup.html 生成
const ADMIN_CONFIG = {
  ADMIN_PASSWORD_HASH: '20cf7d14947f64984c98ebf424aedf6aeafb3fb6220ff201a3e00b9ec9d0bd82a',
  ENCRYPTED_TOKEN: '/dA/2QPf4Sn2RW1kdxDpISAyFBhzNiK2U1L+TXcorsoXcpE8G3MxzoNmv2YWpujiEI4FMBGryLITNCG10dnqa3F4HY=',
  GIST_ID: 'autocreate',
  GIST_OWNER: 'cmh0625',
  DB_NAME: 'eaglercraft-worlds',
};

// 分享密码（好友层，简单的短密码）— 可以改
const SHARE_PASSWORD = 'eagle26';

(function () {
  'use strict';

  let db = null;
  let decryptedToken = null;
  let adminUnlocked = false;
  let friendUnlocked = false;

  // ============================================================
  //  关键修复：阻止 WASM canvas 劫持 input 键盘
  // ============================================================
  function protectInputs() {
    // 在 document 上加 capture 模式的 keydown/keypress/input 监听器
    // 如果当前焦点在 input/textarea 上，就 stopPropagation
    const keysToBlock = ['keydown', 'keyup', 'keypress', 'input', 'paste', 'cut', 'copy'];
    keysToBlock.forEach(evtName => {
      document.addEventListener(evtName, function (e) {
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) {
          // 阻止事件继续向上传播（WASM 在 capture/bubble 阶段都拦不到）
          // 但我们不调用 preventDefault，不然输入就真没了
          e.stopPropagation();
          // 对某些特殊键（Ctrl+C/V/A/X），也阻止 WASM 拦截
          if (e.ctrlKey || e.metaKey || e.key === 'Escape' || e.key === 'Tab') {
            e.stopImmediatePropagation();
          }
        }
      }, true);  // capture 模式！先于 WASM 处理器执行
    });
  }
  protectInputs();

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
  async function encryptWithPassword(data, pwd) {
    const key = await deriveKey(pwd);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(data));
    const combined = new Uint8Array(iv.length + encrypted.byteLength);
    combined.set(iv, 0); combined.set(new Uint8Array(encrypted), iv.length);
    let binary = ''; combined.forEach(b => binary += String.fromCharCode(b));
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
    try { decryptedToken = await decryptAdminToken(pwd); } catch (e) { decryptedToken = null; throw new Error('Token 解密失败，密码可能不对'); }
  }
  function canUseCloud() { return friendUnlocked || adminUnlocked; }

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

  // ---------- GitHub Gist ----------
  async function githubFetch(path, opts = {}) {
    if (!decryptedToken) throw new Error('管理员 Token 未解锁');
    const res = await fetch('https://api.github.com' + path, {
      ...opts,
      headers: {
        'Authorization': `Bearer ${decryptedToken}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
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
    const chars = '23456789'; let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
  }

  async function uploadCloud(world, sharePwd) {
    if (!decryptedToken) throw new Error('请先解锁管理员 Token');
    const code = genShareCode();
    const encryptedWorld = await encryptWithPassword(JSON.stringify(world), sharePwd);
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
  async function recoverCloud(code, sharePwd) {
    if (!decryptedToken) throw new Error('请先解锁管理员 Token');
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
  async function listAllCloud() {
    if (!decryptedToken) throw new Error('管理员权限');
    const all = []; let page = 1;
    while (true) {
      const gists = await githubFetch(`/users/${ADMIN_CONFIG.GIST_OWNER}/gists?per_page=100&page=${page}`);
      all.push(...gists.filter(g => Object.keys(g.files).some(f => f.startsWith('save-'))));
      if (gists.length < 100) break;
      page++;
    }
    return all;
  }

  // ============================================================
  //  UI
  // ============================================================
  function buildMainPanel() {
    const existing = document.getElementById('cloud-save-panel');
    if (existing) existing.remove();

    const panel = document.createElement('div');
    panel.id = 'cloud-save-panel';
    panel.style.cssText = `
      position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);
      width:420px;max-height:85vh;overflow-y:auto;
      background:rgba(15,15,18,.98);color:#eee;border:1px solid #444;
      border-radius:12px;padding:18px;font-family:monospace;font-size:13px;
      z-index:999999;box-shadow:0 8px 30px rgba(0,0,0,.8);
    `;
    panel.innerHTML = `
      <style>
        #cloud-save-panel button{background:#222;color:#eee;border:1px solid #444;padding:10px 12px;cursor:pointer;border-radius:6px;font-family:monospace;font-size:12px;width:100%;text-align:left;margin-bottom:6px;transition:background .15s}
        #cloud-save-panel button:hover{background:#333}
        #cloud-save-panel button.cloud{background:#154}#cloud-save-panel button.cloud:hover{background:#175}
        #cloud-save-panel button.admin{background:#323;border-color:#633}#cloud-save-panel button.admin:hover{background:#423}
        #cloud-save-panel button.primary{background:#264;border-color:#386}#cloud-save-panel button.primary:hover{background:#375}
        #cloud-save-panel hr{border:none;border-top:1px solid #333;margin:14px 0}
        #cloud-save-panel input{width:100%;padding:10px 12px;background:#111;border:1px solid #444;color:#eee;border-radius:6px;font-family:monospace;font-size:13px;box-sizing:border-box;outline:none}
        #cloud-save-panel input:focus{border-color:#6af;background:#16223}
        #cloud-save-panel .admin-entry{text-align:center;padding:6px 0;font-size:11px;color:#666}
        #cloud-save-panel .admin-entry a{color:#f96;text-decoration:underline;cursor:pointer}
        #cloud-save-panel .badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:10px;margin-left:6px}
        #cloud-save-panel .badge-friend{background:#246;color:#8cf}
        #cloud-save-panel .badge-admin{background:#423;color:#f88}
        #cloud-save-panel .badge-locked{background:#333;color:#888}
      </style>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
        <strong style="color:#9cf;font-size:15px">☁️ 存档中心 <span id="cs-badge"></span></strong>
        <button id="cs-close" style="width:auto;background:#555;border:none;color:#eee;padding:2px 10px;cursor:pointer;border-radius:4px;font-size:14px;margin-bottom:0">×</button>
      </div>
      <div id="cs-content"></div>
    `;
    document.body.appendChild(panel);

    // 自动 focus 第一个 input 并阻止 canvas 抢焦点
    setTimeout(() => {
      const firstInput = panel.querySelector('input');
      if (firstInput) {
        firstInput.focus();
        firstInput.click();
      }
    }, 100);

    document.getElementById('cs-close').onclick = () => panel.remove();
    render();
  }

  function setStatus(msg) {
    const el = document.getElementById('cs-status');
    if (el) { el.textContent = msg; el.style.display = msg ? 'block' : 'none'; }
  }

  function render() {
    const content = document.getElementById('cs-content');
    const badge = document.getElementById('cs-badge');
    if (adminUnlocked) badge.innerHTML = '<span class="badge badge-admin">👑 管理员</span>';
    else if (friendUnlocked) badge.innerHTML = '<span class="badge badge-friend">👤 好友</span>';
    else badge.innerHTML = '<span class="badge badge-locked">🔒 锁定</span>';

    // === Layer 1: 未解锁 ===
    if (!friendUnlocked && !adminUnlocked) {
      content.innerHTML = `
        <div style="background:#1a1a1a;border:1px solid #333;padding:14px;border-radius:8px;margin-bottom:12px">
          <div style="color:#aaa;font-size:12px;margin-bottom:10px">🔑 输入分享密码解锁：</div>
          <input id="cs-friend-pwd" type="password" placeholder="分享密码（好友用）" autocomplete="off">
          <button id="cs-friend-unlock" class="cloud" style="margin-top:10px;text-align:center">🔓 解锁上传/下载</button>
        </div>
        <div class="admin-entry" style="margin-top:16px">
          <a id="cs-show-admin">👑 管理员？点击进入后台</a>
        </div>
      `;
      content.querySelector('#cs-friend-unlock').onclick = async () => {
        const pwd = content.querySelector('#cs-friend-pwd').value.trim();
        if (!pwd) { alert('请输入密码'); return; }
        setStatus('⏳ 验证中...');
        try { await unlockFriend(pwd); setStatus('✅ 好友已解锁'); render(); }
        catch (e) { setStatus('❌ ' + e.message); }
      };
      content.querySelector('#cs-friend-pwd').addEventListener('keydown', e => { if (e.key === 'Enter') content.querySelector('#cs-friend-unlock').click(); });
      content.querySelector('#cs-show-admin').onclick = () => showAdminEntry();
    }
    // === Layer 2: 好友已解锁，但管理员 Token 还没 ===
    else if (friendUnlocked && !adminUnlocked) {
      content.innerHTML = `
        <div id="cs-status" style="display:none;font-size:11px;color:#aaa;margin-bottom:10px"></div>
        <div style="background:#2a1a1a;border:1px solid #633;padding:12px;border-radius:8px;margin-bottom:12px;font-size:11px;color:#f99">
          ⚠️ 还需要管理员解锁才能真正上传下载<br>
          <button id="cs-admin-unlock-direct" class="admin" style="margin-top:10px;text-align:center">🔐 管理员解锁 Token</button>
          <button id="cs-switch-to-admin" style="margin-top:6px;text-align:center;background:#444">🔑 我是管理员，用管理员密码登录</button>
        </div>
        <hr>
        <div style="color:#aaa;font-size:12px;margin-bottom:10px">📁 本地存档</div>
        <button class="primary" data-cmd="export">📤 导出为 .json 文件</button>
        <button class="primary" data-cmd="import">📥 从 .json 导入</button>
        <input type="file" id="cs-fileinput" accept=".json" style="display:none">
      `;
      content.querySelector('#cs-admin-unlock-direct').onclick = async () => {
        const pwd = prompt('管理员深密码：'); if (!pwd) return;
        try { await unlockAdmin(pwd); setStatus('✅ 管理员 Token 已解锁'); render(); }
        catch (e) { setStatus('❌ ' + e.message); }
      };
      content.querySelector('#cs-switch-to-admin').onclick = async () => {
        // 先关好友，直接验证管理员密码
        friendUnlocked = false;
        const pwd = prompt('管理员深密码：'); if (!pwd) { render(); return; }
        try { await unlockAdmin(pwd); setStatus('✅ 管理员已登录'); render(); }
        catch (e) { setStatus('❌ ' + e.message); friendUnlocked = true; }
      };
      content.querySelectorAll('button[data-cmd]').forEach(b => {
        b.onclick = () => {
          if (b.dataset.cmd === 'import') document.getElementById('cs-fileinput').click();
          else if (b.dataset.cmd === 'export') exportToFile().then(n => setStatus(`✅ 导出 ${n} 个`)).catch(e => setStatus('❌ ' + e.message));
        };
      });
      document.getElementById('cs-fileinput').onchange = e => {
        const f = e.target.files[0]; if (!f) return;
        setStatus('⏳ 导入中...');
        importFromFile(f).then(n => { setStatus(`✅ 已导入 ${n} 个`); render(); }).catch(err => setStatus('❌ ' + err.message));
      };
    }
    // === Layer 3: 管理员已解锁 ===
    else {
      content.innerHTML = `
        <div id="cs-status" style="display:none;font-size:11px;color:#aaa;margin-bottom:10px"></div>
        <button id="cs-lock-all" style="width:auto;background:#444;border:none;color:#aaa;padding:4px 10px;cursor:pointer;border-radius:4px;font-size:11px;margin-bottom:10px">🔒 全部锁定</button>
        <hr>
        <div style="background:#0e1a12;border:1px solid #1f4;margin-bottom:12px;border-radius:8px;padding:12px">
          <div style="color:#2f8;font-size:12px;margin-bottom:10px">☁️ 云存档（好友可用）</div>
          <button data-cmd="cloud-upload" class="cloud">⬆️ 上传存档（设取件密码）</button>
          <button data-cmd="cloud-recover" class="cloud">🔑 凭取件码 + 密码恢复</button>
        </div>
        <div style="background:#2a1a1a;border:1px solid #633;margin-bottom:12px;border-radius:8px;padding:12px">
          <div style="color:#f88;font-size:12px;margin-bottom:10px">👑 管理员后台</div>
          <button data-cmd="cloud-list" class="admin">📋 所有云端存档管理</button>
        </div>
        <hr>
        <div style="color:#aaa;font-size:12px;margin-bottom:10px">📁 本地存档</div>
        <button class="primary" data-cmd="export">📤 导出文件</button>
        <button class="primary" data-cmd="import">📥 导入文件</button>
        <input type="file" id="cs-fileinput" accept=".json" style="display:none">
      `;
      content.querySelector('#cs-lock-all').onclick = () => { adminUnlocked = false; friendUnlocked = false; decryptedToken = null; render(); };
      content.querySelectorAll('button[data-cmd]').forEach(b => {
        b.onclick = () => handleCmd(b.dataset.cmd);
      });
      document.getElementById('cs-fileinput').onchange = e => {
        const f = e.target.files[0]; if (!f) return;
        setStatus('⏳ 导入中...');
        importFromFile(f).then(n => { setStatus(`✅ 已导入 ${n} 个`); render(); }).catch(err => setStatus('❌ ' + err.message));
      };
    }

    // 自动 focus 第一个输入框
    setTimeout(() => {
      const inp = document.querySelector('#cloud-save-panel input');
      if (inp) { inp.focus(); inp.select(); }
    }, 50);
  }

  function showAdminEntry() {
    const pwd = prompt('管理员深密码（setup.html 生成的那个）：');
    if (!pwd) return;
    setStatus('⏳ 验证中...');
    unlockAdmin(pwd).then(() => { setStatus('✅ 管理员已登录'); render(); }).catch(e => setStatus('❌ ' + e.message));
  }

  function handleCmd(cmd) {
    if (cmd === 'cloud-upload') doUploadFlow();
    else if (cmd === 'cloud-recover') doRecoverFlow();
    else if (cmd === 'cloud-list') showAdminList();
    else if (cmd === 'export') exportToFile().then(n => setStatus(`✅ 导出 ${n} 个`)).catch(e => setStatus('❌ ' + e.message));
    else if (cmd === 'import') document.getElementById('cs-fileinput').click();
  }

  function doUploadFlow() {
    getAllWorlds().then(worlds => {
      if (!worlds.length) { alert('没有本地存档可上传'); return; }
      const sel = prompt(`选存档（输入编号）：\n${worlds.map((w,i)=>i+1+'. '+w.name).join('\n')}`);
      if (!sel) return;
      const idx = parseInt(sel)-1;
      if (idx<0 || idx>=worlds.length) return;
      const pwd = prompt('给这个存档设取件密码（下载时必须输入相同密码）：');
      if (!pwd) return;
      setStatus('⏳ 上传中...');
      uploadCloud(worlds[idx], pwd).then(r => {
        const codeBox = prompt(`✅ 上传成功！\n\n取件码：${r.code}\n取件密码：${pwd}\n\n按确定关闭。复制请手动记下来。`);
      }).catch(e => setStatus('❌ ' + e.message));
    });
  }

  function doRecoverFlow() {
    const code = prompt('6 位取件码：');
    if (!code || !/^\d{6}$/.test(code)) return;
    const pwd = prompt('取件密码：');
    if (!pwd) return;
    setStatus('⏳ 查找并解密...');
    recoverCloud(code, pwd).then(saved => {
      saveWorld(saved.world).then(() => {
        alert('✅ 已恢复到本地：' + saved.world.name);
      });
    }).catch(e => {
      if (e.message.includes('decrypt')) alert('❌ 取件密码不对！');
      else alert('❌ ' + e.message);
    });
  }

  function showAdminList() {
    setStatus('⏳ 加载所有云端存档...');
    listAllCloud().then(gists => {
      if (!gists.length) { alert('没有云端存档'); return; }
      let msg = `📋 共 ${gists.length} 个云端存档：\n\n`;
      gists.forEach((g, i) => {
        const f = Object.keys(g.files)[0];
        const codeMatch = f.match(/save-(\d{6})-/);
        msg += `${i+1}. 取件码 ${codeMatch?codeMatch[1]:'??'}  |  ${new Date(g.created_at).toLocaleDateString()}\n`;
      });
      alert(msg);
    }).catch(e => setStatus('❌ ' + e.message));
  }

  // ---------- 本地存档 ----------
  function exportToFile() {
    return getAllWorlds().then(worlds => {
      const blob = new Blob([JSON.stringify(worlds, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `eaglercraft-saves-${new Date().toISOString().slice(0,10)}.json`;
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

  // ---------- 触发 ----------
  function setupTriggers() {
    // 阻止 canvas 劫持 Ctrl+Shift+M
    document.addEventListener('keydown', e => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const existing = document.getElementById('cloud-save-panel');
        if (existing) existing.remove(); else buildMainPanel();
      }
    }, true);  // capture 模式！比 WASM 先触发
  }

  // ---------- 启动 ----------
  function init() {
    openDB().then(() => {
      hookGameStorage();
      setupTriggers();
      console.log('[CloudSave v6] Ctrl+Shift+M 打开存档中心');
      console.log('[CloudSave v6] share password =', SHARE_PASSWORD);
    }).catch(e => console.error('[CloudSave] 启动失败:', e));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
