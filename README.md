# vibe-compiler（言译）

一个纯本地、不联网、不调用大模型的离线规则小工具，用来把随口乱喷的一段话（或者语音转出来的草稿）原地拆解整理，变成结构清楚、可以直接贴给 Cursor / Claude / ChatGPT / Gemini 的指令。

无第三方依赖，只用到 Node.js 标准库和原生 HTML / CSS / JS。详细玩法、快捷键和常见问题见 [**使用手册 (`USAGE.md`)**](USAGE.md)。

## 怎么启动

- **Windows 双击**：直接双击 [`启动言译.bat`](启动言译.bat)，默认在 `http://127.0.0.1:8766/` 打开工作台。
- **命令行**：
  ```powershell
  node server.js
  # 指定端口 / 不自动弹窗
  node server.js --port 8799 --no-open
  ```
- **没装 Node 也能用**：直接用浏览器打开 [`web/index.html`](web/index.html)，前端会自动切到本地内嵌的同一份 `engine/compiler.js` 离线跑。

## 主要做了什么

- **画布原位标注（`xraySpans`）**：口水填充词自动淡化；中途反悔撤回的功能划上红线（点一下可以反悔复活）；感觉词变成可点胶囊，能在默认 / 克制 / 拉满 / 忽略四档里切；互相打架的要求在画布下面弹出互斥按钮，直接拍板留哪边或折中。
- **像发微信一样一句一句连喷**：舞台底部有连发输入条，敲一句按 `Enter` 就追加进去重算；支持原生语音识别的浏览器里会自动出现麦克风键。
- **三种输出切换 + 自治度推子**：输出可以在「直接开干」「反审讯」「10 行以内 `VIBE.md`」之间切换；自治度推子控制让 AI 先给方案、正常接球还是直接出切片（高危操作如删库、`DROP TABLE`、`rm -rf`、`force push` 无论如何都不会被跳过）。
- **内置视觉调参面板**：顶栏点「调视觉」或者按 `Alt+Shift+V` 可以原地拉出 [optometrist-hud](https://github.com/HashtoAsh/optometrist-hud) 调参面板改配色和排版，平时零加载，退出自动还原。

## 文件结构

```text
.
├─ 启动言译.bat          Windows 启动脚本（保持 CRLF）
├─ server.js             本地 HTTP 服务（仅监听 127.0.0.1，严格静态白名单）
├─ engine/compiler.js    离线编译引擎（Node 与浏览器共用同一份）
├─ web/                  前端页面、样式、交互逻辑与内置 vendor 验光面板
├─ test/compiler.test.js 引擎与 HTTP 接口测试
├─ USAGE.md              使用手册
└─ README.md
```

## 局限

这是基于静态规则和词典的本地工具，不是大模型：它读不到你硬盘上的业务代码，也没法替你做复杂架构设计；界面上的清晰度分数只是按规则算出来的缺项提醒，不代表 AI 一次就能把代码写对。

## 本地测试

```powershell
node --check engine/compiler.js
node --check server.js
node --check web/app.js
node --check web/vibe-boot.js
node --test test/compiler.test.js
```

## 相关项目

- [anti-grill-skill](https://github.com/HashtoAsh/anti-grill-skill)：给 Coding Agent 用的反审讯顺聊 Skill 与本地分流钩子
- [optometrist-hud](https://github.com/HashtoAsh/optometrist-hud)：网页视觉 / 布局 / 文案 / 手感实时调参浮窗

## 许可

[MITNC-1.1](LICENSE)（`LicenseRef-MITNC-1.1`）
