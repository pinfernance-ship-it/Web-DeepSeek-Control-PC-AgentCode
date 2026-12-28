'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_FILE = process.env.PC_BRIDGE_CONFIG_FILE
  ? path.resolve(process.env.PC_BRIDGE_CONFIG_FILE)
  : path.join(ROOT, 'config.json');
const fileConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));

function findChrome() {
  const candidates = [
    process.env.PC_BRIDGE_CHROME,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[1] || 'chrome.exe';
}

function parseExtraRoots() {
  if (process.env.PC_BRIDGE_EXTRA_ROOTS !== undefined) {
    return String(process.env.PC_BRIDGE_EXTRA_ROOTS)
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => path.resolve(s));
  }
  const list = Array.isArray(fileConfig.extraRoots) ? fileConfig.extraRoots : [];
  return list
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .map((s) => path.resolve(ROOT, s));
}

/* Запись токена GitHub в config.json (используется окном «Настройки»).
   Пустая строка удаляет поле githubToken. Остальные поля не трогаем. */
function writeGithubToken(token) {
  let data = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
  } catch { data = {}; }
  const value = String(token || '').trim();
  if (value) data.githubToken = value;
  else delete data.githubToken;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

const envGithubToken = String(process.env.PC_BRIDGE_GITHUB_TOKEN || '').trim();
const fileGithubToken = typeof fileConfig.githubToken === 'string' ? fileConfig.githubToken.trim() : '';

const config = {
  ROOT,
  CONFIG_FILE,
  port: Number(process.env.PC_BRIDGE_PORT || fileConfig.port),
  token: String(process.env.PC_BRIDGE_TOKEN || fileConfig.token),
  workspace: path.resolve(process.env.PC_BRIDGE_WORKSPACE || fileConfig.workspace),
  extraRoots: parseExtraRoots(),
  screenshotsDir: path.resolve(process.env.PC_BRIDGE_SCREENSHOTS || fileConfig.screenshotsDir || path.join(ROOT, 'screenshots')),
  browserProfileDir: path.resolve(process.env.PC_BRIDGE_BROWSER_PROFILE || fileConfig.browserProfileDir || path.join(ROOT, 'browser-profile')),
  chromePath: findChrome(),
  openBrowserOnStart: process.env.PC_BRIDGE_NO_OPEN === '1' ? false : fileConfig.openBrowserOnStart !== false,
  createDesktopShortcut: process.env.PC_BRIDGE_NO_SHORTCUT === '1' ? false : fileConfig.createDesktopShortcut !== false,
  maxResultChars: Number(fileConfig.maxResultChars || 10000),
  defaultCommandTimeoutMs: Number(fileConfig.defaultCommandTimeoutMs || 120000),
  maxCommandTimeoutMs: Number(fileConfig.maxCommandTimeoutMs || 600000),
  githubEnvToken: envGithubToken,
  githubConfigToken: fileGithubToken,
  githubTokenSource: envGithubToken ? 'env' : (fileGithubToken ? 'config' : ''),
  githubApiBase: String(process.env.PC_BRIDGE_GITHUB_API || fileConfig.githubApiBase || 'https://api.github.com').trim().replace(/\/+$/, ''),
  githubRepo: String(process.env.PC_BRIDGE_GITHUB_REPO || fileConfig.githubRepo || '').trim(),
  writeGithubToken,
};

module.exports = config;
