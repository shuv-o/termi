# Claude Code and Codex (the runner)

Termi can offer Claude Code and Codex in the side panel, beside a terminal. They run in an optional service, the **runner** (`apps/runner`), so nothing is installed on the servers people work on. Users sign in with their own account, and the programs reach servers only through Termi: looking runs by itself, changes wait for the user's answer, and everything is in the audit log.

The desktop app doesn't need it: there, Claude Code and Codex run on the user's own computer, from the copy they installed, and use the runner only if they have none.

## Read this first

- **Your agreement with Anthropic.** Offering Claude Code to others requires that you accept Anthropic's [Commercial Terms](https://www.anthropic.com/legal/commercial-terms), leave the program and its sign-in methods as they are, and let each user sign in and pay for themselves ([details](https://code.claude.com/docs/en/legal-and-compliance)). Termi is built to that; accepting the terms is up to you.
- **Codex takes an API key only.** OpenAI's [sign-in terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) want ChatGPT plan sign-ins kept only where the user alone controls them, which a shared server isn't.
- **Every Termi user can start a session**, and Claude Code includes a shell inside the runner. Users can reach the public web from there (ports 80 and 443), from your server's address. Think twice before turning it on where strangers can sign up.
- **You hold people's sign-ins.** Whoever has root on the host can read them. Protect the runner's volume and its backups like passwords.
- **There is no published image**, because it contains Claude Code and Codex. You build it.

## Set it up

With the bundled compose files:

```bash
./deploy/setup.sh --with-runner        # Windows: .\deploy\setup.ps1 -WithRunner
```

It sets these in `.env`, which you can also do by hand. To turn it off again, remove `AI_CLI_TOOLS` and `COMPOSE_PROFILES`, then run `docker compose up -d` and `docker rm -f termi-runner`.

```dotenv
COMPOSE_PROFILES=runner
AI_CLI_TOOLS=claude,codex
AGENT_RUNNER_SECRET=<openssl rand -base64 32>
```

With another deploy tool, build `apps/runner/Dockerfile` (context `apps/runner`) and copy the `runner` service's settings from `docker-compose.yml`:

| Service | Needs                                                                                                                                                                 |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runner  | `AGENT_RUNNER_SECRET`; `WEB_INTERNAL_URL`, the web app's private address; a permanent volume on `/data`; the listed capabilities and limits. No public domain or port |
| Gateway | `AGENT_RUNNER_URL` (for example `ws://runner:22082`) and the same `AGENT_RUNNER_SECRET`                                                                               |
| Web app | `AI_CLI_TOOLS=claude,codex`, or only one of them                                                                                                                      |

The runner refuses to start without the `NET_ADMIN` capability: it uses it to close your private network to the programs.

### Dokploy

Create a **Compose** service, not an Application, which can't give the runner its capabilities:

1. Source: this repository. Compose path: `deploy/docker-compose.runner.dokploy.yml`.
2. Its Environment tab: `AGENT_RUNNER_SECRET`, and `WEB_INTERNAL_URL=http://<web app's service name>:22080`.
3. The gateway: the same `AGENT_RUNNER_SECRET`, and `AGENT_RUNNER_URL=ws://termi-runner:22082`. The web app: `AI_CLI_TOOLS=claude,codex`.
4. Deploy all three. The runner's log ends with `[runner] Listening on 22082`.

## Settings

| Variable                                              | Default                   | Description                                                                                   |
| ----------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------- |
| `RUNNER_USER_MEMORY_MB`                               | `1536`                    | Memory for one user, all their sessions together. Over it, their biggest program ends         |
| `RUNNER_USER_CPUS`                                    | `1`                       | Processor cores for one user on average, with short bursts. Over it, their programs slow down |
| `RUNNER_MAX_SESSIONS`                                 | `20`                      | Open sessions for everyone together (3 per user)                                              |
| `RUNNER_MEMORY`                                       | `4g`                      | Compose: memory for the whole runner                                                          |
| `RUNNER_CPUS`                                         | `0` (no limit)            | Compose: processor cores for the whole runner                                                 |
| `CLAUDE_CODE_VERSION`, `CODEX_VERSION`                | `latest`                  | Build arguments. Versions stay as built; rebuild the image to update                          |
| `RUNNER_PORT`, `RUNNER_RELAY_PORT`, `RUNNER_DATA_DIR` | `22082`, `22083`, `/data` | Rarely changed                                                                                |

Disk space isn't limited per user, so keep an eye on the volume.

## How users are kept apart

Anyone using the runner is treated as having a shell in it, so the kernel does the separating, not the programs:

- Each user has their own Linux user and private folder. The programs run without any capabilities.
- Firewall rules per Linux user allow only the public web, DNS and Termi's tools: not the private network, the host, or cloud metadata.
- The runner holds no Termi keys and no server logins, and the programs never see its secret.
- When a user's last session ends, everything they left running ends too.

`apps/runner/test/isolation.sh` checks this in the real container, and runs in CI. To run it yourself:

```bash
docker build -t termi-runner apps/runner
apps/runner/test/isolation.sh termi-runner
```

For development without a container, set `RUNNER_NO_ISOLATION=true`. It turns all of this off and is ignored when `NODE_ENV=production`.
