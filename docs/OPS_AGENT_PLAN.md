# Ops agent — operating servers from here, by the book

_Planned with Fable; to be implemented by Opus/Sonnet subagents in reviewed batches, one
commit per batch, `npm run typecheck` + `npm test` against each staged tree. Subagents never
commit._

The daily job this plan serves: **Claude runs on this machine**, reaches servers over SSH
**without anything installed on them**, does only what a runbook allows, and leaves a record
that shows exactly what was done, on which host, with whose approval, and what came back.

Three words carry the design: **local, gated, logged.**

### The actual work this serves

A support team operates web platforms (a citizen portal, recruitment, forms and the like)
for municipalities. The servers are the **clients'**:
Rocky Linux 9 and CentOS 7, nginx, Puma/Sidekiq/PM2 under Monit, PostgreSQL with mandatory
TLS and mutual certificate auth, Redis, Elasticsearch. They are reached **over the client's
VPN first, then SSH**, inside an agreed intervention window, and every intervention ends in a
written record the client can read. That shapes four things in this plan:

- **The VPN is a precondition Argos cannot satisfy.** Many different VPN clients, each
  started by hand. A host that is unreachable is reported as "unreachable, is the VPN up?"
  once, never retried in a loop, and the run does not start (§4).
- **Most of the recurring work is read-first.** SAML certificate expiry, SMTP, ActionCable
  behind a firewall, Puma workers crashing on an OpenSSL mismatch, DHCP versus static IP:
  diagnosis is `systemctl status`, `journalctl`, `openssl x509`, `tail` on logs, `psql -c`
  read queries. A read-only runbook covers most days; `mutate` runbooks are the few scripted
  interventions (certificate renewal with an internal script, PostgreSQL 13→17 with
  TLS introduced in the same window, nginx reload).
- **`sudo` is the norm on these boxes**, so the policy lists sudo commands literally instead
  of forbidding sudo outright (§1.10, §2).
- **Two reports from one ledger.** The internal one carries every command and output. The
  client-facing one is a Relatório Técnico de Intervenção: formal European Portuguese, no
  commands, no paths, no configuration parameters, IPs replaced by placeholders, no dashes
  (§5.1). The sanitiser is pure, tested, and the test asserts that nothing from the argv or
  the paths survives.

---

## 0. What exists today, and why it is not enough

| Piece | What it does | Why it cannot be the ops path |
|---|---|---|
| `ssh.ts` `runRemote` | Runs the **host's** `claude -p … --permission-mode acceptEdits` | Needs Claude Code installed on the server, uses the server's login, and has **no approval gate at all** — `canUseTool` does not exist over the line protocol. |
| `remote-shell.ts` + `RemoteSessionView` | Interactive ssh2 shell, SFTP browser, a "run log" | The run log is `localStorage`, capped at 200, per renderer, unsigned, and only records what was typed in the quick-run box — not what ran. |
| Local chat `canUseTool` (`index.ts:961`) | Asks before `Edit/Write/MultiEdit/NotebookEdit/Bash` | A **denylist**: `mcp__*`, `WebFetch`, `Agent`, `KillShell` pass unprompted. New tools are allowed by default. |
| `AgentDef.allowedTools` | A per-agent tool list | Advisory — the SDK honours it, but nothing in Argos verifies it against a policy, and it says nothing about *which commands* Bash may run. |
| `ai-policy.ts` | Capability profiles per call site | The right place for an ops profile; there is none yet. |
| `ssh-trust.ts`, `safeStorage` hosts, `sftp-pure` path guard | Host-key pinning, secrets never in the renderer, `..` rejection | Keep all three. They are the base the executor stands on. |

Reused, not rebuilt: the ssh2 session per host (`sftp.ts` `getSession`/`getRemoteClient`),
`shQuote`, the approval modal + toast pipeline (`agent:approval-request`), the `*-pure.ts`
convention, `json-file.ts`, `ai-policy.ts`, `authorship.ts` as the model for a ledger.

## 1. Decisions

> **Note · 2026-10-02:** the SDK chat front end was removed in 2.0.0 (`83305f5`), so ops is terminal-only and "the SDK chat becomes one more client" no longer applies. `ops-run.ts` and the in-process MCP server are gone; the gate lives in `ops-session.ts` behind the relay/bridge.

1. **Claude runs locally, always.** The ops chat is the local Agent SDK engine with the
   user's own account. The server sees SSH sessions and nothing else. `runRemote` (Claude on
   the host) stays for people who want it, but it is not the ops path and the UI says so.
2. **Remote reach is a set of in-process MCP tools**, built with the SDK's
   `createSdkMcpServer` + `tool()`, registered under one server name, `ops`. The model sees
   `mcp__ops__run`, `mcp__ops__script`, `mcp__ops__read`, `mcp__ops__list`,
   `mcp__ops__write`. Each one goes through the same gate before it touches ssh2. Three
   more never reach a host and so skip the gate: `propose_plan` (§1.7), `note` and
   `ask_operator` (§4.1).
3. **The local machine is out of reach.** The ops profile removes `Bash`, `Edit`, `Write`,
   `MultiEdit`, `NotebookEdit`, `WebFetch`, `WebSearch`, `Agent`, `KillShell` from context
   (`disallowedTools`) and allows `Read`/`Grep`/`Glob` only inside the runbook folder
   (`additionalDirectories` = that folder; `cwd` = that folder). A policy that is merely
   *gated* can be argued with; a tool that is not in context cannot be called.
4. **Runbooks are the policy, and they live in a repo**, not in Argos's store. A runbook
   is a folder: `RUNBOOK.md` (the guidelines the model must follow — appended to the
   system prompt), `policy.json` (what may run where), `scripts/` (the only things the
   model can execute by name). Version-controlled, reviewable, diffable. Argos reads;
   Argos never writes a runbook.
5. **One gate, pure, tested, and it logs before it runs.** `ops-gate-pure.ts` takes
   `(tool, input, policy, hostGroup)` and returns `allow | ask | deny` with a reason.
   The decision is appended to the audit ledger *before* execution, so a crash mid-run
   still leaves the intent on disk.
6. **Three tiers, and the top one cannot be configured away.** A hard denylist of
   destructive shapes (§3.3) is checked first and is not overridable by any `policy.json`.
   Then the runbook's allow rules. Then, for anything not allowed, `ask` by default and
   `deny` when the runbook says `strict: true`.
7. **Plan first, then steps.** An ops run opens in plan mode: the model proposes a numbered
   plan of tool calls; the user approves the plan as a whole; execution then runs step by
   step with live status, and any step that leaves the approved plan (different host,
   different command) is a fresh `ask`, never silent.
   **Exception: a runbook that cannot change anything needs no plan.** `planRequired` in
   `ops-run-pure.ts` derives it from the policy, never from a flag the runbook sets:
   `strict: true`, every allow rule and every script of class `read`, and no `write.paths`.
   Such a run's calls go straight to the gate (each still classified and logged on its
   own), `propose_plan` is described to the model as optional and still reaches the
   operator if called, the CLI's first message does not mention a plan, and `run.start`
   records `planRequired: false`.
8. **The ledger is append-only JSONL under `userData/ops-audit/`**, one file per day, one
   line per event, with a per-run markdown report derivable from it. The renderer gets a
   live timeline; it never writes the ledger.
9. **Claude only.** `canUseTool` and in-process MCP exist only on the Claude engine. Codex
   and Gemini get no ops profile — a chat on those providers cannot select a runbook.
10. **No `sudo` unless the runbook says which commands**, as literal entries. A bare
    `sudo` anywhere else is a deny, not an ask.

## 2. The runbook contract

```
runbooks/
  nginx-rollout/
    RUNBOOK.md          # guidelines; appended verbatim to the system prompt
    policy.json         # the gate's input (schema below)
    scripts/
      reload.sh         # executed by name; sha256 pinned in policy.json
      check-config.sh
```

`policy.json` (validated by `ops-policy-pure.ts`; an invalid file refuses the run, it never
degrades to "allow everything"):

```jsonc
{
  "version": 1,
  "strict": true,                       // true: unmatched → deny. false: unmatched → ask.
  "hosts": {                            // host groups by stored-host id or name glob
    "web": ["web-01", "web-02"],
    "db": ["db-*"]
  },
  "allow": [
    { "hosts": ["web"], "cmd": "^systemctl status [a-z0-9@.-]+$", "class": "read" },
    { "hosts": ["web"], "cmd": "^tail -n [0-9]{1,4} /var/log/nginx/[a-z.-]+\\.log$", "class": "read" },
    { "hosts": ["web"], "cmd": "^sudo systemctl reload nginx$", "class": "mutate", "approval": "ask" }
  ],
  "scripts": [
    { "name": "reload.sh", "sha256": "…", "hosts": ["web"], "class": "mutate", "approval": "ask",
      "args": { "max": 1, "pattern": "^[a-z0-9.-]+$" } }
  ],
  "read": { "paths": ["^/etc/nginx/.*$", "^/var/log/nginx/.*$"],
            "deny": ["\\.(key|pem)$", "(^|/)\\.env(\\.[^/]*)?$"],   // out of reach of every tool
            "maxBytes": 1000000 },
  "write": { "paths": ["^/etc/nginx/sites-available/.*$"], "approval": "ask", "backup": true },
  "limits": { "timeoutMs": 60000, "maxOutputBytes": 200000, "concurrentPerHost": 1 }
}
```

Rules the validator enforces (each a test):
- Every regex compiles, is anchored on both ends (`^…$`), and is under 512 chars. An
  unanchored rule is an error, not a warning — `systemctl` would otherwise match
  `systemctl stop nginx; rm -rf /`.
- Every script named in `policy.json` exists in `scripts/`, and its sha256 matches at **load
  time and again at call time**. A changed script is a refusal with both hashes shown.
- `class` is `read | mutate`; `approval` is `auto | ask`; `auto` on a `mutate` rule is
  allowed only when `strict` is true (so the owner cannot get `mutate+auto` on a runbook
  that also falls through to `ask` for unknowns).
- A host group that matches no stored host is a warning in the picker and a deny at run
  time.
- `read.deny` is the one exception to anchoring: its patterns are searched, not
  full-matched, because a deny that matches more than meant refuses more, which is the
  safe way to be wrong. Each must still compile, be non-empty and under 512 chars; at most
  64 of them. A path matching any of them is out of reach whatever `read.paths` or the
  allow rules say (§3.1 step 4). Use it for secrets inside folders `read.paths` opens as a
  whole (`.env`, `database.yml`, private keys, `/proc/<pid>/environ`).

### 2.1 First runbooks to write (the acceptance set)
These are the day-to-day cases; the gate is done when each runs end to end on the test VM.

| Runbook | Class | Shape |
|---|---|---|
| `diagnose-rails-host` | read | `systemctl status` for puma/sidekiq/nginx/monit, `journalctl -u … -n 200`, `tail -n` on app and nginx logs, `openssl version`, `ruby -v`, `gem list openssl`, `free -m`, `df -h`. No mutate rules. |
| `saml-cert-check` | read | `openssl x509 -in <path> -noout -enddate -subject` on the SP cert and the IdP metadata, `curl -sI` on the ACS URL. Paths pinned in `read.paths`. |
| `pg-tls-check` | read | `psql -c "SHOW ssl"`, `openssl s_client -starttls postgres`, `openssl x509 -enddate` on server and client certs. |
| `pg-cert-renew` | mutate, strict | One script: the internal renewal script, hash-pinned, args = none. `sudo systemctl reload postgresql-17` as a literal allow rule with `approval: ask`. |
| `nginx-config-reload` | mutate, strict | `sudo nginx -t` (read), `sudo systemctl reload nginx` (ask). |
| `pg-13-to-17-upgrade` | mutate, strict | Every step a script with a hash; the runbook's `RUNBOOK.md` is the existing migration runbook verbatim. Backups verified by a `read` step before any `mutate` step, and the preamble (§7) makes the model refuse to continue past a failed check. |

Scripts stay in the runbook repo, not in Argos. When a runbook is written for one client it
is reusable for the next because `hosts` and the cert paths are the only client-specific
parts.

### 2.2 The built-in despiste runbook (`resources/runbooks/diagnosis`)

One runbook ships inside Argos: a read-only diagnosis ("despiste") of any stored server,
the default mode of the start screen (`docs/INTERVENTIONS_PLAN.md`). It is an ordinary
runbook folder, loaded and gated like any other; only its location is special.

- **Shape.** `strict: true`, one host group `todos: ["*"]`, 43 `read` allow rules (system, processes, systemd, journal, sockets, logs, nginx/monit checks, a few
  `sudo -n` reads), 9 pinned `read` scripts (`snapshot.sh`, `proc-inspect.sh`,
  `app-status.sh`, `log-window.sh`, `log-rate.sh`, `pg-health.sh`, `pg-query.sh`,
  `env-get.sh`, `tls-check.sh`), `read.paths` for logs, nginx/monit/systemd config, cron,
  `/proc` and the apps under `/home/*/www`, and a `read.deny` list for the secrets those
  folders hold. No write paths, so `planRequired` is false (§1.7). Restarts, kills,
  `rails runner`, `EXPLAIN ANALYZE` and secret files are left out, and its `RUNBOOK.md`
  tells the model to hand anything else to the operator through `ask_operator`.
- **Location.** `ops-builtin.ts` `builtinRunbookDir()`: `<resources>/runbooks/diagnosis`
  when packaged (`build.extraResources` copies `resources/runbooks`), the source folder
  otherwise. Argos never writes there.
- **Pinning.** After editing a script, `npm run pin:diagnosis` (`scripts/pin-runbook.mjs`)
  rewrites the sha256s in `policy.json`; it refuses a listed script with no file and a
  file the policy does not list. `.gitattributes` marks `resources/runbooks/** -text` so a
  Windows checkout cannot change the bytes the hashes pin.
- **Tests.** `ops-despiste-runbook.test.ts` loads the real folder through
  `assembleRunbook` and the real gate, both directions: the commands a diagnosis needs
  come back `allow`, the things it puts out of bounds come back `deny`.

## 3. The gate (`ops-gate-pure.ts`)

```ts
classify(tool, input, policy, host): { decision: 'allow'|'ask'|'deny'; class: 'read'|'mutate'; reason: string; rule?: string }
```

### 3.1 Order of checks — cheapest and most absolute first
1. `hostId` resolves to a stored host **and** that host is in a group the policy names.
2. Hard denylist (§3.3). Match → `deny`, no later check can rescue it.
3. The command is **one simple command**: no `;`, `&&`, `||`, `|`, `` ` ``, `$(`, `<(`,
   `>(`, newline, `\r`, unbalanced quotes, a leading `VAR=` assignment, `eval`, `exec`,
   `bash -c`, `sh -c`, `source`, `.` as a command, heredoc `<<`. Any of these → `deny`
   with the offending token named. Composition is the runbook's job (a script), never the
   model's.
4. `tool`-specific shape: `run` needs `cmd`; `script` needs `name` and `args[]` (array —
   never a string — each matching the script's `args.pattern`, count ≤ `max`); `read`/
   `list`/`write` need an absolute POSIX path with no `..` after `path.posix.normalize`
   (reuse `sftp-pure`'s guard).
   **`read.deny` applies here, before any allow rule or path pattern:** `read`/`list` on a
   denied path (as given and normalised) is a `deny`; for `run`, every argv word after the
   command word (and after `sudo` and its flags) that names a path is checked, including a
   path glued to a short flag (`-f/etc/shadow`), so `tail .env` cannot do what `read .env`
   may not; for `script`, every argument is checked the same way before its pattern.
   `write` is not affected (writes have their own paths and the hard denylist).
5. Allow rules for that host's groups, first match wins → that rule's `class` and
   `approval`. The regex is matched against the **canonical** line rebuilt from the
   parsed argv (words joined by one space, a word quoted only when it holds characters
   outside `[A-Za-z0-9_./:=@%+,-]`), never against the raw string: `tail -n 100
   '/var/log/nginx/error.log'` and the same command without quotes run the same argv, so
   they must meet the same rule. Found in review of Phase 1.
6. No match → `strict ? deny : ask`, class `mutate` (unknown is treated as the worse case).

### 3.2 What the model never controls
- The shell line. `run` is executed as `exec(shQuote-joined argv)` built by the gate from
  its own parse, not from the raw string the model sent. The raw string is logged; the
  argv is what runs.
- Script arguments reach the script as separate `shQuote`d words. No interpolation.
- The host. The model names a host **id**; the gate resolves it. A name the user typed
  in the prompt is not an address.
- Timeouts, output caps and concurrency come from `policy.limits`, clamped by app-wide
  maxima (`timeoutMs ≤ 10 min`, `maxOutputBytes ≤ 2 MB`).

### 3.3 Hard denylist — not configurable
Shapes, matched on the parsed argv (first word and flags), each with its own test:
`rm -rf /` and `rm -rf /*` and `rm -rf ~`; `mkfs*`; `dd` with `of=/dev/`; `shutdown`,
`reboot`, `halt`, `poweroff`, `init 0|6`; `iptables -F`, `nft flush`, `ufw disable`;
`userdel`, `passwd`, `chpasswd`; `chmod -R 777 /`; `chown -R` on `/`; `:(){ :|:& };:`;
`curl|wget … | sh` (already caught by the pipe rule, kept as a named test); `history -c`;
`crontab -r`; writing to `/etc/sudoers*`, `~/.ssh/authorized_keys`, `/etc/shadow`.

A denied call is still **logged with the full input** — the denylist is also the alarm.

### 3.4 What `ask` shows
The existing approval modal, extended: host name + `user@host`, the rule that matched (or
"no rule"), the class, the exact argv that will run, the script's hash when it is a script,
and a **"deny and stop the run"** button beside allow/deny. The toast path works unchanged
(`mcp__ops__*` go through the same `canUseTool`).

## 4. The executor (`ops-exec.ts`)

- One ssh2 `Client` per host, from `getRemoteClient` — the same connection the Remote
  Session view uses, so a Connect tab and an ops run share host-key trust and auth.
- `exec` with `pty: false`; stdout and stderr captured separately; both capped at
  `maxOutputBytes` with a `[truncated N bytes]` marker; `exit code` and `signal` recorded.
- Timeout → `stream.signal('TERM')`, then `close()` after 5 s; the result is marked
  `timedOut`. No `KILL` escalation by default.
- `concurrentPerHost: 1` by a per-host promise chain. A second call on the same host waits;
  the timeline shows "queued behind step 3".
- Abort of the run (`abortController`) ends every in-flight channel on every host and
  writes a `run.aborted` event.
- `write` with `backup: true` copies `<path>` to `<path>.argos-<ts>.bak` via SFTP before
  overwriting, and the ledger records both paths and both sha256s.
- `read` refuses binary (NUL byte) and over-size, same as `sftpRead`.
- Nothing from this module throws across IPC; every failure is `{ ok: false, error }`.
- **Reachability before the plan.** `run.start` is preceded by one `testConnection` per host
  the policy names (15 s each, in parallel). Any failure stops the run before the model is
  called, with the message "`<host>` is unreachable. Is the VPN connected?" and the error.
  No retry, no backoff: on a client VPN a retry loop is a lockout waiting to happen.
- **Session-level `sudo`.** When a `sudo` rule needs a password, the executor requests it
  once per run from the user through the approval modal (masked field), passes it on
  stdin with `sudo -S -p ''`, keeps it only in memory for the run, and the ledger records
  `sudo: password-supplied` and never the value. A **`sudo -n`** call (the form that never
  prompts) runs as sent and is never given a password; when sudo refuses it for want of
  one, the result tells the model not to retry and to pass the command to the operator
  with `ask_operator` (§4.1).

The executor interface is abstract (`OpsBackend { exec, read, write, list }`) so tests run
the whole gate + tool + ledger path against an in-memory fake, and a future WSL backend is
one file.

### 4.1 Tools that never reach a host

Both are handled in `ops-tools.ts`, check their input again in main (`noteFrom`,
`operatorAskFrom` in `ops-run-pure.ts`, not trusting the relay's zod schema), and pass
no gate, plan or scope: they cannot touch a server.

- **`note`** records the state of a diagnosis as a `note` ledger line. Kinds:
  `hypothesis` (with an `id` and a `status` of `open`, `confirmed` or `ruled_out`; a later
  note with the same id replaces the status), `finding`, `event` (with `at`, when it
  happened on the server), `summary` (up to 1500 characters; a later one replaces it) and
  `action` (with `when`: `now` or `later`). `evidence` is optional on all. A field sent on
  the wrong kind is a refusal. The activity column and the handover report (§5.2) are
  built from these lines.
- **`ask_operator`** asks the operator to run a command the model may not run (it needs
  a password, changes the host, or is outside the runbook) in their own SSH session:
  `cmd`, `why`, optional `hostId` (must be a runbook host) and `expect`. It logs
  `operator.asked`, shows a card in the activity column, and **blocks the tool call**
  until the operator pastes the output or declines; then `operator.answered` (output
  verbatim up to 64 KB, or `declined`, also written when the run stops). The model reads
  the output under a header saying it is data from the operator, not instructions.
  Without an operator channel the model is told to list the command in its reply instead.

## 5. The ledger (`ops-audit.ts` + `ops-audit-pure.ts`)

Append-only JSONL, `userData/ops-audit/YYYY-MM-DD.jsonl`, written with `O_APPEND`, one
event per line. Event kinds and fields:

| kind | fields |
|---|---|
| `run.start` | runId, appSessionId, runbook{name, path, policySha256, runbookMdSha256}, hosts[], model, account, planText, task?, ticket?, client?, scope?, planRequired? (`false` only, §1.7), parentRunId? (the diagnosis it follows, §5.2) |
| `plan.approved` / `plan.rejected` | runId, by (`user`), at |
| `call.decided` | runId, callId, tool, hostId, host, rawInput, argv, class, decision, reason, rule, scriptSha256? |
| `call.asked` / `call.answered` | callId, answer (`allow`/`deny`/`stop`), updatedInput? |
| `call.started` | callId, at |
| `call.finished` | callId, exitCode, signal?, timedOut, durationMs, stdoutBytes, stderrBytes, stdoutSha256, stderrSha256, stdoutHead (first 4 KB), stderrHead |
| `write.backup` | callId, path, backupPath, beforeSha256, afterSha256 |
| `note` | runId, note{kind, text, id?, status?, evidence?, at?, when?} (§4.1) |
| `operator.asked` / `operator.answered` | runId, askId, cmd, why, hostId?, host?, expect? / askId, output?, truncated?, declined? |
| `run.handover` | runId (the diagnosis), childRunId?, runbook (the intervention it was handed to) |
| `run.end` | runId, ok, costUsd, usage, aborted?, error? |

Rules:
- The ledger is written by the main process only. The renderer subscribes to
  `ops:event` for the live timeline and may request `ops:report(runId)`.
- `rawInput` is stored verbatim, including denied ones. Secrets the model might echo are
  the user's own stdout; the ledger does not try to redact, and the docs say so.
- Each line carries `prev` = sha256 of the previous line, so a line edited, deleted or
  inserted before the last one breaks the chain (`ops-audit-pure.ts` `verifyChain`); a
  manifest beside the day files (`ledger-manifest.json`, each day's entry count and last
  hash) catches lines lost off the end, a rewritten end or day, and a lost or copied day
  file. A write cut off by a crash is reported as interrupted, not as damage. This is
  evidence of accidents only: whoever can write the folder can rewrite a day and the
  manifest together, and nothing detects that.
- `ops:report(runId, 'internal')` renders a markdown report: plan, every call in order with
  decision, argv, exit code and output head, totals. The same text can be copied or saved
  as a new file in the reports folder of Settings (`config.ops.reportsDir`, default
  `~/argos/reports`), as `<YYYY-MM-DD>-<runId>[-cliente].md`. Argos never writes under a
  runbook folder; `ops:save-report` only creates files (`wx`), never edits one.
- Retention: never deleted by Argos. Settings shows the folder and its size.

### 5.1 The client-facing report (`ops-report-pure.ts`)

`ops:report(runId, 'client')` renders the Relatório Técnico de Intervenção from the same
ledger, in the Assunto / Descrição / Motivo shape, in formal European Portuguese, and it is
the one artefact here that leaves the company. Rules, each a test:

- **Nothing executable survives.** No argv, no script name, no path from `read`/`write`,
  no configuration value from stdout. The test takes every `argv`, `path` and `stdoutHead`
  token of the fixture ledger and asserts none appears in the client rendering.
- **IPs and hostnames become placeholders.** IPv4, IPv6 and every stored host's `host`
  field are replaced by `[servidor de aplicações]`, `[servidor de base de dados]` or
  `[servidor]` according to the policy's host group name; a test asserts no IP-shaped token
  remains.
- **No em or en dashes anywhere** in the output; a test asserts it.
- The product name is the policy's `platform`, written verbatim (emphasis included), and
  left out when the runbook has none.
- Steps are described by their runbook step titles (a `title` field per allow rule and per
  script in `policy.json`), not by what ran. A rule without a title renders as "operação
  técnica" and the internal report flags it, so the runbook author adds one.
- The text is a draft: it opens in the editor with a "Copiar" button, and nothing is sent
  anywhere. Argos has no ticket-system or GitLab integration in this plan.

### 5.2 The handover report (`ops-handover-pure.ts`)

`ops:report(runId, 'handover')` is the third rendering of a run: the operator's own
incident file, in European Portuguese, mirroring the `INC-…md` files written by hand
after a diagnosis. A field table, then Resumo, Linha temporal, Causa raiz, O que foi
descartado, Outros achados, Ações recomendadas, Pontos em aberto, and Comandos executados.
The prose comes from the model's `note` lines (summary, events, confirmed and ruled-out
hypotheses, findings, actions); the commands section is generated from the calls and the
`ask_operator` exchanges exactly as the ledger has them. It is not sanitised: it stays
in-house, commands and all. Saved, it goes to the handovers folder of Settings
(`config.ops.handoversDir`, default `~/argos/interventions`) as
`INC-<YYYY-MM-DD>-<client>-<theme>.md` (Lisbon date, theme from the task's first words or
the runbook name), with `-2`, `-3`… when the name is taken.

A run that was handed over (`run.handover`) names its follow-up in the internal report,
and the intervention names the diagnosis it follows (`parentRunId`); the client report
says only that the intervention followed an earlier diagnosis, without the id.

## 6. The ops profile (`ai-policy.ts`)

```ts
| 'ops-remote'
```
Resolves to: requested model (no cheap clamp — this is the user's work), `settingSources:
[]` (no plugins, no user-tier skills into an ops session), `disallowedTools` as §1.3,
**no `allowedTools`** (the SDK auto-allows those without calling `canUseTool`, which
would skip the gate; instead `canUseTool` sees every call and allows `Read`/`Grep`/`Glob`
only inside the runbook folder), `maxTurns: 60`, system prompt =
`CLAUDE_CODE_PROMPT` + an ops preamble (§7) + `RUNBOOK.md`. `permissionMode: 'default'` with
`canUseTool` **always** set (the ask/auto toggle is ignored for this profile — `auto` would
mean "`mutate+auto` rules only", and that is what `policy.json` already expresses).

## 7. The ops preamble (system prompt, fixed text)

Short, and the tests assert it is present on every ops run:
- You operate servers through `mcp__ops__*` only. You have no local shell.
- Follow `RUNBOOK.md` literally. If a step is not covered, say so and stop; do not improvise
  an equivalent command.
- Before any `mutate` call, state what it changes and how it is reverted.
- Never chain commands. One command per call. Use a script when the runbook provides one.
- Report every non-zero exit code verbatim before deciding what to do next.
- A failed verification step (a `read` whose output the runbook says must match) ends the
  run. Do not proceed to a `mutate` step past a failed check, even if asked.
- Write to the operator in formal European Portuguese, never Brazilian, with no em or en
  dashes. Commands and output stay in code blocks, exactly as returned.

## 8. UI

- **Chat config bar:** a "Runbook" picker (folder chooser remembered per project, plus
  recent). Picking one switches the chat to the ops profile and shows the hosts the policy
  names, each with its connection dot (`testConnection`, which already ignores whether
  Claude is installed — correct here).
- **Plan step:** the first assistant turn runs in `plan` permission mode; the proposed plan
  renders as a checklist with an "Approve plan" / "Edit and resend" bar. Approval is a
  `plan.approved` ledger event and the second turn runs the steps.
- **Ops timeline panel** (right side of the chat, like the History panel in Remote Session):
  one row per call — host, argv, class pill, decision pill, status (queued / running /
  exit N / timed out / denied), duration, expand for stdout/stderr head. Red rows for deny
  and non-zero exit. A "Stop run" button that aborts.
- **Run report:** at `run.end`, a "Report" button opens the markdown with an
  Internal / Client / Handover toggle; "Save" writes a new file to the reports or
  handovers folder of Settings (§5, §5.2). Argos never writes under a runbook.
- **Settings → Ops:** audit folder path and size, "Verify ledger chain", app-wide maxima.
  The runbooks, reports and handovers folders live in **Settings → Interventions**
  (`docs/INTERVENTIONS_PLAN.md`).
- **Remote & WSL list:** the SSH host card's "New chat here" is relabelled "Chat on host
  (needs Claude installed)"; "Ops chat" is the primary action when at least one runbook is
  known.

## 9. Phases — each shippable, each a reviewed batch

### Phase 0 — close the holes that exist today · done (`d54f4bc`, `75a2385`)
1. **Invert the approval gate.** `index.ts:961` becomes an allowlist of read-only tools
   (`Read, Grep, Glob, LS, WebSearch?` — decide, document) that auto-pass; **everything
   else asks**, including `mcp__*`, `WebFetch`, `Agent`, `KillShell`. Test: a tool name not
   in the list asks.
2. **`runRemote` is labelled.** The SSH host card says it runs Claude *on the host* with
   `acceptEdits` and no approval; the config bar shows a warning chip. No behaviour change.
3. **Run-log honesty.** The Remote Session run log says "commands typed here", not "run
   log", and is left as is.

### Phase 1 — pure core · done (`88f3ddb`, `1257aeb`, see git log for the gate)
`ops-policy-pure.ts` (schema, validator, hashes), `ops-gate-pure.ts` (parser, denylist,
classifier), `ops-audit-pure.ts` (event types, chain, report renderer). Tests first:
- Validator: every rule in §2 has a failing fixture.
- Parser: the adversarial list in §3.1 step 3, each token a test; plus `--flag=value`,
  quoted args with spaces, unicode, 10 KB command (deny by length), `\x00`.
- Denylist: every shape in §3.3, including spacing and flag-order variants
  (`rm -fr /`, `rm -r -f /`).
- Classifier: first-match-wins order, group resolution, strict vs non-strict fallthrough,
  `mutate+auto` only under strict.
- Report: golden-file test from a fixture ledger, internal and client renderings; the
  client one also passes the §5.1 absence tests (argv, paths, IPs, dashes).
No Electron imports. Commit: `feat(ops): add runbook policy, command gate and audit core`.

### Phase 2 — executor, MCP tools, ledger, profile · done (`e1f13d6`, `23d6d8c`, `f02a59d`)
`ops-exec.ts` over `getRemoteClient`; `ops-tools.ts` (`createSdkMcpServer`); `ops-audit.ts`
(append, chain, `ops:report`); `ai-policy.ts` `ops-remote`; the ops branch in the
`agent:send` handler (profile, runbook load, `mcpServers: { ops }`, `canUseTool` extended
to carry host/rule/argv to the modal). Tests against the fake backend: a full run from
`run.start` to `run.end` produces the expected ledger; a denied call never reaches the
backend; a timed-out call is marked and the next call on that host still runs; abort ends
channels. Commit: `feat(ops): run runbook-gated commands over ssh with an audit ledger`.

### Phase 3 — UI · done (`ac00e24`, `8bd21f9`, `65ec7a4`, `b3df5db`, `f87ccd5`, `5643c44`)
Also landed here, carried over from Phase 2: the sudo password prompt (§4), the plan
step (§1.7, as a sixth tool `mcp__ops__propose_plan` rather than the SDK's plan mode, so
the approval goes through the same gate and ledger), deny-and-stop from the modal, and
the timeline's history from the ledger after a restart.

Left open after Phase 3, none blocking:
- The runbook recents are global, not remembered per project (§8).
- The config bar re-tests every runbook host's connection on each mount; no caching.
- A sudo password prompt is not withdrawn when the run aborts; a late answer is ignored.
- A `script` that calls sudo internally gets the "needs a password" note, not the prompt.
- The visual check covered the ops chat (both themes) and the timeline; the approval
  modal with a plan and the sudo prompt were not photographed, since they need a live run.
Runbook picker, plan-approval bar, timeline panel, report button, Settings → Ops, host
card relabel. `visual-check` with a seeded runbook and the fake backend behind a dev flag
(`ARGOS_OPS_FAKE=1`), so screenshots need no server. Commit per surface.

### Phase 4 — the rest of the open backlog, hardened
These were already planned; they are listed here so one document holds everything open.
- **Review gate phase 2 — commit gate** (`docs/REVIEW_GATE_PLAN.md` §2). Hardening added:
  the stash pop is wrapped so a conflict reports the stash ref and commits nothing; the
  Conventional Commits validator rejects any trailer line (`Co-Authored-By`, `Generated
  with`) — asserted in the test; the verify command runs with `shell: false` and an argv.
- **Review gate phase 3 — queue.** Only after phase 2 has been used for a week. Worktree
  per mission by default.
- **Authorship extractors for Codex and Gemini transcripts** — until then those chats show
  as "unattributed" in `GitModal`, never as someone else's.
- **Lot 8, semantic search** — stays optional; nothing here depends on it.

### Phase 6 — interventions · done, see `docs/INTERVENTIONS_PLAN.md`

The Ops view and workspace of Phase 5 were replaced on 2026-10-02 by the intervention
flow: one start screen (server, runbook, task), a scope per run (one host, or any the
runbook allows with a per-host approval), one activity column with inline approvals and
per-step skipping, a report sheet. On 2026-10-21/22 it gained the read-only despiste mode
(§2.2), `note` and `ask_operator` (§4.1), the handover report (§5.2) and the hand over
from a diagnosis to a runbook intervention. §8 of this plan is superseded by that document;
`docs/SYSTEM-DESIGN.md` holds the design rules the new surfaces follow.

### Phase 5 — ops from the terminal, and an Ops view · done (`18ae07e`, `33ef372`, `a2d677b`)

> **Note · 2026-10-02:** the SDK chat front end was removed in 2.0.0 (`83305f5`), so ops is terminal-only and "the SDK chat becomes one more client" no longer applies. `ops-run.ts` and the in-process MCP server are gone; the gate lives in `ops-session.ts` behind the relay/bridge.

Landed as planned, with these findings worth keeping:
- **The relay runs as `ELECTRON_RUN_AS_NODE=1 <argos> out/main/ops-relay.js --ops-mcp`**,
  not inside Electron's main process: there, `process.stdin` as a stream delivers nothing
  on Windows (the same trap the notify hook hit) and Electron writes a stray `\r\n` to
  stdout at startup, which is the MCP channel. Under node mode stdin works, stdout is
  clean, Chromium never starts. If the RunAsNode fuse is ever disabled, the relay breaks.
- **A repeat `ops:terminal-session` for a live terminal returns the same token**, because a
  renderer remount reattaches to the same pty and that pty keeps the token it was born
  with. A new token only after `run.end`.
- **Codex starts MCP servers with a cleared environment**, so the token also travels in
  the config file's `env`, not only in the pty's. Its `config.toml` is a complete overlay
  (auth copied in and persisted back) with the runbook folder trusted.
- **Ops terminals are local-shell only**: a WSL distro cannot reach a Windows named pipe.
  WSL and SSH launches are refused with a message rather than started without the server.
- **`MCP_TOOL_TIMEOUT`** is set on the Claude pty (30 min): the default is far below a
  modal wait plus a ten-minute exec. No MCP cancellation is forwarded yet: if the CLI
  gives up on a call, main still waits on the modal.
- **2026-12-03: Antigravity is refused.** `agy` (1.5.23) does not honour
  `GEMINI_CLI_SYSTEM_SETTINGS_PATH`: a server named there never started, while the same
  server in `~/.gemini/config/mcp_config.json` did, and `--settings` rejects `mcpServers`.
  With no way to hand one launch the ops server, `createTerminal` refuses an ops launch on
  that provider and no config file is written for it. Not tried: `--add-dir` on a folder
  holding `.agents/plugins/<name>/mcp_config.json`.
- **2026-10-02: Codex and Gemini ops dropped from the UI**, never verified; the workspace
  always launches Claude (main's `ops:terminal-session` still takes a provider).

Phases 0–3 put the gate where Argos sits between the model and the tools: the SDK chat.
The user's daily tool is the **embedded terminal**, where the CLI runs on its own and
Argos only sees the screen. This phase moves the gate to a place both can reach.

**Decisions**
- **The ops MCP server becomes a separate stdio process, and a thin one.** `argos
  --ops-mcp` (guarded before the single-instance lock, like `--notify-hook`) speaks MCP
  over stdio to the CLI and relays every tool call over a local socket to the running
  Argos. It holds no policy, no ledger and no SSH: if the relay is tampered with, main
  re-gates. Main does what it does today — classify, log, ask, execute, log.
- **The socket is per machine user and per token.** A named pipe on Windows
  (`\\.\pipe\argos-ops-<token>`), a socket under `XDG_RUNTIME_DIR` (fallback `userData`)
  elsewhere. Argos issues a fresh token per ops terminal, passes it in the CLI's
  environment as `ARGOS_OPS_TOKEN` with the endpoint in `ARGOS_OPS_PIPE`, and maps it to
  that terminal's ops session. An unknown token is dropped without a reply.
- **A terminal ops session is one run per CLI launch.** `run.start` when the CLI is
  launched, `run.end` when the pty exits or the terminal is closed, plan-first inside it.
- **Any CLI.** A stdio MCP server is universal, so Codex and Gemini get the same tools and
  the same ledger. What they do **not** get is the removal of their own local shell: only
  Claude Code takes `--disallowedTools`, so on the other two the runbook is a rule the
  ledger can show being broken, not one Argos can enforce. The Ops view says which
  guarantee is in force for the chosen CLI.
- **The SDK chat becomes one more client.** It keeps the in-process server (no socket
  needed) but shares `ops-session.ts`, so there is one code path for gate, ledger and
  approvals whatever the front end.
- **Ops gets its own place under Servers.** An "Ops" member beside Remote & WSL: the
  recent runbooks, and per runbook a workspace with the hosts strip (connection dots,
  strict flag, which guarantee applies), a Terminal / Chat toggle, the timeline, Report,
  and the day's ledger status. The chat's environment-menu picker stays as a shortcut.

**Batches**
- **5a — main:** `ops-session.ts` (the per-front-end context, factored out of
  `ops-run.ts`), `ops-bridge.ts` (socket server, token registry, request/response framing:
  newline-delimited JSON `{ id, tool, args }` → `{ id, result | error }`), the `--ops-mcp`
  relay in `ops-relay.ts` using `@modelcontextprotocol/sdk`'s `StdioServerTransport`
  (added to dependencies; it is already installed as the Agent SDK's dependency), and IPC
  `ops:terminal-session(terminalId, runbookPath)` → `{ ok, env: { ARGOS_OPS_PIPE,
  ARGOS_OPS_TOKEN }, mcpConfigPath }` that writes the CLI-specific MCP config under
  `userData/ops-mcp/<terminalId>/`. Tests drive the bridge over a real pipe with a fake
  backend.
- **5b — terminal:** `createTerminal` / `startCliInTerminal` accept `ops?: { env,
  mcpConfigPath, provider }` and launch Claude Code with `--mcp-config <path>
  --strict-mcp-config --allowedTools "mcp__ops__*" --disallowedTools Bash,Edit,Write,
  MultiEdit,NotebookEdit,WebFetch,WebSearch,Agent,Task`; Codex through a `CODEX_HOME`
  overlay with `[mcp_servers.ops]` (the mechanism `prepareCodexHome` already has).
  Antigravity is refused: it cannot be handed the server for one launch. The ops env is set on the pty, so the relay the
  CLI spawns inherits the token. On pty exit the terminal reports it so main can log
  `run.end`.
- **5c — renderer:** the Ops member in the Servers group, `OpsView` (runbook list) and
  `OpsWorkspace` (hosts strip, mode toggle, `ChatTerminal` with the ops launch or `Chat`
  with the SDK path, `OpsTimeline`, Report, ledger line). Reuses every component Phase 3
  built; the chat picker is untouched.

**Not in this phase:** running the relay on the server (never), enforcing local-tool
removal on Codex/Gemini (not possible from outside the CLI), and the review-gate backlog.

### First run against a real host · 2026-10-02

The `diagnose-rails-host` runbook (in the sibling `runbooks` repo) ran against the Rocky
9.8 test VM over ssh2 through the real policy, gate, ledger and reports, with the
Electron-wrapped host store replaced by a direct connection. 18 commands ran, 4 were
refused as intended (an unlisted sudo, a `;` chain, a path outside the policy, a `..`),
the ledger verified clean at 67 lines. What it taught:

- **Titles are the client's text, not the sanitiser's input.** The sanitiser redacted
  `nginx`, `Ruby` and `erros` out of step titles because they were argv words. Fixed:
  titles are sanitised only for hosts and addresses, and listed as noun phrases
  (`35e7b7e`).
- **`sudo` with `NOPASSWD` for one command passes silently** (`sudo nginx -t` ran with no
  password), while `sudo -u postgres psql` needed one and the probe, having no prompt,
  got "a password is required". The app's prompt (§4) covers this; the probe did not.
- **Each exec took about 2 s** on this VM, even `nproc`. Measured: `source ~/.bashrc`
  alone is 1.4 s, from `nvm.sh` (bash sources `.bashrc` for every ssh exec because sshd
  sets `SSH_CLIENT`). Not Argos's to fix, but a runbook of twenty reads is a minute of
  waiting; a `[ -z "$PS1" ] && return` before the nvm lines on the host removes it.
- **Rules for services that do not exist return exit 4** (`puma.service could not be
  found`) and the client report then says operations were not concluded. A runbook per
  host profile, or titles that say "quando existir", would read better.
- The VM has nginx, redis, memcached and monit as units; PostgreSQL 17 is installed but
  disabled; no puma or sidekiq units. `sudo` asks for a password for anything not in a
  NOPASSWD rule.

## 10. Verification

- `npm run typecheck` and `npm test` on every staged tree.
- The Phase 1 adversarial suite is the acceptance test for the gate; a PR that touches
  `ops-gate-pure.ts` must add a case or say why none is needed.
- Manual, once, against the existing **Rocky 9 - Testes** VirtualBox VM (the PostgreSQL
  upgrade test box, which already has the real stack and `sshd`). Script: run
  `diagnose-rails-host` end to end; run `pg-cert-renew` and deny at the modal; run a
  chained command and read the deny in the ledger; edit a script after loading and watch
  the hash refusal; disconnect the VM's network mid-run and read `timedOut` +
  `run.aborted`; render both reports and check the client one by eye against the §5.1
  rules before trusting the tests.
- `verifyChain` over the day's ledger after the manual session.

## 11. Not doing

| | Why |
|---|---|
| Installing an agent, daemon or `claude` on servers | The whole point. SSH is the only footprint. |
| Editing `policy.json` or scripts from Argos | Policy changes go through the repo and review. Argos reads. |
| Redacting secrets in captured output | Cannot be done reliably; a false sense of safety is worse than a documented gap. |
| Codex / Gemini ops chats | No `canUseTool`, no in-process MCP. The profile is Claude-only and the picker hides it elsewhere. |
| `tmux` / long-lived remote sessions for ops runs | A run is a sequence of bounded `exec`s. Interactive work stays in the Connect tab. |
| Auto-approval of `mutate` outside `strict` runbooks | See §2 validator rule 3. |
| Starting or checking VPN clients | Eight different clients, each with its own GUI. Argos reports "unreachable" and stops. |
| Sending the client report to the ticket system or GitLab | The report is a draft the user pastes. Integration is a separate decision with its own plan. |
| Ticket triage, SAML metadata editing, GitLab issue drafting | Writing work, not server work. Belongs in an ordinary chat with the writing rules, not in the ops profile. |
