import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'codex-monitor', version: '1.2.0' }, {});

let state = {
  updatedAt: null,
  summary: { running: 0, done: 0, failed: 0, total: 0 },
  quota: null,
  selectedRunId: null,
  runs: [],
  logLines: [],
};

let userSelectedId = null;
let paused = false;
let pollInFlight = false;
let pollTimer = null;
let autoScroll = true;
// Fast-poll for the first 12s after mount/refresh so newly spawned CLI jobs show up instantly
let boostUntil = Date.now() + 12000;
// Two-click confirmation state for emergency stop
let confirmStopRunId = null;
let confirmStopTimer = null;

const els = {
  pulseDot: document.getElementById('pulseDot'),
  modelTag: document.getElementById('modelTag'),
  statusChip: document.getElementById('statusChip'),
  updatedAt: document.getElementById('updatedAt'),
  btnPause: document.getElementById('btnPause'),
  btnRefresh: document.getElementById('btnRefresh'),
  btnClear: document.getElementById('btnClear'),
  quotaGrid: document.getElementById('quotaGrid'),
  quotaMeta: document.getElementById('quotaMeta'),
  quotaWarn: document.getElementById('quotaWarn'),
  workerTabs: document.getElementById('workerTabs'),
  emptyState: document.getElementById('emptyState'),
  workspace: document.getElementById('workspace'),
  taskBar: document.getElementById('taskBar'),
  logContainer: document.getElementById('logContainer'),
  btnScrollBottom: document.getElementById('btnScrollBottom'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatElapsed(startIso, endIso) {
  if (!startIso) return '-';
  const start = Date.parse(startIso);
  if (Number.isNaN(start)) return '-';
  const end = endIso ? Date.parse(endIso) : Date.now();
  const sec = Math.max(0, Math.floor((end - start) / 1000));
  if (sec >= 60) {
    return `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s`;
  }
  return `${sec}s`;
}

function formatClock(iso) {
  if (!iso) return '--:--';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '--:--';
  }
}

function formatShortTime(unixSec) {
  if (!unixSec) return '';
  try {
    const d = new Date(unixSec * 1000);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    if (sameDay) return hm;
    return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  } catch {
    return '';
  }
}

function formatResetCountdown(win) {
  if (!win || !win.resetsAt) return '';
  if (win.isExpired) {
    return `${formatShortTime(win.resetsAt)} 已重置`;
  }
  const diffSec = Math.max(0, win.resetsAt - Math.floor(Date.now() / 1000));
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days >= 1) return `${days}天${hours}h 后重置 (${formatShortTime(win.resetsAt)})`;
  if (hours >= 1) return `${hours}h${mins}m 后重置 (${formatShortTime(win.resetsAt)})`;
  return `${Math.max(1, mins)}m 后重置`;
}

function formatWindowLabel(minutes, fallback) {
  if (!minutes) return fallback;
  if (minutes % 1440 === 0) return `${minutes / 1440} 天额度`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时额度`;
  return `${minutes}m 额度`;
}

function quotaTone(used) {
  if (used >= 85) return 'tone-danger';
  if (used >= 65) return 'tone-warn';
  return 'tone-ok';
}

function classifyLogLine(line) {
  if (/ERROR|FAIL|Exception|Traceback/i.test(line)) return 'log-err';
  if (/^(codex|exec|user|tokens used|workdir:|model:|sandbox:|session id:|provider:|approval:|reasoning)/i.test(line)) {
    return 'log-meta';
  }
  if (/^-{4,}$/.test(line.trim())) return 'log-dim';
  return 'log-normal';
}

function clearStopConfirm() {
  confirmStopRunId = null;
  if (confirmStopTimer) {
    clearTimeout(confirmStopTimer);
    confirmStopTimer = null;
  }
}

function renderQuotaCard(win, fallbackLabel) {
  if (!win || win.effectiveUsedPercent === null) return '';
  const label = formatWindowLabel(win.windowMinutes, fallbackLabel);
  const used = Math.round(win.effectiveUsedPercent);
  const left = Math.max(0, 100 - used);
  const tone = quotaTone(used);
  const resetText = formatResetCountdown(win);
  const valueText = win.isExpired ? '剩余 100%' : `剩余 ${left}%`;
  const subText = win.isExpired ? '待下次调用同步' : `已用 ${used}%`;

  return `
    <div class="quota-item">
      <div class="quota-head">
        <span class="quota-label">${escapeHtml(label)}</span>
        <span class="quota-values">
          <strong class="quota-pct ${tone}">${valueText}</strong>
          <span class="quota-sub">${escapeHtml(subText)}</span>
        </span>
      </div>
      <div class="meter-track">
        <div class="meter-fill ${tone}" style="width:${left}%"></div>
      </div>
      <div class="quota-foot">${escapeHtml(resetText)}</div>
    </div>
  `;
}

function renderQuota() {
  const q = state.quota;
  const planParts = [];
  if (q?.model) planParts.push(q.model);
  if (q?.planType) planParts.push(String(q.planType).toUpperCase());
  els.modelTag.textContent = planParts.join(' · ') || 'Codex CLI';

  if (!q || (!q.primary && !q.secondary)) {
    els.quotaGrid.innerHTML = `<div class="quota-empty">暂无本地额度快照，运行一次 Codex 任务后自动同步</div>`;
    els.quotaMeta.textContent = '';
    els.quotaWarn.style.display = 'none';
    return;
  }

  const cards = [
    renderQuotaCard(q.primary, '5 小时额度'),
    renderQuotaCard(q.secondary, '7 天额度'),
  ].filter(Boolean);
  els.quotaGrid.innerHTML = cards.join('');

  if (q.lowQuota?.isLow) {
    const reasons = [];
    if (q.lowQuota.isLow5h) reasons.push('5h 额度紧张');
    if (q.lowQuota.isLow7d) reasons.push('7天额度紧张');
    els.quotaWarn.textContent = `⚠ ${reasons.join(' / ')} · 建议减少并行`;
    els.quotaWarn.style.display = 'inline-flex';
  } else {
    els.quotaWarn.style.display = 'none';
  }

  const metaParts = [];
  if (q.capturedAt) metaParts.push(`快照 ${formatShortTime(Math.floor(Date.parse(q.capturedAt) / 1000))}`);
  if (q.credits?.unlimited) metaParts.push('Unlimited Credits');
  else if (q.credits?.hasCredits && q.credits?.balance) metaParts.push(`Credits ${q.credits.balance}`);
  els.quotaMeta.textContent = metaParts.join(' · ');
}

async function handleStopClick(runId) {
  if (!runId) return;
  if (confirmStopRunId !== runId) {
    clearStopConfirm();
    confirmStopRunId = runId;
    render();
    confirmStopTimer = setTimeout(() => {
      confirmStopRunId = null;
      render();
    }, 3500);
    return;
  }
  clearStopConfirm();
  try {
    const res = await app.callServerTool({
      name: 'stop_codex_run',
      arguments: { runId },
    });
    if (res?.structuredContent) {
      applySnapshot(res.structuredContent);
    }
  } catch {}
}

function render() {
  const { summary, runs, selectedRunId, logLines, updatedAt } = state;
  const isRunning = summary.running > 0;

  els.pulseDot.className = `dot ${isRunning ? 'dot-run' : 'dot-idle'}`;
  els.statusChip.className = `status-chip ${isRunning ? 'chip-run' : summary.failed > 0 && summary.done === 0 ? 'chip-fail' : 'chip-idle'}`;
  els.statusChip.textContent = isRunning
    ? `运行中 ${summary.running}`
    : summary.total > 0
      ? `空闲 · 完成 ${summary.done}${summary.failed ? ` / 异常 ${summary.failed}` : ''}`
      : '空闲';

  els.updatedAt.textContent = paused ? '已暂停' : formatClock(updatedAt);
  els.btnPause.textContent = paused ? '继续' : '暂停';

  renderQuota();

  if (!runs || runs.length === 0) {
    els.emptyState.style.display = 'flex';
    els.workspace.style.display = 'none';
    els.workerTabs.style.display = 'none';
    els.workerTabs.innerHTML = '';
    return;
  }

  els.emptyState.style.display = 'none';
  els.workspace.style.display = 'flex';

  const activeId = selectedRunId || runs[0].id;
  const activeRun = runs.find((r) => r.id === activeId) || runs[0];

  if (confirmStopRunId && (confirmStopRunId !== activeRun.id || activeRun.status !== 'running')) {
    clearStopConfirm();
  }

  if (runs.length > 1) {
    els.workerTabs.style.display = 'flex';
    els.workerTabs.innerHTML = runs
      .slice(0, 8)
      .map((r) => {
        const isActive = r.id === activeRun.id ? 'tab-active' : '';
        const dotCls = r.status === 'running' ? 'tdot-run' : r.status === 'done' ? 'tdot-done' : 'tdot-fail';
        const label = r.repo || r.id;
        const elapsed = formatElapsed(r.startTime, r.endTime);
        return `
          <button class="worker-tab ${isActive}" data-run-id="${escapeHtml(r.id)}" title="${escapeHtml(r.title)}">
            <span class="tdot ${dotCls}"></span>
            <span class="tab-name">${escapeHtml(label)}</span>
            <span class="tab-time">${elapsed}</span>
          </button>
        `;
      })
      .join('');

    for (const btn of els.workerTabs.querySelectorAll('.worker-tab')) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-run-id');
        if (id && id !== userSelectedId) {
          userSelectedId = id;
          autoScroll = true;
          pollNow(false);
        }
      });
    }
  } else {
    els.workerTabs.style.display = 'none';
    els.workerTabs.innerHTML = '';
  }

  const stCls = activeRun.status === 'running' ? 'st-run' : activeRun.status === 'done' ? 'st-done' : 'st-fail';
  const stTxt =
    activeRun.status === 'running'
      ? '执行中'
      : activeRun.status === 'done'
        ? '完成'
        : activeRun.status === 'stopped'
          ? '已停止'
          : `失败 (${activeRun.exitCode ?? '?'})`;

  const stopBtnHtml =
    activeRun.status === 'running'
      ? `<button id="btnStopRun" class="stop-btn ${confirmStopRunId === activeRun.id ? 'stop-btn-confirm' : ''}">${confirmStopRunId === activeRun.id ? '确认停止?' : '停止'}</button>`
      : '';

  const sessionTooltip = activeRun.sessionId ? ` · Session ${activeRun.sessionId}` : '';

  els.taskBar.innerHTML = `
    <div class="task-left">
      <span class="st-pill ${stCls}">${stTxt}</span>
      <span class="mode-pill">${escapeHtml(activeRun.mode)}</span>
      <span class="task-title" title="${escapeHtml(activeRun.title)}">${escapeHtml(activeRun.title)}</span>
    </div>
    <div class="task-right" title="${escapeHtml(activeRun.cwd + sessionTooltip)}">
      <span class="task-repo">${escapeHtml(activeRun.repo || activeRun.id)}</span>
      <span class="task-sep">·</span>
      <span class="task-elapsed">${formatElapsed(activeRun.startTime, activeRun.endTime)}</span>
      ${stopBtnHtml}
    </div>
  `;

  const btnStop = document.getElementById('btnStopRun');
  if (btnStop) {
    btnStop.addEventListener('click', () => handleStopClick(activeRun.id));
  }

  if (!logLines || logLines.length === 0) {
    els.logContainer.innerHTML = `<div class="log-dim">等待 Codex CLI 输出...</div>`;
  } else {
    els.logContainer.innerHTML = logLines
      .map((ln) => `<div class="log-line ${classifyLogLine(ln)}">${escapeHtml(ln)}</div>`)
      .join('');
    if (autoScroll) {
      els.logContainer.scrollTop = els.logContainer.scrollHeight;
    }
  }
  els.btnScrollBottom.style.display = autoScroll ? 'none' : 'inline-flex';
}

function applySnapshot(snap) {
  if (!snap || typeof snap !== 'object') return;
  const prevRunning = state.summary.running;
  state = {
    updatedAt: snap.updatedAt || new Date().toISOString(),
    summary: snap.summary || { running: 0, done: 0, failed: 0, total: 0 },
    quota: snap.quota ?? state.quota,
    selectedRunId: snap.selectedRunId || null,
    runs: Array.isArray(snap.runs) ? snap.runs : [],
    logLines: Array.isArray(snap.logLines) ? snap.logLines : [],
  };
  // When a worker just finished, force a quota refresh on the next poll to pick up updated rate_limits
  if (prevRunning > 0 && state.summary.running === 0) {
    setTimeout(() => pollNow(true), 600);
  }
  if (userSelectedId && !state.runs.some((r) => r.id === userSelectedId)) {
    userSelectedId = null;
  }
  render();
}

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer);
  if (paused) return;
  let intervalMs = 3500;
  if (state.summary.running > 0) {
    intervalMs = 900;
  } else if (Date.now() < boostUntil) {
    intervalMs = 700;
  }
  pollTimer = setTimeout(() => pollNow(false), intervalMs);
}

async function pollNow(forceQuota = false) {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    const res = await app.callServerTool({
      name: 'poll_codex_runs',
      arguments: {
        selectedRunId: userSelectedId || '',
        maxLines: 120,
        forceQuota,
      },
    });
    if (res?.structuredContent) {
      applySnapshot(res.structuredContent);
    }
  } catch {
    // Host aborted or server busy; retry on next tick
  } finally {
    pollInFlight = false;
    schedulePoll();
  }
}

els.logContainer.addEventListener('scroll', () => {
  const { scrollTop, scrollHeight, clientHeight } = els.logContainer;
  autoScroll = scrollHeight - scrollTop - clientHeight < 24;
  els.btnScrollBottom.style.display = autoScroll ? 'none' : 'inline-flex';
});

els.btnScrollBottom.addEventListener('click', () => {
  autoScroll = true;
  els.logContainer.scrollTop = els.logContainer.scrollHeight;
  els.btnScrollBottom.style.display = 'none';
});

els.btnPause.addEventListener('click', () => {
  paused = !paused;
  render();
  if (!paused) {
    boostUntil = Date.now() + 8000;
    pollNow(true);
  } else if (pollTimer) {
    clearTimeout(pollTimer);
  }
});

els.btnRefresh.addEventListener('click', () => {
  boostUntil = Date.now() + 8000;
  pollNow(true);
});

els.btnClear.addEventListener('click', async () => {
  try {
    const res = await app.callServerTool({ name: 'clear_finished_runs', arguments: {} });
    if (res?.structuredContent) {
      userSelectedId = null;
      applySnapshot(res.structuredContent);
    }
  } catch {}
});

app.ontoolinput = ({ arguments: args }) => {
  boostUntil = Date.now() + 12000;
  if (args?.focusRunId) userSelectedId = String(args.focusRunId);
};

app.ontoolresult = (result) => {
  boostUntil = Date.now() + 12000;
  if (result?.structuredContent) {
    applySnapshot(result.structuredContent);
  }
  schedulePoll();
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

await app.connect();
const ctx = app.getHostContext();
if (ctx?.theme) applyDocumentTheme(ctx.theme);
if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

pollNow(true);
