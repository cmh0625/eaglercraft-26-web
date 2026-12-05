# 🌐 EaglercraftX 26 Web — GitHub Pages 部署指南

一个在浏览器里运行 Minecraft 26.3 的网页版（EaglercraftX WASM-GC），附带云存档系统。

**演示**: 访问部署好的 GitHub Pages 链接就能直接玩 MC，无需安装。

---

## 📁 项目结构

```
eaglercraft-26-web/
├── index.html        ← Minecraft 本体 (82MB, 包含所有 WASM 代码和资源)
├── cloud-save.js     ← 云存档系统 (IndexedDB + GitHub Gist)
├── .gitignore
└── README.md         ← 本文件
```

---

## 🚀 部署步骤（详细版）

### 第一步：在 GitHub 上创建仓库

1. 登录 [github.com](https://github.com)
2. 点击右上角的 **+** 号 → **New repository**
3. 填写：
   - Repository name: `eaglercraft-26-web` （或 `webmc`，你喜欢就行）
   - 选择 **Public** （GitHub Pages 免费版必须是公开仓库；Private 仓库开 Pages 需要付费）
   - **不要** 勾选 "Add a README file"（我们有现成的）
4. 点击 **Create repository**

### 第二步：上传文件

有两种方式，选你觉得方便的：

#### 方式 A：GitHub 网页直接上传（最简单，不用命令行）

1. 进入刚创建的仓库页面
2. 点击 **Add file → Upload files**
3. 把本地 `eaglercraft-26-web` 文件夹里的这两个文件拖进去：
   - `index.html`
   - `cloud-save.js`
4. 底部点击 **Commit changes**
5. **注意**：`index.html` 有 82MB，网页上传可能需要几分钟，而且 GitHub 有 **100MB 单文件限制**。如果上传失败请用方式 B。

#### 方式 B：Git 命令行上传（推荐，最稳）

打开命令行（PowerShell 或 CMD），执行：

```bash
# 进入项目目录
cd C:\Users\gdcyg\Documents\deepseek-harness\default-workspace\eaglercraft-26-web

# 初始化 Git 仓库
git init

# 添加文件
git add index.html cloud-save.js

# 第一次提交
git commit -m "Initial commit: EaglercraftX 26.3"

# 连接远程仓库（把 cmh0625 替换成你的用户名）
git remote add origin https://github.com/cmh0625/eaglercraft-26-web.git

# 推送到 GitHub
git branch -M main
git push -u origin main
```

⚠️ **大文件警告**：`index.html` 82MB 虽然小于 GitHub 的 100MB 限制，但如果以后想加更多资源，建议使用 Git LFS：
```bash
git lfs install
git lfs track "*.html"
git lfs track "*.wasm"
```

### 第三步：开启 GitHub Pages

1. 仓库页面 → 顶部 **Settings**
2. 左侧菜单往下滚 → **Pages**
3. Source 选择 **Deploy from a branch**
4. Branch 选 `main`，目录选 `/ (root)`
5. 点击 **Save**
6. 等待 1-2 分钟，刷新页面，会显示你的网站地址：
   ```
   https://cmh0625.github.io/eaglercraft-26-web/
   ```

访问这个链接，就能在浏览器里玩 Minecraft 了！🎉

---

## ☁️ 云存档配置

### 方案说明

GitHub Pages 是纯静态的，没有后端。我们用**浏览器本地 IndexedDB + 管理员手动同步 GitHub Gist** 的方式。

### 默认行为（不需要改代码）

- 游戏自动存档到**浏览器本地**（IndexedDB）
- 关闭浏览器再打开，存档还在
- 但换台电脑 / 换个浏览器就没了

### 配置 Gist 云同步（管理员专属）

1. **生成 GitHub Personal Access Token**：
   - 打开 https://github.com/settings/tokens
   - 点击 **Generate new token (classic)**
   - Note 填 `Eaglercraft Cloud Save`
   - Expiration 选 `No expiration` 或你想要的期限
   - Scopes 只勾选 **`gist`** （这是最关键的一个权限）
   - 点击 **Generate token**
   - **复制好这个 token，只会显示一次！**

2. **创建一个 Secret Gist**：
   - 打开 https://gist.github.com/new
   - Description 填 `Eaglercraft Cloud Save`
   - File name 填 `eaglercraft-saves.json`
   - Content 填 `[]`
   - **选 Secret** （这样只有你自己能看到）
   - 点击 **Create secret gist**
   - 进入 Gist 页面，记下 URL 里的 ID，比如：`https://gist.github.com/cmh0625/abc123xyz` → ID 是 `abc123xyz`

3. **编辑 `cloud-save.js`**：
   - 用记事本或 VS Code 打开
   - 找到这三行，填好值：
     ```javascript
     const ADMIN_PASSWORD = 'changeme-admin-123';   // ← 改成你自己的密码
     const GITHUB_TOKEN   = 'ghp_xxxxxxxxxxxx';      // ← 你的 PAT
     const GIST_ID        = 'abc123xyz';             // ← 你的 Gist ID
     ```
   - 保存

4. **更新到 GitHub**：
   ```bash
   git add cloud-save.js
   git commit -m "Configure cloud save"
   git push
   ```

### 使用管理员面板

游戏运行时，以下两种方式打开管理员面板：

- **方式 1**：连按 **Shift 键 3 次**（1 秒内），右上角会出现一个 ☁️ 按钮
- **方式 2**：按 **Ctrl + Shift + S**

弹出密码框，输入 `cloud-save.js` 里设的密码，就能：
- 📤 **导出全部存档** → 下载成 JSON 文件
- 📥 **从文件导入** → 上传之前导出的文件
- ☁️ **推送到 Gist** → 把本地存档同步到你的私密 Gist
- ⬇️ **从 Gist 拉取** → 把 Gist 上的存档拉回本地

### 关于安全性

⚠️ **诚实警告**：由于 GitHub Pages 是静态托管，任何嵌入前端代码的 Token/密码理论上都可以被用户查看。这意味着：

- ✅ Gist 是 **Secret** 的，别人不知道 ID 就看不到内容
- ⚠️ Token 在浏览器里可见，**不要用你的主账号 token**，建议专门为云存档创建一个只带 `gist` scope 的 token
- ⚠️ 管理员密码只是防君子不防小人，但对普通访客已经足够了

---

## 🔧 关于第三方 JAR 模组

**短答案：直接用 Forge/Fabric 的 .jar 模组不可行。**

原因：EaglercraftX 把 Minecraft 的 Java 字节码编译成了 **WebAssembly** 在浏览器运行。传统模组依赖 Forge/Fabric loader 在 JVM 上加载字节码，这在 WASM 环境里不存在。

### 可选路线

1. **Eaglermod API**：Eaglercraft 官方有一套浏览器端的模组 API。需要用 Eaglercraft 专用的构建工具链，不是直接用 .jar。
2. **JavaScript 钩子**：我们可以写 JS 代码拦截游戏事件（方块放置、配方查询等），做一些简单的修改。
3. **暂不支持**：如果你只是想跑起来玩原版 MC，当前方案已经足够。

> 如果以后想尝试加模组，可以告诉我具体想实现什么效果，我帮你评估可行性。

---

## 🐛 常见问题

| 问题 | 解决方案 |
|------|----------|
| 页面加载慢 | index.html 82MB 确实大，第一次加载会等几秒，之后浏览器有缓存 |
| 白屏或崩溃 | 打开浏览器 F12 开发者工具，看 Console 有什么报错 |
| GitHub Pages 显示 404 | 等几分钟（有时 Pages 部署需要时间）；确认 branch 选对了 main |
| 手机上显示 "Rotate your device" | 需要横屏模式 |
| 存档丢失 | 本地清浏览器数据会删 IndexedDB。记得定期导出/推送到 Gist |
| `gh-pages` 分支 vs `main` | 我们用 `main` 分支部署，GitHub 现在默认支持 |

---

## 📚 相关资源

- EaglercraftX 原项目: https://github.com/lax1dude/eaglercraftx
- WASM-GC 移植: https://github.com/LucasGGamerM/eaglercraftX-wasm-gc
- 你参考的网站: https://scmc-nb.github.io/webmc/
- GitHub Pages 文档: https://docs.github.com/en/pages

---

**祝你在浏览器里玩 MC 愉快！** 🎮
