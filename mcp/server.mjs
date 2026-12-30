import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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

const APP_URI = 'ui://codex-monitor/app.html';
const APP_MIME = 'text/html;profile=mcp-app';
const DIST_HTML_PATH = path.join(__dirname, 'dist', 'app.html');
const STATE_ROOT = process.env.CODEX_DISPATCH_ROOT || path.join(os.tmpdir(), 'codex-dispatch');
const RUNS_DIR = path.join(STATE_ROOT, 'runs');
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const CODEX_SESSIONS_DIR = path.join(CODEX_HOME, 'sessions');
const CODEX_CONFIG_PATH = path.join(CODEX_HOME, 'config.toml');

let quotaCache = { fetchedAt: 0, data: null };

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readTailText(filePath, maxBytes = 64 * 1024) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    if (length <= 0) return '';
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      let text = buf.toString('utf8');
      if (start > 0) {
        const firstNewline = text.indexOf('\n');
        if (firstNewline >= 0) text = text.slice(firstNewline + 1);
      }
      return text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function readTailLines(filePath, maxLines = 120) {
  const text = readTailText(filePath, 64 * 1024);
  if (!text) return [];
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
  return lines.slice(-maxLines);
}

function readConfiguredModel() {
  try {
    if (!fs.existsSync(CODEX_CONFIG_PATH)) return null;
    const content = fs.readFileSync(CODEX_CONFIG_PATH, 'utf8');
    const match = content.match(/^\s*model\s*=\s*"([^"]+)"/m);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function findRecentRolloutFiles(limit = 6) {
  if (!fs.existsSync(CODEX_SESSIONS_DIR)) return [];
  const candidates = [];

  const safeSubdirs = (dir) => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a));
    } catch {
      return [];
    }
  };

  const years = safeSubdirs(CODEX_SESSIONS_DIR).slice(0, 2);
  outer: for (const y of years) {
    const yDir = path.join(CODEX_SESSIONS_DIR, y);
    for (const m of safeSubdirs(yDir).slice(0, 3)) {
      const mDir = path.join(yDir, m);
      for (const d of safeSubdirs(mDir).slice(0, 7)) {
        const dDir = path.join(mDir, d);
        try {
          const files = fs
            .readdirSync(dDir, { withFileTypes: true })
            .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
            .map((f) => {
              const full = path.join(dDir, f.name);
              let mtimeMs = 0;
              try {
                mtimeMs = fs.statSync(full).mtimeMs;
              } catch {}
              return { full, mtimeMs };
            });
          candidates.push(...files);
          if (candidates.length >= limit * 3) break outer;
        } catch {}
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates.slice(0, limit);
}

function formatWindowQuota(win, nowSec) {
  if (!win || typeof win !== 'object') return null;
  const rawUsed = Number(win.used_percent);
  const usedPercent = Number.isFinite(rawUsed) ? Math.min(100, Math.max(0, rawUsed)) : null;
  const windowMinutes = Number.isFinite(Number(win.window_minutes)) ? Number(win.window_minutes) : null;
  const resetsAt = Number.isFinite(Number(win.resets_at)) ? Number(win.resets_at) : null;
  const isExpired = resetsAt !== null && nowSec >= resetsAt;
  const effectiveUsedPercent = isExpired ? 0 : usedPercent;
  const remainingPercent = effectiveUsedPercent === null ? null : Math.max(0, 100 - effectiveUsedPercent);
  return {
    usedPercent,
    effectiveUsedPercent,
    remainingPercent,
    windowMinutes,
    resetsAt,
    isExpired,
  };
}

function computeLowQuota(primary, secondary) {
  const isLow5h = Boolean(primary && !primary.isExpired && primary.remainingPercent !== null && primary.remainingPercent <= 15);
  const isLow7d = Boolean(secondary && !secondary.isExpired && secondary.remainingPercent !== null && secondary.remainingPercent <= 10);
  return { isLow5h, isLow7d, isLow: isLow5h || isLow7d };
}

function readCodexQuota(force = false) {
  const now = Date.now();
  if (!force && now - quotaCache.fetchedAt < 4000 && quotaCache.data) {
    const nowSec = Math.floor(now / 1000);
    const cached = quotaCache.data;
    const refreshWin = (w) => {
      if (!w) return null;
      const isExpired = w.resetsAt !== null && nowSec >= w.resetsAt;
      const effectiveUsedPercent = isExpired ? 0 : w.usedPercent;
      const remainingPercent = effectiveUsedPercent === null ? null : Math.max(0, 100 - effectiveUsedPercent);
      return { ...w, isExpired, effectiveUsedPercent, remainingPercent };
    };
    const primary = refreshWin(cached.primary);
    const secondary = refreshWin(cached.secondary);
    return {
      ...cached,
      primary,
      secondary,
      lowQuota: computeLowQuota(primary, secondary),
    };
  }

  const configuredModel = readConfiguredModel();
  const recentFiles = findRecentRolloutFiles(6);
  const nowSec = Math.floor(now / 1000);

  let best = null;
  for (const f of recentFiles) {
    const chunks = [96 * 1024, 512 * 1024];
    let foundInFile = false;
    for (const size of chunks) {
      const text = readTailText(f.full, size);
      if (!text || !text.includes('rate_limits')) continue;
      const lines = text.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line || !line.includes('rate_limits')) continue;
        try {
          const obj = JSON.parse(line);
          const rl = obj?.payload?.rate_limits;
          if (!rl || (!rl.primary && !rl.secondary)) continue;
          const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : f.mtimeMs;
          const isPrimaryCodex = !rl.limit_id || rl.limit_id === 'codex';
          if (
            !best ||
            (isPrimaryCodex && !best._isPrimaryCodex) ||
            (isPrimaryCodex === best._isPrimaryCodex && tsMs > best._tsMs)
          ) {
            const primary = formatWindowQuota(rl.primary, nowSec);
            const secondary = formatWindowQuota(rl.secondary, nowSec);
            best = {
              _tsMs: Number.isFinite(tsMs) ? tsMs : f.mtimeMs,
              _isPrimaryCodex: isPrimaryCodex,
              model: configuredModel,
              planType: rl.plan_type || null,
              limitId: rl.limit_id || 'codex',
              capturedAt: obj.timestamp || new Date(f.mtimeMs).toISOString(),
              primary,
              secondary,
              lowQuota: computeLowQuota(primary, secondary),
              credits: rl.credits
                ? {
                    hasCredits: Boolean(rl.credits.has_credits),
                    unlimited: Boolean(rl.credits.unlimited),
                    balance: rl.credits.balance ?? null,
                  }
                : null,
              rateLimitReachedType: rl.rate_limit_reached_type || null,
              lastSessionTokens: obj?.payload?.info?.total_token_usage?.total_tokens ?? null,
            };
          }
          foundInFile = true;
          break;
        } catch {}
      }
      if (foundInFile) break;
    }
    if (best && best._isPrimaryCodex) break;
  }

  let result;
  if (best) {
    const { _tsMs, _isPrimaryCodex, ...clean } = best;
    result = clean;
  } else {
    result = {
      model: configuredModel,
      planType: null,
      limitId: null,
      capturedAt: null,
      primary: null,
      secondary: null,
      lowQuota: { isLow5h: false, isLow7d: false, isLow: false },
      credits: null,
      rateLimitReachedType: null,
      lastSessionTokens: null,
    };
  }

  quotaCache = { fetchedAt: now, data: result };
  return result;
}

function listRuns(limit = 16) {
  if (!fs.existsSync(RUNS_DIR)) return [];
  let entries;
  try {
    entries = fs
      .readdirSync(RUNS_DIR)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const full = path.join(RUNS_DIR, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {}
        return { full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, limit);
  } catch {
    return [];
  }

  const runs = [];
  for (const item of entries) {
    try {
      const raw = fs.readFileSync(item.full, 'utf8');
      const data = JSON.parse(raw);
      if (data.status === 'running' && data.runnerPid && !isPidAlive(Number(data.runnerPid))) {
        data.status = 'stopped';
        data.endTime = data.endTime || new Date().toISOString();
        try {
          fs.writeFileSync(item.full, JSON.stringify(data, null, 2), 'utf8');
        } catch {}
      }
      runs.push({
        id: String(data.id || ''),
        mode: String(data.mode || 'read-only'),
        cwd: String(data.cwd || ''),
        repo: String(data.repo || ''),
        title: String(data.title || ''),
        status: String(data.status || 'unknown'),
        exitCode: data.exitCode ?? null,
        sessionId: data.sessionId || null,
        startTime: data.startTime || null,
        endTime: data.endTime || null,
        logFile: String(data.logFile || ''),
      });
    } catch {}
  }

  runs.sort((a, b) => {
    const aRun = a.status === 'running' ? 1 : 0;
    const bRun = b.status === 'running' ? 1 : 0;
    if (aRun !== bRun) return bRun - aRun;
    return String(b.startTime || '').localeCompare(String(a.startTime || ''));
  });
  return runs;
}

function buildSnapshot(selectedRunId = '', maxLines = 100, forceQuota = false) {
  const runs = listRuns(16);
  const runningCount = runs.filter((r) => r.status === 'running').length;
  const doneCount = runs.filter((r) => r.status === 'done').length;
  const failCount = runs.filter((r) => r.status === 'failed' || r.status === 'stopped').length;

  let active = null;
  if (selectedRunId) {
    active = runs.find((r) => r.id === selectedRunId) || null;
  }
  if (!active) {
    active = runs.find((r) => r.status === 'running') || runs[0] || null;
  }

  const logLines = active ? readTailLines(active.logFile, Math.min(Math.max(20, maxLines), 200)) : [];
  const quota = readCodexQuota(forceQuota);

  return {
    updatedAt: new Date().toISOString(),
    summary: { running: runningCount, done: doneCount, failed: failCount, total: runs.length },
    quota,
    selectedRunId: active ? active.id : null,
    runs: runs.map(({ logFile, ...rest }) => rest),
    logLines,
  };
}

function clearFinishedRuns() {
  if (!fs.existsSync(RUNS_DIR)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(RUNS_DIR)) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(RUNS_DIR, name);
    try {
      const data = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (data.status !== 'running') {
        fs.unlinkSync(full);
        if (data.logFile && fs.existsSync(data.logFile)) {
          try {
            fs.unlinkSync(data.logFile);
          } catch {}
        }
        removed++;
      }
    } catch {}
  }
  return removed;
}

function stopRunningTask(runId) {
  if (!runId || !/^[a-zA-Z0-9_-]{4,32}$/.test(runId)) {
    return { stopped: false, reason: 'invalid_run_id' };
  }
  const statePath = path.join(RUNS_DIR, `${runId}.json`);
  if (!fs.existsSync(statePath)) {
    return { stopped: false, reason: 'not_found' };
  }
  try {
    const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (data.status !== 'running') {
      return { stopped: false, reason: 'not_running' };
    }
    const pid = Number(data.runnerPid);
    if (pid > 0 && pid !== process.pid && isPidAlive(pid)) {
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 4000,
          });
        } catch {}
      } else {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {}
      }
    }
    data.status = 'stopped';
    data.exitCode = -1;
    data.endTime = new Date().toISOString();
    fs.writeFileSync(statePath, JSON.stringify(data, null, 2), 'utf8');
    return { stopped: true, runId };
  } catch (err) {
    return { stopped: false, reason: err?.message || 'error' };
  }
}

const server = new Server(
  { name: 'codex-monitor', version: '1.2.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Codex CLI Live Monitor',
      description: 'Interactive live status & GPT quota dashboard for delegated OpenAI Codex CLI tasks.',
      mimeType: APP_MIME,
      _meta: { ui: { prefersBorder: true } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  if (!fs.existsSync(DIST_HTML_PATH)) {
    throw new Error(`UI bundle missing at ${DIST_HTML_PATH}. Run build-ui.mjs first.`);
  }
  const html = fs.readFileSync(DIST_HTML_PATH, 'utf8');
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: { ui: { prefersBorder: true } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'show_codex_monitor',
      title: 'Show GPT Monitor Inline',
      description:
        'Render the live Codex CLI (GPT) working status and quota monitor inline inside the conversation. Call once on the first Codex dispatch in a conversation (the card auto-polls subsequent runs).',
      inputSchema: {
        type: 'object',
        properties: {
          focusRunId: {
            type: 'string',
            description: 'Optional Codex run ID to focus initially.',
          },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    {
      name: 'open_codex_pane',
      title: 'GPT Monitor',
      description:
        'Open or refresh the live Codex CLI (GPT) working status and quota monitor in the side pane or sidebar. Prefer this for multi-round heavy work to keep the chat stream clean.',
      inputSchema: {
        type: 'object',
        properties: {
          focusRunId: {
            type: 'string',
            description: 'Optional Codex run ID to focus initially.',
          },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'GPT Monitor' },
            { type: 'global', title: 'GPT Monitor' },
          ],
        },
      },
    },
    {
      name: 'poll_codex_runs',
      title: 'Poll Codex Runs & Quota (App Only)',
      description: 'App-only polling endpoint for live worker status, GPT quota, and log tail.',
      inputSchema: {
        type: 'object',
        properties: {
          selectedRunId: { type: 'string' },
          maxLines: { type: 'number' },
          forceQuota: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    {
      name: 'stop_codex_run',
      title: 'Stop Running Codex Task (App Only)',
      description: 'App-only emergency stop action to terminate a running Codex worker process tree.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string' },
        },
        required: ['runId'],
        additionalProperties: false,
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    {
      name: 'clear_finished_runs',
      title: 'Clear Finished Codex Runs (App Only)',
      description: 'App-only action to clear completed/failed Codex run records.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === 'show_codex_monitor' || name === 'open_codex_pane') {
    const snap = buildSnapshot(typeof args.focusRunId === 'string' ? args.focusRunId : '', 100, true);
    const s = snap.summary;
    const p = snap.quota?.primary;
    const sec = snap.quota?.secondary;
    const qParts = [];
    if (p) qParts.push(`5h剩余${p.remainingPercent}%${p.isExpired ? '(已重置)' : ''}`);
    if (sec) qParts.push(`7d剩余${sec.remainingPercent}%${sec.isExpired ? '(已重置)' : ''}`);
    const qNote = qParts.length ? ` | 额度: ${qParts.join(' · ')}` : '';
    const warnNote = snap.quota?.lowQuota?.isLow ? ' [⚠ 低额度预警：建议减少并行或由主模型收尾]' : '';
    return {
      content: [
        {
          type: 'text',
          text: `GPT 工作台已挂载（运行中 ${s.running}，已完成 ${s.done}，失败 ${s.failed}${qNote}）${warnNote}`,
        },
      ],
      structuredContent: snap,
    };
  }

  if (name === 'poll_codex_runs') {
    const snap = buildSnapshot(
      typeof args.selectedRunId === 'string' ? args.selectedRunId : '',
      typeof args.maxLines === 'number' ? args.maxLines : 120,
      Boolean(args.forceQuota)
    );
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: snap,
    };
  }

  if (name === 'stop_codex_run') {
    const outcome = stopRunningTask(typeof args.runId === 'string' ? args.runId : '');
    const snap = buildSnapshot(typeof args.runId === 'string' ? args.runId : '', 100, false);
    return {
      content: [{ type: 'text', text: outcome.stopped ? `Stopped ${outcome.runId}` : `Not stopped: ${outcome.reason}` }],
      structuredContent: { ...snap, stopOutcome: outcome },
    };
  }

  if (name === 'clear_finished_runs') {
    const removed = clearFinishedRuns();
    const snap = buildSnapshot('', 100, false);
    return {
      content: [{ type: 'text', text: `Cleared ${removed} finished runs.` }],
      structuredContent: { ...snap, removed },
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

const transport = new StdioServerTransport();
await server.connect(transport);
