# kerno-ext

Kerno 的写端：Chrome 扩展。把 LeetCode 的 AC 采集下来，记成一次复习完成，
用一个 commit 写进你自己的私有数据仓库（`kerno-data`）。

设计见 `leetcode-journey/docs/superpowers/specs/2026-11-29-kerno-extension-capture-to-commit-design.md`。

## 构建与加载

```bash
npm install
echo "KERNO_GITHUB_CLIENT_ID=Iv23li..." > .env.local   # 见下
npm run build
```

然后 chrome://extensions → 打开开发者模式 → 加载已解压的扩展程序 → 选 `dist/`。

## Client ID 从哪来

需要你自己注册一个 GitHub App（扩展没有权限替你注册，也没有权限替你建仓）：

1. https://github.com/settings/apps/new
2. **Repository permissions** 只给 **Contents: Read and write**
3. 勾上 **Enable Device Flow**，保持 **Expire user authorization tokens** 勾上
4. Webhook 的 **Active** 去掉勾
5. 建完在页面顶部抄 **Client ID**（`Iv23li...`），写进 `.env.local`
6. **Install App** → **Only select repositories** → 只选数据仓库那一个

Client ID 不是秘密，它会明文编进 `dist/background.js`——Device Flow 不需要 client secret，
扩展里没有任何需要藏的东西。真正不能外泄的是运行期的 token，它只存在 IndexedDB 里。
