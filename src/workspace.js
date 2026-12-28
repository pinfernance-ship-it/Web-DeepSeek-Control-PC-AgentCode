'use strict';

const fs = require('fs');
const path = require('path');

class ToolError extends Error {}

function createWorkspace(root, extraRoots) {
  const primaryDisplay = path.resolve(root);
  const inputs = [primaryDisplay];
  for (const r of Array.isArray(extraRoots) ? extraRoots : []) {
    if (r == null || String(r).trim() === '') continue;
    inputs.push(path.resolve(String(r)));
  }

  function realpathOf(p) {
    return fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p);
  }

  const roots = [];
  const seen = new Set();
  for (const display of inputs) {
    if (!fs.existsSync(display) || !fs.statSync(display).isDirectory()) {
      if (display === primaryDisplay) throw new Error(`Рабочая папка не найдена: ${display}`);
      throw new Error(`Дополнительная разрешённая папка не найдена: ${display}`);
    }
    const real = realpathOf(display);
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push({ real, display });
  }

  const rootReal = roots[0].real;

  function isInside(child, parent) {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  }

  function samePath(a, b) {
    const pa = path.resolve(String(a));
    const pb = path.resolve(String(b));
    return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
  }

  function rootContaining(p) {
    for (const r of roots) {
      if (isInside(p, r.real)) return r;
    }
    return null;
  }

  function insideAny(p) {
    return !!rootContaining(p);
  }

  function isRoot(p) {
    if (!p) return false;
    const resolved = path.resolve(String(p));
    return roots.some((r) => samePath(resolved, r.real) || samePath(resolved, r.display));
  }

  function outsideError(label) {
    return new ToolError(`Путь выходит за пределы разрешённых папок: ${label}`);
  }

  function normalizeAbs(relPath, label) {
    const raw = relPath == null || relPath === '' ? '.' : String(relPath);
    const slashFixed = raw.replace(/\//g, path.sep);
    const isAbs = path.isAbsolute(slashFixed);
    const abs = isAbs ? path.resolve(slashFixed) : path.resolve(rootReal, slashFixed);
    if (!insideAny(abs)) throw outsideError(label || raw);
    return abs;
  }

  function realpathOrNull(p) {
    try {
      return realpathOf(p);
    } catch {
      return null;
    }
  }

  function resolveExisting(relPath) {
    const abs = normalizeAbs(relPath, relPath);
    if (!fs.existsSync(abs)) {
      throw new ToolError(`Файл или папка не найдены: ${relPath}`);
    }
    const real = realpathOrNull(abs);
    if (!real || !insideAny(real)) throw outsideError(relPath);
    return real;
  }

  function resolveForWrite(relPath) {
    const abs = normalizeAbs(relPath, relPath);
    if (isRoot(abs)) {
      throw new ToolError('Нужно указать путь к файлу или папке внутри разрешённой папки, а не к её корню.');
    }

    let existingAncestor = abs;
    while (!fs.existsSync(existingAncestor)) {
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) break;
      existingAncestor = parent;
    }
    const realAncestor = realpathOrNull(existingAncestor);
    if (!realAncestor || !insideAny(realAncestor)) throw outsideError(relPath);

    if (fs.existsSync(abs)) {
      const realTarget = realpathOrNull(abs);
      if (!realTarget || !insideAny(realTarget)) throw outsideError(relPath);
    }
    return abs;
  }

  function relOf(abs) {
    const resolved = path.resolve(abs);
    const primary = rootContaining(resolved);
    if (!primary) return resolved;
    if (primary === roots[0]) {
      const rel = path.relative(primary.real, resolved);
      return rel ? rel.split(path.sep).join('/') : '.';
    }
    /* Пути вне основной рабочей папки показываем абсолютными, чтобы они
       однозначно разбирались при повторном вызове инструмента. */
    return resolved;
  }

  return {
    root: rootReal,
    display: primaryDisplay,
    roots: roots.map((r) => r.display),
    resolveExisting,
    resolveForWrite,
    relOf,
    isInside,
    insideAny,
    isRoot,
    samePath,
  };
}

module.exports = { createWorkspace, ToolError };
