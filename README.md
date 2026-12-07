# Antigravity Skills Manager

視覺化管理 Antigravity 本機全域 Skills 的插件：依使用階段快速查找繁體中文說明、檢視 `SKILL.md` 全文、一鍵更新受追蹤技能、歸檔復原與同步清鎖檔刪除。

## 功能特色

- **雙目錄掃描**：同時掃描 `~/.gemini/config/skills/` 與 `~/.agents/skills/`，並整合 `~/.agents/.skill-lock.json` 追蹤狀態。
- **繁體中文說明管理**：內建常用技能中文摘要，並支援透過 Agent 自動補寫與持久化儲存自訂中文說明。
- **完整生命週期操作**：支援透過 `npx skills` 更新單一／全部受追蹤技能、歸檔至 `~/.agents/skills-archive/`、復原與永久刪除。
- **開箱即用**：已預先打包 `dist/app.html`，安裝時只需安裝執行期依賴，無須額外編譯前端。

## 安裝方式

前置需求：**Node.js >= 18**。

### 1. 下載至 Antigravity 插件目錄

**macOS / Linux：**
```bash
git clone https://github.com/rakin-cheung/antigravity-skills-manager.git ~/.gemini/config/plugins/antigravity-skills-manager
cd ~/.gemini/config/plugins/antigravity-skills-manager
npm install --omit=dev
```

**Windows (PowerShell)：**
```powershell
git clone https://github.com/rakin-cheung/antigravity-skills-manager.git "$env:USERPROFILE\.gemini\config\plugins\antigravity-skills-manager"
cd "$env:USERPROFILE\.gemini\config\plugins\antigravity-skills-manager"
npm install --omit=dev
```

### 2. 重啟 Antigravity

重新啟動 Antigravity 後，即可在側邊面板開啟 **Antigravity Skills 管理器**，或直接在對話中輸入：
- 「開啟 Skills 管理器檢視目前所有技能與中文說明」
- 「幫我檢查有哪些全域技能可以更新」

## 開發與修改 UI

若修改了 `ui-src/` 底下的前端原始碼，需安裝開發依賴（含 `esbuild`）並重新打包 `dist/app.html`：

```bash
npm install
npm run build:ui
```

## 目錄結構

```text
antigravity-skills-manager/
├── assets/          # 插件圖示
├── dist/            # 預先打包的單檔 UI (app.html)
├── rules/           # Agent 自動同步中文說明規則 (AGENTS.md)
├── scripts/         # UI 打包腳本 (build-ui.mjs)
├── server/          # MCP Server 與預設中文說明
├── ui-src/          # 前端原始碼 (TypeScript / CSS / HTML)
├── mcp_config.json  # MCP Server 啟動設定
├── package.json
└── plugin.json
```
