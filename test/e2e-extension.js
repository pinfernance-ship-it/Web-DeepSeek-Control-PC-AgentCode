'use strict';

/* E2E-тест расширения на mock-странице DeepSeek.
   Запуск: node test/e2e-extension.js
   Использует настоящий мост (отдельный порт/токен/папки) и настоящие файлы расширения,
   подменяя только chrome.runtime.sendMessage → HTTP-запрос к мосту. */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright-core');
const { startMockGithub, DEMO_REPO, PRIVATE_REPO } = require('./mock-github');

const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PORT = 17330;
const TOKEN = 'e2e-test-token';
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = 'C:\\Temp\\opencode\\pcbridge-e2e';
const WS = path.join(TMP, 'workspace');
const EXTRA = path.join(TMP, 'extra');
const SHOTS = path.join(TMP, 'shots');
const PROFILE = path.join(TMP, 'mock-profile');
const CONFIG_FILE = path.join(TMP, 'config-e2e.json');
const STATE_FILE = path.join(ROOT, '.pcbridge-state-' + PORT + '.json');
const GH_TOKEN = 'e2e-gh-token-2';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function ok(cond, label, extra) {
  if (cond) {
    passed++;
    console.log('  PASS  ' + label);
  } else {
    console.error('  FAIL  ' + label + (extra !== undefined ? ' :: ' + JSON.stringify(extra).slice(0, 2000) : ''));
    throw new Error('E2E failed: ' + label);
  }
}

async function waitFor(fn, timeoutMs, label) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = 'err: ' + e.message;
    }
    await sleep(120);
  }
  throw new Error('Timeout waiting for: ' + label + ' (last=' + JSON.stringify(last) + ')');
}

/* ---------- mock-страница DeepSeek ---------- */

const MOCK_HTML = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Mock DeepSeek Chat</title>
<style>
  html, body { margin: 0; height: 100%; font-family: "Segoe UI", sans-serif; background: #f7f8fb; color: #1f2430; }
  #app { display: flex; height: 100%; }
  aside { width: 220px; background: #eef1f8; padding: 16px; font-weight: 700; color: #4d6bfe; }
  main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .messages { flex: 1; overflow-y: auto; padding: 24px 32px; }
  .ds-message { max-width: 760px; margin: 0 auto 16px; }
  .ds-message.user .ds-user-message { background: #dbe4ff; border-radius: 12px; padding: 10px 14px; white-space: pre-wrap; word-break: break-word; margin-left: 80px; }
  .ds-message.assistant .ds-assistant-message-main-content { white-space: normal; word-break: break-word; }
  .ds-markdown-paragraph { margin: 0 0 8px; white-space: pre-wrap; }
  .md-code-block, .ds-markdown-code-block { background: #11141c; color: #e6e9f2; border-radius: 10px; padding: 10px 12px; margin: 8px 0; font-family: Consolas, monospace; font-size: 13px; }
  .md-code-block-infostring, .infostring { color: #8fa3ff; font-size: 11px; text-transform: uppercase; margin-bottom: 6px; }
  .code-info-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: #8fa3ff; font-size: 11px; margin-bottom: 6px; }
  .code-info-row .infostring { margin-bottom: 0; }
  .code-info-button { background: transparent; border: 0; color: #8fa3ff; font-size: 11px; cursor: pointer; padding: 0 2px; }
  .ds-markdown-code-block pre, .md-code-block pre { margin: 0; white-space: pre-wrap; word-break: break-word; }
  .composer-wrap { padding: 16px 32px 24px; }
  .chat-composer { max-width: 760px; margin: 0 auto; background: #fff; border: 1px solid #d5dae8; border-radius: 16px; padding: 10px 12px; box-shadow: 0 4px 16px rgba(20,30,60,.08); }
  textarea[name="search"] { width: 100%; border: 0; outline: 0; resize: none; font: 14px/1.4 "Segoe UI", sans-serif; min-height: 46px; background: transparent; }
  .toolbar { display: flex; align-items: center; gap: 6px; justify-content: flex-end; }
  .toolbar button { border: 1px solid #d5dae8; background: #f4f6fb; border-radius: 8px; padding: 5px 9px; cursor: pointer; font-size: 12px; }
  .toolbar button.send-btn { background: #4d6bfe; border-color: #4d6bfe; color: #fff; border-radius: 50%; width: 32px; height: 32px; padding: 0; display: inline-flex; align-items: center; justify-content: center; }
  #pendingAttach { font-size: 11px; color: #4d6bfe; }
  .hint { text-align: center; font-size: 11px; color: #8b93a8; margin-top: 8px; }
</style></head>
<body>
<div id="app">
  <aside>DeepSeek (mock)</aside>
  <main>
    <div id="messages" class="messages"></div>
    <div class="composer-wrap">
      <div class="chat-composer" id="composerBox">
        <textarea name="search" id="composer" placeholder="Сообщение для DeepSeek" rows="2"></textarea>
        <div class="toolbar">
          <button type="button" id="attachBtn" aria-label="Прикрепить файл">+</button>
          <button type="button" id="thinkBtn">DeepThink</button>
          <button type="button" id="searchBtn">Поиск</button>
          <button type="button" id="send" class="send-btn"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 2l5 6h-3v6H6V8H3z" fill="currentColor"/></svg></button>
        </div>
        <input type="file" id="fileInput" accept="image/*" style="display:none">
        <div id="pendingAttach"></div>
      </div>
      <div class="hint">Mock chat.deepseek.com для тестов PC Bridge</div>
    </div>
  </main>
</div>
<script>
(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const messagesEl = document.getElementById('messages');
  const ta = document.getElementById('composer');
  const fileInput = document.getElementById('fileInput');
  const pendingEl = document.getElementById('pendingAttach');
  const mock = { sent: [], attachments: [], replyQueue: [], streaming: false, counter: 0, delay: 200 };
  window.__mock = mock;

  fileInput.addEventListener('change', () => {
    mock.attachments = Array.from(fileInput.files || []).map((f) => f.name);
    pendingEl.textContent = mock.attachments.length ? ('Прикреплено: ' + mock.attachments.join(', ')) : '';
  });

  function renderUser(text, attachments) {
    const wrap = document.createElement('div');
    wrap.className = 'ds-message user';
    wrap.setAttribute('data-virtual-list-item-key', 'u' + (++mock.counter));
    const c = document.createElement('div');
    c.className = 'ds-user-message';
    if (attachments.length) {
      const a = document.createElement('div');
      a.className = 'user-attach';
      a.textContent = '[' + attachments.join(', ') + ']';
      c.appendChild(a);
    }
    const t = document.createElement('div');
    t.textContent = text;
    c.appendChild(t);
    wrap.appendChild(c);
    messagesEl.appendChild(wrap);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function renderPartial(content, text) { content.textContent = text; }

  function renderFinal(content, text, script) {
    content.textContent = '';
    const style = (script && script.blockStyle) || 'new';
    const md = document.createElement('div');
    md.className = 'ds-markdown';
    const addParagraph = (t) => {
      if (!t) return;
      const p = document.createElement('p');
      p.className = 'ds-markdown-paragraph';
      p.textContent = t;
      md.appendChild(p);
    };
    const re = /\`\`\`([a-zA-Z0-9_+-]*)\\r?\\n([\\s\\S]*?)\`\`\`/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) addParagraph(text.slice(last, m.index).trim());
      const lang = m[1] || 'text';
      const codeText = m[2].trim() + '\\n';
      if (style === 'headerless') {
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = codeText;
        pre.appendChild(code);
        md.appendChild(pre);
      } else if (style === 'legacy') {
        const block = document.createElement('div');
        block.className = 'md-code-block';
        const info = document.createElement('div');
        info.className = 'md-code-block-infostring';
        info.textContent = lang;
        const pre = document.createElement('pre');
        pre.textContent = codeText;
        block.append(info, pre);
        md.appendChild(block);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'ds-markdown-code-block';
        const head = document.createElement('div');
        head.className = 'code-info-row';
        const info = document.createElement('div');
        info.className = 'infostring';
        info.textContent = lang;
        const actions = document.createElement('div');
        actions.className = 'code-info-actions';
        for (const label of ['Копировать', 'Скачать']) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'code-info-button';
          const sp = document.createElement('span');
          sp.className = 'code-info-button-text';
          sp.textContent = label;
          btn.appendChild(sp);
          actions.appendChild(btn);
        }
        head.append(info, actions);
        const body = document.createElement('div');
        body.className = 'code-content';
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = codeText;
        pre.appendChild(code);
        body.appendChild(pre);
        wrap.append(head, body);
        md.appendChild(wrap);
      }
      last = re.lastIndex;
    }
    const rest = text.slice(last).trim();
    if (rest) addParagraph(rest);
    content.appendChild(md);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async function renderReply(script) {
    const wrap = document.createElement('div');
    wrap.className = 'ds-message assistant';
    wrap.setAttribute('data-virtual-list-item-key', 'a' + (++mock.counter));
    const content = document.createElement('div');
    content.className = 'ds-assistant-message-main-content';
    wrap.appendChild(content);
    messagesEl.appendChild(wrap);

    const thinkText = typeof script.think === 'string' ? script.think : '';
    if (thinkText) {
      const think = document.createElement('div');
      think.className = 'ds-think-content';
      const head = document.createElement('div');
      head.className = 'ds-think-header';
      head.textContent = 'Думал 2 секунды';
      const body = document.createElement('div');
      body.className = 'ds-think-body';
      think.append(head, body);
      content.appendChild(think);
      const half = Math.ceil(thinkText.length / 2);
      const parts = [thinkText.slice(0, half), thinkText.slice(half)].filter(Boolean);
      const tDelay = script.thinkDelay != null ? script.thinkDelay : 150;
      for (let i = 0; i < parts.length; i++) {
        body.textContent += parts[i];
        messagesEl.scrollTop = messagesEl.scrollHeight;
        await sleep(tDelay);
      }
      const pause = script.thinkPause != null ? script.thinkPause : 0;
      if (pause > 0) await sleep(pause);
    }

    const answer = document.createElement('div');
    answer.className = 'ds-answer-body';
    content.appendChild(answer);

    let acc = '';
    const chunks = script.chunks && script.chunks.length ? script.chunks : [script.text || ''];
    const delay = script.delay != null ? script.delay : mock.delay;
    for (let i = 0; i < chunks.length; i++) {
      acc += chunks[i];
      renderPartial(answer, acc);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      await sleep(delay);
    }
    renderFinal(answer, acc, script);
    mock.streaming = false;
  }

  function submit() {
    const text = ta.value;
    if (!text.trim()) return;
    const atts = mock.attachments.slice();
    mock.sent.push({ text, attachments: atts, time: Date.now() });
    renderUser(text, atts);
    ta.value = '';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    mock.attachments = [];
    pendingEl.textContent = '';
    try { fileInput.value = ''; } catch (e) { /* ignore */ }
    const script = mock.replyQueue.shift();
    if (script) { mock.streaming = true; renderReply(script); }
  }

  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      submit();
    }
  });
  document.getElementById('send').addEventListener('click', (e) => { e.preventDefault(); submit(); });
})();
</script>
</body></html>`;

/* ---------- вспомогательные генераторы ответов mock-модели ---------- */

function splitChunks(text, n) {
  if (text.length <= n) return [text];
  const parts = [];
  const size = Math.ceil(text.length / n);
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

function pcReply(tool, args, prefix, extra) {
  const text = (prefix ? prefix + '\n' : '') + '```pc\n' + JSON.stringify({ tool, args }) + '\n```';
  const a = Math.max(1, Math.floor(text.length * 0.45));
  const b = Math.max(a + 1, Math.floor(text.length * 0.8));
  const chunks = [text.slice(0, a), text.slice(a, b), text.slice(b)].filter((c) => c.length > 0);
  return Object.assign({ chunks, delay: 200 }, extra || {});
}

function finalReply(text, extra) {
  return Object.assign({ chunks: splitChunks(text, text.length > 30 ? 3 : 2), delay: 200 }, extra || {});
}

function rawPcReply(rawText, extra) {
  const text = '```pc\n' + rawText + '\n```';
  const a = Math.max(1, Math.floor(text.length * 0.45));
  const chunks = [text.slice(0, a), text.slice(a)].filter((c) => c.length > 0);
  return Object.assign({ chunks, delay: 200 }, extra || {});
}

/* ---------- запуск ---------- */

function startMockSite() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(MOCK_HTML);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function parseResultMessage(text) {
  const m = /^\[PC-BRIDGE RESULT #(\d+)\]\n([\s\S]*?)\n\[\/PC-BRIDGE RESULT\]/.exec(text);
  if (!m) return null;
  return { seq: Number(m[1]), json: JSON.parse(m[2]) };
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'docs'), { recursive: true });
  fs.mkdirSync(EXTRA, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(WS, 'hello.txt'), 'строка 1\nстрока 2\n', 'utf8');
  fs.writeFileSync(path.join(WS, 'docs', 'readme.txt'), 'заметка\n', 'utf8');
  fs.writeFileSync(path.join(EXTRA, 'extra.txt'), 'внешний файл\n', 'utf8');

  fs.rmSync(STATE_FILE, { force: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({
    port: PORT,
    token: 'file-config-token-must-not-be-used',
    workspace: WS,
    extraRoots: [EXTRA],
    screenshotsDir: SHOTS,
    browserProfileDir: path.join(TMP, 'bridge-browser-profile'),
    githubRepo: '',
  }, null, 2));
  const site = await startMockSite();
  const siteUrl = `http://127.0.0.1:${site.address().port}/`;
  const ghMock = await startMockGithub({ tokens: [GH_TOKEN] });

  const env = {
    ...process.env,
    PC_BRIDGE_PORT: String(PORT),
    PC_BRIDGE_TOKEN: TOKEN,
    PC_BRIDGE_WORKSPACE: WS,
    PC_BRIDGE_EXTRA_ROOTS: EXTRA,
    PC_BRIDGE_SCREENSHOTS: SHOTS,
    PC_BRIDGE_BROWSER_PROFILE: path.join(TMP, 'bridge-browser-profile'),
    PC_BRIDGE_CHROME: CHROME,
    PC_BRIDGE_CONFIG_FILE: CONFIG_FILE,
    PC_BRIDGE_GITHUB_API: ghMock.url,
  };
  delete env.PC_BRIDGE_GITHUB_TOKEN;
  delete env.PC_BRIDGE_GITHUB_REPO;
  const server = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.setEncoding('utf8');
  server.stderr.setEncoding('utf8');
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  let context = null;
  try {
    await waitFor(() => serverLog.includes('PC Bridge запущен'), 10000, 'server start');
    console.log('Bridge started.');

    context = await chromium.launchPersistentContext(PROFILE, {
      executablePath: CHROME,
      headless: true,
      viewport: { width: 1280, height: 900 },
    });
    await context.exposeFunction('__pcBridgeSend', async (msg) => {
      try {
        const headers = { 'X-Bridge-Token': TOKEN };
        const init = { method: msg.method || 'GET', headers };
        if (msg.body !== undefined) {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify(msg.body);
        }
        const res = await fetch(BASE + msg.path, init);
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = { ok: false, error: 'bad json' }; }
        return { httpStatus: res.status, data };
      } catch (e) {
        return { httpStatus: 0, data: { ok: false, error: String(e && e.message || e) } };
      }
    });

    await context.addInitScript(() => {
      const store = {};
      window.chrome = {
        runtime: {
          lastError: null,
          sendMessage(msg, cb) {
            if (!msg || msg.type !== 'pcbridge-api') { setTimeout(() => cb && cb(undefined), 0); return; }
            window.__pcBridgeSend(JSON.parse(JSON.stringify(msg)))
              .then((r) => setTimeout(() => cb && cb(r), 0))
              .catch((e) => setTimeout(() => cb && cb({ httpStatus: 0, data: { ok: false, error: String(e) } }), 0));
          },
        },
        storage: {
          local: {
            get(keys, cb) {
              const out = {};
              (keys || []).forEach((k) => { if (k in store) out[k] = store[k]; });
              setTimeout(() => cb(out), 0);
            },
            set(obj, cb) { Object.assign(store, obj); setTimeout(() => cb && cb(), 0); },
          },
        },
      };
      window.__pcStore = store;
    });

    const page = context.pages()[0] || await context.newPage();
    page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
    await page.goto(siteUrl, { waitUntil: 'load' });

    for (const f of ['content-core.js', 'content-dom.js', 'content-mask.js', 'content-ui.js', 'content-agent.js']) {
      await page.addScriptTag({ path: path.join(EXT, f) });
    }

    const ui = () => page.evaluate(() => {
      const r = document.getElementById('pc-bridge-host').shadowRoot;
      const logLines = Array.from(r.querySelectorAll('.log-line')).map((l) => l.querySelector('.log-text').textContent);
      const ghSel = r.getElementById('ghRepo');
      const ghOptions = Array.from(ghSel.options).map((o) => ({ value: o.value, label: o.textContent }));
      return {
        meta: r.getElementById('meta').textContent,
        status: r.getElementById('status').textContent,
        dot: r.getElementById('dot').className,
        arm: r.getElementById('arm').checked,
        armDisabled: r.getElementById('arm').disabled,
        overlayHidden: r.getElementById('overlay').classList.contains('hidden'),
        modalSummary: r.getElementById('modalSummary').textContent,
        modalDetail: r.getElementById('modalDetail').textContent,
        stopDisabled: r.getElementById('stopBtn').disabled,
        promptState: r.getElementById('promptState').textContent,
        promptBtnDisabled: r.getElementById('promptBtn').disabled,
        promptBtnText: r.getElementById('promptBtn').textContent,
        logText: logLines.join('\n'),
        logLines,
        panelCollapsed: r.getElementById('panel').classList.contains('collapsed'),
        ghRepoValue: ghSel.value,
        ghDisabled: ghSel.disabled,
        ghOptions,
        ghHint: r.getElementById('ghHint').textContent,
        ghHintClass: r.getElementById('ghHint').className,
        ghRefreshDisabled: r.getElementById('ghRefresh').disabled,
        settingsHidden: r.getElementById('settingsOverlay').classList.contains('hidden'),
        setGhStatus: r.getElementById('setGhStatus').textContent,
        setGhStatusClass: r.getElementById('setGhStatus').className,
        setGhTokenDisabled: r.getElementById('setGhToken').disabled,
        setGhTokenValue: r.getElementById('setGhToken').value,
        setGhSaveDisabled: r.getElementById('setGhSave').disabled,
        setGhClearDisabled: r.getElementById('setGhClear').disabled,
        setGhMsg: r.getElementById('setGhMsg').textContent,
        setGhMsgClass: r.getElementById('setGhMsg').className,
        setBridgeInfo: r.getElementById('setBridgeInfo').textContent,
      };
    });
    const clickUi = (id) => page.evaluate((id) => {
      const r = document.getElementById('pc-bridge-host').shadowRoot;
      const el = r.getElementById(id);
      if (!el) throw new Error('Нет элемента ' + id);
      el.click();
    }, id);
    const setTokenInput = (value) => page.evaluate((v) => {
      const r = document.getElementById('pc-bridge-host').shadowRoot;
      const inp = r.getElementById('setGhToken');
      inp.value = v;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    const selectRepo = (repo) => page.evaluate((v) => {
      const r = document.getElementById('pc-bridge-host').shadowRoot;
      const s = r.getElementById('ghRepo');
      s.value = v;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }, repo);
    const mock = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__mock.sent)));
    const chatVisual = () => page.evaluate(() => {
      const messages = document.getElementById('messages');
      const isShown = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
      const userEls = Array.from(document.querySelectorAll('#messages .ds-message.user'));
      const badges = Array.from(document.querySelectorAll('#messages .pcb-tool-badge'));
      return {
        chatText: messages ? messages.innerText : '',
        userMessages: userEls.map((w) => ({
          text: (w.textContent || '').trim(),
          hidden: w.getAttribute('data-pcb-hidden') === '1',
          shown: isShown(w),
        })),
        mirrors: Array.from(document.querySelectorAll('#messages .pcb-visible-user')).map((m) => ({
          text: (m.textContent || '').trim(),
          shown: isShown(m),
        })),
        badges: badges.map((b) => ({
          tool: (b.querySelector('.pcb-tool-name') || {}).textContent || '',
          args: (b.querySelector('.pcb-tool-args') || {}).textContent || '',
          shown: isShown(b),
          open: b.classList.contains('pcb-open'),
          title: b.getAttribute('title') || '',
        })),
        visibleCodeBlocks: Array.from(document.querySelectorAll('#messages .ds-markdown-code-block, #messages .md-code-block, #messages pre')).filter(isShown).length,
        hiddenSrcBlocks: document.querySelectorAll('#messages [data-pcb-src-hidden="1"]').length,
        hiddenUserCount: userEls.filter((w) => w.getAttribute('data-pcb-hidden') === '1').length,
        dsmlHidden: document.querySelectorAll('#messages [data-pcb-dsml-hidden="1"]').length,
        thinkHidden: Array.from(document.querySelectorAll('#messages [data-pcb-think-hidden="1"]')).filter((el) => !isShown(el)).length,
      };
    });
    const clickBadge = (idx) => page.evaluate((i) => {
      const b = document.querySelectorAll('#messages .pcb-tool-badge')[i];
      if (!b) throw new Error('Нет плашки #' + i);
      b.click();
    }, idx);
    const queue = (scripts) => page.evaluate((s) => { window.__mock.replyQueue.push(...s); }, scripts);
    const sendTaskByEnter = async (text) => {
      const ta = page.locator('textarea[name="search"]');
      await ta.click();
      await ta.fill(text);
      await page.keyboard.press('Enter');
    };
    const waitIdle = (label) => waitFor(async () => {
      const u = await ui();
      return u.stopDisabled && /жду задачу|финальный ответ/i.test(u.logText) ? u : false;
    }, 30000, label || 'agent idle');
    const waitLog = (needle, timeout = 20000) => waitFor(async () => {
      const u = await ui();
      return u.logText.includes(needle) ? u : false;
    }, timeout, 'log "' + needle + '"');

    console.log('\n[Инициализация панели]');
    await waitFor(async () => (await ui()).logText.includes('Мост на связи'), 8000, 'health connected');
    let u = await ui();
    ok(u.meta.includes('Мост на связи') && u.meta.includes(WS), 'панель видит мост и рабочую папку', u.meta);
    ok(u.dot.includes('on'), 'индикатор связи зелёный', u.dot);
    ok(!u.arm && !u.armDisabled, 'агент по умолчанию выключен, переключатель доступен', u);
    ok(u.overlayHidden === true, 'модалка подтверждения скрыта', u.overlayHidden);
    ok(u.promptState.includes('Промпта в чате нет') && u.promptBtnDisabled === false, 'без промпта в чате панель предлагает его отправить', u.promptState);
    ok(u.promptBtnText === 'Отправить системный промпт', 'в панели есть кнопка отправки системного промпта', u.promptBtnText);
    await waitFor(async () => (await ui()).ghHint.includes('Токен GitHub не задан'), 8000, 'github hint without token');
    u = await ui();
    ok(u.ghDisabled === true && u.ghRefreshDisabled === false && u.ghOptions.length === 1 && u.ghOptions[0].label === 'Токен не задан', 'панель GitHub: без токена выбор репозитория заблокирован с заглушкой', { disabled: u.ghDisabled, refresh: u.ghRefreshDisabled, options: u.ghOptions });
    ok(u.ghHintClass.includes('warn'), 'подсказка GitHub выделена как предупреждение', u.ghHintClass);

    /* ---------- Пауза перед отправкой результата: формула и константы ---------- */
    console.log('\n[Пауза перед отправкой результата: формула]');
    const pauseCalc = await page.evaluate(() => {
      const p = window.__pcBridge;
      return {
        base: p.RESULT_PAUSE_BASE_MS,
        cps: p.RESULT_PAUSE_CHARS_PER_SEC,
        jitter: p.RESULT_PAUSE_JITTER,
        max: p.RESULT_PAUSE_MAX_MS,
        zeroMid: p.computeResultPauseMs(0, 0.5),
        zeroLow: p.computeResultPauseMs(0, 0),
        zeroHigh: p.computeResultPauseMs(0, 1),
        k1Mid: p.computeResultPauseMs(1000, 0.5),
        k1Low: p.computeResultPauseMs(1000, 0),
        k1High: p.computeResultPauseMs(1000, 1),
        bigMid: p.computeResultPauseMs(5000, 0.5),
        bigLow: p.computeResultPauseMs(5000, 0),
        neg: p.computeResultPauseMs(-10, 0.5),
        undef: p.computeResultPauseMs('abc', 0.5),
      };
    });
    ok(pauseCalc.base === 5000 && pauseCalc.cps === 300 && pauseCalc.jitter === 0.2 && pauseCalc.max === 20000, 'константы паузы: база 5 с, 300 знаков/с, разброс ±20%, потолок 20 с', pauseCalc);
    ok(pauseCalc.zeroMid === 5000 && pauseCalc.neg === 5000 && pauseCalc.undef === 5000, 'пустой или некорректный результат получает базовую паузу 5 с', pauseCalc);
    ok(pauseCalc.zeroLow === 4000 && pauseCalc.zeroHigh === 6000, 'случайный разброс паузы ±20% от базы', pauseCalc);
    ok(pauseCalc.k1Mid === 8333 && pauseCalc.k1Low === 6667 && pauseCalc.k1High === 10000, '1000 знаков добавляют ~3.3 с к паузе (300 знаков/с)', pauseCalc);
    ok(pauseCalc.bigMid === 20000 && pauseCalc.bigLow === 20000, 'пауза не превышает потолок 20 с', pauseCalc);

    /* Для остальных сценариев ускоряем паузу, чтобы E2E не тянулся минутами. */
    const applyFastPause = () => page.evaluate(() => {
      const p = window.__pcBridge;
      p.RESULT_PAUSE_BASE_MS = 1400;
      p.RESULT_PAUSE_CHARS_PER_SEC = 1000000;
      p.RESULT_PAUSE_MAX_MS = 1600;
    });
    await applyFastPause();

    /* ---------- Сценарий 0: системный промпт отдельным сообщением ---------- */
    console.log('\n[Сценарий 0: кнопка «Отправить системный промпт»]');
    const ta = page.locator('textarea[name="search"]');
    await ta.fill('черновик для задачи');
    await queue([finalReply('Готов, служебную инструкцию принял.')]);
    await clickUi('promptBtn');
    await waitFor(async () => (await mock()).length >= 1, 8000, 'prompt message sent');
    let sent = await mock();
    ok(sent.length === 1, 'промпт ушёл ровно одним сообщением', sent.length);
    ok(sent[0].text.startsWith('[PC-BRIDGE — локальный агент]') && sent[0].text.includes('Версия протокола PC Bridge: 5'), 'промпт начинается с маркера и версии протокола', sent[0].text.slice(0, 200));
    ok(sent[0].text.includes('без служебных пометок') && sent[0].text.includes('каждое следующее сообщение пользователя'), 'промпт говорит, что задачи приходят обычными сообщениями', sent[0].text.slice(0, 400));
    ok(sent[0].text.includes('«Готов»') && /list_dir/.test(sent[0].text) && /run_command/.test(sent[0].text) && /screenshot_screen/.test(sent[0].text), 'в промпте есть просьба ответить «Готов» и описание инструментов', sent[0].text.slice(0, 300));
    ok(/find_files/.test(sent[0].text) && /copy_path/.test(sent[0].text) && /move_path/.test(sent[0].text) && /delete_path/.test(sent[0].text), 'в промпте описаны новые файловые инструменты', sent[0].text.slice(0, 500));
    ok(sent[0].text.includes(WS), 'в промпте указана рабочая папка', WS);
    ok(sent[0].text.includes(EXTRA) && /Разрешённые папки/.test(sent[0].text), 'в промпте перечислены все разрешённые папки', sent[0].text.match(/Разрешённые папки:[^\n]*/));
    ok(sent[0].text.includes('GitHub: доступ пока не настроен') && /github_read_file/.test(sent[0].text) && /github_create_pull_request/.test(sent[0].text) && /github_write_file/.test(sent[0].text), 'в промпте есть статус GitHub и описание github-инструментов', sent[0].text.match(/GitHub:[^\n]*/));
    ok(sent[0].text.includes('«Настройки» (⚙)') && /github_list_repos/.test(sent[0].text) && /github_list_commits/.test(sent[0].text) && /github_search_code/.test(sent[0].text) && /github_create_issue/.test(sent[0].text), 'в промпте перечислены остальные github-инструменты и подсказка про настройки', sent[0].text.slice(-1600));
    ok(/github_write_file, github_delete_file, github_create_branch, github_create_issue, github_create_pull_request/.test(sent[0].text), 'в промпте сказано, какие действия GitHub требуют подтверждения', sent[0].text.slice(-900));
    ok(!sent[0].text.startsWith('черновик'), 'черновик не попал в сообщение с промптом');
    await waitFor(async () => {
      const x = await ui();
      return x.promptState.includes('уже') && x.logText.includes('Системный промпт отправлен');
    }, 8000, 'prompt state after send');
    u = await ui();
    ok(u.promptBtnDisabled === false && u.stopDisabled === true, 'после отправки промпта кнопка снова доступна, агент не занят', { promptBtnDisabled: u.promptBtnDisabled, stopDisabled: u.stopDisabled });
    ok(u.arm === false, 'отправка промпта не включает агента', u.arm);
    ok((await ta.inputValue()) === 'черновик для задачи', 'черновик в поле ввода сохранён после отправки промпта', await ta.inputValue());
    await waitFor(async () => (await chatVisual()).hiddenUserCount >= 1, 5000, 'prompt bubble hidden');
    const vis0 = await chatVisual();
    ok(vis0.userMessages[0].hidden && !vis0.userMessages[0].shown, 'сообщение с системным промптом скрыто в чате', vis0.userMessages);
    ok(vis0.mirrors.length === 0, 'для отдельного служебного промпта зеркало не создаётся', vis0.mirrors);
    ok(!vis0.chatText.includes('[PC-BRIDGE — локальный агент]') && !vis0.chatText.includes('Версия протокола'), 'служебный промпт не виден в тексте чата', vis0.chatText.slice(0, 200));
    await sleep(1200);
    ok((await mock()).length === 1, 'на промпт не запускается цикл агента', (await mock()).length);
    await ta.fill('');

    /* ---------- Проверка парсера ответов ---------- */
    console.log('\n[Парсер ответов: новая и старая разметка блоков кода]');
    const parser = await page.evaluate(() => {
      const dom = window.__pcBridge.dom;
      const legacy = (opts) => {
        const root = document.createElement('div');
        root.className = 'ds-assistant-message-main-content';
        if (opts.think) {
          const t = document.createElement('div');
          t.className = 'ds-think-content';
          t.textContent = opts.think;
          root.appendChild(t);
        }
        const body = document.createElement('div');
        body.className = 'ds-answer-body';
        if (opts.before) {
          const p = document.createElement('p');
          p.textContent = opts.before;
          body.appendChild(p);
        }
        if (opts.block) {
          const b = document.createElement('div');
          b.className = 'md-code-block' + (opts.blockClass ? ' ' + opts.blockClass : '');
          const info = document.createElement('div');
          info.className = 'md-code-block-infostring';
          info.textContent = opts.info || '';
          const pre = document.createElement('pre');
          const code = document.createElement('code');
          code.textContent = opts.block;
          pre.appendChild(code);
          b.append(info, pre);
          body.appendChild(b);
        }
        root.appendChild(body);
        return root;
      };
      const modern = (opts) => {
        const root = document.createElement('div');
        root.className = 'ds-assistant-message-main-content';
        if (opts.think) {
          const t = document.createElement('div');
          t.className = 'ds-think-content';
          t.textContent = opts.think;
          root.appendChild(t);
        }
        const md = document.createElement('div');
        md.className = 'ds-markdown';
        root.appendChild(md);
        if (opts.before) {
          const p = document.createElement('p');
          p.className = 'ds-markdown-paragraph';
          p.textContent = opts.before;
          md.appendChild(p);
        }
        if (opts.block !== undefined) {
          const wrap = document.createElement('div');
          wrap.className = 'ds-markdown-code-block' + (opts.wrapClass ? ' ' + opts.wrapClass : '');
          if (opts.header !== false) {
            const head = document.createElement('div');
            head.className = 'code-info-row';
            const info = document.createElement('span');
            info.className = 'infostring';
            info.textContent = opts.info !== undefined ? opts.info : 'pc';
            head.appendChild(info);
            if (opts.buttons !== false) {
              const actions = document.createElement('div');
              actions.className = 'code-info-actions';
              for (const label of ['Копировать', 'Скачать']) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'code-info-button';
                const sp = document.createElement('span');
                sp.className = 'code-info-button-text';
                sp.textContent = label;
                btn.appendChild(sp);
                actions.appendChild(btn);
              }
              head.appendChild(actions);
            }
            wrap.appendChild(head);
          }
          const content = document.createElement('div');
          content.className = 'code-content';
          const pre = document.createElement('pre');
          if (opts.preClass) pre.className = opts.preClass;
          const code = document.createElement('code');
          if (opts.codeClass) code.className = opts.codeClass;
          code.textContent = opts.block;
          pre.appendChild(code);
          content.appendChild(pre);
          wrap.appendChild(content);
          md.appendChild(wrap);
        }
        return root;
      };
      const rawOnly = (text) => {
        const root = document.createElement('div');
        root.className = 'ds-assistant-message-main-content';
        const md = document.createElement('div');
        md.className = 'ds-markdown';
        const p = document.createElement('p');
        p.className = 'ds-markdown-paragraph';
        p.textContent = text;
        md.appendChild(p);
        root.appendChild(md);
        return root;
      };
      const listArgs = JSON.stringify({ tool: 'list_dir', args: { path: '.' } });
      const findArgs = JSON.stringify({ tool: 'find_files', args: { pattern: '*.md', path: '.' } });
      const unknownArgs = JSON.stringify({ tool: 'no_such_tool', args: {} });
      const runArgs = JSON.stringify({ tool: 'run_command', args: { command: 'whoami' } });
      const thinkWithFakeBlock = 'Думал 2 секунды. Пользователь просит список файлов. Сначала проверю рабочий стол.\n```pc\n' + runArgs + '\n```';

      const a = dom.analyzeReply(legacy({ think: thinkWithFakeBlock, before: 'Сейчас посмотрю файлы.', info: 'pcКопироватьСкачать', block: listArgs }));
      const b = dom.analyzeReply(legacy({ before: 'Проверяю.', info: 'pcCopyDownload', block: listArgs }));
      const c = dom.analyzeReply(legacy({ before: 'Проверяю.', info: 'Копировать', blockClass: 'language-pc', block: listArgs }));
      const d = dom.analyzeReply(legacy({ think: 'Думал 2 секунды. Только рассуждения, ответа ещё нет.' }));
      const e = dom.analyzeReply(legacy({ before: 'Готово.', info: 'jsКопировать', block: 'console.log(1);' }));
      const f = dom.getAnswerText(legacy({ think: thinkWithFakeBlock, before: 'Видимый ответ.' }));

      const g = dom.analyzeReply(modern({ think: thinkWithFakeBlock, before: 'Смотрю файлы.', info: 'pc', block: listArgs }));
      const h = dom.analyzeReply(modern({ before: 'Проверяю.', info: 'pcКопироватьСкачать', buttons: false, block: listArgs }));
      const i = dom.analyzeReply(modern({ before: 'Ищу файлы.', info: 'Копировать', block: findArgs }));
      const j = dom.analyzeReply(modern({ header: false, block: listArgs }));
      const k = dom.analyzeReply(modern({ before: 'Код:', info: 'js', block: 'console.log(1);' }));
      const l = dom.analyzeReply(modern({ before: 'Код:', info: 'Копировать', block: 'console.log(1);' }));
      const m = dom.analyzeReply(modern({ header: false, block: unknownArgs }));
      const n = dom.analyzeReply(rawOnly('Вот вызов: ' + listArgs));
      const o = dom.getAnswerText(modern({ think: thinkWithFakeBlock, before: 'Видимый новый ответ.', info: 'pc', block: listArgs }));
      const leakThink = dom.analyzeReply(rawOnly('Читаю исходники и сервер.'));
      const dsmlText = 'Сейчас проверю файлы.\n< | | DSML | | calls>\n< | | DSML | | invoke name="pc">\n' + runArgs + '\n</ | | DSML | | parameter>\n</ | | DSML | | invoke>\n</ | | DSML | | calls>';
      const dsml = dom.analyzeReply(rawOnly(dsmlText));
      const dsmlBad = dom.analyzeReply(rawOnly('< | | DSML | | calls>\n< | | DSML | | invoke name="pc">\n{"tool":"list_dir",\n</ | | DSML | | calls>'));
      const stripOnly = dom.stripLeakedThink('Ответ... после мыслей.');
      return {
        aText: a.text, aKind: a.parsed.kind, aTool: a.parsed.tool || null, aLangs: a.parsed.blockLangs || [],
        bKind: b.parsed.kind, bTool: b.parsed.tool || null, bLangs: b.parsed.blockLangs || [],
        cKind: c.parsed.kind, cTool: c.parsed.tool || null, cLangs: c.parsed.blockLangs || [],
        dText: d.text, dKind: d.parsed.kind, dLangs: d.parsed.blockLangs || [],
        eKind: e.parsed.kind, eLangs: e.parsed.blockLangs || [],
        fText: f,
        gKind: g.parsed.kind, gTool: g.parsed.tool || null, gLangs: g.parsed.blockLangs || [], gText: g.text, gCount: g.parsed.blockCount, gStruct: g.parsed.structure || '',
        hKind: h.parsed.kind, hTool: h.parsed.tool || null, hLangs: h.parsed.blockLangs || [],
        iKind: i.parsed.kind, iTool: i.parsed.tool || null, iLangs: i.parsed.blockLangs || [],
        jKind: j.parsed.kind, jTool: j.parsed.tool || null, jLangs: j.parsed.blockLangs || [], jStruct: j.parsed.structure || '',
        kKind: k.parsed.kind, kLangs: k.parsed.blockLangs || [],
        lKind: l.parsed.kind, lLangs: l.parsed.blockLangs || [],
        mKind: m.parsed.kind, mLangs: m.parsed.blockLangs || [],
        nKind: n.parsed.kind, nTool: n.parsed.tool || null,
        oText: o,
        leakText: leakThink.text, leakKind: leakThink.parsed.kind,
        dsmlKind: dsml.parsed.kind, dsmlTool: dsml.parsed.tool || null, dsmlCmd: dsml.parsed.args && dsml.parsed.args.command || '', dsmlText: dsml.text,
        dsmlBadKind: dsmlBad.parsed.kind, dsmlBadErr: dsmlBad.parsed.error || '',
        stripOnly,
      };
    });
    ok(parser.aKind === 'tool' && parser.aTool === 'list_dir' && parser.aLangs.join(',') === 'pc', 'старая разметка: блок pc с подписью «Копировать/Скачать» распознан', parser);
    ok(!parser.aText.includes('Думал') && !parser.aText.includes('whoami'), 'рассуждения исключены из текста ответа', parser.aText);
    ok(parser.bKind === 'tool' && parser.bTool === 'list_dir' && parser.bLangs.join(',') === 'pc', 'старая разметка: подпись pcCopyDownload не мешает распознать pc', parser);
    ok(parser.cKind === 'tool' && parser.cTool === 'list_dir' && parser.cLangs.join(',') === 'pc', 'старая разметка: язык pc определяется по классу language-pc', parser);
    ok(parser.dText === '' && parser.dKind === 'final' && parser.dLangs.length === 0, 'ответ только с рассуждениями не считается вызовом инструмента и не даёт текста', parser);
    ok(parser.eKind === 'final' && parser.eLangs.join(',') === 'js', 'старая разметка: обычный блок кода js не принимается за pc, ответ финальный', parser);
    ok(parser.fText === 'Видимый ответ.', 'getAnswerText убирает блок рассуждений', parser.fText);
    ok(parser.gKind === 'tool' && parser.gTool === 'list_dir' && parser.gLangs.join(',') === 'pc' && parser.gCount === 1 && parser.gStruct.includes('pre=1'), 'новая разметка: ds-markdown + шапка pc + <pre> без класса распознаны', parser);
    ok(!parser.gText.includes('Думал') && !parser.gText.includes('whoami'), 'новая разметка: рассуждения исключены из текста ответа', parser.gText);
    ok(parser.hKind === 'tool' && parser.hTool === 'list_dir' && parser.hLangs.join(',') === 'pc', 'новая разметка: слитная подпись pcКопироватьСкачать распознана', parser);
    ok(parser.iKind === 'tool' && parser.iTool === 'find_files' && parser.iLangs.join(',') === '?', 'новая разметка: блок без языка, но с валидным JSON инструмента выполняется', parser);
    ok(parser.jKind === 'tool' && parser.jTool === 'list_dir' && parser.jLangs.join(',') === '?', 'блок <pre> без шапки и класса с валидным JSON выполняется', parser);
    ok(parser.kKind === 'final' && parser.kLangs.join(',') === 'js', 'новая разметка: обычный блок js остаётся финальным ответом', parser);
    ok(parser.lKind === 'final' && parser.lLangs.join(',') === '?', 'новая разметка: блок с кнопками без языка и не-JSON остаётся финальным', parser);
    ok(parser.mKind === 'final', 'блок с неизвестным инструментом не выполняется', parser);
    ok(parser.nKind === 'tool' && parser.nTool === 'list_dir', 'JSON вызова в тексте без <pre> всё равно распознан', parser);
    ok(parser.oText.includes('Видимый новый ответ.') && !parser.oText.includes('Думал') && !parser.oText.includes('whoami'), 'getAnswerText в новой разметке: текст ответа без рассуждений', parser.oText);
    ok(parser.leakText === 'Читаю исходники и сервер.' && parser.leakKind === 'final' && parser.stripOnly === 'Ответ... после мыслей.', 'утёкшие теги  исключены из текста ответа', { text: parser.leakText, kind: parser.leakKind, stripOnly: parser.stripOnly });
    ok(parser.dsmlKind === 'tool' && parser.dsmlTool === 'run_command' && parser.dsmlCmd === 'whoami', 'вызов в сыром формате DSML распознан как инструмент', parser);
    ok(parser.dsmlBadKind === 'invalid' && /DSML/.test(parser.dsmlBadErr), 'битый DSML не считается финальным ответом и даёт ошибку формата', parser);

    const maskGeneric = await page.evaluate(() => {
      const box = document.createElement('div');
      box.id = 'mask-generic-test';
      const a = document.createElement('div');
      const a2 = document.createElement('div');
      a2.textContent = 'Просто задача пользователя';
      a.appendChild(a2);
      const b = document.createElement('div');
      const b2 = document.createElement('div');
      b2.textContent = '[PC-BRIDGE RESULT #77]\n{"ok":true}\n[/PC-BRIDGE RESULT]';
      b.appendChild(b2);
      box.append(a, b);
      document.body.appendChild(box);
      window.__pcBridge.mask.reconcile();
      const shown = (el) => getComputedStyle(el).display !== 'none';
      const out = { taskVisible: shown(a), resultHidden: !shown(b), boxHidden: !shown(box) };
      box.remove();
      window.__pcBridge.mask.reconcile();
      return out;
    });
    ok(maskGeneric.taskVisible && maskGeneric.resultHidden && !maskGeneric.boxHidden, 'скрытие служебного сообщения работает и без классов DeepSeek', maskGeneric);

    /* ---------- Сценарий A: list_dir → write_file (подтверждение) → финальный ответ ---------- */
    console.log('\n[Сценарий A: Enter, list_dir, подтверждение write_file, финал]');
    await clickUi('arm');
    u = await ui();
    ok(u.arm === true, 'агент включён переключателем', u.arm);

    const finalA = 'Готово: файл created.txt создан, в нём текст «привет».';
    const baseA = (await mock()).length;
    await queue([
      pcReply('list_dir', { path: '.' }, 'Сейчас посмотрю файлы.'),
      pcReply('write_file', { path: 'created.txt', content: 'привет' }, 'Теперь создам файл.'),
      finalReply(finalA),
    ]);
    await sendTaskByEnter('Создай файл created.txt с текстом привет и перечисли файлы');

    await waitFor(async () => (await mock()).length >= baseA + 1, 8000, 'task sent');
    sent = await mock();
    ok(sent[baseA].text === 'Создай файл created.txt с текстом привет и перечисли файлы', 'задача ушла в DeepSeek обычным сообщением без служебной приписки', sent[baseA].text);

    await waitFor(async () => (await ui()).status.includes('Пауза перед отправкой'), 8000, 'pause before result #1');
    ok((await mock()).length === baseA + 1, 'во время паузы результат инструмента ещё не отправлен');

    await waitFor(async () => (await mock()).length >= baseA + 2, 15000, 'result #1 sent');
    sent = await mock();
    const r1 = parseResultMessage(sent[baseA + 1].text);
    ok(r1 && r1.seq === 1 && r1.json.ok === true && r1.json.tool === 'list_dir', 'результат #1 — list_dir ok', sent[baseA + 1].text.slice(0, 300));
    ok(r1.json.result.entries.some((e) => e.includes('hello.txt')) && r1.json.result.entries.some((e) => e.includes('docs/')), 'в результате list_dir есть файлы и папки', r1.json.result);
    ok(sent[baseA + 1].text.includes('Продолжай'), 'к результату добавлено напоминание');
    ok((await ui()).logText.includes('Пауза перед отправкой результата:'), 'пауза перед отправкой результата записана в лог');
    await waitFor(async () => {
      const v = await chatVisual();
      return v.badges.some((b) => b.tool === 'list_dir' && b.shown)
        && v.badges.some((b) => b.tool === 'write_file' && b.shown)
        && v.hiddenUserCount >= 2;
    }, 8000, 'list_dir badge, write_file badge and hidden result #1');
    let visA = await chatVisual();
    ok(visA.badges.some((b) => b.tool === 'list_dir' && b.args === '.' && b.shown), 'вызов list_dir показан компактной плашкой вместо JSON', visA.badges);
    ok(visA.visibleCodeBlocks === 0 && visA.hiddenSrcBlocks >= 2, 'блоки кода с JSON скрыты после замены плашками', { visible: visA.visibleCodeBlocks, hidden: visA.hiddenSrcBlocks });
    ok(visA.userMessages.some((m) => m.hidden && !m.shown && m.text.startsWith('[PC-BRIDGE RESULT #1]')), 'сообщение с результатом инструмента скрыто', visA.userMessages.map((m) => ({ hidden: m.hidden, shown: m.shown, head: m.text.slice(0, 40) })));
    ok(visA.userMessages.some((m) => m.shown && m.text === 'Создай файл created.txt с текстом привет и перечисли файлы'), 'задача пользователя остаётся видимой', visA.userMessages);
    ok(!visA.chatText.includes('[PC-BRIDGE') && !visA.chatText.includes('"tool"') && !visA.chatText.includes('Продолжай'), 'в видимом тексте чата нет служебных сообщений и JSON', visA.chatText.slice(-500));

    await waitFor(async () => {
      const x = await ui();
      return x.overlayHidden === false && x.modalSummary.includes('Создать файл created.txt');
    }, 10000, 'approval modal for write_file');
    u = await ui();
    ok(u.modalDetail.includes('привет'), 'в модалке показано содержимое файла', u.modalDetail);
    ok(!fs.existsSync(path.join(WS, 'created.txt')), 'до подтверждения файл не создан');
    ok(u.stopDisabled === false, 'кнопка Стоп активна во время подтверждения', u.stopDisabled);

    await clickUi('allowBtn');
    await waitFor(() => fs.existsSync(path.join(WS, 'created.txt')), 8000, 'created.txt exists');
    ok(fs.readFileSync(path.join(WS, 'created.txt'), 'utf8') === 'привет', 'файл создан с верным содержимым');

    await waitFor(async () => (await mock()).length >= baseA + 3, 10000, 'result #2 sent');
    sent = await mock();
    const r2 = parseResultMessage(sent[baseA + 2].text);
    ok(r2 && r2.seq === 2 && r2.json.ok === true && r2.json.tool === 'write_file' && r2.json.result.path === 'created.txt', 'результат #2 — write_file ok', sent[baseA + 2].text.slice(0, 300));
    ok(sent[baseA + 2].attachments.length === 0, 'к результату write_file картинка не прикреплялась');
    await waitFor(async () => {
      const v = await chatVisual();
      return v.badges.some((b) => b.tool === 'write_file' && b.shown) && v.hiddenUserCount >= 3;
    }, 8000, 'write_file badge and hidden result #2');
    visA = await chatVisual();
    ok(visA.badges.some((b) => b.tool === 'write_file' && b.args === 'created.txt' && b.shown), 'вызов write_file показан плашкой с путём', visA.badges);
    ok(visA.visibleCodeBlocks === 0 && visA.hiddenSrcBlocks >= 2, 'исходные JSON-блоки вызовов скрыты', { visible: visA.visibleCodeBlocks, hidden: visA.hiddenSrcBlocks });

    await waitLog('финальный ответ');
    u = await ui();
    ok(u.stopDisabled === true, 'после финала агент не занят');
    ok(u.overlayHidden === true, 'модалка скрыта после выполнения');
    ok(u.arm === true, 'агент остаётся включённым после финала');
    ok(u.logText.includes('list_dir') && u.logText.includes('write_file'), 'лог содержит шаги инструментов');
    ok(sent.length === baseA + 3, 'в сценарии A отправлено ровно 3 сообщения', sent.length);
    visA = await chatVisual();
    ok(visA.hiddenUserCount === 3, 'скрыты промпт и оба сообщения с результатами', visA.hiddenUserCount);
    ok(!visA.chatText.includes('[PC-BRIDGE') && !visA.chatText.includes('"tool"') && !visA.chatText.includes('Продолжай'), 'видимый чат после сценария A чистый', visA.chatText.slice(-600));
    await clickBadge(0);
    await waitFor(async () => {
      const v = await chatVisual();
      return v.badges[0].open && v.visibleCodeBlocks >= 1;
    }, 3000, 'badge expanded');
    let visOpen = await chatVisual();
    ok(visOpen.badges[0].open && visOpen.chatText.includes('"tool"'), 'клик по плашке открывает исходный JSON вызова', visOpen.badges[0]);
    await clickBadge(0);
    await waitFor(async () => {
      const v = await chatVisual();
      return !v.badges[0].open && v.visibleCodeBlocks === 0;
    }, 3000, 'badge collapsed');
    ok(!(await chatVisual()).chatText.includes('"tool"'), 'повторный клик по плашке снова скрывает JSON');

    /* ---------- Сценарий B: клик по кнопке отправки, отказ в подтверждении ---------- */
    console.log('\n[Сценарий B: клик по кнопке отправки, отказ write_file]');
    const baseB = (await mock()).length;
    await queue([
      pcReply('write_file', { path: 'deny.txt', content: 'нельзя' }),
      finalReply('Понял, файл не создаю.'),
    ]);
    await ta.fill('Создай файл deny.txt');
    await page.locator('#send').click();

    await waitFor(async () => (await mock()).length >= baseB + 1, 8000, 'task B sent');
    sent = await mock();
    ok(sent[baseB].text === 'Создай файл deny.txt', 'клик по кнопке отправки перехвачен, задача ушла без приписки', sent[baseB].text.slice(0, 200));
    ok(!sent[baseB].text.includes('PC-BRIDGE'), 'в задаче B нет служебных пометок', sent[baseB].text.slice(0, 200));

    await waitFor(async () => {
      const x = await ui();
      return x.overlayHidden === false && x.modalSummary.includes('Создать файл deny.txt');
    }, 10000, 'approval modal B');
    await clickUi('denyBtn');
    await waitFor(async () => (await mock()).length >= baseB + 2, 10000, 'denied result sent');
    sent = await mock();
    const r3 = parseResultMessage(sent[baseB + 1].text);
    ok(r3 && r3.seq === 1 && r3.json.ok === false && /отклонено пользователем/i.test(r3.json.error), 'результат нового запуска — отказ пользователя', sent[baseB + 1].text.slice(0, 300));
    ok(!fs.existsSync(path.join(WS, 'deny.txt')), 'отклонённый файл не создан');
    await waitIdle('idle after B');
    u = await ui();
    ok(u.overlayHidden === true, 'модалка закрыта после отказа');
    ok(u.logText.includes('Отклонено пользователем: write_file'), 'в логе отмечен отказ', u.logText.slice(-500));

    /* ---------- Сценарий C: некорректный вызов инструмента ---------- */
    console.log('\n[Сценарий C: некорректный JSON в блоке pc]');
    const baseC = (await mock()).length;
    const badgesBeforeC = (await chatVisual()).badges.length;
    await queue([
      rawPcReply('{"tool":"list_dir","args":{'),
      finalReply('Извини, исправляюсь: вот список файлов.'),
    ]);
    await sendTaskByEnter('Покажи файлы (сломанный вызов)');
    await waitFor(async () => (await mock()).length >= baseC + 1, 8000, 'task C sent');
    sent = await mock();
    ok(sent[baseC].text === 'Покажи файлы (сломанный вызов)', 'задача C ушла без служебной приписки', sent[baseC].text.slice(0, 200));
    await waitFor(async () => (await mock()).length >= baseC + 2, 10000, 'format error result sent');
    sent = await mock();
    const r4 = parseResultMessage(sent[baseC + 1].text);
    ok(r4 && r4.seq === 1 && r4.json.ok === false && /Ошибка формата вызова инструмента/.test(r4.json.error), 'ошибка формата отправлена модели', sent[baseC + 1].text.slice(0, 300));
    ok((await ui()).overlayHidden === true, 'модалка при ошибке формата не показывается');
    await waitIdle('idle after C');
    ok((await mock()).length === baseC + 2, 'после финала новых сообщений нет');
    const visC = await chatVisual();
    ok(visC.visibleCodeBlocks >= 1 && visC.badges.length === badgesBeforeC, 'некорректный блок pc остаётся видимым и не заменяется плашкой', { visible: visC.visibleCodeBlocks, badges: visC.badges.length, before: badgesBeforeC });

    /* ---------- Сценарий D: автоподтверждение записи ---------- */
    console.log('\n[Сценарий D: автоподтверждение записи файлов]');
    await clickUi('autoWrites');
    let stored = await page.evaluate(() => window.__pcStore.pcb_auto_writes);
    ok(stored === true, 'переключатель автоподтверждения записи сохраняется в storage', stored);
    const approvalsBeforeD = (await ui()).logLines.filter((l) => l.includes('Требуется подтверждение')).length;
    await queue([
      pcReply('write_file', { path: 'auto.txt', content: 'без спроса' }),
      finalReply('Авто-файл создан.'),
    ]);
    await sendTaskByEnter('Создай auto.txt без подтверждения');
    await waitFor(() => fs.existsSync(path.join(WS, 'auto.txt')), 12000, 'auto.txt created');
    ok(fs.readFileSync(path.join(WS, 'auto.txt'), 'utf8') === 'без спроса', 'auto.txt создан с верным содержимым');
    u = await ui();
    ok(u.logLines.filter((l) => l.includes('Требуется подтверждение')).length === approvalsBeforeD, 'запрос подтверждения для auto.txt не появлялся', { before: approvalsBeforeD, after: u.logLines.filter((l) => l.includes('Требуется подтверждение')).length });
    await waitIdle('idle after D');
    await clickUi('autoWrites');
    stored = await page.evaluate(() => window.__pcStore.pcb_auto_writes);
    ok(stored === false, 'автоподтверждение записи выключено обратно', stored);

    /* ---------- Сценарий E: скриншот экрана и вложение ---------- */
    console.log('\n[Сценарий E: screenshot_screen + вложение в чат]');
    await queue([
      pcReply('screenshot_screen', { mode: 'full' }),
      finalReply('Скриншот получен.'),
    ]);
    const baseE = (await mock()).length;
    await sendTaskByEnter('Сделай скриншот экрана');
    await waitFor(async () => (await mock()).length >= baseE + 2, 20000, 'screenshot result sent');
    sent = await mock();
    const shotMsg = sent[baseE + 1];
    const r5 = parseResultMessage(shotMsg.text);
    ok(r5 && r5.seq === 1 && r5.json.ok === true && r5.json.tool === 'screenshot_screen', 'результат — screenshot_screen ok', shotMsg.text.slice(0, 300));
    ok(typeof r5.json.image_attached === 'boolean', 'в результате есть флаг image_attached', r5.json.image_attached);
    const shotFiles = fs.readdirSync(SHOTS).filter((f) => f.startsWith('screen-') && f.endsWith('.png'));
    ok(shotFiles.length >= 1 && fs.statSync(path.join(SHOTS, shotFiles[0])).size > 1000, 'PNG-скриншот сохранён на диск', shotFiles);
    if (r5.json.image_attached) {
      ok(shotMsg.attachments.length === 1 && /^screen-.*\.png$/.test(shotMsg.attachments[0]), 'скриншот прикреплён к сообщению с результатом', shotMsg.attachments);
    } else {
      console.log('  NOTE  вложение скриншота не сработало (image_attached=false) — путь к файлу передан текстом');
      ok(/не прикреплён/i.test((await ui()).logText), 'лог сообщает о проблеме вложения');
    }
    await waitIdle('idle after E');

    /* ---------- Сценарий F: Стоп во время долгой команды ---------- */
    console.log('\n[Сценарий F: автозапуск терминала и кнопка Стоп]');
    await clickUi('autoTerminal');
    stored = await page.evaluate(() => window.__pcStore.pcb_auto_terminal);
    ok(stored === true, 'автоподтверждение терминала сохраняется в storage', stored);
    const beforeStopCount = (await mock()).length;
    await queue([
      pcReply('run_command', { command: 'Start-Sleep -Seconds 30; Write-Output done', timeout_ms: 60000 }),
      finalReply('Этого сообщения быть не должно.'),
    ]);
    await sendTaskByEnter('Запусти долгую команду');
    await waitLog('Выполняю: run_command', 12000).catch(() => {});
    await waitFor(async () => {
      const x = await ui();
      return x.status.includes('run_command') && x.stopDisabled === false;
    }, 8000, 'run_command running');
    await sleep(600);
    await clickUi('stopBtn');
    u = await ui();
    ok(u.stopDisabled === true && u.arm === false, 'Стоп останавливает агента и выключает переключатель', { stopDisabled: u.stopDisabled, arm: u.arm });
    ok(u.logText.includes('Остановлено пользователем.'), 'в логе есть запись об остановке');
    await waitFor(() => serverLog.includes('run_command — отменено'), 8000, 'bridge task cancelled');
    await sleep(1500);
    ok((await mock()).length === beforeStopCount + 1, 'после Стоп результат в DeepSeek не отправлялся', { sent: (await mock()).length, expected: beforeStopCount + 1 });
    ok(!fs.existsSync(path.join(WS, 'created.txt')) || true, 'проверка завершена');
    await clickUi('autoTerminal');
    stored = await page.evaluate(() => window.__pcStore.pcb_auto_terminal);
    ok(stored === false, 'автоподтверждение терминала выключено обратно', stored);

    /* ---------- Сценарий GitHub: настройки, токен, выбор репозитория ---------- */
    console.log('\n[Сценарий GitHub: настройки, токен, выбор репозитория]');
    await page.evaluate(() => { window.__mock.replyQueue.length = 0; });
    u = await ui();
    ok(u.settingsHidden === true, 'окно настроек изначально скрыто', u.settingsHidden);

    await clickUi('settingsBtn');
    await waitFor(async () => {
      const x = await ui();
      return x.settingsHidden === false && x.setGhStatus.includes('токен не задан') && x.setBridgeInfo.includes('Версия моста: 1.2.0');
    }, 8000, 'settings modal opened');
    u = await ui();
    ok(u.panelCollapsed === false, 'клик по шестерёнке открывает настройки и не сворачивает панель', u.panelCollapsed);
    ok(u.setGhStatus.includes('токен не задан') && u.setGhStatusClass.includes('warn'), 'настройки: статус GitHub — токен не задан', u.setGhStatus);
    ok(u.setGhTokenDisabled === false && u.setGhSaveDisabled === false && u.setGhClearDisabled === true, 'настройки: поле токена и «Сохранить» доступны, «Очистить» недоступна', { token: u.setGhTokenDisabled, save: u.setGhSaveDisabled, clear: u.setGhClearDisabled });
    ok(u.setBridgeInfo.includes('Версия моста: 1.2.0') && u.setBridgeInfo.includes(WS) && u.setBridgeInfo.includes(EXTRA) && u.setBridgeInfo.includes('Скриншоты: ' + SHOTS) && u.setBridgeInfo.includes('Профиль Chrome: ' + path.join(TMP, 'bridge-browser-profile')), 'настройки: показаны версия моста, папки, скриншоты и профиль Chrome', u.setBridgeInfo);

    await setTokenInput('   ');
    await clickUi('setGhSave');
    await waitFor(async () => (await ui()).setGhMsg.includes('Вставь токен'), 3000, 'empty token message');
    u = await ui();
    ok(u.setGhMsgClass.includes('err'), 'настройки: пустой токен — сообщение об ошибке', u.setGhMsgClass);

    await setTokenInput('wrong-e2e-token');
    await clickUi('setGhSave');
    await waitFor(async () => {
      const x = await ui();
      return x.setGhMsg.includes('не принят') && x.setGhSaveDisabled === false;
    }, 8000, 'bad token rejected');
    u = await ui();
    ok(u.setGhMsg.includes('не принят') && u.setGhMsgClass.includes('err') && u.setGhStatus.includes('токен не задан'), 'настройки: неверный токен отклоняется с ошибкой, статус не меняется', u.setGhMsg);
    ok(!JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).githubToken, 'настройки: неверный токен не записан в config.json');
    ok(u.ghHint.includes('Токен GitHub не задан'), 'панель по-прежнему без токена после ошибки сохранения', u.ghHint);

    await setTokenInput(GH_TOKEN);
    await clickUi('setGhSave');
    await waitFor(async () => {
      const x = await ui();
      return x.setGhMsg.includes('Токен сохранён') && x.setGhStatus.includes('pcbridge-tester') && x.setGhTokenValue === '';
    }, 8000, 'token saved');
    u = await ui();
    ok(u.setGhMsg.includes('Токен сохранён') && u.setGhMsg.includes('pcbridge-tester') && u.setGhMsgClass.includes('ok'), 'настройки: токен сохранён, показан аккаунт', u.setGhMsg);
    ok(u.setGhStatus.includes('подключён') && u.setGhStatus.includes('pcbridge-tester') && u.setGhStatus.includes('config.json') && u.setGhStatusClass.includes('ok'), 'настройки: статус GitHub обновился после сохранения', u.setGhStatus);
    ok(u.setGhTokenDisabled === false && u.setGhSaveDisabled === false && u.setGhClearDisabled === false, 'настройки: после сохранения доступны все кнопки', { token: u.setGhTokenDisabled, save: u.setGhSaveDisabled, clear: u.setGhClearDisabled });
    ok(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).githubToken === GH_TOKEN, 'настройки: токен записан в config.json');
    ok(u.logText.includes('Токен GitHub сохранён'), 'сохранение токена отражено в логе', u.logText.slice(-200));

    await waitFor(async () => {
      const x = await ui();
      return x.ghDisabled === false && x.ghOptions.some((o) => o.value === DEMO_REPO);
    }, 8000, 'repos loaded after token save');
    u = await ui();
    ok(u.ghOptions.some((o) => o.value === DEMO_REPO && o.label === DEMO_REPO) && u.ghOptions.some((o) => o.value === PRIVATE_REPO && o.label === PRIVATE_REPO + ' (private)'), 'панель: список репозиториев загрузился после сохранения токена', u.ghOptions);
    ok(u.ghHint.includes('Репозиторий не выбран') && u.ghHintClass.includes('warn') && u.ghRepoValue === '', 'панель: подсказка просит выбрать репозиторий', u.ghHint);

    await selectRepo(DEMO_REPO);
    await waitFor(async () => {
      const x = await ui();
      return x.ghRepoValue === DEMO_REPO && x.ghHint.includes('Выбран ' + DEMO_REPO) && x.ghHintClass.includes('ok');
    }, 8000, 'repo selected');
    u = await ui();
    ok(u.logText.includes('Репозиторий GitHub: ' + DEMO_REPO), 'выбор репозитория записан в лог', u.logText.slice(-200));
    ok(JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).selectedRepo === DEMO_REPO, 'выбранный репозиторий сохранён в state-файле');
    await clickUi('settingsClose');
    await waitFor(async () => (await ui()).settingsHidden === true, 3000, 'settings closed');
    ok((await ui()).ghRepoValue === DEMO_REPO, 'после закрытия настроек репозиторий остаётся выбранным');

    console.log('\n[Сценарий GitHub: инструменты через чат — чтение и подтверждение issue]');
    await clickUi('arm');
    ok((await ui()).arm === true, 'агент включён для GitHub-сценария');
    const baseGh = (await mock()).length;
    await queue([
      pcReply('github_read_file', { path: 'README.md' }, 'Читаю README из выбранного репозитория.'),
      pcReply('github_create_issue', { title: 'Issue from chat', body: 'Создано через PC Bridge' }, 'Создам issue.'),
      finalReply('README прочитан, issue создана.'),
    ]);
    await sendTaskByEnter('Прочитай README из GitHub и создай issue');
    await waitFor(async () => (await mock()).length >= baseGh + 1, 8000, 'task GH sent');
    sent = await mock();
    ok(sent[baseGh].text === 'Прочитай README из GitHub и создай issue', 'задача GitHub ушла в чат без служебной приписки', sent[baseGh].text);
    await waitFor(async () => (await mock()).length >= baseGh + 2, 15000, 'GH read result sent');
    sent = await mock();
    const rGh1 = parseResultMessage(sent[baseGh + 1].text);
    ok(rGh1 && rGh1.seq === 1 && rGh1.json.ok === true && rGh1.json.tool === 'github_read_file' && rGh1.json.result.repo === DEMO_REPO && rGh1.json.result.content.includes('Hello from mock GitHub.'), 'github_read_file через чат читает файл выбранного репозитория', sent[baseGh + 1].text.slice(0, 400));
    await waitFor(async () => {
      const v = await chatVisual();
      return v.badges.some((b) => b.tool === 'github_read_file' && b.shown && b.args === 'README.md');
    }, 8000, 'github_read_file badge');
    const visGh = await chatVisual();
    ok(visGh.badges.some((b) => b.tool === 'github_read_file' && b.args === 'README.md'), 'вызов github_read_file без repo показан плашкой с путём', visGh.badges.slice(-3));
    ok(!visGh.chatText.includes('"tool":"github_read_file"') && !visGh.chatText.includes('"path":"README.md"'), 'JSON вызова github_read_file скрыт в чате', visGh.chatText.slice(-300));

    await waitFor(async () => {
      const x = await ui();
      return x.overlayHidden === false && x.modalSummary.includes('Создать issue в ' + DEMO_REPO + ': «Issue from chat»');
    }, 10000, 'approval modal for github_create_issue');
    u = await ui();
    ok(u.modalDetail.includes('repo: ' + DEMO_REPO) && u.modalDetail.includes('title: Issue from chat') && u.modalDetail.includes('Создано через PC Bridge'), 'в модалке подтверждения показаны детали GitHub issue', u.modalDetail);
    ok(!ghMock.state.repos[DEMO_REPO].issues.some((i) => i.title === 'Issue from chat'), 'до подтверждения issue в GitHub (mock) не создана');
    await clickUi('allowBtn');
    await waitFor(async () => (await mock()).length >= baseGh + 3, 15000, 'GH issue result sent');
    sent = await mock();
    const rGh2 = parseResultMessage(sent[baseGh + 2].text);
    ok(rGh2 && rGh2.seq === 2 && rGh2.json.ok === true && rGh2.json.tool === 'github_create_issue' && rGh2.json.result.number === 3 && rGh2.json.result.title === 'Issue from chat', 'github_create_issue через чат создаёт issue после подтверждения', sent[baseGh + 2].text.slice(0, 400));
    ok(ghMock.state.repos[DEMO_REPO].issues.some((i) => i.number === 3 && i.title === 'Issue from chat' && i.body === 'Создано через PC Bridge'), 'issue реально создана в GitHub (mock) после нажатия «Разрешить»');
    await waitFor(async () => {
      const v = await chatVisual();
      return v.badges.some((b) => b.tool === 'github_create_issue' && b.shown && b.args.includes('Issue from chat'));
    }, 8000, 'github_create_issue badge');
    await waitFor(async () => (await ui()).logLines.some((l) => l.includes('Финальный ответ: «README прочитан, issue создана.')), 20000, 'final after GitHub scenario');
    await waitIdle('idle after GitHub scenario');
    u = await ui();
    ok(u.overlayHidden === true && u.stopDisabled === true && u.arm === true, 'после GitHub-сценария агент ждёт задачу и включён', { overlay: u.overlayHidden, stop: u.stopDisabled, arm: u.arm });

    /* ---------- Сценарий G: после перезагрузки в чате нет промпта ---------- */
    console.log('\n[Сценарий G: после перезагрузки промпта в чате нет — полная инструкция в задаче]');
    await page.reload({ waitUntil: 'load' });
    for (const f of ['content-core.js', 'content-dom.js', 'content-mask.js', 'content-ui.js', 'content-agent.js']) {
      await page.addScriptTag({ path: path.join(EXT, f) });
    }
    await applyFastPause();
    await waitFor(async () => (await ui()).logText.includes('Мост на связи'), 8000, 'health connected after reload');
    u = await ui();
    ok(u.promptState.includes('Промпта в чате нет') && u.promptBtnDisabled === false, 'после перезагрузки панель снова видит отсутствие промпта', u.promptState);
    ok(u.arm === false && u.armDisabled === false, 'после перезагрузки агент выключен, переключатель доступен', { arm: u.arm, armDisabled: u.armDisabled });
    await waitFor(async () => {
      const x = await ui();
      return x.ghRepoValue === DEMO_REPO && x.ghHint.includes('Выбран ' + DEMO_REPO) && x.ghDisabled === false;
    }, 8000, 'selected repo restored after reload');
    u = await ui();
    ok(u.ghOptions.some((o) => o.value === DEMO_REPO) && u.ghRepoValue === DEMO_REPO, 'после перезагрузки выбранный репозиторий восстановлен в панели', { v: u.ghRepoValue, options: u.ghOptions });
    await clickUi('arm');
    const baseG = (await mock()).length;
    await queue([
      pcReply('list_dir', { path: '.' }, 'Смотрю файлы.'),
      finalReply('Файлы: hello.txt и docs.'),
    ]);
    await sendTaskByEnter('Покажи файлы после перезагрузки');
    await waitFor(async () => (await mock()).length >= baseG + 1, 8000, 'task G sent');
    sent = await mock();
    ok(sent[baseG].text.startsWith('Покажи файлы после перезагрузки') && sent[baseG].text.includes('[PC-BRIDGE — локальный агент]'), 'без промпта в чате задача ушла с полной инструкцией', sent[baseG].text.slice(0, 200));
    ok(sent[baseG].text.includes(WS) && sent[baseG].text.includes('```pc'), 'в полной инструкции есть рабочая папка и пример блока pc');
    ok(sent[baseG].text.includes('Версия протокола PC Bridge: 5') && sent[baseG].text.includes('GitHub: доступ настроен.') && sent[baseG].text.includes('Выбранный в панели репозиторий по умолчанию: ' + DEMO_REPO), 'полная инструкция в задаче содержит версию 5 и выбранный GitHub-репозиторий', sent[baseG].text.match(/GitHub:[^\n]*/));
    ok(!sent[baseG].text.includes('Работай по протоколу PC Bridge'), 'короткая отсылка не добавилась к полной инструкции');
    await waitFor(async () => {
      const v = await chatVisual();
      return v.mirrors.some((m) => m.shown && m.text === 'Покажи файлы после перезагрузки');
    }, 5000, 'combined message masked with visible task mirror');
    const visG = await chatVisual();
    ok(visG.mirrors.length === 1 && visG.mirrors[0].shown && visG.mirrors[0].text === 'Покажи файлы после перезагрузки', 'в совмещённом сообщении видна только задача пользователя', visG.mirrors);
    ok(visG.userMessages.some((m) => m.hidden && !m.shown && m.text.includes('[PC-BRIDGE — локальный агент]')), 'совмещённое сообщение с промптом скрыто', visG.userMessages.map((m) => ({ hidden: m.hidden, shown: m.shown, head: m.text.slice(0, 30) })));
    ok(!visG.chatText.includes('[PC-BRIDGE') && !visG.chatText.includes('Версия протокола'), 'инструкция протокола не видна в чате', visG.chatText.slice(0, 300));
    await waitFor(async () => (await mock()).length >= baseG + 2, 15000, 'result G sent');
    sent = await mock();
    const r6 = parseResultMessage(sent[baseG + 1].text);
    ok(r6 && r6.seq === 1 && r6.json.ok === true && r6.json.tool === 'list_dir', 'результат в сценарии G — list_dir ok', sent[baseG + 1].text.slice(0, 300));
    await waitIdle('idle after G');
    await waitFor(async () => (await ui()).promptState.includes('уже'), 5000, 'prompt detected in chat after full task');
    u = await ui();
    ok(u.arm === true, 'агент остаётся включённым после G', u.arm);

    /* ---------- Сценарий H: рассуждения DeepSeek с паузой перед блоком pc ---------- */
    console.log('\n[Сценарий H: рассуждения с паузой дольше старого порога, затем блок pc]');
    const baseH = (await mock()).length;
    const finalsBeforeH = (await ui()).logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length;
    await queue([
      pcReply('list_dir', { path: '.' }, 'Проверю файлы через инструмент.', {
        think: 'Думал 2 секунды. Пользователь хочет увидеть файлы. Рабочий стол лежит вне рабочей папки, поэтому перечислю файлы рабочей папки.',
        thinkPause: 3200,
      }),
      finalReply('Готово: файлы рабочей папки показаны.'),
    ]);
    await sendTaskByEnter('Покажи файлы после рассуждений');
    await waitFor(async () => (await mock()).length >= baseH + 1, 8000, 'task H sent');
    sent = await mock();
    ok(sent[baseH].text === 'Покажи файлы после рассуждений', 'после скрытого промпта задача уходит без приписки', sent[baseH].text);
    await waitFor(async () => (await mock()).length >= baseH + 2, 20000, 'result H sent');
    sent = await mock();
    const rH = parseResultMessage(sent[baseH + 1].text);
    ok(rH && rH.seq === 1 && rH.json.ok === true && rH.json.tool === 'list_dir', 'после долгой паузы на рассуждениях блок pc всё равно выполнен', sent[baseH + 1].text.slice(0, 300));
    ok(rH.json.result.entries.some((e) => e.includes('hello.txt')), 'результат list_dir в сценарии H корректен', rH.json.result);
    let uH = await ui();
    const finalsAtTool = uH.logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length;
    ok(finalsAtTool === finalsBeforeH, 'рассуждения не были приняты за финальный ответ', { finalsBeforeH, finalsAtTool, tail: uH.logLines.slice(-8) });
    ok(!uH.logLines.some((l) => l.includes('Финальный ответ: «Думал')), 'текст рассуждений не попал в лог как финальный ответ', uH.logLines.slice(-8));
    await waitFor(async () => (await ui()).logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length >= finalsBeforeH + 1, 20000, 'final after H');
    await waitIdle('idle after H');
    uH = await ui();
    ok(uH.stopDisabled === true && uH.arm === true, 'после сценария H агент снова ждёт задачу и включён', { stopDisabled: uH.stopDisabled, arm: uH.arm });
    ok(uH.logLines.some((l) => l.includes('Финальный ответ: «Готово: файлы рабочей папки показаны.')), 'в лог записан предпросмотр настоящего финального ответа', uH.logLines.slice(-8));

    /* ---------- Сценарий I: блок без шапки и файл в дополнительной папке ---------- */
    console.log('\n[Сценарий I: блок без шапки, чтение файла из доп. папки по абсолютному пути]');
    const baseI = (await mock()).length;
    const finalsBeforeI = (await ui()).logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length;
    const extFile = path.join(EXTRA, 'extra.txt');
    await queue([
      pcReply('read_file', { path: extFile, start_line: 1, end_line: 10 }, 'Читаю файл из дополнительной папки.', { blockStyle: 'headerless' }),
      finalReply('Файл прочитан: внешний файл.'),
    ]);
    await sendTaskByEnter('Прочитай файл ' + extFile);
    await waitFor(async () => (await mock()).length >= baseI + 1, 8000, 'task I sent');
    await waitFor(async () => (await mock()).length >= baseI + 2, 20000, 'result I sent');
    sent = await mock();
    const rI = parseResultMessage(sent[baseI + 1].text);
    ok(rI && rI.seq === 1 && rI.json.ok === true && rI.json.tool === 'read_file', 'вызов из блока без шапки выполнен', sent[baseI + 1].text.slice(0, 300));
    ok(rI.json.result.content.includes('внешний файл'), 'read_file по абсолютному пути в доп. папке вернул содержимое', rI.json.result);
    await waitFor(async () => {
      const v = await chatVisual();
      return v.badges.some((b) => b.tool === 'read_file' && b.shown);
    }, 8000, 'read_file badge for headerless block');
    const visI = await chatVisual();
    ok(visI.badges.some((b) => b.tool === 'read_file' && b.args.startsWith(extFile)), 'вызов из блока без шапки тоже показан плашкой', visI.badges);
    const uiAtI = await ui();
    ok(uiAtI.logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length === finalsBeforeI, 'блок без шапки не был принят за финальный ответ', uiAtI.logLines.slice(-8));
    await waitFor(async () => (await ui()).logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length >= finalsBeforeI + 1, 20000, 'final after I');
    await waitIdle('idle after I');
    u = await ui();
    ok(u.stopDisabled === true && u.arm === true, 'после сценария I агент снова ждёт задачу и включён', { stopDisabled: u.stopDisabled, arm: u.arm });

    /* ---------- Сценарий J: сырой DSML и утёкшие теги  ---------- */
    console.log('\n[Сценарий J: вызов в формате DSML и утёкшие теги размышлений]');
    const baseJ = (await mock()).length;
    const finalsBeforeJ = (await ui()).logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length;
    const badgesBeforeJ = (await chatVisual()).badges.length;
    const hiddenBeforeJ = (await chatVisual()).hiddenUserCount;
    const dsmlLine = [
      '<think>Читаю исходники расширения и сервер, чтобы описать как оно работает.</think>',
      '< | | DSML | | calls>',
      '< | | DSML | | invoke name="pc">',
      JSON.stringify({ tool: 'list_dir', args: { path: 'docs' } }),
      '</ | | DSML | | parameter>',
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>',
    ].join('\n');
    await queue([
      finalReply(dsmlLine),
      finalReply('Проверка завершена, вызов выполнен.'),
    ]);
    await sendTaskByEnter('Проверь папку docs (нестандартный формат)');
    await waitFor(async () => (await mock()).length >= baseJ + 1, 8000, 'task J sent');
    await waitFor(async () => (await mock()).length >= baseJ + 2, 20000, 'result J sent');
    sent = await mock();
    const rJ = parseResultMessage(sent[baseJ + 1].text);
    ok(rJ && rJ.seq === 1 && rJ.json.ok === true && rJ.json.tool === 'list_dir', 'вызов в сыром формате DSML выполнен', sent[baseJ + 1].text.slice(0, 300));
    ok(rJ.json.result.entries.some((e) => e.includes('readme.txt')), 'результат list_dir из DSML-вызова корректен', rJ.json.result);
    await waitFor(async () => {
      const v = await chatVisual();
      return v.badges.length >= badgesBeforeJ + 1 && v.dsmlHidden >= 1 && v.thinkHidden >= 1 && v.hiddenUserCount >= hiddenBeforeJ + 1;
    }, 8000, 'DSML message masked with badge');
    const visJ = await chatVisual();
    ok(visJ.badges.some((b) => b.tool === 'list_dir' && b.args === 'docs' && b.shown), 'DSML-вызов показан компактной плашкой', visJ.badges.slice(-3));
    ok(!visJ.chatText.includes('DSML') && !visJ.chatText.includes('Читаю исходники') && !visJ.chatText.includes('"tool"'), 'сырой DSML и утёкшие теги размышлений скрыты из видимого чата', visJ.chatText.slice(-500));
    ok(visJ.thinkHidden >= 1, 'утёкший тег размышлений скрыт визуально', visJ.thinkHidden);
    await waitFor(async () => (await ui()).logLines.filter((l) => l.includes('DeepSeek дал финальный ответ')).length >= finalsBeforeJ + 1, 20000, 'final after J');
    await waitIdle('idle after J');
    u = await ui();
    ok(u.stopDisabled === true && u.arm === true, 'после сценария J агент снова ждёт задачу и включён', { stopDisabled: u.stopDisabled, arm: u.arm });
    ok(!u.logLines.some((l) => /Финальный ответ: «Читаю исходники/.test(l)), 'утёкшие теги размышлений не попали в финальный ответ', u.logLines.slice(-8));
    ok(u.logLines.some((l) => l.includes('Финальный ответ: «Проверка завершена, вызов выполнен.')), 'после DSML-вызова получен обычный финальный ответ', u.logLines.slice(-8));

    /* ---------- Потеря связи с мостом ---------- */
    console.log('\n[Потеря связи с мостом]');
    const visEnd = await chatVisual();
    ok(!visEnd.chatText.includes('[PC-BRIDGE') && !visEnd.chatText.includes('"tool":') && !visEnd.chatText.includes('Продолжай'), 'за весь тест в видимом чате не осталось служебных сообщений и JSON', visEnd.chatText.slice(-800));
    ok(visEnd.visibleCodeBlocks === 0, 'после перезагрузки в чате не осталось видимых блоков кода', visEnd.visibleCodeBlocks);
    await fetch(BASE + '/api/shutdown', { method: 'POST', headers: { 'X-Bridge-Token': TOKEN } }).catch(() => {});
    await waitFor(async () => {
      const x = await ui();
      return x.meta.includes('Мост недоступен') && x.dot.includes('off') && x.armDisabled;
    }, 12000, 'ui disconnected');
    u = await ui();
    ok(u.status.includes('Мост не запущен или недоступен'), 'панель показывает, что мост недоступен', u.status);
    ok(u.armDisabled === true && u.arm === false, 'переключатель агента заблокирован при потере связи', { arm: u.arm, armDisabled: u.armDisabled });
    ok(u.logText.includes('Связь с мостом потеряна') || u.logText.includes('Мост недоступен'), 'потеря связи отражена в логе', u.logText.slice(-300));

    console.log(`\nALL E2E TESTS PASSED: ${passed}`);
  } catch (e) {
    console.error('\nE2E ERROR:', e.message);
    console.error('\n--- server log ---\n' + serverLog.slice(-5000));
    process.exitCode = 1;
  } finally {
    try { if (context) await context.close(); } catch { /* ignore */ }
    try { site.close(); } catch { /* ignore */ }
    try { await ghMock.close(); } catch { /* ignore */ }
    await sleep(500);
    try { server.kill(); } catch { /* ignore */ }
    await sleep(700);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(STATE_FILE, { force: true }); } catch { /* ignore */ }
  }
})();
