# PC Bridge for DeepSeek

This is a local server plus a Chrome extension that let DeepSeek touch your computer straight from the regular chat at chat.deepseek.com, or from Google AI Mode on google.com (`/search?udm=50...` and `/aimode`). No API keys and no paid API: the model writes a tool call in its reply, the extension runs it through the bridge, and sends the result back to the chat.

Built and tested on Windows 10/11 x64 with Google Chrome. It leans on the current page markup of both chats, so if either site changes something someday, the selectors will need a tweak (they live in `extension\content-dom.js` and `extension\content-mask.js`).

Out of the box the agent can list files, read them, search by name mask and by contents, create, edit, copy, move and delete files (the last three need confirmation). It also runs PowerShell commands and programs, opens sites in a separate Chrome (via playwright-core), and takes screenshots of the screen and tabs. All of it is limited to the folders you've allowed.

With a GitHub token it can work with your repositories too: list and read files, search code, go through commits, branches and issues, and — after confirmation — create issues, write or delete files, create branches and open pull requests. That part talks to the GitHub REST API directly, nothing extra to install.

## How to install

Easiest way: grab `PC-Bridge-Setup-1.2.0.exe` from Releases and run it. The wizard is in English, steps are the usual Next, Install, Finish. The installer puts the app under your user profile (`%LOCALAPPDATA%\Programs\PC Bridge for DeepSeek`), doesn't ask for admin rights, and ships Node.js and the dependencies inside. You get Start menu shortcuts for launching the app, opening the extension folder and uninstalling, and the desktop shortcut can be toggled with a checkbox in the wizard.

The installer isn't code-signed yet. If SmartScreen says “Unknown publisher”, click “More info” and “Run anyway”. There's nothing nasty in there.

If you'd rather run from source, clone the repo:

```
git clone https://github.com/pinfernance-ship-it/Web-DeepSeek-Control-PC-AgentCode.git C:\PC-Bridge
```

and double-click `start-bridge.cmd`. On first launch it sorts everything out by itself: downloads portable Node.js into `runtime\node` (if there's no Node 20+ on the system), installs `playwright-core`, creates `config.json` and `extension\config.js` with a random token, starts the bridge and opens the chat in Chrome. It'll drop a desktop shortcut too.

One thing about the extension. Chrome doesn't let scripts install unpacked extensions, so this part is manual and you only do it once:

1. Open `chrome://extensions` and flip on Developer mode (the toggle in the top right).
2. Click “Load unpacked” and pick the `extension` folder.
   If you installed via the EXE, it's at `%LOCALAPPDATA%\Programs\PC Bridge for DeepSeek\extension`; there's a shortcut for it in the Start menu.
3. Go back to the `https://chat.deepseek.com` tab and press F5. For Google AI Mode, press F5 on its tab too — the panel appears on `https://www.google.com/search?udm=50...` and `https://www.google.com/aimode...` pages, and regular Google search pages are left untouched.

From then on, launching looks like this: click the shortcut (or run `start-bridge.cmd`), the bridge comes up, and the chat opens on its own. If the bridge is already running, a second copy won't start, it just opens a tab. Don't close the bridge window while you're using the agent. If you've updated the extension files, click “Reload” on its card in `chrome://extensions` and F5 the chat. Same goes for installing a new version over an old one — reloading the extension is a good idea.

## How to use

The extension panel itself is in Russian, so for the button names I'll give the English meaning with the Russian label in parentheses where it matters.

1. A PC Bridge panel shows up in the top-right corner of the DeepSeek page or of Google AI Mode (regular Google search pages are left alone; the panel appears as soon as AI Mode is open in the tab). Normal state is a green dot and “Bridge connected · <workspace>” («Мост на связи · <рабочая папка>»).
2. Optionally click “Send system prompt” («Отправить системный промпт»). The extension sends a single service message to the chat, DeepSeek replies with a short “Готов” (“Ready”), and the button will show that the prompt is already in this chat. The agent doesn't start from this, and whatever you had in the input box stays put. You can skip it too: in that case the extension adds the instruction to your task on its own and just hides it visually.
3. Turn on “Agent enabled” («Агент включён»).
4. Type your task in the regular input box and hit Enter. The extension intercepts the send and posts it as a normal message, with no service add-ons.
5. From there DeepSeek answers with a `pc` block containing a JSON call, the extension runs it through the bridge and sends the result back to the chat as a `[PC-BRIDGE RESULT #N] ... [/PC-BRIDGE RESULT]` message. Before sending, the extension pauses based on the size of the result: 5 seconds plus the result length divided by the configured speed (300 characters per second by default, adjustable in settings), with ±20% random jitter and a 20-second cap. In Settings you can turn this pause (timer) off completely, and then results are sent right away. The follow-up note in the result message (reminding DeepSeek to answer with a `pc` block or a final reply) is worded differently every time, so the messages don't look copy-pasted. The panel shows the countdown when the pause is on, and “Stop” interrupts it. This goes on until DeepSeek writes a final answer with no call.
6. The agent stays enabled after that and waits for the next task. Turn it off with the “Agent enabled” toggle or the “Stop” («Стоп») button.

## What you see in the chat

Service messages and tool calls never leave the DOM — the model and the extension's parser still see them. You just don't see them on screen. The system prompt and tool results are hidden, and a tool call turns into a small chip like `list_dir · .`, `read_file · src\server.js · lines 1–10` or `github_read_file · README.md`. Click the chip (or press Enter/Space) to reveal the raw JSON, click again to hide it. This works the same in DeepSeek and in Google AI Mode; there, the extension hides the whole user turn bubble just for service text and leaves a clean copy with only your own words, and the answer is read from the AI Mode answer block without its service buttons and labels.

If DeepSeek sends a call as DSML service tokens instead of a `pc` block, the parser still digs out the valid JSON and runs it, and swaps the raw text for a chip. Broken DSML counts as a format error. Reasoning tags that leak into the text get hidden too and never make it into reply parsing. Regular code blocks (say, `js`) and malformed `pc` blocks stay on screen as they are.

The system prompt is scoped to a single chat and tagged with the protocol version and a prompt edition hash (your extra instructions, the working and allowed folders, the screenshots folder, and whether GitHub is connected). If the chat holds an older version or edition, the panel acts as if there's no prompt and the next task is sent with the full up-to-date instruction. When you switch to another chat, it re-checks whether the prompt is there.

## Confirmations

Reading, searching, listing folders, page snapshots, screenshots and every read-only GitHub tool happen right away. PowerShell commands and launching programs ask for confirmation while the “Terminal and programs” («Терминал и программы») toggle is off. Browser actions ask while “Browser (actions)” («Браузер (действия)») is off. Writing, editing, copying, moving and deleting ask while “File writing and editing” («Запись, правка и GitHub») is off. The same toggle covers GitHub changes: writing and deleting repository files, creating branches, issues and pull requests.

Auto-approve toggles persist across page reloads, but “Agent enabled” doesn't: after F5 the agent is always off. If you close or restart the bridge, the panel shows “Bridge unavailable” («Мост недоступен»), the agent switches off, and any unfinished task is interrupted.

## GitHub

You can plug GitHub in from the panel without touching any files. Click the gear (⚙) next to the “PC Bridge” title, paste a personal access token and hit “Save token” («Сохранить токен»). The bridge checks the token against GitHub right away (you'll see your login), saves it to `config.json` on your PC, and the GitHub section in the panel fills up with your repositories. Pick one from the drop-down and it sticks across bridge restarts — it's stored in the bridge's state file, not in the chat.

Classic tokens need the `repo` scope for private repositories (or `public_repo` for public ones only), plus `read:org` if you want organization repositories to show up. Fine-grained tokens need Contents, Issues and Pull requests (Read and write) and Metadata (Read). The link in the settings window goes straight to GitHub's token page.

Once a repository is selected, DeepSeek can use it without spelling out `owner/name` every time; passing `repo` explicitly still works. The tools:

| Tool | What it does |
| --- | --- |
| `github_list_repos` | lists repositories the token can see |
| `github_repo_info` | repository details: default branch, private or public, push permission |
| `github_list_dir` | files and folders at a path, on any branch |
| `github_read_file` | reads a text file: up to 300 lines or about 7000 characters per call, with line ranges and `ref` |
| `github_search_code` | searches code inside the repository |
| `github_list_commits` | recent commits, optionally for one path |
| `github_list_branches` | branches |
| `github_list_issues` | issues and pull requests (open, closed or all) |
| `github_get_issue` | one issue with its comments |
| `github_create_issue` | creates an issue (needs confirmation) |
| `github_write_file` | creates or updates a file with a commit (needs confirmation) |
| `github_delete_file` | deletes a file (needs confirmation) |
| `github_create_branch` | creates a branch from another branch, `main` by default (needs confirmation) |
| `github_create_pull_request` | opens a pull request (needs confirmation) |

A few things worth knowing:

- The token never goes into the chat and is never returned by the bridge's HTTP API. The health endpoint only reports whether GitHub is configured and which repository is selected.
- If you'd rather not keep the token in `config.json`, set the `PC_BRIDGE_GITHUB_TOKEN` environment variable — it wins over the config file. The settings window then shows the token as coming from the environment and locks the token field. `githubRepo` in `config.json` or `PC_BRIDGE_GITHUB_REPO` sets the initial repository when nothing is picked in the panel yet.
- With no token configured at all, the bridge tries `git credential fill` (the token Git Credential Manager already keeps for github.com) and caches the result for five minutes. This fallback only applies to the standard `https://api.github.com` API. `PC_BRIDGE_GITHUB_API` or `githubApiBase` points the bridge at another GitHub-compatible API, and then only an explicit token is used.
- `github_search_code` uses GitHub's code search, so it only sees the default branch; if GitHub answers 422, simplify the query (drop quotes, shorten it).
- Writing a file replaces it whole through the API, and each write or delete creates a commit on the chosen branch (the default branch when `branch` is omitted).

## Settings

Click the gear (⚙) next to the panel title to open the settings window. It has three cards and a collapsible bridge summary:

- **General** («Основные»): the working folder, extra allowed folders (one per line), a “Pause (timer) before sending the result” («Пауза (таймер) перед отправкой результата») switch, a speed slider for sending tool results (characters per second, with a preview of how long a 1000-character result takes; the slider is greyed out while the pause is off), and — under “Advanced parameters” — the screenshots folder, Chrome profile folder, default and maximum command timeouts in seconds, and the “open chat on start” / “desktop shortcut” switches. With the pause switch off, tool results are sent to the chat immediately with no countdown. Everything saves to `config.json` and applies immediately, no restart needed. The working folder and extra folders must already exist. If the change alters the prompt (working folder, allowed folders, screenshots folder), the window reminds you to send the system prompt to the chat again.
- **System prompt** («Системный промпт»): a text area for your own extra instructions, which are appended to the end of the built-in prompt; the built-in text with the tool rules and protocol marker stays intact and can be previewed read-only. “Save prompt” and “Reset to standard” ask for confirmation first (“Are you sure you want to change the system prompt?”). After the prompt changes, the next task in an old chat is sent with the full updated instruction until you resend the prompt.
- **GitHub**: the connection status, a field for a personal access token, “Save token” («Сохранить токен») and “Clear token” («Очистить токен»), plus a link to GitHub's token page. Saving checks the token with GitHub before writing it to `config.json`; clearing removes it and resets the selected repository. If the token comes from the `PC_BRIDGE_GITHUB_TOKEN` environment variable, the window says so and locks the field and buttons.

The summary at the bottom shows the bridge version, working folder, allowed folders, screenshots and Chrome profile folders, the current result-send speed, the prompt edition, and the path to `config.json`.

`config.json` is created on first launch, and `config.example.json` has an example of every field. The ones that matter most:

- `workspace` — main working folder, relative paths are resolved from it;
- `extraRoots` — extra allowed folders, e.g. `["C:\\Users\\YourName\\Desktop"]`. The folders have to exist;
- `systemPromptExtra` — your additional instructions appended to the built-in system prompt (empty by default);
- `resultPauseEnabled` — whether to pause before sending a tool result (the timer, `true` by default). Set to `false` to send results immediately;
- `resultPauseCharsPerSec` — result-send speed in characters per second, 10–5000 (300 by default). The pause is 5 seconds plus the result length divided by this speed, ±20% jitter, 20-second cap;
- `port` and `token` — bridge port and token. `extension\config.js` has to match them; `node scripts\init-config.js` syncs it (or just restart `start-bridge.cmd`);
- `openBrowserOnStart` and `createDesktopShortcut` — whether to open the chat on start and create the shortcut (both `true` by default);
- `screenshotsDir`, `browserProfileDir`, `maxResultChars`, `defaultCommandTimeoutMs`, `maxCommandTimeoutMs` — folders and limits;
- `githubToken` and `githubRepo` — GitHub token and an optional initial repository. It's easier to set the token from the settings window; both fields are optional.

Environment variables, in case you need them: `PC_BRIDGE_PORT`, `PC_BRIDGE_TOKEN`, `PC_BRIDGE_WORKSPACE`, `PC_BRIDGE_EXTRA_ROOTS`, `PC_BRIDGE_SCREENSHOTS`, `PC_BRIDGE_BROWSER_PROFILE`, `PC_BRIDGE_CHROME`, `PC_BRIDGE_NO_OPEN=1`, `PC_BRIDGE_NO_SHORTCUT=1`, `PC_BRIDGE_STATE_FILE`, `PC_BRIDGE_CONFIG_FILE`, `PC_BRIDGE_GITHUB_TOKEN`, `PC_BRIDGE_GITHUB_REPO`, `PC_BRIDGE_GITHUB_API`.

## Screenshots

PNGs go into the `screenshots` folder (or whatever `screenshotsDir` says). After `screenshot_screen` or `browser_screenshot` the extension tries to attach the image to the result message. In DeepSeek it does that through the chat's file input; in Google AI Mode it inserts the image into the composer the same way as pasting a screenshot from the clipboard (Ctrl+V), then sends the result message with the image attached. If it works, the model sees the picture (`image_attached: true`); if not, the result still carries the file path.

## Security

The bridge listens only on `127.0.0.1:17321` and checks the `X-Bridge-Token` header. The token lives locally in `config.json` and `extension\config.js`, both files are in `.gitignore`, so don't publish them. File operations and working folders for commands and `open_app` are confined to `workspace` and `extraRoots`: no getting out via `..` or symlinks, and the allowed root folders themselves can't be deleted or overwritten. The controlled Chrome is separate, with its own `browser-profile`, so your main browser and passwords stay untouched. The extension is injected only on `chat.deepseek.com` and Google AI Mode pages of `google.com`, and only talks to `http://127.0.0.1`.

`run_command` runs PowerShell 5.1 in the working folder; commands have a timeout and an output size limit. Deleting a non-empty folder needs `recursive: true` and confirmation. Attaching screenshots to the chat is best-effort: if DeepSeek changes its file upload, the images are still on disk.

The GitHub token (from `config.json` or `PC_BRIDGE_GITHUB_TOKEN`) stays on your PC. It's sent only to the GitHub API over HTTPS, never to the chat, and the bridge's HTTP API never returns it — settings show the account login and where the token came from, nothing more. The token is stored in `config.json` as plain text, which is why that file is in `.gitignore`; the environment variable is there if you'd rather keep it out of the file. Repository writes create real commits and issues on GitHub, so they always ask for confirmation unless you've turned that off.

## Troubleshooting

- No panel on the page. Check `chrome://extensions`: the extension is loaded from the `extension` folder and enabled. Then F5. If you edited extension files, click “Reload” on its card first. On Google, the panel only appears in AI Mode (or when a Google AI Mode page is opened); plain search results stay untouched.
- “Bridge unavailable”. Is `start-bridge.cmd` running, is its window still open, is port 17321 free? If you just cloned the project and never ran the script, `config.json` and `extension\config.js` don't exist yet — that's normal.
- Port 17321 is taken by another PC Bridge instance. That means another window already has a bridge running with an old token. Close that window and start again.
- SmartScreen complains about the installer. That's expected, it's unsigned. “More info” → “Run anyway”.
- Node.js didn't download. Check your internet and access to nodejs.org, or install Node.js LTS from the site and run `start-bridge.cmd` again.
- Chrome didn't open. Make sure Google Chrome is installed, or open `https://chat.deepseek.com` manually.
- No desktop shortcut. No big deal, run `start-bridge.cmd` from the project folder. You can turn auto-creation off with `"createDesktopShortcut": false`.
- Nothing happens after sending. Open the log in the PC Bridge panel. If the message didn't go out, refresh the page.
- DeepSeek thinks for a while and then sends a call. The extension doesn't treat reasoning blocks as an answer; it waits for a `pc` block.
- DeepSeek replied with text and no call. That means the task is done. The panel log shows a preview of the reply and the structure of code blocks.
- Screenshot didn't attach. The image is still in the screenshots folder.
- Need a different working folder or access to one more. Change `workspace` and/or add a path to `extraRoots`, restart the bridge.
- The GitHub section says the token isn't set. Open the settings window (⚙), paste a personal access token and click “Save token”. If the field is locked, the bridge is getting its token from `PC_BRIDGE_GITHUB_TOKEN` — clear the variable and restart the bridge to manage the token from the window.
- GitHub rejects the token. Check that you copied it whole and that it hasn't expired or been revoked. The settings window and the bridge log show the reason GitHub gave (the log in the panel shows “Token GitHub rejected”).
- The repository list is empty or a repository is missing. The token can't see any repositories, or can't see that one: for organization repositories a classic token may need the `read:org` scope, and SSO-protected organizations need the token authorized for that organization on GitHub.
- A GitHub tool fails with 404, 403 or 422. 404 usually means the token can't see the repository or the branch/path doesn't exist; 403 means the token lacks permission for that action; 422 on `github_search_code` means the query is too complex; 409 on a file write means the file changed since it was read — let the agent read it again.

## Layout

```
start-bridge.cmd          one-click launcher
config.example.json       example config.json
assets/pc-bridge.ico      shortcut icon
scripts/
  init-config.js          creates and syncs configs
  launch.js               checks for a running bridge, starts the server, opens the chat
  bootstrap-node.ps1      downloads portable Node.js if Node isn't installed
src/
  server.js               HTTP server, task queue, confirmations, GitHub/settings API
  tools.js                argument validation and tool execution (files, terminal, browser, GitHub)
  github.js               GitHub REST API client (token, repos, files, issues, PRs)
  browser.js              controlled Chrome
  workspace.js            path confinement
  config.js               loads config.json, writes settings and the GitHub token
  state.js                state file (whether the extension has connected, selected repository)
extension/
  manifest.json           MV3, version 1.5.0
  background.js           bridge requests from the background
  content-core.js         state, tool list and background messaging
  content-dom.js          composer, reply parsing, protocol, system prompt
  content-mask.js         hiding service messages and rendering chips
  content-ui.js           panel, settings window and confirmation dialog
  content-agent.js        agent loop, result-send pause, Enter interception, connection checks
  icons/                  icons
test/
  smoke.js                bridge test (198 checks)
  e2e-extension.js        extension E2E on a mock page (172 checks)
  launcher.js             one-click launch test (16 checks)
  mock-github.js          local mock GitHub API used by smoke and e2e
installer/
  pc-bridge.iss           Inno Setup 6 script (English wizard)
  build.ps1               builds the installer
  stop-running.ps1        stops the bridge in the install folder before an update
  finish-info.txt         extension reminder on the wizard's final page
```

## Tests and building the installer

Tests run on plain Node.js, nothing else to install:

```
node test\smoke.js
node test\e2e-extension.js
node test\launcher.js
```

`smoke.js` tests the bridge end to end: HTTP, files, terminal, screenshots, browser, plus GitHub and settings against the local mock GitHub API from `test/mock-github.js` (no real network, no token needed). `e2e-extension.js` spins up a mock DeepSeek page and runs the real extension files against it, covering chips, confirmations, DSML, the result-send pause, losing the connection, the settings window, GitHub repo selection and GitHub tools through the chat. `launcher.js` checks the one-click launch and the port-busy errors. Everything goes into temp folders under `C:\Temp\opencode\`, so your files and profiles aren't touched.

Building the installer needs Inno Setup 6 (I built with 6.7.3) and Node.js 20+:

```
powershell -ExecutionPolicy Bypass -File installer\build.ps1
```

If Inno Setup isn't in the default folder, pass the path via `-IsccPath` or the `ISCC_PATH` environment variable. The script downloads a portable `node.exe` (LTS) and `playwright-core` into `build\` itself, assembles a staging folder without secrets, tests or personal files, and writes the final EXE to `dist\PC-Bridge-Setup-<version>.exe`. The version comes from `package.json`. The installer bundles `start-bridge.cmd`, `src`, `scripts`, `extension` without `config.js`, `assets`, README, `config.example.json`, `package.json`, `package-lock.json`, `playwright-core` and `runtime\node\node.exe`. `config.json` and `extension\config.js` get created on the user's machine on first launch.
