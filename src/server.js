'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { createWorkspace, ToolError } = require('./workspace');
const tools = require('./tools');
const { BrowserManager } = require('./browser');
const state = require('./state');

const stateFile = state.statePath(config.ROOT, config.port);
const workspace = createWorkspace(config.workspace, config.extraRoots);
const browser = new BrowserManager({
  chromePath: config.chromePath,
  profileDir: config.browserProfileDir,
  screenshotsDir: config.screenshotsDir,
});

const tasks = new Map();
const children = new Set();
let taskSeq = 0;
let lastHealthLog = 0;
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
      if (client !== 'launcher') {
        const now = Date.now();
        if (now - lastHealthLog > 12000) {
          log(firstHealthLogged ? 'Расширение Chrome снова на связи.' : 'Расширение Chrome подключилось.');
          firstHealthLogged = true;
          lastHealthLog = now;
        }
        if (client === 'extension') state.markExtensionSeen(stateFile);
      }
      sendJson(res, 200, {
        ok: true,
        name: 'PC Bridge',
        version: '1.2.0',
        workspace: workspace.display,
        allowed_roots: workspace.roots,
        screenshots_dir: config.screenshotsDir,
        browser_profile_dir: config.browserProfileDir,
      });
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
