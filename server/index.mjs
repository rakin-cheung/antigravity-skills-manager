import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  return fallback;
}

const rawDataDir = parseArg('--data-dir', '');
const DATA_DIR =
  rawDataDir && !rawDataDir.includes('${') ? rawDataDir : path.join(PLUGIN_ROOT, 'data');
const APP_HTML_PATH =
  process.env.SKILLS_MANAGER_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');
const DEFAULT_NOTES_PATH = path.join(__dirname, 'default-zh-notes.json');
const USER_NOTES_PATH = path.join(DATA_DIR, 'zh-notes.json');

const HOME_DIR = os.homedir();
const GEMINI_SKILLS_DIR = path.join(HOME_DIR, '.gemini', 'config', 'skills');
const AGENTS_SKILLS_DIR = path.join(HOME_DIR, '.agents', 'skills');
const ARCHIVE_DIR = path.join(HOME_DIR, '.agents', 'skills-archive');
const LOCKFILE_PATH = path.join(HOME_DIR, '.agents', '.skill-lock.json');

const APP_URI = 'ui://antigravity-skills-manager/app.html';
const SAFE_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const CATEGORIES = ['動手前思考', '調查與除錯', '審查與收斂', '溝通與寫作', '其他／未分類'];

function assertSafeName(name) {
  if (typeof name !== 'string' || !SAFE_NAME_RE.test(name) || name === '.' || name === '..') {
    throw new Error(`Invalid skill name: ${String(name)}`);
  }
}

async function readJsonSafe(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmpPath, filePath);
}

function parseFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { name: '', description: '', body: normalized, rawFrontmatter: '' };
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return { name: '', description: '', body: normalized, rawFrontmatter: '' };
  }
  const fm = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, '');

  const nameMatch = fm.match(/^name:\s*(.+)$/m);
  let name = nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, '') : '';

  let description = '';
  const descLineMatch = fm.match(/^description:\s*(.*)$/m);
  if (descLineMatch) {
    const firstVal = descLineMatch[1].trim();
    if (firstVal === '>' || firstVal === '>-' || firstVal === '|' || firstVal === '|-') {
      const lines = fm.split('\n');
      const startLine = lines.findIndex((l) => /^description:\s*/.test(l));
      const collected = [];
      for (let i = startLine + 1; i < lines.length; i++) {
        if (/^[a-zA-Z0-9_-]+:/.test(lines[i])) break;
        collected.push(lines[i].trim());
      }
      description = collected.filter(Boolean).join(' ');
    } else {
      description = firstVal.replace(/^["']|["']$/g, '');
    }
  }

  return { name, description, body, rawFrontmatter: fm };
}

async function listSubEntries(dirPath) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

async function scanSkillsDir(baseDir, locationLabel) {
  const results = [];
  if (!existsSync(baseDir)) return results;
  let entries;
  try {
    entries = await fs.readdir(baseDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (!SAFE_NAME_RE.test(entry.name)) continue;
    const skillDir = path.join(baseDir, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!existsSync(skillFile)) continue;

    try {
      const [content, stat, siblings] = await Promise.all([
        fs.readFile(skillFile, 'utf8'),
        fs.stat(skillFile),
        listSubEntries(skillDir),
      ]);
      const fm = parseFrontmatter(content);
      results.push({
        folderName: entry.name,
        name: fm.name || entry.name,
        description: fm.description || '',
        lineCount: content.split(/\r?\n/).length,
        skillDir,
        skillFile,
        fileUri: pathToFileURL(skillFile).href,
        location: locationLabel,
        modifiedAt: stat.mtime.toISOString(),
        extraEntries: siblings.filter((s) => s.name !== 'SKILL.md'),
      });
    } catch {
      // Skip unreadable entry
    }
  }
  return results;
}

async function loadZhNotes() {
  const defaults = await readJsonSafe(DEFAULT_NOTES_PATH, {});
  const userNotes = await readJsonSafe(USER_NOTES_PATH, {});
  return { defaults, userNotes, merged: { ...defaults, ...userNotes } };
}

async function buildSnapshot() {
  const [geminiSkills, agentsSkills, archivedSkills, lockfile, notesState] = await Promise.all([
    scanSkillsDir(GEMINI_SKILLS_DIR, '~/.gemini/config/skills'),
    scanSkillsDir(AGENTS_SKILLS_DIR, '~/.agents/skills'),
    scanSkillsDir(ARCHIVE_DIR, '~/.agents/skills-archive'),
    readJsonSafe(LOCKFILE_PATH, { skills: {} }),
    loadZhNotes(),
  ]);

  const lockMap = lockfile && typeof lockfile.skills === 'object' ? lockfile.skills : {};
  const byName = new Map();

  for (const item of [...geminiSkills, ...agentsSkills]) {
    const key = item.folderName;
    if (byName.has(key)) {
      const existing = byName.get(key);
      existing.allLocations.push(item.location);
      existing.allDirs.push(item.skillDir);
      continue;
    }
    const lock = lockMap[key] || lockMap[item.name] || null;
    const zh = notesState.merged[key] || notesState.merged[item.name] || null;
    const isCustomNote = Boolean(notesState.userNotes[key] || notesState.userNotes[item.name]);

    byName.set(key, {
      id: key,
      name: item.name,
      description: item.description,
      lineCount: item.lineCount,
      skillDir: item.skillDir,
      skillFile: item.skillFile,
      fileUri: item.fileUri,
      location: item.location,
      allLocations: [item.location],
      allDirs: [item.skillDir],
      modifiedAt: item.modifiedAt,
      extraEntries: item.extraEntries,
      tracked: Boolean(lock),
      source: lock?.source || '本地自訂',
      sourceUrl: lock?.sourceUrl || null,
      commit: lock?.commit ? String(lock.commit).slice(0, 7) : null,
      updatedAt: lock?.updatedAt || item.modifiedAt,
      zhNote: zh
        ? {
            category: zh.category || '其他／未分類',
            summary: zh.summary || '',
            whenToUse: zh.whenToUse || '',
            triggerExamples: Array.isArray(zh.triggerExamples) ? zh.triggerExamples : [],
            isCustom: isCustomNote,
          }
        : null,
    });
  }

  const skills = Array.from(byName.values()).sort((a, b) => {
    const catA = CATEGORIES.indexOf(a.zhNote?.category || '其他／未分類');
    const catB = CATEGORIES.indexOf(b.zhNote?.category || '其他／未分類');
    if (catA !== catB) return (catA === -1 ? 99 : catA) - (catB === -1 ? 99 : catB);
    return a.name.localeCompare(b.name);
  });

  const archived = archivedSkills
    .map((item) => {
      const zh = notesState.merged[item.folderName] || null;
      return {
        id: item.folderName,
        name: item.name,
        description: item.description,
        lineCount: item.lineCount,
        skillDir: item.skillDir,
        skillFile: item.skillFile,
        fileUri: item.fileUri,
        modifiedAt: item.modifiedAt,
        zhSummary: zh?.summary || '',
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const sources = Array.from(new Set(skills.map((s) => s.source))).sort();
  const missingZhCount = skills.filter((s) => !s.zhNote || !s.zhNote.summary).length;

  return {
    skills,
    archived,
    categories: CATEGORIES,
    sources,
    stats: {
      total: skills.length,
      tracked: skills.filter((s) => s.tracked).length,
      local: skills.filter((s) => !s.tracked).length,
      archived: archived.length,
      missingZh: missingZhCount,
    },
    generatedAt: new Date().toISOString(),
  };
}

function runSkillsCli(args, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'cmd.exe' : 'npx';
    const cmdArgs = isWin ? ['/d', '/s', '/c', 'npx', '--yes', 'skills', ...args] : ['--yes', 'skills', ...args];
    const child = spawn(cmd, cmdArgs, {
      shell: false,
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });

    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill();
        resolve({ code: -1, stdout, stderr: `${stderr}\nCommand timed out after ${timeoutMs}ms` });
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: err.message });
      }
    });
    child.on('close', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ code: code ?? 0, stdout, stderr });
      }
    });
  });
}

function stripAnsi(str) {
  return String(str || '').replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

async function readSkillDetail(name, archived = false) {
  assertSafeName(name);
  const candidateDirs = archived
    ? [path.join(ARCHIVE_DIR, name)]
    : [path.join(GEMINI_SKILLS_DIR, name), path.join(AGENTS_SKILLS_DIR, name)];

  for (const dir of candidateDirs) {
    const file = path.join(dir, 'SKILL.md');
    if (existsSync(file)) {
      const [content, entries, notesState] = await Promise.all([
        fs.readFile(file, 'utf8'),
        listSubEntries(dir),
        loadZhNotes(),
      ]);
      const fm = parseFrontmatter(content);
      return {
        id: name,
        name: fm.name || name,
        description: fm.description,
        content,
        body: fm.body,
        skillDir: dir,
        skillFile: file,
        fileUri: pathToFileURL(file).href,
        archived: Boolean(archived),
        entries,
        zhNote: notesState.merged[name] || null,
      };
    }
  }
  throw new Error(`找不到技能：${name}`);
}

async function copyDirRecursive(src, dest) {
  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.cp(src, dest, { recursive: true, force: true });
}

const TOOLS = [
  {
    name: 'open_skills_manager',
    title: 'Skills 管理器',
    description:
      '開啟 Antigravity Skills 視覺化管理器，可依使用階段查看繁體中文說明、搜尋技能、檢視 SKILL.md、更新、歸檔或刪除全域技能。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可選：初始搜尋關鍵字' },
        category: { type: 'string', description: '可選：初始分類篩選' },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Skills 管理器' },
          { type: 'global', title: 'Skills 管理器' },
        ],
      },
    },
  },
  {
    name: 'save_skill_zh_note',
    title: '儲存技能繁體中文說明',
    description:
      '將指定 skill 的繁體中文說明（分類、一句話摘要、適用時機、常用觸發詞）儲存到 Skills 管理器的持久化快取。',
    inputSchema: {
      type: 'object',
      required: ['name', 'summary'],
      properties: {
        name: { type: 'string', description: '技能目錄名稱（如 blast-radius）' },
        category: {
          type: 'string',
          enum: CATEGORIES,
          description: '使用階段分類',
        },
        summary: { type: 'string', description: '一句話繁體中文功能摘要' },
        whenToUse: { type: 'string', description: '什麼情境下適合使用此技能' },
        triggerExamples: {
          type: 'array',
          items: { type: 'string' },
          description: '1～3 個常用觸發語句範例',
        },
      },
    },
    _meta: {
      ui: { visibility: ['model', 'app'] },
    },
  },
  {
    name: 'ui_list_skills',
    title: '列出本機 Skills',
    description: '內部 UI 工具：重新掃描全域與歸檔 Skills 清單。',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'ui_read_skill',
    title: '讀取 SKILL.md 內容',
    description: '內部 UI 工具：讀取指定技能的完整 SKILL.md 與檔案清單。',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        archived: { type: 'boolean' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'ui_update_skill',
    title: '更新單一 Skill',
    description: '內部 UI 工具：透過 npx skills update -g 更新指定受追蹤技能。',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' } },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'ui_update_all_skills',
    title: '更新全部受追蹤 Skills',
    description: '內部 UI 工具：執行 npx skills update -g -y 更新所有受追蹤全域技能。',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'ui_archive_skill',
    title: '歸檔 Skill 至 skills-archive',
    description: '內部 UI 工具：備份至 ~/.agents/skills-archive 並從啟用清單與鎖檔移除。',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' } },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'ui_delete_skill',
    title: '永久刪除 Skill',
    description: '內部 UI 工具：永久刪除指定技能並同步清理 .skill-lock.json。',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        archived: { type: 'boolean' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'ui_restore_archived_skill',
    title: '復原已歸檔 Skill',
    description: '內部 UI 工具：將 ~/.agents/skills-archive/<name> 復原回 ~/.gemini/config/skills/。',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' } },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
];

const server = new Server(
  { name: 'antigravity-skills-manager', version: '1.0.0' },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Skills 管理器 UI',
      description: 'Antigravity 全域 Skills 視覺化管理介面',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${req.params.uri}`);
  }
  const html = await fs.readFile(APP_HTML_PATH, 'utf8');
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name: toolName, arguments: args = {} } = req.params;

  try {
    if (toolName === 'open_skills_manager') {
      const snapshot = await buildSnapshot();
      const summaryText = `已開啟 Skills 管理器：目前啟用 ${snapshot.stats.total} 個全域技能（受追蹤 ${snapshot.stats.tracked}、本地自訂 ${snapshot.stats.local}），已歸檔 ${snapshot.stats.archived} 個。`;
      return {
        content: [{ type: 'text', text: summaryText }],
        structuredContent: {
          ...snapshot,
          initialQuery: typeof args.query === 'string' ? args.query : '',
          initialCategory: typeof args.category === 'string' ? args.category : '',
        },
      };
    }

    if (toolName === 'ui_list_skills') {
      const snapshot = await buildSnapshot();
      return {
        content: [{ type: 'text', text: `Loaded ${snapshot.stats.total} skills.` }],
        structuredContent: snapshot,
      };
    }

    if (toolName === 'ui_read_skill') {
      const detail = await readSkillDetail(args.name, Boolean(args.archived));
      return {
        content: [{ type: 'text', text: `Read ${detail.name} (${detail.skillFile})` }],
        structuredContent: detail,
      };
    }

    if (toolName === 'save_skill_zh_note') {
      assertSafeName(args.name);
      const summary = String(args.summary || '').trim();
      if (!summary) throw new Error('summary 不可為空');
      const category = CATEGORIES.includes(args.category) ? args.category : '其他／未分類';
      const whenToUse = String(args.whenToUse || '').trim();
      const triggerExamples = Array.isArray(args.triggerExamples)
        ? args.triggerExamples.map((x) => String(x).trim()).filter(Boolean).slice(0, 5)
        : [];

      const userNotes = await readJsonSafe(USER_NOTES_PATH, {});
      userNotes[args.name] = {
        category,
        summary,
        whenToUse,
        triggerExamples,
        updatedAt: new Date().toISOString(),
      };
      await writeJsonAtomic(USER_NOTES_PATH, userNotes);
      const snapshot = await buildSnapshot();
      return {
        content: [{ type: 'text', text: `已儲存「${args.name}」的繁體中文說明（分類：${category}）。` }],
        structuredContent: { ok: true, savedName: args.name, snapshot },
      };
    }

    if (toolName === 'ui_update_skill') {
      assertSafeName(args.name);
      const lockfile = await readJsonSafe(LOCKFILE_PATH, { skills: {} });
      if (!lockfile?.skills?.[args.name]) {
        throw new Error(`「${args.name}」是本地自訂技能，未受 npx skills 追蹤，已略過以避免覆蓋。`);
      }
      const res = await runSkillsCli(['update', '-g', args.name, '-y']);
      const snapshot = await buildSnapshot();
      const log = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
      return {
        isError: res.code !== 0,
        content: [{ type: 'text', text: res.code === 0 ? `已更新 ${args.name}` : `更新失敗：${log}` }],
        structuredContent: { ok: res.code === 0, name: args.name, log, snapshot },
      };
    }

    if (toolName === 'ui_update_all_skills') {
      const res = await runSkillsCli(['update', '-g', '-y']);
      const snapshot = await buildSnapshot();
      const log = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
      return {
        isError: res.code !== 0,
        content: [{ type: 'text', text: res.code === 0 ? '已完成全部受追蹤技能更新。' : `更新失敗：${log}` }],
        structuredContent: { ok: res.code === 0, log, snapshot },
      };
    }

    if (toolName === 'ui_archive_skill') {
      assertSafeName(args.name);
      const snapshotBefore = await buildSnapshot();
      const target = snapshotBefore.skills.find((s) => s.id === args.name);
      if (!target) throw new Error(`找不到啟用中的技能：${args.name}`);

      const destDir = path.join(ARCHIVE_DIR, args.name);
      await copyDirRecursive(target.skillDir, destDir);

      let cliLog = '';
      if (target.tracked) {
        const res = await runSkillsCli(['remove', '-g', '-y', args.name]);
        cliLog = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
      }
      for (const dir of target.allDirs) {
        await fs.rm(dir, { recursive: true, force: true });
      }

      const snapshot = await buildSnapshot();
      return {
        content: [{ type: 'text', text: `已將「${args.name}」歸檔至 ${destDir}。` }],
        structuredContent: { ok: true, name: args.name, archiveDir: destDir, log: cliLog, snapshot },
      };
    }

    if (toolName === 'ui_delete_skill') {
      assertSafeName(args.name);
      if (args.archived) {
        const archDir = path.join(ARCHIVE_DIR, args.name);
        if (!existsSync(archDir)) throw new Error(`歸檔區找不到技能：${args.name}`);
        await fs.rm(archDir, { recursive: true, force: true });
        const snapshot = await buildSnapshot();
        return {
          content: [{ type: 'text', text: `已永久刪除歸檔技能「${args.name}」。` }],
          structuredContent: { ok: true, name: args.name, archived: true, snapshot },
        };
      }

      const snapshotBefore = await buildSnapshot();
      const target = snapshotBefore.skills.find((s) => s.id === args.name);
      if (!target) throw new Error(`找不到啟用中的技能：${args.name}`);

      let cliLog = '';
      if (target.tracked) {
        const res = await runSkillsCli(['remove', '-g', '-y', args.name]);
        cliLog = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
      }
      for (const dir of target.allDirs) {
        await fs.rm(dir, { recursive: true, force: true });
      }

      const snapshot = await buildSnapshot();
      return {
        content: [{ type: 'text', text: `已永久刪除「${args.name}」並清理鎖檔。` }],
        structuredContent: { ok: true, name: args.name, log: cliLog, snapshot },
      };
    }

    if (toolName === 'ui_restore_archived_skill') {
      assertSafeName(args.name);
      const srcDir = path.join(ARCHIVE_DIR, args.name);
      if (!existsSync(path.join(srcDir, 'SKILL.md'))) {
        throw new Error(`歸檔區找不到有效的技能：${args.name}`);
      }
      const destDir = path.join(GEMINI_SKILLS_DIR, args.name);
      await copyDirRecursive(srcDir, destDir);
      await fs.rm(srcDir, { recursive: true, force: true });
      const snapshot = await buildSnapshot();
      return {
        content: [{ type: 'text', text: `已從歸檔區復原「${args.name}」至 ~/.gemini/config/skills/${args.name}。` }],
        structuredContent: { ok: true, name: args.name, restoredTo: destDir, snapshot },
      };
    }

    throw new Error(`Unknown tool: ${toolName}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      isError: true,
      content: [{ type: 'text', text: message }],
      structuredContent: { ok: false, error: message },
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
