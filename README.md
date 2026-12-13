# Orca Mission Control

A right-sidebar panel that shows, live, what every bot chat and every agent chat in Orca is doing.

| Default | Comfortable | Close confirm |
| --- | --- | --- |
| ![Default](docs/panel-default.png) | ![Comfortable](docs/panel-comfortable.png) | ![Close](docs/panel-close-confirm.png) |

## Install (local)

```sh
cd orca-mission-control
orca plugin dev load .            # prints a fingerprint
orca plugin dev load . --approve <fingerprint>
orca plugin open local.mission-control
```

Orca reloads it when files change. `orca plugin dev unload .` removes it.

## What it shows

- **Bots:** one row per bot. A bot with one open chat is one line (bot, chat, status). A bot with 2+ open chats is an accordion with a header like `3 chats · 1 working · 1 needs you`.
- **More:** each bot's 5 most recent chats that are not open, to reopen them (`+N` on one-line bots, `More · N recent` inside an accordion).
- **Agents:** every open agent chat and terminal agent outside bot homes, grouped by project. A worker a bot started is tagged `via <bot>`.
- **Status chips** (Working, Needs you, Done, Idle, Failed) with counts. Click to filter; several can be on at once.
- **Header buttons:** grouped or flat list, compact (one line per bot and project), collapse/expand all, settings.
- **Density** (⚙ or `D`): Compact, Default, or Comfortable. Comfortable shows one card per bot and project in the grouped view, each with the bot's picture.
- **Close** (`×` on hover, or `X`): closes a terminal agent after you confirm in the panel. Chats can't be closed from a plugin (see Limits).
- **Row fields** (⚙): title and status are always shown. The optional ones are updated at (on by default), model (the real LLM, such as `claude-opus-5-5`), token usage, last reply, and project/workspace.
- **Click a row** to open that chat (bot chats open in the bot's tab bar, agents open their workspace).
- **Keys:** `N` / `Shift+N` next/previous chat that needs you, `J`/`K` or arrows to move, `Enter` to open or fold, `←`/`→` to fold, `1`–`5` toggle a status filter, `Esc` clears filters, `C` compact, `D` cycles density, `G` grouped/flat, `X` closes a terminal agent, `R` refresh.
- Follows Orca's light/dark theme through its `--orca-*` colors.

## How status is decided

Where the data comes from:

| Need | Source |
| --- | --- |
| Bots, their chats (title, last activity, last reply, closed) | `orca bot list`, `orca bot chats --bot <name> --all` |
| Which chats are open, and each one's live state | `orca agent list`: one row per open pane, with the chat's Orca session id and `working` / `blocked` / `waiting` / `done` |
| Workers a chat started | `orca orchestration worker-list` plus `dispatch-show` (`creator_orca_session_id` = the chat) |
| Items waiting on you | `orca bot item list --status needs_you` |
| Projects, workspace names, unread | host API `workspace.list` |
| Token counts | host API `agent.listSessions` (only read when the field is on) |
| Model | the session's Claude Code transcript (`~/.claude/projects/*/<session>.jsonl`, last 256 KB, last `"model"`), else the worker record (`claude/claude-opus-5-5`); only read when the field is on |
| Bot pictures | `~/.orca/bots/<bot>/bot.json`: `upload:` uses that folder's `avatar.png` (shrunk with `sips`); `mascot:<id>` uses Orca's own mascot render from the app bundle, on the bot's color |
| Closing a terminal agent | `orca terminal list` (handle by `tabId:leafId` = the agent's pane key), then `orca terminal close --terminal <handle>` |
| Live changes | host event `agent.status.changed`, plus a 3-second poll while the panel is open |

**Open chat** = Orca has a pane for it, which is the set in the bot's tab bar. A chat with no pane stays open while a worker it started is running or waiting on you.

Status, first match wins:

1. **Needs you:** the chat's agent is `blocked` or `waiting`, a worker it started is waiting on you, or a bot item linked to it needs you.
2. **Working:** the agent is replying, or a worker it started is running.
3. **Failed:** Orca reported the last turn as a failure, or a worker it started failed within the Done window.
4. **Done:** the turn ended within the Done window (30 min by default, set in ⚙), or for workspace agents, Orca still marks the workspace as finished and unread.
5. **Idle:** everything else.

## Permissions

`agent:read` (status events), `workspace:read` (projects and workspace names), `workspace:write` (only `workspace.open`, to show a workspace when you click an agent), `history:read` (token counts). No terminal access: it never types into a terminal or sends anything to an agent.

The worker also runs the local `orca` CLI for bot data the host API does not offer. It runs only an allowlist of read commands (`bot list`, `bot chats`, `bot item list`, `agent list`, `orchestration worker-list`, `orchestration dispatch-show`) plus `bot chats open` when you click a bot chat, and `terminal list` / `terminal close` only after you confirm closing a terminal agent. Running a CLI is outside Orca's capability checks, so the plugin's manifest can't show it. It is a `trusted-worker` plugin either way.

## Limits

- **No bot API in the plugin host.** Bots and their chats come from the `orca` CLI. If its JSON changes, the panel shows the error line at the top and keeps the last good data.
- **Done vs Idle for bot chats is time-based.** Orca keeps a per-chat unread mark, but neither the host API nor the CLI exposes it. A chat reads Done for the window you set after its turn ends.
- **Closing chats is not possible from a plugin.** The host API has no method for it, and the `orca` CLI has no chat-close command: `orca terminal close` only takes terminal handles, and chat panes have none (`orca terminal list` returns 0 for a bot home with open chats). Orca's own `agentSession.close` and `session.tabs.close` exist only as internal RPCs for the mobile app. So the `×` shows only on terminal agents. Close a chat in Orca itself.
- **Model:** the real model comes from Claude Code transcripts and worker records. Other agents (Codex, Gemini…) show their agent kind, and so does a chat whose session can't be matched (the match uses workspace and title, as tokens do).
- **Mascot pictures** show the mascot without its outfit layer, the way Orca's mobile app draws them.
- **Token usage** is matched to a chat by workspace and title from Agent Session History, so two chats with the same title in one workspace can show the same number.
- **Failed** for a chat's own turn is known only from events received while the plugin runs. A failure that happened before Orca started is not shown.
- Opening an agent shows its workspace. The host API can't focus a specific chat tab inside a worktree.
- Settings are saved in the panel's local storage, per machine. A plugin frame has no native dialogs, so the close confirm is drawn inside the panel.
- Agents on SSH or paired hosts are not listed (`orca agent list` covers this host only).

## Develop

```sh
orca plugin types .     # typings into .orca/types
orca plugin test .      # node:test suites in src/*.test.ts
orca plugin validate .
orca plugin shot local.mission-control --width 360
```

- `src/model.ts`: pure status rules, which `src/model.test.ts` tests.
- `src/worker.ts`: reads, caches and pushes updates.
- `src/view.ts`: filters, counts, density and formatting.
- `src/local-files.ts`: models from transcripts, bot pictures.
- `panel/`: the panel page.
