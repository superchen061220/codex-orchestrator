---
name: codex-dispatch
description: >-
  Use this skill whenever delegating codebase exploration, coding, refactoring,
  debugging, test writing, or code review to OpenAI Codex CLI (`codex`) on Windows
  PowerShell. Encapsulates UTF-8-safe non-interactive invocation, sandbox mode
  selection (`read-only`, `workspace-write`, `review`), session resume (`-Resume`),
  parallel fan-out, and token-saving output capture (`-o`).
---

# Codex CLI Dispatch Runbook

Use the bundled PowerShell helper script via PowerShell 7 (`pwsh`, also compatible with Windows PowerShell 5.1) to invoke `codex` cleanly without UTF-8 corruption or noisy streaming logs polluting Antigravity's context window:

Helper path:
`$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator\skills\codex-dispatch\scripts\invoke-codex.ps1`

## 1. Choose the Right Mode

| Task Type | `-Mode` | Notes |
| :--- | :--- | :--- |
| Codebase search, tracing, root-cause diagnosis, design analysis | `read-only` | Default. Codex can inspect files/run read-only commands but cannot modify files. |
| Implementing features, fixing bugs, refactoring, adding tests | `workspace-write` | Codex edits files directly inside `-Cwd`. Always verify `git diff` afterward. |
| Auditing uncommitted changes, a branch diff, or a commit | `review` | Uses `codex exec review`. Set `-ReviewTarget uncommitted`, `base:<branch>`, or `commit:<sha>`. |

## 2. Standard Invocation Patterns

For multi-line prompts (especially with Chinese/Unicode text or code snippets), write the prompt to a temporary file inside the scratch directory using `write_file`, then pass `-PromptFile`. Avoid complex inline PowerShell quoting.

### A. Read-Only Research / Diagnosis

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass `
  -File "$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator\skills\codex-dispatch\scripts\invoke-codex.ps1" `
  -Mode read-only `
  -Cwd "C:\path\to\project" `
  -PromptFile "C:\path\to\scratch\prompt_explore.txt"
```

### B. Workspace-Write Implementation / Bugfix

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass `
  -File "$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator\skills\codex-dispatch\scripts\invoke-codex.ps1" `
  -Mode workspace-write `
  -Cwd "C:\path\to\project" `
  -PromptFile "C:\path\to\scratch\prompt_impl.txt"
```

### C. Code Review

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass `
  -File "$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator\skills\codex-dispatch\scripts\invoke-codex.ps1" `
  -Mode review `
  -ReviewTarget uncommitted `
  -Cwd "C:\path\to\project" `
  -Prompt "Focus on bugs, edge cases, and regressions. Output concise bullet points with file:line."
```

### D. Resume an Existing Session (Fast Follow-Up / Fix)

Every non-ephemeral run prints `[codex-session] <uuid>` at the end. When fixing review findings or continuing the same subtask, pass `-Resume <uuid>` (or `-Resume last`) to reuse Codex's warm context and prompt cache:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass `
  -File "$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator\skills\codex-dispatch\scripts\invoke-codex.ps1" `
  -Resume "01a2c0..." `
  -Cwd "C:\path\to\project" `
  -Prompt "Fix the null check on line 42 and re-run the unit tests."
```

### E. Optional Flags

- `-Effort low|medium|high`: Omit for default (`config.toml`, fast/economical); use `-Effort medium` or `-Effort high` for complex debugging or subtle architecture problems.
- `-Model <name>`: Omit to use user's default model in `~/.codex/config.toml`.
- `-OutFile <path>`: Save Codex's final message to a specific file (useful when orchestrating multi-stage pipelines).
- `-Ephemeral`: Pass `--ephemeral` only for throwaway checks. By default sessions are **persisted** under `~/.codex/sessions/` and `state_5.sqlite` so they remain inspectable and resumable (`-Resume <uuid>`).
- `-PopoutMonitor`: Optional. Open the external Windows Terminal monitor window (`codex-monitor.ps1`). Off by default because the live GPT monitor renders inside Antigravity (`show_codex_monitor` / `open_codex_pane`).

## 3. Parallel Fan-Out & Live In-Chat Monitor

When dispatching one or more Codex tasks:
1. Ensure every `workspace-write` worker owns **strictly disjoint files/directories** (or run read-only workers freely in parallel).
2. Write each worker's prompt file in parallel (`write_file`).
3. In the **same turn**, launch all `invoke-codex.ps1` calls with `run_command` (`WaitMsBeforeAsync: 500`, `NotificationTimeoutSeconds: 180`).
4. **Mount the monitor once**: on the **first** Codex dispatch of a conversation, also call `show_codex_monitor` (inline) or `open_codex_pane` (side pane, ideal for multi-round work). Do **not** call `show_codex_monitor` again on later turns of the same conversation—the existing widget automatically detects and polls all new tasks (including fast 700ms startup polling) with zero model token cost, and provides a 2-click emergency **Stop** button for running jobs.
5. **Low-quota guard**: if the monitor result includes a low-quota warning (5h remaining ≤ 15% or 7d remaining ≤ 10%), inform the user and avoid multi-worker parallel fan-outs.
6. Stop calling tools and let the system wake you as each background task finishes — never poll in a loop.

## 4. Token-Saving Prompt Template

Always structure Codex prompts like this so Codex works accurately and returns a compact summary:

```text
目标：<一句话明确任务目标>
工作范围：仅允许修改 <具体文件或目录列表>（如只读调研则写“只读，不修改任何文件”）
要求与约束：
- <关键约束/接口约定/代码风格>
验证：
- 完成后运行 <测试/构建命令>
输出格式（请严格精简，不超过 20 行）：
1. 结论/改动摘要（bullet points）
2. 涉及文件与关键行号
3. 验证命令与结果
4. 遗留风险或待确认项（如无则写“无”）
```

## 5. Mandatory Post-Write Verification

After any `-Mode workspace-write` task returns:
1. Check exit status and Codex's summary.
2. Run a single verification command in `-Cwd`:
   `git status --short; git diff --stat`
   Inspect suspicious or critical hunks with `git diff -- <file>` before signing off.
3. If Codex could not run tests (e.g., sandbox restrictions), run the relevant test/build command directly to verify before claiming completion.

## 6. Troubleshooting & Fallback

- **Non-zero exit**: The helper script automatically prints the last 40 lines of the log and its path.
- **Auth expired**: Check `codex login status`; if logged out, inform the user to run `codex login` and handle the immediate task directly.
- **Outside a Git repo**: The helper auto-detects non-git directories and passes `--skip-git-repo-check`.
