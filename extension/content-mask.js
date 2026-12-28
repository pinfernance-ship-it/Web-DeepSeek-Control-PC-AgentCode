'use strict';

/* PC Bridge — визуальный слой: скрывает служебные сообщения расширения
   (системный промпт и результаты инструментов), а блоки вызова инструментов
   заменяет компактными плашками. Сам текст сообщений в DOM не меняется:
   DeepSeek и парсер продолжают видеть служебные данные. */

(() => {
  const PCB = (window.__pcBridge = window.__pcBridge || {});
  if (PCB.maskLoaded) return;
  PCB.maskLoaded = true;

  const HOST_ID = 'pc-bridge-host';
  const STYLE_ID = 'pc-bridge-visual-style';
  const UI_ATTR = 'data-pcb-ui';
  const HIDDEN_ATTR = 'data-pcb-hidden';
  const SRC_HIDDEN_ATTR = 'data-pcb-src-hidden';
  const THINK_HIDDEN_ATTR = 'data-pcb-think-hidden';
  const DSML_HIDDEN_ATTR = 'data-pcb-dsml-hidden';
  const INLINE_HIDDEN_ATTR = 'data-pcb-inline-hidden';
  const DEEPSEEK_ASSISTANT_SEL = '.ds-assistant-message-main-content';
  const AI_ANSWER_SEL = 'div.Zkbeff, div.pWvJNd, div.mZJni[jsname="KFl8ub"]';
  const ASSISTANT_SEL = DEEPSEEK_ASSISTANT_SEL + ', ' + AI_ANSWER_SEL;
  const BADGE_SEL = '.pcb-tool-badge';
  const MIRROR_SEL = '.pcb-visible-user';
  const THINK_LEAK_SRC = '<\\s*(?:\\/\\s*)?think(?:ing)?\\b[^>]*>(?:[\\s\\S]*?<\\s*\\/\\s*think(?:ing)?\\s*>)?';
  const THINK_FULL_RE = new RegExp('^\\s*(?:' + THINK_LEAK_SRC + ')+\\s*$', 'i');

  const RESULT_PREFIX = '[PC-BRIDGE RESULT #';
  const PROTOCOL_START_RE = /^\[PC-BRIDGE\s*[—–-]\s*локальный агент\]/;
  const PROTOCOL_MARKER_SRC = '\\[PC-BRIDGE\\s*[—–-]\\s*локальный агент\\]';
  const COMBINED_SPLIT_RE = new RegExp('\\n\\s*---\\s*\\n\\s*' + PROTOCOL_MARKER_SRC);
  const START_TEST_RE = /\[PC-BRIDGE(?:\s*[—–-]\s*локальный агент|\s+RESULT\s+#\d+\])/;
  const STOP_ANCESTOR_SEL = [
    '#messages',
    'main',
    '[role="main"]',
    '[role="log"]',
    '[role="feed"]',
    '[class*="message-list" i]',
    '[class*="messages" i]',
    '[class*="chat-list" i]',
    '[class*="scroll" i]',
  ].join(',');

  const CSS = `
    [data-pcb-hidden="1"],
    html body [data-pcb-hidden="1"] { display: none !important; }
    [data-pcb-src-hidden="1"],
    html body [data-pcb-src-hidden="1"] { display: none !important; }
    [data-pcb-think-hidden="1"],
    html body [data-pcb-think-hidden="1"] { display: none !important; }
    [data-pcb-dsml-hidden="1"] > :not(.pcb-tool-badge) { display: none !important; }
    [data-pcb-dsml-hidden="1"] > .pcb-tool-badge { display: inline-flex !important; }
    .pcb-tool-badge {
      display: inline-flex; align-items: center; gap: 6px; max-width: 100%;
      margin: 6px 0; padding: 5px 11px 5px 9px;
      border: 1px solid rgba(77, 107, 254, .26); border-radius: 999px;
      background: rgba(77, 107, 254, .09); color: inherit;
      font: 12px/1.35 "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif;
      vertical-align: middle; cursor: pointer; user-select: none; box-sizing: border-box;
      transition: background .12s ease, border-color .12s ease;
    }
    .pcb-tool-badge:hover { background: rgba(77, 107, 254, .16); border-color: rgba(77, 107, 254, .4); }
    .pcb-tool-badge svg { width: 14px; height: 14px; flex: none; opacity: .8; }
    .pcb-tool-badge .pcb-tool-name { font-weight: 600; letter-spacing: .1px; white-space: nowrap; }
    .pcb-tool-badge .pcb-tool-args {
      opacity: .7; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      max-width: min(460px, 52vw);
    }
    .pcb-tool-badge.pcb-open { margin-bottom: 2px; }
    .pcb-visible-user {
      display: block; box-sizing: border-box; white-space: pre-wrap; word-break: break-word;
      background: rgba(77, 107, 254, .10); color: inherit; border-radius: 14px;
      padding: 10px 14px; margin: 8px 0 8px auto; max-width: 82%; width: fit-content;
      font: inherit; line-height: 1.55;
    }
  `;

  /* Прячем не только атрибутом, но и inline !important: на живом сайте
     селекторы DeepSeek бывают специфичнее и тоже с !important. */
  const prevInlineDisplay = new WeakMap();

  function setElementHidden(el, attr, hide) {
    if (!el || el.nodeType !== 1) return;
    if (hide) {
      if (el.getAttribute(attr) !== '1') el.setAttribute(attr, '1');
      if (!prevInlineDisplay.has(el)) {
        prevInlineDisplay.set(el, {
          value: el.style.getPropertyValue('display'),
          priority: el.style.getPropertyPriority('display'),
        });
      }
      if (el.style.getPropertyValue('display') !== 'none' || el.style.getPropertyPriority('display') !== 'important') {
        el.style.setProperty('display', 'none', 'important');
      }
      if (el.getAttribute(INLINE_HIDDEN_ATTR) !== '1') el.setAttribute(INLINE_HIDDEN_ATTR, '1');
    } else {
      if (el.getAttribute(attr) === '1') el.removeAttribute(attr);
      if (el.getAttribute(INLINE_HIDDEN_ATTR) === '1') {
        const prev = prevInlineDisplay.get(el);
        if (prev && prev.value) el.style.setProperty('display', prev.value, prev.priority || '');
        else el.style.removeProperty('display');
        prevInlineDisplay.delete(el);
        el.removeAttribute(INLINE_HIDDEN_ATTR);
      }
    }
  }

  /* ---------- скрытие служебных сообщений ---------- */

  function serviceKindOfText(raw) {
    const t = String(raw || '').trim();
    if (!t) return null;
    if (t.startsWith(RESULT_PREFIX)) return { kind: 'result' };
    if (PROTOCOL_START_RE.test(t)) return { kind: 'protocol' };
    const m = COMBINED_SPLIT_RE.exec(t);
    if (m) {
      const userText = t.slice(0, m.index).trim();
      if (userText) return { kind: 'combined', userText };
    }
    return null;
  }

  function isAiSite() {
    return !!(PCB.site && PCB.site.isGoogleAi && PCB.site.isGoogleAi());
  }

  function inBridgeHost(el) {
    return !!(PCB.host && PCB.host.contains(el));
  }

  /* Контейнеры ответов: в DeepSeek — один селектор, в Google AI Mode —
     содержимое .mZJni[jsname="KFl8ub"] внутри .Zkbeff. */
  function getAssistantMessages() {
    if (isAiSite()) {
      const answers = Array.from(document.querySelectorAll('div.Zkbeff')).filter((el) => !inBridgeHost(el));
      if (answers.length) {
        return answers.map((el) => {
          try { return el.querySelector('div.mZJni[jsname="KFl8ub"]') || el.querySelector('div.pWvJNd') || el; }
          catch { return el; }
        });
      }
      const wraps = Array.from(document.querySelectorAll('div.pWvJNd')).filter((el) => !inBridgeHost(el));
      if (wraps.length) return wraps;
      return Array.from(document.querySelectorAll('div.mZJni[jsname="KFl8ub"]')).filter((el) => !inBridgeHost(el));
    }
    return Array.from(document.querySelectorAll(DEEPSEEK_ASSISTANT_SEL)).filter((el) => !inBridgeHost(el));
  }

  /* В AI Mode видимый текст пользователя лежит в span[jsname="y5v2y"] внутри
     пузыря div.ilZyRc (там же скрытый h2 «Вы сказали: ...» и кнопки). Служебные
     маркеры ищем именно в видимом тексте, а не во всём пузыре. */
  function aiUserTextOf(el) {
    if (!el) return '';
    try {
      const bubble = (el.closest && el.closest('div.ilZyRc')) || el;
      const span = bubble.querySelector
        ? (bubble.querySelector('.tbIZh span[jsname="y5v2y"]') || bubble.querySelector('.tbIZh span') || bubble.querySelector('span[jsname="y5v2y"]'))
        : null;
      if (span) return String(span.textContent || '');
      if (bubble.matches && bubble.matches('.tbIZh, .tbIZh span, span[jsname="y5v2y"]')) return String(bubble.textContent || '');
    } catch { /* ignore */ }
    return '';
  }

  function serviceTextOf(el) {
    if (!el) return '';
    if (isAiSite()) return aiUserTextOf(el);
    return String(el.textContent || '');
  }

  function isSkippedParent(el) {
    if (!el || el.nodeType !== 1 || !el.closest) return true;
    if (el.closest('#' + HOST_ID)) return true;
    if (el.closest('script, style, textarea, input, [contenteditable="true"], [role="textbox"]')) return true;
    if (el.closest('[' + UI_ATTR + ']')) return true;
    if (el.closest(ASSISTANT_SEL)) return true;
    return false;
  }

  function findBubbleForTextNode(node) {
    if (isAiSite()) {
      const parent = node && node.parentElement;
      let bubble = null;
      try { bubble = parent && parent.closest ? parent.closest('div.ilZyRc') : null; } catch { bubble = null; }
      if (!bubble) return null;
      return serviceKindOfText(serviceTextOf(bubble)) ? bubble : null;
    }
    let cur = node.parentElement;
    let best = null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.matches && cur.matches(ASSISTANT_SEL)) return null;
      if (cur.matches && cur.matches(STOP_ANCESTOR_SEL)) break;
      if (cur.querySelector && cur.querySelector(ASSISTANT_SEL)) break;
      if (cur.querySelector && cur.querySelector('textarea, input, [contenteditable="true"], [role="textbox"]')) break;
      const text = (cur.textContent || '').trim();
      if (!text || text.length > 40000) break;
      if (serviceKindOfText(text)) best = cur;
      const parent = cur.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) break;
      if (parent.matches && parent.matches(STOP_ANCESTOR_SEL)) break;
      if (parent.querySelector && parent.querySelector(ASSISTANT_SEL)) break;
      if (parent.querySelector && parent.querySelector('textarea, input, [contenteditable="true"], [role="textbox"]')) break;
      let ov = '';
      try { ov = getComputedStyle(parent).overflowY; } catch { /* ignore */ }
      if (ov === 'auto' || ov === 'scroll') break;
      cur = parent;
    }
    return best;
  }

  let mirrorSeq = 0;

  function ensureMirror(bubble, userText) {
    let id = bubble.getAttribute('data-pcb-mirror-id');
    if (!id) {
      id = 'm' + (++mirrorSeq) + '_' + Date.now().toString(36);
      bubble.setAttribute('data-pcb-mirror-id', id);
    }
    let mirror = null;
    for (const el of document.querySelectorAll(MIRROR_SEL)) {
      if (el.getAttribute('data-pcb-mirror-for') === id) { mirror = el; break; }
    }
    if (!mirror) {
      mirror = document.createElement('div');
      mirror.className = 'pcb-visible-user';
      mirror.setAttribute(UI_ATTR, '1');
      mirror.setAttribute('data-pcb-mirror-for', id);
      bubble.insertAdjacentElement('afterend', mirror);
    }
    if (mirror.textContent !== userText) mirror.textContent = userText;
    if (bubble.nextElementSibling !== mirror) bubble.insertAdjacentElement('afterend', mirror);
    return mirror;
  }

  function cleanupMasks() {
    const hiddenNodes = Array.from(document.querySelectorAll('[' + HIDDEN_ATTR + '="1"]'));

    /* Убираем зеркала, оставшиеся без своего скрытого сообщения. */
    for (const mirror of Array.from(document.querySelectorAll(MIRROR_SEL))) {
      const id = mirror.getAttribute('data-pcb-mirror-for') || '';
      let bubble = null;
      if (id) {
        for (const el of hiddenNodes) {
          if (el.getAttribute('data-pcb-mirror-id') === id) { bubble = el; break; }
        }
      }
      if (!bubble || !bubble.isConnected) { mirror.remove(); continue; }
      const kind = serviceKindOfText(serviceTextOf(bubble));
      if (!kind || kind.kind !== 'combined') mirror.remove();
    }

    /* Если React переписал сообщение и маркер исчез — возвращаем видимость. */
    for (const el of hiddenNodes) {
      if (!el.isConnected) continue;
      const kind = serviceKindOfText(serviceTextOf(el));
      if (kind) continue;
      setElementHidden(el, HIDDEN_ATTR, false);
      const mid = el.getAttribute('data-pcb-mirror-id');
      if (mid) {
        el.removeAttribute('data-pcb-mirror-id');
        for (const mirror of Array.from(document.querySelectorAll(MIRROR_SEL))) {
          if (mirror.getAttribute('data-pcb-mirror-for') === mid) mirror.remove();
        }
      }
    }
  }

  function scanServiceMessages() {
    if (!document.body) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const val = node.nodeValue;
        if (!val || val.indexOf('[PC-BRIDGE') === -1 || !START_TEST_RE.test(val)) return NodeFilter.FILTER_REJECT;
        if (isSkippedParent(node.parentElement)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const hits = [];
    while (walker.nextNode()) hits.push(walker.currentNode);

    for (const node of hits) {
      const bubble = findBubbleForTextNode(node);
      if (!bubble) continue;
      const kind = serviceKindOfText(serviceTextOf(bubble));
      if (!kind) continue;
      if (bubble.getAttribute(HIDDEN_ATTR) !== '1') setElementHidden(bubble, HIDDEN_ATTR, true);
      if (kind.kind === 'combined') ensureMirror(bubble, kind.userText);
    }
    cleanupMasks();
  }

  /* ---------- плашки вызовов инструментов ---------- */

  let toolSeq = 0;

  function shortenText(s, n) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }

  function summarizeArgs(tool, args) {
    const a = args && typeof args === 'object' ? args : {};
    const first = (...keys) => {
      for (const k of keys) {
        if (a[k] !== undefined && a[k] !== null && String(a[k]).trim() !== '') return String(a[k]);
      }
      return '';
    };
    const path = () => shortenText(first('path'), 84);
    switch (tool) {
      case 'read_file': {
        const p = path();
        const s = a.start_line;
        const e = a.end_line;
        if (s !== undefined || e !== undefined) return p + ' · строки ' + (s || 1) + '–' + (e || '…');
        return p;
      }
      case 'list_dir':
      case 'write_file':
      case 'edit_file':
      case 'delete_path':
        return path();
      case 'search_text': {
        const q = shortenText(first('query'), 60);
        const p = first('path');
        return q + (p && p !== '.' ? ' · ' + shortenText(p, 50) : '');
      }
      case 'find_files': {
        const pat = shortenText(first('pattern'), 50);
        const p = first('path');
        return pat + (p && p !== '.' ? ' · ' + shortenText(p, 50) : '');
      }
      case 'copy_path':
      case 'move_path':
        return shortenText(first('from'), 54) + ' → ' + shortenText(first('to'), 54);
      case 'run_command':
        return shortenText(first('command'), 84);
      case 'open_app':
        return shortenText(first('file'), 84);
      case 'browser_open':
        return shortenText(first('url'), 84);
      case 'browser_snapshot':
      case 'browser_tabs':
        return '';
      case 'browser_click':
        return shortenText(first('ref'), 30);
      case 'browser_fill': {
        const ref = shortenText(first('ref'), 30);
        const txt = first('text');
        return ref + (txt ? ' · «' + shortenText(txt, 40) + '»' : '');
      }
      case 'browser_press':
        return shortenText([first('key'), first('ref')].filter(Boolean).join(' · '), 60);
      case 'browser_switch_tab':
      case 'browser_close_tab':
        return first('index') !== '' ? '#' + first('index') : '';
      case 'browser_screenshot':
        return a.full_page ? 'вся страница' : '';
      case 'screenshot_screen':
        return first('mode') || '';
      case 'github_list_repos':
      case 'github_repo_info':
        return shortenText(first('repo'), 60);
      case 'github_list_dir':
      case 'github_read_file':
      case 'github_write_file':
      case 'github_delete_file': {
        const r = shortenText(first('repo'), 40);
        const p = shortenText(first('path'), 60) || '.';
        return shortenText(r ? r + ' · ' + p : p, 110);
      }
      case 'github_search_code': {
        const r = shortenText(first('repo'), 40);
        const q = shortenText(first('query'), 50);
        return shortenText(r ? r + ' · ' + q : q, 110);
      }
      case 'github_list_commits':
      case 'github_list_branches':
      case 'github_list_issues':
        return shortenText(first('repo'), 60);
      case 'github_get_issue': {
        const n = first('number');
        const r = shortenText(first('repo'), 40);
        return shortenText(r ? r + (n ? ' · #' + n : '') : (n ? '#' + n : ''), 80);
      }
      case 'github_create_issue':
      case 'github_create_pull_request': {
        const r = shortenText(first('repo'), 40);
        const t = shortenText(first('title'), 50);
        const tail = t ? '«' + t + '»' : '';
        return shortenText(r && tail ? r + ' · ' + tail : (r || tail), 110);
      }
      case 'github_create_branch': {
        const r = shortenText(first('repo'), 40);
        const b = shortenText(first('branch'), 40);
        return shortenText(r && b ? r + ' · ' + b : (r || b), 110);
      }
      default: {
        let j = '';
        try { j = JSON.stringify(a); } catch { j = ''; }
        return shortenText(j === '{}' ? '' : j, 60);
      }
    }
  }

  function textOutsideElement(container, exclude) {
    let out = '';
    try {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const t = n.nodeValue;
        if (!t || !t.trim()) continue;
        if (exclude && exclude.contains(n)) continue;
        const pe = n.parentElement;
        if (pe && pe.closest && pe.closest('[' + UI_ATTR + '], .pcb-tool-badge, script, style')) continue;
        out += (out ? ' ' : '') + t.trim();
        if (out.length > 120) break;
      }
    } catch { /* ignore */ }
    return out.replace(/\s+/g, ' ').trim();
  }

  function findCodeWrapper(pre, msg) {
    let cur = null;
    try {
      const known = pre.closest('.ds-markdown-code-block, .md-code-block');
      if (known && msg.contains(known) && known.querySelectorAll('pre').length === 1) cur = known;
    } catch { /* ignore */ }
    if (!cur) cur = pre;

    /* На живом сайте у блока кода может быть ещё внешняя оболочка (шапка +
       тело). Поднимаемся, пока родитель не содержит ничего, кроме этого
       блока и короткой шапки/кнопок. */
    let p = cur.parentElement;
    while (p && p !== msg && p.querySelectorAll('pre').length === 1) {
      let hasOtherBlocks = false;
      for (const ch of Array.from(p.children)) {
        if (ch === cur) continue;
        if (ch.matches && ch.matches('[' + UI_ATTR + ']')) continue;
        if (ch.matches && ch.matches('p, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, pre')) { hasOtherBlocks = true; break; }
        if (ch.querySelector && ch.querySelector('p, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, pre')) { hasOtherBlocks = true; break; }
      }
      if (hasOtherBlocks) break;
      if (textOutsideElement(p, cur).length > 80) break;
      cur = p;
      p = p.parentElement;
    }
    return cur;
  }

  function syncBadgeState(wrapper, badge) {
    const expanded = wrapper.getAttribute('data-pcb-expanded') === '1';
    setElementHidden(wrapper, SRC_HIDDEN_ATTR, !expanded);
    if (badge.classList.contains('pcb-open') !== expanded) badge.classList.toggle('pcb-open', expanded);
    const exp = expanded ? 'true' : 'false';
    if (badge.getAttribute('aria-expanded') !== exp) badge.setAttribute('aria-expanded', exp);
    const tip = badge.getAttribute('data-pcb-tip') || '';
    const wanted = tip + (expanded ? ' · нажми, чтобы скрыть JSON' : ' · нажми, чтобы показать JSON');
    if (badge.getAttribute('title') !== wanted) badge.setAttribute('title', wanted);
  }

  function createBadge(wrapper) {
    const badge = document.createElement('div');
    badge.className = 'pcb-tool-badge';
    badge.setAttribute(UI_ATTR, '1');
    badge.setAttribute('role', 'button');
    badge.setAttribute('tabindex', '0');
    const icon = document.createElement('span');
    icon.className = 'pcb-tool-icon';
    icon.style.display = 'inline-flex';
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l6 6-6 6"/><path d="M12 18h8"/></svg>';
    const name = document.createElement('span');
    name.className = 'pcb-tool-name';
    const sum = document.createElement('span');
    sum.className = 'pcb-tool-args';
    badge.append(icon, name, sum);

    const toggle = (ev) => {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      if (!wrapper || !wrapper.isConnected) return;
      if (wrapper.getAttribute('data-pcb-expanded') === '1') wrapper.removeAttribute('data-pcb-expanded');
      else wrapper.setAttribute('data-pcb-expanded', '1');
      syncBadgeState(wrapper, badge);
    };
    badge.addEventListener('click', toggle);
    badge.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') toggle(ev);
    });
    return badge;
  }

  function updateBadge(badge, parsed) {
    const nameEl = badge.querySelector('.pcb-tool-name');
    const sumEl = badge.querySelector('.pcb-tool-args');
    const summary = summarizeArgs(parsed.tool, parsed.args);
    if (nameEl && nameEl.textContent !== parsed.tool) nameEl.textContent = parsed.tool;
    if (sumEl) {
      if (sumEl.textContent !== summary) sumEl.textContent = summary;
      const disp = summary ? '' : 'none';
      if (sumEl.style.display !== disp) sumEl.style.display = disp;
    }
    const raw = String(parsed.raw || '');
    const rawShort = raw.length > 1600 ? raw.slice(0, 1600) + '…' : raw;
    const tip = parsed.tool + ' ' + rawShort;
    if (badge.getAttribute('data-pcb-tip') !== tip) badge.setAttribute('data-pcb-tip', tip);
  }

  /* ---------- утёкшие теги размышлений ---------- */

  function maskLeakedThink(msg) {
    const fullRe = new RegExp(THINK_LEAK_SRC, 'gi');
    const hasThink = /<\s*\/?\s*think/i.test(msg.textContent || '');
    if (!hasThink) {
      for (const el of Array.from(msg.querySelectorAll('[' + THINK_HIDDEN_ATTR + '="1"]'))) {
        if (el.hasAttribute(UI_ATTR)) el.removeAttribute(UI_ATTR);
        setElementHidden(el, THINK_HIDDEN_ATTR, false);
        el.removeAttribute(THINK_HIDDEN_ATTR);
      }
      return;
    }
    const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !/<\s*\/?\s*think/i.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
        const pe = node.parentElement;
        if (!pe) return NodeFilter.FILTER_REJECT;
        if (pe.closest('pre, code, script, style, [' + UI_ATTR + '], [' + THINK_HIDDEN_ATTR + '], .pcb-tool-badge')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const val = node.nodeValue;
      if (THINK_FULL_RE.test(val)) {
        let target = node.parentElement;
        if (target && target !== msg && target.textContent.trim() === val.trim()) {
          target.setAttribute(UI_ATTR, '1');
          setElementHidden(target, THINK_HIDDEN_ATTR, true);
          continue;
        }
      }
      /* Тег внутри обычной строки: оборачиваем только сам фрагмент. */
      fullRe.lastIndex = 0;
      const ranges = [];
      let m;
      while ((m = fullRe.exec(val))) {
        if (m[0]) ranges.push([m.index, m.index + m[0].length]);
      }
      for (let i = ranges.length - 1; i >= 0; i--) {
        const [start, end] = ranges[i];
        try {
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          const span = document.createElement('span');
          span.setAttribute(UI_ATTR, '1');
          range.surroundContents(span);
          setElementHidden(span, THINK_HIDDEN_ATTR, true);
        } catch { /* ignore */ }
      }
    }
  }

  function reconcileBadges() {
    const dom = PCB.dom;
    if (!dom || typeof dom.detectBlockLang !== 'function' || typeof dom.tryParseToolJson !== 'function' || typeof dom.isToolBlockLang !== 'function') return;
    const messages = getAssistantMessages();

    for (const msg of messages) {
      maskLeakedThink(msg);
      const valid = new Map();
      const pres = Array.from(msg.querySelectorAll('pre'));
      for (const pre of pres) {
        if (pre.closest && pre.closest('[' + UI_ATTR + ']')) continue;
        const codeEl = pre.querySelector('code') || pre;
        const code = String(codeEl.textContent || pre.textContent || '');
        let lang = '';
        try { lang = dom.detectBlockLang(msg, pre, codeEl); } catch { lang = ''; }
        if (!dom.isToolBlockLang(lang) && !isAiSite()) continue;
        let parsed = null;
        try { parsed = dom.tryParseToolJson(code); } catch { parsed = null; }
        if (!parsed || !parsed.ok) continue;
        const wrapper = findCodeWrapper(pre, msg);
        if (!wrapper || !msg.contains(wrapper)) continue;
        valid.set(wrapper, parsed);
      }

      for (const [wrapper, parsed] of valid) {
        let id = wrapper.getAttribute('data-pcb-tool-id');
        if (!id) {
          id = 't' + (++toolSeq) + '_' + Date.now().toString(36);
          wrapper.setAttribute('data-pcb-tool-id', id);
        }
        let badge = null;
        for (const el of msg.querySelectorAll(BADGE_SEL)) {
          if (el.getAttribute('data-pcb-tool-for') === id) { badge = el; break; }
        }
        if (!badge) {
          badge = createBadge(wrapper);
          badge.setAttribute('data-pcb-tool-for', id);
        }
        updateBadge(badge, parsed);
        if (wrapper.parentElement) {
          if (wrapper.nextElementSibling !== badge) wrapper.insertAdjacentElement('afterend', badge);
        } else if (!badge.isConnected) {
          msg.appendChild(badge);
        }
        syncBadgeState(wrapper, badge);
      }

      let dsmlBadgeId = '';
      let dsml = null;
      if (valid.size === 0 && typeof dom.parseDsmlMarkup === 'function') {
        try { dsml = dom.parseDsmlMarkup(msg.textContent || ''); } catch { dsml = null; }
      }
      if (dsml && dsml.present) {
        let did = msg.getAttribute('data-pcb-dsml-id');
        if (!did) {
          did = 'd' + (++toolSeq) + '_' + Date.now().toString(36);
          msg.setAttribute('data-pcb-dsml-id', did);
        }
        dsmlBadgeId = 'dsml:' + did;
        let badge = null;
        for (const el of Array.from(msg.children)) {
          if (el.classList && el.classList.contains('pcb-tool-badge') && el.getAttribute('data-pcb-tool-for') === dsmlBadgeId) { badge = el; break; }
        }
        if (!badge) {
          for (const el of Array.from(msg.querySelectorAll(BADGE_SEL))) el.remove();
          badge = createBadge(null);
          badge.setAttribute('data-pcb-tool-for', dsmlBadgeId);
          msg.insertBefore(badge, msg.firstChild);
        }
        if (dsml.calls.length === 1) {
          updateBadge(badge, dsml.calls[0]);
        } else {
          updateBadge(badge, { tool: 'pc', args: {}, raw: '' });
          const nameEl = badge.querySelector('.pcb-tool-name');
          const sumEl = badge.querySelector('.pcb-tool-args');
          if (nameEl) nameEl.textContent = 'pc';
          if (sumEl) {
            const txt = dsml.calls.length > 1 ? 'несколько вызовов в DSML' : 'неверный формат вызова';
            sumEl.textContent = txt;
            sumEl.style.display = '';
          }
          badge.setAttribute('data-pcb-tip', 'DeepSeek прислал вызов в формате DSML вместо блока pc; расширение попросит повторить его правильно.');
        }
        const tip = badge.getAttribute('data-pcb-tip') || '';
        if (badge.getAttribute('title') !== tip) badge.setAttribute('title', tip);
        if (msg.getAttribute(DSML_HIDDEN_ATTR) !== '1') msg.setAttribute(DSML_HIDDEN_ATTR, '1');
        if (msg.firstElementChild !== badge) msg.insertBefore(badge, msg.firstChild);
      } else if (msg.getAttribute(DSML_HIDDEN_ATTR) === '1') {
        msg.removeAttribute(DSML_HIDDEN_ATTR);
        msg.removeAttribute('data-pcb-dsml-id');
        for (const el of Array.from(msg.querySelectorAll(BADGE_SEL))) {
          if (String(el.getAttribute('data-pcb-tool-for') || '').startsWith('dsml:')) el.remove();
        }
      }

      for (const badge of Array.from(msg.querySelectorAll(BADGE_SEL))) {
        const id = badge.getAttribute('data-pcb-tool-for');
        if (dsmlBadgeId && id === dsmlBadgeId) continue;
        let alive = false;
        for (const wrapper of valid.keys()) {
          if (wrapper.getAttribute('data-pcb-tool-id') === id) { alive = true; break; }
        }
        if (!alive) badge.remove();
      }
      for (const el of Array.from(msg.querySelectorAll('[' + SRC_HIDDEN_ATTR + '], [data-pcb-tool-id]'))) {
        if (valid.has(el)) continue;
        if (el.getAttribute(SRC_HIDDEN_ATTR) === '1') setElementHidden(el, SRC_HIDDEN_ATTR, false);
        else if (el.getAttribute(INLINE_HIDDEN_ATTR) === '1') setElementHidden(el, SRC_HIDDEN_ATTR, false);
        el.removeAttribute('data-pcb-tool-id');
        el.removeAttribute('data-pcb-expanded');
      }
    }
  }

  /* ---------- запуск ---------- */

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function reconcileAll() {
    try { scanServiceMessages(); } catch (e) { try { console.warn('[PC Bridge] mask messages', e); } catch { /* ignore */ } }
    try { reconcileBadges(); } catch (e) { try { console.warn('[PC Bridge] mask badges', e); } catch { /* ignore */ } }
  }

  let scheduled = false;
  function schedule(ms) {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      reconcileAll();
    }, ms == null ? 70 : ms);
  }

  function start() {
    if (!document.body) return;
    injectStyles();
    reconcileAll();
    try {
      const mo = new MutationObserver(() => schedule(70));
      mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    } catch { /* ignore */ }
    schedule(120);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  PCB.mask = {
    reconcile: reconcileAll,
    serviceKindOfText,
  };
})();
