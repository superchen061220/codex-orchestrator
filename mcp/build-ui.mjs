import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const outDir = path.join(__dirname, 'dist');
fs.mkdirSync(outDir, { recursive: true });

const built = await esbuild.build({
  entryPoints: [path.join(__dirname, 'ui-src', 'app.js')],
  bundle: true,
  format: 'esm',
  minify: true,
  write: false,
  target: ['es2022'],
});

const jsBundle = built.outputFiles[0].text;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>GPT 工作台</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--color-background-primary, #121418);
    color: var(--color-text-primary, #e8eaed);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);
    font-size: 12.5px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }

  .shell {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px;
  }

  /* Header */
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .dot-idle {
    background: var(--color-text-success, #22c55e);
  }
  .dot-run {
    background: var(--color-text-warning, #f59e0b);
    box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.22);
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.45; transform: scale(0.84); }
  }
  .brand-title {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: -0.01em;
    white-space: nowrap;
  }
  .model-tag {
    font-size: 11px;
    color: var(--color-text-secondary, #8c95a3);
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--color-background-secondary, rgba(128,128,128,0.1));
    white-space: nowrap;
  }
  .status-chip {
    font-size: 11px;
    font-weight: 500;
    padding: 1px 7px;
    border-radius: 999px;
    white-space: nowrap;
  }
  .chip-run {
    color: var(--color-text-warning, #f59e0b);
    background: var(--color-background-warning, rgba(245, 158, 11, 0.14));
  }
  .chip-idle {
    color: var(--color-text-success, #22c55e);
    background: var(--color-background-success, rgba(34, 197, 94, 0.12));
  }
  .chip-fail {
    color: var(--color-text-danger, #ef4444);
    background: var(--color-background-danger, rgba(239, 68, 68, 0.12));
  }

  .actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .clock {
    font-size: 11px;
    color: var(--color-text-secondary, #8c95a3);
    font-variant-numeric: tabular-nums;
    margin-right: 4px;
  }
  .ghost-btn {
    appearance: none;
    border: 1px solid transparent;
    background: transparent;
    color: var(--color-text-secondary, #8c95a3);
    font-size: 11.5px;
    font-family: inherit;
    padding: 3px 7px;
    border-radius: 6px;
    cursor: pointer;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
  }
  .ghost-btn:hover {
    color: var(--color-text-primary, inherit);
    background: var(--color-background-secondary, rgba(128,128,128,0.12));
    border-color: var(--color-border-primary, rgba(128,128,128,0.2));
  }

  /* Quota section */
  .quota-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 9px 11px;
    border-radius: 10px;
    background: var(--color-background-secondary, rgba(128,128,128,0.07));
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.16));
  }
  .quota-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  @media (max-width: 440px) {
    .quota-grid { grid-template-columns: 1fr; gap: 9px; }
  }
  .quota-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .quota-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
  }
  .quota-label {
    font-size: 11.5px;
    color: var(--color-text-secondary, #8c95a3);
    font-weight: 500;
  }
  .quota-values {
    display: flex;
    align-items: baseline;
    gap: 5px;
    font-variant-numeric: tabular-nums;
  }
  .quota-pct {
    font-size: 12px;
    font-weight: 600;
  }
  .quota-sub {
    font-size: 10.5px;
    color: var(--color-text-secondary, #8c95a3);
  }
  .meter-track {
    height: 5px;
    width: 100%;
    border-radius: 999px;
    background: var(--color-border-primary, rgba(128,128,128,0.2));
    overflow: hidden;
  }
  .meter-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.35s ease;
  }
  .tone-ok.quota-pct { color: var(--color-text-success, #22c55e); }
  .tone-ok.meter-fill { background: var(--color-text-success, #22c55e); }
  .tone-warn.quota-pct { color: var(--color-text-warning, #f59e0b); }
  .tone-warn.meter-fill { background: var(--color-text-warning, #f59e0b); }
  .tone-danger.quota-pct { color: var(--color-text-danger, #ef4444); }
  .tone-danger.meter-fill { background: var(--color-text-danger, #ef4444); }

  .quota-foot-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .quota-foot {
    font-size: 10.5px;
    color: var(--color-text-secondary, #8c95a3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .quota-meta-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 16px;
  }
  .quota-warn {
    display: none;
    align-items: center;
    font-size: 10.5px;
    font-weight: 500;
    color: var(--color-text-danger, #ef4444);
    background: var(--color-background-danger, rgba(239, 68, 68, 0.12));
    padding: 1px 7px;
    border-radius: 999px;
  }
  .quota-meta {
    font-size: 10.5px;
    color: var(--color-text-secondary, #8c95a3);
    margin-left: auto;
    text-align: right;
  }
  .stop-btn {
    appearance: none;
    border: 1px solid var(--color-border-danger, rgba(239, 68, 68, 0.35));
    background: var(--color-background-danger, rgba(239, 68, 68, 0.1));
    color: var(--color-text-danger, #ef4444);
    font-size: 10.5px;
    font-weight: 600;
    font-family: inherit;
    padding: 1px 7px;
    border-radius: 5px;
    margin-left: 4px;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .stop-btn:hover {
    background: rgba(239, 68, 68, 0.2);
  }
  .stop-btn-confirm {
    background: var(--color-text-danger, #ef4444);
    color: #fff;
    border-color: var(--color-text-danger, #ef4444);
  }
  .quota-empty {
    grid-column: 1 / -1;
    font-size: 11.5px;
    color: var(--color-text-secondary, #8c95a3);
  }

  /* Worker tabs */
  .worker-tabs {
    display: none;
    gap: 5px;
    overflow-x: auto;
    padding-bottom: 1px;
  }
  .worker-tab {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 9px;
    border-radius: 7px;
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.18));
    background: transparent;
    color: var(--color-text-secondary, #8c95a3);
    font-family: inherit;
    font-size: 11.5px;
    cursor: pointer;
    max-width: 185px;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
  }
  .worker-tab:hover {
    color: var(--color-text-primary, inherit);
    background: var(--color-background-secondary, rgba(128,128,128,0.08));
  }
  .tab-active {
    color: var(--color-text-primary, inherit);
    background: var(--color-background-secondary, rgba(128,128,128,0.12));
    border-color: var(--color-border-info, #3b82f6);
  }
  .tdot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
  .tdot-run { background: var(--color-text-warning, #f59e0b); }
  .tdot-done { background: var(--color-text-success, #22c55e); }
  .tdot-fail { background: var(--color-text-danger, #ef4444); }
  .tab-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
  .tab-time { font-size: 10.5px; font-variant-numeric: tabular-nums; opacity: 0.78; }

  /* Workspace console */
  .workspace {
    display: flex;
    flex-direction: column;
    border-radius: 10px;
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.18));
    overflow: hidden;
    background: var(--color-background-secondary, rgba(128,128,128,0.05));
  }
  .task-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 11px;
    border-bottom: 1px solid var(--color-border-primary, rgba(128,128,128,0.15));
    min-width: 0;
  }
  .task-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  .st-pill {
    font-size: 10.5px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 5px;
    flex-shrink: 0;
  }
  .st-run { color: var(--color-text-warning, #f59e0b); background: var(--color-background-warning, rgba(245, 158, 11, 0.16)); }
  .st-done { color: var(--color-text-success, #22c55e); background: var(--color-background-success, rgba(34, 197, 94, 0.14)); }
  .st-fail { color: var(--color-text-danger, #ef4444); background: var(--color-background-danger, rgba(239, 68, 68, 0.14)); }
  .mode-pill {
    font-size: 10.5px;
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    color: var(--color-text-info, #3b82f6);
    background: var(--color-background-info, rgba(59, 130, 246, 0.12));
    padding: 1px 6px;
    border-radius: 5px;
    flex-shrink: 0;
  }
  .task-title {
    font-weight: 500;
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .task-right {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--color-text-secondary, #8c95a3);
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
  .task-repo { max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .task-sep { opacity: 0.45; }

  .log-wrap {
    position: relative;
  }
  .log-box {
    height: 225px;
    overflow-y: auto;
    padding: 9px 11px;
    background: var(--color-background-tertiary, rgba(0,0,0,0.14));
    font-family: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace;
    font-size: 11.5px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  @media (min-height: 560px) {
    .log-box { height: calc(100vh - 230px); min-height: 240px; }
  }
  .log-box::-webkit-scrollbar { width: 6px; height: 6px; }
  .log-box::-webkit-scrollbar-thumb { background: rgba(128,128,128,0.28); border-radius: 999px; }
  .log-box::-webkit-scrollbar-track { background: transparent; }

  .log-line { padding: 0.5px 0; }
  .log-meta { color: var(--color-text-info, #38bdf8); }
  .log-err { color: var(--color-text-danger, #f87171); font-weight: 500; }
  .log-dim { color: var(--color-text-secondary, #8c95a3); opacity: 0.75; }

  .scroll-pill {
    position: absolute;
    right: 12px;
    bottom: 10px;
    display: none;
    align-items: center;
    padding: 3px 9px;
    border-radius: 999px;
    border: 1px solid var(--color-border-info, #3b82f6);
    background: var(--color-background-primary, #121418);
    color: var(--color-text-info, #3b82f6);
    font-size: 11px;
    font-family: inherit;
    cursor: pointer;
    box-shadow: 0 2px 10px rgba(0,0,0,0.22);
  }

  .empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 26px 14px;
    border-radius: 10px;
    border: 1px dashed var(--color-border-primary, rgba(128,128,128,0.24));
    color: var(--color-text-secondary, #8c95a3);
    font-size: 12px;
  }
</style>
</head>
<body>
  <div class="shell">
    <div class="header">
      <div class="brand">
        <span id="pulseDot" class="dot dot-idle"></span>
        <span class="brand-title">GPT 工作台</span>
        <span id="modelTag" class="model-tag">Codex CLI</span>
        <span id="statusChip" class="status-chip chip-idle">空闲</span>
      </div>
      <div class="actions">
        <span id="updatedAt" class="clock">--:--</span>
        <button id="btnPause" class="ghost-btn">暂停</button>
        <button id="btnRefresh" class="ghost-btn">刷新</button>
        <button id="btnClear" class="ghost-btn">清理</button>
      </div>
    </div>

    <div class="quota-card">
      <div id="quotaGrid" class="quota-grid"></div>
      <div class="quota-meta-bar">
        <span id="quotaWarn" class="quota-warn"></span>
        <span id="quotaMeta" class="quota-meta"></span>
      </div>
    </div>

    <div id="workerTabs" class="worker-tabs"></div>

    <div id="emptyState" class="empty-state">
      <span>暂无运行任务 · 派发 Codex CLI 后将自动实时显示进度与日志</span>
    </div>

    <div id="workspace" class="workspace" style="display:none;">
      <div id="taskBar" class="task-bar"></div>
      <div class="log-wrap">
        <div id="logContainer" class="log-box"></div>
        <button id="btnScrollBottom" class="scroll-pill">↓ 最新日志</button>
      </div>
    </div>
  </div>
  <script type="module">${jsBundle}</script>
</body>
</html>`;

fs.writeFileSync(path.join(outDir, 'app.html'), html, 'utf8');
console.log(`Built dist/app.html (${Buffer.byteLength(html, 'utf8')} bytes)`);
