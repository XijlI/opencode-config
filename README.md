# OpenCode Config

A fast local GUI for OpenCode v2 configuration. It edits OpenCode's native files directly — no shadow config store, no symlink-swapped profiles, no hosted backend.

Built for OpenCode **2.6.x** (v2 config format).

## Run

**Double-click `OpenCode Config.cmd`** in the repository folder. It starts the local server if needed, opens `http://127.0.0.1:4310` in your browser, and reuses an already-running instance. Keep the console window open while you use it (Ctrl+C to stop).

Or from a terminal:

```bash
cd C:\path\to\opencode-config
npm install
npm start
```

Open http://127.0.0.1:4310 (the server picks the next free port if 4310 is taken).

Requirements: Node 22+ and the `opencode` CLI on `PATH` (needed for profile activation/service restart and credential seeding, plus the "Verify with OpenCode" and "Draft skill" buttons and version badge).

## What it does

| Page | Writes to OpenCode config | Notes |
| --- | --- | --- |
| **Overview** | — | Shows the full config stack for the selected profile + project, overridden keys, and v1 keys that OpenCode v2 ignores. "Verify with OpenCode" runs `opencode --standalone debug config`. |
| **General** | `shell`, `default_agent`, `model`, `small_model`, `username`, `share`, `update`, `snapshots` | Writes v2 field names; empty fields remove the key. Theme/keybinds are in `cli.json`. |
| **Tools & permissions** | ordered `permissions` array | Per-tool Allow/Ask/Deny for built-in actions, plus a full ordered rule editor (last matching rule wins). |
| **MCP** | `mcp.servers.<name>` (+ `disabled`) | Add/edit/delete local or remote servers, toggle with `disabled`. |
| **Providers** | `providers.<id>` (`name`, `env`, `package`, `settings.baseURL`, `models`, `discovery`, `headers`, `body`) | Add/edit/delete custom OpenAI-compatible and gateway providers, or override catalog providers. Models are edited as rows (model ID, upstream `modelID`, display name, optional **Context limit** / **Output limit** in tokens written to each model's `limit.context` / `limit.output`, other `limit` keys such as `input` preserved); optional gateway discovery (`openai`, `openrouter`, `litellm`); credential delivery can use default runtime handling, `Authorization: Bearer {env:VAR}` headers, or a `?key=${VAR}` query parameter; credentials are env var names read by the server, never inline secrets. For Bearer/`?key=` modes the edit dialog can also save the key value to the server environment (`service.json`), and **Profiles → Server environment** edits all server env variables. |
| **Skills** | `{action: "skill", resource: id, effect: ...}` in `permissions`; `skills[]` external source entries; skill frontmatter for "Hidden from model" | Discovers skills from every OpenCode v2 location, validates frontmatter, toggles write real permission rules (for the model's skill tool; explicit `@id` mentions still load in OpenCode V2), and the "Hidden from model" switch edits `SKILL.md` frontmatter (`disable-model-invocation` / `metadata.opencode/autoinvoke`). Includes All/Enabled/Disabled access and All/Hidden/Visible model-visibility filters plus a search bar. The **External skill sources** card adds/removes `skills[]` entries from the active config — point OpenCode at an existing directory (e.g. a Hermes profile's `skills/`) or HTTP catalog without copying files, and see per-source status and discovered skill counts. "Draft skill" uses `opencode run --standalone` to generate a `SKILL.md` for review. |
| **Memory** | `AGENTS.md` (global config dir / project root) | Edits the Markdown instructions v2 actually loads, not the legacy `OPENCODE.md`. |
| **Agents** | `agents.<id>.disabled` or `disabled:` frontmatter | Lists config agents and Markdown agents; toggles real disabled state; edits Markdown agent files. |
| **Plugins** | `plugins` directives (`-id`, `id`, `*`, `prefix.*`) | Toggling appends/removes v2 disable directives. |
| **v2 CLI** | `cli.json` | Terminal theme, keybinds, terminal settings, TUI plugins. |
| **Raw config** | active `opencode.json(c)` | Comment/format-preserving GUI edits use `jsonc-parser`; raw editor saves exactly what you type. Atomic writes + automatic backups. |
| **Profiles** | isolated XDG roots; `env` block of the default `service.json` (Server environment); extra-server settings in `~/.config/opencode-config/servers.json` | See below. |

Every mutation checks a content revision (409 on external edits), writes atomically, and keeps the last 30 backups per profile in `~/.config/opencode-config/backups/<profile>/`.

## Config locations (OpenCode v2)

- Global: `~/.config/opencode/opencode.json` or `opencode.jsonc` (this tool prefers `opencode.jsonc` when creating).
- Project: `opencode.json(c)` in the project or its ancestors, then `.opencode/opencode.json(c)` (`.opencode` wins over direct files).
- System/managed: `/etc/opencode/opencode.json(c)`, `%ProgramData%\opencode\opencode.json(c)`, `/Library/Application Support/opencode/...` (highest precedence, read-only here).
- Separate v2 files in the config dir: `cli.json` (terminal settings), `tui.json` (legacy terminal config), `service.json`.
- Skills: `~/.config/opencode/skills`, `~/.claude/skills`, `~/.agents/skills`, project `.opencode/skills`, `.claude/skills`, `.agents/skills`, and local paths listed in config `skills[]` (managed on the Skills page under **External skill sources**; HTTP catalogs accepted too). Both `SKILL.md` directories and flat `*.md` files are supported.
- Memory: global `~/.config/opencode/AGENTS.md`, project `AGENTS.md` files (with `CLAUDE.md` fallback when `AGENTS.md` is absent).

## Profiles (with OpenCode Desktop)

- **default** uses your real OpenCode config and session data (`~/.config/opencode`, `~/.local/share/opencode`).
- **named profiles** live under `~/.config/opencode-config/profiles/<name>/` and get their own `config/opencode` and `data/opencode` (session database). Provider credentials stored in the profile currently being edited are copied into a new profile automatically via `opencode auth export` / `auth import --standalone` when possible (and activation seeds from the profile Desktop was using).

### Activating a profile

On the **Profiles** page (or the top-bar **Use for Desktop** button when editing another profile), click **Activate for OpenCode Desktop**. The app then:

1. Saves `XDG_CONFIG_HOME` and `XDG_DATA_HOME` for that profile in `~/.config/opencode/service.json` (the `env` block OpenCode's background service and Desktop read on start).
2. Stops the current OpenCode background service (`opencode service stop`).
3. Starts it again (`opencode service start`) with the selected profile's config and session database, and waits until `/api/info` answers.
4. OpenCode Desktop reconnects to the restarted local service automatically and loads the new profile's config. If its window still shows the old profile, reload the Desktop window (Ctrl+R) or use its **Reload Configuration** command.

Sessions are stored per profile, so **old sessions stay in the profile where they were created** and come back with their original config when you switch back. A newly created session uses the active profile. Switching profiles restarts the local OpenCode service, so avoid doing it in the middle of a running turn. The top-bar **Editing** selector only changes which profile this GUI shows; it does not affect OpenCode until you activate it.

### Server environment (provider API keys)

The **Server environment** card on the **Profiles** page edits the `env` block of `~/.config/opencode/service.json` — the environment the OpenCode background service inherits when it starts (Desktop and the GUI's profile activation both use it). Values are masked in the editor (tick **Show values** to reveal), stored as plain text in `service.json`, and never written into `opencode.jsonc`: provider configs only hold variable names such as `ACME_API_KEY`. Profile activation still manages `XDG_CONFIG_HOME` / `XDG_DATA_HOME`; those rows are shown read-only and preserved on save, along with the service password and any other fields in the file. The environment is shared by whichever profile the background service runs. After changing variables, restart the service (**Restart service** / **Activate for Desktop** on the Profiles page, or `opencode service restart`). Restarting OpenCode Desktop alone only reconnects its window to the existing background service and does not reload the environment; use **Restart service** on the active profile (or the CLI command) so the service process itself restarts. Alternatively, the provider edit dialog's optional **Value for VAR** field (Bearer / `?key=` deliveries) saves that one variable to the same `service.json` env block when you save the provider; leaving it empty keeps the current value. `/connect` in OpenCode remains the way to store credentials in OpenCode's own auth store instead of the environment.

The profile menu's CLI access command `ocp <profile> [args...]` calls the same activation endpoint (the GUI server must be running) and then launches `opencode` against the active profile service. Add the repository folder to `PATH` to use `ocp` anywhere.

For isolated CLI-only runs without touching the desktop service, `opencode --standalone` can be launched manually with `XDG_CONFIG_HOME=<profile>/config` and `XDG_DATA_HOME=<profile>/data`.

**Clawd on Desk integration:** Clawd registers its OpenCode plugin only in the `default` profile's config. When a named profile is created, activated, or started as an extra server, OpenCode Config copies the current Clawd `opencode-plugin-v2` entry from the default profile into that profile's `plugins` array (replacing stale generation paths and preserving other plugins/comments). This keeps the pet working after switching profiles and after Clawd updates its generation directory.

### Running a profile as an extra server (two profiles at once)

OpenCode Desktop's local server is one shared background service, so two Desktop windows on the local server both use the active profile. To use another profile alongside it, click **Run as server** on its card on the **Profiles** page:

1. The app starts a separate `opencode serve --hostname 127.0.0.1 --port <port>` for that profile, detached from this GUI, with the profile's `XDG_*` dirs and its own saved password. It does not edit `service.json` or restart the desktop service. To reach it from other devices on your LAN, tick **Listen on LAN (0.0.0.0)** on the profile card before starting (stop the server first to change it); the saved host is stored per profile and the password is still required. For a LAN-enabled profile, `opencode serve` stays on `127.0.0.1` and this GUI listens on `0.0.0.0:<port>`, proxying HTTP and WebSocket traffic to it.
2. The port is fixed in the range 4200–4299: it prefers a deterministic port per profile name and avoids other extra profile servers and busy ports. The port and password are stored in `~/.config/opencode-config/servers.json`, so stopping, restarting and reloading the GUI reuse the same address and password (Desktop's saved server keeps working).
3. Open the server address (`http://127.0.0.1:<port>`, or the LAN address shown when LAN listening is enabled) in your browser. The page asks for a pairing link by default; select **Use password** instead — the address is filled in automatically — paste the password, and connect. You are now in that profile's server, with its own sessions and config alongside the active Desktop profile. (You can also add the same address and password in OpenCode Desktop under **Settings → Servers → Add server**.)
4. When **Listen on LAN (0.0.0.0)** is enabled, the profile card lists the detected LAN addresses with per-adapter switches, just like Desktop sharing. Turn an adapter off (for example Radmin VPN, aTrust, or VMware) to block LAN access on that local address immediately and close existing connections on it; the choice is saved per profile in `servers.json`. The `127.0.0.1` address always stays available on this PC. Keep this GUI open while other devices connect to the profile's LAN address — closing the GUI stops the listener while the extra server keeps running on loopback; the listener is restored automatically the next time the GUI starts.
5. **Stop server** stops the process and closes its LAN listener (keeping its port/password and blocked-adapter settings for next time); deleting the profile also stops it and forgets its settings. A profile that is currently the local Desktop profile can't be run as an extra server — activate another profile for the local service first.

The extra server is a detached process: it survives closing this GUI or the Desktop app, but not a reboot; click **Run as server** again after a reboot. LAN access requires this GUI to be open because the GUI owns the `0.0.0.0` listener. It prefers the `opencode-cli.exe` bundled with OpenCode Desktop so its version matches Desktop (override with `OPENCODE_SERVER_BIN`), and provider credentials are seeded into the profile first if it hasn't been done yet. It also inherits the **Server environment** variables from `~/.config/opencode/service.json` (excluding the managed `XDG_*` keys, which are replaced by that profile's own roots).

### Sharing the active Desktop profile on LAN

The profile currently active in Desktop can't run as an extra server, so the **Profiles** page has a separate **Share active Desktop profile on LAN** switch:

1. Turn the switch on. OpenCode Config starts a reverse proxy on `0.0.0.0:4340–4349` (reusing its saved port from `~/.config/opencode-config/desktop-share.json`; the next free port in that range is used if it is busy) and forwards requests to Desktop's registered background service on `127.0.0.1`.
2. The card lists the detected LAN addresses, labelled by adapter type and name (Wi-Fi, Ethernet, VPN, Virtual, etc.), along with the active service password. Wi-Fi/Ethernet adapters are shown first. Each adapter has its own switch: turn one off to block LAN access on that address (for example, disable Radmin VPN, aTrust, or VMware adapters). Blocking is immediate and also closes existing connections on that local address; the setting is saved and preserved across restarts. The `127.0.0.1` address on this PC always stays available.
3. On another device, open an enabled LAN address, choose **Use password**, paste the password, and connect. Devices on the same VPN can also reach an enabled VPN adapter's address when the VPN allows peer traffic. The password is still enforced by OpenCode; the proxy does not bypass it.
4. The proxy follows whichever profile is active in Desktop, including after **Activate for Desktop**. Keep the OpenCode Config GUI open while sharing; the listener stops when the GUI closes and is restarted automatically the next time the GUI starts if it was left enabled.
5. Allow TCP port `4340–4349` (or the saved port shown) through your firewall for other devices to connect. Traffic is plain HTTP on your LAN, so use this only on networks you trust.

## Security

- The GUI binds `127.0.0.1` only. Server environment values edited on the Profiles page are kept in `~/.config/opencode/service.json` as plain text (as OpenCode expects), are displayed masked in the editor, and are returned only by the local API; the GUI never writes provider secrets into `opencode.jsonc`. Extra profile servers default to `127.0.0.1`; **Listen on LAN (0.0.0.0)** explicitly opts a profile's server into LAN access: `opencode serve` itself stays bound to loopback on an internal port, while the GUI runs the `0.0.0.0` listener and proxies to it, and its password is still required. Each detected adapter address can be individually blocked from the profile card (blocked addresses are dropped at connection time and existing connections on them are closed). The **Share active Desktop profile on LAN** switch explicitly opts a reverse proxy to the active Desktop service into listening on `0.0.0.0`; it forwards only to the loopback-only Desktop service, the password is still required, and each detected adapter address can be individually blocked from the Profiles page (blocked addresses are dropped at connection time). Allow the chosen port through your firewall if other devices cannot connect.
- Mutating API calls reject non-localhost `Origin` headers.
- Static file serving prevents path traversal.
- No telemetry, no remote calls except when you explicitly click a button that runs the local `opencode` CLI.

## Tests

```bash
npm test
```

Covers JSONC-preserving edits and revisions, permission rule evaluation, skill discovery precedence, profile seeding/cloning, MCP/providers/agents/plugins/memory/CLI behavior, effective config precedence and legacy warnings, and the HTTP API including origin checks.

## License

[MIT](LICENSE) © 2026 XijlI

## Project layout

```
server.mjs             local HTTP server + JSON API + static hosting
src/
  jsonc.mjs            comment-preserving JSONC read/edit
  paths.mjs            OpenCode paths + profile XDG roots
  profiles.mjs         create/clone/delete/list profiles
  clawd.mjs            sync Clawd on Desk's OpenCode plugin across profiles
  config.mjs           active config read/write, edits, backups
  permissions.mjs      v2 ordered permission evaluation
  skills.mjs           skill discovery + CRUD
  frontmatter.mjs      Markdown frontmatter parsing/editing
  cmdline.mjs          Windows .cmd argument escaping (ocp fallback)
  mcp.mjs              native MCP server config ops
  providers.mjs        custom provider validation, reading and config ops
  plugins.mjs          v2 plugin directives
  agents.mjs           config + Markdown agents
  memory.mjs           AGENTS.md editing and discovery
  cli-config.mjs       cli.json
  effective.mjs        config stack merge + warnings
  opencode.mjs         version, verify, skill drafting via CLI
  profile-servers.mjs  extra profile servers (opencode serve), LAN binding and per-adapter blocking
  lan-proxy.mjs        shared HTTP/WebSocket proxy with per-local-address blocking
  desktop-share.mjs    LAN reverse proxy for the active Desktop service
  desktop.mjs          Desktop service detection + profile activation
public/                zero-build vanilla JS/CSS UI (provider-auth.js: Bearer / ?key= helpers)
bin/ocp.mjs            profile launcher
ocp.cmd / ocp          launcher wrappers
test/                  node:test suites
```
