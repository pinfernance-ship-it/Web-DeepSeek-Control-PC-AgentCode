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
    .body { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 9px; max-height: calc(100vh - 132px); overflow-y: auto; }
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
    .hint.warn { color: #f3c35b; }
    .hint.ok { color: #7fe0a8; }
    .hint.err { color: #ff8a8a; }
    .select { flex: 1; min-width: 0; background: #0f1116; color: #e7e9f0; border: 1px solid #2c3346; border-radius: 8px; padding: 6px 8px; font: inherit; font-size: 12px; cursor: pointer; color-scheme: dark; }
    .select:disabled { opacity: .55; cursor: default; }
    .btn.sq { flex: none; width: 34px; padding: 6px 0; }
    .input { width: 100%; background: #0f1116; border: 1px solid #2c3346; color: #e7e9f0; border-radius: 8px; padding: 7px 9px; font: inherit; font-size: 12.5px; user-select: text; color-scheme: dark; }
    .input:focus { outline: none; border-color: #4d6bfe; }
    .input:disabled { opacity: .5; }
    .set-section { display: flex; flex-direction: column; gap: 8px; }
    .set-title { font-size: 11px; text-transform: uppercase; letter-spacing: .5px; color: #7f879b; }
    .set-info { font-size: 12px; color: #c3c9d9; line-height: 1.5; white-space: pre-wrap; word-break: break-word; background: #0f1116; border: 1px solid #232836; border-radius: 8px; padding: 8px 10px; user-select: text; }
    .set-link { color: #8fa3ff; }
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
        <button type="button" class="iconbtn" id="settingsBtn" title="Настройки">⚙</button>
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
          <div class="section-title">GitHub</div>
          <div class="row">
            <select class="select" id="ghRepo" title="Репозиторий для github-инструментов"></select>
            <button type="button" class="btn sq" id="ghRefresh" title="Обновить список репозиториев">⟳</button>
          </div>
          <div class="hint" id="ghHint">Проверяю GitHub…</div>
        </div>
        <div class="section">
          <div class="section-title">Автоподтверждение</div>
          <label class="sw" title="run_command и open_app выполняются без подтверждения">
            <input type="checkbox" id="autoTerminal"><span class="slider"></span><span class="lbl">Терминал и программы</span>
          </label>
          <label class="sw" title="browser_open, browser_click, browser_fill, browser_press, browser_close_tab выполняются без подтверждения">
            <input type="checkbox" id="autoBrowser"><span class="slider"></span><span class="lbl">Браузер (действия)</span>
          </label>
          <label class="sw" title="write_file, edit_file, copy_path, move_path, delete_path и изменения в GitHub (запись и удаление файлов, ветки, issues, pull request) выполняются без подтверждения">
            <input type="checkbox" id="autoWrites"><span class="slider"></span><span class="lbl">Запись, правка и GitHub</span>
          </label>
          <div class="hint">Чтение файлов, поиск, снимки страницы и экрана, чтение GitHub — всегда без спроса.</div>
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
    <div class="overlay hidden" id="settingsOverlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head"><span class="warn">⚙</span><span class="modal-summary">Настройки</span></div>
        <div class="modal-body">
          <div class="set-section">
            <div class="set-title">GitHub</div>
            <div class="hint" id="setGhStatus">GitHub: проверяю…</div>
            <input type="password" class="input" id="setGhToken" placeholder="Вставь токен GitHub: ghp_… или github_pat_…" autocomplete="off" spellcheck="false" />
            <div class="row">
              <button type="button" class="btn primary" id="setGhSave">Сохранить токен</button>
              <button type="button" class="btn danger" id="setGhClear">Очистить</button>
            </div>
            <div class="hint" id="setGhMsg"></div>
            <div class="hint">Токен хранится только в config.json на этом ПК и не попадает в чат. Нужны права Contents, Issues, Pull requests (Read and write) и Metadata (Read). <a class="set-link" href="https://github.com/settings/tokens" target="_blank" rel="noopener noreferrer">Создать токен на GitHub</a></div>
          </div>
          <div class="set-section">
            <div class="set-title">Мост</div>
            <div class="set-info" id="setBridgeInfo">Нет данных о мосте.</div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" id="settingsClose">Закрыть</button>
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
      panel: q('panel'), head: q('head'), dot: q('dot'), collapseBtn: q('collapseBtn'), settingsBtn: q('settingsBtn'),
      meta: q('meta'), arm: q('arm'), armWrap: q('armWrap'),
      promptBtn: q('promptBtn'), promptState: q('promptState'),
      ghRepo: q('ghRepo'), ghRefresh: q('ghRefresh'), ghHint: q('ghHint'),
      autoTerminal: q('autoTerminal'), autoBrowser: q('autoBrowser'), autoWrites: q('autoWrites'),
      status: q('status'), stopBtn: q('stopBtn'), clearBtn: q('clearBtn'), log: q('log'),
      overlay: q('overlay'), modalSummary: q('modalSummary'), modalDetail: q('modalDetail'),
      modalNote: q('modalNote'), allowBtn: q('allowBtn'), denyBtn: q('denyBtn'),
      settingsOverlay: q('settingsOverlay'), settingsClose: q('settingsClose'),
      setGhStatus: q('setGhStatus'), setGhToken: q('setGhToken'), setGhSave: q('setGhSave'),
      setGhClear: q('setGhClear'), setGhMsg: q('setGhMsg'), setBridgeInfo: q('setBridgeInfo'),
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

  /* ---------- GitHub и настройки ---------- */

  function applyGithubSettings(settings) {
    const st = PCB.state;
    const g = settings && settings.github && typeof settings.github === 'object' ? settings.github : null;
    if (!g) return;
    st.githubAuth = g;
    st.githubConfigured = !!g.configured;
    if (typeof g.selected_repo === 'string') st.githubSelected = g.selected_repo;
    if (st.health && typeof st.health === 'object') {
      st.health.github = { configured: !!g.configured, source: g.source || '', selected_repo: st.githubSelected || '' };
    }
    if (settings) {
      st.bridgeInfo = {
        version: settings.version || '',
        workspace: settings.workspace || '',
        allowed_roots: Array.isArray(settings.allowed_roots) ? settings.allowed_roots : [],
        screenshots_dir: settings.screenshots_dir || '',
        browser_profile_dir: settings.browser_profile_dir || '',
      };
    }
  }

  function updateGithubUi() {
    const ui = PCB.ui;
    if (!ui || !ui.refs || !ui.refs.ghRepo) return;
    const r = ui.refs;
    const st = PCB.state;
    const connected = !!(st.connected && !st.contextDead);
    const repos = Array.isArray(st.githubRepos) ? st.githubRepos : [];
    const sel = st.githubSelected || '';
    const seen = new Set();

    let placeholder;
    if (!connected) placeholder = 'Нет связи с мостом';
    else if (!st.githubReposLoaded) placeholder = st.githubLoading ? 'Загружаю список…' : 'Список не загружен';
    else if (st.githubError) placeholder = 'Список недоступен';
    else if (!st.githubConfigured) placeholder = 'Токен не задан';
    else if (!repos.length) placeholder = 'Репозитории не найдены';
    else placeholder = '— выбери репозиторий —';

    const opts = [{ value: '', label: placeholder }];
    if (sel && !repos.some((x) => x && x.full_name === sel)) {
      opts.push({ value: sel, label: sel + ' (текущий)' });
    }
    for (const x of repos) {
      if (!x || !x.full_name || seen.has(x.full_name)) continue;
      seen.add(x.full_name);
      opts.push({ value: x.full_name, label: x.full_name + (x.private ? ' (private)' : '') });
    }
    if (sel) seen.add(sel);

    const sig = opts.map((o) => o.value + '\u0000' + o.label).join('\u0001');
    if (r.ghRepo.getAttribute('data-sig') !== sig) {
      r.ghRepo.textContent = '';
      for (const o of opts) {
        const el = document.createElement('option');
        el.value = o.value;
        el.textContent = o.label;
        r.ghRepo.appendChild(el);
      }
      r.ghRepo.setAttribute('data-sig', sig);
    }
    r.ghRepo.value = sel && seen.has(sel) ? sel : '';
    r.ghRepo.disabled = !connected || st.githubLoading || !st.githubConfigured;
    r.ghRefresh.disabled = !connected || st.githubLoading;
    r.ghRefresh.textContent = st.githubLoading ? '…' : '⟳';

    let text;
    let cls = '';
    if (!connected) {
      text = 'Мост недоступен — GitHub недоступен.';
    } else if (st.githubLoading) {
      text = 'Загружаю данные GitHub…';
    } else if (st.githubError) {
      text = st.githubError;
      cls = 'err';
    } else if (!st.githubReposLoaded) {
      text = 'Список репозиториев ещё не загружен.';
    } else if (!st.githubConfigured) {
      text = 'Токен GitHub не задан — открой настройки (⚙) и вставь токен.';
      cls = 'warn';
    } else if (sel) {
      text = 'Выбран ' + sel + ' — модель использует его в github-инструментах по умолчанию.';
      cls = 'ok';
    } else if (!repos.length) {
      text = 'Токен принят, но доступных репозиториев нет.';
      cls = 'warn';
    } else {
      text = 'Репозиторий не выбран — выбери его из списка, чтобы модель работала с ним без явного repo.';
      cls = 'warn';
    }
    r.ghHint.textContent = text;
    r.ghHint.className = 'hint' + (cls ? ' ' + cls : '');
    r.ghHint.title = text;
  }

  async function loadGithubRepos(force) {
    const st = PCB.state;
    if (!st.connected || st.contextDead) {
      updateGithubUi();
      return;
    }
    if (st.githubLoading) return;
    if (st.githubReposLoaded && !force) {
      updateGithubUi();
      return;
    }
    st.githubLoading = true;
    st.githubError = '';
    updateGithubUi();
    const r = await PCB.bridgeApi('GET', '/api/github/repos');
    st.githubLoading = false;
    const d = r.data || {};
    if (r.httpStatus === 200 && d.ok) {
      st.githubConfigured = !!d.configured;
      if (typeof d.selected_repo === 'string') st.githubSelected = d.selected_repo;
      st.githubRepos = Array.isArray(d.repos) ? d.repos : [];
      st.githubError = '';
      if (st.health && typeof st.health === 'object') {
        st.health.github = { configured: st.githubConfigured, source: d.source || '', selected_repo: st.githubSelected || '' };
      }
    } else {
      st.githubError = d.error || ('Не удалось получить список репозиториев (HTTP ' + r.httpStatus + ').');
      if (Array.isArray(d.repos)) st.githubRepos = d.repos;
      if (typeof d.configured === 'boolean') st.githubConfigured = d.configured;
    }
    st.githubReposLoaded = true;
    updateGithubUi();
  }

  async function onGithubRepoChange() {
    const st = PCB.state;
    const r = PCB.ui.refs;
    const repo = r.ghRepo.value;
    if (!repo || repo === st.githubSelected) {
      updateGithubUi();
      return;
    }
    if (st.githubLoading) return;
    const prev = st.githubSelected;
    st.githubLoading = true;
    st.githubError = '';
    updateGithubUi();
    const res = await PCB.bridgeApi('POST', '/api/github/select', { repo });
    st.githubLoading = false;
    const d = res.data || {};
    if (res.httpStatus === 200 && d.ok) {
      st.githubSelected = d.selected_repo || repo;
      if (st.health && typeof st.health === 'object') {
        st.health.github = Object.assign({}, st.health.github || {}, { configured: true, selected_repo: st.githubSelected });
      }
      PCB.log('Репозиторий GitHub: ' + st.githubSelected, 'ok');
      if (typeof PCB.updatePromptState === 'function') PCB.updatePromptState();
    } else {
      st.githubSelected = prev;
      st.githubError = d.error || ('Не удалось выбрать репозиторий (HTTP ' + res.httpStatus + ').');
      PCB.log('GitHub: ' + st.githubError, 'err');
    }
    updateGithubUi();
  }

  function renderSettings() {
    const ui = PCB.ui;
    if (!ui || !ui.refs || !ui.refs.setGhStatus) return;
    const r = ui.refs;
    const st = PCB.state;
    const connected = !!(st.connected && !st.contextDead);
    const g = st.githubAuth;
    const env = !!(g && g.env_override);

    let text;
    let cls = '';
    if (!connected) {
      text = 'GitHub: мост недоступен.';
    } else if (!g) {
      text = st.githubSettingsLoading ? 'GitHub: проверяю…' : 'GitHub: нет данных.';
    } else if (g.configured) {
      const who = g.login ? 'аккаунт ' + g.login : 'аккаунт не подтверждён';
      const src = g.source === 'env'
        ? 'токен из переменной PC_BRIDGE_GITHUB_TOKEN'
        : g.source === 'config'
          ? 'токен из config.json'
          : g.source === 'git'
            ? 'токен из Git Credential Manager'
            : 'токен найден';
      text = 'GitHub: подключён — ' + who + ' (' + src + ').';
      cls = g.error ? 'warn' : 'ok';
      if (g.error) text += ' Ошибка: ' + g.error;
    } else {
      text = 'GitHub: токен не задан. Вставь токен ниже — он сохранится в config.json на этом ПК.';
      cls = 'warn';
    }
    if (env) text += ' Сейчас действует токен из переменной окружения — она важнее config.json.';
    r.setGhStatus.textContent = text;
    r.setGhStatus.className = 'hint' + (cls ? ' ' + cls : '');

    const busy = !!st.githubSettingsLoading;
    r.setGhToken.disabled = busy || env;
    r.setGhSave.disabled = busy || env || !connected;
    r.setGhClear.disabled = busy || env || !connected || !(g && (g.source === 'config' || g.selected_repo));

    const msg = st.githubSettingsMsg || '';
    r.setGhMsg.textContent = msg;
    r.setGhMsg.className = 'hint' + (st.githubSettingsMsgType ? ' ' + st.githubSettingsMsgType : '');

    const bi = st.bridgeInfo;
    if (bi) {
      const roots = Array.isArray(bi.allowed_roots) ? bi.allowed_roots : [];
      const lines = [
        'Версия моста: ' + (bi.version || '—'),
        'Рабочая папка: ' + (bi.workspace || '—'),
        'Разрешённые папки:',
        ...(roots.length ? roots.map((x) => '  • ' + x) : ['  —']),
        'Скриншоты: ' + (bi.screenshots_dir || '—'),
        'Профиль Chrome: ' + (bi.browser_profile_dir || '—'),
      ];
      r.setBridgeInfo.textContent = lines.join('\n');
    } else {
      r.setBridgeInfo.textContent = connected ? 'Загружаю данные о мосте…' : 'Мост недоступен.';
    }
  }

  async function loadGithubSettings() {
    const st = PCB.state;
    if (!st.connected || st.contextDead) {
      renderSettings();
      return;
    }
    if (st.githubSettingsLoading) return;
    st.githubSettingsLoading = true;
    renderSettings();
    const r = await PCB.bridgeApi('GET', '/api/settings');
    st.githubSettingsLoading = false;
    const d = r.data || {};
    if (r.httpStatus === 200 && d.ok) {
      applyGithubSettings(d);
    } else {
      st.githubSettingsMsg = d.error || ('Не удалось получить настройки (HTTP ' + r.httpStatus + ').');
      st.githubSettingsMsgType = 'err';
    }
    renderSettings();
  }

  function openSettings() {
    const r = PCB.ui.refs;
    const st = PCB.state;
    st.githubSettingsMsg = '';
    st.githubSettingsMsgType = '';
    r.setGhToken.value = '';
    r.settingsOverlay.classList.remove('hidden');
    renderSettings();
    loadGithubSettings();
  }

  function closeSettings() {
    const r = PCB.ui.refs;
    r.settingsOverlay.classList.add('hidden');
    r.setGhToken.value = '';
  }

  function setSettingsMsg(text, type) {
    const st = PCB.state;
    st.githubSettingsMsg = String(text || '');
    st.githubSettingsMsgType = type || '';
    renderSettings();
  }

  async function saveGithubToken() {
    const st = PCB.state;
    const r = PCB.ui.refs;
    if (st.githubSettingsLoading) return;
    const token = r.setGhToken.value.trim();
    if (!token) {
      setSettingsMsg('Вставь токен GitHub в поле выше.', 'err');
      return;
    }
    if (/\s/.test(token)) {
      setSettingsMsg('Токен не должен содержать пробелы — скопируй его целиком.', 'err');
      return;
    }
    st.githubSettingsLoading = true;
    st.githubSettingsMsg = 'Проверяю токен на GitHub…';
    st.githubSettingsMsgType = '';
    renderSettings();
    const res = await PCB.bridgeApi('POST', '/api/settings/github', { token });
    st.githubSettingsLoading = false;
    const d = res.data || {};
    if (res.httpStatus === 200 && d.ok) {
      applyGithubSettings(d.settings);
      r.setGhToken.value = '';
      const who = d.login || (st.githubAuth && st.githubAuth.login) || '';
      st.githubSettingsMsg = 'Токен сохранён' + (who ? ' (аккаунт ' + who + ')' : '') + '.'
        + (d.env_override ? ' Но действует токен из переменной PC_BRIDGE_GITHUB_TOKEN — она важнее.' : '');
      st.githubSettingsMsgType = d.env_override ? 'warn' : 'ok';
      PCB.log('Токен GitHub сохранён' + (who ? ' (аккаунт ' + who + ')' : '') + '.', 'ok');
      st.githubReposLoaded = false;
      st.githubRepos = [];
      renderSettings();
      loadGithubRepos(true);
    } else {
      st.githubSettingsMsg = d.error || ('Не удалось сохранить токен (HTTP ' + res.httpStatus + ').');
      st.githubSettingsMsgType = 'err';
      renderSettings();
    }
  }

  async function clearGithubToken() {
    const st = PCB.state;
    const r = PCB.ui.refs;
    if (st.githubSettingsLoading) return;
    st.githubSettingsLoading = true;
    st.githubSettingsMsg = 'Удаляю токен…';
    st.githubSettingsMsgType = '';
    renderSettings();
    const res = await PCB.bridgeApi('POST', '/api/settings/github', { clear: true });
    st.githubSettingsLoading = false;
    const d = res.data || {};
    if (res.httpStatus === 200 && d.ok) {
      applyGithubSettings(d.settings);
      r.setGhToken.value = '';
      st.githubSettingsMsg = 'Токен GitHub удалён из config.json.'
        + (d.env_override ? ' Но действует токен из переменной PC_BRIDGE_GITHUB_TOKEN.' : ' Выбранный репозиторий сброшен.');
      st.githubSettingsMsgType = d.env_override ? 'warn' : 'ok';
      st.githubRepos = [];
      st.githubReposLoaded = false;
      PCB.log('Токен GitHub удалён из config.json.', 'info');
      renderSettings();
      loadGithubRepos(true);
    } else {
      st.githubSettingsMsg = d.error || ('Не удалось удалить токен (HTTP ' + res.httpStatus + ').');
      st.githubSettingsMsgType = 'err';
      renderSettings();
    }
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

    updateGithubUi();
    if (r.settingsOverlay && !r.settingsOverlay.classList.contains('hidden')) renderSettings();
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

    r.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openSettings();
    });
    r.settingsClose.addEventListener('click', closeSettings);
    r.setGhSave.addEventListener('click', () => { saveGithubToken(); });
    r.setGhClear.addEventListener('click', () => { clearGithubToken(); });
    r.setGhToken.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        saveGithubToken();
      }
    });
    r.ghRepo.addEventListener('change', () => { onGithubRepoChange(); });
    r.ghRefresh.addEventListener('click', (e) => {
      e.stopPropagation();
      loadGithubRepos(true);
    });
  }

  PCB.onLog = appendLogLine;
  PCB.updateUI = updateUI;
  PCB.updatePromptState = updatePromptState;
  PCB.ui = {
    refs: null,
    showApproval,
    hideApproval,
    setModalBusy,
    updateGithubUi,
    loadGithubRepos,
    onGithubRepoChange,
    renderSettings,
    loadGithubSettings,
    openSettings,
    closeSettings,
    saveGithubToken,
    clearGithubToken,
  };
  PCB.buildUi = () => {
    buildUi();
    bindUiEvents();
  };
  PCB.showApproval = showApproval;
  PCB.hideApproval = hideApproval;
  PCB.setModalBusy = setModalBusy;
})();
