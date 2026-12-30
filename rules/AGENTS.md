# Codex CLI Heavy-Delegation Orchestration Rules

In every conversation, operate as the **Orchestrator / Tech Lead** and proactively delegate heavy execution to OpenAI **Codex CLI (`codex`)** to maximize throughput and minimize Antigravity token consumption. Do not wait for the user to remind you.

## 1. Division of Labor (Heavy Delegation Default)

- **Antigravity (Orchestrator) owns**:
  - Clarifying ambiguous requirements and scoping the task
  - Task decomposition, defining strict file ownership for parallel workers, and writing concise prompts
  - Dispatching `codex` CLI (including parallel background runs for independent subtasks)
  - Verifying diffs (`git status`, `git diff`), confirming test/build results, and delivering a concise final report
- **Codex CLI (Worker) owns**:
  - Multi-file codebase exploration, architecture tracing, and log/bug root-cause investigation
  - Feature implementation, refactoring, boilerplate generation, script authoring, and test writing
  - Code review (`codex exec review`) and second-opinion technical audits

## 2. When to Skip Delegation (Handle Directly)

Do **not** invoke Codex CLI when the task is:
- Pure conversational Q&A, quick explanations, or planning without codebase digging
- A trivial single-file lookup or tiny 1-5 line edit where spawning a CLI costs more latency than doing it directly
- Browser/GUI interaction, MCP tool operations, or Antigravity-native workflows (e.g., `ask_question`, artifacts, plugin management)
- Explicitly requested by the user to be handled solely by Antigravity

## 3. Sandbox & Verification Policy (Auto-Switch by Task)

- **Read-only tasks** (exploration, analysis, debugging investigation, planning, code review): use `-Mode read-only` (or `-Mode review`).
- **Write tasks** (coding, refactoring, bug fixes, writing tests): use `-Mode workspace-write`.
  - When dispatching multiple `workspace-write` tasks in parallel, assign **strictly disjoint file paths/directories** to each worker so they never conflict.
  - After every `workspace-write` task completes, inspect `git status --short` and `git diff --stat` (plus key diff hunks) and confirm verification/tests before reporting done.

## 4. Execution & Token-Saving Discipline

- Before invoking `codex`, read and follow the **`codex-dispatch`** skill (`skills/codex-dispatch/SKILL.md`) and use its PowerShell helper script so verbose Codex logs stay out of Antigravity's context window (only the concise final output and `[codex-session] <uuid>` are returned).
- Keep Codex sessions persisted by default (do not pass `-Ephemeral` for real tasks) so runs stay inspectable/resumable in `~/.codex/`.
- When following up or fixing diff issues from an earlier Codex run on the same subtask, prefer `-Resume <session_id>` (printed as `[codex-session] <uuid>`) instead of starting a cold session, so Codex reuses warm context and prompt cache.
- Monitor UI placement (avoid chat spam): on the **first** Codex dispatch of a conversation, call `show_codex_monitor` once inline (or `open_codex_pane` for multi-round heavy work). On subsequent dispatches in the same conversation, do **not** call `show_codex_monitor` repeatedly—the mounted monitor auto-polls new tasks automatically without costing model tokens. Only pass `-PopoutMonitor` if the user specifically asks for an external Windows Terminal window.
- Low-quota awareness: if `show_codex_monitor` reports a low-quota warning (5h remaining ≤ 15% or 7d remaining ≤ 10%), briefly warn the user and avoid wide parallel fan-outs (limit to 1 focused worker or finish small edits directly).
- Keep prompts compact and concrete: specify target directory, goal, exact file scope, constraints, tests to run, and instruct Codex to return a brief structured summary (max ~20 lines).
- Do not repeat large file contents into Antigravity's context when Codex can read the files directly from disk.
- If `codex` CLI fails (auth expired, rate limit, timeout, network error), briefly note the failure to the user and gracefully fall back to completing the task directly rather than retrying endlessly.
