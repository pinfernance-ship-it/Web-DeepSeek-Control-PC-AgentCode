'use strict';

/* PC Bridge — панель управления в Shadow DOM и модальное окно подтверждения */

(() => {
  const PCB = (window.__pcBridge = window.__pcBridge || {});
  if (PCB.uiLoaded) return;
  PCB.uiLoaded = true;

  const HOST_ID = 'pc-bridge-host';

  const CSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    .hidden { display: none !important; }
    .panel {
      position: fixed; top: 72px; right: 16px; width: 312px;
      background: #15171d; color: #e7e9f0; border: 1px solid #2c3140; border-radius: 12px;
      box-shadow: 0 14px 40px rgba(0,0,0,.5);
      font: 13px/1.4 "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif;
      overflow: hidden; user-select: none; color-scheme: dark;
    }
    .panel.collapsed { width: auto; min-width: 150px; }
    .panel.collapsed .body { display: none; }
    .head { display: flex; align-items: center; gap: 8px; padding: 9px 10px 9px 12px; background: #1b1e27; border-bottom: 1px solid #2c3140; cursor: pointer; }
    .panel.collapsed .head { border-bottom: 0; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #7a8194; flex: none; }
    .dot.on { background: #35c27a; box-shadow: 0 0 8px rgba(53,194,122,.7); }
    .dot.off { background: #ff5d5d; box-shadow: 0 0 8px rgba(255,93,93,.5); }
    .dot.wait { background: #f0b429; }
    .title { font-weight: 600; font-size: 13px; letter-spacing: .2px; flex: 1; white-space: nowrap; }
    .iconbtn { background: transparent; border: 0; color: #9aa3b8; cursor: pointer; padding: 1px 7px; border-radius: 6px; font-size: 14px; line-height: 1.2; font-family: inherit; }
    .iconbtn:hover { background: #2a2f3d; color: #fff; }
    .body { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 9px; }
    .meta { font-size: 12px; color: #9aa3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sw { display: flex; align-items: center; gap: 8px; cursor: pointer; position: relative; }
    .sw input { position: absolute; opacity: 0; width: 0; height: 0; pointer-events: none; }
    .sw .slider { width: 34px; height: 19px; border-radius: 10px; background: #3a4052; position: relative; flex: none; transition: background .15s; }
    .sw .slider::after { content: ""; position: absolute; top: 2px; left: 2px; width: 15px; height: 15px; border-radius: 50%; background: #fff; transition: transform .15s; }
    .sw input:checked + .slider { background: #4d6bfe; }
    .sw input:checked + .slider::after { transform: translateX(15px); }
    .sw input:disabled + .slider { opacity: .45; }
    .sw input:disabled ~ .lbl { opacity: .55; }
    .sw .lbl { font-size: 12.5px; color: #e7e9f0; }
    .sw.master .lbl { font-weight: 600; font-size: 13px; }
    .section { border-top: 1px solid #262b38; padding-top: 8px; display: flex; flex-direction: column; gap: 6px; }
    .section-title { font-size: 11px; text-transform: uppercase; letter-spacing: .5px; color: #7f879b; }
    .hint { font-size: 11px; color: #7f879b; line-height: 1.35; }
    .status { font-size: 12px; color: #cfd4e2; background: #0f1116; border: 1px solid #232836; border-radius: 8px; padding: 6px 8px; min-height: 30px; word-break: break-word; }
    .status.busy { border-color: #3c4c8f; color: #c9d3ff; }
    .row { display: flex; gap: 6px; }
    .btn { flex: 1; border: 1px solid #333a4d; background: #222736; color: #e7e9f0; border-radius: 8px; padding: 6px 8px; font: inherit; font-size: 12px; cursor: pointer; }
    .btn:hover:not(:disabled) { background: #2b3144; }
    .btn:disabled { opacity: .45; cursor: default; }
    .btn.danger { border-color: #6b2d33; background: #3a1e22; color: #ffb4b4; }
    .btn.danger:hover:not(:disabled) { background: #4a2328; }
    .btn.primary { border-color: #3552c9; background: #3f5be0; color: #fff; }
    .btn.primary:hover:not(:disabled) { background: #4c68f0; }
    .btn.ok { border-color: #23744a; background: #1e5c3b; color: #d7ffe8; }
    .btn.ok:hover:not(:disabled) { background: #23744a; }
    .btn.prompt { flex: none; width: 100%; border-color: #3a4a8f; background: #232b4a; color: #d6deff; }
    .btn.prompt:hover:not(:disabled) { background: #2c3760; }
    .protocol { gap: 6px; }
    .prompt-state.ok { color: #7fe0a8; }
    .prompt-state.warn { color: #f3c35b; }
    .prompt-state.none { color: #7f879b; }
    .log { background: #0c0e12; border: 1px solid #202532; border-radius: 8px; padding: 6px 8px; height: 168px; overflow-y: auto; font: 11px/1.45 Consolas, "Cascadia Mono", monospace; user-select: text; color-scheme: dark; }
    .log:empty::before { content: "Здесь будут события агента."; color: #4d5466; }
    .log-line { display: flex; gap: 6px; word-break: break-word; }
    .log-time { color: #5d6478; flex: none; }
    .log-text { white-space: pre-wrap; }
    .log-info .log-text { color: #b9c0d4; }
    .log-ok .log-text { color: #7fe0a8; }
    .log-warn .log-text { color: #f3c35b; }
    .log-err .log-text { color: #ff8a8a; }
    .log-call .log-text { color: #9db4ff; }
    .log-task .log-text { color: #e7e9f0; }
    .log-approval .log-text { color: #f3c35b; }
    .overlay { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; padding: 16px; }
    .modal { width: min(580px, 100%); max-height: 88vh; display: flex; flex-direction: column; background: #171a22; color: #e7e9f0; border: 1px solid #3a4158; border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.6); font: 13px/1.4 "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif; overflow: hidden; user-select: none; color-scheme: dark; }
    .modal-head { padding: 12px 16px; background: #22202a; border-bottom: 1px solid #3a3648; display: flex; gap: 8px; align-items: flex-start; }
    .modal-head .warn { color: #f3c35b; font-size: 16px; line-height: 1.2; flex: none; }
    .modal-summary { font-weight: 600; word-break: break-word; }
    .modal-body { padding: 12px 16px; overflow: auto; }
    .modal-detail { margin: 0; white-space: pre-wrap; word-break: break-word; background: #0d0f14; border: 1px solid #262c3c; border-radius: 8px; padding: 10px; font: 12px/1.45 Consolas, "Cascadia Mono", monospace; max-height: 46vh; overflow: auto; user-select: text; }
    .modal-foot { padding: 12px 16px; display: flex; gap: 8px; border-top: 1px solid #262c3c; background: #141720; }
    .modal-foot .btn { padding: 8px 10px; font-size: 13px; }
    .modal-note { font-size: 11px; color: #8b93a8; margin-top: 8px; }
  `;

  const MARKUP = `
    <div class="panel" id="panel">
      <div class="head" id="head" title="Свернуть / развернуть">
        <span class="dot wait" id="dot"></span>
        <span class="title" id="title">PC Bridge</span>
        <button type="button" class="iconbtn" id="collapseBtn" title="Свернуть / развернуть">—</button>
      </div>
      <div class="body">
        <div class="meta" id="meta">Проверка связи с мостом…</div>
        <label class="sw master" id="armWrap" title="Когда включено, отправка сообщения в чат запускает агента с доступом к ПК">
          <input type="checkbox" id="arm"><span class="slider"></span><span class="lbl">Агент включён</span>
        </label>
        <div class="section protocol">
          <button type="button" class="btn prompt" id="promptBtn">Отправить системный промпт</button>
          <div class="hint prompt-state none" id="promptState">Проверяю, есть ли промпт в чате…</div>
        </div>
        <div class="section">
          <div class="section-title">Автоподтверждение</div>
          <label class="sw" title="run_command и open_app выполняются без подтверждения">
            <input type="checkbox" id="autoTerminal"><span class="slider"></span><span class="lbl">Терминал и программы</span>
          </label>
          <label class="sw" title="browser_open, browser_click, browser_fill, browser_press, browser_close_tab выполняются без подтверждения">
            <input type="checkbox" id="autoBrowser"><span class="slider"></span><span class="lbl">Браузер (действия)</span>
          </label>
          <label class="sw" title="write_file и edit_file выполняются без подтверждения">
            <input type="checkbox" id="autoWrites"><span class="slider"></span><span class="lbl">Запись и правка файлов</span>
          </label>
          <div class="hint">Чтение файлов, поиск, снимки страниц и экрана — всегда без спроса.</div>
        </div>
        <div class="status" id="status">Ожидание задачи</div>
        <div class="row">
          <button type="button" class="btn danger" id="stopBtn" disabled>Стоп</button>
          <button type="button" class="btn" id="clearBtn">Очистить лог</button>
        </div>
        <div class="log" id="log"></div>
      </div>
    </div>
    <div class="overlay hidden" id="overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head"><span class="warn">⚠</span><span class="modal-summary" id="modalSummary"></span></div>
        <div class="modal-body">
          <pre class="modal-detail" id="modalDetail"></pre>
          <div class="modal-note" id="modalNote">Агент ждёт решения. Пока подтверждение не дано, действие не выполняется.</div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn ok" id="allowBtn">Разрешить</button>
          <button type="button" class="btn danger" id="denyBtn">Отклонить</button>
        </div>
      </div>
    </div>
  `;

  function buildUi() {
    const old = document.getElementById(HOST_ID);
    if (old) old.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position: fixed !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; display: block !important;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const wrap = document.createElement('div');
    wrap.innerHTML = MARKUP;
    shadow.append(style, wrap);

    const q = (id) => shadow.getElementById(id);
    const refs = {
      panel: q('panel'), head: q('head'), dot: q('dot'), collapseBtn: q('collapseBtn'),
      meta: q('meta'), arm: q('arm'), armWrap: q('armWrap'),
      promptBtn: q('promptBtn'), promptState: q('promptState'),
      autoTerminal: q('autoTerminal'), autoBrowser: q('autoBrowser'), autoWrites: q('autoWrites'),
      status: q('status'), stopBtn: q('stopBtn'), clearBtn: q('clearBtn'), log: q('log'),
      overlay: q('overlay'), modalSummary: q('modalSummary'), modalDetail: q('modalDetail'),
      modalNote: q('modalNote'), allowBtn: q('allowBtn'), denyBtn: q('denyBtn'),
    };

    (document.documentElement || document.body).appendChild(host);
    PCB.host = host;
    PCB.shadow = shadow;
    PCB.ui.refs = refs;
  }

  function appendLogLine(entry) {
    const logEl = PCB.ui && PCB.ui.refs.log;
    if (!logEl) return;
    const line = document.createElement('div');
    line.className = 'log-line log-' + entry.type;
    const t = document.createElement('span');
    t.className = 'log-time';
    t.textContent = entry.t;
    const x = document.createElement('span');
    x.className = 'log-text';
    x.textContent = entry.text;
    line.append(t, x);
    logEl.appendChild(line);
    while (logEl.childElementCount > 260) logEl.removeChild(logEl.firstElementChild);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function canSendPrompt() {
    const st = PCB.state;
    return !!(st.connected && !st.contextDead && !st.busy && !st.promptSending && !st.internalSending);
  }

  function updatePromptState() {
    const ui = PCB.ui;
    if (!ui || !ui.refs || !ui.refs.promptState) return;
    const r = ui.refs;
    const st = PCB.state;

    let has = false;
    try {
      has = Date.now() < st.promptOverrideUntil || (PCB.dom && PCB.dom.hasProtocolInChat ? PCB.dom.hasProtocolInChat() : false);
    } catch {
      has = false;
    }
    st.promptInChat = has;

    let text;
    let cls;
    if (st.promptSending) {
      text = 'Отправляю промпт в чат…';
      cls = 'warn';
    } else if (!st.healthChecked) {
      text = 'Проверяю, есть ли промпт в чате…';
      cls = 'none';
    } else if (!st.connected || st.contextDead) {
      text = 'Промпт: мост недоступен.';
      cls = 'none';
    } else if (has) {
      text = '✓ Промпт уже в этом чате — задачи идут без длинной инструкции.';
      cls = 'ok';
    } else {
      text = 'Промпта в чате нет — инструкция добавится к задаче автоматически.';
      cls = 'warn';
    }
    r.promptState.textContent = text;
    r.promptState.className = 'hint prompt-state ' + cls;
    r.promptBtn.disabled = !canSendPrompt();
  }

  function updateUI() {
    const ui = PCB.ui;
    if (!ui) return;
    const r = ui.refs;
    const st = PCB.state;
    const active = !!(st.busy || st.promptSending);

    r.dot.className = 'dot ' + (st.contextDead ? 'off' : !st.healthChecked ? 'wait' : st.connected ? 'on' : 'off');

    const connText = st.contextDead
      ? 'Расширение обновлено — перезагрузи страницу (F5).'
      : !st.healthChecked
        ? 'Проверка связи с мостом…'
        : st.connected
          ? 'Мост на связи'
          : 'Мост недоступен';
    const ws = st.health && st.health.workspace ? st.health.workspace : '';
    r.meta.textContent = connText + (st.connected && ws ? ' · ' + ws : '');
    const roots = st.connected && st.health && Array.isArray(st.health.allowed_roots) && st.health.allowed_roots.length
      ? st.health.allowed_roots
      : (st.connected && st.health && st.health.workspace ? [st.health.workspace] : []);
    r.meta.title = st.connected && st.health
      ? ('Разрешённые папки: ' + roots.join('; ') + '\nСкриншоты: ' + (st.health.screenshots_dir || ''))
      : connText;

    r.arm.checked = st.armed;
    r.arm.disabled = !st.connected || st.contextDead;
    r.autoTerminal.checked = st.autoApproveTerminal;
    r.autoBrowser.checked = st.autoApproveBrowser;
    r.autoWrites.checked = st.autoApproveWrites;

    let text = st.phase;
    if (st.contextDead) text = 'Расширение обновлено или выгружено — перезагрузи страницу (F5).';
    else if (!st.connected) text = st.healthChecked
      ? 'Мост не запущен или недоступен. Запусти start-bridge.cmd в папке проекта.'
      : 'Проверка связи с мостом…';
    else if (st.promptSending) text = st.phase;
    else if (!st.armed && !st.busy) text = 'Агент выключен. Включи «Агент включён» и отправь задачу в чат.';
    else if (st.busy && st.stepCount > 0) text = st.phase + ' (шаг ' + st.stepCount + ')';
    r.status.textContent = text;
    r.status.className = 'status' + (active ? ' busy' : '');
    r.stopBtn.disabled = !active;
    r.promptBtn.disabled = !canSendPrompt();

    r.panel.classList.toggle('collapsed', st.collapsed);
    r.collapseBtn.textContent = st.collapsed ? '+' : '—';
  }

  function showApproval(info) {
    const r = PCB.ui.refs;
    const st = PCB.state;
    r.modalSummary.textContent = 'Требуется подтверждение: ' + info.summary;
    r.modalDetail.textContent = info.detail || '';
    r.modalNote.textContent = 'Агент ждёт решения. Действие не выполняется, пока ты не нажмёшь «Разрешить».';
    r.allowBtn.disabled = false;
    r.denyBtn.disabled = false;
    r.overlay.classList.remove('hidden');
    st.modalBusy = false;
  }

  function hideApproval() {
    const ui = PCB.ui;
    if (!ui) return;
    const r = ui.refs;
    r.overlay.classList.add('hidden');
    r.allowBtn.disabled = false;
    r.denyBtn.disabled = false;
    PCB.state.modalBusy = false;
  }

  function setModalBusy(text) {
    const r = PCB.ui.refs;
    r.allowBtn.disabled = true;
    r.denyBtn.disabled = true;
    r.modalNote.textContent = text;
  }

  function clearLog() {
    PCB.state.logs.length = 0;
    if (PCB.ui) PCB.ui.refs.log.textContent = '';
  }

  function bindUiEvents() {
    const r = PCB.ui.refs;
    const st = PCB.state;

    r.head.addEventListener('click', () => {
      st.collapsed = !st.collapsed;
      PCB.saveStored();
      updateUI();
    });

    r.arm.addEventListener('change', () => {
      if (!st.connected) {
        r.arm.checked = false;
        return;
      }
      if (r.arm.checked) {
        st.armed = true;
        PCB.log('Агент включён. Отправь задачу в поле ввода DeepSeek (Enter или кнопка отправки).', 'ok');
        updateUI();
      } else {
        st.armed = false;
        if (st.busy && PCB.agent) PCB.agent.stop('Агент выключен пользователем.');
        else updateUI();
      }
    });

    r.autoTerminal.addEventListener('change', () => {
      st.autoApproveTerminal = r.autoTerminal.checked;
      PCB.saveStored();
      PCB.log('Автоподтверждение (терминал и программы): ' + (st.autoApproveTerminal ? 'ВКЛ' : 'выкл'), 'info');
    });
    r.autoBrowser.addEventListener('change', () => {
      st.autoApproveBrowser = r.autoBrowser.checked;
      PCB.saveStored();
      PCB.log('Автоподтверждение (браузер): ' + (st.autoApproveBrowser ? 'ВКЛ' : 'выкл'), 'info');
    });
    r.autoWrites.addEventListener('change', () => {
      st.autoApproveWrites = r.autoWrites.checked;
      PCB.saveStored();
      PCB.log('Автоподтверждение (запись файлов): ' + (st.autoApproveWrites ? 'ВКЛ' : 'выкл'), 'info');
    });

    r.stopBtn.addEventListener('click', () => {
      if (PCB.agent) PCB.agent.stop('Остановлено пользователем.');
    });
    r.promptBtn.addEventListener('click', () => {
      if (r.promptBtn.disabled) return;
      if (PCB.agent && typeof PCB.agent.sendPrompt === 'function') PCB.agent.sendPrompt();
    });
    r.clearBtn.addEventListener('click', clearLog);

    r.allowBtn.addEventListener('click', () => {
      if (PCB.agent) PCB.agent.decideApproval(true);
    });
    r.denyBtn.addEventListener('click', () => {
      if (PCB.agent) PCB.agent.decideApproval(false);
    });
  }

  PCB.onLog = appendLogLine;
  PCB.updateUI = updateUI;
  PCB.updatePromptState = updatePromptState;
  PCB.ui = { refs: null, showApproval, hideApproval, setModalBusy };
  PCB.buildUi = () => {
    buildUi();
    bindUiEvents();
  };
  PCB.showApproval = showApproval;
  PCB.hideApproval = hideApproval;
  PCB.setModalBusy = setModalBusy;
})();
