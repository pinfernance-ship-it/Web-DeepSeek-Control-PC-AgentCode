'use strict';

/* Локальный stateful-мок GitHub API для тестов PC Bridge (smoke и e2e).
   Поднимается на случайном порту 127.0.0.1; токены задаёт тест.
   Поддерживает: /user, /user/repos, репозитории, contents (GET/PUT/DELETE),
   branches, git/ref, git/refs, commits, issues (+комментарии), search/code, pulls. */

const http = require('http');
const crypto = require('crypto');

const DEMO_REPO = 'pcbridge-tester/demo-repo';
const PRIVATE_REPO = 'pcbridge-tester/private-lab';

function sha1(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex');
}

function nowIso() {
  return '2026-01-02T03:04:05Z';
}

function makeRepo(full, { priv = false, description = '', files = {}, push = true } = {}) {
  const [owner, name] = full.split('/');
  const repo = {
    full,
    owner,
    name,
    private: !!priv,
    description,
    language: 'JavaScript',
    default_branch: 'main',
    html_url: 'https://github.com/' + full,
    permissions: { admin: !!push, push: !!push, pull: true },
    blobs: {},
    branches: {},
    commits: [],
    issues: [],
    pulls: [],
    next_number: 1,
    updated_at: '2026-01-02T00:00:00Z',
  };
  const mainFiles = {};
  for (const [p, content] of Object.entries(files)) {
    const bsha = sha1('blob\0' + content);
    repo.blobs[bsha] = content;
    mainFiles[p] = bsha;
  }
  const commitSha = sha1('commit:init:' + full).slice(0, 40);
  repo.branches.main = { sha: commitSha, files: mainFiles };
  repo.commits.push({
    sha: commitSha,
    message: 'Initial commit',
    author: 'PC Bridge Tester',
    date: '2026-01-01T00:00:00Z',
    paths: Object.keys(mainFiles),
    branch: 'main',
  });
  return repo;
}

function createSeed() {
  const demo = makeRepo(DEMO_REPO, {
    description: 'Demo repository for PC Bridge tests',
    files: {
      'README.md': '# Demo Repo\n\nHello from mock GitHub.\n',
      'src/app.js': "function hello() {\n  return 'world';\n}\n\nmodule.exports = { hello };\n",
      'docs/guide.md': '# Guide\n\nHow to use the demo repo.\n',
      'package.json': '{\n  "name": "demo-repo",\n  "version": "1.0.0"\n}\n',
    },
  });
  const addCommit = (sha, message, paths, date) => {
    demo.commits.unshift({ sha, message, author: 'PC Bridge Tester', date, paths, branch: 'main' });
  };
  addCommit(sha1('commit:demo:2').slice(0, 40), 'Add hello function', ['src/app.js'], '2026-01-01T12:00:00Z');

  const developBranchSha = sha1('commit:demo:2').slice(0, 40);
  const developFiles = Object.assign({}, demo.branches.main.files);
  demo.blobs[sha1('blob\0' + 'Develop notes\n')] = 'Develop notes\n';
  developFiles['DEVELOP.md'] = sha1('blob\0' + 'Develop notes\n');
  demo.branches.develop = { sha: developBranchSha, files: developFiles };

  demo.issues.push({
    number: 1,
    title: 'First issue',
    body: 'Something is broken in hello().\n\nSteps:\n1. Call hello()\n2. See the problem\n',
    state: 'open',
    user: { login: 'octocat' },
    labels: [{ name: 'bug' }],
    comments: [{ user: { login: 'pcbridge-tester' }, created_at: '2026-01-01T13:00:00Z', body: 'Looking into it.' }],
    updated_at: '2026-01-01T13:00:00Z',
    created_at: '2026-01-01T10:00:00Z',
  });
  demo.issues.push({
    number: 2,
    title: 'Old question',
    body: 'How do I start?',
    state: 'closed',
    user: { login: 'octocat' },
    labels: [{ name: 'question' }],
    comments: [],
    updated_at: '2026-01-01T09:00:00Z',
    created_at: '2026-01-01T08:00:00Z',
  });
  demo.next_number = 3;

  const priv = makeRepo(PRIVATE_REPO, {
    priv: true,
    description: 'Private lab repository',
    files: {
      'README.md': '# Private Lab\n',
      'notes.txt': 'Private notes\n',
    },
  });

  return { [DEMO_REPO]: demo, [PRIVATE_REPO]: priv };
}

function startMockGithub({ tokens = [] } = {}) {
  const state = {
    tokens: new Set(tokens),
    repos: createSeed(),
    requests: [],
    seq: 0,
    user: { login: 'pcbridge-tester', name: 'PC Bridge Tester', html_url: 'https://github.com/pcbridge-tester' },
  };

  function meta(repo) {
    return {
      id: Math.abs(parseInt(sha1(repo.full).slice(0, 6), 16)),
      full_name: repo.full,
      name: repo.name,
      owner: { login: repo.owner },
      private: repo.private,
      description: repo.description,
      language: repo.language,
      default_branch: repo.default_branch,
      html_url: repo.html_url,
      permissions: repo.permissions,
      updated_at: repo.updated_at,
    };
  }

  function issueJson(repo, it) {
    return {
      number: it.number,
      title: it.title,
      body: it.body || '',
      state: it.state,
      user: it.user || { login: 'pcbridge-tester' },
      labels: (it.labels || []).map((l) => (typeof l === 'string' ? { name: l } : l)),
      comments: (it.comments || []).length,
      updated_at: it.updated_at || nowIso(),
      created_at: it.created_at || nowIso(),
      html_url: 'https://github.com/' + repo.full + '/issues/' + it.number,
      ...(it.pull_request ? { pull_request: it.pull_request } : {}),
    };
  }

  function fileJson(repo, p, bsha) {
    const content = repo.blobs[bsha];
    if (content === undefined) return null;
    return {
      type: 'file',
      encoding: 'base64',
      size: Buffer.byteLength(content, 'utf8'),
      name: p.split('/').pop(),
      path: p,
      content: Buffer.from(content, 'utf8').toString('base64'),
      sha: bsha,
      html_url: 'https://github.com/' + repo.full + '/blob/' + repo.default_branch + '/' + p,
    };
  }

  function dirJson(repo, files, prefix) {
    const seen = new Map();
    const pre = prefix ? prefix + '/' : '';
    for (const p of Object.keys(files)) {
      if (!p.startsWith(pre)) continue;
      const rest = p.slice(pre.length);
      if (!rest) continue;
      const idx = rest.indexOf('/');
      const name = idx === -1 ? rest : rest.slice(0, idx);
      const full = pre + name;
      if (idx === -1) {
        if (!seen.has(full)) seen.set(full, { type: 'file', name, path: full, sha: sha1('dir:' + full), size: 0 });
      } else if (!seen.has(full)) {
        seen.set(full, { type: 'dir', name, path: full, sha: sha1('tree:' + full), size: 0 });
      }
    }
    return Array.from(seen.values());
  }

  function findFileDir(repo, branch, sub) {
    const br = repo.branches[branch];
    if (!br) return null;
    if (sub === '' || sub === '/') return { kind: 'dir', entries: dirJson(repo, br.files, '') };
    if (br.files[sub] !== undefined) return { kind: 'file', sha: br.files[sub] };
    const pre = sub + '/';
    if (Object.keys(br.files).some((p) => p.startsWith(pre))) return { kind: 'dir', entries: dirJson(repo, br.files, sub) };
    return null;
  }

  function commitFile(repo, branch, p, content, message, paths) {
    const br = repo.branches[branch];
    let bsha;
    if (content === null) {
      delete br.files[p];
      bsha = null;
    } else {
      bsha = sha1('blob\0' + content);
      repo.blobs[bsha] = content;
      br.files[p] = bsha;
    }
    const csha = sha1('commit:' + repo.full + ':' + branch + ':' + p + ':' + (++state.seq) + ':' + Date.now()).slice(0, 40);
    br.sha = csha;
    repo.commits.unshift({
      sha: csha,
      message: String(message || 'Update ' + p),
      author: state.user.name,
      date: new Date().toISOString(),
      paths,
      branch,
    });
    repo.updated_at = new Date().toISOString();
    return { commitSha: csha, blobSha: bsha };
  }

  function send(res, status, data) {
    const body = data === undefined ? '' : JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  }

  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (!chunks.length) { resolve(null); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); }
      });
      req.on('error', () => resolve(null));
    });
  }

  async function handle(req, res) {
    let u;
    try { u = new URL(req.url, 'http://mock'); } catch { send(res, 400, { message: 'Bad request' }); return; }
    let pathname;
    try { pathname = decodeURIComponent(u.pathname); } catch { pathname = u.pathname; }
    const method = req.method || 'GET';
    const body = method === 'GET' || method === 'HEAD' ? null : await readBody(req);
    state.requests.push({ method, path: pathname + u.search, body });

    const auth = String(req.headers.authorization || '');
    const m = /^Bearer\s+(.+)$/.exec(auth);
    if (!m || !state.tokens.has(m[1].trim())) {
      send(res, 401, { message: 'Bad credentials' });
      return;
    }
    const token = m[1].trim();

    try {
      if (method === 'GET' && pathname === '/user') {
        send(res, 200, state.user);
        return;
      }

      if (method === 'GET' && pathname === '/user/repos') {
        send(res, 200, Object.values(state.repos).map(meta));
        return;
      }

      if (method === 'GET' && pathname === '/search/code') {
        const q = u.searchParams.get('q') || '';
        const sm = /^(.*)\s+repo:([^\s]+)$/.exec(q);
        if (!sm) { send(res, 422, { message: 'Validation Failed', errors: [{ message: 'Invalid search query' }] }); return; }
        const query = sm[1].trim();
        if (/BADSEARCH/i.test(query)) {
          send(res, 422, { message: 'Validation Failed', errors: [{ message: 'Bad search query' }] });
          return;
        }
        const repo = state.repos[sm[2]];
        if (!repo) { send(res, 422, { message: 'Validation Failed', errors: [{ message: 'Repository not found' }] }); return; }
        const br = repo.branches[repo.default_branch];
        const items = [];
        for (const [p, bsha] of Object.entries(br.files)) {
          const content = repo.blobs[bsha] || '';
          if (!query || !content.toLowerCase().includes(query.toLowerCase())) continue;
          const lines = content.split(/\r?\n/).filter((l) => l.toLowerCase().includes(query.toLowerCase()));
          items.push({
            path: p,
            text_matches: lines.slice(0, 3).map((l) => ({ fragment: l.trim().slice(0, 300) })),
          });
        }
        send(res, 200, { total_count: items.length, incomplete_results: false, items });
        return;
      }

      const rm = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(pathname);
      if (!rm) { send(res, 404, { message: 'Not Found' }); return; }
      const repo = state.repos[rm[1] + '/' + rm[2]];
      if (!repo) { send(res, 404, { message: 'Not Found' }); return; }
      const rest = rm[3] || '';
      const branch = u.searchParams.get('ref') || repo.default_branch;

      if (method === 'GET' && rest === '') {
        send(res, 200, meta(repo));
        return;
      }

      if (rest === '/branches' && method === 'GET') {
        send(res, 200, Object.entries(repo.branches).map(([name, br]) => ({
          name,
          protected: name === 'main',
          commit: { sha: br.sha },
        })));
        return;
      }

      if (rest === '/git/refs' && method === 'POST') {
        const ref = String((body && body.ref) || '');
        const bn = ref.replace(/^refs\/heads\//, '');
        const sha = String((body && body.sha) || '');
        if (!ref.startsWith('refs/heads/') || !bn) { send(res, 422, { message: 'Reference name is invalid' }); return; }
        if (repo.branches[bn]) { send(res, 422, { message: 'Reference already exists' }); return; }
        const src = Object.values(repo.branches).find((b) => b.sha === sha);
        if (!src) { send(res, 422, { message: 'Object does not exist' }); return; }
        repo.branches[bn] = { sha, files: Object.assign({}, src.files) };
        send(res, 201, { ref, object: { sha, type: 'commit' } });
        return;
      }

      const refM = /^\/git\/ref\/heads\/(.+)$/.exec(rest);
      if (refM && method === 'GET') {
        const br = repo.branches[refM[1]];
        if (!br) { send(res, 404, { message: 'Not Found' }); return; }
        send(res, 200, { ref: 'refs/heads/' + refM[1], object: { sha: br.sha, type: 'commit' } });
        return;
      }

      if (rest === '/commits' && method === 'GET') {
        const perPage = Math.min(100, Math.max(1, Number(u.searchParams.get('per_page')) || 30));
        const p = u.searchParams.get('path') || '';
        const list = repo.commits.filter((c) => !p || (c.paths || []).includes(p)).slice(0, perPage);
        send(res, 200, list.map((c) => ({
          sha: c.sha,
          html_url: 'https://github.com/' + repo.full + '/commit/' + c.sha,
          commit: { message: c.message, author: { name: c.author, email: 'tester@example.com', date: c.date } },
          author: { login: 'pcbridge-tester' },
        })));
        return;
      }

      if (rest === '/issues' && method === 'GET') {
        const st = u.searchParams.get('state') || 'open';
        const perPage = Math.min(100, Math.max(1, Number(u.searchParams.get('per_page')) || 30));
        const list = repo.issues.filter((it) => st === 'all' || it.state === st).slice(0, perPage);
        send(res, 200, list.map((it) => issueJson(repo, it)));
        return;
      }

      if (rest === '/issues' && method === 'POST') {
        const title = String((body && body.title) || '').trim();
        if (!title) { send(res, 422, { message: 'Validation Failed', errors: [{ field: 'title', code: 'missing' }] }); return; }
        const it = {
          number: repo.next_number++,
          title,
          body: String((body && body.body) || ''),
          state: 'open',
          user: { login: state.user.login },
          labels: Array.isArray(body && body.labels) ? body.labels : [],
          comments: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        repo.issues.push(it);
        send(res, 201, issueJson(repo, it));
        return;
      }

      const issCommentsM = /^\/issues\/(\d+)\/comments$/.exec(rest);
      if (issCommentsM && method === 'GET') {
        const it = repo.issues.find((x) => x.number === Number(issCommentsM[1]));
        if (!it) { send(res, 404, { message: 'Not Found' }); return; }
        send(res, 200, (it.comments || []).map((c) => ({
          user: c.user || { login: 'pcbridge-tester' }, created_at: c.created_at, body: c.body,
        })));
        return;
      }

      const issM = /^\/issues\/(\d+)$/.exec(rest);
      if (issM && method === 'GET') {
        const it = repo.issues.find((x) => x.number === Number(issM[1]));
        if (!it) { send(res, 404, { message: 'Not Found' }); return; }
        send(res, 200, issueJson(repo, it));
        return;
      }

      if (rest === '/pulls' && method === 'POST') {
        const title = String((body && body.title) || '').trim();
        const head = String((body && body.head) || '').replace(/^refs\/heads\//, '');
        const base = String((body && body.base) || '').replace(/^refs\/heads\//, '');
        if (!title) { send(res, 422, { message: 'Validation Failed', errors: [{ field: 'title', code: 'missing' }] }); return; }
        const errors = [];
        if (!repo.branches[head]) errors.push({ resource: 'PullRequest', field: 'head', code: 'invalid', message: 'head invalid' });
        if (!repo.branches[base]) errors.push({ resource: 'PullRequest', field: 'base', code: 'invalid', message: 'base invalid' });
        if (errors.length) { send(res, 422, { message: 'Validation Failed', errors }); return; }
        if (repo.pulls.some((p) => p.head === head && p.base === base && p.state === 'open')) {
          send(res, 422, { message: 'Validation Failed', errors: [{ message: 'A pull request already exists for ' + head + '.' }] });
          return;
        }
        const number = repo.next_number++;
        const pr = { number, title, head, base, body: String((body && body.body) || ''), draft: !!(body && body.draft), state: 'open' };
        repo.pulls.push(pr);
        repo.issues.push({
          number,
          title,
          body: pr.body,
          state: 'open',
          user: { login: state.user.login },
          labels: [],
          comments: [],
          pull_request: { url: 'https://api.github.com/repos/' + repo.full + '/pulls/' + number },
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        send(res, 201, {
          number,
          title,
          state: 'open',
          draft: pr.draft,
          head: { ref: head },
          base: { ref: base },
          html_url: 'https://github.com/' + repo.full + '/pull/' + number,
        });
        return;
      }

      const contentsM = /^\/contents(?:\/(.*))?$/.exec(rest);
      if (contentsM) {
        const sub = (contentsM[1] || '').replace(/\/+$/, '');
        if (method === 'GET') {
          const found = findFileDir(repo, branch, sub);
          if (!found) { send(res, 404, { message: 'Not Found' }); return; }
          if (found.kind === 'file') {
            const fj = fileJson(repo, sub, found.sha);
            if (!fj) { send(res, 404, { message: 'Not Found' }); return; }
            send(res, 200, fj);
            return;
          }
          send(res, 200, found.entries);
          return;
        }
        if (!sub) { send(res, 422, { message: 'path is required' }); return; }
        if (method === 'PUT') {
          const bn = String((body && body.branch) || repo.default_branch);
          const br = repo.branches[bn];
          if (!br) { send(res, 404, { message: 'Branch not found: ' + bn }); return; }
          if (typeof (body && body.content) !== 'string') { send(res, 422, { message: 'content is required' }); return; }
          const content = Buffer.from(body.content, 'base64').toString('utf8');
          const existing = br.files[sub];
          const supplied = typeof body.sha === 'string' ? body.sha.trim() : '';
          if (existing !== undefined) {
            if (!supplied) { send(res, 422, { message: "Invalid request. 'sha' wasn't supplied." }); return; }
            if (supplied !== existing) { send(res, 409, { message: 'is at ' + existing + ' but expected ' + supplied }); return; }
          } else if (supplied) {
            send(res, 409, { message: 'sha does not match any existing file' });
            return;
          }
          const out = commitFile(repo, bn, sub, content, (body && body.message) || ('Update ' + sub), [sub]);
          send(res, existing !== undefined ? 200 : 201, {
            content: { name: sub.split('/').pop(), path: sub, sha: out.blobSha, html_url: 'https://github.com/' + repo.full + '/blob/' + bn + '/' + sub },
            commit: { sha: out.commitSha, html_url: 'https://github.com/' + repo.full + '/commit/' + out.commitSha },
          });
          return;
        }
        if (method === 'DELETE') {
          const bn = String((body && body.branch) || repo.default_branch);
          const br = repo.branches[bn];
          if (!br) { send(res, 404, { message: 'Branch not found: ' + bn }); return; }
          const existing = br.files[sub];
          if (existing === undefined) { send(res, 404, { message: 'Not Found' }); return; }
          const supplied = typeof body.sha === 'string' ? body.sha.trim() : '';
          if (!supplied) { send(res, 422, { message: "Invalid request. 'sha' wasn't supplied." }); return; }
          if (supplied !== existing) { send(res, 409, { message: 'is at ' + existing + ' but expected ' + supplied }); return; }
          const out = commitFile(repo, bn, sub, null, (body && body.message) || ('Delete ' + sub), [sub]);
          send(res, 200, {
            content: null,
            commit: { sha: out.commitSha, html_url: 'https://github.com/' + repo.full + '/commit/' + out.commitSha },
          });
          return;
        }
      }

      send(res, 404, { message: 'Not Found' });
    } catch (e) {
      send(res, 500, { message: 'Mock GitHub error: ' + String((e && e.message) || e) });
    }
  }

  const srv = http.createServer((req, res) => { handle(req, res); });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      resolve({
        url: 'http://127.0.0.1:' + srv.address().port,
        state,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

module.exports = { startMockGithub, DEMO_REPO, PRIVATE_REPO };
