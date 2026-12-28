'use strict';

const fs = require('fs');
const path = require('path');
const { ToolError } = require('./workspace');

const SNAPSHOT_TEXT_LIMIT = 3500;
const SNAPSHOT_ELEMENT_LIMIT = 70;

function snapshotInPage(opts) {
  const textLimit = opts.textLimit;
  const elementLimit = opts.elementLimit;
  const root = document.body || document.documentElement;
  if (!root) return { title: document.title, url: location.href, text: '', elements: [], truncated: false };

  document.querySelectorAll('[data-pcb-ref]').forEach((el) => el.removeAttribute('data-pcb-ref'));

  const visible = (el) => {
    if (!(el instanceof Element)) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  };

  const selector = [
    'a[href]', 'button', 'input:not([type="hidden"])', 'textarea', 'select',
    '[role="button"]', '[role="link"]', '[role="textbox"]', '[role="combobox"]',
    '[role="checkbox"]', '[role="radio"]', '[role="tab"]', '[role="menuitem"]',
    '[contenteditable="true"]', '[onclick]', 'summary',
  ].join(',');

  const all = Array.from(root.querySelectorAll(selector)).filter(visible);
  const picked = all.slice(0, elementLimit);
  const elements = picked.map((el, i) => {
    const ref = 'e' + (i + 1);
    el.setAttribute('data-pcb-ref', ref);
    const tag = el.tagName.toLowerCase();
    let label = '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.value || '';
    } else {
      label = el.getAttribute('aria-label') || el.innerText || el.textContent || '';
    }
    label = String(label).replace(/\s+/g, ' ').trim().slice(0, 90);
    const type = el.getAttribute('type');
    let line = ref + ' <' + tag + (type ? ' type=' + type : '') + '>';
    if (el.id) line += ' #' + String(el.id).slice(0, 40);
    const name = el.getAttribute('name');
    if (name) line += ' name=' + String(name).slice(0, 40);
    if (tag === 'a' && el.getAttribute('href')) line += ' href=' + String(el.getAttribute('href')).slice(0, 80);
    if (label) line += ' "' + label + '"';
    if (el.disabled) line += ' [disabled]';
    if (el.checked) line += ' [checked]';
    return line;
  });

  const rawText = (document.body.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
  return {
    title: document.title,
    url: location.href,
    viewport: innerWidth + 'x' + innerHeight,
    text: rawText.slice(0, textLimit),
    elements,
    truncated: { text: rawText.length > textLimit, elements: all.length > picked.length, totalInteractive: all.length },
  };
}

function makeShotName(prefix) {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${prefix}-${stamp}-${Math.random().toString(36).slice(2, 6)}.png`;
}

function normalizeUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new ToolError('URL не указан.');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/i.test(raw);
    raw = (isLocal ? 'http://' : 'https://') + raw;
  }
  let u;
  try { u = new URL(raw); } catch { throw new ToolError(`Некорректный URL: ${input}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new ToolError('Можно открывать только http:// и https:// адреса.');
  }
  return u.toString();
}

class BrowserManager {
  constructor({ chromePath, profileDir, screenshotsDir }) {
    this.chromePath = chromePath;
    this.profileDir = profileDir;
    this.screenshotsDir = screenshotsDir;
    this.context = null;
    this.activePage = null;
    this.launchPromise = null;
    this.refHint = 'Список ref действителен до следующего browser_snapshot или перехода на другую страницу.';
  }

  async ensureContext() {
    if (this.context) return this.context;
    if (!this.launchPromise) {
      this.launchPromise = this._launch().finally(() => { this.launchPromise = null; });
    }
    await this.launchPromise;
    return this.context;
  }

  async _launch() {
    if (!fs.existsSync(this.chromePath)) {
      throw new ToolError(`Chrome не найден: ${this.chromePath}`);
    }
    let chromium;
    try {
      ({ chromium } = require('playwright-core'));
    } catch {
      throw new ToolError('Не установлен playwright-core. Выполни в папке проекта: npm install');
    }
    fs.mkdirSync(this.profileDir, { recursive: true });
    try {
      this.context = await chromium.launchPersistentContext(this.profileDir, {
        executablePath: this.chromePath,
        headless: false,
        viewport: null,
        acceptDownloads: true,
        args: ['--start-maximized', '--no-first-run', '--no-default-browser-check'],
      });
    } catch (e) {
      throw new ToolError('Не удалось запустить управляемый Chrome: ' + String(e.message || e).split('\n')[0]);
    }
    this.context.on('close', () => {
      this.context = null;
      this.activePage = null;
    });
    const pages = this.context.pages();
    this.activePage = pages.length ? pages[pages.length - 1] : await this.context.newPage();
    return this.context;
  }

  async getPage(create = true) {
    if (!create && !this.context) return null;
    const ctx = await this.ensureContext();
    if (this.activePage && !this.activePage.isClosed()) return this.activePage;
    const pages = ctx.pages();
    this.activePage = pages.length ? pages[pages.length - 1] : await ctx.newPage();
    return this.activePage;
  }

  async locatorFor(page, ref) {
    const loc = page.locator(`[data-pcb-ref="${ref}"]`);
    if ((await loc.count()) === 0) {
      throw new ToolError(`Элемент ${ref} не найден на странице. Вызови browser_snapshot заново.`);
    }
    return loc.first();
  }

  async execute(tool, args) {
    try {
      switch (tool) {
        case 'browser_open': return await this.open(args);
        case 'browser_snapshot': return await this.snapshot(args);
        case 'browser_click': return await this.click(args);
        case 'browser_fill': return await this.fill(args);
        case 'browser_press': return await this.press(args);
        case 'browser_tabs': return await this.tabs(args);
        case 'browser_switch_tab': return await this.switchTab(args);
        case 'browser_close_tab': return await this.closeTab(args);
        case 'browser_screenshot': return await this.screenshot(args);
        default: throw new ToolError(`Неизвестный браузерный инструмент: ${tool}`);
      }
    } catch (e) {
      if (e instanceof ToolError) throw e;
      const msg = String((e && e.message) || e).split('\n')[0];
      throw new ToolError(`Ошибка браузера: ${msg}`);
    }
  }

  async open(args) {
    const ctx = await this.ensureContext();
    const existing = ctx.pages();
    const reusable = existing.length === 1 && existing[0].url() === 'about:blank' && !existing[0].isClosed();
    const page = reusable ? existing[0] : await ctx.newPage();
    this.activePage = page;
    try {
      await page.bringToFront();
      const resp = await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(300);
      return {
        tab: ctx.pages().indexOf(page),
        url: page.url(),
        title: await page.title().catch(() => ''),
        http_status: resp ? resp.status() : null,
        note: 'Вызови browser_snapshot, чтобы увидеть текст страницы и элементы.',
      };
    } catch (e) {
      throw new ToolError('Не удалось открыть страницу: ' + String(e.message || e).split('\n')[0]);
    }
  }

  async snapshot() {
    const page = await this.getPage();
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
      const result = await page.evaluate(snapshotInPage, {
        textLimit: SNAPSHOT_TEXT_LIMIT,
        elementLimit: SNAPSHOT_ELEMENT_LIMIT,
      });
      return {
        ...result,
        note: 'ref (e1, e2, ...) действуют до следующего browser_snapshot или перехода. Если элемента нет в списке — прокрути страницу (browser_press PageDown) и снова вызови browser_snapshot.',
      };
    } catch (e) {
      throw new ToolError('Не удалось прочитать страницу: ' + String(e.message || e).split('\n')[0]);
    }
  }

  async click(args) {
    const page = await this.getPage();
    const loc = await this.locatorFor(page, args.ref);
    try {
      await loc.click({ timeout: 7000 });
      await page.waitForTimeout(250);
      return {
        clicked: args.ref,
        url: page.url(),
        title: await page.title().catch(() => ''),
        note: 'После клика вызови browser_snapshot: страница могла измениться, ref могли устареть.',
      };
    } catch (e) {
      throw new ToolError('Не удалось кликнуть ' + args.ref + ': ' + String(e.message || e).split('\n')[0] + '. Возможно, страница изменилась — вызови browser_snapshot.');
    }
  }

  async fill(args) {
    const page = await this.getPage();
    const loc = await this.locatorFor(page, args.ref);
    try {
      await loc.fill(args.text, { timeout: 7000 });
      return { filled: args.ref, chars: args.text.length, note: 'Текст введён. При необходимости нажми кнопку или browser_press с Enter.' };
    } catch (e) {
      throw new ToolError('Не удалось заполнить ' + args.ref + ': ' + String(e.message || e).split('\n')[0] + '. Возможно, элемент не является полем ввода — вызови browser_snapshot.');
    }
  }

  async press(args) {
    const page = await this.getPage();
    try {
      if (args.ref) {
        const loc = await this.locatorFor(page, args.ref);
        await loc.press(args.key, { timeout: 7000 });
      } else {
        await page.keyboard.press(args.key);
      }
      await page.waitForTimeout(250);
      return {
        pressed: args.key,
        ...(args.ref ? { ref: args.ref } : {}),
        url: page.url(),
        title: await page.title().catch(() => ''),
        note: 'Если нажатие изменило страницу — вызови browser_snapshot.',
      };
    } catch (e) {
      throw new ToolError('Не удалось нажать ' + args.key + ': ' + String(e.message || e).split('\n')[0]);
    }
  }

  async tabs() {
    if (!this.context) {
      return { tabs: [], note: 'Управляемый Chrome ещё не запущен. Вызови browser_open.' };
    }
    const pages = this.context.pages();
    if (this.activePage && this.activePage.isClosed()) this.activePage = null;
    const tabs = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      tabs.push({
        index: i,
        active: p === this.activePage,
        title: await p.title().catch(() => ''),
        url: p.url(),
      });
    }
    return { tabs };
  }

  async switchTab(args) {
    const ctx = await this.ensureContext();
    const pages = ctx.pages();
    const page = pages[args.index];
    if (!page) throw new ToolError(`Вкладки с индексом ${args.index} нет. Доступно вкладок: ${pages.length}. Вызови browser_tabs.`);
    this.activePage = page;
    await page.bringToFront();
    return { active_tab: args.index, url: page.url(), title: await page.title().catch(() => ''), note: 'Вызови browser_snapshot для этой вкладки.' };
  }

  async closeTab(args) {
    const ctx = await this.ensureContext();
    const pages = ctx.pages();
    let page = args.index === undefined || args.index === null ? this.activePage : pages[args.index];
    if (!page || page.isClosed()) throw new ToolError('Нет активной вкладки для закрытия или индекс неверный. Вызови browser_tabs.');
    await page.close();
    const left = ctx.pages();
    if (this.activePage === page) {
      this.activePage = left.length ? left[left.length - 1] : null;
      if (this.activePage) await this.activePage.bringToFront().catch(() => {});
    }
    return { closed: true, tabs_left: left.length };
  }

  async screenshot(args) {
    const page = await this.getPage();
    fs.mkdirSync(this.screenshotsDir, { recursive: true });
    const file = path.join(this.screenshotsDir, makeShotName('browser'));
    try {
      await page.screenshot({ path: file, fullPage: !!args.full_page, type: 'png' });
      return {
        file,
        full_page: !!args.full_page,
        url: page.url(),
        title: await page.title().catch(() => ''),
        note: 'Скриншот сохранён; изображение прикрепляется к чату, если DeepSeek принимает картинки.',
      };
    } catch (e) {
      throw new ToolError('Не удалось сделать скриншот: ' + String(e.message || e).split('\n')[0]);
    }
  }

  async close() {
    const ctx = this.context;
    this.context = null;
    this.activePage = null;
    if (ctx) {
      try { await ctx.close(); } catch { /* ignore */ }
    }
  }
}

module.exports = { BrowserManager, normalizeUrl, makeShotName };
