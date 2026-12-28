'use strict';

/* Интеграционный смоук-тест моста. Запуск: node test/smoke.js
   Использует временную рабочую папку, временный профиль Chrome и отдельный порт. */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { startMockGithub, DEMO_REPO, PRIVATE_REPO } = require('./mock-github');

const ROOT = path.resolve(__dirname, '..');
const PORT = 17329;
const TOKEN = 'smoke-test-token';
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = 'C:\\Temp\\opencode\\pcbridge-smoke';
const WS = path.join(TMP, 'workspace');
const EXTRA = path.join(TMP, 'shared');
const SHOTS = path.join(TMP, 'shots');
const PROFILE = path.join(TMP, 'chrome-profile');
const CONFIG_FILE = path.join(TMP, 'config-smoke.json');
const GH_TOKEN = 'smoke-gh-token';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

let passed = 0;
function ok(cond, label, extra) {
  if (cond) {
    passed++;
    console.log('  PASS  ' + label);
  } else {
    console.error('  FAIL  ' + label + (extra !== undefined ? ' :: ' + JSON.stringify(extra).slice(0, 1500) : ''));
    throw new Error('Test failed: ' + label);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, route, body) {
  const res = await fetch(BASE + route, {
    method,
    headers: { 'X-Bridge-Token': TOKEN, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

async function startTool(tool, args, flags = {}) {
  const r = await api('POST', '/api/tool', { tool, args, ...flags });
  if (!r.data || !r.data.ok) return { error: (r.data && r.data.error) || 'no response', status: r.status };
  return r.data.task;
}

async function decide(taskId, allow) {
  const r = await api('POST', '/api/decide', { taskId, allow });
  if (!r.data || !r.data.ok) throw new Error('decide failed: ' + JSON.stringify(r.data));
  return r.data.task;
}

async function waitTask(taskId, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const r = await api('GET', '/api/task/' + encodeURIComponent(taskId));
    if (!r.data || !r.data.ok) throw new Error('task lookup failed: ' + JSON.stringify(r.data));
    const t = r.data.task;
    if (t.status !== 'awaiting_approval' && t.status !== 'running') return t;
    await sleep(80);
  }
  throw new Error('Task timeout: ' + taskId);
}

async function runTool(tool, args, { flags = {}, approve = null, label } = {}) {
  let t = await startTool(tool, args, flags);
  ok(!t.error, (label || tool) + ' — принят мостом', t);
  if (approve !== null) {
    ok(t.status === 'awaiting_approval', (label || tool) + ' — ждёт подтверждения', t);
    if (approve) t = await decide(t.id, true);
    else t = await decide(t.id, false);
  }
  t = t.status === 'awaiting_approval' || t.status === 'running' ? await waitTask(t.id) : t;
  return t;
}

async function runToolFail(tool, args, flags = {}) {
  const started = await startTool(tool, args, flags);
  if (started.error) return started.error;
  const t = await waitTask(started.id);
  return t.result && t.result.ok === false ? t.result.error : '';
}

function mkFixtureFiles() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(EXTRA, 'nested'), { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(WS, 'hello.txt'), 'строка 1\nстрока 2\nстрока 3\n', 'utf8');
  fs.writeFileSync(path.join(WS, 'sub', 'code.txt'), 'const a = 1;\r\nconst b = 2;\r\n', 'utf8');
  fs.writeFileSync(path.join(EXTRA, 'shared.txt'), 'общий файл\n', 'utf8');
  fs.writeFileSync(path.join(EXTRA, 'nested', 'deep.md'), '# вложенный файл\n', 'utf8');
  fs.writeFileSync(path.join(TMP, 'outside.txt'), 'секрет снаружи', 'utf8');
}

function startTestSite() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Тестовая страница</title></head>
<body><h1>Проверка браузера</h1>
<input id="name" placeholder="Имя" />
<button id="greet" onclick="document.getElementById('out').textContent='Привет, '+document.getElementById('name').value">Поздороваться</button>
<button id="second" onclick="document.getElementById('out').textContent='Нажата вторая'">Вторая кнопка</button>
<div id="out">Пока пусто</div>
</body></html>`);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

(async () => {
  mkFixtureFiles();
  const stateFile = path.join(ROOT, '.pcbridge-state-' + PORT + '.json');
  fs.rmSync(stateFile, { force: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({
    port: PORT,
    token: 'file-config-token-must-not-be-used',
    workspace: WS,
    extraRoots: [EXTRA],
    screenshotsDir: SHOTS,
    browserProfileDir: PROFILE,
    githubRepo: '',
  }, null, 2));
  const site = await startTestSite();
  const sitePort = site.address().port;
  const ghMock = await startMockGithub({ tokens: [GH_TOKEN, 'smoke-gh-token-2'] });

  const env = {
    ...process.env,
    PC_BRIDGE_PORT: String(PORT),
    PC_BRIDGE_TOKEN: TOKEN,
    PC_BRIDGE_WORKSPACE: WS,
    PC_BRIDGE_EXTRA_ROOTS: EXTRA,
    PC_BRIDGE_SCREENSHOTS: SHOTS,
    PC_BRIDGE_BROWSER_PROFILE: PROFILE,
    PC_BRIDGE_CHROME: CHROME,
    PC_BRIDGE_CONFIG_FILE: CONFIG_FILE,
    PC_BRIDGE_GITHUB_API: ghMock.url,
    PC_BRIDGE_GITHUB_TOKEN: GH_TOKEN,
  };
  const server = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.setEncoding('utf8');
  server.stderr.setEncoding('utf8');
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (serverLog.includes('PC Bridge запущен')) { ready = true; break; }
      await sleep(100);
    }
    if (!ready) throw new Error('Server did not start:\n' + serverLog);
    console.log('Server started.');

    console.log('\n[HTTP / auth]');
    const noAuth = await fetch(BASE + '/api/health');
    ok(noAuth.status === 401, 'health без токена → 401', noAuth.status);
    const health = await api('GET', '/api/health');
    ok(health.data.ok && health.data.workspace === WS, 'health возвращает рабочую папку', health.data);
    ok(Array.isArray(health.data.allowed_roots) && health.data.allowed_roots.length === 2 && health.data.allowed_roots[0] === WS && health.data.allowed_roots[1] === EXTRA, 'health возвращает список разрешённых папок', health.data.allowed_roots);
    const badHost = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/health', headers: { Host: 'evil.example:80', 'X-Bridge-Token': TOKEN } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve(-1));
      req.end();
    });
    ok(badHost === 403, 'health с чужим Host → 403', badHost);

    console.log('\n[GitHub: health / settings / выбор репозитория]');
    ok(health.data.github && health.data.github.configured === true && health.data.github.source === 'env' && health.data.github.selected_repo === '', 'health сообщает о GitHub-токене из окружения и пустом выборе репозитория', health.data.github);
    ok(!JSON.stringify(health.data).includes(GH_TOKEN) && !('githubToken' in health.data), 'health не раскрывает токен GitHub', health.data.github);

    let ghRepos = await api('GET', '/api/github/repos');
    ok(ghRepos.status === 200 && ghRepos.data.ok && ghRepos.data.configured === true && ghRepos.data.source === 'env' && ghRepos.data.login === 'pcbridge-tester', '/api/github/repos возвращает аккаунт GitHub', ghRepos.data);
    ok(ghRepos.data.repos.length === 2 && ghRepos.data.repos.some((r) => r.full_name === DEMO_REPO) && ghRepos.data.repos.some((r) => r.full_name === PRIVATE_REPO && r.private === true), 'список репозиториев содержит оба репозитория (включая приватный)', ghRepos.data.repos);
    ok(!JSON.stringify(ghRepos.data).includes(GH_TOKEN), '/api/github/repos не раскрывает токен');

    let settingsRes = await api('GET', '/api/settings');
    ok(settingsRes.data.ok && settingsRes.data.github.configured && settingsRes.data.github.source === 'env' && settingsRes.data.github.env_override === true && settingsRes.data.github.login === 'pcbridge-tester', 'настройки показывают GitHub из переменной окружения', settingsRes.data.github);
    ok(settingsRes.data.version === '1.2.0' && settingsRes.data.workspace === WS && Array.isArray(settingsRes.data.allowed_roots) && settingsRes.data.allowed_roots.length === 2 && settingsRes.data.screenshots_dir === SHOTS && settingsRes.data.browser_profile_dir === PROFILE, 'настройки возвращают сведения о мосте', settingsRes.data);
    ok(!JSON.stringify(settingsRes.data).includes(GH_TOKEN), '/api/settings не раскрывает токен');

    const badTokenRes = await api('POST', '/api/settings/github', { token: 'wrong-token' });
    ok(badTokenRes.status === 400 && badTokenRes.data.ok === false && /не принят/i.test(badTokenRes.data.error), 'неверный токен GitHub отклоняется при сохранении', badTokenRes.data);
    ok(!JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).githubToken, 'неверный токен не записывается в config.json');

    const emptyTokenRes = await api('POST', '/api/settings/github', { token: '   ' });
    ok(emptyTokenRes.status === 400 && /Вставь токен/.test(emptyTokenRes.data.error), 'пустой токен GitHub отклоняется', emptyTokenRes.data);

    const saveRes = await api('POST', '/api/settings/github', { token: 'smoke-gh-token-2' });
    ok(saveRes.status === 200 && saveRes.data.ok && saveRes.data.saved === true && saveRes.data.login === 'pcbridge-tester' && saveRes.data.env_override === true, 'новый токен проверяется на GitHub и сохраняется (с пометкой о переменной окружения)', saveRes.data);
    ok(saveRes.data.settings && saveRes.data.settings.github.source === 'env' && saveRes.data.settings.github.env_override === true, 'при заданной переменной окружения активен токен из неё', saveRes.data.settings && saveRes.data.settings.github);
    let savedCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    ok(savedCfg.githubToken === 'smoke-gh-token-2' && savedCfg.workspace === WS && Array.isArray(savedCfg.extraRoots) && savedCfg.extraRoots[0] === EXTRA, 'токен записан в config.json, остальные поля сохранены', { keys: Object.keys(savedCfg), workspace: savedCfg.workspace });

    const clearRes = await api('POST', '/api/settings/github', { clear: true });
    ok(clearRes.status === 200 && clearRes.data.ok && clearRes.data.cleared === true && clearRes.data.env_override === true && clearRes.data.settings.github.configured === true && clearRes.data.settings.github.source === 'env', 'очистка удаляет токен из config.json, но переменная окружения остаётся активной', clearRes.data);
    savedCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    ok(!('githubToken' in savedCfg) && savedCfg.workspace === WS, 'после очистки поле githubToken удалено из config.json');

    const noRepo = await startTool('github_repo_info', {});
    ok(noRepo.error && /не выбран/.test(noRepo.error), 'без выбранного репозитория github_repo_info просит repo', noRepo);

    const selBadFmt = await api('POST', '/api/github/select', { repo: 'not a repo' });
    ok(selBadFmt.status === 400 && /owner\/name/.test(selBadFmt.data.error), 'выбор репозитория с неверным форматом отклоняется', selBadFmt.data);
    const selBad = await api('POST', '/api/github/select', { repo: 'pcbridge-tester/missing-repo' });
    ok(selBad.status === 400 && selBad.data.ok === false && /404/.test(selBad.data.error), 'выбор несуществующего репозитория отклоняется', selBad.data);

    const selRes = await api('POST', '/api/github/select', { repo: DEMO_REPO });
    ok(selRes.status === 200 && selRes.data.ok && selRes.data.selected_repo === DEMO_REPO && selRes.data.repo.default_branch === 'main', '/api/github/select выбирает репозиторий', selRes.data);
    const health2 = await api('GET', '/api/health');
    ok(health2.data.github.selected_repo === DEMO_REPO, 'health показывает выбранный репозиторий', health2.data.github);
    const afterSel = await api('GET', '/api/github/repos');
    ok(afterSel.data.selected_repo === DEMO_REPO, '/api/github/repos возвращает выбранный репозиторий', afterSel.data.selected_repo);

    console.log('\n[GitHub: инструменты чтения]');
    let t;
    t = await runTool('github_list_repos', {}, { label: 'github_list_repos' });
    ok(t.result.ok && t.result.result.total === 2 && t.result.result.repos.some((r) => r.full_name === DEMO_REPO) && t.result.result.repos.some((r) => r.full_name === PRIVATE_REPO && r.private === true), 'github_list_repos возвращает репозитории', t.result);

    t = await runTool('github_repo_info', { repo: PRIVATE_REPO }, { label: 'github_repo_info (repo явно)' });
    ok(t.result.ok && t.result.result.repo === PRIVATE_REPO && t.result.result.private === true && t.result.result.default_branch === 'main', 'github_repo_info возвращает сведения о репозитории', t.result);

    t = await runTool('github_repo_info', {}, { label: 'github_repo_info (выбранный)' });
    ok(t.result.ok && t.result.result.repo === DEMO_REPO, 'github_repo_info без repo использует выбранный репозиторий', t.result);

    t = await runTool('github_list_dir', { path: '.' }, { label: 'github_list_dir' });
    ok(t.result.ok && t.result.result.entries.some((e) => e.includes('README.md')) && t.result.result.entries.some((e) => e.includes('src/')) && t.result.result.entries.some((e) => e.includes('docs/')), 'github_list_dir показывает корень репозитория', t.result);
    ok(t.result.result.entries.findIndex((e) => e.includes('[dir]')) < t.result.result.entries.findIndex((e) => e.includes('[file]')), 'github_list_dir выводит папки раньше файлов', t.result.result.entries);

    t = await runTool('github_list_dir', { path: 'src' }, { label: 'github_list_dir (src)' });
    ok(t.result.ok && t.result.result.entries.length === 1 && t.result.result.entries[0].includes('app.js'), 'github_list_dir показывает вложенную папку', t.result);

    t = await runTool('github_list_dir', { path: 'README.md' });
    ok(t.result && t.result.ok === false && /Это файл, а не папка/.test(t.result.error), 'github_list_dir объясняет, если путь указывает на файл', t.result);

    t = await runTool('github_read_file', { path: 'README.md' }, { label: 'github_read_file' });
    ok(t.result.ok && t.result.result.content.includes('Hello from mock GitHub.') && t.result.result.total_lines === 3 && t.result.result.start_line === 1 && t.result.result.end_line === 3 && t.result.result.sha, 'github_read_file читает файл из репозитория', t.result);

    t = await runTool('github_read_file', { path: 'src/app.js', start_line: 2, end_line: 3 }, { label: 'github_read_file (range)' });
    ok(t.result.ok && t.result.result.content.includes("return 'world';") && !t.result.result.content.includes('function hello') && t.result.result.end_line === 3, 'github_read_file учитывает диапазон строк', t.result);

    t = await runTool('github_read_file', { path: 'README.md', ref: 'develop' }, { label: 'github_read_file (ref)' });
    ok(t.result.ok && t.result.result.ref === 'develop' && t.result.result.content.includes('Demo Repo'), 'github_read_file читает файл из указанной ветки', t.result);

    t = await runTool('github_search_code', { query: 'hello' }, { label: 'github_search_code' });
    ok(t.result.ok && t.result.result.results.some((r) => r.path === 'src/app.js') && t.result.result.results[0].fragments.length >= 1 && /hello/i.test(t.result.result.results[0].fragments[0]), 'github_search_code находит код в репозитории', t.result);

    const searchBad = await runToolFail('github_search_code', { query: 'BADSEARCH' });
    ok(/422/.test(searchBad) && /Упрости запрос/.test(searchBad), 'github_search_code объясняет ошибку 422 поиска', searchBad);

    t = await runTool('github_list_commits', { limit: 5 }, { label: 'github_list_commits' });
    ok(t.result.ok && t.result.result.commits.length === 2 && t.result.result.commits[0].message === 'Add hello function' && /^[0-9a-f]{7}$/.test(t.result.result.commits[0].sha), 'github_list_commits возвращает коммиты', t.result);
    t = await runTool('github_list_commits', { path: 'README.md' }, { label: 'github_list_commits (path)' });
    ok(t.result.ok && t.result.result.commits.length === 1 && t.result.result.commits[0].message === 'Initial commit', 'github_list_commits фильтрует по пути', t.result);

    t = await runTool('github_list_branches', {}, { label: 'github_list_branches' });
    ok(t.result.ok && t.result.result.branches.some((b) => b.name === 'main' && b.protected === true) && t.result.result.branches.some((b) => b.name === 'develop' && b.protected === false), 'github_list_branches возвращает ветки', t.result);

    t = await runTool('github_list_issues', { state: 'all' }, { label: 'github_list_issues (all)' });
    ok(t.result.ok && t.result.result.issues.length === 2 && t.result.result.issues.some((i) => i.number === 1 && i.labels.includes('bug')) && t.result.result.issues.some((i) => i.number === 2 && i.state === 'closed'), 'github_list_issues возвращает issues с метками', t.result);
    t = await runTool('github_list_issues', {}, { label: 'github_list_issues (open)' });
    ok(t.result.ok && t.result.result.issues.length === 1 && t.result.result.issues[0].number === 1, 'github_list_issues по умолчанию показывает только open', t.result);

    t = await runTool('github_get_issue', { number: 1 }, { label: 'github_get_issue' });
    ok(t.result.ok && t.result.result.title === 'First issue' && t.result.result.comments.length === 1 && t.result.result.comments[0].body === 'Looking into it.' && t.result.result.comments_total === 1, 'github_get_issue возвращает issue с комментариями', t.result);

    const missingIssue = await runToolFail('github_get_issue', { number: 999 });
    ok(/404/.test(missingIssue), 'github_get_issue сообщает о ненайденной issue', missingIssue);

    console.log('\n[GitHub: изменения и подтверждения]');
    const issuesBefore = ghMock.state.repos[DEMO_REPO].issues.length;
    const askIssue = await startTool('github_create_issue', { title: 'Новая issue', body: 'Текст issue', labels: ['bug'] });
    ok(askIssue.status === 'awaiting_approval' && askIssue.approval.summary.includes('Создать issue в ' + DEMO_REPO) && askIssue.approval.detail.includes('Новая issue') && askIssue.approval.detail.includes('bug'), 'github_create_issue просит подтверждение', askIssue);
    ok(ghMock.state.repos[DEMO_REPO].issues.length === issuesBefore, 'до подтверждения issue не создана');
    const deniedIssue = await decide(askIssue.id, false);
    ok(deniedIssue.status === 'denied' && ghMock.state.repos[DEMO_REPO].issues.length === issuesBefore, 'отклонённая issue не создаётся', deniedIssue.status);
    t = await runTool('github_create_issue', { title: 'Новая issue', body: 'Текст issue', labels: ['bug'] }, { approve: true, label: 'github_create_issue' });
    ok(t.result.ok && t.result.result.number === 3 && t.result.result.title === 'Новая issue' && t.result.result.html_url.includes('/issues/3'), 'github_create_issue создаёт issue после подтверждения', t.result);
    const createdIssue = ghMock.state.repos[DEMO_REPO].issues.find((i) => i.number === 3);
    ok(createdIssue && createdIssue.body === 'Текст issue' && createdIssue.labels.includes('bug'), 'issue реально создана в GitHub (mock)');
    t = await runTool('github_create_issue', { title: 'Авто-issue' }, { flags: { autoApproveWrites: true }, label: 'github_create_issue (auto)' });
    ok(t.result.ok && t.result.result.number === 4, 'github_create_issue выполняется сразу при autoApproveWrites', t.result);

    const askWrite = await startTool('github_write_file', { path: 'notes/new.txt', content: 'Привет\nмир\n', message: 'Add note' });
    ok(askWrite.status === 'awaiting_approval' && askWrite.approval.summary.includes('Записать файл в GitHub ' + DEMO_REPO + ': notes/new.txt') && askWrite.approval.detail.includes('Привет'), 'github_write_file просит подтверждение и показывает содержимое', askWrite);
    ok(!ghMock.state.repos[DEMO_REPO].branches.main.files['notes/new.txt'], 'до подтверждения файл в репозитории не записан');
    t = await decide(askWrite.id, true);
    t = await waitTask(t.id);
    ok(t.result.ok && t.result.result.action === 'created' && t.result.result.path === 'notes/new.txt' && t.result.result.branch === null && /^[0-9a-f]{40}$/.test(t.result.result.commit_sha), 'github_write_file создаёт файл после подтверждения', t.result);
    ok(t.result.result.lines === 3 && t.result.result.bytes > 0, 'github_write_file возвращает размер и число строк', t.result.result);
    {
      const br = ghMock.state.repos[DEMO_REPO].branches.main;
      const text = ghMock.state.repos[DEMO_REPO].blobs[br.files['notes/new.txt']];
      ok(text === 'Привет\nмир\n', 'файл реально записан в GitHub (mock) с UTF-8 содержимым', text);
    }
    t = await runTool('github_write_file', { path: 'notes/new.txt', content: 'Привет\nмир\nещё строка\n' }, { flags: { autoApproveWrites: true }, label: 'github_write_file (update auto)' });
    ok(t.result.ok && t.result.result.action === 'updated', 'github_write_file обновляет существующий файл (sha подставляется автоматически)', t.result);
    t = await runTool('github_read_file', { path: 'notes/new.txt' }, { label: 'github_read_file (после записи)' });
    ok(t.result.ok && t.result.result.content.includes('ещё строка'), 'обновлённый файл читается из репозитория', t.result);

    const askBranch = await startTool('github_create_branch', { branch: 'feature/test', from: 'main' });
    ok(askBranch.status === 'awaiting_approval' && askBranch.approval.summary.includes('Создать ветку feature/test') && askBranch.approval.detail.includes('from: main'), 'github_create_branch просит подтверждение', askBranch);
    ok(!ghMock.state.repos[DEMO_REPO].branches['feature/test'], 'до подтверждения ветка не создана');
    t = await decide(askBranch.id, true);
    t = await waitTask(t.id);
    ok(t.result.ok && t.result.result.created === true && t.result.result.branch === 'feature/test' && t.result.result.from === 'main', 'github_create_branch создаёт ветку после подтверждения', t.result);
    ok(!!ghMock.state.repos[DEMO_REPO].branches['feature/test'], 'ветка реально создана в GitHub (mock)');
    const dupBranch = await runToolFail('github_create_branch', { branch: 'feature/test' }, { autoApproveWrites: true });
    ok(/Ветка уже существует/.test(dupBranch), 'github_create_branch сообщает о существующей ветке', dupBranch);
    t = await runTool('github_create_branch', { branch: 'feature/auto' }, { flags: { autoApproveWrites: true }, label: 'github_create_branch (auto)' });
    ok(t.result.ok && t.result.result.from === 'main' && t.result.result.created === true, 'github_create_branch без from ветвится от основной ветки и работает при autoApproveWrites', t.result);

    t = await runTool('github_write_file', { path: 'feature.txt', content: 'только в ветке\n', branch: 'feature/test', message: 'Add feature file' }, { flags: { autoApproveWrites: true }, label: 'github_write_file (branch)' });
    ok(t.result.ok && t.result.result.action === 'created' && t.result.result.branch === 'feature/test', 'github_write_file пишет в указанную ветку', t.result);
    {
      const r = ghMock.state.repos[DEMO_REPO];
      ok(!!r.branches['feature/test'].files['feature.txt'] && !r.branches.main.files['feature.txt'], 'файл появился только в ветке feature/test, не в main');
    }
    const askDel = await startTool('github_delete_file', { path: 'feature.txt', branch: 'feature/test' });
    ok(askDel.status === 'awaiting_approval' && askDel.approval.summary.includes('Удалить файл в GitHub ' + DEMO_REPO + ': feature.txt'), 'github_delete_file просит подтверждение', askDel);
    t = await decide(askDel.id, true);
    t = await waitTask(t.id);
    ok(t.result.ok && t.result.result.deleted === true && t.result.result.path === 'feature.txt' && t.result.result.branch === 'feature/test', 'github_delete_file удаляет файл после подтверждения', t.result);
    {
      const r = ghMock.state.repos[DEMO_REPO];
      ok(!r.branches['feature/test'].files['feature.txt'] && !r.branches.main.files['feature.txt'], 'файл удалён из ветки feature/test');
    }
    const delMissing = await runToolFail('github_delete_file', { path: 'no-such-file.txt' }, { autoApproveWrites: true });
    ok(/не найден/.test(delMissing), 'github_delete_file сообщает о ненайденном файле', delMissing);

    const askPr = await startTool('github_create_pull_request', { title: 'Add feature', head: 'feature/test', body: 'Тело PR' });
    ok(askPr.status === 'awaiting_approval' && askPr.approval.summary.includes('Создать pull request в ' + DEMO_REPO) && askPr.approval.detail.includes('head: feature/test') && askPr.approval.detail.includes('base: (ветка по умолчанию)'), 'github_create_pull_request просит подтверждение', askPr);
    t = await decide(askPr.id, true);
    t = await waitTask(t.id);
    ok(t.result.ok && t.result.result.number === 5 && t.result.result.head === 'feature/test' && t.result.result.base === 'main' && t.result.result.state === 'open', 'github_create_pull_request создаёт PR после подтверждения (base по умолчанию — main)', t.result);
    ok(ghMock.state.repos[DEMO_REPO].pulls.length === 1 && ghMock.state.repos[DEMO_REPO].pulls[0].body === 'Тело PR', 'PR реально создан в GitHub (mock)');
    const dupPr = await runToolFail('github_create_pull_request', { title: 'Ещё раз', head: 'feature/test' }, { autoApproveWrites: true });
    ok(/422/.test(dupPr) && /already exists/.test(dupPr), 'github_create_pull_request возвращает ошибку GitHub для дубликата PR', dupPr);
    const badPr = await startTool('github_create_pull_request', { title: 'Плохая ветка', head: 'bad branch' });
    ok(badPr.error && /head/.test(badPr.error), 'github_create_pull_request проверяет имя head', badPr);

    const badReadPath = await startTool('github_read_file', { path: '../secret.txt' });
    ok(badReadPath.error && /"\.\."/.test(badReadPath.error), 'github_read_file запрещает ".." в пути', badReadPath);
    const badIssue = await startTool('github_create_issue', { title: '   ' });
    ok(badIssue.error && /title/.test(badIssue.error), 'github_create_issue требует непустой title', badIssue);
    const badWriteBranch = await startTool('github_write_file', { path: 'a.txt', content: 'x', branch: 'bad branch' });
    ok(badWriteBranch.error && /Некорректное имя ветки/.test(badWriteBranch.error), 'github_write_file проверяет имя ветки', badWriteBranch);

    console.log('\n[Files]');
    t = await runTool('list_dir', { path: '.' }, { label: 'list_dir' });
    ok(t.result.ok && t.result.result.entries.some((e) => e.includes('hello.txt')) && t.result.result.entries.some((e) => e.includes('sub/')), 'list_dir показывает файлы и папки', t.result);

    t = await runTool('read_file', { path: 'hello.txt', start_line: 1, end_line: 10 }, { label: 'read_file' });
    ok(t.result.ok && t.result.result.content.includes('строка 1') && t.result.result.content.includes('строка 3') && t.result.result.total_lines === 3, 'read_file читает UTF-8 и кириллицу', t.result);

    const limitedRead = await runTool('read_file', { path: 'hello.txt', start_line: 2, end_line: 2 }, { label: 'read_file (range)' });
    ok(limitedRead.result.ok && limitedRead.result.result.content.includes('строка 2') && !limitedRead.result.result.content.includes('строка 1'), 'read_file учитывает диапазон строк', limitedRead.result);

    t = await runTool('read_file', { path: path.join(EXTRA, 'shared.txt'), start_line: 1, end_line: 10 }, { label: 'read_file (доп. корень)' });
    ok(t.result.ok && t.result.result.content.includes('общий файл'), 'read_file читает файл из дополнительной разрешённой папки по абсолютному пути', t.result);
    t = await runTool('list_dir', { path: EXTRA }, { label: 'list_dir (доп. корень)' });
    ok(t.result.ok && t.result.result.entries.some((e) => e.includes('shared.txt')) && t.result.result.entries.some((e) => e.includes('nested/')), 'list_dir показывает дополнительную разрешённую папку', t.result);

    t = await startTool('write_file', { path: 'new.txt', content: 'Привет\nмир\n' });
    ok(t.status === 'awaiting_approval' && t.approval.summary.includes('Создать файл new.txt'), 'write_file просит подтверждение', t);
    ok(!fs.existsSync(path.join(WS, 'new.txt')), 'до подтверждения файл не создан');
    t = await decide(t.id, true);
    t = await waitTask(t.id);
    ok(t.result.ok && t.result.result.action === 'created' && fs.readFileSync(path.join(WS, 'new.txt'), 'utf8') === 'Привет\nмир\n', 'write_file создаёт файл после разрешения', t.result);

    t = await runTool('write_file', { path: 'auto.txt', content: 'без спроса' }, { flags: { autoApproveWrites: true }, label: 'write_file (auto)' });
    ok(t.result.ok && fs.readFileSync(path.join(WS, 'auto.txt'), 'utf8') === 'без спроса', 'write_file выполняется сразу при autoApproveWrites', t.result);

    t = await startTool('write_file', { path: 'denied.txt', content: 'нельзя' });
    t = await decide(t.id, false);
    ok(t.status === 'denied' && t.result && !t.result.ok && !fs.existsSync(path.join(WS, 'denied.txt')), 'write_file при отказе не создаёт файл', t);

    t = await runTool('edit_file', { path: 'sub/code.txt', old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 10;\nconst b = 20;' }, { flags: { autoApproveWrites: true }, label: 'edit_file (CRLF)' });
    ok(t.result.ok && t.result.result.replacements === 1, 'edit_file находит фрагмент с LF в CRLF-файле', t.result);
    ok(fs.readFileSync(path.join(WS, 'sub', 'code.txt'), 'utf8') === 'const a = 10;\r\nconst b = 20;\r\n', 'edit_file сохраняет CRLF и не портит файл');

    const ambiguous = await startTool('edit_file', { path: 'sub/code.txt', old_string: '0', new_string: '9' }, { autoApproveWrites: true });
    ok(ambiguous.error && /встречается 2 раз/.test(ambiguous.error), 'edit_file отклоняет неоднозначную замену', ambiguous);

    const missing = await startTool('edit_file', { path: 'sub/code.txt', old_string: 'нет такого', new_string: 'x' }, { autoApproveWrites: true });
    ok(missing.error && /не найден/.test(missing.error), 'edit_file сообщает, если фрагмент не найден', missing);

    const escapeRead = await startTool('read_file', { path: '../outside.txt' });
    ok(escapeRead.error && /выходит за пределы/.test(escapeRead.error), 'read_file блокирует выход за рабочую папку', escapeRead);
    const escapeWrite = await startTool('write_file', { path: '../outside2.txt', content: 'x' }, { autoApproveWrites: true });
    ok(escapeWrite.error && /выходит за пределы/.test(escapeWrite.error), 'write_file блокирует выход за рабочую папку', escapeWrite);
    const absEscape = await startTool('read_file', { path: 'C:\\Windows\\win.ini' });
    ok(absEscape.error && /выходит за пределы/.test(absEscape.error), 'read_file блокирует абсолютный путь вне папки', absEscape);

    t = await runTool('search_text', { query: 'const', path: '.' }, { label: 'search_text' });
    ok(t.result.ok && t.result.result.returned === 2 && t.result.result.results.every((r) => r.startsWith('sub/code.txt:')), 'search_text находит строки', t.result);

    t = await runTool('write_file', { path: path.join(EXTRA, 'from-extra.txt'), content: 'в доп. папке' }, { flags: { autoApproveWrites: true }, label: 'write_file (доп. корень)' });
    ok(t.result.ok && fs.readFileSync(path.join(EXTRA, 'from-extra.txt'), 'utf8') === 'в доп. папке', 'write_file пишет в дополнительную разрешённую папку по абсолютному пути', t.result);
    const extraRootWrite = await startTool('write_file', { path: EXTRA, content: 'x' }, { autoApproveWrites: true });
    ok(extraRootWrite.error && /корню/.test(extraRootWrite.error), 'нельзя перезаписать корень разрешённой папки', extraRootWrite);

    console.log('\n[Files: find/copy/move/delete]');
    t = await runTool('find_files', { pattern: '*.txt', path: '.' }, { label: 'find_files' });
    ok(t.result.ok && t.result.result.results.some((r) => r.startsWith('hello.txt')) && t.result.result.results.some((r) => r.startsWith('sub/code.txt')), 'find_files находит файлы по маске', t.result);
    t = await runTool('find_files', { pattern: '**/*.md', path: EXTRA }, { label: 'find_files (доп. корень)' });
    ok(t.result.ok && t.result.result.results.length === 1 && t.result.result.results[0].toLowerCase().includes(path.join(EXTRA, 'nested', 'deep.md').toLowerCase()), 'find_files рекурсивно ищет в дополнительной папке', t.result);

    t = await runTool('copy_path', { from: 'hello.txt', to: 'hello-copy.txt' }, { flags: { autoApproveWrites: true }, label: 'copy_path (auto)' });
    ok(t.result.ok && t.result.result.type === 'file' && fs.readFileSync(path.join(WS, 'hello-copy.txt'), 'utf8').includes('строка 1'), 'copy_path копирует файл', t.result);
    const deniedCopy = await runTool('copy_path', { from: 'hello.txt', to: 'denied-copy.txt' }, { approve: false, label: 'copy_path (deny)' });
    ok(deniedCopy.status === 'denied' && !fs.existsSync(path.join(WS, 'denied-copy.txt')), 'copy_path без автоподтверждения можно отклонить', deniedCopy);
    const existingCopy = await startTool('copy_path', { from: 'hello.txt', to: 'hello-copy.txt' }, { autoApproveWrites: true });
    ok(existingCopy.error && /уже существует/.test(existingCopy.error), 'copy_path не перезаписывает цель без overwrite', existingCopy);

    t = await runTool('move_path', { from: 'hello-copy.txt', to: 'sub/moved.txt' }, { flags: { autoApproveWrites: true }, label: 'move_path' });
    ok(t.result.ok && !fs.existsSync(path.join(WS, 'hello-copy.txt')) && fs.existsSync(path.join(WS, 'sub', 'moved.txt')), 'move_path перемещает файл', t.result);
    t = await runTool('move_path', { from: 'sub/moved.txt', to: path.join(EXTRA, 'moved-shared.txt') }, { flags: { autoApproveWrites: true }, label: 'move_path (в доп. корень)' });
    ok(t.result.ok && fs.existsSync(path.join(EXTRA, 'moved-shared.txt')) && !fs.existsSync(path.join(WS, 'sub', 'moved.txt')), 'move_path переносит файл между разрешёнными папками', t.result);

    t = await runTool('copy_path', { from: 'sub', to: 'sub-copy' }, { flags: { autoApproveWrites: true }, label: 'copy_path (папка)' });
    ok(t.result.ok && fs.existsSync(path.join(WS, 'sub-copy', 'code.txt')), 'copy_path рекурсивно копирует папку', t.result);
    const delNonEmpty = await startTool('delete_path', { path: 'sub-copy' }, { autoApproveWrites: true });
    ok(delNonEmpty.error && /не пуста/.test(delNonEmpty.error), 'delete_path не удаляет непустую папку без recursive', delNonEmpty);
    t = await runTool('delete_path', { path: 'sub-copy', recursive: true }, { flags: { autoApproveWrites: true }, label: 'delete_path (recursive)' });
    ok(t.result.ok && !fs.existsSync(path.join(WS, 'sub-copy')), 'delete_path удаляет папку с содержимым при recursive', t.result);
    const delRoot = await startTool('delete_path', { path: EXTRA }, { autoApproveWrites: true });
    ok(delRoot.error && /корень/.test(delRoot.error), 'delete_path запрещает удалять корень разрешённой папки', delRoot);
    fs.writeFileSync(path.join(WS, 'to-delete.txt'), 'x', 'utf8');
    let delAsk = await startTool('delete_path', { path: 'to-delete.txt' });
    ok(delAsk.status === 'awaiting_approval', 'delete_path по умолчанию просит подтверждение', delAsk);
    delAsk = await decide(delAsk.id, true);
    delAsk = await waitTask(delAsk.id);
    ok(delAsk.result.ok && delAsk.result.result.deleted && !fs.existsSync(path.join(WS, 'to-delete.txt')), 'delete_path удаляет файл после подтверждения', delAsk.result);
    t = await runTool('delete_path', { path: path.join(EXTRA, 'moved-shared.txt') }, { flags: { autoApproveWrites: true }, label: 'delete_path (доп. корень)' });
    ok(t.result.ok && !fs.existsSync(path.join(EXTRA, 'moved-shared.txt')), 'delete_path удаляет файл в дополнительной папке', t.result);

    console.log('\n[Terminal]');
    const cmd = `Write-Output 'Привет из PowerShell'; Write-Output (Get-Location).Path; node -e "console.log('Node-Привет')"; python -c "print('Python-Привет')"`;
    t = await runTool('run_command', { command: cmd }, { approve: true, label: 'run_command' });
    ok(t.result.ok && t.result.result.exit_code === 0, 'run_command выполняется после подтверждения', t.result);
    ok(t.result.result.stdout.includes('Привет из PowerShell'), 'stdout: кириллица PowerShell', t.result.result.stdout);
    ok(t.result.result.stdout.includes('Node-Привет'), 'stdout: кириллица Node', t.result.result.stdout);
    ok(t.result.result.stdout.includes('Python-Привет'), 'stdout: кириллица Python', t.result.result.stdout);
    ok(t.result.result.stdout.includes(WS), 'cwd по умолчанию = рабочая папка', t.result.result.stdout);

    t = await runTool('run_command', { command: `Write-Error 'бум'; exit 7` }, { flags: { autoApproveTerminal: true }, label: 'run_command (exit 7)' });
    ok(t.result.ok && t.result.result.exit_code === 7 && t.result.result.stderr.includes('бум'), 'run_command возвращает exit code и stderr', t.result);

    const startedSleep = Date.now();
    t = await runTool('run_command', { command: 'Start-Sleep -Seconds 6', timeout_ms: 1000 }, { flags: { autoApproveTerminal: true }, label: 'run_command (timeout)' });
    ok(t.result.ok && t.result.result.timed_out === true && Date.now() - startedSleep < 6000, 'run_command останавливается по таймауту', { elapsed: Date.now() - startedSleep, res: t.result });

    let longTask = await startTool('run_command', { command: 'Start-Sleep -Seconds 30; Write-Output done', timeout_ms: 60000 }, { autoApproveTerminal: true });
    await sleep(400);
    const cancelRes = await api('POST', '/api/cancel', {});
    ok(cancelRes.data.ok && cancelRes.data.cancelled >= 1, '/api/cancel останавливает задачу', cancelRes.data);
    longTask = await waitTask(longTask.id, 8000);
    ok(longTask.status === 'cancelled' && longTask.result && longTask.result.ok === false, 'остановленная команда получает статус cancelled', longTask);

    console.log('\n[Apps & screen]');
    t = await runTool('open_app', { file: 'cmd.exe', args: ['/c', 'exit', '0'] }, { flags: { autoApproveTerminal: true }, label: 'open_app' });
    ok(t.result.ok && t.result.result.launched === true && t.result.result.file === 'cmd.exe', 'open_app запускает программу', t.result);
    ok(t.result.result.pid === null || typeof t.result.result.pid === 'number', 'open_app возвращает pid или null', t.result.result);

    t = await runTool('screenshot_screen', { mode: 'full' }, { label: 'screenshot_screen' });
    ok(t.result.ok && fs.existsSync(t.result.result.file) && fs.statSync(t.result.result.file).size > 1000, 'screenshot_screen сохраняет PNG', t.result);
    ok(t.result.result.width > 0 && t.result.result.height > 0, 'screenshot_screen возвращает размеры', t.result.result);
    const shotName = path.basename(t.result.result.file);
    const img = await api('GET', '/api/image?name=' + encodeURIComponent(shotName));
    ok(img.data.ok && img.data.mime === 'image/png' && img.data.data_base64.length > 500, '/api/image отдаёт скриншот', { ok: img.data.ok, len: img.data.data_base64 && img.data.data_base64.length });

    console.log('\n[Browser]');
    t = await runTool('browser_open', { url: `http://127.0.0.1:${sitePort}/` }, { flags: { autoApproveBrowser: true }, label: 'browser_open' });
    ok(t.result.ok && t.result.result.title === 'Тестовая страница', 'browser_open открывает страницу в отдельном Chrome', t.result);

    t = await runTool('browser_snapshot', {}, { label: 'browser_snapshot' });
    ok(t.result.ok && t.result.result.title === 'Тестовая страница', 'browser_snapshot читает заголовок', t.result);
    const lines = t.result.result.elements;
    const inputLine = lines.find((l) => l.includes('<input') && l.includes('Имя'));
    const btnLine = lines.find((l) => l.includes('<button') && l.includes('Поздороваться'));
    ok(!!inputLine && !!btnLine, 'browser_snapshot находит поле и кнопку', lines);
    const inputRef = /^(e\d+)/.exec(inputLine)[1];
    const btnRef = /^(e\d+)/.exec(btnLine)[1];

    t = await runTool('browser_click', { ref: inputRef }, { flags: { autoApproveBrowser: true }, label: 'browser_click (focus)' });
    ok(t.result.ok, 'browser_click кликает по ref', t.result);

    t = await runTool('browser_fill', { ref: inputRef, text: 'Мир' }, { flags: { autoApproveBrowser: true }, label: 'browser_fill' });
    ok(t.result.ok && t.result.result.chars === 3, 'browser_fill вводит текст', t.result);

    t = await runTool('browser_click', { ref: btnRef }, { flags: { autoApproveBrowser: true }, label: 'browser_click (button)' });
    ok(t.result.ok, 'browser_click нажимает кнопку', t.result);

    t = await runTool('browser_snapshot', {}, { label: 'browser_snapshot (after click)' });
    ok(t.result.ok && t.result.result.text.includes('Привет, Мир'), 'страница отреагировала на ввод и клик', t.result.result.text);

    t = await runTool('browser_screenshot', { full_page: false }, { label: 'browser_screenshot' });
    ok(t.result.ok && fs.existsSync(t.result.result.file) && fs.statSync(t.result.result.file).size > 1000, 'browser_screenshot сохраняет PNG', t.result);

    t = await runTool('browser_press', { key: 'Tab' }, { flags: { autoApproveBrowser: true }, label: 'browser_press' });
    ok(t.result.ok && t.result.result.pressed === 'Tab', 'browser_press нажимает клавишу', t.result);

    t = await runTool('browser_tabs', {}, { label: 'browser_tabs' });
    ok(t.result.ok && t.result.result.tabs.length === 1 && t.result.result.tabs[0].active === true, 'browser_tabs показывает активную вкладку', t.result);

    t = await runTool('browser_click', { ref: btnRef }, { approve: false, label: 'browser_click (deny)' });
    ok(t.status === 'denied' && t.result && !t.result.ok, 'browser_click без автозапуска требует подтверждения и может быть отклонён', t);

    t = await runTool('browser_close_tab', {}, { flags: { autoApproveBrowser: true }, label: 'browser_close_tab' });
    ok(t.result.ok && t.result.result.tabs_left === 0, 'browser_close_tab закрывает вкладку', t.result);

    console.log(`\nALL TESTS PASSED: ${passed}`);
    const shutdown = await api('POST', '/api/shutdown', {});
    ok(shutdown.data.ok, 'shutdown принят', shutdown.data);
    await sleep(1200);
  } catch (e) {
    console.error('\nTEST ERROR:', e.message);
    console.error('\n--- server log ---\n' + serverLog.slice(-6000));
    process.exitCode = 1;
    try {
      server.kill();
    } catch { /* ignore */ }
  } finally {
    try { site.close(); } catch { /* ignore */ }
    try { await ghMock.close(); } catch { /* ignore */ }
    await sleep(800);
    try { if (!server.killed) server.kill(); } catch { /* ignore */ }
    try { fs.rmSync(stateFile, { force: true }); } catch { /* ignore */ }
  }
})();
