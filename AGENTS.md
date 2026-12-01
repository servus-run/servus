# AGENTS.md - general engineering and multi-agent guide

Shared working rules for coding agents across projects. Package manifests, configuration, source code, and tests always take precedence over descriptive documentation or historical reports.

## Communication and style

- Use Polish for user-facing communication unless the user requests another language. Keep code comments, docstrings, commit messages, READMEs, and technical documentation in English. Preserve the product's UI language.
- Use the ordinary hyphen (`-`) instead of en or em dashes.
- Keep replies concise, concrete, and honest. State clearly what was changed, what was actually verified, and what remains unverified or risky.
- Never claim a fix, test, or build passes without running it and inspecting the actual output.

## Engineering workflow

- Priority order: safety and correctness -> requirements -> verification -> maintainability -> performance and automation.
- Inspect the repository state first (`git status`, manifests, existing patterns). Preserve unrelated changes in the working tree.
- Make reasonable implementation decisions autonomously. Ask a concise question only when a missing user decision would materially change architecture, UX, scope, or risk.
- Keep changes minimal, focused, and easy to review. Avoid unrelated refactors or formatting churn outside the task scope.
- Keep project dependencies and runtime assets reproducible and local where practical; avoid unnecessary external runtime dependencies.

## Subagents and delegation

Use subagents deliberately to protect the main context window, parallelize independent work, and get unbiased review.

### When to delegate vs. do it directly

- **Delegate** when work splits into independent modules, when broad codebase exploration would clutter the main context, when you need a fresh-context code review, or when running separate verification/QA.
- **Do not delegate** trivial lookups, single-file edits, or tightly coupled sequential steps where coordination costs more than doing the work directly.

### Separation of roles

For non-trivial changes, separate responsibilities rather than doing everything uncritically in one thread:

1. **Explorer / Researcher (read-only)** - maps relevant files, data flows, callers, tests, and invariants before planning.
2. **Planner / Architect (read-only)** - proposes concrete steps, file scope, edge cases, and a verification plan for complex tasks.
3. **Implementer (write)** - implements a clearly bounded slice inside owned files or an isolated branch/worktree.
4. **Reviewer (read-only, fresh context)** - reviews the diff critically for bugs, regressions, security flaws, contract breaks, and missing tests without inheriting the author's assumptions.
5. **Verifier / QA (test/browser)** - executes tests, builds, or UI checks against acceptance criteria and reports evidence.

Never rely solely on the author context to review a substantial or security-sensitive change when a fresh-context reviewer subagent is available.

### Writing a subagent brief

Subagents usually start without parent conversation history. Every delegation prompt must specify:

- **Role and permissions**: read-only vs. write; subagents must not spawn further subagents unless explicitly instructed (avoid recursive sprawl).
- **Exact objective**: the specific question to answer or change to deliver.
- **Owned scope and boundaries**: exact directories/files it owns and what it must NOT modify.
- **Essential context**: key invariants, contracts, and entry-point paths (give pointers, not a full repo dump).
- **Done criteria and output format**: required checks to run and the exact summary to return (files touched, findings with `file:line`, commands run with pass/fail results, open risks).

### Parallelism and workspace safety

- Multiple read-only subagents may run in parallel on the same working tree.
- Multiple write subagents must either own strictly disjoint files OR work in isolated git worktrees/branches merged by the coordinator.
- Serialize tasks that share mutable state: database migrations, shared test databases, package installs, lockfile updates, shared ports, or Docker containers.

### Orchestration discipline

- The parent (coordinator) owns integration, conflict resolution, final verification, and the final answer to the user.
- Do not poll subagents in busy loops; wait for completion notifications or perform non-conflicting work in parallel.
- For a re-review after fixes, prefer a fresh reviewer context given the current diff and prior findings rather than a long polluted thread.
- Fix small, obvious review findings directly instead of launching another full implementer cycle.
- Match model tier to task when selectable: fast/light models for narrow scans or boilerplate checks; primary reasoning models for architecture, debugging, security review, and complex edits. Honor any model explicitly requested by the user.
- Cancel unneeded background subagents and clean up temporary worktrees once their work is landed or discarded.

## Safety, secrets, and side effects

- Never commit, print, or log secrets, API keys, tokens, cookies, passwords, database dumps, or local `.env` files. Never overwrite existing local `.env` files.
- Require explicit user authorization before: deploying, publishing packages/releases, bumping package or release versions, force-pushing or rewriting shared git history, deleting persistent data, sending external messages, or calling live/paid external APIs.
- Default to mocked or disposable local dependencies for automated tests.

## Verification

- Run targeted checks while iterating, then run workspace checks appropriate to the blast radius (`typecheck`/`lint`, `test`, `build`) before reporting completion.
- For UI changes, verify affected flows in a real browser (desktop and mobile viewports, plus keyboard focus/navigation) when browser tooling is available.
- Documentation-only changes require link, command, and diff verification - do not claim application test suites passed if they were not run.
- Keep `AGENTS.md` updated whenever architecture, setup commands, or critical contracts change.

---

## Project-specific context (Servus - `panel`)

- **Product & scope**: Servus is a self-hosted Docker application and database management panel (control plane, deployment worker, Docker host agent, host updater, and `servus.run` marketing/installer website). Licensed under `PolyForm-Noncommercial-1.0.0` - do not describe it as open source or promise unrestricted commercial use without an explicit license change. Website claims must match tested behavior (no invented customers, metrics, testimonials, or guarantees). `servus.run` is the website and installer domain, not automatically a user's self-hosted panel address; keep Cloudflare website deployment separate from VPS installation.
- **Architecture map**:
  - `apps/panel/src/server` - Fastify 5 HTTP API, SQLite (`better-sqlite3` / Drizzle) persistence, auth/CSRF/RBAC, configuration validation, and MCP/remote APIs (`index.ts`, `app.ts`, `store.ts`).
  - `apps/panel/src/worker` - Durable deployment orchestration, job claims, action leases, and recovery (`index.ts`).
  - `apps/panel/src/agent` - Authenticated local Docker/Swarm host agent (`dockerode`), builds, HTTPS routing, backups, restores, and runtime metrics (`index.ts`, `app.ts`).
  - `apps/panel/src/shared` - Shared strict TypeScript types, Snowflake IDs (`snowflake.ts`), Zod schemas, and secret-reference helpers.
  - `apps/panel/src/web` - React 19 + Vite 8 + TanStack Router/Query management interface (`main.tsx`, `DashboardOverview.tsx`, `ServiceIcon.tsx`, `servus-theme.css`).
  - `apps/panel/tests` - Vitest unit and contract suites plus application fixtures.
  - `apps/updater` - Python host updater, supervisor daemon, and installation backup/recovery coordinator.
  - `apps/website` - Public React website (`servus.run`) and Cloudflare Workers/Assets config (`wrangler.jsonc`).
  - `scripts` - Local sandbox (`sandbox.ts`), local Docker supervisor (`local.mjs`, `start-local.sh`), canonical Linux installer (`install.sh`), website sync (`prepare-website.mjs`), and integration/parity tooling.
  - `deployment` - Linux compose files, systemd units, TLS/maintenance configs, and operator deployment README.
  - `tests` - Installer tests (`tests/install`), dashboard browser QA (`tests/dashboard/browser.test.mjs`), VPS harness (`tests/vps-harness.test.mjs`), updater, and e2e suites.
  - `spec/parity` - Parity scenario definitions (`scenarios.md`) and backlog (`backlog.md`).
  - `docs` - Automation (`docs/automation.md`), images, and working notes.
- **Toolchain & local startup**:
  - Runtime: Node.js `>=24` (`nvm use`) and `npm@11.19.1` (`packageManager` in root `package.json`), coordinated via npm workspaces + Turborepo. Keep a single root `package-lock.json` (do not create per-app lockfiles; control fixture lockfiles belong only to their standalone test app).
  - Local UI/API sandbox (no Docker daemon needed, mock agent + hot reload + seeded `.data-sandbox`):
    - `npm run sandbox` (UI HMR on `http://127.0.0.1:4181`, API on `http://127.0.0.1:4180`; use `npm run sandbox:reset` to wipe & re-seed, or `./node_modules/.bin/tsx scripts/sandbox.ts --seed-only` to seed idempotently).
  - Full local Docker / VM development:
    - `npm run local:vm` (dedicated Colima profile `panel-dev` + supervisor) or `npm run local` (`scripts/local.mjs` builds `apps/panel`, passes root `.data` and the built web dir, and supervises against the existing Docker daemon). Local application ingress listens on port `18080`.
    - Granular dev processes: `npm run dev` (both frontends: panel UI on `:4181` proxying API/WebSocket traffic to `:4180`, website on `:4182`), `npm run dev:panel` (`:4181`), `npm run dev:website` (`:4182`), `npm run dev:api` (`:4180`), `npm run agent`, `npm run worker`. Do not start duplicate processes on occupied ports; all local processes must share `PANEL_DATA_DIR` (environment files are not loaded automatically).
  - Parity reports stay under root `artifacts`, and parity fixture state stays under root `.data/parity`.
  - Reuse this checkout unless isolation is needed, and do not add `codex` to branch or worktree names. Never stage or commit local scratch directories such as `.data`, `.data-sandbox`, or `design/`.
- **Verification commands**:
  - Workspace baseline: `npm run typecheck`, `npm test` (`turbo run test && npm run test:installer && npm run test:vps-harness`), `npm run build`.
  - Targeted suites: `npm run test:panel` (Vitest), `npm run test:installer` (host-safe installer tests), `npm run test:vps-harness`, `node tests/dashboard/browser.test.mjs` (Playwright UI QA across 375/768/1440/3440 px), `npm run check:cloudflare` (website dry-run package check without publishing).
  - Real-Docker integration / parity suites (`npm run smoke`, `npm run test:integration`, `npm run test:advanced`, `npm run test:parity`) create real workloads - read `spec/parity/scenarios.md`, use the dedicated `panel-dev` Docker context with a run ID, and never treat skipped scenarios as passing.
- **Non-negotiable contracts**:
  - **Runtime & state preservation**: Preserve root `.data`, deployed services, named volumes, and existing Docker contexts. Never run cleanup against the default Docker context. Branding or UI changes must not alter SQLite identities, Docker ownership labels, runtime service names, or secret references.
  - **Agent privilege boundary**: Docker socket access belongs exclusively to `apps/panel/src/agent`. API and worker communicate over the authenticated local agent channel; keep Docker socket access out of API and website containers. The agent journals operation IDs before calling Docker so a restarted process inspects the previous operation instead of issuing duplicates.
  - **Deployment & database semantics**: Deployment actions rely on persistent IDs, leases, idempotency keys, and journals - preserve transactional writes, stale-revision conflicts, and ownership checks. Saved vs. deployed configurations are separate revisions (start/restart uses the deployed snapshot; app rollback never rolls back DB data or schema migrations). Preserve private DB networking, authenticated readiness checks, and real runtime measurements (never fabricate runtime telemetry).
  - **Security & path validation**: Enforce session, CSRF, origin, and project authorization checks server-side on every applicable API path (hidden UI controls are not authorization boundaries). Keep the local secret encryption key outside source control, keep secret values out of logs/Git/responses, and reject traversal/symlink escapes on Git build contexts, Dockerfiles, bind paths, and archives instead of normalizing them.
  - **Installer & release integrity**: `scripts/install.sh` is the canonical installer; `apps/website` `/install.sh` is generated by `scripts/prepare-website.mjs` - edit only `scripts/install.sh`. The root `Dockerfile` builds only `apps/panel` (compiled server/worker/agent/web under `/app/dist`, never `apps/website`). Linux installations store state under `/var/lib/servus` and config under `/etc/servus`, with the data directory bind-mounted at the exact same absolute path inside the agent container so Docker-host file paths stay valid; keep root dev Compose separate from `deployment/`. Installer reruns must preserve existing data, reject conflicts, and touch only owned paths. Exercise installer paths with mocks first and use an isolated Linux VM for destructive checks. Keep release identifiers and docs aligned with actually published artifacts.
  - **Versioning policy**: Keep Servus versioning strictly in the `0.1.x` series (`v0.1.0`, `v0.1.1`, ...). Never bump the version higher (neither patch nor minor/major above `0.1.x`) without explicitly asking the user first and receiving confirmation.
  - **UI & public prose**: Keep TypeScript strict, bundle fonts/assets locally (usable without CDN), verify responsive layouts (375 / 768 / 1440 px) and keyboard focus. Public prose (website copy, `README.md`) must pass the `humanize` skill followed by `ai-check` (internal AI instructions and working notes are exempt). Do not weaken third-party licensing or activation checks.
- **Key docs**:
  - [README.md](README.md) - Product overview, installation, and operator guide.
  - [docs/automation.md](docs/automation.md) - API, CLI, and MCP automation reference.
  - [deployment/README.md](deployment/README.md) - Linux deployment, TLS, systemd, and supervision setup.
  - [spec/parity/scenarios.md](spec/parity/scenarios.md) - Parity and integration test scenarios.
