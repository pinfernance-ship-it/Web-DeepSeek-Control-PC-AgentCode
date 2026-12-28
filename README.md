# PC Bridge for DeepSeek

This is a local server plus a Chrome extension that let DeepSeek touch your computer straight from the regular chat at chat.deepseek.com. No API keys and no paid API: DeepSeek writes a tool call in its reply, the extension runs it through the bridge, and sends the result back to the chat.

Built and tested on Windows 10/11 x64 with Google Chrome. It leans on DeepSeek's current page markup, so if the site changes something someday, the selectors will need a tweak (they live in `extension\content-dom.js` and `extension\content-mask.js`).

Out of the box the agent can list files, read them, search by name mask and by contents, create, edit, copy, move and delete files (the last three need confirmation). It also runs PowerShell commands and programs, opens sites in a separate Chrome (via playwright-core), and takes screenshots of the screen and tabs. All of it is limited to the folders you've allowed.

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
3. Go back to the `https://chat.deepseek.com` tab and press F5.

From then on, launching looks like this: click the shortcut (or run `start-bridge.cmd`), the bridge comes up, and the chat opens on its own. If the bridge is already running, a second copy won't start, it just opens a tab. Don't close the bridge window while you're using the agent. If you've updated the extension files, click “Reload” on its card in `chrome://extensions` and F5 the chat. Same goes for installing a new version over an old one — reloading the extension is a good idea.

## How to use

The extension panel itself is in Russian, so for the button names I'll give the English meaning with the Russian label in parentheses where it matters.

1. A PC Bridge panel shows up in the top-right corner of the DeepSeek page. Normal state is a green dot and “Bridge connected · <workspace>” («Мост на связи · <рабочая папка>»).
2. Optionally click “Send system prompt” («Отправить системный промпт»). The extension sends a single service message to the chat, DeepSeek replies with a short “Готов” (“Ready”), and the button will show that the prompt is already in this chat. The agent doesn't start from this, and whatever you had in the input box stays put. You can skip it too: in that case the extension adds the instruction to your task on its own and just hides it visually.
3. Turn on “Agent enabled” («Агент включён»).
4. Type your task in the regular input box and hit Enter. The extension intercepts the send and posts it as a normal message, with no service add-ons.
5. From there DeepSeek answers with a `pc` block containing a JSON call, the extension runs it through the bridge and sends the result back to the chat as a `[PC-BRIDGE RESULT #N] ... [/PC-BRIDGE RESULT]` message. Before sending, the extension pauses based on the size of the result: 5 seconds plus 1 second per 100 characters, with ±20% random jitter and a 20-second cap. The panel shows the countdown, and “Stop” interrupts it. This goes on until DeepSeek writes a final answer with no call.
6. The agent stays enabled after that and waits for the next task. Turn it off with the “Agent enabled” toggle or the “Stop” («Стоп») button.

## What you see in the chat

Service messages and tool calls never leave the DOM — DeepSeek and the extension's parser still see them. You just don't see them on screen. The system prompt and tool results are hidden, and a tool call turns into a small chip like `list_dir · .` or `read_file · src\server.js · lines 1–10`. Click the chip (or press Enter/Space) to reveal the raw JSON, click again to hide it.

If DeepSeek sends a call as DSML service tokens instead of a `pc` block, the parser still digs out the valid JSON and runs it, and swaps the raw text for a chip. Broken DSML counts as a format error. Reasoning tags that leak into the text get hidden too and never make it into reply parsing. Regular code blocks (say, `js`) and malformed `pc` blocks stay on screen as they are.

The system prompt is scoped to a single chat and tagged with the protocol version. If the chat holds an older version, the panel acts as if there's no prompt. When you switch to another chat, it re-checks whether the prompt is there.

## Confirmations

Reading, searching, listing folders, page snapshots and screenshots happen right away. PowerShell commands and launching programs ask for confirmation while the “Terminal and programs” («Терминал и программы») toggle is off. Browser actions ask while “Browser (actions)” («Браузер (действия)») is off. Writing, editing, copying, moving and deleting ask while “File writing and editing” («Запись и правка файлов») is off.

Auto-approve toggles persist across page reloads, but “Agent enabled” doesn't: after F5 the agent is always off. If you close or restart the bridge, the panel shows “Bridge unavailable” («Мост недоступен»), the agent switches off, and any unfinished task is interrupted.

## Settings

`config.json` is created on first launch, and `config.example.json` has an example of every field. The ones that matter most:

- `workspace` — main working folder, relative paths are resolved from it;
- `extraRoots` — extra allowed folders, e.g. `["C:\\Users\\YourName\\Desktop"]`. The folders have to exist; restart the bridge after editing;
- `port` and `token` — bridge port and token. `extension\config.js` has to match them; `node scripts\init-config.js` syncs it (or just restart `start-bridge.cmd`);
- `openBrowserOnStart` and `createDesktopShortcut` — whether to open the chat on start and create the shortcut (both `true` by default);
- `screenshotsDir`, `browserProfileDir`, `maxResultChars`, `defaultCommandTimeoutMs`, `maxCommandTimeoutMs` — folders and limits.

Environment variables, in case you need them: `PC_BRIDGE_PORT`, `PC_BRIDGE_TOKEN`, `PC_BRIDGE_WORKSPACE`, `PC_BRIDGE_EXTRA_ROOTS`, `PC_BRIDGE_SCREENSHOTS`, `PC_BRIDGE_BROWSER_PROFILE`, `PC_BRIDGE_CHROME`, `PC_BRIDGE_NO_OPEN=1`, `PC_BRIDGE_NO_SHORTCUT=1`, `PC_BRIDGE_STATE_FILE`.

## Screenshots

PNGs go into the `screenshots` folder (or whatever `screenshotsDir` says). After `screenshot_screen` or `browser_screenshot` the extension tries to attach the image to the result message. If it works, DeepSeek sees it (`image_attached: true`); if not, the result still carries the file path.

## Security

The bridge listens only on `127.0.0.1:17321` and checks the `X-Bridge-Token` header. The token lives locally in `config.json` and `extension\config.js`, both files are in `.gitignore`, so don't publish them. File operations and working folders for commands and `open_app` are confined to `workspace` and `extraRoots`: no getting out via `..` or symlinks, and the allowed root folders themselves can't be deleted or overwritten. The controlled Chrome is separate, with its own `browser-profile`, so your main browser and passwords stay untouched. The extension is injected only on `chat.deepseek.com` and only talks to `http://127.0.0.1`.

`run_command` runs PowerShell 5.1 in the working folder; commands have a timeout and an output size limit. Deleting a non-empty folder needs `recursive: true` and confirmation. Attaching screenshots to the chat is best-effort: if DeepSeek changes its file upload, the images are still on disk.

## Troubleshooting

- No panel on the page. Check `chrome://extensions`: the extension is loaded from the `extension` folder and enabled. Then F5. If you edited extension files, click “Reload” on its card first.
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
  server.js               HTTP server, task queue, confirmations
  tools.js                argument validation and tool execution
  browser.js              controlled Chrome
  workspace.js            path confinement
  config.js               loads config.json
  state.js                state file (whether the extension has connected)
extension/
  manifest.json           MV3, version 1.4.2
  background.js           bridge requests from the background
  content-core.js         state and background messaging
  content-dom.js          composer, reply parsing, protocol
  content-mask.js         hiding service messages and rendering chips
  content-ui.js           panel and confirmation dialog
  content-agent.js        agent loop, result-send pause, Enter interception, connection checks
  icons/                  icons
test/
  smoke.js                bridge test (101 checks)
  e2e-extension.js        extension E2E on a mock page (136 checks)
  launcher.js             one-click launch test (16 checks)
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

`smoke.js` tests the bridge end to end: HTTP, files, terminal, screenshots, browser. `e2e-extension.js` spins up a mock DeepSeek page and runs the real extension files against it, covering chips, confirmations, DSML, the result-send pause and losing the connection. `launcher.js` checks the one-click launch and the port-busy errors. Everything goes into temp folders under `C:\Temp\opencode\`, so your files and profiles aren't touched.

Building the installer needs Inno Setup 6 (I built with 6.7.3) and Node.js 20+:

```
powershell -ExecutionPolicy Bypass -File installer\build.ps1
```

If Inno Setup isn't in the default folder, pass the path via `-IsccPath` or the `ISCC_PATH` environment variable. The script downloads a portable `node.exe` (LTS) and `playwright-core` into `build\` itself, assembles a staging folder without secrets, tests or personal files, and writes the final EXE to `dist\PC-Bridge-Setup-<version>.exe`. The version comes from `package.json`. The installer bundles `start-bridge.cmd`, `src`, `scripts`, `extension` without `config.js`, `assets`, README, `config.example.json`, `package.json`, `package-lock.json`, `playwright-core` and `runtime\node\node.exe`. `config.json` and `extension\config.js` get created on the user's machine on first launch.
