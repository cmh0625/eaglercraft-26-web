// ============================================================
//  Eaglercraft Cloud Save System v2
//  - 管理员密码门（密码哈希存前端，密码在 sessionStorage）
//  - GitHub Token AES-GCM 加密存前端（用密码当密钥解密）
//  - 本地 IndexedDB 自动存档
//  - 秘密触发：Shift×3 或 Ctrl+Shift+S
//  ============================================================

// ⚠️ 把 setup.html 生成的配置贴到这里
const ADMIN_CONFIG = {
  ADMIN_PASSWORD_HASH: '',
  ENCRYPTED_TOKEN: '',
  GIST_ID: '',
  DB_NAME: 'eaglercraft-worlds',
};
// ⚠️ 到这里为止
// ============================================================

(function () {
  'use strict';

  let db = null;
  let decryptedToken = null;   // 只有解锁后才有值
  let adminUnlocked = false;
  const SESSION_KEY = 'eaglerAdminAuth';

  // ---------- 加密工具 ----------
  async function sha256(str) {
    const enc = new TextEncoder();
    const buf = await crypto.subtle.digest('SHA-256', enc.encode(str));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function deriveKey(pwd) {
    const enc = new TextEncoder();
    const mat = await crypto.subtle.importKey('raw', enc.encode(pwd), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    return await crypto.subtle.deriveKey({
      name: 'PBKDF2', salt: enc.encode('eaglercraft-cloud-save-salt-v1'), iterations: 100000, hash: 'SHA-256'
    }, mat, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function decryptToken(pwd) {
    if (!ADMIN_CONFIG.ENCRYPTED_TOKEN) throw new Error('Token 未配置');
    const key = await deriveKey(pwd);
    const raw = atob(ADMIN_CONFIG.ENCRYPTED_TOKEN);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const iv = bytes.slice(0, 12);
    const ciphertext = bytes.slice(12);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return new TextDecoder().decode(decrypted);
  }

  // ---------- 管理员验证 ----------
  async function tryUnlock(pwd) {
    const hash = await sha256(pwd);
    if (hash !== ADMIN_CONFIG.ADMIN_PASSWORD_HASH) {
      throw new Error('密码错误');
    }
    adminUnlocked = true;
    try {
      decryptedToken = await decryptToken(pwd);
    } catch (e) {
      // Token 解密失败没关系，面板还能开，只是云同步不可用
      decryptedToken = null;
      console.warn('[CloudSave] Token 解密失败（密码可能不对，或 ENCRYPTED_TOKEN 没配置）');
    }
    sessionStorage.setItem(SESSION_KEY, '1');
    return adminUnlocked;
  }

  function isUnlocked() {
    return adminUnlocked || sessionStorage.getItem(SESSION_KEY) === '1';
  }

  function lock() {
    adminUnlocked = false;
    decryptedToken = null;
    sessionStorage.removeItem(SESSION_KEY);
  }

  // ---------- IndexedDB ----------
  const STORE_NAME = 'worlds';

  function openDB() {
    if (db) return Promise.resolve(db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(ADMIN_CONFIG.DB_NAME, 1);
      req.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(STORE_NAME)) {
          d.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => { db = req.result; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }

  function saveWorld(world) {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({
        id: world.id || 'w-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        name: world.name || 'World',
        data: world.data || world,
        savedAt: Date.now()
      });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    }));
  }

  function getAllWorlds() {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }));
  }

  function deleteWorld(id) {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    }));
  }

  // ---------- GitHub Gist API ----------
  function hasGistConfig() {
    return !!ADMIN_CONFIG.GIST_ID && !!ADMIN_CONFIG.ENCRYPTED_TOKEN;
  }

  function canUseCloud() {
    return adminUnlocked && !!decryptedToken && hasGistConfig();
  }

  async function pushToGist(payload) {
    if (!canUseCloud()) throw new Error('云同步未解锁或未配置');
    const res = await fetch(`https://api.github.com/gists/${ADMIN_CONFIG.GIST_ID}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${decryptedToken}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify({
        description: `Eaglercraft cloud save (updated ${new Date().toISOString()})`,
        files: {
          'saves.json': { content: JSON.stringify(payload) }
        }
      })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Gist 上传失败 ${res.status}: ${body.slice(0, 200)}`);
    }
    return res.json();
  }

  async function pullFromGist() {
    if (!canUseCloud()) throw new Error('云同步未解锁或未配置');
    const res = await fetch(`https://api.github.com/gists/${ADMIN_CONFIG.GIST_ID}`, {
      headers: {
        'Authorization': `Bearer ${decryptedToken}`,
        'Accept': 'application/vnd.github+json'
      }
    });
    if (!res.ok) throw new Error(`Gist 下载失败 ${res.status}`);
    const gist = await res.json();
    const f = gist.files['saves.json'];
    return f ? JSON.parse(f.content) : null;
  }

  // ---------- 导出/导入文件 ----------
  function exportToFile() {
    return getAllWorlds().then(worlds => {
      const blob = new Blob([JSON.stringify(worlds, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `eaglercraft-saves-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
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

  // ---------- 游戏存档自动捕获 ----------
  function hookGameStorage() {
    try {
      const origSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        try {
          if (typeof key === 'string' && /(^|_|-)(world|save|level|chunk)(_|-|$)/i.test(key)) {
            saveWorld({ id: 'auto-' + key, name: '[自动] ' + key, data: typeof value === 'string' ? value : String(value) })
              .catch(() => {});
          }
        } catch (e) {}
        return origSet.apply(this, arguments);
      };
      console.log('[CloudSave] 存档钩子已就绪');
    } catch (e) {
      console.warn('[CloudSave] 钩子失败:', e);
    }
  }

  // ---------- UI 面板 ----------
  const PANEL_HTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
      <strong style="color:#9cf;">☁️ 存档管理</strong>
      <button id="cs-close" style="background:#555;border:none;color:#eee;padding:2px 8px;cursor:pointer;border-radius:4px;font-size:14px;">×</button>
    </div>
    <div id="cs-status" style="font-size:12px;margin-bottom:10px;color:#aaa;">加载中...</div>
    <div id="cs-auth-area"></div>
    <div id="cs-main-area" style="display:none;">
      <hr style="border-color:#333;margin:10px 0;">
      <strong style="color:#aaa;font-size:12px;">📁 本地存档</strong>
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
        <button data-cmd="export-file">📤 导出为 JSON 文件</button>
        <button data-cmd="import-file">📥 从文件导入</button>
        <input type="file" id="cs-fileinput" accept=".json" style="display:none;">
      </div>
      <div id="cs-cloud-area" style="margin-top:12px;"></div>
      <hr style="border-color:#333;margin:10px 0;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <button data-cmd="refresh" style="background:#333;">🔄 刷新列表</button>
        <button data-cmd="lock" style="background:#633;">🔒 退出登录</button>
      </div>
      <hr style="border-color:#333;margin:10px 0;">
      <div id="cs-list"></div>
    </div>
  `;

  const AUTH_HTML = `
    <div style="background:#1a1a1a;border:1px solid #333;padding:12px;border-radius:6px;">
      <p style="color:#aaa;font-size:12px;margin:0 0 8px 0;">输入管理员密码解锁存档管理：</p>
      <input id="cs-pwd" type="password" placeholder="管理员密码" style="width:100%;padding:6px;background:#111;border:1px solid #444;color:#eee;border-radius:4px;font-family:monospace;">
      <button id="cs-unlock" style="margin-top:8px;width:100%;padding:6px;background:#2a6;color:#fff;border:none;border-radius:4px;cursor:pointer;">🔓 解锁</button>
    </div>
  `;

  const CLOUD_HTML = `
    <hr style="border-color:#333;margin:10px 0;">
    <strong style="color:#2a6;font-size:12px;">☁️ GitHub 云同步</strong>
    <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
      <button data-cmd="cloud-push" style="background:#164;">⬆️ 推送到你的私密 Gist</button>
      <button data-cmd="cloud-pull" style="background:#334;">⬇️ 从 Gist 拉取</button>
    </div>
  `;

  const NO_CLOUD_HTML = `
    <hr style="border-color:#333;margin:10px 0;">
    <div style="color:#f96;font-size:11px;">⚠️ 云同步未配置（setup.html 生成的 Gist ID 或 Token 缺失）</div>
  `;

  function showPanel() {
    if (document.getElementById('cloud-save-panel')) return;
    const panel = document.createElement('div');
    panel.id = 'cloud-save-panel';
    panel.style.cssText = `
      position:fixed;top:60px;right:10px;width:340px;max-height:85vh;
      background:rgba(10,10,10,0.97);color:#eee;border:1px solid #444;
      border-radius:8px;padding:14px;font-family:monospace;font-size:12px;
      z-index:99999;overflow-y:auto;box-shadow:0 6px 25px rgba(0,0,0,0.7);
    `;
    panel.innerHTML = PANEL_HTML;
    
    // 额外样式
    const css = document.createElement('style');
    css.textContent = `
      #cloud-save-panel button { background:#222;color:#eee;border:1px solid #555;padding:7px 10px;cursor:pointer;border-radius:4px;text-align:left;font-family:monospace;font-size:12px;}
      #cloud-save-panel button:hover { background:#333; }
      #cloud-save-panel hr { border:none;border-top:1px solid #333; }
      #cs-list-item { background:#1a1a1a;padding:6px 8px;margin-bottom:4px;border-radius:4px;display:flex;justify-content:space-between;align-items:center;font-size:11px;}
      #cs-list-item button { background:#733;border:none;color:#fff;cursor:pointer;padding:2px 6px;border-radius:3px;font-size:11px;}
    `;
    document.head.appendChild(css);
    document.body.appendChild(panel);

    // 事件
    document.getElementById('cs-close').onclick = () => panel.remove();
    document.getElementById('cs-fileinput').onchange = e => {
      const f = e.target.files[0];
      if (!f) return;
      setStatus('⏳ 导入中...');
      importFromFile(f).then(n => { setStatus(`✅ 已导入 ${n} 个存档`); refreshList(); }).catch(err => setStatus('❌ ' + err.message));
    };

    renderPanel();
  }

  function setStatus(msg) {
    const el = document.getElementById('cs-status');
    if (el) el.textContent = msg;
  }

  function renderPanel() {
    if (!document.getElementById('cloud-save-panel')) return;
    
    if (!adminUnlocked) {
      // 未登录状态
      document.getElementById('cs-main-area').style.display = 'none';
      const authArea = document.getElementById('cs-auth-area');
      if (!authArea.innerHTML) {
        authArea.innerHTML = AUTH_HTML;
        document.getElementById('cs-unlock').onclick = async () => {
          const pwd = document.getElementById('cs-pwd').value;
          setStatus('⏳ 验证密码...');
          try {
            await tryUnlock(pwd);
            setStatus('✅ 已解锁');
            document.getElementById('cs-pwd').value = '';
            renderPanel();
          } catch (e) {
            setStatus('❌ ' + e.message);
          }
        };
        document.getElementById('cs-pwd').addEventListener('keydown', e => {
          if (e.key === 'Enter') document.getElementById('cs-unlock').click();
        });
      }
      return;
    }

    // 已登录状态
    document.getElementById('cs-auth-area').innerHTML = '<div style="color:#6f6;font-size:12px;margin-bottom:8px;">🔓 已解锁</div>';
    document.getElementById('cs-main-area').style.display = 'block';

    // 云同步区
    const cloudArea = document.createElement('div');
    cloudArea.innerHTML = canUseCloud() ? CLOUD_HTML : NO_CLOUD_HTML;
    const oldCloud = document.getElementById('cs-cloud-area');
    oldCloud.replaceWith(cloudArea.firstElementChild);

    // 事件委托
    document.getElementById('cloud-save-panel').onclick = e => {
      const btn = e.target.closest('button[data-cmd]');
      if (!btn) return;
      const cmd = btn.dataset.cmd;
      if (cmd === 'export-file') { setStatus('⏳ 导出...'); exportToFile().then(n => setStatus(`✅ 已导出 ${n} 个存档`)).catch(e => setStatus('❌ ' + e.message)); }
      else if (cmd === 'import-file') document.getElementById('cs-fileinput').click();
      else if (cmd === 'cloud-push') {
        setStatus('⏳ 推送到 Gist...');
        getAllWorlds().then(worlds => pushToGist({ worlds, pushedAt: Date.now(), cloudSaveVersion: 2 }))
          .then(() => setStatus(`✅ 已推送 ${worlds.length} 个存档到私密 Gist`))
          .catch(e => setStatus('❌ ' + e.message));
      }
      else if (cmd === 'cloud-pull') {
        setStatus('⏳ 从 Gist 拉取...');
        pullFromGist().then(payload => {
          if (payload && payload.worlds) {
            let done = 0;
            return Promise.all(payload.worlds.map(w => saveWorld(w).then(() => done++))).then(() => {
              setStatus(`✅ 已拉取 ${done} 个存档`); refreshList();
            });
          } else setStatus('ℹ️ Gist 为空');
        }).catch(e => setStatus('❌ ' + e.message));
      }
      else if (cmd === 'refresh') { setStatus('⏳ 刷新...'); refreshList(); }
      else if (cmd === 'lock') { lock(); setStatus('🔒 已锁定'); renderPanel(); }
    };

    refreshList();
  }

  function refreshList() {
    const listEl = document.getElementById('cs-list');
    if (!listEl) return;
    getAllWorlds().then(worlds => {
      if (!worlds.length) {
        listEl.innerHTML = '<div style="color:#888;font-size:11px;text-align:center;padding:12px;">还没有存档。进入游戏创建世界后，这里会自动出现。</div>';
        setStatus(`共 0 个存档`);
        return;
      }
      setStatus(`共 ${worlds.length} 个存档`);
      listEl.innerHTML = worlds.map(w => `
        <div id="cs-list-item">
          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:200px;" title="${w.id}">
            ${w.name} <span style="color:#666;">(${new Date(w.savedAt || 0).toLocaleString()})</span>
          </div>
          <button data-del="${w.id}">🗑️</button>
        </div>
      `).join('');
      listEl.querySelectorAll('button[data-del]').forEach(btn => {
        btn.onclick = () => {
          if (confirm('删除这个存档？此操作不可撤销')) {
            deleteWorld(btn.dataset.del).then(() => refreshList());
          }
        };
      });
    }).catch(e => setStatus('❌ ' + e.message));
  }

  // ---------- 秘密触发 ----------
  function setupSecretTriggers() {
    let shiftCount = 0, lastShift = 0;
    document.addEventListener('keydown', e => {
      if (e.key === 'Shift') {
        const now = Date.now();
        if (now - lastShift < 800) shiftCount++; else shiftCount = 1;
        lastShift = now;
        if (shiftCount >= 3) { showPanel(); shiftCount = 0; }
      }
    });
    document.addEventListener('keydown', e => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); showPanel(); }
    });
  }

  // ---------- 启动 ----------
  function init() {
    openDB().then(() => {
      hookGameStorage();
      setupSecretTriggers();
      console.log('[CloudSave] 就绪 — 连按 Shift×3 或 Ctrl+Shift+S 打开管理面板');
      if (!ADMIN_CONFIG.ADMIN_PASSWORD_HASH) {
        console.warn('[CloudSave] ⚠️ 管理员密码哈希未配置！请先用 setup.html 生成配置并填入 cloud-save.js 顶部');
      }
    }).catch(e => console.error('[CloudSave] 启动失败:', e));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
