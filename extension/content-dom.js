'use strict';

/* PC Bridge — работа с DOM DeepSeek: композер, отправка, разбор ответов, вложения */

(() => {
  const PCB = (window.__pcBridge = window.__pcBridge || {});
  if (PCB.domLoaded) return;
  PCB.domLoaded = true;

  const ASSISTANT_SEL = '.ds-assistant-message-main-content';
  /* Google AI Mode: ответ — div.Zkbeff, его видимое содержимое — .mZJni[jsname="KFl8ub"] внутри .pWvJNd. */
  const AI_TURN_SEL = 'div.CKgc1d';
  const AI_ANSWER_SEL = 'div.Zkbeff';
  const AI_ANSWER_CONTENT_SEL = 'div.mZJni[jsname="KFl8ub"]';
  const AI_ANSWER_WRAP_SEL = 'div.pWvJNd';
  const NON_SEND_RE = /(attach|upload|file|paperclip|прикреп|файл|скрепк|voice|mic|микрофон|audio|голос|search|поиск|deep\s*think|reason|think|research|инструмент|tools?|web)/i;

  function isAiSite() {
    return !!(PCB.site && PCB.site.isGoogleAi && PCB.site.isGoogleAi());
  }

  function chatName() {
    return typeof PCB.chatName === 'function' ? PCB.chatName() : 'DeepSeek';
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  }

  function notInPanel(el) {
    const host = PCB.host;
    return !host || !host.contains(el);
  }

  function findComposer() {
    if (!document.documentElement) return null;

    if (isAiSite()) {
      const candidates = Array.from(document.querySelectorAll('textarea'))
        .filter((el) => notInPanel(el) && isVisible(el) && !el.disabled && !el.readOnly);
      const ai = candidates.filter((el) => {
        const ph = (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || '');
        return el.classList.contains('ITIRGe') || /Задайте вопрос|Ask anything|Ask a question|Ask follow-up/i.test(ph);
      });
      if (ai.length) return ai[ai.length - 1];
      if (candidates.length) {
        let best = candidates[0];
        let bestArea = 0;
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          const area = r.width * r.height;
          if (area > bestArea) { bestArea = area; best = el; }
        }
        return best;
      }
    }

    const primary = Array.from(document.querySelectorAll('textarea[name="search"]'))
      .filter((el) => notInPanel(el) && isVisible(el));
    if (primary.length) return primary[primary.length - 1];

    const areas = Array.from(document.querySelectorAll('textarea'))
      .filter((el) => notInPanel(el) && isVisible(el) && !el.disabled && !el.readOnly);
    if (areas.length) {
      let best = null;
      let bestScore = -1;
      for (const el of areas) {
        const ph = (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || '');
        let score = 0;
        if (/DeepSeek|Сообщение|Message|Спроси|Ask|Чат|Chat/i.test(ph)) score += 5;
        const r = el.getBoundingClientRect();
        if (r.width >= 240) score += 2;
        if (r.bottom >= innerHeight * 0.5) score += 1;
        if (score > bestScore) { bestScore = score; best = el; }
      }
      if (best) return best;
    }

    const editables = Array.from(document.querySelectorAll('[contenteditable="true"], [role="textbox"]'))
      .filter((el) => notInPanel(el) && isVisible(el));
    if (editables.length) return editables[editables.length - 1];

    return null;
  }

  function getComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value || '';
    return el.innerText || el.textContent || '';
  }

  function setComposerText(el, text) {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, text); else el.value = text;
      if (isAiSite() && typeof InputEvent === 'function') {
        try {
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        } catch {
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      } else {
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
    document.execCommand('insertText', false, text);
  }

  function composerStillHas(el, text) {
    if (!el) return false;
    const cur = String(getComposerText(el) || '').trim();
    const wanted = String(text || '').trim();
    if (!cur) return false;
    return cur === wanted;
  }

  function collectButtons(root) {
    return Array.from(root.querySelectorAll('button, [role="button"]'))
      .filter((b) => notInPanel(b) && isVisible(b));
  }

  function getComposerContainer(composerEl, minButtons) {
    let node = composerEl;
    let fallback = null;
    for (let depth = 0; depth < 10 && node && node !== document.body && node !== document.documentElement; depth++) {
      node = node.parentElement;
      if (!node) break;
      const btns = collectButtons(node);
      if (btns.length >= minButtons) return node;
      if (btns.length >= 1 && !fallback) fallback = node;
    }
    return fallback;
  }

  function labelOfButton(b) {
    return ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || '')).trim();
  }

  function findSendButton(composerEl) {
    if (!composerEl) return null;
    const container = getComposerContainer(composerEl, 2) || getComposerContainer(composerEl, 1);
    if (!container) return null;
    const all = collectButtons(container);
    const enabled = all.filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
    const pool = enabled.length ? enabled : all;
    if (!pool.length) return null;

    const labeled = pool.find((b) => /отправ|send|submit/i.test(labelOfButton(b)) && !NON_SEND_RE.test(labelOfButton(b)));
    if (labeled) return labeled;

    const candidates = pool.filter((b) => !NON_SEND_RE.test(labelOfButton(b)));
    if (!candidates.length) return null;

    let best = candidates[0];
    let bestRect = best.getBoundingClientRect();
    for (let i = 1; i < candidates.length; i++) {
      const b = candidates[i];
      const r = b.getBoundingClientRect();
      if (r.right > bestRect.right + 4 || (Math.abs(r.right - bestRect.right) <= 4 && r.bottom >= bestRect.bottom)) {
        best = b;
        bestRect = r;
      }
    }
    return best;
  }

  function dispatchEnter(el) {
    const init = {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
      bubbles: true, cancelable: true, composed: true, view: window,
    };
    el.dispatchEvent(new KeyboardEvent('keydown', init));
    el.dispatchEvent(new KeyboardEvent('keypress', init));
    el.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  async function internalSend(text) {
    const st = PCB.state;
    const sleep = PCB.sleep;
    const el = findComposer();
    const ai = isAiSite();
    if (!el) return { ok: false, error: 'Не найдено поле ввода сообщения ' + chatName() + '.' };

    st.internalSending = true;
    try {
      el.focus();
      setComposerText(el, text);
      await sleep(ai ? 140 : 90);

      const cur = findComposer() || el;
      cur.focus();
      dispatchEnter(cur);
      await sleep(ai ? 650 : 380);

      let after = findComposer();
      if (composerStillHas(after, text)) {
        const btn = findSendButton(after || cur);
        if (btn) {
          btn.click();
          await sleep(ai ? 900 : 520);
        }
      }

      after = findComposer();
      if (ai && composerStillHas(after, text)) {
        await sleep(900);
        after = findComposer();
      }
      if (composerStillHas(after, text)) {
        return { ok: false, error: 'Не удалось отправить сообщение в чат ' + chatName() + ' (поле ввода не очистилось).' };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'Ошибка отправки сообщения: ' + String((e && e.message) || e) };
    } finally {
      st.internalSending = false;
    }
  }

  /* ---------- чтение ответов DeepSeek ---------- */

  /* Блоки рассуждений DeepSeek («Думал N секунд», thinking/reasoning) не являются
     ответом: их нельзя учитывать при определении финального ответа и при поиске pc-блока. */
  const THINK_SEL = [
    '.ds-think-content',
    '[class*="think-content" i]',
    '[class*="thinking" i]',
    '[class*="reasoning" i]',
    '[class*="reason-content" i]',
    '[class*="thought" i]',
    '[data-role="thinking"]',
    '[data-role="reasoning"]',
    '[data-testid*="think" i]',
    '[data-testid*="reason" i]',
    '[aria-label*="Думал"]',
    '[aria-label*="Thinking"]',
    '[aria-label*="Reasoning"]',
  ].join(',');

  function getAssistantNodes() {
    if (isAiSite()) {
      let nodes = Array.from(document.querySelectorAll(AI_ANSWER_SEL)).filter(notInPanel);
      if (!nodes.length) nodes = Array.from(document.querySelectorAll(AI_ANSWER_WRAP_SEL)).filter(notInPanel);
      if (!nodes.length) nodes = Array.from(document.querySelectorAll(AI_ANSWER_CONTENT_SEL)).filter(notInPanel);
      return nodes;
    }
    return Array.from(document.querySelectorAll(ASSISTANT_SEL)).filter(notInPanel);
  }

  /* Внутри div.Zkbeff ответ лежит в .mZJni[jsname="KFl8ub"] (обёртка .pWvJNd). */
  function findAiAnswerContent(el) {
    if (!el) return null;
    try {
      if (el.matches && el.matches(AI_ANSWER_CONTENT_SEL)) return el;
      return el.querySelector(AI_ANSWER_CONTENT_SEL) || el.querySelector(AI_ANSWER_WRAP_SEL) || el;
    } catch {
      return el;
    }
  }

  function cloneAnswerRoot(el) {
    if (!el) return null;
    if (isAiSite()) {
      const content = findAiAnswerContent(el) || el;
      const clone = content.cloneNode(true);
      try {
        Array.from(clone.querySelectorAll([
          'h2.iMqumd', 'h3.iMqumd', '.iMqumd',
          'button', '.DBd2Wb', 'script', 'style', 'noscript', 'template',
          '[data-pcb-ui]', '.pcb-tool-badge',
        ].join(', '))).forEach((n) => n.remove());
      } catch { /* ignore */ }
      return clone;
    }
    const clone = el.cloneNode(true);
    try {
      Array.from(clone.querySelectorAll(THINK_SEL + ', [data-pcb-ui]')).forEach((n) => n.remove());
    } catch { /* ignore */ }
    return clone;
  }

  /* Текст из отдельного (не в документе) клона: innerText там не расставляет
     переносы между блоками, поэтому собираем текст обходом DOM. */
  const AI_BLOCK_TAGS = new Set([
    'DIV', 'P', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'SECTION', 'ARTICLE',
    'HEADER', 'FOOTER', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD',
  ]);

  function aiTextFromDom(root) {
    let out = '';
    const newline = () => { if (out && !/\n$/.test(out)) out += '\n'; };
    const walk = (node, inCell) => {
      if (!node) return;
      if (node.nodeType === 3) { out += node.nodeValue || ''; return; }
      if (node.nodeType !== 1) return;
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'BR') { out += '\n'; return; }
      if (tag === 'PRE') {
        const code = node.querySelector ? (node.querySelector('code') || node) : node;
        const txt = String(code.textContent || '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
        newline();
        out += txt;
        if (txt && !/\n$/.test(txt)) out += '\n';
        return;
      }
      if (tag === 'TD' || tag === 'TH') {
        for (const ch of Array.from(node.childNodes)) walk(ch, true);
        out += '\t';
        return;
      }
      if (tag === 'TR') {
        for (const ch of Array.from(node.childNodes)) walk(ch, false);
        out += '\n';
        return;
      }
      const block = AI_BLOCK_TAGS.has(tag);
      if (block) {
        if (inCell) { if (out && !/[ \t\n]$/.test(out)) out += ' '; } else newline();
      }
      for (const ch of Array.from(node.childNodes)) walk(ch, inCell);
      if (block) {
        if (inCell) { if (out && !/[ \t\n]$/.test(out)) out += ' '; } else newline();
      }
    };
    walk(root, false);
    let t = String(out || '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
    t = t.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n');
    return t.trim();
  }

  /* Модель иногда выводит теги размышлений как обычный текст (не в блоке
     рассуждений DeepSeek). Для парсера такой текст — не часть ответа. */
  function stripLeakedThink(text) {
    let t = String(text || '');
    t = t.replace(/<\s*think(?:ing)?\s*>[\s\S]*?<\s*\/\s*think(?:ing)?\s*>/gi, ' ');
    t = t.replace(/<\s*\/?\s*think(?:ing)?\b[^>]*>/gi, ' ');
    return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function answerTextFromRoot(root) {
    if (!root) return '';
    if (isAiSite()) return stripLeakedThink(aiTextFromDom(root));
    return stripLeakedThink(String(root.innerText || root.textContent || ''));
  }

  function getAnswerText(el) {
    return answerTextFromRoot(cloneAnswerRoot(el));
  }

  function snapshotAssistant() {
    const nodes = getAssistantNodes();
    const last = nodes[nodes.length - 1] || null;
    return {
      nodes: new Set(nodes),
      count: nodes.length,
      lastText: last ? getAnswerText(last) : '',
    };
  }

  function findNewReplyNode(before) {
    const nodes = getAssistantNodes();
    if (!nodes.length) return null;
    const last = nodes[nodes.length - 1];
    const text = getAnswerText(last);
    if (!before.nodes.has(last)) return last;
    if (nodes.length > before.count && text !== before.lastText) return last;
    if (text !== before.lastText) return last;
    return null;
  }

  function isGenerating() {
    const composer = findComposer();
    if (!composer) return false;
    const container = getComposerContainer(composer, 1) || composer.parentElement;
    if (!container) return false;
    return collectButtons(container).some((b) => /(stop|стоп|останов|прервать)/i.test(labelOfButton(b)));
  }

  function tryParseToolJson(code) {
    const raw = String(code || '').trim();
    if (!raw) return { ok: false, error: 'Пустой блок pc.' };
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      return { ok: false, error: 'JSON в блоке pc не разобран (' + e.message + '). Нужен ровно один JSON-объект вида {"tool":"...","args":{...}}.' };
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, error: 'В блоке pc должен быть JSON-объект вида {"tool":"...","args":{...}}.' };
    }
    if (typeof obj.tool !== 'string' || PCB.TOOL_NAMES.indexOf(obj.tool) === -1) {
      return { ok: false, error: 'Неизвестный инструмент: ' + JSON.stringify(obj.tool) + '. Доступные: ' + PCB.TOOL_NAMES.join(', ') + '.' };
    }
    let args = obj.args;
    if (args === undefined || args === null) args = {};
    if (typeof args !== 'object' || Array.isArray(args)) {
      return { ok: false, error: 'Поле args должно быть JSON-объектом.' };
    }
    return { ok: true, tool: obj.tool, args, raw };
  }

  const UNKNOWN_TOOL_LANGS = new Set(['', 'text', 'txt', 'plaintext', 'plain']);

  function isToolBlockLang(lang) {
    return lang === 'pc' || lang === 'json' || lang === 'jsonc' || UNKNOWN_TOOL_LANGS.has(lang);
  }

  function normalizeCodeLang(infoText, blockEl, preEl, codeEl) {
    const raw = String(infoText || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const els = [blockEl, preEl, codeEl].filter(Boolean);
    const classes = els.map((n) => String(n.getAttribute('class') || '')).join(' ');
    const cm = /(?:^|\s)(?:language|lang)-([a-z0-9_+#-]+)/i.exec(classes);
    if (cm) return cm[1].toLowerCase();
    const dataVals = els
      .map((n) => String(n.getAttribute('data-lang') || n.getAttribute('data-language') || '').trim().toLowerCase())
      .filter(Boolean);
    if (dataVals.length) return dataVals[0].replace(/^(language|lang)-?/, '');
    if (!raw) return '';
    /* В шапке блока могут оказаться подписи кнопок «Копировать»/«Скачать» (в т.ч. без пробелов). */
    if (/^pc(?=$|[^a-z0-9_+#-])/i.test(raw) || /^pc(?:copy|download|копир|скач)/i.test(raw) || /\bpc\b/i.test(raw)) return 'pc';
    /* Убираем подписи кнопок, чтобы не принять «Копировать» за язык блока. */
    const cleaned = raw.replace(/(?:скопировать|копировать|поделиться|скачать|copy|download|share|edit|редактировать|обернуть|wrap)/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    const m = /^[^a-z0-9_+#-]*([a-z0-9_+#-]+)/i.exec(cleaned);
    if (!m) return '';
    const token = m[1].toLowerCase();
    return token.length <= 24 ? token : '';
  }

  function cleanHeaderText(s) {
    return String(s || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function looksLikeCodeHeader(s) {
    if (!s || s.length > 100) return false;
    if (/(copy|download|share|edit|wrap|копир|скач|подел|редакт|оберн)/i.test(s)) return true;
    if (/^[a-z0-9_+#.-]{1,20}$/i.test(s)) return true;
    return false;
  }

  function textOutsidePre(container, pre) {
    let out = '';
    try {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const t = n.nodeValue;
        if (!t || !t.trim()) continue;
        if (pre.contains(n)) continue;
        const pe = n.parentElement;
        if (pe && pe.closest && pe.closest('[data-pcb-ui]')) continue;
        out += (out ? ' ' : '') + t.trim();
        if (out.length > 400) break;
      }
    } catch { /* ignore */ }
    return out.replace(/\s+/g, ' ').trim();
  }

  function findHeaderText(root, pre) {
    let anc = pre.parentElement;
    let steps = 0;
    while (anc && anc !== root && steps < 8) {
      if (anc.querySelectorAll('pre').length > 1) break;
      const info = anc.querySelector('.md-code-block-infostring, [class*="infostring" i], [class*="info-string" i], [class*="code-info" i]');
      if (info && !info.contains(pre) && !pre.contains(info)) {
        const t = cleanHeaderText(info.textContent);
        if (t) return t;
      }
      const outside = cleanHeaderText(textOutsidePre(anc, pre));
      if (outside) {
        if (looksLikeCodeHeader(outside)) return outside;
        if (outside.length > 8) break;
      }
      anc = anc.parentElement;
      steps++;
    }
    return '';
  }

  function attrCandidates(root, pre, codeEl) {
    const els = [];
    if (pre) els.push(pre);
    if (codeEl && codeEl !== pre) els.push(codeEl);
    try {
      const legacy = pre.closest ? pre.closest('.md-code-block') : null;
      if (legacy) els.push(legacy);
    } catch { /* ignore */ }
    let n = pre.parentElement;
    for (let i = 0; i < 2 && n && n !== root; i++, n = n.parentElement) {
      if (n.querySelectorAll('pre').length === 1) els.push(n);
    }
    return els;
  }

  function detectBlockLang(root, pre, codeEl) {
    const cands = attrCandidates(root, pre, codeEl);
    for (const el of cands) {
      const l = normalizeCodeLang('', el, null, null);
      if (l) return l;
    }
    const header = findHeaderText(root, pre);
    if (header) {
      const l = normalizeCodeLang(header, cands[0], null, null);
      if (l) return l;
    }
    return '';
  }

  function extractBlocks(root) {
    if (!root) return [];
    const out = [];
    const pres = Array.from(root.querySelectorAll('pre'));
    for (const pre of pres) {
      const codeEl = pre.querySelector('code') || pre;
      const lang = detectBlockLang(root, pre, codeEl);
      out.push({ lang, code: String(codeEl.textContent || pre.textContent || '') });
    }
    if (!pres.length) {
      /* Старая разметка без <pre> (на всякий случай). */
      for (const b of Array.from(root.querySelectorAll('.md-code-block'))) {
        const info = b.querySelector('.md-code-block-infostring, [class*="infostring" i], [class*="info-string" i]');
        const lang = normalizeCodeLang(info ? info.textContent : '', b, null, null);
        const codeEl = b.querySelector('code') || b;
        out.push({ lang, code: String(codeEl.textContent || '') });
      }
    }
    return out;
  }

  function describeStructure(root, blocks) {
    const pres = Array.from(root.querySelectorAll('pre'));
    if (!pres.length && !blocks.length) return '';
    const chainOf = (pre) => {
      const parts = [];
      let n = pre;
      for (let d = 0; d < 4 && n && n !== root; d++, n = n.parentElement) {
        const cls = String(n.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.');
        parts.push(n.tagName.toLowerCase() + (cls ? '.' + cls : ''));
      }
      return parts.join('<');
    };
    const shown = pres.slice(0, 3).map(chainOf).join(' | ');
    return 'pre=' + pres.length + ', blocks=' + blocks.length + (shown ? '; ' + shown.slice(0, 400) : '');
  }

  function scanToolJsonInText(raw) {
    const found = [];
    const re = /\{\s*"tool"\s*:/g;
    let m;
    while ((m = re.exec(raw))) {
      const start = m.index;
      let depth = 0;
      let inStr = false;
      let esc = false;
      let end = -1;
      for (let i = start; i < raw.length; i++) {
        const ch = raw[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end === -1) continue;
      const p = tryParseToolJson(raw.slice(start, end + 1));
      if (p.ok) found.push(p);
    }
    return found;
  }

  /* Иногда модель вместо блока pc присылает вызов служебными токенами DSML
     (например, <|DSML|tool_calls><|DSML|invoke name="pc"> ... JSON ...).
     Это не штатный формат, но если внутри есть ровно один валидный JSON
     инструмента — выполняем его, иначе просим модель повторить блоком pc. */
  const DSML_MARKER_RE = /<\s*[^>\n]{0,40}DSML[^>\n]{0,40}>/i;

  function parseDsmlMarkup(text) {
    const raw = String(text || '');
    const present = DSML_MARKER_RE.test(raw);
    if (!present) return { present: false, calls: [], raw };
    return { present: true, calls: scanToolJsonInText(raw), raw };
  }

  function parseReply(el, text, answerRoot) {
    const root = answerRoot || cloneAnswerRoot(el);
    const blocks = extractBlocks(root);
    const blockLangs = blocks.map((b) => b.lang || '?');
    const meta = {
      blockLangs,
      blockCount: blocks.length,
      structure: describeStructure(root, blocks),
    };

    const pcBlocks = blocks.filter((b) => b.lang === 'pc');
    if (pcBlocks.length === 1) {
      const p = tryParseToolJson(pcBlocks[0].code);
      return p.ok
        ? { kind: 'tool', tool: p.tool, args: p.args, raw: p.raw, ...meta }
        : { kind: 'invalid', error: p.error, ...meta };
    }
    if (pcBlocks.length > 1) {
      const parsed = pcBlocks.map((b) => tryParseToolJson(b.code));
      const valid = parsed.filter((p) => p.ok);
      if (valid.length === 1) return { kind: 'tool', tool: valid[0].tool, args: valid[0].args, raw: valid[0].raw, ...meta };
      return { kind: 'invalid', error: 'В ответе несколько блоков ```pc. Нужен ровно один вызов инструмента за ответ.', ...meta };
    }

    /* Если язык блока не распознан (новая разметка/нет шапки), но внутри валидный JSON вызова — выполняем. */
    const toolLike = [];
    for (const b of blocks) {
      if (b.lang === 'pc') continue;
      /* В Google AI Mode подпись языка у блока кода может отличаться от pc
         (или отсутствовать), поэтому проверяем JSON вызова в любом блоке. */
      if (!isAiSite() && !isToolBlockLang(b.lang)) continue;
      const p = tryParseToolJson(b.code);
      if (p.ok) toolLike.push(p);
    }
    if (toolLike.length === 1) return { kind: 'tool', tool: toolLike[0].tool, args: toolLike[0].args, raw: toolLike[0].raw, ...meta };
    if (toolLike.length > 1) {
      return { kind: 'invalid', error: 'В ответе несколько блоков с вызовом инструмента. Нужен ровно один вызов за ответ.', ...meta };
    }

    const raw = stripLeakedThink(String(text || ''));
    const re = /```[ \t]*pc[ \t]*\r?\n([\s\S]*?)```/gi;
    const fenced = [];
    let m;
    while ((m = re.exec(raw))) fenced.push(m[1]);
    if (fenced.length === 1) {
      const p = tryParseToolJson(fenced[0]);
      return p.ok
        ? { kind: 'tool', tool: p.tool, args: p.args, raw: p.raw, ...meta }
        : { kind: 'invalid', error: p.error, ...meta };
    }
    if (fenced.length > 1) {
      return { kind: 'invalid', error: 'В ответе несколько блоков pc. Нужен ровно один вызов инструмента за ответ.', ...meta };
    }

    /* Последний предохранитель: если блоков кода в DOM не нашли вовсе, ищем JSON вызова в тексте ответа. */
    if (!blocks.length) {
      const scanned = scanToolJsonInText(raw);
      if (scanned.length === 1) return { kind: 'tool', tool: scanned[0].tool, args: scanned[0].args, raw: scanned[0].raw, ...meta };
      if (scanned.length > 1) {
        return { kind: 'invalid', error: 'В ответе несколько вызовов инструмента. Нужен ровно один вызов за ответ.', ...meta };
      }
    }

    const dsml = parseDsmlMarkup(raw);
    if (dsml.present) {
      if (dsml.calls.length === 1) {
        return { kind: 'tool', tool: dsml.calls[0].tool, args: dsml.calls[0].args, raw: dsml.calls[0].raw, ...meta };
      }
      if (dsml.calls.length > 1) {
        return { kind: 'invalid', error: 'В ответе несколько вызовов инструмента в формате DSML. Нужен ровно один вызов за ответ.', ...meta };
      }
      return { kind: 'invalid', error: 'Вызов инструмента пришёл в служебном формате DSML вместо блока pc. Нужен ровно один fenced-блок с языком pc и JSON вида {"tool":"...","args":{...}} — без DSML, XML и других тегов.', ...meta };
    }

    if (/```[ \t]*pc\b/i.test(raw)) return { kind: 'pending_fence', ...meta };
    return { kind: 'final', ...meta };
  }

  function analyzeReply(el) {
    const root = cloneAnswerRoot(el);
    const text = answerTextFromRoot(root);
    return { text, parsed: parseReply(el, text, root) };
  }

  /* ---------- вложение скриншотов ---------- */

  /* В Google AI Mode нет видимого input[type=file] (он появляется только после
     выбора загрузки изображения в меню «+»). Зато композер понимает вставку
     картинки из буфера обмена, поэтому подставляем файл синтетическим
     событием paste с DataTransfer — так же, как при ручном Ctrl+V. */
  async function attachAiScreenshot(file, name) {
    const composer = findComposer();
    if (!composer) return { ok: false, message: 'Скриншот не прикреплён: не найдено поле ввода Google AI Mode.' };
    const dt = new DataTransfer();
    dt.items.add(file);
    let ev = null;
    try {
      ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    } catch { ev = null; }
    if (!ev || !ev.clipboardData) {
      try {
        ev = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'clipboardData', { value: dt });
      } catch { ev = null; }
    }
    if (!ev) return { ok: false, message: 'Скриншот не прикреплён: браузер не дал создать событие вставки.' };

    try { composer.focus(); } catch { /* ignore */ }
    composer.dispatchEvent(ev);
    await PCB.sleep(1500);

    /* Проверяем, что в области композера появилось вложение: миниатюра
       (blob:/data:image) или кнопка удаления вложения. */
    let host = null;
    try {
      host = composer.closest('div.UAbVe') || composer.closest('form');
      if (!host) {
        let n = composer.parentElement;
        for (let i = 0; i < 5 && n; i++, n = n.parentElement) {
          if (n.querySelector && n.querySelector('img[src^="blob:"], img[src^="data:image"], [style*="blob:"]')) { host = n; break; }
        }
      }
    } catch { host = null; }
    let attached = false;
    if (host) {
      try {
        attached = !!host.querySelector('img[src^="blob:"], img[src^="data:image"], [style*="blob:"]');
        if (!attached) {
          const nodes = Array.from(host.querySelectorAll('button, [role="button"], [aria-label]'));
          attached = nodes.some((b) => {
            if (PCB.host && PCB.host.contains(b)) return false;
            return /(удал|убрать|remove|delete|вложен|attachment|изображен|image)/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('data-tooltip') || ''));
          });
        }
      } catch { attached = false; }
    }
    if (!attached) {
      return { ok: false, message: 'Скриншот не прикреплён: Google AI Mode не показал вложение после вставки из буфера.' };
    }
    return { ok: true, message: 'Скриншот вставлен в поле ввода Google AI Mode: ' + name };
  }

  async function attachScreenshot(name) {
    try {
      const r = await PCB.bridgeApi('GET', '/api/image?name=' + encodeURIComponent(name));
      if (!r.data || !r.data.ok || !r.data.data_base64) {
        return { ok: false, message: 'Скриншот не прикреплён: изображение недоступно (' + ((r.data && r.data.error) || ('HTTP ' + r.httpStatus)) + ').' };
      }
      const mime = r.data.mime || 'image/png';
      const bin = atob(r.data.data_base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], name, { type: mime });

      if (isAiSite()) {
        const ai = await attachAiScreenshot(file, name);
        if (ai.ok) return ai;
        const aiInputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(notInPanel);
        if (!aiInputs.length) return ai;
      }

      const inputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(notInPanel);
      let input = inputs.find((el) => /image|png|jpe?g|webp/i.test(el.getAttribute('accept') || '') && !el.disabled);
      if (!input) input = inputs.find((el) => !el.disabled) || inputs[0] || null;
      if (!input) return { ok: false, message: 'Скриншот не прикреплён: в чате не найдено поле загрузки файлов.' };

      const dt = new DataTransfer();
      dt.items.add(file);
      let assigned = false;
      try {
        input.files = dt.files;
        assigned = !!(input.files && input.files.length === 1);
      } catch { assigned = false; }
      if (!assigned) {
        try {
          Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
          assigned = !!(input.files && input.files.length === 1);
        } catch { assigned = false; }
      }
      if (!assigned) return { ok: false, message: 'Скриншот не прикреплён: браузер не дал подставить файл в поле загрузки.' };

      input.dispatchEvent(new Event('change', { bubbles: true }));
      await PCB.sleep(1500);
      return { ok: true, message: 'Скриншот прикреплён к сообщению: ' + name };
    } catch (e) {
      return { ok: false, message: 'Скриншот не прикреплён: ' + String((e && e.message) || e) };
    }
  }

  /* ---------- тексты протокола ---------- */

  const PROTOCOL_MARKER_RE = /PC-BRIDGE\s*[—–-]\s*локальный агент/;
  const PROTOCOL_MARKER = '[PC-BRIDGE — локальный агент]';
  const PROTOCOL_VERSION_LINE = 'Версия протокола PC Bridge: 5';

  function defaultProtocolBodyTemplate() {
    return [
    'Ты подключён к моему Windows-ПК через локальный мост PC Bridge и можешь выполнять действия на компьютере с помощью инструментов.',
    '',
    'Как работать:',
    '- Думай по шагам: при необходимости сначала осмотрись (list_dir, read_file, search_text, find_files), затем действуй.',
    '- Не выдумывай факты и результаты: проверяй их инструментами. Не пиши, что действие выполнено, пока не пришёл успешный результат.',
    '- Если задача сложная — разбей её на шаги и выполняй по одному вызову за раз.',
    '',
    'Как вызывать инструменты:',
    '1. Чтобы вызвать инструмент, ответь РОВНО ОДНИМ fenced-блоком с языком pc и JSON внутри — без текста до и после блока:',
    '```pc',
    '{"tool":"имя_инструмента","args":{...}}',
    '```',
    '2. В одном ответе — не больше одного вызова. Не выдумывай результаты: результат инструмента придёт следующим сообщением в виде [PC-BRIDGE RESULT #N] ... [/PC-BRIDGE RESULT] (это служебное сообщение, пользователь его не видит).',
    '3. После результата либо вызови следующий инструмент таким же блоком pc, либо, если работа выполнена или нужен ответ пользователю, напиши обычный финальный ответ БЕЗ блока pc.',
    '4. Если инструмент вернул ошибку — прочитай её, исправь вызов или сообщи пользователю. Не повторяй одно и то же действие без изменений.',
    '5. Пиши на языке пользователя (обычно русский). Будь краток в пояснениях; между шагами можно вообще без текста.',
    '6. Не показывай пользователю JSON вызова и не оборачивай вызов в другие блоки кода, кроме одного блока pc.',
    '7. Вызов инструмента возможен ТОЛЬКО через fenced-блок pc, как в правиле 1. Никогда не используй внутренние служебные форматы и токены (DSML, <|...|>, invoke, parameter, tool_calls, XML/HTML-теги) и не выводи теги  или  в тексте ответа. Если сомневаешься в формате — всё равно ответь ровно одним блоком pc.',
    '',
    'Разрешённые папки: {{allowed_roots}}. Рабочая папка по умолчанию (workspace): {{workspace}} — относительные пути в файловых инструментах и cwd отсчитываются от неё. Абсолютные пути разрешены, если они внутри любой из разрешённых папок{{extra_roots_example}}; выходить за их пределы нельзя.',
    '{{github_line}}',
    'Скриншоты сохраняются в: {{screenshots_dir}}. При вызове screenshot_screen или browser_screenshot изображение по возможности прикрепляется к сообщению с результатом (тогда ты его видишь; в результате будет image_attached: true). Если прикрепление не удалось (image_attached: false) — используй путь к файлу.',
    'Команды run_command выполняются в Windows PowerShell 5.1; не запускай бесконечные и интерактивные команды, при необходимости указывай timeout_ms (максимум 600000).',
    '',
    'Инструменты:',
    '- list_dir {"path":"."} — список файлов и папок.',
    '- read_file {"path":"...","start_line":1,"end_line":250} — прочитать строки файла (до 300 строк / ~7000 символов за вызов; смотри total_lines и next_start_line).',
    '- write_file {"path":"...","content":"..."} — создать или полностью перезаписать файл (родительские папки создаются сами).',
    '- edit_file {"path":"...","old_string":"...","new_string":"...","replace_all":false} — заменить точный фрагмент; old_string должен встречаться один раз, если replace_all не true.',
    '- search_text {"query":"...","path":".","is_regex":false,"case_sensitive":false,"max_results":60} — поиск текста по файлам внутри папки.',
    '- find_files {"pattern":"*.md","path":".","max_results":100} — рекурсивный поиск файлов по маске (*, **, ?); возвращает пути.',
    '- copy_path {"from":"...","to":"...","overwrite":false} — скопировать файл или папку (папка копируется рекурсивно).',
    '- move_path {"from":"...","to":"...","overwrite":false} — переместить или переименовать файл или папку.',
    '- delete_path {"path":"...","recursive":false} — удалить файл или папку (непустую папку — только с recursive: true).',
    '- run_command {"command":"...","cwd":".","timeout_ms":120000} — выполнить команду PowerShell.',
    '- open_app {"file":"notepad.exe","args":[],"cwd":"."} — запустить программу.',
    '- browser_open {"url":"https://..."} — открыть URL в отдельном управляемом Chrome (не в основном браузере пользователя).',
    '- browser_snapshot {} — получить заголовок, текст и интерактивные элементы активной вкладки; элементы получают ref вида e1, e2, ...',
    '- browser_click {"ref":"e1"} — кликнуть по элементу из последнего browser_snapshot.',
    '- browser_fill {"ref":"e3","text":"..."} — ввести текст в поле из последнего browser_snapshot.',
    '- browser_press {"key":"Enter","ref":"e3"} — нажать клавишу на странице или в элементе (ref необязателен).',
    '- browser_tabs {} — список вкладок управляемого Chrome.',
    '- browser_switch_tab {"index":0} — переключиться на вкладку.',
    '- browser_close_tab {"index":0} — закрыть вкладку (без index — активную).',
    '- browser_screenshot {"full_page":false} — скриншот активной вкладки.',
    '- screenshot_screen {"mode":"full"} — скриншот всего экрана Windows.',
    '- github_list_repos {} — список репозиториев GitHub, доступных токену.',
    '- github_repo_info {"repo":"owner/name"} — сведения о репозитории (ветка по умолчанию, права, описание).',
    '- github_list_dir {"repo":"owner/name","path":".","ref":"main"} — файлы и папки в репозитории (ref необязателен; "." — корень).',
    '- github_read_file {"repo":"owner/name","path":"README.md","ref":"main","start_line":1,"end_line":250} — прочитать файл из репозитория (до 300 строк / ~7000 символов за вызов; ref необязателен).',
    '- github_search_code {"repo":"owner/name","query":"..."} — поиск кода в репозитории.',
    '- github_list_commits {"repo":"owner/name","path":"...","ref":"main","limit":20} — последние коммиты (path и ref необязательны).',
    '- github_list_branches {"repo":"owner/name"} — ветки репозитория.',
    '- github_list_issues {"repo":"owner/name","state":"open","limit":20} — issues и pull requests (state: open, closed или all).',
    '- github_get_issue {"repo":"owner/name","number":1} — issue с комментариями.',
    '- github_create_issue {"repo":"owner/name","title":"...","body":"...","labels":[]} — создать issue (может требовать подтверждения).',
    '- github_write_file {"repo":"owner/name","path":"...","content":"...","message":"...","branch":"..."} — создать или обновить файл в репозитории (коммит через GitHub API; branch по умолчанию — основная ветка; может требовать подтверждения).',
    '- github_delete_file {"repo":"owner/name","path":"...","message":"...","branch":"..."} — удалить файл в репозитории (может требовать подтверждения).',
    '- github_create_branch {"repo":"owner/name","branch":"new-branch","from":"main"} — создать ветку от from (по умолчанию от основной ветки; может требовать подтверждения).',
    '- github_create_pull_request {"repo":"owner/name","title":"...","head":"branch","base":"main","body":"...","draft":false} — создать pull request из head в base (base по умолчанию — основная ветка; может требовать подтверждения).',
    '',
    'Важно:',
    '- ref из browser_snapshot действуют до следующего browser_snapshot или перехода на другую страницу.',
    '- Часть действий может требовать подтверждения пользователя (если не включено автоподтверждение). Это относится и к изменениям в GitHub: github_write_file, github_delete_file, github_create_branch, github_create_issue, github_create_pull_request. Если пришла ошибка «Действие отклонено пользователем.» — не повторяй это действие, а предложи другой вариант или спроси пользователя.',
    ].join('\n');
  }

  function promptContext() {
    const health = PCB.state.health || {};
    const ws = health.workspace || 'C:\\PC-Bridge-Workspace';
    const shots = health.screenshots_dir || 'screenshots';
    let roots = Array.isArray(health.allowed_roots) ? health.allowed_roots.filter(Boolean) : [];
    if (!roots.length) roots = [ws];
    const extraRoots = roots.filter((r) => r !== ws);
    const gh = health.github && typeof health.github === 'object' ? health.github : {};
    const ghRepo = typeof gh.selected_repo === 'string' && gh.selected_repo.trim() ? gh.selected_repo.trim() : '';
    const ghLine = gh.configured
      ? 'GitHub: доступ настроен.' + (ghRepo
        ? ' Выбранный в панели репозиторий по умолчанию: ' + ghRepo + '.'
        : ' Репозиторий в панели пока не выбран — в github-инструментах указывай repo явно или попроси пользователя выбрать репозиторий.') + ' В github-инструментах repo необязателен, если репозиторий выбран в панели; его можно указать явно как "owner/name".'
      : 'GitHub: доступ пока не настроен (нет токена). Если пользователь просит работу с GitHub, а инструмент вернёт ошибку про токен — попроси его открыть «Настройки» (⚙) в панели PC Bridge и вставить токен GitHub.';
    return { ws, shots, roots, extraRoots, ghLine };
  }

  /* Подстановки в шаблоне системного промпта: {{workspace}}, {{allowed_roots}},
     {{extra_roots_example}}, {{screenshots_dir}}, {{github_line}}. */
  function renderProtocolTemplate(template) {
    const ctx = promptContext();
    return String(template || '')
      .replace(/\{\{\s*workspace\s*\}\}/g, ctx.ws)
      .replace(/\{\{\s*allowed_roots\s*\}\}/g, ctx.roots.join('; '))
      .replace(/\{\{\s*extra_roots_example\s*\}\}/g, ctx.extraRoots.length ? ' (например, ' + ctx.extraRoots[0] + '\\...)' : '')
      .replace(/\{\{\s*screenshots_dir\s*\}\}/g, ctx.shots)
      .replace(/\{\{\s*github_line\s*\}\}/g, ctx.ghLine);
  }

  function protocolBodyLines() {
    const health = PCB.state.health || {};
    const lines = renderProtocolTemplate(defaultProtocolBodyTemplate()).split('\n');
    const extra = typeof health.system_prompt_extra === 'string' ? health.system_prompt_extra.trim() : '';
    if (extra) {
      lines.push('', 'Дополнительные инструкции пользователя (учитывай их при работе, если они не противоречат правилам выше):', ...extra.split('\n'));
    }
    return lines;
  }

  function currentPromptRev() {
    const health = PCB.state.health || {};
    return typeof health.system_prompt_rev === 'string' ? health.system_prompt_rev.trim() : '';
  }

  function promptEditionLine(rev) {
    return 'Редакция промпта PC Bridge: ' + rev;
  }

  function buildTaskMessage(userText) {
    const rev = currentPromptRev();
    const lines = [
      PROTOCOL_MARKER,
      PROTOCOL_VERSION_LINE,
      ...(rev ? [promptEditionLine(rev)] : []),
      ...protocolBodyLines(),
      '- Не отвечай на это служебное сообщение и не цитируй его. Сразу приступай к задаче пользователя, написанной выше. Если для задачи не нужны инструменты — просто выполни её обычным ответом.',
    ];
    return userText + '\n\n---\n' + lines.join('\n');
  }

  function buildPromptMessage() {
    const rev = currentPromptRev();
    const lines = [
      PROTOCOL_MARKER,
      PROTOCOL_VERSION_LINE,
      ...(rev ? [promptEditionLine(rev)] : []),
      'Это служебное сообщение от расширения PC Bridge. Оно задаёт правила твоей работы с моим Windows-ПК в этом чате.',
      '',
      'Сейчас ничего не выполняй и не вызывай инструменты. Просто ответь коротко: «Готов».',
      'После этого я буду присылать задачи обычными сообщениями без служебных пометок: каждое следующее сообщение пользователя в этом чате — новая задача. Выполняй каждую задачу по правилам ниже; если для задачи не нужны инструменты — просто выполни её обычным ответом.',
      '',
      ...protocolBodyLines(),
    ];
    return lines.join('\n');
  }

  function buildTaskFollowup(userText) {
    /* Приписка «работай по протоколу» больше не нужна: протокол уже в чате,
       а задача выглядит и уходит как обычное сообщение пользователя. */
    return userText;
  }

  function hasProtocolInChat() {
    try {
      const body = document.body;
      if (!body) return false;
      let text;
      if (isAiSite()) {
        /* В AI Mode служебный текст живёт в пузырях пользователя (div.ilZyRc),
           а не в ответах; скрытый h2 «Вы сказали: ...» тоже содержит запрос. */
        const bubbles = Array.from(document.querySelectorAll('div.ilZyRc, div.tbIZh')).filter(notInPanel);
        text = bubbles.map((el) => (el.innerText || '') + '\n' + (el.textContent || '')).join('\n');
        if (!text.trim()) text = (body.innerText || '') + '\n' + (body.textContent || '');
      } else {
        text = (body.innerText || '') + '\n' + (body.textContent || '');
      }
      /* Старый промпт без актуальной версии протокола не считается: иначе новые
         разрешённые папки и инструменты не попадут в инструкцию этого чата. */
      if (!PROTOCOL_MARKER_RE.test(text) || text.indexOf(PROTOCOL_VERSION_LINE) === -1) return false;
      const rev = currentPromptRev();
      if (rev && text.indexOf(promptEditionLine(rev)) === -1) return false;
      return true;
    } catch {
      return false;
    }
  }

  /* Напоминание после результата инструмента. Текст каждый раз разный, чтобы
     не выглядеть шаблонной служебной припиской; смысл один и тот же. */
  const RESULT_REMINDERS = [
    '\n\nПродолжай. Если нужен следующий инструмент — ответь ТОЛЬКО блоком:\n```pc\n{"tool":"...","args":{...}}\n```\nЕсли работа завершена или нужен ответ пользователю — напиши финальный ответ обычным текстом БЕЗ блока pc.',
    '\n\nРезультат выше. Дальше либо следующий вызов инструмента отдельным блоком pc ({"tool":"...","args":{...}}), либо финальный ответ пользователю обычным текстом без блока pc.',
    '\n\nЧто дальше? Нужен ещё инструмент — пришли только блок:\n```pc\n{"tool":"...","args":{...}}\n```\nВсё сделано — напиши ответ пользователю простым текстом, без pc.',
    '\n\nПроверь результат. Если требуется ещё действие — только блок pc с вызовом инструмента. Если задача выполнена — короткий финальный ответ текстом, без блока pc.',
    '\n\nСледующий шаг: вызов инструмента в блоке pc ({"tool":"...","args":{...}}) или финальный ответ пользователю обычным текстом. Ничего лишнего не добавляй.',
    '\n\nТеперь по результату: понадобится ещё инструмент — ответь одним блоком pc с JSON вызова; понадобится ответить пользователю — пиши обычным текстом без блока pc.',
  ];

  function resultReminder(seq) {
    const n = Math.max(0, Math.floor(Number(seq) || 0));
    return RESULT_REMINDERS[n % RESULT_REMINDERS.length];
  }

  function buildResultMessage(seq, payload) {
    let json;
    try {
      json = JSON.stringify(payload);
    } catch (e) {
      json = JSON.stringify({ ok: false, error: 'Не удалось сериализовать результат: ' + String((e && e.message) || e) });
    }
    if (json.length > PCB.MAX_CHAT_RESULT_CHARS) {
      const skeleton = { ok: !!payload.ok, tool: payload.tool || null };
      if (payload.image_attached !== undefined) skeleton.image_attached = payload.image_attached;
      if (payload.error) skeleton.error = payload.error;
      skeleton.truncated = true;
      skeleton.note = 'Результат слишком длинный для сообщения и обрезан; при необходимости запроси меньший фрагмент.';
      const budget = Math.max(1000, PCB.MAX_CHAT_RESULT_CHARS - JSON.stringify(skeleton).length - 300);
      let text;
      if (payload.ok && payload.result && typeof payload.result === 'object') {
        const parts = [];
        for (const k of Object.keys(payload.result)) {
          const v = payload.result[k];
          parts.push(k + ': ' + (typeof v === 'string' ? v : JSON.stringify(v)));
        }
        text = parts.join('\n');
      } else {
        text = json;
      }
      skeleton.result_text = text.slice(0, budget);
      json = JSON.stringify(skeleton);
    }
    return '[PC-BRIDGE RESULT #' + seq + ']\n' + json + '\n[/PC-BRIDGE RESULT]' + resultReminder(seq);
  }

  PCB.dom = {
    isVisible,
    findComposer,
    getComposerText,
    setComposerText,
    findSendButton,
    internalSend,
    getAssistantNodes,
    getAnswerText,
    isGenerating,
    snapshotAssistant,
    findNewReplyNode,
    parseReply,
    analyzeReply,
    attachScreenshot,
    buildTaskMessage,
    buildPromptMessage,
    buildTaskFollowup,
    hasProtocolInChat,
    getDefaultProtocolBodyTemplate: defaultProtocolBodyTemplate,
    renderProtocolTemplate,
    buildResultMessage,
    resultReminder,
    detectBlockLang,
    isToolBlockLang,
    tryParseToolJson,
    parseDsmlMarkup,
    stripLeakedThink,
    scanToolJsonInText,
  };
})();
