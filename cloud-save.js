// ============================================================
//  Eaglercraft 云存档系统 v3 — 网盘风格
//  公开功能：本地存档管理、文件导入/导出
//  解锁功能（Shift×3 或页面底部小锁）：
//    - 上传存档到 GitHub Gist → 生成 6 位取件码 + 7 天有效期
//    - 用取件码恢复存档
//    - 完整云端备份/恢复
// ============================================================

// ⚠️ 把 setup.html 生成的配置贴到这里（留空则云功能不可用）
const ADMIN_CONFIG = {
  ADMIN_PASSWORD_HASH: '',
  ENCRYPTED_TOKEN: '',
  GIST_OWNER: 'cmh0625',      // 你的 GitHub 用户名
  DB_NAME: 'eaglercraft-worlds',
};

(function () {
  'use strict';

  let db = null;
  let decryptedToken = null;
  let adminUnlocked = false;
  const SESSION_KEY = 'eaglerAdminAuth';
  const STORE_NAME = 'worlds';
  const EXPIRE_MS = 7 * 24 * 60 * 60 * 1000;  // 7 天有效期

  // ---------- 加密工具 ----------
  async function sha256(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  async function deriveKey(pwd) {
    const mat = await crypto.subtle.importKey('raw', new TextEncoder().encode(pwd), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    return crypto.subtle.deriveKey({
      name: 'PBKDF2', salt: new TextEncoder().encode('eaglercraft-cloud-save-salt-v1'),
      iterations: 100000, hash: 'SHA-256'
    }, mat, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function decryptToken(pwd) {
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

  async function tryUnlock(pwd) {
    const hash = await sha256(pwd);
    if (hash !== ADMIN_CONFIG.ADMIN_PASSWORD_HASH) throw new Error('密码错误');
    adminUnlocked = true;
    try { decryptedToken = await decryptToken(pwd); } catch (e) { decryptedToken = null; }
    sessionStorage.setItem(SESSION_KEY, '1');
  }
  function lock() { adminUnlocked = false; decryptedToken = null; sessionStorage.removeItem(SESSION_KEY); }
  function canUseCloud() { return adminUnlocked && !!decryptedToken; }

  // ---------- IndexedDB ----------
  function openDB() {
    if (db) return Promise.resolve(db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(ADMIN_CONFIG.DB_NAME, 1);
      req.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(STORE_NAME)) d.createObjectStore(STORE_NAME, { keyPath: 'id' });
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
        name: world.name || '世界',
        data: world.data || world,
        savedAt: Date.now()
      });
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    }));
  }
  function getAllWorlds() {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []); req.onerror = () => reject(req.error);
    }));
  }
  function deleteWorld(id) {
    return openDB().then(() => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    }));
  }

  // ---------- GitHub Gist API ----------
  async function githubFetch(path, opts = {}) {
    if (!decryptedToken) throw new Error('未解锁');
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
    // 生成 6 位数字取件码，避开容易混淆的 0/O/1/I
    const chars = '23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
  }

  // 上传存档到 Gist，返回 {code, url, expiresAt}
  async function uploadToCloud(world) {
    if (!canUseCloud()) throw new Error('请先解锁管理员密码');
    const code = genShareCode();
    const expiresAt = Date.now() + EXPIRE_MS;
    const payload = {
      world, code, expiresAt, createdAt: Date.now()
    };
    const filename = `save-${code}-${Date.now()}.json`;
    const gist = await githubFetch('/gists', {
      method: 'POST',
      body: JSON.stringify({
        description: `Eaglercraft 存档 [${code}] 过期:${new Date(expiresAt).toISOString().slice(0,10)}`,
        public: false,
        files: { [filename]: { content: JSON.stringify(payload) } }
      })
    });
    return { code, url: gist.html_url, expiresAt, gistId: gist.id };
  }

  // 列出我所有的存档 Gists
  async function listMyGists() {
    if (!canUseCloud()) throw new Error('请先解锁');
    const all = [];
    let page = 1;
    while (true) {
      const gists = await githubFetch(`/users/${ADMIN_CONFIG.GIST_OWNER}/gists?per_page=100&page=${page}`);
      const saves = gists.filter(g => Object.keys(g.files).some(f => f.startsWith('save-')));
      all.push(...saves);
      if (gists.length < 100) break;
      page++;
    }
    return all;
  }

  // 用取件码恢复存档
  async function recoverByCode(code) {
    if (!canUseCloud()) throw new Error('请先解锁');
    const gists = await listMyGists();
    const filenameMatch = new RegExp(`save-${code}-.*\\.json$`);
    for (const gist of gists) {
      const matchedFile = Object.keys(gist.files).find(f => filenameMatch.test(f));
      if (matchedFile) {
        const g = await githubFetch(`/gists/${gist.id}`);
        const content = JSON.parse(g.files[matchedFile].content);
        // 过期只做警告，不阻止恢复（Gist 本身不会自动删）
        if (content.expiresAt && content.expiresAt < Date.now()) {
          console.warn('[CloudSave] ⚠️ 存档已超过 7 天，但仍可恢复');
        }
        return content;
      }
    }
    throw new Error('取件码不存在或已失效');
  }

  async function deleteGist(id) {
    return githubFetch(`/gists/${id}`, { method: 'DELETE' });
  }

  // 清理过期的 Gists
  async function cleanupExpired() {
    const gists = await listMyGists();
    let removed = 0;
    for (const gist of gists) {
      const f = Object.keys(gist.files)[0];
      try {
        const g = await githubFetch(`/gists/${gist.id}`);
        const content = JSON.parse(g.files[f].content);
        if (content.expiresAt && content.expiresAt < Date.now()) {
          await deleteGist(gist.id);
          removed++;
        }
      } catch (e) {}
    }
    return removed;
  }

  // ---------- 导出/导入文件 ----------
  function exportToFile() {
    return getAllWorlds().then(worlds => {
      const blob = new Blob([JSON.stringify(worlds, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `eaglercraft-saves-${new Date().toISOString().slice(0, 10)}.json`;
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
      console.log('[CloudSave] 存档钩子已就绪');
    } catch (e) {}
  }

  // ---------- UI ----------
  function buildMainPanel() {
    const panel = document.createElement('div');
    panel.id = 'cloud-save-panel';
    panel.style.cssText = `
      position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);
      width:380px;max-height:85vh;overflow-y:auto;
      background:rgba(15,15,18,0.98);color:#eee;border:1px solid #444;
      border-radius:10px;padding:18px;font-family:monospace;font-size:13px;
      z-index:99999;box-shadow:0 8px 30px rgba(0,0,0,0.8);
    `;
    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <strong style="color:#9cf;font-size:15px;">☁️ 存档中心</strong>
        <div style="display:flex;gap:6px;">
          <button id="cs-lock-btn" style="display:${ADMIN_CONFIG.ADMIN_PASSWORD_HASH ? 'inline-block' : 'none'};background:#344;border:none;color:#aaa;padding:4px 10px;cursor:pointer;border-radius:4px;font-size:11px;" title="${canUseCloud() ? '管理员已解锁（点此锁定）' : '管理员登录（解锁云功能）'}">
            ${canUseCloud() ? '🔓 已解锁' : '🔒 管理员'}
          </button>
          <button id="cs-close" style="background:#555;border:none;color:#eee;padding:2px 10px;cursor:pointer;border-radius:4px;font-size:14px;">×</button>
        </div>
      </div>
      <div id="cs-auth-area" style="display:none;"></div>
      <div id="cs-body"></div>
      <input type="file" id="cs-fileinput" accept=".json" style="display:none;">
    `;
    document.body.appendChild(panel);

    const css = document.createElement('style');
    css.textContent = `
      #cloud-save-panel button { background:#222;color:#eee;border:1px solid #444;padding:8px 12px;cursor:pointer;border-radius:5px;font-family:monospace;font-size:12px;width:100%;text-align:left;margin-bottom:6px;transition:background 0.15s;}
      #cloud-save-panel button:hover { background:#333; }
      #cloud-save-panel button.cloud { background:#154; }
      #cloud-save-panel button.cloud:hover { background:#175; }
      #cloud-save-panel button.warn { background:#533; }
      #cloud-save-panel button.warn:hover { background:#744; }
      #cloud-save-panel hr { border:none;border-top:1px solid #333;margin:12px 0;}
      #cloud-save-panel input { width:100%;padding:8px;background:#111;border:1px solid #444;color:#eee;border-radius:5px;font-family:monospace;font-size:13px;box-sizing:border-box;}
      #cloud-save-panel .code-box { background:#0a0a0a;border:2px dashed #2a6;border-radius:8px;padding:20px;text-align:center;margin:10px 0;}
      #cloud-save-panel .code-num { font-size:36px;letter-spacing:8px;color:#2f8;font-weight:bold;}
      #cloud-save-panel .tip { font-size:11px;color:#888;margin-top:6px;}
    `;
    document.head.appendChild(css);

    document.getElementById('cs-close').onclick = () => panel.remove();
    document.getElementById('cs-fileinput').onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      setStatus('⏳ 导入中...');
      importFromFile(f).then(n => { setStatus(`✅ 已导入 ${n} 个存档`); refreshLocalList(); }).catch(err => setStatus('❌ ' + err.message));
    };
    document.getElementById('cs-lock-btn').onclick = () => {
      if (canUseCloud()) { lock(); setStatus('🔒 已锁定，云功能不可用'); renderCloudSection(); }
      else showAuthBox();
    };

    renderBody();
  }

  function setStatus(msg) {
    const el = document.getElementById('cs-status');
    if (el) el.textContent = msg;
  }

  function showAuthBox() {
    const authArea = document.getElementById('cs-auth-area');
    authArea.style.display = 'block';
    authArea.innerHTML = `
      <div style="background:#1a1a1a;border:1px solid #333;padding:14px;border-radius:6px;margin-bottom:12px;">
        <div style="color:#aaa;font-size:12px;margin-bottom:8px;">🔑 输入管理员密码以解锁云上传/恢复功能：</div>
        <input id="cs-pwd" type="password" placeholder="管理员密码" style="margin-bottom:8px;">
        <button id="cs-unlock" style="background:#2a6;border:none;color:#fff;padding:8px;cursor:pointer;border-radius:5px;text-align:center;">🔓 解锁</button>
      </div>
    `;
    document.getElementById('cs-unlock').onclick = async () => {
      const pwd = document.getElementById('cs-pwd').value;
      setStatus('⏳ 验证中...');
      try { await tryUnlock(pwd); setStatus('✅ 已解锁'); authArea.style.display = 'none'; renderBody(); }
      catch (e) { setStatus('❌ ' + e.message); }
    };
    document.getElementById('cs-pwd').addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('cs-unlock').click(); });
  }

  function renderBody() {
    if (!document.getElementById('cloud-save-panel')) return;
    const body = document.getElementById('cs-body');
    body.innerHTML = `
      <div id="cs-status" style="font-size:11px;color:#aaa;margin-bottom:10px;">加载中...</div>
      
      ${canUseCloud() ? `
      <div style="background:#0e1a12;border:1px solid #1f4;margin-bottom:12px;border-radius:6px;padding:12px;">
        <div style="color:#2f8;font-size:12px;margin-bottom:10px;">☁️ 云端存储（已解锁）</div>
        <div style="display:flex;gap:8px;">
          <button data-cmd="cloud-upload" class="cloud" style="flex:1;">⬆️ 上传存档</button>
          <button data-cmd="cloud-recover" class="cloud" style="flex:1;">🔑 凭码恢复</button>
        </div>
        <div style="display:flex;gap:8px;margin-top:8px;">
          <button data-cmd="cloud-list" style="flex:1;">📋 我的云存档</button>
          <button data-cmd="cloud-cleanup" style="flex:1;">🧹 清理过期</button>
        </div>
      </div>
      ` : `
      <div style="background:#1a1a1a;border:1px solid #333;border-radius:6px;padding:12px;margin-bottom:12px;">
        <div style="color:#aaa;font-size:12px;margin-bottom:6px;">☁️ 云端存储</div>
        <div style="color:#777;font-size:11px;">管理员解锁后可使用上传/恢复功能</div>
      </div>
      `}

      <hr>
      <div style="color:#aaa;font-size:12px;margin-bottom:8px;">📁 本地存档（自动保存在你的浏览器里）</div>
      <div style="display:flex;gap:8px;margin-bottom:10px;">
        <button data-cmd="export-file" style="flex:1;">📤 导出为文件</button>
        <button data-cmd="import-file" style="flex:1;">📥 从文件导入</button>
      </div>
      <div id="cs-local-list" style="max-height:200px;overflow-y:auto;"></div>
    `;

    // 事件委托
    body.onclick = e => {
      const btn = e.target.closest('button[data-cmd]');
      if (!btn) return;
      const cmd = btn.dataset.cmd;
      handleCmd(cmd);
    };

    refreshLocalList();
  }

  function refreshLocalList() {
    const listEl = document.getElementById('cs-local-list');
    if (!listEl) return;
    getAllWorlds().then(worlds => {
      if (!worlds.length) {
        listEl.innerHTML = '<div style="color:#666;font-size:11px;text-align:center;padding:16px;">还没有存档。进入游戏创建世界后自动保存。</div>';
        setStatus(`共 ${worlds.length} 个本地存档`); return;
      }
      setStatus(`共 ${worlds.length} 个本地存档`);
      listEl.innerHTML = worlds.map(w => `
        <div style="background:#1a1a1a;padding:6px 10px;margin-bottom:4px;border-radius:4px;display:flex;justify-content:space-between;align-items:center;font-size:11px;">
          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:230px;" title="${w.id}">
            ${w.name} <span style="color:#666;">(${new Date(w.savedAt||0).toLocaleDateString()})</span>
          </div>
          <div style="display:flex;gap:4px;">
            ${canUseCloud() ? `<button data-send="${w.id}" style="background:#154;border:none;color:#2f8;cursor:pointer;padding:2px 6px;border-radius:3px;font-size:10px;">⬆️</button>` : ''}
            <button data-del="${w.id}" style="background:#733;border:none;color:#fff;cursor:pointer;padding:2px 6px;border-radius:3px;font-size:10px;">🗑️</button>
          </div>
        </div>
      `).join('');
      listEl.querySelectorAll('button[data-del]').forEach(btn => {
        btn.onclick = () => { if (confirm('删除这个存档？')) { deleteWorld(btn.dataset.del).then(refreshLocalList); } };
      });
      listEl.querySelectorAll('button[data-send]').forEach(btn => {
        btn.onclick = async () => {
          setStatus('⏳ 上传中...');
          const world = worlds.find(w => w.id === btn.dataset.send);
          try {
            const r = await uploadToCloud(world);
            showUploadResult(r, world);
          } catch (e) { setStatus('❌ ' + e.message); }
        };
      });
    }).catch(e => setStatus('❌ ' + e.message));
  }

  function handleCmd(cmd) {
    if (cmd === 'export-file') { setStatus('⏳ 导出...'); exportToFile().then(n => setStatus(`✅ 已导出 ${n} 个存档`)).catch(e => setStatus('❌ ' + e.message)); }
    else if (cmd === 'import-file') document.getElementById('cs-fileinput').click();
    else if (cmd === 'cloud-upload') showUploadDialog();
    else if (cmd === 'cloud-recover') showRecoverDialog();
    else if (cmd === 'cloud-list') showMyCloudList();
    else if (cmd === 'cloud-cleanup') {
      setStatus('⏳ 清理过期...');
      cleanupExpired().then(n => setStatus(n > 0 ? `✅ 已清理 ${n} 个过期存档` : 'ℹ️ 没有过期的存档')).catch(e => setStatus('❌ ' + e.message));
    }
  }

  function showUploadDialog() {
    getAllWorlds().then(worlds => {
      if (!worlds.length) { alert('没有存档可上传'); return; }
      const names = worlds.map((w, i) => `${i + 1}. ${w.name}`).join('\n');
      const sel = prompt(`选择要上传的存档（输入编号）：\n\n${names}\n\n输入 "all" 上传全部，或留空取消`);
      if (!sel) return;
      if (sel === 'all') {
        (async () => {
          for (const w of worlds) {
            setStatus(`⏳ 上传 ${w.name}...`);
            try { await uploadToCloud(w); } catch (e) { console.warn(e); }
          }
          setStatus('✅ 全部上传完成（每个都会生成独立的取件码）');
          showMyCloudList();
        })();
      } else {
        const idx = parseInt(sel) - 1;
        if (idx >= 0 && idx < worlds.length) {
          setStatus('⏳ 上传中...');
          uploadToCloud(worlds[idx]).then(r => showUploadResult(r, worlds[idx])).catch(e => setStatus('❌ ' + e.message));
        } else alert('无效编号');
      }
    });
  }

  function showUploadResult(r, world) {
    const body = document.getElementById('cs-body');
    body.innerHTML = `
      <div style="background:#0e1a12;border:1px solid #1f4;border-radius:10px;padding:20px;text-align:center;">
        <div style="color:#2f8;font-size:12px;margin-bottom:8px;">✅ 上传成功</div>
        <div style="color:#aaa;font-size:12px;margin-bottom:12px;">${world.name}</div>
        <div class="code-box">
          <div style="color:#aaa;font-size:11px;margin-bottom:6px;">你的取件码</div>
          <div class="code-num">${r.code}</div>
        </div>
        <div class="tip">📌 标记 7 天有效（实际永久保存，Gist 不会自动删除）</div>
        <div class="tip">🔗 已存到你自己的 GitHub Gist（私密）</div>
        <hr>
        <button id="copy-code" style="background:#154;text-align:center;">📋 复制取件码</button>
        <button id="back-to-main" style="margin-top:6px;">← 返回</button>
      </div>
    `;
    document.getElementById('copy-code').onclick = () => {
      navigator.clipboard.writeText(r.code).then(() => {
        const btn = document.getElementById('copy-code');
        btn.textContent = '✅ 已复制';
        setTimeout(() => btn.textContent = '📋 复制取件码', 2000);
      });
    };
    document.getElementById('back-to-main').onclick = renderBody;
  }

  function showRecoverDialog() {
    const body = document.getElementById('cs-body');
    body.innerHTML = `
      <div style="background:#1a1a1a;border:1px solid #333;border-radius:8px;padding:16px;text-align:center;">
        <div style="color:#9cf;font-size:13px;margin-bottom:10px;">🔑 凭取件码恢复存档</div>
        <input id="cs-code-input" placeholder="6 位取件码（如 739214）" style="text-align:center;letter-spacing:6px;font-size:18px;padding:12px;">
        <button id="cs-do-recover" style="background:#2a6;text-align:center;margin-top:10px;">⬇️ 恢复存档</button>
        <div id="cs-recover-result" style="margin-top:10px;font-size:12px;"></div>
      </div>
    `;
    const doRecover = async () => {
      const code = document.getElementById('cs-code-input').value.trim();
      if (!/^\d{6}$/.test(code)) { document.getElementById('cs-recover-result').innerHTML = '<span style="color:#f66;">⚠️ 请输入 6 位数字</span>'; return; }
      document.getElementById('cs-recover-result').innerHTML = '<span style="color:#aaa;">⏳ 正在查找...</span>';
      try {
        const saved = await recoverByCode(code);
        await saveWorld(saved.world);
        document.getElementById('cs-recover-result').innerHTML = `<span style="color:#2f8;">✅ 已恢复：${saved.world.name}（创建于 ${new Date(saved.createdAt).toLocaleString()}）</span>`;
        setTimeout(renderBody, 1500);
      } catch (e) {
        document.getElementById('cs-recover-result').innerHTML = `<span style="color:#f66;">❌ ${e.message}</span>`;
      }
    };
    document.getElementById('cs-do-recover').onclick = doRecover;
    document.getElementById('cs-code-input').addEventListener('keydown', e => { if (e.key === 'Enter') doRecover(); });
  }

  function showMyCloudList() {
    const body = document.getElementById('cs-body');
    body.innerHTML = '<div id="cs-status">⏳ 加载云端存档...</div>';
    listMyGists().then(gists => {
      if (!gists.length) { setStatus('☁️ 你还没有云端存档'); return; }
      const rows = gists.map(g => {
        const f = Object.keys(g.files)[0];
        const codeMatch = f.match(/save-(\d{6})-/);
        const code = codeMatch ? codeMatch[1] : '??';
        return `
          <div style="background:#1a1a1a;padding:8px 10px;margin-bottom:6px;border-radius:5px;display:flex;justify-content:space-between;align-items:center;font-size:11px;">
            <div>
              <span style="color:#2f8;font-weight:bold;letter-spacing:3px;">${code}</span>
              <span style="color:#666;margin-left:6px;">${new Date(g.created_at).toLocaleDateString()}</span>
            </div>
            <button data-gist="${g.id}" style="background:#533;border:none;color:#fff;cursor:pointer;padding:2px 6px;border-radius:3px;font-size:10px;">🗑️</button>
          </div>
        `;
      }).join('');
      body.innerHTML = `
        <div style="color:#aaa;font-size:12px;margin-bottom:10px;">📋 我的云端存档（${gists.length} 个）</div>
        ${rows}
        <button id="cs-back" style="margin-top:10px;">← 返回</button>
      `;
      body.querySelectorAll('button[data-gist]').forEach(btn => {
        btn.onclick = () => {
          if (confirm('删除这个云端存档？')) {
            deleteGist(btn.dataset.gist).then(() => showMyCloudList()).catch(e => alert(e.message));
          }
        };
      });
      document.getElementById('cs-back').onclick = renderBody;
    }).catch(e => setStatus('❌ ' + e.message));
  }

  // ---------- 触发 ----------
  function setupTriggers() {
    let shiftCount = 0, lastShift = 0;
    document.addEventListener('keydown', e => {
      if (e.key === 'Shift') {
        const now = Date.now();
        if (now - lastShift < 800) shiftCount++; else shiftCount = 1;
        lastShift = now;
        if (shiftCount >= 3) { showOrToggle(); shiftCount = 0; }
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') { e.preventDefault(); showOrToggle(); }
    });
  }
  function showOrToggle() {
    const existing = document.getElementById('cloud-save-panel');
    if (existing) existing.remove(); else buildMainPanel();
  }

  // ---------- 启动 ----------
  function init() {
    openDB().then(() => {
      hookGameStorage();
      setupTriggers();
      console.log('[CloudSave v3] 连按 Shift×3 或 Ctrl+Shift+M 打开存档中心');
      if (!ADMIN_CONFIG.ADMIN_PASSWORD_HASH) {
        console.warn('[CloudSave] ⚠️ 云同步未配置！用 setup.html 生成配置贴到 cloud-save.js 顶部');
      }
    }).catch(e => console.error('[CloudSave] 启动失败:', e));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
