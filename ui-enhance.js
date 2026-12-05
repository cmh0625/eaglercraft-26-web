// ============================================================
//  Eaglercraft 新手引导 + Loading 动画
//  在游戏 WASM 加载完成前显示，提升体验
// ============================================================

(function () {
  'use strict';

  // ---------- Loading 动画 ----------
  function showLoading() {
    const loading = document.createElement('div');
    loading.id = 'eagler-loading';
    loading.innerHTML = `
      <style>
        #eagler-loading {
          position: fixed; inset: 0; z-index: 999999;
          background: #000;
          display: flex; flex-direction: column;
          justify-content: center; align-items: center;
          transition: opacity 0.6s ease;
        }
        #eagler-loading.fade-out { opacity: 0; pointer-events: none; }
        #eagler-loading .logo {
          font-family: monospace; color: #5c5;
          font-size: 22px; margin-bottom: 24px;
          text-shadow: 0 0 20px rgba(80,200,80,0.4);
          animation: pulse 2s ease-in-out infinite;
        }
        #eagler-loading .spinner {
          width: 50px; height: 50px;
          border: 3px solid #333; border-top-color: #5c5;
          border-radius: 50%;
          animation: spin 1s linear infinite;
        }
        #eagler-loading .tip {
          font-family: monospace; color: #666;
          font-size: 12px; margin-top: 20px;
          max-width: 360px; text-align: center;
          line-height: 1.6;
        }
        #eagler-loading .progress-text {
          font-family: monospace; color: #888;
          font-size: 11px; margin-top: 10px;
        }
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes pulse { 0%,100% { opacity: 0.6; } 50% { opacity: 1; } }
      </style>
      <div class="logo">⛏ Eaglercraft 26.3</div>
      <div class="spinner"></div>
      <div class="progress-text" id="eagler-load-progress">正在加载 Minecraft...</div>
      <div class="tip">
        首次加载约需 1-3 分钟，<br>
        请耐心等待，加载完成后游戏会自动开始
      </div>
    `;
    document.body.appendChild(loading);
    return loading;
  }

  // ---------- 进度追踪 ----------
  function trackProgress(loadingEl) {
    const progressEl = loadingEl.querySelector('#eagler-load-progress');
    
    // 监听 WASM 加载
    const origFetch = window.fetch;
    let totalLoaded = 0;
    let wasmLoaded = false;
    
    window.fetch = function () {
      return origFetch.apply(this, arguments).then(resp => {
        const url = arguments[0]?.url || arguments[0] || '';
        if (typeof url === 'string' && (url.includes('.wasm') || url.includes('.swbn') || url.includes('inline'))) {
          // 粗略进度提示
          if (!wasmLoaded) {
            progressEl.textContent = '正在初始化游戏引擎...';
          }
        }
        return resp;
      });
    };
    
    // 定时更新进度文本
    const messages = [
      '正在加载 Minecraft...',
      '正在初始化游戏引擎...',
      '正在生成地形数据...',
      '正在准备世界生成器...',
      '即将开始...'
    ];
    let idx = 0;
    const timer = setInterval(() => {
      if (idx < messages.length - 1) {
        progressEl.textContent = messages[++idx];
      }
    }, 2000);
    
    // 找游戏 canvas / 主要元素出现
    const checkReady = setInterval(() => {
      const canvas = document.querySelector('canvas');
      const titleScreen = document.querySelector('._eaglercraftX_title_element');
      if (canvas || titleScreen) {
        clearInterval(checkReady);
        clearInterval(timer);
        progressEl.textContent = '加载完成！';
        loadingEl.classList.add('fade-out');
        setTimeout(() => loadingEl.remove(), 700);
        // 加载完成后显示新手引导
        showTutorial();
      }
    }, 300);
    
    // 兜底：最多等 5 分钟
    setTimeout(() => {
      clearInterval(checkReady);
      clearInterval(timer);
      if (loadingEl.parentNode) {
        loadingEl.classList.add('fade-out');
        setTimeout(() => loadingEl.remove(), 700);
        showTutorial();
      }
    }, 300000);
  }

  // ---------- 新手引导 ----------
  const TUTORIAL_KEY = 'eaglerTutorialSeen';
  
  function showTutorial() {
    if (sessionStorage.getItem(TUTORIAL_KEY)) return;
    // 等一小会儿让游戏渲染一下
    setTimeout(() => buildTutorial(), 500);
  }

  function buildTutorial() {
    const pages = [
      {
        title: '🎮 欢迎来到 Eaglercraft',
        content: `
          <div style="font-size:13px;line-height:1.8;color:#bbb;">
            这是 Minecraft Java 版 26.3 在浏览器里的完整实现。<br><br>
            <strong style="color:#9cf;">你不需要下载任何东西</strong>，游戏直接在浏览器里运行。
          </div>
        `
      },
      {
        title: '⌨️ 基本操作',
        content: `
          <div style="font-size:12px;line-height:2;color:#bbb;">
            <div><kbd style="background:#333;padding:2px 8px;border-radius:3px;color:#fff;">W A S D</kbd> 移动</div>
            <div><kbd style="background:#333;padding:2px 8px;border-radius:3px;color:#fff;">空格</kbd> 跳跃</div>
            <div><kbd style="background:#333;padding:2px 8px;border-radius:3px;color:#fff;">Shift</kbd> 潜行</div>
            <div><kbd style="background:#333;padding:2px 8px;border-radius:3px;color:#fff;">鼠标左键</kbd> 破坏 / 攻击</div>
            <div><kbd style="background:#333;padding:2px 8px;border-radius:3px;color:#fff;">鼠标右键</kbd> 放置 / 交互</div>
            <div><kbd style="background:#333;padding:2px 8px;border-radius:3px;color:#fff;">E</kbd> 打开背包</div>
            <div><kbd style="background:#333;padding:2px 8px;border-radius:3px;color:#fff;">Esc</kbd> 暂停 / 释放鼠标</div>
          </div>
        `
      },
      {
        title: '💾 存档说明',
        content: `
          <div style="font-size:12px;line-height:1.8;color:#bbb;">
            <strong style="color:#6f6;">自动保存</strong>：游戏世界存在浏览器本地，关页面不丢失。<br><br>
            <strong style="color:#f96;">注意</strong>：清理浏览器数据会删除本地存档！<br><br>
            如果想保存到云端或导出存档，联系服主获取权限。
          </div>
        `
      },
      {
        title: '🚀 开始游戏',
        content: `
          <div style="font-size:12px;line-height:1.8;color:#bbb;">
            点下面的 <strong style="color:#2f8;">"进入游戏"</strong> 按钮开始吧！<br><br>
            在主菜单选 "Singleplayer" → "Create New World" 创建新世界。<br><br>
            祝你玩得开心！ 🎉
          </div>
        `
      }
    ];

    let currentPage = 0;

    const overlay = document.createElement('div');
    overlay.id = 'eagler-tutorial';
    overlay.innerHTML = `
      <style>
        #eagler-tutorial {
          position: fixed; inset: 0; z-index: 1000000;
          background: rgba(0,0,0,0.85);
          display: flex; justify-content: center; align-items: center;
          backdrop-filter: blur(4px);
        }
        #eagler-tutorial .box {
          width: 420px; max-width: 90vw;
          background: #1a1a1a; border: 1px solid #333; border-radius: 12px;
          padding: 28px; font-family: monospace;
          box-shadow: 0 10px 40px rgba(0,0,0,0.6);
        }
        #eagler-tutorial h2 { color: #9cf; margin: 0 0 20px 0; font-size: 16px; }
        #eagler-tutorial .content { min-height: 160px; margin-bottom: 20px; }
        #eagler-tutorial .nav {
          display: flex; justify-content: space-between; align-items: center;
          border-top: 1px solid #333; padding-top: 16px;
        }
        #eagler-tutorial button {
          background: #2a6; color: #fff; border: none; cursor: pointer;
          padding: 10px 22px; border-radius: 6px; font-family: monospace; font-size: 13px;
          transition: background 0.15s;
        }
        #eagler-tutorial button:hover { background: #3b7; }
        #eagler-tutorial button:disabled { background: #333; color: #666; cursor: not-allowed; }
        #eagler-tutorial button.secondary { background: #345; }
        #eagler-tutorial button.secondary:hover { background: #456; }
        #eagler-tutorial .dots { display: flex; gap: 6px; }
        #eagler-tutorial .dot {
          width: 8px; height: 8px; border-radius: 50%;
          background: #444; transition: background 0.2s;
        }
        #eagler-tutorial .dot.active { background: #2f8; }
        #eagler-tutorial .skip {
          background: transparent; color: #666; font-size: 11px;
          text-align: left; padding: 4px 0; text-decoration: underline;
        }
      </style>
      <div class="box">
        <h2 id="tut-title"></h2>
        <div class="content" id="tut-content"></div>
        <div class="nav">
          <button class="secondary skip" id="tut-skip">跳过教程 →</button>
          <div style="display:flex;align-items:center;gap:16px;">
            <div class="dots" id="tut-dots"></div>
            <button id="tut-next">下一页</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const titleEl = overlay.querySelector('#tut-title');
    const contentEl = overlay.querySelector('#tut-content');
    const dotsEl = overlay.querySelector('#tut-dots');
    const nextBtn = overlay.querySelector('#tut-next');

    // 画进度点
    pages.forEach((_, i) => {
      const dot = document.createElement('div');
      dot.className = 'dot' + (i === 0 ? ' active' : '');
      dotsEl.appendChild(dot);
    });

    function renderPage() {
      const p = pages[currentPage];
      titleEl.textContent = p.title;
      contentEl.innerHTML = p.content;
      dotsEl.querySelectorAll('.dot').forEach((d, i) => {
        d.classList.toggle('active', i === currentPage);
      });
      nextBtn.textContent = currentPage === pages.length - 1 ? '进入游戏 🎮' : '下一页 →';
    }

    function close() {
      sessionStorage.setItem(TUTORIAL_KEY, '1');
      overlay.style.opacity = '0';
      overlay.style.transition = 'opacity 0.3s';
      setTimeout(() => overlay.remove(), 300);
    }

    overlay.querySelector('#tut-skip').onclick = close;
    nextBtn.onclick = () => {
      if (currentPage < pages.length - 1) {
        currentPage++;
        renderPage();
      } else {
        close();
      }
    };

    renderPage();
  }

  // ---------- 启动 ----------
  const loadingEl = showLoading();
  trackProgress(loadingEl);

})();
