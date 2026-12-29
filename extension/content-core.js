'use strict';

/* PC Bridge — ядро: состояние, утилиты, запросы к мосту через background.js */

(() => {
  if (window.__pcBridge && window.__pcBridge.coreLoaded) return;
  const PCB = (window.__pcBridge = window.__pcBridge || {});
  PCB.coreLoaded = true;

  PCB.TOOL_NAMES = [
    'list_dir', 'read_file', 'write_file', 'edit_file', 'search_text',
    'find_files', 'copy_path', 'move_path', 'delete_path',
    'run_command', 'open_app',
    'browser_open', 'browser_snapshot', 'browser_click', 'browser_fill', 'browser_press',
    'browser_tabs', 'browser_switch_tab', 'browser_close_tab', 'browser_screenshot',
    'screenshot_screen',
    'github_list_repos', 'github_repo_info', 'github_list_dir', 'github_read_file',
    'github_search_code', 'github_list_commits', 'github_list_branches',
    'github_list_issues', 'github_get_issue', 'github_create_issue',
    'github_write_file', 'github_delete_file', 'github_create_branch',
    'github_create_pull_request',
  ];

  PCB.MAX_STEPS = 80;
  PCB.REPLY_TIMEOUT_MS = 300000;
  PCB.TOOL_TIMEOUT_MS = 660000;
  PCB.MAX_CHAT_RESULT_CHARS = 10500;
  PCB.HEALTH_INTERVAL_MS = 4000;

  /* Пауза перед отправкой результата инструмента: 5 с базы + 1 с на 300 символов,
     случайный разброс ±20%, но не больше 20 секунд. */
  PCB.RESULT_PAUSE_ENABLED = true;
  PCB.RESULT_PAUSE_BASE_MS = 5000;
  PCB.RESULT_PAUSE_CHARS_PER_SEC = 300;
  PCB.RESULT_PAUSE_JITTER = 0.2;
  PCB.RESULT_PAUSE_MAX_MS = 20000;
  PCB.computeResultPauseMs = (chars, rand) => {
    if (PCB.RESULT_PAUSE_ENABLED === false) return 0;
    const n = Math.max(0, Number(chars) || 0);
    const base = PCB.RESULT_PAUSE_BASE_MS + (n / PCB.RESULT_PAUSE_CHARS_PER_SEC) * 1000;
    const r = typeof rand === 'number' ? Math.min(1, Math.max(0, rand)) : Math.random();
    const jitter = 1 + (r * 2 - 1) * PCB.RESULT_PAUSE_JITTER;
    const ms = Math.round(base * jitter);
    return Math.max(0, Math.min(PCB.RESULT_PAUSE_MAX_MS, ms));
  };

  PCB.state = {
    connected: false,
    healthChecked: false,
    contextDead: false,
    armed: false,
    busy: false,
    runId: 0,
    phase: 'Ожидание задачи',
    stepCount: 0,
    resultSeq: 0,
    autoApproveTerminal: false,
    autoApproveBrowser: false,
    autoApproveWrites: false,
    health: null,
    currentApproval: null,
    logs: [],
    collapsed: false,
    internalSending: false,
    modalBusy: false,
    promptInChat: false,
    promptSending: false,
    promptOverrideUntil: 0,
    lastUrl: location.href,
    githubConfigured: false,
    githubSelected: '',
    githubRepos: [],
    githubReposLoaded: false,
    githubLoading: false,
    githubError: '',
    githubAuth: null,
    githubSettingsLoading: false,
    githubSettingsMsg: '',
    githubSettingsMsgType: '',
    bridgeInfo: null,
    bridgeSettings: null,
    generalSettingsSaving: false,
    generalSettingsMsg: '',
    generalSettingsMsgType: '',
    promptSettingsSaving: false,
    promptSettingsMsg: '',
    promptSettingsMsgType: '',
    promptConfirmAction: null,
    resultPauseEnabled: true,
    resultPauseCharsPerSec: 300,
  };

  /* ---------- сайт и режим чата ---------- */

  /* Расширение работает в двух веб-чатах: DeepSeek (chat.deepseek.com) и
     Google AI Mode (google.com/search?udm=50... или google.com/aimode).
     На обычном поиске Google панель не запускается, пока не откроется AI Mode. */
  const SITE_HOST = String((location && location.hostname) || '').toLowerCase();

  PCB.site = {
    isGoogle() {
      return /(^|\.)google\./.test(SITE_HOST);
    },
    isDeepSeek() {
      return /(^|\.)deepseek\.com$/.test(SITE_HOST);
    },
    isAiMode() {
      if (!PCB.site.isGoogle()) return false;
      try {
        const p = location.pathname || '';
        if (/^\/aimode(?:\/|$)/.test(p)) return true;
        if (/^\/search(?:\/|$)/.test(p) && /[?&]udm=50(?:&|#|$)/.test(location.search || '')) return true;
        if (document.querySelector('#aim-chrome-initial-inline-async-container, div.CKgc1d[jsname="CS7uPe"], div.mZJni[jsname="KFl8ub"], textarea.ITIRGe')) return true;
      } catch { /* ignore */ }
      return false;
    },
    isGoogleAi() {
      return PCB.site.isGoogle() && PCB.site.isAiMode();
    },
  };

  PCB.chatName = () => (PCB.site.isGoogle() ? 'Google AI Mode' : 'DeepSeek');

  PCB.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  PCB.shorten = (s, n) => {
    const str = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return str.length > n ? str.slice(0, Math.max(0, n - 1)) + '…' : str;
  };

  PCB.basename = (p) => String(p || '').split(/[\\/]/).pop() || '';

  PCB.nowTime = () => {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  };

  PCB.log = (text, type) => {
    const entry = { t: PCB.nowTime(), text: String(text), type: type || 'info' };
    const st = PCB.state;
    st.logs.push(entry);
    if (st.logs.length > 250) st.logs.shift();
    try { console.log('[PC Bridge]', entry.text); } catch { /* ignore */ }
    if (typeof PCB.onLog === 'function') PCB.onLog(entry);
  };

  PCB.bridgeApi = (method, path, body) => new Promise((resolve) => {
    const st = PCB.state;
    if (st.contextDead) {
      resolve({ httpStatus: 0, data: { ok: false, error: 'Расширение перезагружено — обнови страницу (F5).' } });
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'pcbridge-api', method, path, body }, (resp) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) {
          const msg = String(lastErr.message || lastErr);
          if (/context invalidated/i.test(msg)) st.contextDead = true;
          resolve({ httpStatus: 0, data: { ok: false, error: 'Фон расширения недоступен: ' + msg } });
          return;
        }
        resolve(resp || { httpStatus: 0, data: { ok: false, error: 'Нет ответа от фона расширения.' } });
      });
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/context invalidated/i.test(msg)) st.contextDead = true;
      resolve({ httpStatus: 0, data: { ok: false, error: msg } });
    }
  });

  PCB.loadStored = () => new Promise((resolve) => {
    const st = PCB.state;
    try {
      chrome.storage.local.get(['pcb_auto_terminal', 'pcb_auto_browser', 'pcb_auto_writes', 'pcb_collapsed'], (res) => {
        if (chrome.runtime.lastError) { resolve(); return; }
        const r = res || {};
        st.autoApproveTerminal = r.pcb_auto_terminal === true;
        st.autoApproveBrowser = r.pcb_auto_browser === true;
        st.autoApproveWrites = r.pcb_auto_writes === true;
        st.collapsed = r.pcb_collapsed === true;
        resolve();
      });
    } catch {
      resolve();
    }
  });

  PCB.saveStored = () => {
    const st = PCB.state;
    try {
      chrome.storage.local.set({
        pcb_auto_terminal: st.autoApproveTerminal,
        pcb_auto_browser: st.autoApproveBrowser,
        pcb_auto_writes: st.autoApproveWrites,
        pcb_collapsed: st.collapsed,
      });
    } catch { /* ignore */ }
  };
})();
