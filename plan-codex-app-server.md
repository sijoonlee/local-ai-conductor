# Codex App-Server for Issue Workflow

## Summary

Add a Codex app-server runner for issue orchestration only. Claude execution and schedule/cron Codex execution stay unchanged. Codex issue agents can choose between `per_invocation` and `workflow_chain` session reuse, stored per agent user.

## Key Changes

- Add an agent user field `codexSessionMode: "per_invocation" | "workflow_chain"` with default `per_invocation`.
- Update DB schema, migration, seed snapshot, user API POST/PATCH types, sidebar create/edit forms, and displayed agent metadata.
- Keep current Codex model and permission-mode UI; add a session-mode select only for Codex agents.
- Launch app-server as:
  - executable: `CODEX_BIN` env var or `codex`
  - args: JSON-array env `CODEX_APP_SERVER_EXTRA_ARGS` first, then `-c model="<agentModel>" app-server`
- Use generated protocol shapes from local `codex app-server generate-ts` as reference, but implement narrow handwritten TS types instead of committing generated bindings.

## Implementation Changes

- Add `src/conductor/codex-app-server.ts` as a minimal JSON-RPC stdio client:
  - spawn app-server in the project working directory
  - send `initialize`, `initialized`, `thread/start`, `turn/start`
  - read newline-delimited JSON, resolve request responses by id, and stream notifications until `turn/completed`
  - fail on `turn/failed`, `turn/cancelled`, timeout, process exit, malformed required responses, or non-auto approval requests
  - collect useful message/log text for error output, while issue artifacts remain the source of truth
- Preserve permission semantics:
  - `auto`: `approvalPolicy: "never"`, workspace-write sandbox, auto-approve app-server approval requests
  - `ask`: `approvalPolicy: "on-request"`, workspace-write sandbox, fail with approval-required if app-server asks
  - `plan`: `approvalPolicy: "never"`, read-only sandbox, no source writes
- Add an issue-only runner wrapper used by `issue-orchestrator.ts`:
  - Claude path delegates to existing `commandForAgentCliWithNormalization()` and `runAgent()`
  - Codex path uses app-server
  - `schedule-orchestrator.ts` and cron-expression conversion keep current behavior
- Implement Codex session modes:
  - `per_invocation`: start app-server, run one turn, stop it for each issue phase
  - `workflow_chain`: cache one app-server session/thread per issue while the automatic phase chain continues; close it on Done, Cancelled, Backlog, disapproval retry stop, error, agent/working-directory change, or conductor shutdown

## Test Plan

- Add focused tests or a small non-production test harness using a fake app-server process to verify:
  - initialize/thread/turn message order
  - model, cwd, approval policy, sandbox, and input payloads
  - auto approval responses for command/file-change requests
  - ask-mode approval-required failure
  - per-invocation starts a fresh process per run
  - workflow-chain reuses the same thread for queued issue phases and closes on terminal/error
- Run `npm run build`.
- Manually smoke test one Codex issue through planning and review with both session modes.

## Assumptions

- Default session mode is `per_invocation` for safety and backward-compatible behavior; users can switch Codex agents to `workflow_chain`.
- No dynamic app-server tools are needed for this app in v1.
- Network access remains disabled in the app-server sandbox policy unless the existing Codex/CLI config or future product settings explicitly add it.
- OpenAI MCP docs were not configured locally, so the plan uses the installed Codex CLI generated protocol and Symphony's working implementation as the practical source of truth.
