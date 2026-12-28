'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { ToolError } = require('./workspace');
const { normalizeUrl, makeShotName } = require('./browser');

const TOOL_NAMES = [
  'list_dir', 'read_file', 'write_file', 'edit_file', 'search_text',
  'find_files', 'copy_path', 'move_path', 'delete_path',
  'run_command', 'open_app',
  'browser_open', 'browser_snapshot', 'browser_click', 'browser_fill', 'browser_press',
  'browser_tabs', 'browser_switch_tab', 'browser_close_tab', 'browser_screenshot',
  'screenshot_screen',
];

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', 'out', 'coverage',
  'venv', '.venv', 'env', '__pycache__', '.idea', '.vscode', 'target', 'vendor',
  'bin', 'obj', '.cache', '.turbo', '.pytest_cache', '.mypy_cache', 'site-packages',
]);

const MAX_READ_LINES = 300;
const MAX_READ_CHARS = 7000;

function optionalString(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') throw new ToolError(`Параметр ${name} должен быть строкой.`);
  return value;
}

function requiredString(value, name, { allowEmpty = false, maxLen = 1_000_000 } = {}) {
  if (typeof value !== 'string') throw new ToolError(`Параметр ${name} обязателен и должен быть строкой.`);
  if (!allowEmpty && value.length === 0) throw new ToolError(`Параметр ${name} не может быть пустым.`);
  if (value.length > maxLen) throw new ToolError(`Параметр ${name} слишком длинный (${value.length} символов, максимум ${maxLen}).`);
  return value;
}

function optionalInt(value, fallback, name, { min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new ToolError(`Параметр ${name} должен быть целым числом.`);
  if (n < min || n > max) throw new ToolError(`Параметр ${name} должен быть в диапазоне ${min}..${max}.`);
  return n;
}

function optionalBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function clip(text, max) {
  const s = String(text);
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n... [обрезано ${s.length - max} символов]`;
}

function truncateMiddle(text, max) {
  const s = String(text);
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.35);
  const tail = max - head;
  return s.slice(0, head) + `\n... [пропущено ${s.length - max} символов] ...\n` + s.slice(s.length - tail);
}

function countLines(text) {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

function makeApproval(tool, summary, detail) {
  return { tool, summary, detail: clip(detail, 8000) };
}

function editVariant(content, oldStr, newStr) {
  if (content.includes(oldStr)) return { oldV: oldStr, newV: newStr };
  const oldLF = oldStr.replace(/\r\n/g, '\n');
  if (content.includes('\r\n')) {
    const o = oldLF.replace(/\n/g, '\r\n');
    if (content.includes(o)) return { oldV: o, newV: newStr.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n') };
  } else {
    const o = oldStr.replace(/\r\n/g, '\n');
    if (content.includes(o)) return { oldV: o, newV: newStr.replace(/\r\n/g, '\n') };
  }
  return null;
}

function countOccurrences(text, needle) {
  let count = 0;
  let idx = 0;
  while (true) {
    const found = text.indexOf(needle, idx);
    if (found === -1) break;
    count++;
    idx = found + needle.length;
  }
  return count;
}

function escapeRegexChar(ch) {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? '\\' + ch : ch;
}

function globToRegExp(pattern) {
  const norm = String(pattern || '').replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < norm.length; i++) {
    const c = norm[i];
    if (c === '*') {
      if (norm[i + 1] === '*') {
        i++;
        if (norm[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += escapeRegexChar(c);
    }
  }
  return new RegExp('^' + re + '$', 'i');
}

const PS_PRELUDE = "[Console]::OutputEncoding = (New-Object System.Text.UTF8Encoding($false)); $OutputEncoding = [Console]::OutputEncoding; ";

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
}

function runPowerShell(script, { cwd, timeoutMs, ctx, maxRaw = 250000 }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let out = '';
    let err = '';
    let outTrunc = false;
    let errTrunc = false;
    let timedOut = false;
    let settled = false;
    let hardTimer = null;
    let timer = null;

    let child;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_PRELUDE + script],
        {
          cwd,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        }
      );
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: 'Не удалось запустить PowerShell: ' + String(e.message || e), timed_out: false, duration_ms: 0, spawn_error: true });
      return;
    }

    if (ctx && ctx.registerChild) ctx.registerChild(child);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    const collect = (chunk, which) => {
      if (which === 'out') {
        if (out.length < maxRaw) {
          const room = maxRaw - out.length;
          out += chunk.length > room ? chunk.slice(0, room) : chunk;
          if (chunk.length > room) outTrunc = true;
        } else outTrunc = true;
      } else {
        if (err.length < maxRaw) {
          const room = maxRaw - err.length;
          err += chunk.length > room ? chunk.slice(0, room) : chunk;
          if (chunk.length > room) errTrunc = true;
        } else errTrunc = true;
      }
    };
    child.stdout.on('data', (d) => collect(d, 'out'));
    child.stderr.on('data', (d) => collect(d, 'err'));

    const finish = (code, signal, extraError) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      if (ctx && ctx.unregisterChild) ctx.unregisterChild(child);
      if (extraError) err += (err ? '\n' : '') + extraError;
      resolve({
        code: typeof code === 'number' ? code : (signal ? -1 : -1),
        signal: signal || null,
        stdout: out,
        stderr: err,
        stdout_truncated: outTrunc,
        stderr_truncated: errTrunc,
        timed_out: timedOut,
        duration_ms: Date.now() - started,
      });
    };

    child.on('error', (e) => finish(-1, null, String(e.message || e)));
    child.on('close', (code, signal) => finish(code, signal, null));

    timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
      hardTimer = setTimeout(() => {
        try { child.stdout.destroy(); child.stderr.destroy(); } catch { /* ignore */ }
        finish(-1, 'SIGKILL', 'Процесс не завершился после остановки.');
      }, 4000);
    }, timeoutMs);
  });
}

function prepareTask(tool, rawArgs, opts) {
  const { workspace, config } = opts;
  if (typeof tool !== 'string' || !TOOL_NAMES.includes(tool)) {
    throw new ToolError(`Неизвестный инструмент: ${tool}`);
  }
  let args = rawArgs;
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ToolError('Параметр args должен быть объектом.');

  const autoTerminal = !!opts.autoApproveTerminal;
  const autoBrowser = !!opts.autoApproveBrowser;
  const autoWrites = !!opts.autoApproveWrites;

  const base = { tool, args: {}, requiresApproval: false, approval: null };

  switch (tool) {
    case 'list_dir': {
      const p = optionalString(args.path, '.', 'path') || '.';
      const abs = workspace.resolveExisting(p);
      if (!fs.statSync(abs).isDirectory()) throw new ToolError(`Это не папка: ${p}`);
      base.args = { path: workspace.relOf(abs) };
      base._abs = abs;
      return base;
    }

    case 'read_file': {
      const p = requiredString(args.path, 'path', { maxLen: 4096 });
      const start = optionalInt(args.start_line, 1, 'start_line', { min: 1, max: 10_000_000 });
      const end = optionalInt(args.end_line, start + 249, 'end_line', { min: 1, max: 10_000_000 });
      if (end < start) throw new ToolError('end_line должен быть не меньше start_line.');
      const abs = workspace.resolveExisting(p);
      const st = fs.statSync(abs);
      if (!st.isFile()) throw new ToolError(`Это не файл: ${p}`);
      if (st.size > 5 * 1024 * 1024) throw new ToolError(`Файл слишком большой (${Math.round(st.size / 1024 / 1024)} МБ, лимит 5 МБ).`);
      base.args = { path: workspace.relOf(abs), start_line: start, end_line: end };
      base._abs = abs;
      return base;
    }

    case 'write_file': {
      const p = requiredString(args.path, 'path', { maxLen: 4096 });
      const content = requiredString(args.content, 'content', { allowEmpty: true, maxLen: 1_000_000 });
      const abs = workspace.resolveForWrite(p);
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) throw new ToolError(`По этому пути находится папка: ${p}`);
      const existed = fs.existsSync(abs);
      const shownRel = workspace.relOf(abs);
      base.args = { path: shownRel, content };
      base._abs = abs;
      base.requiresApproval = !autoWrites;
      if (base.requiresApproval) {
        const summary = `${existed ? 'Перезаписать' : 'Создать'} файл ${shownRel} (${countLines(content)} строк, ${Buffer.byteLength(content, 'utf8')} байт)`;
        const detail = (existed ? 'Файл уже существует и будет полностью перезаписан.\n\n' : 'Будет создан новый файл.\n\n') + clip(content, 6500);
        base.approval = makeApproval(tool, summary, detail);
      }
      return base;
    }

    case 'edit_file': {
      const p = requiredString(args.path, 'path', { maxLen: 4096 });
      const oldStr = requiredString(args.old_string, 'old_string', { maxLen: 200_000 });
      const newStr = requiredString(args.new_string, 'new_string', { allowEmpty: true, maxLen: 200_000 });
      const replaceAll = optionalBool(args.replace_all, false);
      const abs = workspace.resolveExisting(p);
      const st = fs.statSync(abs);
      if (!st.isFile()) throw new ToolError(`Это не файл: ${p}`);
      if (st.size > 2 * 1024 * 1024) throw new ToolError('Файл слишком большой для edit_file (лимит 2 МБ).');
      const content = fs.readFileSync(abs, 'utf8');
      const variant = editVariant(content, oldStr, newStr);
      if (!variant) throw new ToolError('Фрагмент old_string не найден в файле. Прочитай файл через read_file и скопируй текст точно (включая отступы).');
      const count = countOccurrences(content, variant.oldV);
      if (count > 1 && !replaceAll) {
        throw new ToolError(`Фрагмент old_string встречается ${count} раз. Добавь окружающий контекст, чтобы фрагмент был уникальным, или укажи replace_all: true.`);
      }
      const rel = workspace.relOf(abs);
      base.args = { path: rel, old_string: oldStr, new_string: newStr, replace_all: replaceAll };
      base._abs = abs;
      base.requiresApproval = !autoWrites;
      if (base.requiresApproval) {
        const summary = `Изменить файл ${rel} (замен: ${count})`;
        const detail = `--- ЗАМЕНИТЬ (old_string) ---\n${clip(oldStr, 3000)}\n\n+++ НА (new_string) +++\n${clip(newStr, 3000)}\n\nБудет выполнено замен: ${count}${replaceAll ? ' (все вхождения)' : ''}.`;
        base.approval = makeApproval(tool, summary, detail);
      }
      return base;
    }

    case 'search_text': {
      const query = requiredString(args.query, 'query', { maxLen: 1000 });
      const p = optionalString(args.path, '.', 'path') || '.';
      const isRegex = optionalBool(args.is_regex, false);
      const caseSensitive = optionalBool(args.case_sensitive, false);
      const maxResults = optionalInt(args.max_results, 60, 'max_results', { min: 1, max: 100 });
      if (isRegex) {
        try { new RegExp(query, caseSensitive ? '' : 'i'); } catch (e) { throw new ToolError('Некорректное регулярное выражение: ' + e.message); }
      }
      const abs = workspace.resolveExisting(p);
      if (!fs.statSync(abs).isDirectory()) throw new ToolError(`search_text ищет только в папках, а не в файле: ${p}`);
      base.args = { query, path: workspace.relOf(abs), is_regex: isRegex, case_sensitive: caseSensitive, max_results: maxResults };
      base._abs = abs;
      return base;
    }

    case 'find_files': {
      const pattern = requiredString(args.pattern, 'pattern', { maxLen: 500 });
      const p = optionalString(args.path, '.', 'path') || '.';
      const maxResults = optionalInt(args.max_results, 100, 'max_results', { min: 1, max: 500 });
      const abs = workspace.resolveExisting(p);
      if (!fs.statSync(abs).isDirectory()) throw new ToolError(`find_files ищет только в папках, а не в файле: ${p}`);
      base.args = { pattern, path: workspace.relOf(abs), max_results: maxResults };
      base._abs = abs;
      return base;
    }

    case 'copy_path':
    case 'move_path': {
      const from = requiredString(args.from, 'from', { maxLen: 4096 });
      const to = requiredString(args.to, 'to', { maxLen: 4096 });
      const overwrite = optionalBool(args.overwrite, false);
      const fromAbs = workspace.resolveExisting(from);
      const verbInf = tool === 'copy_path' ? 'копировать' : 'перемещать';
      if (workspace.isRoot(fromAbs)) throw new ToolError(`Нельзя ${verbInf} корень разрешённой папки: ${from}`);
      const toAbs = workspace.resolveForWrite(to);
      if (workspace.samePath(fromAbs, toAbs)) throw new ToolError('Пути from и to совпадают.');
      const st = fs.statSync(fromAbs);
      if (st.isDirectory() && workspace.isInside(toAbs, fromAbs)) {
        throw new ToolError('Нельзя поместить папку внутрь самой себя.');
      }
      const shownFrom = workspace.relOf(fromAbs);
      const shownTo = workspace.relOf(toAbs);
      const destExists = fs.existsSync(toAbs);
      if (destExists && !overwrite) {
        throw new ToolError(`Путь назначения уже существует: ${to}. Укажи overwrite: true, чтобы перезаписать.`);
      }
      const overwriteNote = destExists ? ' (существующий объект будет перезаписан)' : '';
      base.args = { from: shownFrom, to: shownTo, overwrite };
      base._fromAbs = fromAbs;
      base._toAbs = toAbs;
      base.requiresApproval = !autoWrites;
      if (base.requiresApproval) {
        const verb = tool === 'copy_path' ? 'Копировать' : 'Переместить';
        const what = st.isDirectory() ? 'папку' : 'файл';
        const summary = `${verb} ${what} ${shownFrom} → ${shownTo}${overwriteNote}`;
        const detail = `from: ${fromAbs}\nto: ${toAbs}\nТип: ${st.isDirectory() ? 'папка (рекурсивно)' : 'файл (' + st.size + ' б)'}${overwrite ? '\noverwrite: true' : ''}`;
        base.approval = makeApproval(tool, summary, detail);
      }
      return base;
    }

    case 'delete_path': {
      const p = requiredString(args.path, 'path', { maxLen: 4096 });
      const recursive = optionalBool(args.recursive, false);
      const abs = workspace.resolveExisting(p);
      if (workspace.isRoot(abs)) throw new ToolError('Нельзя удалить корень разрешённой папки.');
      const st = fs.statSync(abs);
      if (st.isDirectory() && !recursive && fs.readdirSync(abs).length > 0) {
        throw new ToolError('Папка не пуста. Чтобы удалить её вместе с содержимым, укажи recursive: true.');
      }
      const rel = workspace.relOf(abs);
      base.args = { path: rel, recursive };
      base._abs = abs;
      base.requiresApproval = !autoWrites;
      if (base.requiresApproval) {
        const what = st.isDirectory() ? 'папку' + (recursive ? ' со всем содержимым' : '') : 'файл';
        const detail = `path: ${abs}\nТип: ${st.isDirectory() ? 'папка' : 'файл (' + st.size + ' б)'}\nrecursive: ${recursive ? 'true' : 'false'}`;
        base.approval = makeApproval(tool, `Удалить ${what} ${rel}`, detail);
      }
      return base;
    }

    case 'run_command': {
      const command = requiredString(args.command, 'command', { maxLen: 24_000 });
      const cwdStr = optionalString(args.cwd, '.', 'cwd') || '.';
      const cwdAbs = workspace.resolveExisting(cwdStr);
      if (!fs.statSync(cwdAbs).isDirectory()) throw new ToolError(`cwd не является папкой: ${cwdStr}`);
      const timeoutMs = optionalInt(args.timeout_ms, config.defaultCommandTimeoutMs, 'timeout_ms', { min: 1000, max: config.maxCommandTimeoutMs });
      const rel = workspace.relOf(cwdAbs);
      base.args = { command, cwd: rel, timeout_ms: timeoutMs };
      base._cwdAbs = cwdAbs;
      base.requiresApproval = !autoTerminal;
      if (base.requiresApproval) {
        const summary = `Выполнить команду PowerShell (${rel})`;
        const detail = `cwd: ${cwdAbs}\ntimeout: ${Math.round(timeoutMs / 1000)} c\n\n${clip(command, 6000)}`;
        base.approval = makeApproval(tool, summary, detail);
      }
      return base;
    }

    case 'open_app': {
      const file = requiredString(args.file, 'file', { maxLen: 2000 });
      let list = args.args === undefined || args.args === null ? [] : args.args;
      if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) throw new ToolError('Параметр args должен быть массивом строк.');
      if (list.length > 30) throw new ToolError('Слишком много аргументов (максимум 30).');
      const cwdStr = optionalString(args.cwd, '.', 'cwd') || '.';
      const cwdAbs = workspace.resolveExisting(cwdStr);
      if (!fs.statSync(cwdAbs).isDirectory()) throw new ToolError(`cwd не является папкой: ${cwdStr}`);
      base.args = { file, args: list, cwd: workspace.relOf(cwdAbs) };
      base._cwdAbs = cwdAbs;
      base.requiresApproval = !autoTerminal;
      if (base.requiresApproval) {
        const summary = `Запустить программу: ${file}`;
        const detail = `file: ${file}\nargs: ${list.length ? list.join(' ') : '(нет)'}\ncwd: ${cwdAbs}`;
        base.approval = makeApproval(tool, summary, detail);
      }
      return base;
    }

    case 'screenshot_screen': {
      const mode = optionalString(args.mode, 'full', 'mode') || 'full';
      if (mode !== 'full') throw new ToolError('Поддерживается только screenshot_screen с mode: "full".');
      base.args = { mode: 'full' };
      return base;
    }

    case 'browser_open': {
      const url = normalizeUrl(requiredString(args.url, 'url', { maxLen: 4000 }));
      base.args = { url };
      base.requiresApproval = !autoBrowser;
      if (base.requiresApproval) {
        base.approval = makeApproval(tool, `Открыть сайт в управляемом Chrome: ${url}`, `Будет открыта новая вкладка в отдельном окне Chrome.\nURL: ${url}`);
      }
      return base;
    }

    case 'browser_snapshot':
    case 'browser_tabs':
    case 'browser_screenshot': {
      base.args = tool === 'browser_screenshot' ? { full_page: optionalBool(args.full_page, false) } : {};
      return base;
    }

    case 'browser_click':
    case 'browser_fill':
    case 'browser_press':
    case 'browser_switch_tab':
    case 'browser_close_tab': {
      base.requiresApproval = !autoBrowser && tool !== 'browser_switch_tab';

      if (tool === 'browser_switch_tab') {
        const index = optionalInt(args.index, undefined, 'index', { min: 0, max: 1000 });
        if (index === undefined) throw new ToolError('Параметр index обязателен (номер вкладки из browser_tabs).');
        base.args = { index };
        return base;
      }

      if (tool === 'browser_close_tab') {
        const index = optionalInt(args.index, undefined, 'index', { min: 0, max: 1000 });
        base.args = index === undefined ? {} : { index };
        if (base.requiresApproval) {
          base.approval = makeApproval(tool, `Закрыть вкладку браузера ${index === undefined ? '(активную)' : '#' + index}`, 'Действие закроет вкладку в управляемом окне Chrome.');
        }
        return base;
      }

      if (tool === 'browser_press') {
        const key = requiredString(args.key, 'key', { maxLen: 50 });
        let ref;
        if (args.ref !== undefined && args.ref !== null && args.ref !== '') {
          if (typeof args.ref !== 'string' || !/^e\d+$/.test(args.ref)) {
            throw new ToolError('Параметр ref должен выглядеть как "e12" (из последнего browser_snapshot) или отсутствовать.');
          }
          ref = args.ref;
        }
        base.args = { key, ...(ref ? { ref } : {}) };
        if (base.requiresApproval) base.approval = makeApproval(tool, `Нажать клавишу ${key}${ref ? ' в элементе ' + ref : ''}`, `key: ${key}${ref ? '\nref: ' + ref : ''}`);
        return base;
      }

      if (typeof args.ref !== 'string' || !/^e\d+$/.test(args.ref)) {
        throw new ToolError('Параметр ref обязателен и должен выглядеть как "e12" (из последнего browser_snapshot).');
      }
      const ref = args.ref;

      if (tool === 'browser_click') {
        base.args = { ref };
        if (base.requiresApproval) base.approval = makeApproval(tool, `Кликнуть по элементу ${ref} на веб-странице`, `Элемент ${ref} из последнего browser_snapshot. ref действуют до следующего snapshot или перехода.`);
        return base;
      }

      if (tool === 'browser_fill') {
        const text = requiredString(args.text, 'text', { allowEmpty: true, maxLen: 100_000 });
        base.args = { ref, text };
        if (base.requiresApproval) base.approval = makeApproval(tool, `Ввести текст в поле ${ref}`, `ref: ${ref}\nДлина текста: ${text.length} симв.\n\n${clip(text, 4000)}`);
        return base;
      }

      throw new ToolError(`Неизвестный браузерный инструмент: ${tool}`);
    }

    default:
      throw new ToolError(`Неизвестный инструмент: ${tool}`);
  }
}

async function executePlan(plan, ctx) {
  const { workspace, config, browser } = ctx;
  try {
    switch (plan.tool) {
      case 'list_dir': {
        const dirents = await fsp.readdir(plan._abs, { withFileTypes: true });
        const items = [];
        for (const d of dirents) {
          let type = 'file';
          let size = null;
          try {
            if (d.isSymbolicLink()) {
              type = 'link';
            } else if (d.isDirectory()) {
              type = 'dir';
            } else {
              const st = await fsp.stat(path.join(plan._abs, d.name));
              size = st.size;
            }
          } catch { /* ignore entry errors */ }
          items.push({ name: d.name, type, size });
        }
        items.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name, 'ru'));
        const limit = 200;
        const maxChars = 4000;
        const lines = [];
        let chars = 0;
        let cut = false;
        for (const it of items) {
          if (lines.length >= limit) { cut = true; break; }
          const name = it.name.length > 120 ? it.name.slice(0, 120) + '…' : it.name;
          const line = it.type === 'dir' ? `[dir]  ${name}/` : it.type === 'link' ? `[link] ${name}` : `[file] ${name}${it.size !== null ? ' (' + it.size + ' б)' : ''}`;
          if (chars + line.length + 1 > maxChars) { cut = true; break; }
          lines.push(line);
          chars += line.length + 1;
        }
        return {
          ok: true,
          tool: plan.tool,
          result: {
            path: plan.args.path,
            total: items.length,
            shown: lines.length,
            truncated: cut,
            entries: lines,
            ...(cut ? { note: 'Список обрезан по размеру; используй search_text или уточни папку.' } : {}),
          },
        };
      }

      case 'read_file': {
        const st = await fsp.stat(plan._abs);
        if (st.size > 5 * 1024 * 1024) throw new ToolError('Файл слишком большой для чтения.');
        const buf = await fsp.readFile(plan._abs);
        if (buf.includes(0)) throw new ToolError('Файл бинарный (содержит нулевые байты) — read_file его не читает.');
        let text = buf.toString('utf8');
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
        const lines = text.split(/\r\n|\r|\n/);
        if (lines.length && lines[lines.length - 1] === '' && text.endsWith('\n')) lines.pop();
        const total = lines.length;
        const start = plan.args.start_line;
        const requestedEnd = plan.args.end_line;
        let end = Math.min(requestedEnd, total, start + MAX_READ_LINES - 1);
        if (start > total) {
          return { ok: true, tool: plan.tool, result: { path: plan.args.path, total_lines: total, start_line: start, end_line: 0, content: '', note: `В файле только ${total} строк.` } };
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
        const truncated = actualEnd < requestedEnd || sizeLimited;
        const result = {
          path: plan.args.path,
          start_line: start,
          end_line: actualEnd,
          total_lines: total,
          truncated,
          content: out.join('\n'),
        };
        if (actualEnd < total) result.next_start_line = actualEnd + 1;
        if (sizeLimited) result.note = 'Вывод ограничен по размеру; запроси следующий диапазон через start_line/end_line.';
        else if (actualEnd < requestedEnd) result.note = 'Достигнут конец файла или лимит 300 строк за один вызов.';
        return { ok: true, tool: plan.tool, result };
      }

      case 'write_file': {
        const abs = workspace.resolveForWrite(plan.args.path);
        const existed = fs.existsSync(abs);
        await fsp.mkdir(path.dirname(abs), { recursive: true });
        // Re-check after mkdir in case parent path was a symlink outside workspace.
        workspace.resolveForWrite(plan.args.path);
        await fsp.writeFile(abs, plan.args.content, 'utf8');
        const buf = await fsp.readFile(abs);
        return {
          ok: true,
          tool: plan.tool,
          result: {
            path: plan.args.path,
            action: existed ? 'overwritten' : 'created',
            bytes: buf.length,
            lines: countLines(plan.args.content),
          },
        };
      }

      case 'edit_file': {
        const abs = workspace.resolveExisting(plan.args.path);
        const st = await fsp.stat(abs);
        if (st.size > 2 * 1024 * 1024) throw new ToolError('Файл слишком большой для edit_file.');
        const content = await fsp.readFile(abs, 'utf8');
        const variant = editVariant(content, plan.args.old_string, plan.args.new_string);
        if (!variant) throw new ToolError('Фрагмент old_string не найден в файле (файл мог измениться). Прочитай его заново через read_file.');
        const count = countOccurrences(content, variant.oldV);
        if (count === 0) throw new ToolError('Фрагмент old_string не найден в файле.');
        if (count > 1 && !plan.args.replace_all) throw new ToolError(`Фрагмент old_string встречается ${count} раз. Уточни контекст или используй replace_all: true.`);
        const updated = plan.args.replace_all
          ? content.split(variant.oldV).join(variant.newV)
          : content.replace(variant.oldV, () => variant.newV);
        await fsp.writeFile(abs, updated, 'utf8');
        const buf = await fsp.readFile(abs);
        return {
          ok: true,
          tool: plan.tool,
          result: {
            path: plan.args.path,
            replacements: plan.args.replace_all ? count : 1,
            bytes_before: Buffer.byteLength(content, 'utf8'),
            bytes_after: buf.length,
            lines_before: countLines(content),
            lines_after: countLines(updated),
          },
        };
      }

      case 'search_text': {
        const query = plan.args.query;
        const caseSensitive = plan.args.case_sensitive;
        const needle = caseSensitive ? query : query.toLowerCase();
        let re = null;
        if (plan.args.is_regex) re = new RegExp(query, caseSensitive ? '' : 'i');
        const results = [];
        let totalChars = 0;
        let truncated = false;
        const maxResults = plan.args.max_results;

        const visit = async (dir) => {
          if (results.length >= maxResults || truncated) return;
          let entries;
          try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
          entries.sort((a, b) => a.name.localeCompare(b.name));
          for (const d of entries) {
            if (results.length >= maxResults || truncated) return;
            const full = path.join(dir, d.name);
            if (d.isSymbolicLink()) continue;
            if (d.isDirectory()) {
              if (IGNORED_DIRS.has(d.name)) continue;
              await visit(full);
              continue;
            }
            if (!d.isFile()) continue;
            let st;
            try { st = await fsp.stat(full); } catch { continue; }
            if (st.size > 1024 * 1024) continue;
            let buf;
            try { buf = await fsp.readFile(full); } catch { continue; }
            if (buf.includes(0)) continue;
            const text = buf.toString('utf8');
            const lines = text.split(/\r\n|\r|\n/);
            const rel = workspace.relOf(full);
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              let hit;
              if (re) hit = re.test(line); else hit = caseSensitive ? line.includes(needle) : line.toLowerCase().includes(needle);
              if (!hit) continue;
              const entry = `${rel}:${i + 1}: ${line.trim().slice(0, 220)}`;
              if (totalChars + entry.length > 6500 || results.length >= maxResults) { truncated = true; break; }
              results.push(entry);
              totalChars += entry.length + 1;
              if (results.length >= maxResults) break;
            }
          }
        };
        await visit(plan._abs);
        return {
          ok: true,
          tool: plan.tool,
          result: {
            query,
            path: plan.args.path,
            returned: results.length,
            truncated,
            results,
          },
        };
      }

      case 'find_files': {
        const pattern = plan.args.pattern;
        const matcher = globToRegExp(pattern);
        const matchFull = /[\\/]/.test(pattern);
        const maxResults = plan.args.max_results;
        const results = [];
        let totalChars = 0;
        let truncated = false;
        const walk = async (dir, relBase) => {
          if (results.length >= maxResults || truncated) return;
          let entries;
          try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
          entries.sort((a, b) => a.name.localeCompare(b.name));
          for (const d of entries) {
            if (results.length >= maxResults) { truncated = true; return; }
            if (d.isSymbolicLink()) continue;
            const full = path.join(dir, d.name);
            const rel = relBase ? relBase + '/' + d.name : d.name;
            if (d.isDirectory()) {
              if (IGNORED_DIRS.has(d.name)) continue;
              await walk(full, rel);
              continue;
            }
            if (!d.isFile()) continue;
            const target = matchFull ? rel : d.name;
            if (!matcher.test(target)) continue;
            let st;
            try { st = await fsp.stat(full); } catch { continue; }
            const shown = workspace.relOf(full);
            const line = shown + ' (' + st.size + ' б)';
            if (totalChars + line.length + 1 > 6500) { truncated = true; return; }
            results.push(line);
            totalChars += line.length + 1;
            if (results.length >= maxResults) { truncated = true; return; }
          }
        };
        await walk(plan._abs, '');
        return {
          ok: true,
          tool: plan.tool,
          result: {
            pattern,
            path: plan.args.path,
            returned: results.length,
            truncated,
            results,
          },
        };
      }

      case 'copy_path': {
        const fromAbs = workspace.resolveExisting(plan.args.from);
        if (workspace.isRoot(fromAbs)) throw new ToolError('Нельзя копировать корень разрешённой папки.');
        const toAbs = workspace.resolveForWrite(plan.args.to);
        if (workspace.samePath(fromAbs, toAbs)) throw new ToolError('Пути from и to совпадают.');
        const st = await fsp.stat(fromAbs);
        if (st.isDirectory() && workspace.isInside(toAbs, fromAbs)) throw new ToolError('Нельзя поместить папку внутрь самой себя.');
        const existed = await fsp.access(toAbs).then(() => true, () => false);
        if (existed && !plan.args.overwrite) throw new ToolError(`Путь назначения уже существует: ${plan.args.to}. Укажи overwrite: true, чтобы перезаписать.`);
        await fsp.mkdir(path.dirname(toAbs), { recursive: true });
        workspace.resolveForWrite(plan.args.to);
        if (existed) await fsp.rm(toAbs, { recursive: true, force: true });
        await fsp.cp(fromAbs, toAbs, { recursive: true, force: false, errorOnExist: false });
        const outSt = await fsp.stat(toAbs);
        return {
          ok: true,
          tool: plan.tool,
          result: {
            from: plan.args.from,
            to: plan.args.to,
            type: st.isDirectory() ? 'dir' : 'file',
            overwritten: existed,
            bytes: st.isFile() ? outSt.size : null,
          },
        };
      }

      case 'move_path': {
        const fromAbs = workspace.resolveExisting(plan.args.from);
        if (workspace.isRoot(fromAbs)) throw new ToolError('Нельзя перемещать корень разрешённой папки.');
        const toAbs = workspace.resolveForWrite(plan.args.to);
        if (workspace.samePath(fromAbs, toAbs)) throw new ToolError('Пути from и to совпадают.');
        const st = await fsp.stat(fromAbs);
        if (st.isDirectory() && workspace.isInside(toAbs, fromAbs)) throw new ToolError('Нельзя поместить папку внутрь самой себя.');
        const existed = await fsp.access(toAbs).then(() => true, () => false);
        if (existed && !plan.args.overwrite) throw new ToolError(`Путь назначения уже существует: ${plan.args.to}. Укажи overwrite: true, чтобы перезаписать.`);
        await fsp.mkdir(path.dirname(toAbs), { recursive: true });
        workspace.resolveForWrite(plan.args.to);
        if (existed) await fsp.rm(toAbs, { recursive: true, force: true });
        try {
          await fsp.rename(fromAbs, toAbs);
        } catch (e) {
          if (e && e.code === 'EXDEV') {
            await fsp.cp(fromAbs, toAbs, { recursive: true, force: false, errorOnExist: false });
            await fsp.rm(fromAbs, { recursive: true, force: false });
          } else {
            throw e;
          }
        }
        return {
          ok: true,
          tool: plan.tool,
          result: {
            from: plan.args.from,
            to: plan.args.to,
            type: st.isDirectory() ? 'dir' : 'file',
            overwritten: existed,
          },
        };
      }

      case 'delete_path': {
        const abs = workspace.resolveExisting(plan.args.path);
        if (workspace.isRoot(abs)) throw new ToolError('Нельзя удалить корень разрешённой папки.');
        const st = await fsp.stat(abs);
        if (st.isDirectory()) {
          if (plan.args.recursive) await fsp.rm(abs, { recursive: true, force: false });
          else await fsp.rmdir(abs);
        } else {
          await fsp.unlink(abs);
        }
        return {
          ok: true,
          tool: plan.tool,
          result: {
            path: plan.args.path,
            type: st.isDirectory() ? 'dir' : 'file',
            deleted: true,
            recursive: st.isDirectory() ? !!plan.args.recursive : false,
          },
        };
      }

      case 'run_command': {
        const raw = await runPowerShell(plan.args.command, {
          cwd: plan._cwdAbs,
          timeoutMs: plan.args.timeout_ms,
          ctx,
        });
        const result = {
          command: plan.args.command,
          cwd: plan.args.cwd,
          exit_code: raw.code,
          timed_out: raw.timed_out,
          duration_ms: raw.duration_ms,
          stdout: truncateMiddle(raw.stdout.trimEnd(), 2800),
          stderr: truncateMiddle(raw.stderr.trimEnd(), 2600),
        };
        if (raw.timed_out) result.note = 'Команда остановлена по таймауту. Увеличь timeout_ms или запусти более короткую команду.';
        if (raw.stdout_truncated || raw.stderr_truncated) result.note = (result.note ? result.note + ' ' : '') + 'Часть вывода отброшена из-за размера.';
        return { ok: true, tool: plan.tool, result };
      }

      case 'open_app': {
        const list = plan.args.args.map(psQuote).join(',');
        const script = `$ErrorActionPreference='Stop'; $p = Start-Process -FilePath ${psQuote(plan.args.file)}${list ? ` -ArgumentList @(${list})` : ''} -WorkingDirectory ${psQuote(plan._cwdAbs)} -PassThru; if ($p) { Write-Output ('PID=' + $p.Id) }`;
        const raw = await runPowerShell(script, { cwd: plan._cwdAbs, timeoutMs: 20000, ctx });
        if (raw.code !== 0) {
          throw new ToolError(`Не удалось запустить программу ${plan.args.file}: ${truncateMiddle((raw.stderr || raw.stdout || 'exit code ' + raw.code).trim(), 1000)}`);
        }
        const m = /PID=(\d+)/.exec(raw.stdout);
        return {
          ok: true,
          tool: plan.tool,
          result: {
            launched: true,
            file: plan.args.file,
            args: plan.args.args,
            cwd: plan.args.cwd,
            pid: m ? Number(m[1]) : null,
          },
        };
      }

      case 'screenshot_screen': {
        fs.mkdirSync(config.screenshotsDir, { recursive: true });
        const file = path.join(config.screenshotsDir, makeShotName('screen'));
        const script = [
          "$ErrorActionPreference='Stop';",
          'Add-Type -AssemblyName System.Windows.Forms;',
          'Add-Type -AssemblyName System.Drawing;',
          '$b=[System.Windows.Forms.SystemInformation]::VirtualScreen;',
          '$bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height);',
          '$g=[System.Drawing.Graphics]::FromImage($bmp);',
          '$g.CopyFromScreen($b.X,$b.Y,0,0,$bmp.Size);',
          `$bmp.Save(${psQuote(file)},[System.Drawing.Imaging.ImageFormat]::Png);`,
          '$g.Dispose(); $bmp.Dispose();',
          "Write-Output ($b.Width.ToString() + 'x' + $b.Height.ToString());",
        ].join(' ');
        const raw = await runPowerShell(script, { cwd: plan._cwdAbs || config.ROOT, timeoutMs: 20000, ctx });
        if (raw.code !== 0 || !fs.existsSync(file)) {
          throw new ToolError('Не удалось сделать скриншот экрана: ' + truncateMiddle((raw.stderr || raw.stdout || 'exit code ' + raw.code).trim(), 1000));
        }
        const m = /(\d+)x(\d+)/.exec(raw.stdout);
        return {
          ok: true,
          tool: plan.tool,
          result: {
            file,
            width: m ? Number(m[1]) : null,
            height: m ? Number(m[2]) : null,
            mode: 'full',
            note: 'Скриншот всего экрана сохранён; изображение прикрепляется к чату, если DeepSeek принимает картинки.',
          },
        };
      }

      case 'browser_open':
      case 'browser_snapshot':
      case 'browser_click':
      case 'browser_fill':
      case 'browser_press':
      case 'browser_tabs':
      case 'browser_switch_tab':
      case 'browser_close_tab':
      case 'browser_screenshot': {
        if (!browser) throw new ToolError('Браузерный менеджер не инициализирован.');
        const result = await browser.execute(plan.tool, plan.args);
        return { ok: true, tool: plan.tool, result };
      }

      default:
        throw new ToolError(`Неизвестный инструмент: ${plan.tool}`);
    }
  } catch (e) {
    if (e instanceof ToolError) return { ok: false, tool: plan.tool, error: e.message };
    return { ok: false, tool: plan.tool, error: 'Внутренняя ошибка: ' + String((e && e.message) || e).slice(0, 800) };
  }
}

module.exports = {
  TOOL_NAMES,
  prepareTask,
  executePlan,
  killProcessTree,
  truncateMiddle,
  clip,
};
