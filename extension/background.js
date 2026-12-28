'use strict';

importScripts('config.js');

const BRIDGE_ORIGIN = 'http://127.0.0.1:' + self.PC_BRIDGE_CONFIG.port;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'pcbridge-api') return false;

  (async () => {
    try {
      const headers = {
        'X-Bridge-Token': self.PC_BRIDGE_CONFIG.token,
        'X-PC-Bridge-Client': 'extension',
      };
      const init = { method: msg.method || 'GET', headers, cache: 'no-store' };
      if (msg.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(msg.body);
      }
      const res = await fetch(BRIDGE_ORIGIN + msg.path, init);
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { ok: false, error: 'Некорректный ответ моста: ' + text.slice(0, 200) };
      }
      sendResponse({ httpStatus: res.status, data });
    } catch (e) {
      sendResponse({
        httpStatus: 0,
        data: { ok: false, error: 'Мост недоступен: ' + String((e && e.message) || e) },
      });
    }
  })();

  return true;
});
