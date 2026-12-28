'use strict';

/* Небольшой локальный файл состояния (без секретов): нужен, чтобы лаунчер
   знал, подключалось ли уже расширение Chrome на этом порту. */

const fs = require('fs');
const path = require('path');

function statePath(root, port) {
  return process.env.PC_BRIDGE_STATE_FILE || path.join(root, `.pcbridge-state-${port}.json`);
}

function readState(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function markExtensionSeen(file) {
  const state = readState(file);
  if (state.extensionSeen === true) return;
  state.extensionSeen = true;
  state.firstSeenAt = new Date().toISOString();
  try {
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch { /* не критично */ }
}

function setSelectedRepo(file, repo) {
  const state = readState(file);
  const value = String(repo || '').trim();
  if (value) state.selectedRepo = value;
  else delete state.selectedRepo;
  try {
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch { /* не критично */ }
  return value;
}

module.exports = { statePath, readState, markExtensionSeen, setSelectedRepo };
