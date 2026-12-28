'use strict';

/* GitHub API для PC Bridge: репозитории, файлы, ветки, коммиты, issues, PR.
   Токен берётся из config.json (githubToken), переменной PC_BRIDGE_GITHUB_TOKEN
   или, если явного токена нет, из Git Credential Manager (git credential fill).
   Никакой токен не возвращается в ответах API моста. */

const { execFileSync } = require('child_process');
const { ToolError } = require('./workspace');

const API_DEFAULT = 'https://api.github.com';
const REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const GIT_CACHE_MS = 5 * 60 * 1000;
const MAX_READ_LINES = 300;
const MAX_READ_CHARS = 7000;

function normalizeBase(base) {
  return String(base || API_DEFAULT).trim().replace(/\/+$/, '') || API_DEFAULT;
}

function parseRepo(repo) {
  const raw = String(repo == null ? '' : repo).trim();
  const m = REPO_RE.exec(raw);
  if (!m) {
    throw new ToolError(`Неверный формат репозитория: ${JSON.stringify(raw)}. Нужен "owner/name", например "octocat/hello-world".`);
  }
  return { owner: m[1], name: m[2], full: m[1] + '/' + m[2] };
}

function isValidRepo(repo) {
  return REPO_RE.test(String(repo == null ? '' : repo).trim());
}

/* Путь в репозитории: прямые слэши, без пустых сегментов и без "..". */
function normalizeRepoPath(value, { allowRoot = false, name = 'path' } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new ToolError(`Параметр ${name} должен быть строкой.`);
  const raw = value.replace(/\\/g, '/').trim();
  const parts = [];
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') throw new ToolError(`Параметр ${name} не должен содержать "..".`);
    if (/[\0-\x1f]/.test(seg)) throw new ToolError(`Параметр ${name} содержит недопустимые символы.`);
    parts.push(seg);
  }
  const out = parts.join('/');
  if (!out && !allowRoot) throw new ToolError(`Параметр ${name} обязателен: укажи путь к файлу в репозитории.`);
  return out;
}

function validateBranchName(value, name = 'branch') {
  const b = String(value == null ? '' : value).trim();
  if (!b) throw new ToolError(`Параметр ${name} обязателен.`);
  if (b.length > 200) throw new ToolError(`Параметр ${name} слишком длинный (максимум 200 символов).`);
  if (/[\s~^:?*[\]\\]/.test(b) || b.includes('..') || b.includes('@{') || b.startsWith('/') || b.endsWith('/') || b.endsWith('.') || b.endsWith('.lock') || b === '@' || b === 'HEAD' || /\/\//.test(b) || /[\0-\x1f\x7f]/.test(b)) {
    throw new ToolError(`Некорректное имя ветки: ${JSON.stringify(b)}.`);
  }
  return b;
}

function encPath(p) {
  return String(p || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

function countLines(text) {
  if (!text) return 0;
  return String(text).split(/\r\n|\r|\n/).length;
}

function readGitCredentialToken() {
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
    });
    const m = /^password=(.+)$/m.exec(out || '');
    const token = m ? m[1].trim() : '';
    if (token) return { token, source: 'git' };
  } catch { /* git или GCM недоступны — это не ошибка */ }
  return { token: '', source: '' };
}

function githubErrorMessage(status, data, apiPath) {
  const msg = data && typeof data.message === 'string' ? data.message : '';
  if (status === 401) {
    return 'GitHub отклонил токен (401): ' + (msg || 'Bad credentials') + '. Проверь токен в настройках PC Bridge.';
  }
  if (status === 403) {
    if (/rate limit/i.test(msg)) return 'GitHub: превышен лимит запросов (403). Попробуй позже.';
    return 'GitHub запретил действие (403): ' + (msg || 'Forbidden') + '. Проверь права токена: Contents, Issues, Pull requests (Read and write) и Metadata (Read).';
  }
  if (status === 404) {
    return 'GitHub: не найдено (404): ' + (msg || apiPath) + '. Проверь репозиторий, ветку и путь; возможно, у токена нет доступа к репозиторию.';
  }
  if (status === 409) {
    return 'GitHub: конфликт (409): ' + (msg || 'Conflict') + '. Файл или ветка уже изменились — обнови данные и повтори.';
  }
  if (status === 422) {
    const parts = Array.isArray(data && data.errors)
      ? data.errors.map((e) => (e && (e.message || e.code)) || JSON.stringify(e)).filter(Boolean)
      : [];
    return 'GitHub отклонил запрос (422): ' + (msg || 'Unprocessable Entity') + (parts.length ? ' (' + parts.join('; ') + ')' : '') + '.';
  }
  return 'GitHub вернул ошибку ' + status + (msg ? ': ' + msg : '') + '.';
}

class GitHubClient {
  constructor({ token, configToken, envToken, apiBase } = {}) {
    this.envToken = String(envToken || '').trim();
    this._configToken = String(configToken != null ? configToken : (token || '')).trim();
    this.apiBase = normalizeBase(apiBase);
    this._git = null;
  }

  get hasEnvToken() {
    return !!this.envToken;
  }

  setConfigToken(token) {
    this._configToken = String(token || '').trim();
    this._git = null;
  }

  async resolveToken() {
    if (this.envToken) return { token: this.envToken, source: 'env' };
    if (this._configToken) return { token: this._configToken, source: 'config' };
    /* Токен из Git Credential Manager — только для api.github.com:
       не отправляем его на произвольный (корпоративный/тестовый) API. */
    if (this.apiBase !== API_DEFAULT) return { token: '', source: '' };
    const now = Date.now();
    if (this._git && now - this._git.at < GIT_CACHE_MS) return this._git.value;
    const value = readGitCredentialToken();
    this._git = { at: now, value };
    return value;
  }

  async requestWithToken(token, method, apiPath, { body, accept, allow404 = false } = {}) {
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pc-bridge',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(this.apiBase + apiPath, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      const cause = e && e.cause && (e.cause.code || e.cause.message);
      throw new ToolError('Не удалось связаться с GitHub: ' + String(cause || (e && e.message) || e));
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
      if (allow404 && res.status === 404) return null;
      throw new ToolError(githubErrorMessage(res.status, data, apiPath));
    }
    return data;
  }

  async request(method, apiPath, opts) {
    const { token } = await this.resolveToken();
    if (!token) {
      throw new ToolError('Токен GitHub не задан. Открой «Настройки» (⚙) в панели PC Bridge и вставь токен GitHub или укажи githubToken в config.json.');
    }
    return this.requestWithToken(token, method, apiPath, opts);
  }

  async getUser() {
    const u = await this.request('GET', '/user');
    if (!u || !u.login) throw new ToolError('GitHub вернул неожиданный ответ на /user.');
    return { login: u.login, name: u.name || '', html_url: u.html_url || '' };
  }

  /* Проверка токена перед сохранением: не используем сохранённый токен и GCM. */
  async verifyToken(token) {
    const probe = new GitHubClient({ configToken: token, apiBase: this.apiBase });
    return probe.getUser();
  }

  async authInfo() {
    const ti = await this.resolveToken();
    if (!ti.token) return { configured: false, source: '', login: null, name: '', error: null };
    try {
      const u = await this.requestWithToken(ti.token, 'GET', '/user');
      return { configured: true, source: ti.source, login: (u && u.login) || null, name: (u && u.name) || '', error: null };
    } catch (e) {
      return { configured: true, source: ti.source, login: null, name: '', error: String((e && e.message) || e) };
    }
  }

  _repoMeta(r, fallbackFull) {
    return {
      repo: r.full_name || fallbackFull,
      private: !!r.private,
      default_branch: r.default_branch || 'main',
      description: r.description || '',
      language: r.language || '',
      updated_at: r.updated_at || '',
      html_url: r.html_url || ('https://github.com/' + (r.full_name || fallbackFull)),
      can_push: !!(r.permissions && r.permissions.push),
    };
  }

  async listRepos() {
    const data = await this.request('GET', '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
    const arr = Array.isArray(data) ? data : [];
    return arr.map((r) => ({
      full_name: r.full_name,
      private: !!r.private,
      default_branch: r.default_branch || 'main',
      description: r.description || '',
      language: r.language || '',
      updated_at: r.updated_at || '',
      can_push: !!(r.permissions && r.permissions.push),
    })).filter((r) => r.full_name);
  }

  async getRepo(repo) {
    const { owner, name, full } = parseRepo(repo);
    const r = await this.request('GET', `/repos/${owner}/${name}`);
    return this._repoMeta(r || {}, full);
  }

  async _defaultBranch(repo) {
    const info = await this.getRepo(repo);
    return info.default_branch;
  }

  async listDir(repo, dirPath, ref) {
    const { owner, name, full } = parseRepo(repo);
    const p = normalizeRepoPath(dirPath == null ? '' : dirPath, { allowRoot: true });
    const q = ref ? '?ref=' + encodeURIComponent(ref) : '';
    const data = await this.request('GET', `/repos/${owner}/${name}/contents/${encPath(p)}${q}`);
    if (!Array.isArray(data)) {
      if (data && data.type === 'file') throw new ToolError(`Это файл, а не папка: ${p}. Используй github_read_file.`);
      throw new ToolError('GitHub вернул неожиданный ответ для списка папки.');
    }
    const items = data.map((it) => ({
      name: it.name,
      type: it.type === 'dir' ? 'dir' : it.type === 'file' ? 'file' : (it.type || 'file'),
      size: it.type === 'file' ? it.size : null,
    }));
    items.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name));
    const lines = [];
    let chars = 0;
    let cut = false;
    for (const it of items) {
      if (lines.length >= 200) { cut = true; break; }
      const nm = it.name.length > 120 ? it.name.slice(0, 120) + '…' : it.name;
      const line = it.type === 'dir' ? `[dir]  ${nm}/` : it.type === 'file' ? `[file] ${nm}${it.size != null ? ' (' + it.size + ' б)' : ''}` : `[${it.type}] ${nm}`;
      if (chars + line.length + 1 > 4000) { cut = true; break; }
      lines.push(line);
      chars += line.length + 1;
    }
    return {
      repo: full,
      path: p || '/',
      ref: ref || null,
      total: items.length,
      shown: lines.length,
      truncated: cut,
      entries: lines,
    };
  }

  async readFile(repo, filePath, { ref, start_line = 1, end_line } = {}) {
    const { owner, name, full } = parseRepo(repo);
    const p = normalizeRepoPath(filePath);
    const q = ref ? '?ref=' + encodeURIComponent(ref) : '';
    const data = await this.request('GET', `/repos/${owner}/${name}/contents/${encPath(p)}${q}`);
    if (Array.isArray(data)) throw new ToolError(`Это папка, а не файл: ${p}. Используй github_list_dir.`);
    if (!data || data.type !== 'file') throw new ToolError(`Не удалось прочитать файл: ${p}.`);
    const size = Number(data.size) || 0;
    if (size > 1024 * 1024) throw new ToolError(`Файл слишком большой для github_read_file (${size} байт, лимит 1 МБ).`);
    let buf;
    if (data.encoding === 'base64') buf = Buffer.from(String(data.content || ''), 'base64');
    else buf = Buffer.from(String(data.content || ''), 'utf8');
    if (buf.includes(0)) throw new ToolError('Файл бинарный (содержит нулевые байты) — github_read_file его не читает.');
    let text = buf.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const lines = text.split(/\r\n|\r|\n/);
    if (lines.length && lines[lines.length - 1] === '' && text.endsWith('\n')) lines.pop();
    const total = lines.length;
    const start = start_line;
    const requestedEnd = end_line != null ? end_line : start + 249;
    const end = Math.min(requestedEnd, total, start + MAX_READ_LINES - 1);
    const base = {
      repo: full,
      path: p,
      ref: ref || null,
      sha: data.sha || null,
      size,
      total_lines: total,
      start_line: start,
    };
    if (start > total) {
      return { ...base, end_line: 0, truncated: false, content: '', note: `В файле только ${total} строк.` };
    }
    const out = [];
    let chars = 0;
    let actualEnd = start - 1;
    let sizeLimited = false;
    for (let i = start; i <= end; i++) {
      let line = `${String(i).padStart(4, ' ')} | ${lines[i - 1]}`;
      if (line.length > 2000) line = line.slice(0, 2000) + ' … [строка обрезана]';
      if (chars + line.length + 1 > MAX_READ_CHARS) {
        if (i === start) {
          out.push(line.slice(0, MAX_READ_CHARS));
          actualEnd = i;
        }
        sizeLimited = true;
        break;
      }
      out.push(line);
      chars += line.length + 1;
      actualEnd = i;
    }
    const result = {
      ...base,
      end_line: actualEnd,
      truncated: actualEnd < requestedEnd || sizeLimited,
      content: out.join('\n'),
    };
    if (actualEnd < total) result.next_start_line = actualEnd + 1;
    if (sizeLimited) result.note = 'Вывод ограничен по размеру; запроси следующий диапазон через start_line/end_line.';
    else if (actualEnd < requestedEnd) result.note = 'Достигнут конец файла или лимит 300 строк за один вызов.';
    return result;
  }

  async _lookupFile(repo, filePath, branch) {
    const { owner, name } = parseRepo(repo);
    const q = branch ? '?ref=' + encodeURIComponent(branch) : '';
    return this.request('GET', `/repos/${owner}/${name}/contents/${encPath(filePath)}${q}`, { allow404: true });
  }

  async writeFile(repo, { path: filePath, content, message, branch, sha }) {
    const { owner, name, full } = parseRepo(repo);
    const p = normalizeRepoPath(filePath);
    const text = String(content == null ? '' : content);
    let existingSha = typeof sha === 'string' && sha.trim() ? sha.trim() : '';
    if (!existingSha) {
      const existing = await this._lookupFile(full, p, branch);
      if (Array.isArray(existing)) throw new ToolError(`По пути ${p} находится папка — записать файл нельзя.`);
      if (existing && existing.type === 'file') existingSha = existing.sha;
    }
    const body = {
      message: String(message || '').trim() || ((existingSha ? 'Update ' : 'Create ') + p + ' via PC Bridge'),
      content: Buffer.from(text, 'utf8').toString('base64'),
    };
    if (existingSha) body.sha = existingSha;
    if (branch) body.branch = branch;
    let data;
    try {
      data = await this.request('PUT', `/repos/${owner}/${name}/contents/${encPath(p)}`, { body });
    } catch (e) {
      if (e instanceof ToolError && branch && /\(404\)/.test(e.message)) {
        throw new ToolError(e.message + ` Проверь, что ветка "${branch}" существует (её можно создать через github_create_branch).`);
      }
      throw e;
    }
    return {
      repo: full,
      path: p,
      branch: branch || null,
      action: existingSha ? 'updated' : 'created',
      sha: (data && data.content && data.content.sha) || null,
      commit_sha: (data && data.commit && data.commit.sha) || null,
      commit_url: (data && data.commit && data.commit.html_url) || null,
      html_url: (data && data.content && data.content.html_url) || null,
      bytes: Buffer.byteLength(text, 'utf8'),
      lines: countLines(text),
    };
  }

  async deleteFile(repo, { path: filePath, message, branch, sha }) {
    const { owner, name, full } = parseRepo(repo);
    const p = normalizeRepoPath(filePath);
    let blobSha = typeof sha === 'string' && sha.trim() ? sha.trim() : '';
    if (!blobSha) {
      const existing = await this._lookupFile(full, p, branch);
      if (!existing) throw new ToolError(`Файл не найден в репозитории ${full}: ${p}${branch ? ' (ветка ' + branch + ')' : ''}.`);
      if (Array.isArray(existing)) throw new ToolError(`Это папка, а не файл: ${p}. github_delete_file удаляет только файлы.`);
      blobSha = existing.sha;
    }
    const body = {
      message: String(message || '').trim() || ('Delete ' + p + ' via PC Bridge'),
      sha: blobSha,
    };
    if (branch) body.branch = branch;
    const data = await this.request('DELETE', `/repos/${owner}/${name}/contents/${encPath(p)}`, { body });
    return {
      repo: full,
      path: p,
      branch: branch || null,
      deleted: true,
      commit_sha: (data && data.commit && data.commit.sha) || null,
      commit_url: (data && data.commit && data.commit.html_url) || null,
    };
  }

  async searchCode(repo, query) {
    const { full } = parseRepo(repo);
    const q = String(query || '').trim();
    if (!q) throw new ToolError('Параметр query обязателен.');
    if (q.length > 200) throw new ToolError('Слишком длинный поисковый запрос (максимум 200 символов).');
    const apiPath = `/search/code?q=${encodeURIComponent(q + ' repo:' + full)}&per_page=50`;
    let data;
    try {
      data = await this.request('GET', apiPath, { accept: 'application/vnd.github.text-match+json' });
    } catch (e) {
      if (e instanceof ToolError && /\(422\)/.test(e.message)) {
        throw new ToolError('Поиск GitHub не принял запрос (422). Упрости запрос: убери кавычки и слишком длинные фрагменты. ' + e.message);
      }
      throw e;
    }
    const items = Array.isArray(data && data.items) ? data.items : [];
    return {
      repo: full,
      query: q,
      total_count: Number(data && data.total_count) || 0,
      returned: items.length,
      results: items.map((it) => ({
        path: it.path,
        fragments: Array.isArray(it.text_matches)
          ? it.text_matches.map((m) => String(m.fragment || '').trim().slice(0, 300)).filter(Boolean).slice(0, 3)
          : [],
      })),
    };
  }

  async listCommits(repo, { path: filePath, ref, limit = 20 } = {}) {
    const { owner, name, full } = parseRepo(repo);
    const perPage = Math.min(100, Math.max(1, Number(limit) || 20));
    const params = new URLSearchParams({ per_page: String(perPage) });
    if (ref) params.set('sha', ref);
    const p = filePath ? normalizeRepoPath(filePath, { allowRoot: true }) : '';
    if (p) params.set('path', p);
    const data = await this.request('GET', `/repos/${owner}/${name}/commits?${params.toString()}`);
    const arr = Array.isArray(data) ? data : [];
    return {
      repo: full,
      ref: ref || null,
      path: p || null,
      commits: arr.map((c) => ({
        sha: String((c && c.sha) || '').slice(0, 7),
        full_sha: (c && c.sha) || '',
        message: String((c && c.commit && c.commit.message) || '').split('\n')[0].slice(0, 200),
        author: (c && c.commit && c.commit.author && (c.commit.author.name || c.commit.author.email)) || (c && c.author && c.author.login) || '',
        date: (c && c.commit && c.commit.author && c.commit.author.date) || '',
        html_url: (c && c.html_url) || '',
      })),
    };
  }

  async listBranches(repo) {
    const { owner, name, full } = parseRepo(repo);
    const data = await this.request('GET', `/repos/${owner}/${name}/branches?per_page=100`);
    const arr = Array.isArray(data) ? data : [];
    return {
      repo: full,
      branches: arr.map((b) => ({
        name: b.name,
        protected: !!b.protected,
        sha: String((b.commit && b.commit.sha) || '').slice(0, 7),
        full_sha: (b.commit && b.commit.sha) || '',
      })),
    };
  }

  async createBranch(repo, { branch, from }) {
    const { owner, name, full } = parseRepo(repo);
    const newBranch = validateBranchName(branch, 'branch');
    const base = from ? validateBranchName(from, 'from') : await this._defaultBranch(full);
    const ref = await this.request('GET', `/repos/${owner}/${name}/git/ref/heads/${encPath(base)}`, { allow404: true });
    const sha = ref && ref.object && ref.object.sha;
    if (!sha) throw new ToolError(`Исходная ветка не найдена: ${base}.`);
    try {
      await this.request('POST', `/repos/${owner}/${name}/git/refs`, { body: { ref: 'refs/heads/' + newBranch, sha } });
    } catch (e) {
      if (e instanceof ToolError && /\(422\)/.test(e.message) && /already exists/i.test(e.message)) {
        throw new ToolError(`Ветка уже существует: ${newBranch}.`);
      }
      throw e;
    }
    return { repo: full, branch: newBranch, from: base, sha, created: true };
  }

  async listIssues(repo, { state = 'open', limit = 20 } = {}) {
    const { owner, name, full } = parseRepo(repo);
    const st = ['open', 'closed', 'all'].includes(state) ? state : 'open';
    const perPage = Math.min(100, Math.max(1, Number(limit) || 20));
    const data = await this.request('GET', `/repos/${owner}/${name}/issues?state=${st}&per_page=${perPage}&sort=updated`);
    const arr = Array.isArray(data) ? data : [];
    return {
      repo: full,
      state: st,
      issues: arr.map((i) => ({
        number: i.number,
        title: i.title || '',
        state: i.state || '',
        user: (i.user && i.user.login) || '',
        labels: Array.isArray(i.labels) ? i.labels.map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean) : [],
        comments: Number(i.comments) || 0,
        updated_at: i.updated_at || '',
        html_url: i.html_url || '',
        is_pull_request: !!i.pull_request,
      })),
    };
  }

  async getIssue(repo, number) {
    const { owner, name, full } = parseRepo(repo);
    const n = Number(number);
    if (!Number.isInteger(n) || n < 1) throw new ToolError('Параметр number должен быть положительным целым числом.');
    const issue = await this.request('GET', `/repos/${owner}/${name}/issues/${n}`);
    let comments = [];
    try {
      const rows = await this.request('GET', `/repos/${owner}/${name}/issues/${n}/comments?per_page=50`);
      if (Array.isArray(rows)) {
        comments = rows.slice(0, 20).map((c) => ({
          user: (c.user && c.user.login) || '',
          created_at: c.created_at || '',
          body: String(c.body || '').slice(0, 1500),
        }));
      }
    } catch { /* без комментариев issue всё равно полезен */ }
    return {
      repo: full,
      number: issue.number,
      title: issue.title || '',
      state: issue.state || '',
      user: (issue.user && issue.user.login) || '',
      labels: Array.isArray(issue.labels) ? issue.labels.map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean) : [],
      body: String(issue.body || '').slice(0, 6000),
      body_truncated: String(issue.body || '').length > 6000,
      comments_total: Number(issue.comments) || 0,
      comments,
      html_url: issue.html_url || '',
      is_pull_request: !!issue.pull_request,
    };
  }

  async createIssue(repo, { title, body = '', labels = [] }) {
    const { owner, name, full } = parseRepo(repo);
    const payload = { title, body };
    if (Array.isArray(labels) && labels.length) payload.labels = labels;
    const data = await this.request('POST', `/repos/${owner}/${name}/issues`, { body: payload });
    return {
      repo: full,
      number: data && data.number,
      title: (data && data.title) || title,
      state: (data && data.state) || 'open',
      html_url: (data && data.html_url) || '',
    };
  }

  async createPullRequest(repo, { title, head, base, body = '', draft = false }) {
    const { owner, name, full } = parseRepo(repo);
    const headName = String(head || '').trim().replace(/^refs\/heads\//, '');
    if (!headName) throw new ToolError('Параметр head обязателен: укажи ветку с изменениями.');
    const baseName = base ? validateBranchName(base, 'base') : await this._defaultBranch(full);
    const payload = { title, head: headName, base: baseName, body, draft: !!draft };
    const data = await this.request('POST', `/repos/${owner}/${name}/pulls`, { body: payload });
    return {
      repo: full,
      number: data && data.number,
      title: (data && data.title) || title,
      state: (data && data.state) || 'open',
      head: (data && data.head && data.head.ref) || headName,
      base: (data && data.base && data.base.ref) || baseName,
      draft: !!(data && data.draft),
      html_url: (data && data.html_url) || '',
    };
  }
}

module.exports = {
  GitHubClient,
  parseRepo,
  isValidRepo,
  normalizeRepoPath,
  validateBranchName,
  normalizeBase,
  API_DEFAULT,
};
