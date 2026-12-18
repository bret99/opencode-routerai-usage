<div align="center">

# 💳 routerai-usage

**Live RouterAI balance and token usage for the OpenCode v2 terminal UI and OpenCode Desktop.**

[![OpenCode v2](https://img.shields.io/badge/OpenCode-v2.x-1f6feb.svg)](https://opencode.ai/docs/build/plugins)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-SolidJS-3178c6.svg)](https://www.typescriptlang.org/)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-lightgrey.svg)](#-requirements)

`routerai ⇡ 162 ⇣ 23 ⇄ 5.6k · ctx 1% · ₽ 563.04 · −0.0065`

</div>

---

`routerai-usage` is a plugin for **OpenCode v2** that shows how much the current
session is costing and how much credit is left on your RouterAI account — in the
terminal, in the desktop app, or both.

- `routerai` — the provider whose balance is displayed
- `⇡` — uncached input tokens of the session
- `⇣` — output tokens (including reasoning)
- `⇄` — cache reads (hidden when zero)
- `ctx` — context window fill based on the last assistant message
- `₽` — balance from `GET /api/v1/credits` (green; red on error)
- `−` — how much this session has spent, derived from balance deltas

Because RouterAI reports exact request costs, the plugin can show real money
spent instead of an estimate — see [How it works](#-how-it-works).

---

## ✨ Features

- **Two interfaces, one source of truth.** The terminal and the desktop app read
  the same snapshot through the plugin's own RPC, so balance, spend and tokens
  always agree.
- **Live balance** polled from the RouterAI `credits` endpoint, fast while a
  session is running, slow when idle.
- **Real spend**, not a guess: charges are measured as balance deltas and
  attributed to the session that was actually executing.
- **Token breakdown** per session: input, output, reasoning, cache read and
  cache write.
- **Context gauge** with colour thresholds at 60 % and 85 % of the model's
  context window.
- **Details dialog** at `/balance` with monthly and lifetime usage from
  `/api/v1/key`.
- **Composer pill** in the desktop app that opens the same details on click.
- **Zero configuration** for the common case: the plugin finds the provider and
  API key in your existing `opencode.jsonc`.
- **The API key never leaves the server**: the desktop window only receives
  numbers, never credentials.
- **Graceful failure**: a missing key or a network error becomes a red label,
  never a broken UI.

---

## 📋 Requirements

| Requirement | Notes |
| :--- | :--- |
| [OpenCode v2](https://opencode.ai/docs/) | `opencode --version` must report `2.x` |
| [RouterAI](https://routerai.ru/) account | Any provider whose `baseURL` points at `routerai.ru` works too |
| RouterAI API key | Via `ROUTERAI_API_KEY` or the provider config |
| Terminal with Unicode | For `⇡ ⇣ ⇄ ₽` glyphs (any modern terminal works) |

No part needs a build step: OpenCode reads the `.ts`/`.tsx` server and terminal
entrypoints directly and provides `@opencode/plugin`, `solid-js` and the OpenTUI
runtime itself.

The desktop part is a Psychoscript plugin (`gui/plugin.toml` + CommonJS
`gui/init.js`), which OpenCode Desktop (Rune, 2.6+) loads directly, so **no npm
install and no bundler are needed** for normal use. The older
`dist/gui-experimental.cjs` Electron bundle is no longer loaded by OpenCode
2.6.3+ — see [Development](#-development).

---

## 🚀 Quick Start

### 1. Install the plugin

```bash
git clone https://github.com/bret99/opencode-routerai-usage.git \
  ~/.config/opencode/plugins/routerai-usage
```

If you use `XDG_CONFIG_HOME`, the target is
`$XDG_CONFIG_HOME/opencode/plugins/routerai-usage` instead.

Verify the layout:

```bash
ls ~/.config/opencode/plugins/routerai-usage
# README.md  LICENSE  server.ts  rpc.ts  tui.tsx  gui  ...
```

That is all the installation there is: OpenCode discovers plugin directories
under `~/.config/opencode/plugins/` on its own, and one directory carries all
three parts — server, terminal UI and desktop UI.

> **Upgrading from the TUI-only version**
> The old release was registered in `cli.json`. That entry is no longer needed
> and can be removed: the terminal part now ships with the server part of the
> same package, so OpenCode loads it automatically.
>
> ```json title="~/.config/opencode/cli.json"
> {
>   "$schema": "https://opencode.ai/v2/cli.json"
> }
> ```
>
> Keeping both may register the terminal widget twice.

### 2. Add the RouterAI provider

Copy the `providers` block from
[`opencode.example.jsonc`](opencode.example.jsonc) into
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "model": "routerai/deepseek/deepseek-v4.1-flash-1017",
  "providers": {
    "routerai": {
      "name": "RouterAI",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "https://routerai.ru/api/v1",
        "apiKey": "{env:ROUTERAI_API_KEY}"
      },
      "models": {
        "deepseek/deepseek-v4.1-flash-1017": {
          "name": "DeepSeek V4.1 Flash 1017",
          "capabilities": {
            "tools": true,
            "input": ["text", "image"],
            "output": ["text"]
          },
          "limit": {
            "context": 1048576
          }
        }
      }
    }
  }
}
```

### 3. Export your API key

```bash
echo 'export ROUTERAI_API_KEY="sk-..."' >> ~/.bashrc   # or ~/.zshrc
source ~/.bashrc
```

The plugin resolves credentials in this order:

1. the `ROUTERAI_API_KEY` environment variable;
2. the `routerai` provider in `opencode.jsonc` — or any provider whose
   `baseURL` matches `routerai.(ru|com)` — reading `settings.apiKey` or
   `options.apiKey`.

Keeping the key in the environment is the recommended setup: the plugin reads
provider settings through the API, so an unexpanded `{env:...}` placeholder can
come back literally and produce a `401`.

The key is read by the **server** part only. The desktop window receives
balances and token counts over RPC, never the key.

### 4. Start OpenCode

```bash
opencode --version   # 2.x
opencode             # terminal
```

or launch **OpenCode Desktop**. Either one works on its own; you do not need one
to run the other.

---

## 🖥️ Terminal UI

| Action | Result |
| :--- | :--- |
| *(automatic)* | Footer line with balance, tokens and spend |
| `/balance` (aliases `/routerai`, `/credits`) | Details dialog |
| `ctrl+p` → **RouterAI: refresh balance** | Forced refresh plus a toast |
| Send a prompt | Token counters and `−₽` update after the turn |

The details dialog shows the API origin, current balance, monthly and lifetime
usage from `/api/v1/key`, the last observed charge, spend for this session and
since the TUI started, plus the full token breakdown and the context gauge.

---

## 🪟 Desktop

The desktop app gets the same numbers through four contributions:

| Where | What |
| :--- | :--- |
| **Pill above the composer** | `₽ 326.14 · −0.12 · ctx 3%`; click for details and **Refresh** |
| **Side panel** | A **RouterAI** tab, from the panel **+** menu |
| **Command palette** | *RouterAI: balance and usage*, *RouterAI: refresh balance* |
| **Slash commands** | `/routerai` (details), `/balance` (refresh) |
| **Settings** | **Settings → Extensions → Plugins → RouterAI**: provider, balance, pill toggles, refresh |

The pill shows the balance first, then this session's spend (if enabled) and the
context fill (if enabled). Both extras can be switched off in the plugin
settings and are stored per user, not per session.

**Settings → Extensions → Plugins** lists the plugin with a switch that turns
only its desktop UI off. Reload recovers it after a failure.

> **First launch after cloning or upgrading to 0.3.0**
> If the desktop app was already running when you installed the plugin, restart
> the background service once so it notices the new `./gui-experimental`
> manifest:
>
> ```bash
> opencode service restart
> ```
>
> Then reload the plugin in **Settings → Extensions → Plugins** (or restart
> OpenCode Desktop). On first run Desktop asks to enable the plugin and lists
> the `server-write` capability it needs to call its own server RPC. Later edits
> under `gui/` are picked up on reload; changed files ask for confirmation
> again.

---

## ⚙️ Configuration

All options are optional. They can be set in the plugin entry, which works both
for the TUI and the desktop part:

```json
{
  "plugins": [
    {
      "package": "./plugins/routerai-usage",
      "options": {
        "provider": "routerai",
        "pollMs": 5000,
        "pollIdleMs": 60000
      }
    }
  ]
}
```

| Option | Default | Description |
| :--- | :--- | :--- |
| `provider` | auto-detected | Provider id, when RouterAI is not named `routerai` |
| `baseURL` | provider `settings.baseURL` | API origin, when the provider points elsewhere |
| `pollMs` | `5000` | Balance polling period while a session is executing |
| `pollIdleMs` | `60000` | Balance polling period while idle |

The terminal-only options live in the same entry, but the widget is discovered
automatically, so set them by adding it to `plugins` with the options object:

| Option | Default | Description |
| :--- | :--- | :--- |
| `placement` | `"footer"` | `"footer"` appends to the composer footer; `"app"` renders a separate line under the composer |
| `showSpend` | `true` | Show `−₽` spend for the current session |
| `showContext` | `true` | Show the `ctx` percentage |
| `sidebar` | `false` | Duplicate the line in the sidebar |

In the desktop app, the pill's spend and context extras are toggles on the
plugin's settings page.

The balance is also refreshed right after a turn finishes
(`session.execution.succeeded` / `failed`, `session.usage.updated`) with a
1.2–2.5 s delay, because RouterAI settles the charge a moment after the
response.

---

## 🔍 How it works

RouterAI returns the exact request cost in `usage.cost` of
`/chat/completions`, and in `data.total_cost` of
`GET /api/v1/generation?id=…` (the id comes from the `X-Generation-Id`
response header). Charges match the balance down to the last digit.

OpenCode does not persist those values. With no `cost` configured for the
model, `session.cost` and `message.cost` are always `0`, and
`session.usage.updated` carries tokens only. So the plugin measures **actual
charges as balance deltas**:

1. Poll `GET /api/v1/credits`.
2. When the balance drops, add the delta to the session that was running.
3. If no session is running, attribute the delta to the last active session
   for a 20 s grace window — RouterAI bills slightly after the response.

Splitting the plugin into parts is what makes the two interfaces agree:

```text
            ┌──────────────────────────────────────┐
            │  server.ts  (OpenCode server)        │
            │  · owns the API key                  │
            │  · polls /credits and /key           │
            │  · tracks spend per session          │
            └───────────────┬──────────────────────┘
                            │ RPC `routerai-usage`
                            │ snapshot · refresh · event `updated`
              ┌─────────────┴─────────────┐
              │                           │
      ┌───────▼────────┐         ┌────────▼─────────┐
      │  tui.tsx       │         │  gui/init.js     │
      │  footer line,  │         │  pill, panel,    │
      │  /balance      │         │  palette, settings│
      └────────────────┘         └──────────────────┘
```

Data sources:

| Endpoint | Used for |
| :--- | :--- |
| `GET /api/v1/credits` | Current balance, spend deltas |
| `GET /api/v1/key` | Monthly and lifetime usage, key name |
| `session` / `message` data | Tokens per category, model context limit |

Side effect worth knowing: charges made from *other* clients (the RouterAI web
chat, another terminal) are included in "since the last poll" but never
attributed to a session unless one was executing at that moment.

---

## 🧩 Project layout

```text
opencode-routerai-usage/
├── README.md                # this file
├── LICENSE                  # MIT
├── package.json             # parts and their entrypoints
├── server.ts                # server part: RouterAI calls, balance tracker
├── rpc.ts                   # the RPC contract shared by the clients
├── tui.tsx                  # terminal UI: footer line, dialog, commands
├── gui/
│   ├── plugin.toml          # desktop plugin manifest (Psychoscript / Rune)
│   ├── init.js              # desktop UI: pill, panel, dialog, settings
│   ├── locales/             # en.json, ru.json
│   └── icons/routerai.svg   # plugin icon
├── tsconfig.json            # types for server and rpc
├── tsconfig.tui.json        # types for the terminal part
├── opencode.example.jsonc   # RouterAI provider snippet
└── cli.example.json         # empty cli.json (see the upgrade note)
```

The package exposes its parts through `exports`:

| Export | Part |
| :--- | :--- |
| `.` | `server.ts` |
| `./tui` | `tui.tsx` |
| `./rpc` | `rpc.ts` |
| `./gui-experimental` | `gui/plugin.toml` |

OpenCode loads each part on its own: the server and terminal parts from source,
the desktop part as a Psychoscript folder. That is why the terminal widget keeps
working when the CLI is attached to a remote server, while the desktop part only
runs in the app's own server.

The desktop part declares `capabilities = ["server-write"]` in `gui/plugin.toml`,
which lets it call the server RPC (`routerai-usage` `snapshot`/`refresh`) and
subscribe to its `updated` event. It holds no API key and makes no RouterAI
requests itself.

---

## 🛠️ Development

```bash
git clone https://github.com/bret99/opencode-routerai-usage.git
cd opencode-routerai-usage
npm install

npm run typecheck   # server, rpc and TUI types
```

The desktop part is plain CommonJS JavaScript (`gui/init.js`) loaded directly by
OpenCode Desktop — there is nothing to compile. A syntax check is enough:

```bash
node --check gui/init.js
```

To develop against a live OpenCode, link the checkout into your config:

```bash
ln -s "$PWD" ~/.config/opencode/plugins/routerai-usage
```

The server and terminal parts reload on save with `/reload`; the desktop part
reloads from **Settings → Extensions → Plugins** (or with
`opencode-desktop --plugin-hot` while editing), and saving a file under `gui/`
asks to re-enable the plugin because its revision changed.

---

## 🩺 Troubleshooting

**No line in the footer**

- Check that the directory is at `~/.config/opencode/plugins/routerai-usage`.
- Inspect the log:

  ```bash
  grep -i "routerai" ~/.local/share/opencode/log/opencode.log | tail -5
  ```

**Nothing appears in the desktop app**

- **Settings → Extensions → Plugins** should list `routerai-usage` with its
  switch on.
- Restart the service once after a fresh install:

  ```bash
  opencode service restart
  ```

**`API key not found` or `unauthorized (401)`**

- `echo $ROUTERAI_API_KEY` must be non-empty in the environment that launched
  OpenCode.
- A key belonging to another account will be rejected.
- Restart the service after changing the key or the provider block.

**Balance does not move**

- Idle polling is once a minute by default. Force a refresh with `ctrl+p` →
  *RouterAI: refresh balance*, the pill's **Refresh** button, or `/balance`.

**Footer line looks garbled**

- Use `"placement": "app"` to render the line below the composer instead of
  inside the footer, where other status items compete for width.

**After editing `tui.tsx` or `server.ts`**

```bash
/reload              # inside the TUI
opencode service restart   # if the change is not picked up
```

---

## 🤝 Contributing

Issues and pull requests are welcome. Please keep the terminal and server parts
dependency-free (only OpenCode-provided imports), and test the change in a real
session before opening a PR.

Never commit an API key. The examples use `{env:ROUTERAI_API_KEY}` on purpose.

---

## 💎 Support the Project

If this tool saves you money or time, you can support further development.

### Crypto Wallets

| Asset | Network | Address |
| :--- | :--- | :--- |
| **BTC** | Bitcoin | `bc1qjwl80sv06xj2yhumn6k6xemchryem923wwts5x` |
| **USDT / ETH** | Ethereum (ERC20) | `0xc01b996c7b08ccfad463f27e54f1e74e6ac6f9ff` |
| **USDT / SOL** | Solana | `D7a5CdLaDwkKehnH82y6VJEF3hADWuupuhWCXecHvEnt` |
| **TON** | TON Network | `UQBhPLwdFiJdh6sZ96sZfxrxD9Lu6NFtaUecWeoHSM-EPc0P` |
| **LTC** | Litecoin | `ltc1qkm58ks5kuc64rjwd74sfalc5xsn7h6sr4vt45w` |
| **SOL** | Solana | `D7a5CdLaDwkKehnH82y6VJEF3hADWuupuhWCXecHvEnt` |

---

## 📜 License

This project is licensed under the MIT License — see the
[LICENSE](LICENSE) file for details.

---

<div align="center">

Made for [OpenCode](https://opencode.ai) desktop and terminal users.

</div>
