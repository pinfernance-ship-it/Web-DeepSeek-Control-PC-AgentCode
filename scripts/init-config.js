'use strict';

/* Создаёт локальные config.json и extension/config.js при первом запуске
   из GitHub: генерирует случайный токен и рабочую папку пользователя.
   Уже существующие конфиги не затирает, но синхронизирует порт/токен
   в extension/config.js с config.json. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const configPath = path.join(ROOT, 'config.json');
const extConfigPath = path.join(ROOT, 'extension', 'config.js');

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

function defaultWorkspace() {
  const home = process.env.USERPROFILE || os.homedir();
  return path.join(home, 'PC-Bridge-Workspace');
}

let cfg = null;
if (fs.existsSync(configPath)) {
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    console.error('Не удалось прочитать config.json: ' + e.message);
    process.exit(1);
  }
}

if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
  const ws = defaultWorkspace();
  fs.mkdirSync(ws, { recursive: true });
  cfg = {
    port: 17321,
    token: newToken(),
    workspace: ws,
    extraRoots: [],
    screenshotsDir: path.join(ROOT, 'screenshots'),
    browserProfileDir: path.join(ROOT, 'browser-profile'),
    openBrowserOnStart: true,
    createDesktopShortcut: true,
    maxResultChars: 10000,
    defaultCommandTimeoutMs: 120000,
    maxCommandTimeoutMs: 600000,
    githubToken: '',
    githubRepo: '',
  };
  writeJson(configPath, cfg);
  console.log('Создан config.json');
  console.log('  Рабочая папка: ' + ws);
  console.log('  Токен: сгенерирован случайно (хранится только локально).');
} else {
  let changed = false;
  if (!cfg.token || /^(?:<.*>|your|changeme|token|placeholder)/i.test(String(cfg.token).trim())) {
    cfg.token = newToken();
    changed = true;
    console.log('В config.json сгенерирован новый токен.');
  }
  if (!cfg.port) {
    cfg.port = 17321;
    changed = true;
  }
  if (!cfg.workspace) {
    const ws = defaultWorkspace();
    fs.mkdirSync(ws, { recursive: true });
    cfg.workspace = ws;
    changed = true;
    console.log('В config.json задана рабочая папка: ' + ws);
  }
  if (cfg.openBrowserOnStart === undefined) {
    cfg.openBrowserOnStart = true;
    changed = true;
  }
  if (cfg.createDesktopShortcut === undefined) {
    cfg.createDesktopShortcut = true;
    changed = true;
  }
  if (changed) writeJson(configPath, cfg);
}

const port = Number(process.env.PC_BRIDGE_PORT || cfg.port || 17321);
const token = String(process.env.PC_BRIDGE_TOKEN || cfg.token);
const wanted = 'self.PC_BRIDGE_CONFIG = {\n  port: ' + port + ',\n  token: ' + JSON.stringify(token) + '\n};\n';
let current = '';
try { current = fs.readFileSync(extConfigPath, 'utf8'); } catch { /* файла ещё нет */ }
if (current !== wanted) {
  fs.mkdirSync(path.dirname(extConfigPath), { recursive: true });
  fs.writeFileSync(extConfigPath, wanted, 'utf8');
  console.log('Обновлён extension/config.js (порт и токен синхронизированы с config.json).');
}
