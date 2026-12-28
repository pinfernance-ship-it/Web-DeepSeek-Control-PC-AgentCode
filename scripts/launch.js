'use strict';

/* Однокликовый запуск PC Bridge:
   - проверяет, не запущен ли мост уже (и не занят ли порт другим приложением);
   - запускает src/server.js в этом же окне;
   - после готовности открывает chat.deepseek.com в Chrome;
   - при первом запуске подсказывает, как загрузить расширение, и ждёт его подключения;
   - один раз создаёт ярлык на рабочем столе. */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const config = require('../src/config');
const { statePath, readState } = require('../src/state');

const CHAT_URL = 'https://chat.deepseek.com/';
const stateFile = statePath(config.ROOT, config.port);
const serverEntry = path.join(config.ROOT, 'src', 'server.js');
const extensionDir = path.join(config.ROOT, 'extension');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function probeHealth(timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    const req = http.request({
      host: '127.0.0.1',
      port: config.port,
      path: '/api/health',
      method: 'GET',
      headers: { 'X-Bridge-Token': config.token, 'X-PC-Bridge-Client': 'launcher' },
      timeout: timeoutMs || 1500,
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (raw.length < 4096) raw += chunk;
      });
      res.on('end', () => {
        let data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
        if (res.statusCode === 200 && data && data.ok === true && data.name === 'PC Bridge') {
          finish({ kind: 'ours', health: data });
        } else if (res.statusCode === 401 && data && /токен/i.test(String(data.error || ''))) {
          finish({ kind: 'other-bridge', health: data });
        } else {
          finish({ kind: 'busy', status: res.statusCode });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      finish({ kind: 'busy' });
    });
    req.on('error', (e) => {
      if (e && (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET')) finish({ kind: 'free' });
      else finish({ kind: 'busy' });
    });
    req.end();
  });
}

function chromeExists() {
  return !!(config.chromePath && fs.existsSync(config.chromePath));
}

function openInChrome(url) {
  if (!chromeExists()) return false;
  try {
    const child = spawn(config.chromePath, [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* ignore */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function createDesktopShortcut() {
  if (!config.createDesktopShortcut || process.platform !== 'win32') return;
  const cmd = path.join(config.ROOT, 'start-bridge.cmd');
  const ico = path.join(config.ROOT, 'assets', 'pc-bridge.ico');
  if (!fs.existsSync(cmd)) return;
  const ps = [
    "$ErrorActionPreference='Stop'",
    "$desktop=[Environment]::GetFolderPath('Desktop')",
    "if (-not $desktop) { exit 0 }",
    "$lnk=Join-Path $desktop 'PC Bridge for DeepSeek.lnk'",
    "if (Test-Path -LiteralPath $lnk) { exit 0 }",
    "$ws=New-Object -ComObject WScript.Shell",
    "$s=$ws.CreateShortcut($lnk)",
    "$s.TargetPath=$env:PCB_CMD",
    "$s.WorkingDirectory=$env:PCB_ROOT",
    "$s.Description='PC Bridge for DeepSeek'",
    "if (Test-Path -LiteralPath $env:PCB_ICO) { $s.IconLocation=$env:PCB_ICO + ',0' }",
    "$s.Save()",
    "Write-Output 'created'",
  ].join('; ');
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      env: Object.assign({}, process.env, { PCB_CMD: cmd, PCB_ROOT: config.ROOT, PCB_ICO: ico }),
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    if (r.status === 0 && String(r.stdout || '').trim() === 'created') {
      console.log('  Создан ярлык на рабочем столе: PC Bridge for DeepSeek');
    }
  } catch { /* ярлык не критичен */ }
}

async function waitForExtension(maxMs) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (readState(stateFile).extensionSeen === true) return true;
    await sleep(400);
  }
  return false;
}

async function onboard() {
  const alreadySeen = readState(stateFile).extensionSeen === true;
  createDesktopShortcut();

  if (!config.openBrowserOnStart) {
    console.log('  Открытие Chrome отключено (openBrowserOnStart=false).');
    console.log('  Открой вручную: ' + CHAT_URL + ' (в Chrome с загруженным расширением).');
    return;
  }

  if (!chromeExists()) {
    console.log('  Google Chrome не найден. Открой в Chrome вручную: ' + CHAT_URL);
    return;
  }

  openInChrome(CHAT_URL);
  console.log('  Открыл chat.deepseek.com в Chrome.');

  if (!alreadySeen) {
    console.log('');
    console.log('  Похоже, расширение ещё не подключалось. Один раз загрузи его:');
    console.log('    1) открой в Chrome  chrome://extensions');
    console.log('    2) включи «Режим разработчика» (справа вверху)');
    console.log('    3) нажми «Загрузить распакованное расширение» и выбери папку:');
    console.log('       ' + extensionDir);
    console.log('    4) вернись на вкладку DeepSeek и нажми F5');
    console.log('');
    console.log('  Жду подключения расширения (до 30 секунд)...');
    const seen = await waitForExtension(30000);
    if (seen) {
      console.log('  ✓ Расширение на связи. Дальше всё работает в чате DeepSeek.');
    } else {
      console.log('  Пока расширение не подключилось. Загрузи его по шагам выше —');
      console.log('  когда оно появится в Chrome, мост сам напишет «Расширение Chrome подключилось».');
    }
  } else {
    console.log('  Расширение уже подключалось ранее. Если панели нет — проверь chrome://extensions и нажми F5.');
  }
}

async function main() {
  let probe = await probeHealth(1500);

  if (probe.kind === 'ours') {
    console.log('');
    console.log(`  Мост уже запущен (версия ${probe.health.version || '?'}).`);
    console.log(`  Рабочая папка: ${probe.health.workspace || '?'}`);
    console.log('  Перезапускать его не нужно. Открываю чат...');
    await onboard();
    console.log('');
    return 10; // уже запущен: start-bridge.cmd не должен писать «Bridge stopped»
  }

  if (probe.kind === 'other-bridge') {
    console.log('');
    console.log(`  Порт ${config.port} занят другим экземпляром PC Bridge с другим токеном.`);
    console.log('  Закрой старое окно моста (или перезапусти компьютер) и запусти снова.');
    return 1;
  }

  if (probe.kind !== 'free') {
    console.log('');
    console.log(`  Порт ${config.port} занят другой программой. Закрой её или поменяй port в config.json.`);
    return 1;
  }

  const child = spawn(process.execPath, [serverEntry], {
    cwd: config.ROOT,
    env: process.env,
    stdio: 'inherit',
  });

  let spawnError = null;
  child.on('error', (e) => { spawnError = e; });

  let started = null;
  for (let i = 0; i < 80 && child.exitCode === null && !spawnError; i++) {
    await sleep(250);
    const p = await probeHealth(800);
    if (p.kind === 'ours') { started = p; break; }
  }

  if (!started) {
    if (spawnError) console.error('  Не удалось запустить сервер: ' + spawnError.message);
    else console.error('  Сервер не ответил за 20 секунд. Смотри сообщения выше.');
    if (child.exitCode === null) {
      try { child.kill(); } catch { /* ignore */ }
    }
    return 1;
  }

  await onboard();

  return await new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      resolve(code === null ? (signal ? 1 : 0) : code);
    });
  });
}

/* Ctrl+C в консоли получает и сервер (он сам корректно завершается);
   лаунчер просто дожидается его выхода. */
process.on('SIGINT', () => {});
process.on('SIGTERM', () => {});

main().then((code) => {
  process.exitCode = code;
}).catch((e) => {
  console.error('Ошибка запуска: ' + String((e && e.stack) || e));
  process.exitCode = 1;
});
