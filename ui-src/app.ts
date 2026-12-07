import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import { z } from 'zod';

interface ZhNote {
  category: string;
  summary: string;
  whenToUse: string;
  triggerExamples: string[];
  isCustom?: boolean;
}

interface SkillItem {
  id: string;
  name: string;
  description: string;
  lineCount: number;
  skillDir: string;
  skillFile: string;
  fileUri: string;
  location: string;
  allLocations: string[];
  modifiedAt: string;
  extraEntries: { name: string; type: string }[];
  tracked: boolean;
  source: string;
  sourceUrl: string | null;
  commit: string | null;
  updatedAt: string;
  zhNote: ZhNote | null;
}

interface ArchivedSkillItem {
  id: string;
  name: string;
  description: string;
  lineCount: number;
  skillDir: string;
  skillFile: string;
  fileUri: string;
  modifiedAt: string;
  zhSummary: string;
}

interface Snapshot {
  skills: SkillItem[];
  archived: ArchivedSkillItem[];
  categories: string[];
  sources: string[];
  stats: {
    total: number;
    tracked: number;
    local: number;
    archived: number;
    missingZh: number;
  };
  generatedAt: string;
  initialQuery?: string;
  initialCategory?: string;
}

interface SkillDetail {
  id: string;
  name: string;
  description: string;
  content: string;
  skillDir: string;
  skillFile: string;
  fileUri: string;
  archived: boolean;
  entries: { name: string; type: string }[];
  zhNote: ZhNote | null;
}

interface BannerState {
  type: 'info' | 'success' | 'error';
  message: string;
  log?: string;
  showLog?: boolean;
}

interface ConfirmAction {
  mode: 'archive' | 'delete' | 'delete-archived';
  skillId: string;
}

interface PromptModalState {
  title: string;
  copied: boolean;
  promptText: string;
  countLabel: string;
}

const state: {
  snapshot: Snapshot | null;
  tab: 'active' | 'archived';
  viewMode: 'auto' | 'compact' | 'card';
  expandedId: string | null;
  query: string;
  category: string;
  source: string;
  onlyMissingZh: boolean;
  busyGlobal: boolean;
  busySkillId: string | null;
  banner: BannerState | null;
  modalDetail: SkillDetail | null;
  modalLoading: boolean;
  promptModal: PromptModalState | null;
  confirm: ConfirmAction | null;
  canSendMessage: boolean;
  canUpdateContext: boolean;
} = {
  snapshot: null,
  tab: 'active',
  viewMode: 'auto',
  expandedId: null,
  query: '',
  category: '全部',
  source: '全部來源',
  onlyMissingZh: false,
  busyGlobal: false,
  busySkillId: null,
  banner: null,
  modalDetail: null,
  modalLoading: false,
  promptModal: null,
  confirm: null,
  canSendMessage: false,
  canUpdateContext: false,
};

const app = new App({ name: 'Skills 管理器', version: '1.1.0' }, {});

function effectiveViewMode(): 'compact' | 'card' {
  if (state.viewMode !== 'auto') return state.viewMode;
  // Side pane (narrow width or conversation-bound aux pane) defaults to compact list
  if (window.innerWidth <= 720 || state.canSendMessage) return 'compact';
  return 'card';
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function setBanner(type: BannerState['type'], message: string, log?: string) {
  state.banner = { type, message, log: log?.trim() || undefined, showLog: false };
  render();
}

function extractStructured<T>(result: unknown): T | null {
  const r = result as { structuredContent?: T } | null | undefined;
  return r && r.structuredContent ? r.structuredContent : null;
}

function applySnapshot(snap: Snapshot | null | undefined, applyInitialFilters = false) {
  if (!snap || !Array.isArray(snap.skills)) return;
  state.snapshot = snap;
  if (snap.stats.missingZh === 0) {
    state.onlyMissingZh = false;
  }
  if (applyInitialFilters) {
    if (snap.initialQuery) state.query = snap.initialQuery;
    if (snap.initialCategory) state.category = snap.initialCategory;
  }
  render();
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function callTool<T>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ ok: boolean; data: T | null; error?: string }> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    const data = extractStructured<T & { ok?: boolean; error?: string }>(res);
    if ((res as { isError?: boolean }).isError || (data && data.ok === false)) {
      const textErr =
        data?.error ||
        (res.content?.[0] && 'text' in res.content[0] ? res.content[0].text : '操作失敗');
      return { ok: false, data, error: textErr };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, data: null, error: err instanceof Error ? err.message : String(err) };
  }
}

async function refreshList() {
  state.busyGlobal = true;
  render();
  const res = await callTool<Snapshot>('ui_list_skills');
  state.busyGlobal = false;
  if (res.ok && res.data) {
    applySnapshot(res.data);
    setBanner('info', `已重新掃描：啟用 ${res.data.stats.total} 個、歸檔 ${res.data.stats.archived} 個。`);
  } else {
    setBanner('error', `重新整理失敗：${res.error || '未知錯誤'}`);
  }
}

async function updateAllSkills() {
  state.busyGlobal = true;
  setBanner('info', '正在執行 npx skills update -g -y，請稍候…');
  const res = await callTool<{ ok: boolean; log?: string; snapshot?: Snapshot }>('ui_update_all_skills');
  state.busyGlobal = false;
  if (res.data?.snapshot) applySnapshot(res.data.snapshot);
  if (res.ok) {
    setBanner('success', '全部受追蹤技能更新完成。', res.data?.log);
  } else {
    setBanner('error', `批次更新發生錯誤：${res.error || ''}`, res.data?.log);
  }
}

async function updateSingleSkill(skillId: string) {
  state.busySkillId = skillId;
  setBanner('info', `正在更新「${skillId}」…`);
  const res = await callTool<{ ok: boolean; log?: string; snapshot?: Snapshot }>('ui_update_skill', {
    name: skillId,
  });
  state.busySkillId = null;
  if (res.data?.snapshot) applySnapshot(res.data.snapshot);
  if (res.ok) {
    setBanner('success', `已更新「${skillId}」。`, res.data?.log);
  } else {
    setBanner('error', `更新「${skillId}」失敗：${res.error || ''}`, res.data?.log);
  }
}

async function archiveSkill(skillId: string) {
  state.busySkillId = skillId;
  state.confirm = null;
  setBanner('info', `正在將「${skillId}」歸檔至 skills-archive…`);
  const res = await callTool<{ ok: boolean; log?: string; snapshot?: Snapshot }>('ui_archive_skill', {
    name: skillId,
  });
  state.busySkillId = null;
  if (res.data?.snapshot) applySnapshot(res.data.snapshot);
  if (res.ok) {
    if (state.modalDetail?.id === skillId) state.modalDetail = null;
    if (state.expandedId === skillId) state.expandedId = null;
    setBanner('success', `已將「${skillId}」歸檔並同步清理鎖檔。`, res.data?.log);
  } else {
    setBanner('error', `歸檔失敗：${res.error || ''}`);
  }
}

async function deleteSkill(skillId: string, archived: boolean) {
  state.busySkillId = skillId;
  state.confirm = null;
  setBanner('info', `正在永久刪除「${skillId}」…`);
  const res = await callTool<{ ok: boolean; log?: string; snapshot?: Snapshot }>('ui_delete_skill', {
    name: skillId,
    archived,
  });
  state.busySkillId = null;
  if (res.data?.snapshot) applySnapshot(res.data.snapshot);
  if (res.ok) {
    if (state.modalDetail?.id === skillId) state.modalDetail = null;
    if (state.expandedId === skillId) state.expandedId = null;
    setBanner('success', `已永久刪除「${skillId}」。`, res.data?.log);
  } else {
    setBanner('error', `刪除失敗：${res.error || ''}`);
  }
}

async function restoreArchivedSkill(skillId: string) {
  state.busySkillId = skillId;
  setBanner('info', `正在復原「${skillId}」…`);
  const res = await callTool<{ ok: boolean; snapshot?: Snapshot }>('ui_restore_archived_skill', {
    name: skillId,
  });
  state.busySkillId = null;
  if (res.data?.snapshot) applySnapshot(res.data.snapshot);
  if (res.ok) {
    if (state.modalDetail?.id === skillId) state.modalDetail = null;
    setBanner('success', `已將「${skillId}」復原至 ~/.gemini/config/skills/${skillId}。`);
  } else {
    setBanner('error', `復原失敗：${res.error || ''}`);
  }
}

async function openDetail(skillId: string, archived = false) {
  state.modalLoading = true;
  state.modalDetail = null;
  render();
  const res = await callTool<SkillDetail>('ui_read_skill', { name: skillId, archived });
  state.modalLoading = false;
  if (res.ok && res.data) {
    state.modalDetail = res.data;
  } else {
    setBanner('error', `讀取「${skillId}」失敗：${res.error || ''}`);
  }
  render();
}

async function openFileInSidePane(fileUri: string) {
  try {
    const schema = z.object({ isError: z.boolean().optional() }).catchall(z.unknown());
    const result = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri: fileUri },
      },
      schema,
    );
    if (result?.isError) {
      setBanner('error', '無法在側欄開啟原檔（左側全頁視圖不支援此動作，請改從右側輔助面板開啟）。');
    }
  } catch {
    setBanner('error', '目前檢視環境不支援側欄開檔。');
  }
}

async function attachSkillToNextMessage(skill: SkillItem) {
  if (state.canUpdateContext) {
    try {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text: `使用者從 Skills 管理器選取了技能「${skill.name}」（路徑：${skill.skillFile}）。請先讀取該 SKILL.md 並依其規範處理使用者接下來的請求。`,
          },
        ],
      });
      setBanner('success', `已將「${skill.name}」附加到下一則對話，直接輸入需求即可套用！`);
      return;
    } catch {
      // Fallback to sendMessage below
    }
  }
  if (state.canSendMessage) {
    try {
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `請使用「${skill.name}」技能（${skill.skillFile}）協助我接下來的任務，先簡短確認已載入。`,
          },
        ],
      });
      setBanner('success', `已送出「${skill.name}」套用請求至目前對話。`);
    } catch (err) {
      setBanner('error', `無法套用到對話：${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

async function askAgentToTranslate(detail: SkillDetail) {
  const promptText = `請讀取技能「${detail.id}」（路徑：${detail.skillFile}），並呼叫 save_skill_zh_note 工具為它儲存簡明精準的繁體中文說明（包含 category、summary、whenToUse、triggerExamples）。`;
  if (!state.canSendMessage) {
    const copied = await copyTextToClipboard(promptText);
    state.promptModal = {
      title: `補寫「${detail.id}」繁體中文說明`,
      copied,
      promptText,
      countLabel: '單一技能補翻指令',
    };
    render();
    return;
  }
  try {
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: promptText,
        },
      ],
    });
    setBanner('success', `已請 Agent 幫「${detail.id}」補寫繁中說明，完成後按「重整」即可更新。`);
  } catch (err) {
    setBanner('error', `送出請求失敗：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function askAgentToTranslateAllMissing() {
  if (!state.snapshot) return;
  const missing = state.snapshot.skills.filter((s) => !s.zhNote || !s.zhNote.summary);
  if (missing.length === 0) return;
  const listText = missing.map((s) => `- ${s.id}: ${s.skillFile}`).join('\n');
  const promptText = `以下全域技能尚無繁體中文說明，請讀取它們的 SKILL.md 並逐一呼叫 save_skill_zh_note 補齊繁體中文分類、摘要、適用時機與觸發詞：\n${listText}`;

  if (!state.canSendMessage) {
    const copied = await copyTextToClipboard(promptText);
    state.promptModal = {
      title: `批次補齊 ${missing.length} 個待補中文技能`,
      copied,
      promptText,
      countLabel: `共 ${missing.length} 個技能`,
    };
    render();
    return;
  }

  try {
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: promptText,
        },
      ],
    });
    setBanner('success', `已請 Agent 批次補齊 ${missing.length} 個技能的繁中說明，完成後按「重整」即可顯示。`);
  } catch (err) {
    setBanner('error', `送出批次補翻失敗：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function saveNoteFromModal(form: HTMLFormElement) {
  if (!state.modalDetail) return;
  const fd = new FormData(form);
  const category = String(fd.get('category') || '其他／未分類');
  const summary = String(fd.get('summary') || '').trim();
  const whenToUse = String(fd.get('whenToUse') || '').trim();
  const triggersRaw = String(fd.get('triggers') || '');
  const triggerExamples = triggersRaw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!summary) {
    setBanner('error', '繁中一句話摘要不可為空。');
    return;
  }

  state.busySkillId = state.modalDetail.id;
  render();
  const res = await callTool<{ ok: boolean; snapshot?: Snapshot }>('save_skill_zh_note', {
    name: state.modalDetail.id,
    category,
    summary,
    whenToUse,
    triggerExamples,
  });
  state.busySkillId = null;

  if (res.ok && res.data?.snapshot) {
    applySnapshot(res.data.snapshot);
    state.modalDetail.zhNote = { category, summary, whenToUse, triggerExamples, isCustom: true };
    setBanner('success', `已儲存「${state.modalDetail.id}」的繁體中文說明。`);
  } else {
    setBanner('error', `儲存失敗：${res.error || ''}`);
  }
}

function getFilteredSkills(): SkillItem[] {
  if (!state.snapshot) return [];
  const q = state.query.trim().toLowerCase();
  return state.snapshot.skills.filter((s) => {
    if (state.onlyMissingZh && s.zhNote?.summary) return false;
    const cat = s.zhNote?.category || '其他／未分類';
    if (state.category !== '全部' && cat !== state.category) return false;
    if (state.source !== '全部來源' && s.source !== state.source) return false;
    if (!q) return true;
    const haystack = [
      s.id,
      s.name,
      s.description,
      s.source,
      s.zhNote?.category || '',
      s.zhNote?.summary || '',
      s.zhNote?.whenToUse || '',
      ...(s.zhNote?.triggerExamples || []),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

function getFilteredArchived(): ArchivedSkillItem[] {
  if (!state.snapshot) return [];
  const q = state.query.trim().toLowerCase();
  return state.snapshot.archived.filter((s) => {
    if (!q) return true;
    return `${s.id} ${s.name} ${s.description} ${s.zhSummary}`.toLowerCase().includes(q);
  });
}

function renderConfirmBox(s: { id: string; tracked?: boolean }, mode: ConfirmAction['mode'], isBusy: boolean): string {
  const msg =
    mode === 'archive'
      ? `確定將「<strong>${esc(s.id)}</strong>」備份至 <code>skills-archive</code> 並從啟用清單移除？`
      : mode === 'delete-archived'
        ? `確定<strong>永久刪除</strong>歸檔中的「<strong>${esc(s.id)}</strong>」？無法復原。`
        : `確定<strong>永久刪除</strong>「<strong>${esc(s.id)}</strong>」？此動作無法復原${s.tracked ? '（會同步清理 .skill-lock.json）' : ''}。`;

  return `
    <div class="confirm-box">
      <div>${msg}</div>
      <div class="confirm-actions">
        <button class="xs ${mode === 'archive' ? 'primary' : 'danger-solid'}" data-action="confirm-exec" ${isBusy ? 'disabled' : ''}>
          ${mode === 'archive' ? '確認歸檔' : '確認永久刪除'}
        </button>
        <button class="xs" data-action="confirm-cancel">取消</button>
      </div>
    </div>`;
}

function renderCompactActiveList(items: SkillItem[]): string {
  if (items.length === 0) {
    return `<div class="empty-state">沒有符合篩選條件的啟用技能。</div>`;
  }
  const canApply = state.canUpdateContext || state.canSendMessage;

  return `<div class="compact-list">${items
    .map((s) => {
      const cat = s.zhNote?.category || '其他／未分類';
      const isBusy = state.busyGlobal || state.busySkillId === s.id;
      const isExpanded = state.expandedId === s.id || (state.confirm && state.confirm.skillId === s.id);
      const isConfirming = state.confirm && state.confirm.skillId === s.id;
      const summaryText = s.zhNote?.summary || s.description || '尚未補寫說明';
      const hoverTitle = s.zhNote?.whenToUse ? `適用時機：${s.zhNote.whenToUse}` : summaryText;

      return `
      <div class="compact-row ${isExpanded ? 'expanded' : ''}" data-skill="${esc(s.id)}">
        <div class="compact-main" data-action="toggle-expand" data-id="${esc(s.id)}" title="${esc(hoverTitle)}">
          <div class="compact-info">
            <div class="compact-line1">
              <span class="compact-chevron">${isExpanded ? '▾' : '▸'}</span>
              <span class="compact-name">${esc(s.name)}</span>
              <span class="badge cat">${esc(cat)}</span>
              ${!s.tracked ? `<span class="badge local">自訂</span>` : ''}
              ${!s.zhNote?.summary ? `<span class="badge missing">待補中文</span>` : ''}
            </div>
            <div class="compact-summary">${esc(summaryText)}</div>
          </div>
          <div class="compact-quick-actions" data-stop-expand="1">
            ${
              canApply
                ? `<button class="xs soft-accent" data-action="apply" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''} title="附加到下一則對話">套用</button>`
                : ''
            }
            <button class="xs" data-action="detail" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''} title="查看全文與編輯中文說明">查看</button>
          </div>
        </div>

        ${
          isExpanded
            ? `<div class="compact-drawer">
                ${
                  s.zhNote?.whenToUse
                    ? `<p class="zh-when"><strong>適用時機：</strong>${esc(s.zhNote.whenToUse)}</p>`
                    : ''
                }
                ${
                  s.zhNote?.triggerExamples?.length
                    ? `<div class="triggers">${s.zhNote.triggerExamples
                        .map((t) => `<span class="trigger-chip" data-copy="${esc(t)}" title="點擊複製觸發句">${esc(t)}</span>`)
                        .join('')}</div>`
                    : ''
                }
                <div class="card-meta">
                  <span>${esc(s.source)}</span>
                  <span>${esc(s.location)}</span>
                  <span>${s.lineCount} 行</span>
                  ${s.commit ? `<span>#${esc(s.commit)}</span>` : ''}
                  <span>${esc(formatDate(s.updatedAt))}</span>
                </div>
                ${isConfirming ? renderConfirmBox(s, state.confirm!.mode, isBusy) : ''}
                <div style="display:flex;flex-wrap:wrap;gap:5px;">
                  <button class="xs" data-action="detail" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>全文 / 編輯中文</button>
                  ${
                    s.tracked
                      ? `<button class="xs" data-action="update" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>${state.busySkillId === s.id ? '更新中…' : '更新'}</button>`
                      : `<button class="xs" disabled title="本地自訂技能不受 npx skills 覆蓋">本地鎖定</button>`
                  }
                  <button class="xs" data-action="ask-archive" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>歸檔</button>
                  <button class="xs danger" data-action="ask-delete" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>刪除</button>
                </div>
              </div>`
            : ''
        }
      </div>`;
    })
    .join('')}</div>`;
}

function renderCardActiveGrid(items: SkillItem[]): string {
  if (items.length === 0) {
    return `<div class="empty-state">沒有符合篩選條件的啟用技能。</div>`;
  }
  const canApply = state.canUpdateContext || state.canSendMessage;

  return `<div class="cards-grid">${items
    .map((s) => {
      const cat = s.zhNote?.category || '其他／未分類';
      const isBusy = state.busyGlobal || state.busySkillId === s.id;
      const isConfirming = state.confirm && state.confirm.skillId === s.id;

      return `
      <article class="card" data-skill="${esc(s.id)}">
        <div class="card-head">
          <div class="skill-name">${esc(s.name)}</div>
          <div class="badges">
            <span class="badge cat">${esc(cat)}</span>
            ${
              s.tracked
                ? `<span class="badge">${esc(s.source)}</span>`
                : `<span class="badge local">本地自訂</span>`
            }
            ${!s.zhNote?.summary ? `<span class="badge missing">待補中文</span>` : ''}
          </div>
        </div>

        ${
          s.zhNote?.summary
            ? `<p class="zh-summary">${esc(s.zhNote.summary)}</p>`
            : `<p class="en-fallback">${esc(s.description || '無描述')}</p>`
        }

        ${
          s.zhNote?.whenToUse
            ? `<p class="zh-when"><strong>適用時機：</strong>${esc(s.zhNote.whenToUse)}</p>`
            : ''
        }

        ${
          s.zhNote?.triggerExamples?.length
            ? `<div class="triggers">${s.zhNote.triggerExamples
                .map((t) => `<span class="trigger-chip" data-copy="${esc(t)}" title="點擊複製觸發句">${esc(t)}</span>`)
                .join('')}</div>`
            : ''
        }

        <div class="card-meta">
          <span>${esc(s.location)}</span>
          <span>${s.lineCount} 行</span>
          ${s.commit ? `<span>#${esc(s.commit)}</span>` : ''}
          <span>更新 ${esc(formatDate(s.updatedAt))}</span>
        </div>

        ${isConfirming ? renderConfirmBox(s, state.confirm!.mode, isBusy) : ''}

        <div class="card-actions">
          ${
            canApply
              ? `<button class="sm soft-accent" data-action="apply" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>套用到對話</button>`
              : ''
          }
          <button class="sm" data-action="detail" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>查看 / 中文說明</button>
          ${
            s.tracked
              ? `<button class="sm" data-action="update" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>${state.busySkillId === s.id ? '更新中…' : '更新'}</button>`
              : `<button class="sm" disabled title="本地自訂技能不受 npx skills 覆蓋">本地鎖定</button>`
          }
          <button class="sm" data-action="ask-archive" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>歸檔</button>
          <button class="sm danger" data-action="ask-delete" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>刪除</button>
        </div>
      </article>`;
    })
    .join('')}</div>`;
}

function renderArchivedView(items: ArchivedSkillItem[], mode: 'compact' | 'card'): string {
  if (items.length === 0) {
    return `<div class="empty-state">歸檔區（~/.agents/skills-archive）目前沒有符合條件的技能。</div>`;
  }

  if (mode === 'compact') {
    return `<div class="compact-list">${items
      .map((s) => {
        const isBusy = state.busyGlobal || state.busySkillId === s.id;
        const isConfirming =
          state.confirm && state.confirm.mode === 'delete-archived' && state.confirm.skillId === s.id;
        return `
        <div class="compact-row ${isConfirming ? 'expanded' : ''}">
          <div class="compact-main" data-action="detail-archived" data-id="${esc(s.id)}">
            <div class="compact-info">
              <div class="compact-line1">
                <span class="compact-name">${esc(s.name)}</span>
                <span class="badge">${s.lineCount} 行</span>
              </div>
              <div class="compact-summary" style="padding-left:0;">${esc(s.zhSummary || s.description || '無描述')}</div>
            </div>
            <div class="compact-quick-actions" data-stop-expand="1">
              <button class="xs primary" data-action="restore" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>復原</button>
              <button class="xs danger" data-action="ask-delete-archived" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>刪</button>
            </div>
          </div>
          ${isConfirming ? `<div class="compact-drawer">${renderConfirmBox(s, 'delete-archived', isBusy)}</div>` : ''}
        </div>`;
      })
      .join('')}</div>`;
  }

  return `<div class="cards-grid">${items
    .map((s) => {
      const isBusy = state.busyGlobal || state.busySkillId === s.id;
      const isConfirming =
        state.confirm && state.confirm.mode === 'delete-archived' && state.confirm.skillId === s.id;
      return `
      <article class="card">
        <div class="card-head">
          <div class="skill-name">${esc(s.name)}</div>
          <span class="badge">已歸檔</span>
        </div>
        <p class="${s.zhSummary ? 'zh-summary' : 'en-fallback'}">${esc(s.zhSummary || s.description || '無描述')}</p>
        <div class="card-meta">
          <span>~/.agents/skills-archive</span>
          <span>${s.lineCount} 行</span>
          <span>${esc(formatDate(s.modifiedAt))}</span>
        </div>
        ${isConfirming ? renderConfirmBox(s, 'delete-archived', isBusy) : ''}
        <div class="card-actions">
          <button class="sm primary" data-action="restore" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>復原啟用</button>
          <button class="sm" data-action="detail-archived" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>查看原文</button>
          <button class="sm danger" data-action="ask-delete-archived" data-id="${esc(s.id)}" ${isBusy ? 'disabled' : ''}>永久刪除</button>
        </div>
      </article>`;
    })
    .join('')}</div>`;
}

function renderModal(): string {
  if (!state.modalLoading && !state.modalDetail) return '';
  if (state.modalLoading) {
    return `
      <div class="modal-backdrop open" data-action="close-modal-backdrop">
        <div class="modal">
          <div class="modal-header">
            <h2 class="modal-title">讀取技能中…</h2>
            <button class="sm" data-action="close-modal">關閉</button>
          </div>
          <div class="modal-body"><div class="empty-state">載入 SKILL.md 內容…</div></div>
        </div>
      </div>`;
  }

  const d = state.modalDetail!;
  const categories = state.snapshot?.categories || ['動手前思考', '調查與除錯', '審查與收斂', '溝通與寫作', '其他／未分類'];
  const note = d.zhNote;
  const currentCat = note?.category || '其他／未分類';
  const isBusy = state.busyGlobal || state.busySkillId === d.id;
  const activeMeta = !d.archived ? state.snapshot?.skills.find((s) => s.id === d.id) : null;
  const isTracked = Boolean(activeMeta?.tracked);
  const canApply = !d.archived && (state.canUpdateContext || state.canSendMessage);
  const isConfirming = state.confirm && state.confirm.skillId === d.id;

  return `
    <div class="modal-backdrop open" data-action="close-modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <h2 class="modal-title">${esc(d.name)} ${d.archived ? '(歸檔)' : ''}</h2>
            <div style="font-size:10.5px;color:var(--fg-3);margin-top:2px;">${esc(d.skillFile)}</div>
          </div>
          <div style="display:flex;gap:5px;">
            ${
              state.canSendMessage
                ? `<button class="xs soft-accent" data-action="open-file" data-uri="${esc(d.fileUri)}">側欄開檔</button>`
                : ''
            }
            <button class="xs" data-action="close-modal">關閉</button>
          </div>
        </div>

        <div class="modal-body">
          ${
            !d.archived
              ? `<div>
                  <div class="row-between" style="margin-bottom:5px;">
                    <h3 class="section-title" style="margin:0;">繁體中文解釋與使用備忘</h3>
                    <button class="xs soft-accent" data-action="ai-translate" ${isBusy ? 'disabled' : ''}>
                      ${state.canSendMessage ? '請 Agent 補寫繁中說明' : '複製補翻指令'}
                    </button>
                  </div>
                  <form id="zh-note-form" class="form-grid">
                    <div class="form-field">
                      <label for="f-category">使用階段分類</label>
                      <select id="f-category" name="category">
                        ${categories
                          .map((c) => `<option value="${esc(c)}" ${c === currentCat ? 'selected' : ''}>${esc(c)}</option>`)
                          .join('')}
                      </select>
                    </div>
                    <div class="form-field">
                      <label for="f-summary">一句話中文摘要</label>
                      <input id="f-summary" name="summary" type="text" required placeholder="這個技能核心做什麼？" value="${esc(note?.summary || '')}" />
                    </div>
                    <div class="form-field">
                      <label for="f-when">適用時機（提醒自己什麼時候用）</label>
                      <textarea id="f-when" name="whenToUse" placeholder="例如：準備合併高風險 PR 前、改動共用元件時…">${esc(note?.whenToUse || '')}</textarea>
                    </div>
                    <div class="form-field">
                      <label for="f-triggers">常用觸發詞（每行或逗號分隔）</label>
                      <input id="f-triggers" name="triggers" type="text" placeholder="/blast-radius, 檢查這個改動的影響範圍" value="${esc((note?.triggerExamples || []).join('，'))}" />
                    </div>
                    <div style="display:flex;justify-content:flex-end;">
                      <button type="submit" class="primary" ${isBusy ? 'disabled' : ''}>${state.busySkillId === d.id ? '處理中…' : '儲存繁中說明'}</button>
                    </div>
                  </form>
                </div>`
              : ''
          }

          <div>
            <h3 class="section-title">SKILL.md 原文（附屬項目：${esc(d.entries.map((e) => e.name).join(', ') || '無')}）</h3>
            <pre class="code-viewer">${esc(d.content)}</pre>
          </div>
        </div>

        <div class="modal-footer">
          ${isConfirming ? renderConfirmBox({ id: d.id, tracked: isTracked }, state.confirm!.mode, isBusy) : ''}
          <div class="modal-footer-actions">
            <div class="modal-footer-group">
              ${
                canApply
                  ? `<button class="sm soft-accent" data-action="apply" data-id="${esc(d.id)}" ${isBusy ? 'disabled' : ''}>套用到對話</button>`
                  : ''
              }
              ${
                !d.archived
                  ? isTracked
                    ? `<button class="sm" data-action="update" data-id="${esc(d.id)}" ${isBusy ? 'disabled' : ''}>${state.busySkillId === d.id ? '更新中…' : '更新'}</button>`
                    : `<button class="sm" disabled title="本地自訂技能不受 npx skills 覆蓋">本地鎖定</button>`
                  : `<button class="sm primary" data-action="restore" data-id="${esc(d.id)}" ${isBusy ? 'disabled' : ''}>復原啟用</button>`
              }
            </div>
            <div class="modal-footer-group">
              ${
                !d.archived
                  ? `<button class="sm" data-action="ask-archive" data-id="${esc(d.id)}" ${isBusy ? 'disabled' : ''}>歸檔</button>
                     <button class="sm danger" data-action="ask-delete" data-id="${esc(d.id)}" ${isBusy ? 'disabled' : ''}>永久刪除</button>`
                  : `<button class="sm danger" data-action="ask-delete-archived" data-id="${esc(d.id)}" ${isBusy ? 'disabled' : ''}>永久刪除</button>`
              }
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

function renderPromptModal(): string {
  const pm = state.promptModal;
  if (!pm) return '';
  return `
    <div class="modal-backdrop prompt-modal-backdrop open" data-action="close-prompt-modal-backdrop">
      <div class="modal prompt-modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <h2 class="modal-title">${esc(pm.title)}</h2>
            <div style="font-size:10.5px;color:var(--fg-3);margin-top:2px;">${esc(pm.countLabel)}</div>
          </div>
          <button class="xs" data-action="close-prompt-modal">關閉</button>
        </div>

        <div class="modal-body">
          <div class="prompt-callout ${pm.copied ? 'copied' : 'warn'}">
            <strong>${pm.copied ? '已將補翻指令複製到剪貼簿！' : '無法自動寫入剪貼簿，請手動複製下方指令。'}</strong>
            <ol class="prompt-steps">
              <li>請<strong>開啟或切換到任一 Antigravity 對話視窗</strong>（目前全頁視圖未綁定對話）。</li>
              <li>在輸入框貼上（<code>Ctrl+V</code>）並送出，Agent 就會逐一呼叫 <code>save_skill_zh_note</code> 補齊中文說明。</li>
              <li>完成後回到此頁面點擊「<strong>重整</strong>」即可看到更新結果。</li>
            </ol>
          </div>

          <div>
            <h3 class="section-title">補翻指令預覽</h3>
            <pre class="code-viewer" style="max-height:240px;">${esc(pm.promptText)}</pre>
          </div>
        </div>

        <div class="modal-footer">
          <div class="modal-footer-actions">
            <div class="modal-footer-group">
              <button class="sm soft-accent" data-action="recopy-prompt">重新複製指令</button>
            </div>
            <div class="modal-footer-group">
              <button class="sm primary" data-action="close-prompt-modal">我知道了</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

function renderListHtml(): string {
  if (!state.snapshot) return '';
  const mode = effectiveViewMode();
  const activeFiltered = getFilteredSkills();
  const archivedFiltered = getFilteredArchived();
  return state.tab === 'active'
    ? mode === 'compact'
      ? renderCompactActiveList(activeFiltered)
      : renderCardActiveGrid(activeFiltered)
    : renderArchivedView(archivedFiltered, mode);
}

function updateListOnly() {
  const mainEl = document.getElementById('skills-main');
  if (!mainEl) {
    render();
    return;
  }
  mainEl.innerHTML = renderListHtml();
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  if (!state.snapshot) {
    root.innerHTML = `<div style="padding:16px;"><div class="empty-state">正在連線 Antigravity 並掃描本機 Skills…</div></div>`;
    return;
  }

  const snap = state.snapshot;
  const mode = effectiveViewMode();

  const bannerHtml = state.banner
    ? `<div class="banner show ${esc(state.banner.type)}">
        <div class="banner-head">
          <span>${esc(state.banner.message)}</span>
          <div style="display:flex;gap:4px;">
            ${
              state.banner.log
                ? `<button class="xs" data-action="toggle-log">${state.banner.showLog ? '隱藏日誌' : '日誌'}</button>`
                : ''
            }
            <button class="xs" data-action="close-banner">✕</button>
          </div>
        </div>
        ${state.banner.log && state.banner.showLog ? `<pre class="banner-log">${esc(state.banner.log)}</pre>` : ''}
      </div>`
    : '';

  root.innerHTML = `
    <div class="top-chrome">
      <header class="header">
        <div class="header-left">
          <h1 class="title">Skills 管理器</h1>
          <div class="stats-row">
            <span class="stat-pill">啟用 ${snap.stats.total}</span>
            <span class="stat-pill">追蹤 ${snap.stats.tracked}</span>
            <span class="stat-pill">歸檔 ${snap.stats.archived}</span>
            ${
              snap.stats.missingZh > 0
                ? `<button class="stat-pill stat-pill-btn missing ${state.onlyMissingZh ? 'active' : ''}" data-action="toggle-missing-filter" title="點擊篩選待補中文的技能">待補中文 ${snap.stats.missingZh}${state.onlyMissingZh ? ' ✓' : ''}</button>`
                : ''
            }
          </div>
        </div>
        <div class="header-actions">
          ${
            snap.stats.missingZh > 0
              ? `<button class="xs soft-accent" data-action="ai-translate-all" ${state.busyGlobal ? 'disabled' : ''} title="${state.canSendMessage ? '直接請目前對話的 Agent 批次補齊繁中說明' : '複製批次補翻指令並提示開啟對話貼上執行'}">補齊待翻 (${snap.stats.missingZh})</button>`
              : ''
          }
          <button class="xs" data-action="toggle-view" title="切換精簡清單列或完整卡片">${mode === 'compact' ? '切卡片' : '切精簡列'}</button>
          <button class="xs" data-action="refresh" ${state.busyGlobal ? 'disabled' : ''}>重整</button>
          <button class="xs primary" data-action="update-all" ${state.busyGlobal || snap.stats.tracked === 0 ? 'disabled' : ''}>
            ${state.busyGlobal ? '更新中…' : `全更新`}
          </button>
        </div>
      </header>

      ${bannerHtml}

      <div class="top-bar">
        <div class="tabs">
          <button class="tab-btn ${state.tab === 'active' ? 'active' : ''}" data-action="tab-active">啟用 (${snap.stats.total})</button>
          <button class="tab-btn ${state.tab === 'archived' ? 'active' : ''}" data-action="tab-archived">歸檔 (${snap.stats.archived})</button>
        </div>
        <input
          id="search-box"
          class="search-input"
          type="search"
          placeholder="搜名稱、中文用途、觸發詞…"
          value="${esc(state.query)}"
        />
        ${
          state.tab === 'active'
            ? `<select id="source-select" class="select-input">
                <option value="全部來源" ${state.source === '全部來源' ? 'selected' : ''}>全部來源</option>
                ${snap.sources
                  .map((src) => `<option value="${esc(src)}" ${state.source === src ? 'selected' : ''}>${esc(src)}</option>`)
                  .join('')}
              </select>`
            : ''
        }
      </div>

      ${
        state.tab === 'active'
          ? `<div class="category-pills">
              ${['全部', ...snap.categories]
                .map(
                  (c) =>
                    `<button class="pill ${state.category === c ? 'active' : ''}" data-action="cat" data-cat="${esc(c)}">${esc(c)}</button>`,
                )
                .join('')}
            </div>`
          : ''
      }
    </div>

    <main id="skills-main" class="scroll-main">
      ${renderListHtml()}
    </main>

    ${renderModal()}
    ${renderPromptModal()}
  `;

  bindEvents();
}

function bindEvents() {
  const searchBox = document.getElementById('search-box') as HTMLInputElement | null;
  if (searchBox) {
    let isComposing = false;
    searchBox.addEventListener('compositionstart', () => {
      isComposing = true;
    });
    searchBox.addEventListener('compositionend', () => {
      isComposing = false;
      state.query = searchBox.value;
      updateListOnly();
    });
    searchBox.addEventListener('input', (e) => {
      if ((e as InputEvent).isComposing || isComposing) return;
      state.query = searchBox.value;
      updateListOnly();
    });
  }

  const sourceSelect = document.getElementById('source-select') as HTMLSelectElement | null;
  if (sourceSelect) {
    sourceSelect.addEventListener('change', (e) => {
      state.source = (e.target as HTMLSelectElement).value;
      render();
    });
  }

  const noteForm = document.getElementById('zh-note-form') as HTMLFormElement | null;
  if (noteForm) {
    noteForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void saveNoteFromModal(noteForm);
    });
  }
}

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  const copyEl = target.closest<HTMLElement>('[data-copy]');
  if (copyEl) {
    const text = copyEl.dataset.copy || '';
    if (text && navigator.clipboard) {
      void navigator.clipboard.writeText(text).then(
        () => setBanner('info', `已複製觸發句：「${text}」`),
        () => setBanner('info', `觸發句：${text}`),
      );
    }
    return;
  }

  const actionEl = target.closest<HTMLElement>('[data-action]');
  if (!actionEl) return;

  const action = actionEl.dataset.action;
  const id = actionEl.dataset.id || '';

  if (action === 'toggle-expand' && target.closest('[data-stop-expand="1"]')) {
    return;
  }
  if (action === 'close-modal-backdrop' && target !== actionEl) return;
  if (action === 'close-prompt-modal-backdrop' && target !== actionEl) return;

  switch (action) {
    case 'toggle-missing-filter':
      state.tab = 'active';
      state.onlyMissingZh = !state.onlyMissingZh;
      render();
      break;
    case 'close-prompt-modal':
    case 'close-prompt-modal-backdrop':
      state.promptModal = null;
      render();
      break;
    case 'recopy-prompt':
      if (state.promptModal) {
        void copyTextToClipboard(state.promptModal.promptText).then((ok) => {
          if (state.promptModal) {
            state.promptModal.copied = ok;
            setBanner(
              ok ? 'success' : 'error',
              ok ? '已重新複製補翻指令，請開啟任一對話視窗貼上送出。' : '無法自動寫入剪貼簿，請手動全選預覽文字複製。',
            );
          }
        });
      }
      break;
    case 'toggle-view':
      state.viewMode = effectiveViewMode() === 'compact' ? 'card' : 'compact';
      render();
      break;
    case 'toggle-expand':
      state.expandedId = state.expandedId === id ? null : id;
      if (state.confirm && state.confirm.skillId !== id) state.confirm = null;
      render();
      break;
    case 'refresh':
      void refreshList();
      break;
    case 'update-all':
      void updateAllSkills();
      break;
    case 'ai-translate-all':
      void askAgentToTranslateAllMissing();
      break;
    case 'tab-active':
      state.tab = 'active';
      state.confirm = null;
      render();
      break;
    case 'tab-archived':
      state.tab = 'archived';
      state.confirm = null;
      render();
      break;
    case 'cat':
      state.category = actionEl.dataset.cat || '全部';
      render();
      break;
    case 'close-banner':
      state.banner = null;
      render();
      break;
    case 'toggle-log':
      if (state.banner) {
        state.banner.showLog = !state.banner.showLog;
        render();
      }
      break;
    case 'detail':
      void openDetail(id, false);
      break;
    case 'detail-archived':
      void openDetail(id, true);
      break;
    case 'close-modal':
    case 'close-modal-backdrop':
      state.modalDetail = null;
      state.modalLoading = false;
      render();
      break;
    case 'open-file':
      if (actionEl.dataset.uri) void openFileInSidePane(actionEl.dataset.uri);
      break;
    case 'ai-translate':
      if (state.modalDetail) void askAgentToTranslate(state.modalDetail);
      break;
    case 'apply': {
      const skill = state.snapshot?.skills.find((s) => s.id === id);
      if (skill) void attachSkillToNextMessage(skill);
      break;
    }
    case 'update':
      void updateSingleSkill(id);
      break;
    case 'ask-archive':
      state.expandedId = id;
      state.confirm = { mode: 'archive', skillId: id };
      render();
      break;
    case 'ask-delete':
      state.expandedId = id;
      state.confirm = { mode: 'delete', skillId: id };
      render();
      break;
    case 'ask-delete-archived':
      state.confirm = { mode: 'delete-archived', skillId: id };
      render();
      break;
    case 'confirm-cancel':
      state.confirm = null;
      render();
      break;
    case 'confirm-exec':
      if (state.confirm) {
        const { mode, skillId } = state.confirm;
        if (mode === 'archive') void archiveSkill(skillId);
        else if (mode === 'delete') void deleteSkill(skillId, false);
        else if (mode === 'delete-archived') void deleteSkill(skillId, true);
      }
      break;
    case 'restore':
      void restoreArchivedSkill(id);
      break;
  }
});

let resizeTimer: number | undefined;
window.addEventListener('resize', () => {
  if (state.viewMode !== 'auto') return;
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => render(), 120);
});

// Register MCP App handlers BEFORE connect()
app.ontoolinput = () => {
  if (!state.snapshot) render();
};

app.ontoolresult = (result) => {
  const snap = extractStructured<Snapshot>(result);
  if (snap) applySnapshot(snap, true);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
    state.canSendMessage = Boolean(caps?.message);
    state.canUpdateContext = Boolean(caps?.updateModelContext);

    if (!state.snapshot) {
      const res = await callTool<Snapshot>('ui_list_skills');
      if (res.ok && res.data) applySnapshot(res.data);
    } else {
      render();
    }
  } catch (err) {
    const root = document.getElementById('root');
    if (root) {
      root.innerHTML = `<div style="padding:16px;"><div class="empty-state">MCP App 初始化失敗：${esc(err instanceof Error ? err.message : String(err))}</div></div>`;
    }
  }
}

void init();
