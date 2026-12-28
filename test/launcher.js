'use strict';

/* Проверка однокликового запуска (scripts/launch.js):
   первый запуск, учёт подключения расширения, повторный запуск, остановка,
   занятый порт. Chrome и ярлык отключены через переменные окружения. */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = 'C:\\Temp\\opencode\\pcbridge-launcher-test';
const PORT = 17431;
const TOKEN = 'launcher-test-token-123456';
const STATE = path.join(TMP, 'state.json');
const BASE = 'http://127.0.0.1:' + PORT;

let passed = 0;
let failed = 0;

function ok(cond, name, extra) {
  if (cond) {
    passed++;
    console.log('  PASS  ' + name);
  } else {
    failed++;
    console.log('  FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function env() {
  return Object.assign({}, process.env, {
    PC_BRIDGE_PORT: String(PORT),
    PC_BRIDGE_TOKEN: TOKEN,
    PC_BRIDGE_WORKSPACE: path.join(TMP, 'workspace'),
    PC_BRIDGE_EXTRA_ROOTS: '',
    PC_BRIDGE_SCREENSHOTS: path.join(TMP, 'shots'),
    PC_BRIDGE_BROWSER_PROFILE: path.join(TMP, 'profile'),
    PC_BRIDGE_STATE_FILE: STATE,
    PC_BRIDGE_NO_OPEN: '1',
    PC_BRIDGE_NO_SHORTCUT: '1',
  });
}

function startLauncher() {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'launch.js')], {
    cwd: ROOT,
    env: env(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = { text: '', exited: false, code: null };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { out.text += d; });
  child.stderr.on('data', (d) => { out.text += d; });
  child.on('exit', (code) => { out.exited = true; out.code = code; });
  return { child, out };
}

async function waitUntil(fn, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(100);
  }
  throw new Error('Timeout: ' + label);
}

function request(method, urlPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(BASE + urlPath, { method, headers: headers || {} }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(raw); } catch { /* ignore */ }
        resolve({ status: res.statusCode, data, raw });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

(async () => {
  console.log('\n[Однокликовый запуск]');
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(TMP, 'workspace'), { recursive: true });
  fs.mkdirSync(path.join(TMP, 'shots'), { recursive: true });

  let first = null;
  let dummy = null;
  try {
    /* 1. Первый запуск: поднимает мост, но не открывает Chrome (env). */
    first = startLauncher();
    await waitUntil(() => first.out.text.includes('Открытие Chrome отключено') || first.out.exited, 15000, 'first launch');
    ok(!first.out.exited, 'первый запуск оставляет мост работать');
    ok(first.out.text.includes('PC Bridge запущен'), 'сервер запущен через лаунчер', first.out.text.slice(0, 500));
    ok(first.out.text.includes('Открытие Chrome отключено'), 'режим без открытия Chrome учтён');
    ok(!first.out.text.includes('Расширение Chrome подключилось'), 'собственный опрос лаунчера не выдаётся за подключение расширения', first.out.text.slice(-500));

    const health = await request('GET', '/api/health', { 'X-Bridge-Token': TOKEN });
    ok(health.status === 200 && health.data && health.data.ok === true && health.data.name === 'PC Bridge', 'здоровье моста отвечает через лаунчер', health);

    ok(!fs.existsSync(STATE), 'обычный опрос health не считается подключением расширения');

    /* 2. Запрос с заголовком расширения отмечает extensionSeen. */
    const extHealth = await request('GET', '/api/health', { 'X-Bridge-Token': TOKEN, 'X-PC-Bridge-Client': 'extension' });
    ok(extHealth.status === 200, 'health с заголовком расширения принят');
    const saved = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    ok(saved.extensionSeen === true, 'подключение расширения записано в файл состояния', saved);

    /* 3. Повторный запуск видит уже работающий мост и не плодит второй. */
    const second = startLauncher();
    await waitUntil(() => second.out.exited, 10000, 'second launch');
    ok(second.out.code === 10, 'повторный запуск завершается успешно (код 10 = уже запущен)', { code: second.out.code, text: second.out.text });
    ok(second.out.text.includes('Мост уже запущен'), 'повторный запуск сообщает, что мост уже работает', second.out.text);
    ok(!second.out.text.includes('Порт') && !second.out.text.includes('EADDRINUSE'), 'повторный запуск не пытается занять порт заново');

    /* 4. Остановка моста через API. */
    const stop = await request('POST', '/api/shutdown', { 'X-Bridge-Token': TOKEN });
    ok(stop.status === 200 && stop.data && stop.data.ok === true, 'мост принимает команду остановки');
    await waitUntil(() => first.out.exited, 8000, 'first launch exit');
    ok(first.out.code === 0, 'лаунчер завершается вместе с мостом', { code: first.out.code });
    first = null;

    /* 5. Порт занят чужой программой. */
    dummy = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true,"name":"Other"}');
    });
    await new Promise((resolve) => dummy.listen(PORT, '127.0.0.1', resolve));
    const third = startLauncher();
    await waitUntil(() => third.out.exited, 10000, 'third launch');
    ok(third.out.code === 1, 'занятый чужим приложением порт даёт ошибку', { code: third.out.code, text: third.out.text });
    ok(third.out.text.includes('занят другой программой'), 'сообщение о занятом порте понятное', third.out.text);

    /* 6. Порт занят другим PC Bridge с другим токеном (401 на health). */
    await new Promise((resolve) => dummy.close(resolve));
    dummy = http.createServer((req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Неверный или отсутствующий токен моста.' }));
    });
    await new Promise((resolve) => dummy.listen(PORT, '127.0.0.1', resolve));
    const fourth = startLauncher();
    await waitUntil(() => fourth.out.exited, 10000, 'fourth launch');
    ok(fourth.out.code === 1 && fourth.out.text.includes('другим экземпляром PC Bridge'), 'чужой токен моста распознан отдельно', fourth.out.text);
  } catch (e) {
    failed++;
    console.log('  FAIL  исключение: ' + e.message);
  } finally {
    if (first && first.child && !first.out.exited) {
      try { first.child.kill(); } catch { /* ignore */ }
    }
    if (dummy) { try { dummy.close(); } catch { /* ignore */ } }
    await sleep(300);
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  console.log('\n' + (failed === 0 ? 'ALL LAUNCHER TESTS PASSED: ' + passed : 'LAUNCHER TESTS FAILED: passed ' + passed + ', failed ' + failed));
  process.exit(failed === 0 ? 0 : 1);
})();
