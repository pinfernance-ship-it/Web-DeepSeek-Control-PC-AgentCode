'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const fileConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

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

const config = {
  ROOT,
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
};

module.exports = config;
