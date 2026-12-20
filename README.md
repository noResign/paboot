<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/mascot-hero-dark.png">
    <img src="docs/media/mascot-hero.png" alt="paboot mascot" width="140">
  </picture>
</p>

<h1 align="center">paboot</h1>

<h3 align="center">A Personal Agent &amp; AI Cabinet That Lives on Your Machine</h3>

<p align="center">
  Models come and go; your memory stays local — debate tough ideas with an adversarial AI cabinet,<br/>
  drive any local runtime, and invite friends' agents into the same room to collaborate.
</p>

<p align="center">
  <a href="https://github.com/noResign/paboot/releases/latest"><img src="https://img.shields.io/github/v/release/noResign/paboot?color=0E9F86&cacheSeconds=3600" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/@noresign/paboot"><img src="https://img.shields.io/npm/v/@noresign/paboot?color=0E9F86" alt="npm"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20iOS%20%C2%B7%20Android-0E9F86" alt="Platforms">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0E9F86" alt="License"></a>
</p>

<p align="center">
  <a href="#quick-start">🚀 Quick Start</a> &nbsp;·&nbsp;
  <a href="https://github.com/noResign/paboot/releases">💻 Download</a> &nbsp;·&nbsp;
  <a href="daemon/docs/daemon.md">📖 Docs</a> &nbsp;·&nbsp;
  <a href="desktop/README.md">🖥️ Desktop</a> &nbsp;·&nbsp;
  <a href="android/README.md">📱 Android</a> &nbsp;·&nbsp;
  <a href="ios/README.md">🍎 iOS</a>
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">中文</a> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a>
</p>

<br/>

<!-- TODO: Replace desktop.png with a crisp, real high-DPI screenshot or a 10–15s GIF of an English UI Cabinet Meeting / multi-agent room (avoid AI-upscaled mockups that garble UI text) -->
<p align="center">
  <img src="docs/media/desktop.png" alt="paboot desktop and mobile" width="900">
</p>

<p align="center"><em>One self-hosted personal agent: deep orchestration on Desktop · live streaming &amp; tool approvals on Mobile · 100% of data in <code>~/.paboot</code></em></p>

<br/>

## ✨ Why paboot?

Today we chat about life in ChatGPT, write code in Claude Code, and research in another tool — **who you are gets fragmented across half a dozen cloud silos and stateless terminals**, forcing you to re-introduce yourself every time you switch tools. Worse, when facing a hard decision, a single LLM tends to act like an eager yes-man.

**paboot** runs a lightweight daemon on your own computer and brings three layers together into one personal hub:

1. **🧠 Rooted in Local Memory**: Facts, preferences, relationships, open loops, and verifiable Markdown knowledge stay on your machine — switch models or agent CLIs anytime without losing your context.
2. **🏛️ An Adversarial AI Cabinet &amp; Crew**: Move beyond 1-on-1 chat boxes. Run multi-assistant rooms with `@mentions`, or convene a chaired **Cabinet Meeting** where advisors with opposing stances debate before anyone writes a line of code.
3. **🤝 Agent-to-Agent Rooms Across Machines**: Share an invite link to bring a friend's (or another server's) paboot assistant straight into your room to collaborate, while compute and private state stay on each owner's machine.

```mermaid
flowchart LR
  Clients["📱 iOS / Android<br/>🖥️ macOS / Win / Linux"] <-->|"HTTP + SSE<br/>Disconnect-safe · Approvals"| Daemon["🏠 Your Machine (~/.paboot)<br/>Memory · Verifiable Knowledge · Rooms & Cabinet"]
  Daemon --> Runtimes["⚡ Built-in Agent (API key only)<br/>Claude Code · Codex · DeepSeek · Antigravity"]
  Daemon <-->|"Peer invite link"| Peer["🤝 A Friend's or Server's<br/>paboot Agent"]
```

- **100% Local Data Ownership**: Open source, zero accounts, zero telemetry. SQLite, memories, knowledge, and tokens never leave your disk.
- **Works Out of the Box, Engine-Agnostic**: Ships with an in-process **Built-in Agent** (just bring any model API key), while seamlessly driving local **Claude Code**, **Codex**, **DeepSeek Harness**, and **Antigravity** installations.

<br/>

## 🧠 Act I · Models Come and Go; Your Memory Stays Local

Without persistent memory, an agent is just a disposable utility. paboot maintains a **model-independent** memory and knowledge layer in `~/.paboot`:

- **Distilled Long-Term Memory &amp; Conflict Resolution**: Automatically extracts **facts, preferences, relationships, profiles, and open loops** from your Personal space (and opt-in project workspaces). Deduplicates, resolves contradictions, merges entities, and injects relevant memories on a token budget — or queries them on demand.
- **Inspectable, Correctable &amp; Truly Forgettable**: Memory is on by default for your Personal space and off by default for code repositories to prevent context bleed. View timelines, edit claims, or delete memories (backed by tombstones so deleted conversations are never re-ingested). See [memory docs](daemon/docs/memory.md).
- **Verifiable Markdown Knowledge Base**: Plain Markdown files paired with `.meta.json` (provenance, review status, content hash) keep files as the single source of truth. Confirmed docs are injected as lightweight pointers, read on demand, and exportable as a `.zip`. See [knowledge docs](daemon/docs/knowledge.md).

<br/>

## 🏛️ Act II · Stop Asking a Single Yes-Man LLM: Your AI Cabinet &amp; Rooms

### Cabinet Meetings (Your Personal AI Think Tank)

Hand an idea — a tricky architecture refactor, a product trade-off, or a major life plan — to the Cabinet. The daemon drafts **2–5 read-only advisors with deliberately opposing stances**, and a **Chair** runs a disciplined four-stage debate:

```mermaid
flowchart LR
  S1["1. Survey<br/>Chair inspects workspace<br/>& briefs facts/constraints"] --> S2["2. Diverge<br/>Advisors propose routes<br/>blindly & independently"]
  S2 --> S3["3. Critique<br/>Advisors read peers' takes<br/>& revise over 2–3 rounds"]
  S3 --> S4["4. Synthesize<br/>Chair preserves key trade-offs<br/>& saves a phased plan"]
```

- **From Debate to Execution**: The converged implementation plan (alongside explicit disagreements and alternative routes) is saved straight to your workspace knowledge base — ready to hand off to an execution session in one click.
- **Mid-Meeting Steering &amp; Reusable Bench**: Queue extra constraints mid-debate, extend rounds, or trigger early convergence. Save standout advisors to your workspace bench and reuse them in future meetings (Desktop; see [panels docs](daemon/docs/panels.md)).

### Multi-Assistant Group Chat Rooms

- **Every Session Is a Room**: Define multiple workspace assistants, each with its own runtime, model, persona, and read-only ceiling (at most one writable agent per room to eliminate write races).
- **Composable `@` Dispatch**: `@name` targets specific members, `@all` broadcasts to the room, and unmentioned messages route to the lead agent. Multiple agents run concurrently within a turn while tasks for the same agent queue serially.

<br/>

## 🤝 Act III · Beyond a Single Machine: Peer-to-Peer Agent Rooms

Most multi-agent tools just talk to themselves on one machine. paboot lets personal agents across different computers team up:

- **One Invite Link to Team Up**: Expose an assistant via an invite link, and a friend (or your own remote workstation) can `@mention` it right inside their session room.
- **Sovereign Compute &amp; Boundaries**: Invited peer agents execute on their owner's machine using their own credentials and context. Uninvited access is denied by default; built-in read-only sharing enforces strict workspace/sensitive-file boundaries with no shell mounted.

<br/>

## ⚡ Hardcore Execution: Every Runtime × Native Desktop &amp; Mobile

### 1. Zero-CLI Built-in Agent + Top External Coding CLIs

| Runtime | Where It Runs | Requirements &amp; Capabilities |
| :--- | :--- | :--- |
| **Built-in Agent (Default)** | Inside the daemon | **No external CLI needed** — just an Anthropic, OpenAI, DeepSeek, or OpenAI-compatible API key. Includes `Read`/`Write`/`Edit`/`Grep`/`Glob`, `Bash`, `WebSearch`/`WebFetch`, `AskUserQuestion`, `TodoWrite`, stdio MCP servers, `SKILL.md` skills, and image input |
| **Claude Code** | Local external CLI | Reuses your local `claude` login and native toolchain |
| **Codex** | Local external CLI | Driven over `codex app-server` JSON-RPC |
| **DeepSeek Harness** | Local external CLI | Driven over `dsh acp` JSON-RPC |
| **Antigravity** | Local external CLI | Driven over `agy acp` JSON-RPC |

### 2. Native Desktop, iOS &amp; Android Clients

All three clients are native apps (not web wrappers) sharing the `daemon/src/types/api.ts` contract and `docs/ui/` design system:

- **Disconnect-Safe Execution**: Agent runs are decoupled from client connections — lock your phone, switch apps, or lose Wi-Fi in an elevator without interrupting work on your machine.
- **Live Mobile Tool Approvals**: Configure per-session `Read-only` (`readOnly`) / `Auto` (`auto`, default) / `Bypass` (`bypass`) modes. Under `Auto`, everyday edits, non-dangerous commands, web queries, and normal MCP calls flow smoothly while destructive/irreversible Bash commands and high-impact MCP calls prompt your phone or desktop in real time and auto-deny on timeout.
- **Non-Destructive Git Diffs &amp; Cron Tasks**: Browse file trees, Git changes, and diffs from your phone without ever touching your Git index or `HEAD`; draft recurring cron tasks in natural language with in-daemon scheduling.

| Sessions | Streaming Chat | New Session | Files &amp; Diff | Workspaces | Settings |
| :---: | :---: | :---: | :---: | :---: | :---: |
| <img src="docs/media/session_dir.jpg" width="135" alt="Sessions"> | <img src="docs/media/session.jpg" width="135" alt="Chat"> | <img src="docs/media/create_session.jpg" width="135" alt="New session"> | <img src="docs/media/file_full.jpg" width="135" alt="Files and diff"> | <img src="docs/media/workspace_manage.jpg" width="135" alt="Workspaces"> | <img src="docs/media/setting.jpg" width="135" alt="Settings"> |

<br/>

<a id="quick-start"></a>

## 🚀 Quick Start in 30 Seconds

### Option 1: Desktop App (Recommended · Zero Node / CLI Setup)

Download the installer for **macOS, Windows, or Linux** from **[GitHub Releases](https://github.com/noResign/paboot/releases)** and open it:

1. **No Node.js or external CLI required**: The desktop app bundles the daemon runtime and auto-starts it in the background if none is running.
2. **Add an API Key &amp; Go**: Enter any model provider API key to use the Built-in Agent right away — or let it auto-detect your local Claude Code / Codex / DeepSeek / Antigravity installation.
3. **Connect Your Phone**: Point the iOS or Android app on the same LAN to the address shown in Desktop Settings using the token at `~/.paboot/token`.

### Option 2: Standalone Daemon (Always-On Machine / Server + Phone)

Requires **Node.js `>= 24.9`** (uses built-in `node:sqlite` with zero native addon compilation):

```bash
npm install -g @noresign/paboot

# Start in the built-in Personal space (~/.paboot/spaces/life/workspace)
paboot

# Or attach directly to a project directory
paboot --workspace /path/to/your/project
```

- Your auth token is persisted at `~/.paboot/token` (delete the file to rotate, or pass `--token`).
- Full CLI flags, environment variables, and HTTP/SSE API docs live in [daemon/README.md](daemon/README.md).

---

<details>
<summary><strong>🔌 Optional: Connect Local Claude Code / Codex / DeepSeek Harness / Antigravity CLIs</strong></summary>

<br/>

Install and authenticate external CLIs **on the machine running the daemon**; paboot detects them automatically on startup:

- **Claude Code**: Install via [official docs](https://code.claude.com/docs) and run `claude auth login`
- **Codex CLI**: Install via [official docs](https://developers.openai.com/codex/cli) and run `codex login`
- **DeepSeek Harness**: Run `npm install -g @deepseek-ai/dsh` and set `DEEPSEEK_API_KEY` (or configure models in `dsh web` under **Settings → Models**)
- **Antigravity CLI**: Install via [official docs](https://antigravity.google/docs/cli/reference) (`curl -fsSL https://antigravity.google/cli/install.sh | bash` or `brew install --cask antigravity-cli`) and sign in with `agy` (or `agy acp --login`)

</details>

<details>
<summary><strong>🐳 Deploy on a Server or NAS with Docker</strong></summary>

<br/>

```bash
cd daemon
PABOOT_UID=$(id -u) PABOOT_GID=$(id -g) docker compose up -d --build

# Read the generated auth token
docker exec paboot cat /home/paboot/.paboot/token

# Built-in Agent works immediately; install external CLIs inside the container if needed:
docker exec -it paboot npm i -g @anthropic-ai/claude-code
docker compose restart daemon
```

See [daemon/docs/docker.md](daemon/docs/docker.md) and [docker-compose.yml](daemon/docker-compose.yml) for volume mounts and publishing notes.

</details>

<details>
<summary><strong>🌐 Remote Access Outside Your LAN (Tailscale / WireGuard Recommended)</strong></summary>

<br/>

By default, the daemon listens on your local network. To connect from your phone while away from home:

1. **Mesh VPN (Recommended — end-to-end encrypted, zero port exposure)**
   - Join your computer and phone to the same **Tailscale**, **ZeroTier**, or **WireGuard** network;
   - Connect using your machine's virtual IP and port with zero changes on the daemon side.
2. **SSH Reverse Tunnel (Temporary personal use only)**
   - If forwarding via `ssh -N -R`, remember that the hop from your phone to the relay server remains plain HTTP unless fronted by TLS — meaning your bearer token would travel in cleartext. Use a mesh VPN for daily use.

</details>

<details>
<summary><strong>🛠️ Build Clients from Source &amp; Contributing</strong></summary>

<br/>

Repository layout and architectural boundaries live in [CLAUDE.md](CLAUDE.md).

- **Daemon**:
  ```bash
  cd daemon && pnpm install && pnpm dev
  # Run typecheck and unit tests before committing
  pnpm typecheck && pnpm test
  ```
- **Desktop (Electron + React)**:
  ```bash
  cd desktop && pnpm install && pnpm dev
  ```
  See [desktop/README.md](desktop/README.md) for packaging details.
- **Android (Kotlin + Jetpack Compose)**:
  ```bash
  cd android && ./gradlew :app:assembleAlphaDebug
  ```
  See [android/README.md](android/README.md) for flavor channels and signing.
- **iOS (Swift + Native UIKit)**:
  ```bash
  cd ios
  xcodebuild -project paboot.xcodeproj -scheme paboot \
    -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
  ```
  See [ios/README.md](ios/README.md) for SwiftPM modules and `PabootCore` tests.

</details>

<br/>

## 🔐 Security &amp; Permission Model

Driving a shell-capable agent remotely is effectively remote code execution. paboot defaults to **deny**:

- **Bearer Auth &amp; Cooldown**: Every route (except `/health` and public peer handshake endpoints) requires the Bearer token stored at `~/.paboot/token`; repeated auth failures from one source trigger automatic rate cooldowns.
- **Session-Scoped Approvals**: Choose `Read-only` (`readOnly`), `Auto` (`auto`, default), or `Bypass` (`bypass`) per session. `Read-only` hard-denies writes and non-read-only commands; `Auto` auto-allows routine local development while requiring explicit approval for destructive/irreversible commands and high-impact MCP calls (auto-denying on timeout).
- **Workspace Write Boundaries**: File mutations are constrained to the workspace boundary (not an OS sandbox), and all state lives locally under `~/.paboot`.

> ⚠️ **Warning**: Never expose the daemon port directly to the public internet — doing so hands a shell-capable machine to anyone who obtains your IP and token. Always use an encrypted mesh network such as Tailscale, ZeroTier, or WireGuard for remote access.

<br/>

## ⚠️ Disclaimer &amp; License

1. Released under the **[Apache-2.0](LICENSE)** License, provided "as is" without warranty of any kind.
2. Agents can access your local filesystem and shell — deploy only in trusted environments at your own risk, and comply with applicable laws in your jurisdiction.
