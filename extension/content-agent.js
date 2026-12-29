'use strict';

/* PC Bridge — цикл агента, подтверждения, перехват отправки, проверка связи */

(() => {
  const PCB = (window.__pcBridge = window.__pcBridge || {});
  if (PCB.agentLoaded) return;
  PCB.agentLoaded = true;

  const st = PCB.state;
  const dom = PCB.dom;
  const sleep = PCB.sleep;

  function chatName() {
    return typeof PCB.chatName === 'function' ? PCB.chatName() : 'DeepSeek';
  }

  /* ---------- ожидание ответа DeepSeek ---------- */

  async function waitForReplyNode(before, runId) {
    const started = Date.now();
    while (st.runId === runId) {
      const node = dom.findNewReplyNode(before);
      if (node) return node;
      if (Date.now() - started > PCB.REPLY_TIMEOUT_MS) return null;
      await sleep(250);
    }
    return null;
  }

  /* Финальный ответ ждём дольше, чем вызов инструмента: DeepSeek может сделать
     паузу после рассуждений («Думал N секунд») перед тем, как прислать блок pc. */
  const FINAL_STABLE_MS = 4500;
  const TOOL_STABLE_MS = 1000;
  const PENDING_FENCE_STABLE_MS = 20000;
  const GENERATING_GRACE_MS = 15000;
  const THINKING_ONLY_RE = /^(?:(?:Думал[аи]?|Размышлял[аи]?|Thinking|Thought for|Reasoning)\b[^\n]*\n?)+\s*$/i;

  function isThinkingOnly(text) {
    const t = String(text || '').trim();
    return !t || THINKING_ONLY_RE.test(t);
  }

  async function waitForStableReply(initialEl, runId) {
    const started = Date.now();
    let el = initialEl;
    let lastText = null;
    let stableSince = Date.now();
    while (st.runId === runId) {
      if (Date.now() - started > PCB.REPLY_TIMEOUT_MS) return null;

      if (!el || !el.isConnected) {
        const nodes = dom.getAssistantNodes();
        const tail = nodes[nodes.length - 1] || null;
        if (tail && tail !== el) {
          el = tail;
          lastText = null;
          stableSince = Date.now();
        } else {
          await sleep(200);
          continue;
        }
      } else {
        const nodes = dom.getAssistantNodes();
        const tail = nodes[nodes.length - 1] || null;
        if (tail && tail !== el && !el.contains(tail) && !tail.contains(el)) {
          el = tail;
          lastText = null;
          stableSince = Date.now();
        }
      }

      const info = dom.analyzeReply(el);
      const text = info.text;
      const parsed = info.parsed;
      if (text !== lastText) {
        lastText = text;
        stableSince = Date.now();
      }
      const stableFor = Date.now() - stableSince;
      const generating = !!(dom.isGenerating && dom.isGenerating());

      if (parsed.kind === 'tool') {
        if (stableFor >= TOOL_STABLE_MS) return { el, text, parsed };
      } else if (parsed.kind === 'invalid') {
        /* Оборванный JSON в блоке pc может выглядеть некорректным, пока DeepSeek ещё печатает. */
        if (stableFor >= TOOL_STABLE_MS && (!generating || stableFor >= GENERATING_GRACE_MS)) return { el, text, parsed };
      } else if (parsed.kind === 'pending_fence') {
        if (stableFor >= PENDING_FENCE_STABLE_MS) return { el, text, parsed: { kind: 'invalid', error: 'Незакрытый блок ```pc в ответе.', blockLangs: parsed.blockLangs } };
      } else if (stableFor >= FINAL_STABLE_MS && !isThinkingOnly(text) && (!generating || stableFor >= GENERATING_GRACE_MS)) {
        return { el, text, parsed };
      }
      await sleep(200);
    }
    return null;
  }

  async function waitForAssistantIdle(runId, maxWaitMs, stableMs) {
    const limit = maxWaitMs == null ? 25000 : maxWaitMs;
    const stable = stableMs == null ? 800 : stableMs;
    const started = Date.now();
    let lastText = null;
    let stableSince = Date.now();
    while (Date.now() - started < limit) {
      if (runId != null && st.runId !== runId) return false;
      const nodes = dom.getAssistantNodes();
      const last = nodes[nodes.length - 1] || null;
      /* Здесь важен любой меняющийся текст, включая рассуждения: пока DeepSeek */
      /* дописывает прошлый ответ (в т.ч. «Думал…»), новое сообщение отправлять рано. */
      const text = last ? String(last.innerText || '').trim() : '';
      const generating = !!(dom.isGenerating && dom.isGenerating());
      if (text !== lastText) {
        lastText = text;
        stableSince = Date.now();
      }
      if (!generating && Date.now() - stableSince >= stable) return true;
      await sleep(120);
    }
    return false;
  }

  function hasPromptNow() {
    return Date.now() < st.promptOverrideUntil || !!(dom.hasProtocolInChat && dom.hasProtocolInChat());
  }

  /* ---------- выполнение инструмента через мост ---------- */

  async function runToolViaBridge(tool, args, runId) {
    st.phase = 'Отправка инструмента мосту: ' + tool;
    PCB.updateUI();

    let resp;
    try {
      resp = await PCB.bridgeApi('POST', '/api/tool', {
        tool,
        args,
        autoApproveTerminal: st.autoApproveTerminal === true,
        autoApproveBrowser: st.autoApproveBrowser === true,
        autoApproveWrites: st.autoApproveWrites === true,
      });
    } catch (e) {
      return { ok: false, tool, error: 'Ошибка обращения к мосту: ' + String((e && e.message) || e) };
    }
    if (st.runId !== runId) return null;
    if (!resp.data || !resp.data.ok) {
      return { ok: false, tool, error: (resp.data && resp.data.error) || ('Мост вернул HTTP ' + resp.httpStatus) };
    }
    const task = resp.data.task;
    if (!task || !task.id) return { ok: false, tool, error: 'Мост не вернул задачу.' };

    let approvalShown = false;
    const started = Date.now();

    while (st.runId === runId) {
      if (task.status === 'awaiting_approval') {
        if (!approvalShown) {
          approvalShown = true;
          const ap = task.approval || { summary: 'Подтвердить действие ' + tool, detail: '' };
          st.currentApproval = { taskId: task.id, runId, tool };
          st.modalBusy = false;
          PCB.showApproval({ taskId: task.id, tool, summary: ap.summary, detail: ap.detail });
          st.phase = 'Жду подтверждения: ' + ap.summary;
          PCB.log('Требуется подтверждение: ' + ap.summary, 'approval');
          PCB.updateUI();
        }
        await sleep(200);
        if (st.runId !== runId) break;
        const r = await PCB.bridgeApi('GET', '/api/task/' + encodeURIComponent(task.id));
        if (st.runId !== runId) break;
        if (!r.data || !r.data.ok || !r.data.task) {
          st.currentApproval = null;
          PCB.hideApproval();
          return { ok: false, tool, error: (r.data && r.data.error) || 'Задача потеряна на мосте.' };
        }
        Object.assign(task, r.data.task);
        continue;
      }

      if (approvalShown) {
        approvalShown = false;
        st.currentApproval = null;
        PCB.hideApproval();
      }

      if (task.status === 'running') {
        st.phase = 'Выполняю: ' + tool + '…';
        PCB.updateUI();
        if (Date.now() - started > PCB.TOOL_TIMEOUT_MS) {
          PCB.log('Инструмент ' + tool + ' выполняется слишком долго — отменяю.', 'err');
          await PCB.bridgeApi('POST', '/api/cancel', {});
          return { ok: false, tool, error: 'Инструмент не завершился за отведённое время и был отменён.' };
        }
        await sleep(200);
        if (st.runId !== runId) break;
        const r = await PCB.bridgeApi('GET', '/api/task/' + encodeURIComponent(task.id));
        if (st.runId !== runId) break;
        if (!r.data || !r.data.ok || !r.data.task) {
          return { ok: false, tool, error: (r.data && r.data.error) || 'Задача потеряна на мосте.' };
        }
        Object.assign(task, r.data.task);
        continue;
      }

      const tr = task.result || null;
      if (!tr) return { ok: false, tool, error: 'Инструмент завершился без результата (' + task.status + ').' };
      if (tr.ok) {
        PCB.log(tool + ': готово.', 'ok');
        return { ok: true, tool, result: tr.result };
      }
      PCB.log(tool + ': ошибка — ' + PCB.shorten(tr.error || task.status, 200), 'err');
      return { ok: false, tool, error: tr.error || ('Инструмент не выполнен (' + task.status + ').') };
    }
    return null;
  }

  async function decideApproval(allow) {
    const cur = st.currentApproval;
    if (!cur || st.modalBusy) return;
    st.modalBusy = true;
    PCB.setModalBusy('Передаю решение мосту…');

    const r = await PCB.bridgeApi('POST', '/api/decide', { taskId: cur.taskId, allow: !!allow });
    if (st.runId !== cur.runId) return;

    if (!r.data || !r.data.ok) {
      st.currentApproval = null;
      st.modalBusy = false;
      PCB.hideApproval();
      PCB.log('Не удалось передать решение: ' + ((r.data && r.data.error) || ('HTTP ' + r.httpStatus)), 'err');
      PCB.updateUI();
      return;
    }

    PCB.log((allow ? 'Разрешено пользователем: ' : 'Отклонено пользователем: ') + cur.tool, allow ? 'ok' : 'warn');
    if (allow) {
      st.phase = 'Выполняю: ' + cur.tool + '…';
      PCB.setModalBusy('Разрешено. Действие выполняется…');
    } else {
      st.phase = 'Жду ответа ' + chatName() + '…';
      PCB.setModalBusy('Отклонено. Передаю результат ' + chatName() + '…');
    }
    PCB.updateUI();
  }

  /* ---------- остановка ---------- */

  function abortLocal(reason, type) {
    st.runId++;
    st.busy = false;
    st.promptSending = false;
    st.currentApproval = null;
    st.modalBusy = false;
    PCB.hideApproval();
    st.phase = 'Ожидание задачи';
    if (reason) PCB.log(reason, type || 'warn');
    PCB.updatePromptState();
    PCB.updateUI();
  }

  async function stopAgent(reason) {
    const wasBusy = !!(st.busy || st.promptSending);
    st.armed = false;
    abortLocal(reason || 'Остановлено пользователем.', 'warn');
    if (wasBusy) {
      await PCB.bridgeApi('POST', '/api/cancel', {});
    }
  }

  /* ---------- пауза перед отправкой результата ---------- */

  /* Выдерживает паузу по длине сообщения с результатом, чтобы не отправлять
     ответы инструментов мгновенно. Прерывается кнопкой «Стоп» (смена runId). */
  async function pauseBeforeResult(resultMsg, runId) {
    const chars = String(resultMsg || '').length;
    const delayMs = PCB.computeResultPauseMs(chars);
    if (delayMs <= 0) return true;
    PCB.log('Пауза перед отправкой результата: ' + Math.max(1, Math.round(delayMs / 1000)) + ' с (' + chars + ' символов).', 'info');
    const started = Date.now();
    let lastSec = -1;
    while (st.runId === runId) {
      const left = delayMs - (Date.now() - started);
      if (left <= 0) return true;
      const sec = Math.max(1, Math.ceil(left / 1000));
      if (sec !== lastSec) {
        lastSec = sec;
        st.phase = 'Пауза перед отправкой: ' + sec + ' с…';
        PCB.updateUI();
      }
      await sleep(Math.min(250, left));
    }
    return false;
  }

  /* ---------- основной цикл ---------- */

  async function agentLoop(initialBefore, runId) {
    let before = initialBefore;

    while (st.runId === runId) {
      const replyEl = await waitForReplyNode(before, runId);
      if (st.runId !== runId) return;
      if (!replyEl) {
        abortLocal(chatName() + ' не ответил за ' + Math.round(PCB.REPLY_TIMEOUT_MS / 1000) + ' с — агент остановлен.', 'err');
        return;
      }

      const stable = await waitForStableReply(replyEl, runId);
      if (st.runId !== runId) return;
      if (!stable) {
        abortLocal(chatName() + ' не закончил ответ за ' + Math.round(PCB.REPLY_TIMEOUT_MS / 1000) + ' с — агент остановлен.', 'err');
        return;
      }

      if (stable.parsed.kind === 'final') {
        st.busy = false;
        st.phase = 'Ожидание задачи';
        const langs = stable.parsed.blockLangs || [];
        if (stable.parsed.blockCount > 0) {
          PCB.log('В ответе есть блоки кода (' + langs.map((x) => x || '?').join(', ') + '), но вызова pc нет — считаю ответ финальным.', 'warn');
          if (stable.parsed.structure) PCB.log('Структура блоков ответа: ' + PCB.shorten(stable.parsed.structure, 300), 'info');
        }
        const preview = PCB.shorten(stable.text, 180);
        if (preview) PCB.log('Финальный ответ: «' + preview + '»', 'info');
        PCB.log(chatName() + ' дал финальный ответ — агент снова ждёт задачу.', 'ok');
        PCB.updatePromptState();
        PCB.updateUI();
        return;
      }

      if (st.stepCount >= PCB.MAX_STEPS) {
        st.busy = false;
        st.phase = 'Ожидание задачи';
        PCB.log('Достигнут лимит шагов (' + PCB.MAX_STEPS + ') — агент остановлен, чтобы не зациклиться.', 'err');
        PCB.updateUI();
        return;
      }

      let payload;
      if (stable.parsed.kind === 'invalid') {
        payload = { ok: false, error: 'Ошибка формата вызова инструмента: ' + stable.parsed.error };
        PCB.log('Модель прислала некорректный вызов: ' + PCB.shorten(stable.parsed.error, 180), 'warn');
      } else {
        st.stepCount++;
        const tool = stable.parsed.tool;
        const args = stable.parsed.args;
        PCB.log('Шаг ' + st.stepCount + ': ' + tool + ' ' + PCB.shorten(JSON.stringify(args), 200), 'call');
        const res = await runToolViaBridge(tool, args, runId);
        if (st.runId !== runId) return;
        payload = res || { ok: false, tool, error: 'Нет результата от моста.' };

        const isShot = tool === 'screenshot_screen' || tool === 'browser_screenshot';
        if (payload.ok && isShot && payload.result && typeof payload.result.file === 'string') {
          st.phase = 'Прикрепляю скриншот в чат…';
          PCB.updateUI();
          const shotName = PCB.basename(payload.result.file);
          const att = await dom.attachScreenshot(shotName);
          if (st.runId !== runId) return;
          payload.image_attached = !!att.ok;
          PCB.log(att.message, att.ok ? 'ok' : 'warn');
        }
      }

      if (st.runId !== runId) return;

      st.resultSeq++;
      const resultMsg = dom.buildResultMessage(st.resultSeq, payload);
      const paused = await pauseBeforeResult(resultMsg, runId);
      if (!paused || st.runId !== runId) return;
      before = dom.snapshotAssistant();
      st.phase = payload.ok ? 'Отправка результата в ' + chatName() + '…' : 'Отправка ошибки в ' + chatName() + '…';
      PCB.updateUI();

      const sent = await dom.internalSend(resultMsg);
      if (st.runId !== runId) return;
      if (!sent.ok) {
        st.busy = false;
        st.phase = 'Ожидание задачи';
        PCB.log((sent.error || 'Не удалось отправить результат.') + ' Агент остановлен.', 'err');
        PCB.updateUI();
        return;
      }

      st.phase = 'Жду ответа ' + chatName() + '…';
      PCB.updateUI();
    }
  }

  async function sendPrompt() {
    if (st.contextDead) {
      PCB.log('Расширение обновлено — перезагрузи страницу (F5).', 'err');
      return;
    }
    if (!st.connected) {
      PCB.log('Мост недоступен — запусти start-bridge.cmd.', 'err');
      PCB.updatePromptState();
      return;
    }
    if (st.promptSending) return;
    if (st.busy) {
      PCB.log('Агент ещё работает. Нажми «Стоп» или дождись завершения, потом отправь промпт.', 'warn');
      return;
    }
    if (hasPromptNow()) {
      PCB.log('Системный промпт уже есть в этом чате — повторно отправлять не нужно.', 'info');
      PCB.updatePromptState();
      return;
    }

    const runId = ++st.runId;
    st.promptSending = true;
    st.phase = 'Отправка системного промпта…';
    PCB.updatePromptState();
    PCB.updateUI();
    PCB.log('Отправляю системный промпт отдельным сообщением…', 'info');

    const composer = dom.findComposer();
    const prevText = composer ? dom.getComposerText(composer) : '';
    const msg = dom.buildPromptMessage();

    const idle = await waitForAssistantIdle(runId, 25000, 500);
    if (st.runId !== runId) return;
    if (!idle) PCB.log(chatName() + ' долго не завершает прошлый ответ — всё равно отправляю системный промпт.', 'warn');

    const sent = await dom.internalSend(msg);
    if (st.runId !== runId) {
      if (prevText) {
        const cur = dom.findComposer();
        if (cur && dom.getComposerText(cur).trim() === msg.trim()) {
          try { dom.setComposerText(cur, prevText); } catch { /* ignore */ }
        }
      }
      return;
    }

    if (!sent.ok) {
      const cur = dom.findComposer();
      if (prevText && cur && dom.getComposerText(cur).trim() === msg.trim()) {
        try { dom.setComposerText(cur, prevText); } catch { /* ignore */ }
      }
      st.promptSending = false;
      st.phase = 'Ожидание задачи';
      PCB.log((sent.error || 'Не удалось отправить системный промпт.') + ' Проверь поле ввода ' + chatName() + ' и попробуй ещё раз.', 'err');
      PCB.updatePromptState();
      PCB.updateUI();
      return;
    }

    if (prevText) {
      const cur = dom.findComposer();
      if (cur && !dom.getComposerText(cur).trim()) {
        try { dom.setComposerText(cur, prevText); } catch { /* ignore */ }
      }
    }

    st.promptSending = false;
    st.promptOverrideUntil = Date.now() + 8000;
    st.phase = 'Ожидание задачи';
    PCB.log('Системный промпт отправлен. Дождись короткого ответа ' + chatName() + ' «Готов» — дальше пиши задачи без длинной инструкции.', 'ok');
    PCB.updatePromptState();
    PCB.updateUI();
  }

  async function beginRunFromComposer(composer) {
    if (st.promptSending) {
      PCB.log('Системный промпт ещё отправляется — подожди пару секунд.', 'warn');
      return;
    }
    if (st.busy) {
      PCB.log('Агент ещё работает. Нажми «Стоп» или выключи агента, чтобы отправить новое сообщение.', 'warn');
      return;
    }
    if (!st.connected) {
      PCB.log('Мост недоступен — запусти start-bridge.cmd.', 'err');
      return;
    }
    const userText = dom.getComposerText(composer).trim();
    if (!userText) {
      PCB.log('Поле ввода пустое — напиши задачу для ' + chatName() + '.', 'warn');
      return;
    }

    const runId = ++st.runId;
    st.busy = true;
    st.stepCount = 0;
    st.resultSeq = 0;
    st.phase = 'Отправка задачи…';
    PCB.updateUI();
    PCB.log('Задача: ' + PCB.shorten(userText, 180), 'task');

    const idle = await waitForAssistantIdle(runId, 25000, 500);
    if (st.runId !== runId) return;
    if (!idle) PCB.log(chatName() + ' долго не завершает прошлый ответ — пробую отправить задачу.', 'warn');

    const protocolFromChat = hasPromptNow();
    const before = dom.snapshotAssistant();
    const message = protocolFromChat ? dom.buildTaskFollowup(userText) : dom.buildTaskMessage(userText);
    const sent = await dom.internalSend(message);
    if (st.runId !== runId) return;

    if (!sent.ok) {
      const cur = dom.findComposer();
      if (cur && dom.getComposerText(cur).trim() !== userText) {
        try { dom.setComposerText(cur, userText); } catch { /* ignore */ }
      }
      st.busy = false;
      st.phase = 'Ожидание задачи';
      PCB.log((sent.error || 'Не удалось отправить сообщение.') + ' Проверь поле ввода ' + chatName() + ' и попробуй ещё раз.', 'err');
      PCB.updatePromptState();
      PCB.updateUI();
      return;
    }

    if (protocolFromChat) {
      PCB.log('Сообщение отправлено в ' + chatName() + ' (протокол уже есть в чате).', 'info');
    } else {
      PCB.log('Сообщение отправлено в ' + chatName() + ' (с инструкцией агента).', 'info');
      PCB.log('Системного промпта в чате нет — инструкция добавлена к задаче. Нажми «Отправить системный промпт», чтобы дальше не повторять её.', 'warn');
    }
    st.phase = 'Жду ответа ' + chatName() + '…';
    PCB.updateUI();
    await agentLoop(before, runId);
    if (st.runId === runId) PCB.updatePromptState();
  }

  /* ---------- перехват отправки сообщения ---------- */

  function eventInPanel(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    return !!(PCB.host && path.indexOf(PCB.host) !== -1);
  }

  function onKeyDownCapture(e) {
    if (!e.isTrusted) return;
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (eventInPanel(e)) return;
    if (!st.connected || st.contextDead || st.internalSending) return;
    if (!st.armed && !st.promptSending) return;
    const composer = dom.findComposer();
    if (!composer) return;
    const target = e.target;
    if (target !== composer && !(target && composer.contains && composer.contains(target))) return;

    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();

    if (st.promptSending) {
      PCB.log('Системный промпт ещё отправляется — подожди пару секунд.', 'warn');
      return;
    }
    if (st.busy) {
      PCB.log('Агент ещё работает. Нажми «Стоп» или выключи агента, чтобы отправить новое сообщение.', 'warn');
      return;
    }
    beginRunFromComposer(composer);
  }

  function onClickCapture(e) {
    if (!e.isTrusted) return;
    if (e.button !== 0) return;
    if (eventInPanel(e)) return;
    if (!st.connected || st.contextDead || st.internalSending) return;
    if (!st.armed && !st.promptSending) return;
    const composer = dom.findComposer();
    if (!composer) return;
    const btn = dom.findSendButton(composer);
    if (!btn) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.indexOf(btn) === -1) return;

    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();

    if (st.promptSending) {
      PCB.log('Системный промпт ещё отправляется — подожди пару секунд.', 'warn');
      return;
    }
    if (st.busy) {
      PCB.log('Агент ещё работает. Нажми «Стоп» или выключи агента, чтобы отправить новое сообщение.', 'warn');
      return;
    }
    beginRunFromComposer(composer);
  }

  /* ---------- связь с мостом ---------- */

  async function healthTick() {
    if (st.contextDead) {
      st.connected = false;
      st.healthChecked = true;
      PCB.updatePromptState();
      PCB.updateUI();
      return;
    }

    const wasConnected = st.connected;
    const wasChecked = st.healthChecked;
    const r = await PCB.bridgeApi('GET', '/api/health');

    if (st.contextDead) {
      st.connected = false;
      st.healthChecked = true;
      abortLocal(null);
      return;
    }

    const ok = r.httpStatus === 200 && r.data && r.data.ok === true;
    st.healthChecked = true;

    if (ok) {
      st.health = r.data;
      st.connected = true;
      if (typeof r.data.result_pause_enabled === 'boolean') {
        PCB.RESULT_PAUSE_ENABLED = r.data.result_pause_enabled;
        st.resultPauseEnabled = r.data.result_pause_enabled;
      }
      const sp = Number(r.data.result_pause_chars_per_sec);
      if (Number.isFinite(sp) && sp >= 10 && sp <= 5000) {
        const value = Math.round(sp);
        if (PCB.RESULT_PAUSE_CHARS_PER_SEC !== value) {
          PCB.RESULT_PAUSE_CHARS_PER_SEC = value;
          st.resultPauseCharsPerSec = value;
        }
      }
      const ghInfo = r.data.github && typeof r.data.github === 'object' ? r.data.github : null;
      if (ghInfo) {
        const wasConfigured = st.githubConfigured;
        st.githubConfigured = !!ghInfo.configured;
        st.githubSelected = typeof ghInfo.selected_repo === 'string' ? ghInfo.selected_repo : '';
        if (!wasConnected || wasConfigured !== st.githubConfigured) st.githubReposLoaded = false;
      }
      if (!wasConnected) PCB.log('Мост на связи. Рабочая папка: ' + r.data.workspace, 'ok');
    } else {
      st.connected = false;
      if (wasConnected) {
        const why = (r.data && r.data.error) || ('HTTP ' + r.httpStatus);
        PCB.log('Связь с мостом потеряна: ' + why, 'err');
        if (st.busy) abortLocal('Выполнение прервано из-за потери связи с мостом.', 'err');
        if (st.armed) {
          st.armed = false;
          PCB.log('Агент выключен из-за потери связи с мостом.', 'warn');
        }
      } else if (!wasChecked) {
        PCB.log('Мост не найден. Запусти start-bridge.cmd в папке проекта (окно моста должно оставаться открытым).', 'warn');
      }
    }

    PCB.updatePromptState();
    PCB.updateUI();
    if (ok && !st.githubReposLoaded && !st.githubLoading && PCB.ui && typeof PCB.ui.loadGithubRepos === 'function') {
      PCB.ui.loadGithubRepos();
    }
    if (!st.contextDead) setTimeout(healthTick, PCB.HEALTH_INTERVAL_MS);
  }

  function startUrlWatcher() {
    setInterval(() => {
      const href = location.href;
      if (href === st.lastUrl) return;
      st.lastUrl = href;
      st.promptOverrideUntil = 0;
      PCB.updatePromptState();
      PCB.updateUI();
      setTimeout(() => {
        if (location.href === st.lastUrl) {
          PCB.updatePromptState();
          PCB.updateUI();
        }
      }, 1200);
    }, 800);
  }

  /* ---------- запуск ---------- */

  let uiStarted = false;

  function init() {
    if (uiStarted) return true;
    /* На обычном поиске Google панель не нужна: ждём, пока откроется AI Mode
       (он может открыться и без перезагрузки страницы). */
    if (PCB.site && PCB.site.isGoogle && PCB.site.isGoogle() && !PCB.site.isAiMode()) return false;
    uiStarted = true;
    try {
      PCB.buildUi();
      PCB.updatePromptState();
      PCB.updateUI();
      PCB.loadStored().then(() => {
        PCB.updatePromptState();
        PCB.updateUI();
        PCB.log('PC Bridge загружен (' + chatName() + '). Панель — справа вверху.', 'info');
      });
      window.addEventListener('keydown', onKeyDownCapture, true);
      window.addEventListener('click', onClickCapture, true);
      startUrlWatcher();
      healthTick();
    } catch (e) {
      try { console.error('[PC Bridge] init error', e); } catch { /* ignore */ }
    }
    return true;
  }

  function boot() {
    if (init()) return;
    const timer = setInterval(() => {
      if (init()) clearInterval(timer);
    }, 1200);
  }

  PCB.agent = {
    stop: stopAgent,
    sendPrompt,
    decideApproval,
    abortLocal,
    beginRun: beginRunFromComposer,
    healthTick,
  };

  boot();
})();
