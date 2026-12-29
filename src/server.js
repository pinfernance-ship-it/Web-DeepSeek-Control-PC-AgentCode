'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { createWorkspace, ToolError } = require('./workspace');
const tools = require('./tools');
const { BrowserManager } = require('./browser');
const { GitHubClient, isValidRepo, parseRepo } = require('./github');
const state = require('./state');

const stateFile = state.statePath(config.ROOT, config.port);
let workspace = createWorkspace(config.workspace, config.extraRoots);
const browser = new BrowserManager({
  chromePath: config.chromePath,
  profileDir: config.browserProfileDir,
  screenshotsDir: config.screenshotsDir,
});
const github = new GitHubClient({
  envToken: config.githubEnvToken,
  configToken: config.githubConfigToken,
  apiBase: config.githubApiBase,
});

const initialState = state.readState(stateFile);
let selectedRepo = '';
for (const candidate of [initialState.selectedRepo, config.githubRepo]) {
  if (typeof candidate === 'string' && isValidRepo(candidate)) { selectedRepo = candidate.trim(); break; }
}

const tasks = new Map();
const children = new Set();
let taskSeq = 0;
let firstHealthLogged = false;

function log(...args) {
  const t = new Date().toLocaleTimeString('ru-RU');
  console.log(`[${t}]`, ...args);
}

function pruneTasks() {
  if (tasks.size <= 300) return;
  const finished = [...tasks.values()].filter((t) => t.status !== 'awaiting_approval' && t.status !== 'running');
  finished.sort((a, b) => a.createdAt - b.createdAt);
  while (tasks.size > 250 && finished.length) {
    const t = finished.shift();
    tasks.delete(t.id);
  }
}

function publicTask(task) {
  const out = {
    id: task.id,
    num: task.num,
    tool: task.tool,
    status: task.status,
    elapsed_ms: task.startedAt ? (task.finishedAt || Date.now()) - task.startedAt : 0,
  };
  if (task.status === 'awaiting_approval') out.approval = task.approval;
  if (task.result) out.result = task.result;
  return out;
}

function startTask(task) {
  task.status = 'running';
  task.startedAt = Date.now();
  task.approval = null;
  log(`#${task.num} ${task.tool} — выполняется`);
  tools.executePlan(task.plan, {
    workspace,
    config,
    browser,
    github,
    registerChild: (c) => children.add(c),
    unregisterChild: (c) => children.delete(c),
  }).then((result) => {
    if (task.cancelled) {
      task.status = 'cancelled';
      task.result = { ok: false, tool: task.tool, error: 'Остановлено пользователем.' };
    } else {
      task.status = 'done';
      task.result = result;
    }
    task.finishedAt = Date.now();
    task.plan = null;
    if (task.status === 'cancelled') log(`#${task.num} ${task.tool} — отменено`);
    else if (result.ok) log(`#${task.num} ${task.tool} — готово (${task.finishedAt - task.startedAt} мс)`);
    else log(`#${task.num} ${task.tool} — ошибка: ${result.error}`);
  }).catch((e) => {
    task.status = 'done';
    task.result = { ok: false, tool: task.tool, error: 'Внутренняя ошибка: ' + String((e && e.message) || e) };
    task.finishedAt = Date.now();
    task.plan = null;
    log(`#${task.num} ${task.tool} — внутренняя ошибка: ${e && e.message}`);
  });
}

function createTask(payload) {
  const tool = payload.tool;
  const args = payload.args;
  const plan = tools.prepareTask(tool, args, {
    workspace,
    config,
    selectedRepo,
    autoApproveTerminal: payload.autoApproveTerminal === true,
    autoApproveBrowser: payload.autoApproveBrowser === true,
    autoApproveWrites: payload.autoApproveWrites === true,
  });
  const num = ++taskSeq;
  const id = `task-${num}-${crypto.randomBytes(4).toString('hex')}`;
  const task = {
    id,
    num,
    tool,
    plan,
    status: 'awaiting_approval',
    approval: plan.approval,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    result: null,
    cancelled: false,
  };
  tasks.set(id, task);
  if (plan.requiresApproval) {
    log(`#${num} ${tool} — ждёт подтверждения: ${plan.approval.summary}`);
  } else {
    startTask(task);
  }
  pruneTasks();
  return task;
}

function decideTask(taskId, allow) {
  const task = tasks.get(taskId);
  if (!task) throw new ToolError('Задача не найдена (возможно, мост перезапускался).');
  if (task.status !== 'awaiting_approval') throw new ToolError(`Задача уже не ждёт подтверждения (статус: ${task.status}).`);
  if (allow) {
    log(`#${task.num} ${task.tool} — разрешено пользователем`);
    startTask(task);
  } else {
    task.status = 'denied';
    task.finishedAt = Date.now();
    task.approval = null;
    task.plan = null;
    task.result = { ok: false, tool: task.tool, error: 'Действие отклонено пользователем.' };
    log(`#${task.num} ${task.tool} — отклонено пользователем`);
  }
  return task;
}

function cancelAll() {
  let cancelled = 0;
  for (const t of tasks.values()) {
    if (t.status === 'awaiting_approval') {
      t.status = 'cancelled';
      t.approval = null;
      t.plan = null;
      t.cancelled = true;
      t.finishedAt = Date.now();
      t.result = { ok: false, tool: t.tool, error: 'Остановлено пользователем.' };
      cancelled++;
    } else if (t.status === 'running') {
      t.cancelled = true;
      cancelled++;
    }
  }
  for (const c of [...children]) {
    try { tools.killProcessTree(c.pid); } catch { /* ignore */ }
  }
  if (cancelled) log(`Остановка: затронуто задач — ${cancelled}`);
  return cancelled;
}

function sendJson(res, status, obj) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > 2_500_000) {
        done = true;
        reject(new ToolError('Слишком большой запрос.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const data = raw ? JSON.parse(raw) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not object');
        resolve(data);
      } catch {
        reject(new ToolError('Некорректный JSON в запросе.'));
      }
    });
    req.on('error', () => { if (!done) { done = true; reject(new ToolError('Ошибка чтения запроса.')); } });
  });
}

function tokenOk(req) {
  const given = req.headers['x-bridge-token'];
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(config.token, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function hostOk(req) {
  const host = String(req.headers.host || '').toLowerCase();
  return host === `127.0.0.1:${config.port}` || host === `localhost:${config.port}`;
}

async function githubReposPayload() {
  const ti = await github.resolveToken();
  if (!ti.token) return { ok: true, configured: false, source: '', login: null, repos: [], selected_repo: selectedRepo };
  try {
    const [user, repos] = await Promise.all([github.getUser(), github.listRepos()]);
    return { ok: true, configured: true, source: ti.source, login: user.login, repos, selected_repo: selectedRepo };
  } catch (e) {
    if (e instanceof ToolError) {
      return { ok: false, configured: true, source: ti.source, error: e.message, repos: [], selected_repo: selectedRepo };
    }
    throw e;
  }
}

function cleanSettingPath(value) {
  let s = String(value == null ? '' : value).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/%([^%]+)%/g, (m, name) => process.env[name] || m);
  return s;
}

function requireDirSetting(raw, label) {
  const cleaned = cleanSettingPath(raw);
  if (!cleaned) throw new ToolError(label + ': путь не указан.');
  const abs = path.resolve(cleaned);
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new ToolError(label + ': папка не найдена — ' + abs);
  }
  if (!st.isDirectory()) throw new ToolError(label + ': это не папка — ' + abs);
  return abs;
}

function ensureDirSetting(raw, fallback, label) {
  const cleaned = cleanSettingPath(raw);
  const abs = path.resolve(cleaned || fallback);
  try {
    fs.mkdirSync(abs, { recursive: true });
    if (!fs.statSync(abs).isDirectory()) throw new Error('это не папка');
  } catch (e) {
    throw new ToolError(label + ': не удалось создать папку ' + abs + ' (' + String((e && e.message) || e) + ').');
  }
  return abs;
}

function promptRevision(ghConfigured) {
  const h = crypto.createHash('sha256');
  h.update('pcbridge-prompt-v5\n');
  h.update(String(config.systemPromptExtra || ''));
  h.update('\n' + workspace.display);
  h.update('\n' + workspace.roots.join('\n'));
  h.update('\n' + config.screenshotsDir);
  h.update('\n' + (ghConfigured ? 'gh1' : 'gh0'));
  h.update('\n' + (selectedRepo || ''));
  return h.digest('hex').slice(0, 12);
}

async function settingsPayload() {
  const info = await github.authInfo();
  const roots = workspace.roots;
  const ghConfigured = !!info.configured;
  return {
    ok: true,
    version: '1.2.0',
    workspace: workspace.display,
    extra_roots: roots.slice(1),
    allowed_roots: roots,
    screenshots_dir: config.screenshotsDir,
    browser_profile_dir: config.browserProfileDir,
    default_command_timeout_ms: config.defaultCommandTimeoutMs,
    max_command_timeout_ms: config.maxCommandTimeoutMs,
    open_browser_on_start: !!config.openBrowserOnStart,
    create_desktop_shortcut: !!config.createDesktopShortcut,
    system_prompt_extra: config.systemPromptExtra || '',
    system_prompt_rev: promptRevision(ghConfigured),
    result_pause_enabled: config.resultPauseEnabled !== false,
    result_pause_chars_per_sec: config.resultPauseCharsPerSec,
    config_file: config.CONFIG_FILE,
    github: { ...info, selected_repo: selectedRepo, env_override: github.hasEnvToken },
  };
}

function serveImage(res, url) {
  const name = String(url.searchParams.get('name') || '');
  if (!/^[A-Za-z0-9._-]+\.(png|jpe?g|webp)$/i.test(name)) {
    sendJson(res, 400, { ok: false, error: 'Некорректное имя файла изображения.' });
    return;
  }
  const dir = path.resolve(config.screenshotsDir);
  const file = path.resolve(dir, name);
  const rel = path.relative(dir, file);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(file)) {
    sendJson(res, 404, { ok: false, error: 'Изображение не найдено.' });
    return;
  }
  try {
    const data = fs.readFileSync(file);
    const ext = path.extname(name).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    sendJson(res, 200, { ok: true, name, mime, data_base64: data.toString('base64') });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: 'Не удалось прочитать изображение: ' + String(e.message || e) });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden host.' });
      return;
    }
    if (!tokenOk(req)) {
      sendJson(res, 401, { ok: false, error: 'Неверный или отсутствующий токен моста.' });
      return;
    }
    const url = new URL(req.url, `http://127.0.0.1:${config.port}`);
    const method = req.method || 'GET';

    if (method === 'GET' && url.pathname === '/api/health') {
      const client = String(req.headers['x-pc-bridge-client'] || '');
      // Собственный опрос лаунчера при старте не должен выглядеть как подключение расширения.
      // Пишем в лог только первый контакт, чтобы опрос health раз в несколько секунд не спамил.
      if (client !== 'launcher') {
        if (!firstHealthLogged) {
          log('Расширение Chrome подключилось.');
          firstHealthLogged = true;
        }
        if (client === 'extension') state.markExtensionSeen(stateFile);
      }
      const tokenInfo = await github.resolveToken();
      sendJson(res, 200, {
        ok: true,
        name: 'PC Bridge',
        version: '1.2.0',
        workspace: workspace.display,
        allowed_roots: workspace.roots,
        screenshots_dir: config.screenshotsDir,
        browser_profile_dir: config.browserProfileDir,
        system_prompt_extra: config.systemPromptExtra || '',
        system_prompt_rev: promptRevision(!!tokenInfo.token),
        result_pause_enabled: config.resultPauseEnabled !== false,
        result_pause_chars_per_sec: config.resultPauseCharsPerSec,
        github: {
          configured: !!tokenInfo.token,
          source: tokenInfo.source || '',
          selected_repo: selectedRepo || '',
        },
      });
      return;
    }

    if (method === 'GET' && url.pathname === '/api/github/repos') {
      sendJson(res, 200, await githubReposPayload());
      return;
    }

    if (method === 'POST' && url.pathname === '/api/github/select') {
      const body = await readJson(req);
      const repo = parseRepo(body.repo).full;
      const ti = await github.resolveToken();
      if (!ti.token) throw new ToolError('Токен GitHub не задан. Открой «Настройки» (⚙) в панели PC Bridge и вставь токен GitHub.');
      const meta = await github.getRepo(repo);
      selectedRepo = meta.repo;
      state.setSelectedRepo(stateFile, selectedRepo);
      log(`Выбран репозиторий GitHub: ${selectedRepo}`);
      sendJson(res, 200, { ok: true, selected_repo: selectedRepo, repo: meta });
      return;
    }

    if (method === 'GET' && url.pathname === '/api/settings') {
      sendJson(res, 200, await settingsPayload());
      return;
    }

    if (method === 'POST' && url.pathname === '/api/settings/general') {
      const body = await readJson(req);
      const wsPath = requireDirSetting(body.workspace, 'Рабочая папка');
      let extraInput = body.extraRoots;
      if (typeof extraInput === 'string') extraInput = extraInput.split(/\r?\n/);
      if (!Array.isArray(extraInput)) extraInput = [];
      const extraRoots = [];
      for (const item of extraInput) {
        if (item == null || String(item).trim() === '') continue;
        extraRoots.push(requireDirSetting(item, 'Дополнительная папка'));
      }
      let nextWorkspace;
      try {
        nextWorkspace = createWorkspace(wsPath, extraRoots);
      } catch (e) {
        throw new ToolError(String((e && e.message) || e));
      }
      const shotsDir = ensureDirSetting(body.screenshotsDir, path.join(config.ROOT, 'screenshots'), 'Папка скриншотов');
      const profileDir = ensureDirSetting(body.browserProfileDir, path.join(config.ROOT, 'browser-profile'), 'Профиль Chrome');
      const defMs = Number(body.defaultCommandTimeoutMs);
      const maxMs = Number(body.maxCommandTimeoutMs);
      if (!Number.isInteger(defMs) || defMs < 1000 || defMs > 3600000) {
        throw new ToolError('Таймаут по умолчанию должен быть целым числом от 1 до 3600 секунд.');
      }
      if (!Number.isInteger(maxMs) || maxMs < 1000 || maxMs > 3600000) {
        throw new ToolError('Максимальный таймаут должен быть целым числом от 1 до 3600 секунд.');
      }
      if (defMs > maxMs) throw new ToolError('Таймаут по умолчанию не может быть больше максимального таймаута.');
      const speed = Number(body.resultPauseCharsPerSec);
      if (!Number.isInteger(speed) || speed < 10 || speed > 5000) {
        throw new ToolError('Скорость отправки результатов должна быть целым числом от 10 до 5000 символов/с.');
      }
      const pauseEnabled = body.resultPauseEnabled !== false;
      const openBrowserOnStart = body.openBrowserOnStart !== false;
      const createDesktopShortcut = body.createDesktopShortcut !== false;
      const patch = {
        workspace: wsPath,
        extraRoots,
        screenshotsDir: shotsDir,
        browserProfileDir: profileDir,
        defaultCommandTimeoutMs: defMs,
        maxCommandTimeoutMs: maxMs,
        resultPauseEnabled: pauseEnabled,
        resultPauseCharsPerSec: speed,
        openBrowserOnStart,
        createDesktopShortcut,
      };
      config.writeSettings(patch);
      Object.assign(config, patch);
      workspace = nextWorkspace;
      browser.screenshotsDir = shotsDir;
      browser.profileDir = profileDir;
      log(`Настройки моста сохранены: рабочая папка ${workspace.display}, пауза перед отправкой результатов ${pauseEnabled ? 'включена' : 'выключена'}, скорость ${speed} симв./с`);
      sendJson(res, 200, { ok: true, saved: true, settings: await settingsPayload() });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/settings/system-prompt') {
      const body = await readJson(req);
      if (body.confirm !== true) throw new ToolError('Изменение системного промпта нужно подтвердить.');
      if (typeof body.extra !== 'string') throw new ToolError('Не передан текст дополнительных инструкций.');
      const extra = body.extra.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
      if (extra.length > 20000) throw new ToolError('Дополнительные инструкции слишком длинные (максимум 20000 символов).');
      config.writeSettings({ systemPromptExtra: extra });
      config.systemPromptExtra = extra;
      log(extra ? 'Системный промпт: сохранены дополнительные инструкции пользователя.' : 'Системный промпт: дополнительные инструкции очищены (стандартный промпт).');
      sendJson(res, 200, { ok: true, saved: true, settings: await settingsPayload() });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/settings/github') {
      const body = await readJson(req);
      if (body.clear === true) {
        config.writeGithubToken('');
        github.setConfigToken('');
        selectedRepo = '';
        state.setSelectedRepo(stateFile, '');
        log('Токен GitHub удалён из config.json.');
        const payload = await settingsPayload();
        sendJson(res, 200, { ok: true, cleared: true, env_override: github.hasEnvToken, settings: payload });
        return;
      }
      if (typeof body.token !== 'string' || !body.token.trim()) throw new ToolError('Вставь токен GitHub.');
      const token = body.token.trim();
      if (token.length > 500 || /\s/.test(token)) throw new ToolError('Токен выглядит некорректно: проверь, что он скопирован целиком и без пробелов.');
      let user;
      try {
        user = await github.verifyToken(token);
      } catch (e) {
        if (e instanceof ToolError) throw new ToolError('Токен GitHub не принят: ' + e.message);
        throw e;
      }
      config.writeGithubToken(token);
      github.setConfigToken(token);
      log(github.hasEnvToken
        ? `Токен GitHub сохранён в config.json (аккаунт ${user.login}), но сейчас действует токен из переменной PC_BRIDGE_GITHUB_TOKEN.`
        : `Токен GitHub сохранён в config.json (аккаунт ${user.login}).`);
      const payload = await settingsPayload();
      sendJson(res, 200, { ok: true, saved: true, login: user.login, env_override: github.hasEnvToken, settings: payload });
      return;
    }

    if (method === 'GET' && url.pathname === '/api/image') {
      serveImage(res, url);
      return;
    }

    if (method === 'POST' && url.pathname === '/api/tool') {
      const body = await readJson(req);
      try {
        const task = createTask(body);
        sendJson(res, 200, { ok: true, task: publicTask(task) });
      } catch (e) {
        if (e instanceof ToolError) sendJson(res, 200, { ok: false, error: e.message });
        else throw e;
      }
      return;
    }

    if (method === 'POST' && url.pathname === '/api/decide') {
      const body = await readJson(req);
      try {
        const task = decideTask(String(body.taskId || ''), body.allow === true);
        sendJson(res, 200, { ok: true, task: publicTask(task) });
      } catch (e) {
        if (e instanceof ToolError) sendJson(res, 200, { ok: false, error: e.message });
        else throw e;
      }
      return;
    }

    if (method === 'POST' && url.pathname === '/api/cancel') {
      const cancelled = cancelAll();
      sendJson(res, 200, { ok: true, cancelled });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/shutdown') {
      sendJson(res, 200, { ok: true });
      setTimeout(() => { shutdown(); }, 100);
      return;
    }

    if (method === 'GET' && url.pathname.startsWith('/api/task/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/task/'.length));
      const task = tasks.get(id);
      if (!task) {
        sendJson(res, 404, { ok: false, error: 'Задача не найдена.' });
        return;
      }
      sendJson(res, 200, { ok: true, task: publicTask(task) });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Неизвестный маршрут.' });
  } catch (e) {
    if (e instanceof ToolError) sendJson(res, 400, { ok: false, error: e.message });
    else {
      log('Ошибка сервера:', e && e.stack ? e.stack : e);
      sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка моста.' });
    }
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`Порт ${config.port} уже занят. Возможно, мост уже запущен в другом окне. Закрой лишнее окно и запусти снова.`);
  } else {
    console.error('Не удалось запустить сервер:', e.message);
  }
  process.exit(1);
});

server.listen(config.port, '127.0.0.1', () => {
  console.log('');
  console.log('  PC Bridge запущен');
  console.log(`  Рабочая папка:   ${workspace.display}`);
  if (workspace.roots.length > 1) console.log(`  Доп. папки:      ${workspace.roots.slice(1).join('; ')}`);
  console.log(`  Скриншоты:       ${config.screenshotsDir}`);
  console.log(`  Браузер Chrome:  ${config.chromePath}`);
  console.log(`  Профиль Chrome:  ${config.browserProfileDir}`);
  console.log(`  GitHub:          ${selectedRepo ? 'репозиторий ' + selectedRepo : (config.githubTokenSource ? 'токен найден (' + (config.githubTokenSource === 'env' ? 'переменная окружения' : 'config.json') + ')' : 'токен не задан (вставляется в «Настройках» панели)')}`);
  console.log(`  Адрес:           http://127.0.0.1:${config.port} (только этот компьютер)`);
  console.log(`  Расширение:      ${path.join(config.ROOT, 'extension')}`);
  console.log('');
  console.log('  Не закрывай это окно, пока пользуешься агентом. Ctrl+C — остановить мост.');
  console.log('');
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { cancelAll(); } catch { /* ignore */ }
  try { await browser.close(); } catch { /* ignore */ }
  try { server.close(); } catch { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
