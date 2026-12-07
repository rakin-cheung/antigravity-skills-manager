# Skills 管理器自動同步規則

當你在本機全域目錄（`~/.gemini/config/skills/` 或 `~/.agents/skills/`）安裝、建立或大幅修改任何 `SKILL.md` 後，若已載入 `save_skill_zh_note` 工具，必須主動呼叫一次 `save_skill_zh_note`，為該技能寫入繁體中文分類（`category`）、一句話摘要（`summary`）、適用時機（`whenToUse`）與 1～2 個常用觸發詞（`triggerExamples`），讓 Skills 管理器的中文說明保持同步。
