'use strict';

/* Интеграционный смоук-тест моста. Запуск: node test/smoke.js
   Использует временную рабочую папку, временный профиль Chrome и отдельный порт. */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const PORT = 17329;
const TOKEN = 'smoke-test-token';
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = 'C:\\Temp\\opencode\\pcbridge-smoke';
const WS = path.join(TMP, 'workspace');
const EXTRA = path.join(TMP, 'shared');
const SHOTS = path.join(TMP, 'shots');
const PROFILE = path.join(TMP, 'chrome-profile');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

let passed = 0;
function ok(cond, label, extra) {
  if (cond) {
    passed++;
    console.log('  PASS  ' + label);
  } else {
    console.error('  FAIL  ' + label + (extra !== undefined ? ' :: ' + JSON.stringify(extra).slice(0, 1500) : ''));
    throw new Error('Test failed: ' + label);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, route, body) {
  const res = await fetch(BASE + route, {
    method,
    headers: { 'X-Bridge-Token': TOKEN, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

async function startTool(tool, args, flags = {}) {
  const r = await api('POST', '/api/tool', { tool, args, ...flags });
  if (!r.data || !r.data.ok) return { error: (r.data && r.data.error) || 'no response', status: r.status };
  return r.data.task;
}

async function decide(taskId, allow) {
  const r = await api('POST', '/api/decide', { taskId, allow });
  if (!r.data || !r.data.ok) throw new Error('decide failed: ' + JSON.stringify(r.data));
  return r.data.task;
}

async function waitTask(taskId, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const r = await api('GET', '/api/task/' + encodeURIComponent(taskId));
    if (!r.data || !r.data.ok) throw new Error('task lookup failed: ' + JSON.stringify(r.data));
    const t = r.data.task;
    if (t.status !== 'awaiting_approval' && t.status !== 'running') return t;
    await sleep(80);
  }
  throw new Error('Task timeout: ' + taskId);
}

async function runTool(tool, args, { flags = {}, approve = null, label } = {}) {
  let t = await startTool(tool, args, flags);
  ok(!t.error, (label || tool) + ' — принят мостом', t);
  if (approve !== null) {
    ok(t.status === 'awaiting_approval', (label || tool) + ' — ждёт подтверждения', t);
    if (approve) t = await decide(t.id, true);
    else t = await decide(t.id, false);
  }
  t = t.status === 'awaiting_approval' || t.status === 'running' ? await waitTask(t.id) : t;
  return t;
}

function mkFixtureFiles() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(EXTRA, 'nested'), { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(WS, 'hello.txt'), 'строка 1\nстрока 2\nстрока 3\n', 'utf8');
  fs.writeFileSync(path.join(WS, 'sub', 'code.txt'), 'const a = 1;\r\nconst b = 2;\r\n', 'utf8');
  fs.writeFileSync(path.join(EXTRA, 'shared.txt'), 'общий файл\n', 'utf8');
  fs.writeFileSync(path.join(EXTRA, 'nested', 'deep.md'), '# вложенный файл\n', 'utf8');
  fs.writeFileSync(path.join(TMP, 'outside.txt'), 'секрет снаружи', 'utf8');
}

function startTestSite() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Тестовая страница</title></head>
<body><h1>Проверка браузера</h1>
<input id="name" placeholder="Имя" />
<button id="greet" onclick="document.getElementById('out').textContent='Привет, '+document.getElementById('name').value">Поздороваться</button>
<button id="second" onclick="document.getElementById('out').textContent='Нажата вторая'">Вторая кнопка</button>
<div id="out">Пока пусто</div>
</body></html>`);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

(async () => {
  mkFixtureFiles();
  const site = await startTestSite();
  const sitePort = site.address().port;

  const env = {
    ...process.env,
    PC_BRIDGE_PORT: String(PORT),
    PC_BRIDGE_TOKEN: TOKEN,
    PC_BRIDGE_WORKSPACE: WS,
    PC_BRIDGE_EXTRA_ROOTS: EXTRA,
    PC_BRIDGE_SCREENSHOTS: SHOTS,
    PC_BRIDGE_BROWSER_PROFILE: PROFILE,
    PC_BRIDGE_CHROME: CHROME,
  };
  const server = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.setEncoding('utf8');
  server.stderr.setEncoding('utf8');
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (serverLog.includes('PC Bridge запущен')) { ready = true; break; }
      await sleep(100);
    }
    if (!ready) throw new Error('Server did not start:\n' + serverLog);
    console.log('Server started.');

    console.log('\n[HTTP / auth]');
    const noAuth = await fetch(BASE + '/api/health');
    ok(noAuth.status === 401, 'health без токена → 401', noAuth.status);
    const health = await api('GET', '/api/health');
    ok(health.data.ok && health.data.workspace === WS, 'health возвращает рабочую папку', health.data);
    ok(Array.isArray(health.data.allowed_roots) && health.data.allowed_roots.length === 2 && health.data.allowed_roots[0] === WS && health.data.allowed_roots[1] === EXTRA, 'health возвращает список разрешённых папок', health.data.allowed_roots);
    const badHost = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/health', headers: { Host: 'evil.example:80', 'X-Bridge-Token': TOKEN } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve(-1));
      req.end();
    });
    ok(badHost === 403, 'health с чужим Host → 403', badHost);

    console.log('\n[Files]');
    let t = await runTool('list_dir', { path: '.' }, { label: 'list_dir' });
    ok(t.result.ok && t.result.result.entries.some((e) => e.includes('hello.txt')) && t.result.result.entries.some((e) => e.includes('sub/')), 'list_dir показывает файлы и папки', t.result);

    t = await runTool('read_file', { path: 'hello.txt', start_line: 1, end_line: 10 }, { label: 'read_file' });
    ok(t.result.ok && t.result.result.content.includes('строка 1') && t.result.result.content.includes('строка 3') && t.result.result.total_lines === 3, 'read_file читает UTF-8 и кириллицу', t.result);

    const limitedRead = await runTool('read_file', { path: 'hello.txt', start_line: 2, end_line: 2 }, { label: 'read_file (range)' });
    ok(limitedRead.result.ok && limitedRead.result.result.content.includes('строка 2') && !limitedRead.result.result.content.includes('строка 1'), 'read_file учитывает диапазон строк', limitedRead.result);

    t = await runTool('read_file', { path: path.join(EXTRA, 'shared.txt'), start_line: 1, end_line: 10 }, { label: 'read_file (доп. корень)' });
    ok(t.result.ok && t.result.result.content.includes('общий файл'), 'read_file читает файл из дополнительной разрешённой папки по абсолютному пути', t.result);
    t = await runTool('list_dir', { path: EXTRA }, { label: 'list_dir (доп. корень)' });
    ok(t.result.ok && t.result.result.entries.some((e) => e.includes('shared.txt')) && t.result.result.entries.some((e) => e.includes('nested/')), 'list_dir показывает дополнительную разрешённую папку', t.result);

    t = await startTool('write_file', { path: 'new.txt', content: 'Привет\nмир\n' });
    ok(t.status === 'awaiting_approval' && t.approval.summary.includes('Создать файл new.txt'), 'write_file просит подтверждение', t);
    ok(!fs.existsSync(path.join(WS, 'new.txt')), 'до подтверждения файл не создан');
    t = await decide(t.id, true);
    t = await waitTask(t.id);
    ok(t.result.ok && t.result.result.action === 'created' && fs.readFileSync(path.join(WS, 'new.txt'), 'utf8') === 'Привет\nмир\n', 'write_file создаёт файл после разрешения', t.result);

    t = await runTool('write_file', { path: 'auto.txt', content: 'без спроса' }, { flags: { autoApproveWrites: true }, label: 'write_file (auto)' });
    ok(t.result.ok && fs.readFileSync(path.join(WS, 'auto.txt'), 'utf8') === 'без спроса', 'write_file выполняется сразу при autoApproveWrites', t.result);

    t = await startTool('write_file', { path: 'denied.txt', content: 'нельзя' });
    t = await decide(t.id, false);
    ok(t.status === 'denied' && t.result && !t.result.ok && !fs.existsSync(path.join(WS, 'denied.txt')), 'write_file при отказе не создаёт файл', t);

    t = await runTool('edit_file', { path: 'sub/code.txt', old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 10;\nconst b = 20;' }, { flags: { autoApproveWrites: true }, label: 'edit_file (CRLF)' });
    ok(t.result.ok && t.result.result.replacements === 1, 'edit_file находит фрагмент с LF в CRLF-файле', t.result);
    ok(fs.readFileSync(path.join(WS, 'sub', 'code.txt'), 'utf8') === 'const a = 10;\r\nconst b = 20;\r\n', 'edit_file сохраняет CRLF и не портит файл');

    const ambiguous = await startTool('edit_file', { path: 'sub/code.txt', old_string: '0', new_string: '9' }, { autoApproveWrites: true });
    ok(ambiguous.error && /встречается 2 раз/.test(ambiguous.error), 'edit_file отклоняет неоднозначную замену', ambiguous);

    const missing = await startTool('edit_file', { path: 'sub/code.txt', old_string: 'нет такого', new_string: 'x' }, { autoApproveWrites: true });
    ok(missing.error && /не найден/.test(missing.error), 'edit_file сообщает, если фрагмент не найден', missing);

    const escapeRead = await startTool('read_file', { path: '../outside.txt' });
    ok(escapeRead.error && /выходит за пределы/.test(escapeRead.error), 'read_file блокирует выход за рабочую папку', escapeRead);
    const escapeWrite = await startTool('write_file', { path: '../outside2.txt', content: 'x' }, { autoApproveWrites: true });
    ok(escapeWrite.error && /выходит за пределы/.test(escapeWrite.error), 'write_file блокирует выход за рабочую папку', escapeWrite);
    const absEscape = await startTool('read_file', { path: 'C:\\Windows\\win.ini' });
    ok(absEscape.error && /выходит за пределы/.test(absEscape.error), 'read_file блокирует абсолютный путь вне папки', absEscape);

    t = await runTool('search_text', { query: 'const', path: '.' }, { label: 'search_text' });
    ok(t.result.ok && t.result.result.returned === 2 && t.result.result.results.every((r) => r.startsWith('sub/code.txt:')), 'search_text находит строки', t.result);

    t = await runTool('write_file', { path: path.join(EXTRA, 'from-extra.txt'), content: 'в доп. папке' }, { flags: { autoApproveWrites: true }, label: 'write_file (доп. корень)' });
    ok(t.result.ok && fs.readFileSync(path.join(EXTRA, 'from-extra.txt'), 'utf8') === 'в доп. папке', 'write_file пишет в дополнительную разрешённую папку по абсолютному пути', t.result);
    const extraRootWrite = await startTool('write_file', { path: EXTRA, content: 'x' }, { autoApproveWrites: true });
    ok(extraRootWrite.error && /корню/.test(extraRootWrite.error), 'нельзя перезаписать корень разрешённой папки', extraRootWrite);

    console.log('\n[Files: find/copy/move/delete]');
    t = await runTool('find_files', { pattern: '*.txt', path: '.' }, { label: 'find_files' });
    ok(t.result.ok && t.result.result.results.some((r) => r.startsWith('hello.txt')) && t.result.result.results.some((r) => r.startsWith('sub/code.txt')), 'find_files находит файлы по маске', t.result);
    t = await runTool('find_files', { pattern: '**/*.md', path: EXTRA }, { label: 'find_files (доп. корень)' });
    ok(t.result.ok && t.result.result.results.length === 1 && t.result.result.results[0].toLowerCase().includes(path.join(EXTRA, 'nested', 'deep.md').toLowerCase()), 'find_files рекурсивно ищет в дополнительной папке', t.result);

    t = await runTool('copy_path', { from: 'hello.txt', to: 'hello-copy.txt' }, { flags: { autoApproveWrites: true }, label: 'copy_path (auto)' });
    ok(t.result.ok && t.result.result.type === 'file' && fs.readFileSync(path.join(WS, 'hello-copy.txt'), 'utf8').includes('строка 1'), 'copy_path копирует файл', t.result);
    const deniedCopy = await runTool('copy_path', { from: 'hello.txt', to: 'denied-copy.txt' }, { approve: false, label: 'copy_path (deny)' });
    ok(deniedCopy.status === 'denied' && !fs.existsSync(path.join(WS, 'denied-copy.txt')), 'copy_path без автоподтверждения можно отклонить', deniedCopy);
    const existingCopy = await startTool('copy_path', { from: 'hello.txt', to: 'hello-copy.txt' }, { autoApproveWrites: true });
    ok(existingCopy.error && /уже существует/.test(existingCopy.error), 'copy_path не перезаписывает цель без overwrite', existingCopy);

    t = await runTool('move_path', { from: 'hello-copy.txt', to: 'sub/moved.txt' }, { flags: { autoApproveWrites: true }, label: 'move_path' });
    ok(t.result.ok && !fs.existsSync(path.join(WS, 'hello-copy.txt')) && fs.existsSync(path.join(WS, 'sub', 'moved.txt')), 'move_path перемещает файл', t.result);
    t = await runTool('move_path', { from: 'sub/moved.txt', to: path.join(EXTRA, 'moved-shared.txt') }, { flags: { autoApproveWrites: true }, label: 'move_path (в доп. корень)' });
    ok(t.result.ok && fs.existsSync(path.join(EXTRA, 'moved-shared.txt')) && !fs.existsSync(path.join(WS, 'sub', 'moved.txt')), 'move_path переносит файл между разрешёнными папками', t.result);

    t = await runTool('copy_path', { from: 'sub', to: 'sub-copy' }, { flags: { autoApproveWrites: true }, label: 'copy_path (папка)' });
    ok(t.result.ok && fs.existsSync(path.join(WS, 'sub-copy', 'code.txt')), 'copy_path рекурсивно копирует папку', t.result);
    const delNonEmpty = await startTool('delete_path', { path: 'sub-copy' }, { autoApproveWrites: true });
    ok(delNonEmpty.error && /не пуста/.test(delNonEmpty.error), 'delete_path не удаляет непустую папку без recursive', delNonEmpty);
    t = await runTool('delete_path', { path: 'sub-copy', recursive: true }, { flags: { autoApproveWrites: true }, label: 'delete_path (recursive)' });
    ok(t.result.ok && !fs.existsSync(path.join(WS, 'sub-copy')), 'delete_path удаляет папку с содержимым при recursive', t.result);
    const delRoot = await startTool('delete_path', { path: EXTRA }, { autoApproveWrites: true });
    ok(delRoot.error && /корень/.test(delRoot.error), 'delete_path запрещает удалять корень разрешённой папки', delRoot);
    fs.writeFileSync(path.join(WS, 'to-delete.txt'), 'x', 'utf8');
    let delAsk = await startTool('delete_path', { path: 'to-delete.txt' });
    ok(delAsk.status === 'awaiting_approval', 'delete_path по умолчанию просит подтверждение', delAsk);
    delAsk = await decide(delAsk.id, true);
    delAsk = await waitTask(delAsk.id);
    ok(delAsk.result.ok && delAsk.result.result.deleted && !fs.existsSync(path.join(WS, 'to-delete.txt')), 'delete_path удаляет файл после подтверждения', delAsk.result);
    t = await runTool('delete_path', { path: path.join(EXTRA, 'moved-shared.txt') }, { flags: { autoApproveWrites: true }, label: 'delete_path (доп. корень)' });
    ok(t.result.ok && !fs.existsSync(path.join(EXTRA, 'moved-shared.txt')), 'delete_path удаляет файл в дополнительной папке', t.result);

    console.log('\n[Terminal]');
    const cmd = `Write-Output 'Привет из PowerShell'; Write-Output (Get-Location).Path; node -e "console.log('Node-Привет')"; python -c "print('Python-Привет')"`;
    t = await runTool('run_command', { command: cmd }, { approve: true, label: 'run_command' });
    ok(t.result.ok && t.result.result.exit_code === 0, 'run_command выполняется после подтверждения', t.result);
    ok(t.result.result.stdout.includes('Привет из PowerShell'), 'stdout: кириллица PowerShell', t.result.result.stdout);
    ok(t.result.result.stdout.includes('Node-Привет'), 'stdout: кириллица Node', t.result.result.stdout);
    ok(t.result.result.stdout.includes('Python-Привет'), 'stdout: кириллица Python', t.result.result.stdout);
    ok(t.result.result.stdout.includes(WS), 'cwd по умолчанию = рабочая папка', t.result.result.stdout);

    t = await runTool('run_command', { command: `Write-Error 'бум'; exit 7` }, { flags: { autoApproveTerminal: true }, label: 'run_command (exit 7)' });
    ok(t.result.ok && t.result.result.exit_code === 7 && t.result.result.stderr.includes('бум'), 'run_command возвращает exit code и stderr', t.result);

    const startedSleep = Date.now();
    t = await runTool('run_command', { command: 'Start-Sleep -Seconds 6', timeout_ms: 1000 }, { flags: { autoApproveTerminal: true }, label: 'run_command (timeout)' });
    ok(t.result.ok && t.result.result.timed_out === true && Date.now() - startedSleep < 6000, 'run_command останавливается по таймауту', { elapsed: Date.now() - startedSleep, res: t.result });

    let longTask = await startTool('run_command', { command: 'Start-Sleep -Seconds 30; Write-Output done', timeout_ms: 60000 }, { autoApproveTerminal: true });
    await sleep(400);
    const cancelRes = await api('POST', '/api/cancel', {});
    ok(cancelRes.data.ok && cancelRes.data.cancelled >= 1, '/api/cancel останавливает задачу', cancelRes.data);
    longTask = await waitTask(longTask.id, 8000);
    ok(longTask.status === 'cancelled' && longTask.result && longTask.result.ok === false, 'остановленная команда получает статус cancelled', longTask);

    console.log('\n[Apps & screen]');
    t = await runTool('open_app', { file: 'cmd.exe', args: ['/c', 'exit', '0'] }, { flags: { autoApproveTerminal: true }, label: 'open_app' });
    ok(t.result.ok && t.result.result.launched === true && t.result.result.file === 'cmd.exe', 'open_app запускает программу', t.result);
    ok(t.result.result.pid === null || typeof t.result.result.pid === 'number', 'open_app возвращает pid или null', t.result.result);

    t = await runTool('screenshot_screen', { mode: 'full' }, { label: 'screenshot_screen' });
    ok(t.result.ok && fs.existsSync(t.result.result.file) && fs.statSync(t.result.result.file).size > 1000, 'screenshot_screen сохраняет PNG', t.result);
    ok(t.result.result.width > 0 && t.result.result.height > 0, 'screenshot_screen возвращает размеры', t.result.result);
    const shotName = path.basename(t.result.result.file);
    const img = await api('GET', '/api/image?name=' + encodeURIComponent(shotName));
    ok(img.data.ok && img.data.mime === 'image/png' && img.data.data_base64.length > 500, '/api/image отдаёт скриншот', { ok: img.data.ok, len: img.data.data_base64 && img.data.data_base64.length });

    console.log('\n[Browser]');
    t = await runTool('browser_open', { url: `http://127.0.0.1:${sitePort}/` }, { flags: { autoApproveBrowser: true }, label: 'browser_open' });
    ok(t.result.ok && t.result.result.title === 'Тестовая страница', 'browser_open открывает страницу в отдельном Chrome', t.result);

    t = await runTool('browser_snapshot', {}, { label: 'browser_snapshot' });
    ok(t.result.ok && t.result.result.title === 'Тестовая страница', 'browser_snapshot читает заголовок', t.result);
    const lines = t.result.result.elements;
    const inputLine = lines.find((l) => l.includes('<input') && l.includes('Имя'));
    const btnLine = lines.find((l) => l.includes('<button') && l.includes('Поздороваться'));
    ok(!!inputLine && !!btnLine, 'browser_snapshot находит поле и кнопку', lines);
    const inputRef = /^(e\d+)/.exec(inputLine)[1];
    const btnRef = /^(e\d+)/.exec(btnLine)[1];

    t = await runTool('browser_click', { ref: inputRef }, { flags: { autoApproveBrowser: true }, label: 'browser_click (focus)' });
    ok(t.result.ok, 'browser_click кликает по ref', t.result);

    t = await runTool('browser_fill', { ref: inputRef, text: 'Мир' }, { flags: { autoApproveBrowser: true }, label: 'browser_fill' });
    ok(t.result.ok && t.result.result.chars === 3, 'browser_fill вводит текст', t.result);

    t = await runTool('browser_click', { ref: btnRef }, { flags: { autoApproveBrowser: true }, label: 'browser_click (button)' });
    ok(t.result.ok, 'browser_click нажимает кнопку', t.result);

    t = await runTool('browser_snapshot', {}, { label: 'browser_snapshot (after click)' });
    ok(t.result.ok && t.result.result.text.includes('Привет, Мир'), 'страница отреагировала на ввод и клик', t.result.result.text);

    t = await runTool('browser_screenshot', { full_page: false }, { label: 'browser_screenshot' });
    ok(t.result.ok && fs.existsSync(t.result.result.file) && fs.statSync(t.result.result.file).size > 1000, 'browser_screenshot сохраняет PNG', t.result);

    t = await runTool('browser_press', { key: 'Tab' }, { flags: { autoApproveBrowser: true }, label: 'browser_press' });
    ok(t.result.ok && t.result.result.pressed === 'Tab', 'browser_press нажимает клавишу', t.result);

    t = await runTool('browser_tabs', {}, { label: 'browser_tabs' });
    ok(t.result.ok && t.result.result.tabs.length === 1 && t.result.result.tabs[0].active === true, 'browser_tabs показывает активную вкладку', t.result);

    t = await runTool('browser_click', { ref: btnRef }, { approve: false, label: 'browser_click (deny)' });
    ok(t.status === 'denied' && t.result && !t.result.ok, 'browser_click без автозапуска требует подтверждения и может быть отклонён', t);

    t = await runTool('browser_close_tab', {}, { flags: { autoApproveBrowser: true }, label: 'browser_close_tab' });
    ok(t.result.ok && t.result.result.tabs_left === 0, 'browser_close_tab закрывает вкладку', t.result);

    console.log(`\nALL TESTS PASSED: ${passed}`);
    const shutdown = await api('POST', '/api/shutdown', {});
    ok(shutdown.data.ok, 'shutdown принят', shutdown.data);
    await sleep(1200);
  } catch (e) {
    console.error('\nTEST ERROR:', e.message);
    console.error('\n--- server log ---\n' + serverLog.slice(-6000));
    process.exitCode = 1;
    try {
      server.kill();
    } catch { /* ignore */ }
  } finally {
    try { site.close(); } catch { /* ignore */ }
    await sleep(800);
    try { if (!server.killed) server.kill(); } catch { /* ignore */ }
  }
})();
