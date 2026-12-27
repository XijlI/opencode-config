# OpenCode Config

A fast local GUI for OpenCode v2 configuration (built for OpenCode **2.6.x**). It edits OpenCode's native files directly — no shadow config store, no symlink-swapped profiles, no hosted backend.

## Run

**Double-click `OpenCode Config.cmd`**. It starts the local server if needed, opens `http://127.0.0.1:4310`, and reuses an already-running instance. Keep the console window open (Ctrl+C to stop).

Or from a terminal:

```bash
cd C:\path\to\opencode-config
npm install
npm start
```

The server picks the next free port if 4310 is taken.

Requirements: Node 22+ and the `opencode` CLI on `PATH` (needed for profile activation/service restart, credential seeding, "Verify with OpenCode", "Draft skill", and the version badge).

## Features

| Page | Writes to OpenCode config | Notes |
| --- | --- | --- |
| **Overview** | — | Full config stack for the selected profile + project, overridden keys, and v1 keys ignored by v2. "Verify with OpenCode" runs `opencode --standalone debug config`. |
| **General** | `shell`, `default_agent`, `model`, `small_model`, `username`, `share`, `update`, `snapshots` | v2 field names; empty fields remove the key. Theme/keybinds live in `cli.json`. |
| **Tools & permissions** | ordered `permissions` array | Per-tool Allow/Ask/Deny plus an ordered rule editor (last match wins). |
| **MCP** | `mcp.servers.<name>` (+ `disabled`) | Add/edit/delete local or remote servers, toggle with `disabled`. |
| **Providers** | `providers.<id>` (`name`, `env`, `package`, `settings.baseURL`, `models`, `discovery`, `headers`, `body`) | Custom OpenAI-compatible/gateway providers or catalog overrides. Models are edited as rows (ID, upstream `modelID`, display name, optional **Context/Output limit** → `limit.context`/`limit.output`, other `limit` keys preserved); optional discovery (`openai`, `openrouter`, `litellm`); credentials via runtime defaults, `Authorization: Bearer {env:VAR}`, or `?key=${VAR}` (var names only, never inline secrets). Can save the key value to the server environment (`service.json`). |
| **Skills** | `{action: "skill", resource: id, effect: ...}` in `permissions`; `skills[]`; `SKILL.md` frontmatter | Discovers skills from all v2 locations, validates frontmatter, toggles real permission rules, and edits "Hidden from model" frontmatter (`disable-model-invocation` / `metadata.opencode/autoinvoke`). Filters: access (All/Enabled/Disabled), visibility (All/Hidden/Visible), search. **External skill sources** manages `skills[]` entries (local dirs or HTTP catalogs). "Draft skill" generates a `SKILL.md` via `opencode run --standalone`. |
| **Memory** | `AGENTS.md` (global/project) | Edits the Markdown v2 actually loads, not legacy `OPENCODE.md`. |
| **Agents** | `agents.<id>.disabled` or `disabled:` frontmatter | Lists config + Markdown agents, toggles disabled state, edits Markdown agent files. |
| **Plugins** | `plugins` directives (`-id`, `id`, `*`, `prefix.*`) | Toggling appends/removes v2 disable directives. |
| **v2 CLI** | `cli.json` | Terminal theme, keybinds, settings, TUI plugins. |
| **Raw config** | active `opencode.json(c)` | GUI edits preserve comments/format via `jsonc-parser`; raw editor saves exactly what you type. |
| **Profiles** | isolated XDG roots; `env` of `service.json`; `~/.config/opencode-config/servers.json` | See below. |

Every mutation checks a content revision (409 on external edits), writes atomically, and keeps the last 30 backups per profile in `~/.config/opencode-config/backups/<profile>/`.

## Config locations (OpenCode v2)

- Global: `~/.config/opencode/opencode.json(c)` (prefers `.jsonc` when creating).
- Project: `opencode.json(c)` in the project or ancestors, then `.opencode/opencode.json(c)` (`.opencode` wins).
- System: `/etc/opencode/...`, `%ProgramData%\opencode\...`, `/Library/Application Support/opencode/...` (highest precedence, read-only here).
- Separate files: `cli.json`, `tui.json` (legacy), `service.json`.
- Skills: `~/.config/opencode/skills`, `~/.claude/skills`, `~/.agents/skills`, project `.opencode/skills`, `.claude/skills`, `.agents/skills`, and config `skills[]` paths/catalogs. Supports `SKILL.md` dirs and flat `*.md`.
- Memory: global `~/.config/opencode/AGENTS.md`, project `AGENTS.md` (`CLAUDE.md` fallback).

## Profiles (with OpenCode Desktop)

- **default** uses your real config and session data (`~/.config/opencode`, `~/.local/share/opencode`).
- **named profiles** live in `~/.config/opencode-config/profiles/<name>/` with their own `config/opencode` and `data/opencode`. Credentials are copied from the profile being edited via `opencode auth export` / `auth import --standalone` when possible.

### Activating a profile

Click **Activate for OpenCode Desktop** (or the top-bar **Use for Desktop** button). The app:

1. Saves `XDG_CONFIG_HOME` and `XDG_DATA_HOME` for the profile in `~/.config/opencode/service.json`.
2. Stops the background service (`opencode service stop`).
3. Starts it with the profile's config/session DB and waits for `/api/info`.
4. Desktop reconnects automatically; if it still shows the old profile, reload (Ctrl+R) or use **Reload Configuration**.

Sessions stay in the profile where they were created. Switching restarts the local service, so avoid it mid-turn. The top-bar **Editing** selector only changes which profile the GUI shows.

### Server environment (provider API keys)

The **Server environment** card on **Profiles** edits the `env` block of `~/.config/opencode/service.json`, inherited by the background service. Values are masked (**Show values** reveals), stored as plain text in `service.json`, never in `opencode.jsonc`. Activation-managed `XDG_*` rows are read-only and preserved, along with the service password and other fields. After changes, restart the service (**Restart service**, **Activate for Desktop**, or `opencode service restart`); restarting Desktop alone only reconnects to the existing service. Provider dialogs can save a variable to the same `env` block (leave empty to keep current). `/connect` remains the way to use OpenCode's own auth store.

`ocp <profile> [args...]` calls the activation endpoint (GUI server must be running) and launches `opencode` against the active profile. Add the repo folder to `PATH` to use `ocp` anywhere. For CLI-only runs: `opencode --standalone` with `XDG_CONFIG_HOME=<profile>/config` and `XDG_DATA_HOME=<profile>/data`.

**Clawd on Desk:** when a named profile is created, activated, or started as an extra server, the current Clawd `opencode-plugin-v2` entry from the default profile is copied into its `plugins` array (replacing stale paths, preserving other plugins/comments).

### Extra profile servers (two profiles at once)

Desktop's local server is one shared service, so **Run as server** on a profile card starts `opencode serve --hostname 127.0.0.1 --port <port>` detached from the GUI:

1. Uses the profile's `XDG_*` dirs and saved password; does not touch `service.json` or the desktop service. Tick **Listen on LAN (0.0.0.0)** before starting (stop server to change it) to expose it on the LAN; `opencode serve` stays on loopback and the GUI listens on `0.0.0.0:<port>`, proxying HTTP/WebSocket.
2. Port is fixed in 4200–4299 (deterministic per profile name, avoiding busy/used ports); port and password persist in `~/.config/opencode-config/servers.json`.
3. Open the address in a browser: choose **Use password**, paste it, connect (also works in Desktop via **Settings → Servers → Add server**).
4. LAN-enabled cards list detected addresses with per-adapter switches (e.g. block Radmin VPN, aTrust, VMware); blocking is immediate and closes existing connections. `127.0.0.1` always works. Keep the GUI open for LAN access; the listener restores automatically on next launch.
5. **Stop server** stops it and its listener but keeps settings; deleting the profile forgets settings. The currently active Desktop profile can't run as an extra server.

The extra server survives closing the GUI/Desktop but not a reboot. It prefers Desktop's bundled `opencode-cli.exe` (override with `OPENCODE_SERVER_BIN`), seeds credentials if needed, and inherits **Server environment** variables (excluding managed `XDG_*` keys).

### Sharing the active Desktop profile on LAN

The **Share active Desktop profile on LAN** switch starts a reverse proxy on `0.0.0.0:4340–4349` (port saved in `~/.config/opencode-config/desktop-share.json`) forwarding to Desktop's loopback service:

- The card lists LAN addresses by adapter type/name (Wi-Fi/Ethernet first), the active password, and a per-adapter block switch (immediate, persisted). `127.0.0.1` always stays available.
- Other devices connect with **Use password**; the password is still enforced by OpenCode.
- The proxy follows the active profile. Keep the GUI open; the listener restarts automatically if left enabled.
- Allow TCP `4340–4349` (or the saved port) through your firewall. Traffic is plain HTTP — use only on trusted networks.

## Security

- The GUI binds `127.0.0.1` only. Server env values stay plain text in `service.json`, are masked in the editor, and are only returned by the local API; provider secrets are never written to `opencode.jsonc`. Extra servers and the Desktop share proxy default to loopback; LAN opt-in listeners proxy to loopback and still require the password, with per-adapter blocking (existing connections closed).
- Mutating API calls reject non-localhost `Origin` headers.
- Static file serving prevents path traversal.
- No telemetry; the only remote calls happen when you click a button that runs the local `opencode` CLI.

## Tests

```bash
npm test
```

Covers JSONC-preserving edits/revisions, permission rules, skill discovery, profile seeding/cloning, MCP/providers/agents/plugins/memory/CLI behavior, config precedence/legacy warnings, and the HTTP API including origin checks.

## Project layout

```
server.mjs             local HTTP server + JSON API + static hosting
src/                   jsonc, paths, profiles, clawd, config, permissions, skills,
                       frontmatter, cmdline, mcp, providers, plugins, agents, memory,
                       cli-config, effective, opencode, profile-servers, lan-proxy,
                       desktop-share, desktop
public/                zero-build vanilla JS/CSS UI
bin/ocp.mjs            profile launcher (ocp.cmd / ocp wrappers)
test/                  node:test suites
```

## License

[MIT](LICENSE) © 2026 XijlI
