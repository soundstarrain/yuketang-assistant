// @ts-nocheck
/**
 * 雨课堂考试助手 - 答案回填与结构化题面适配器
 *
 * 特性：
 * 1. 保留原有云作业逐题回填与可见题目回填能力
 * 2. 支持雨课堂 v2 studentQuiz -> quiz_result iframe -> blanks/answer/quiz 嵌套 iframe
 * 3. 100% 后台 DOM 操作：使用 native setter + 事件派发 + MutationObserver/load 等待，不调用 window.focus()
 * 4. Confirm-First 保护：非 dry_run 写入必须显式传入 confirmed_by_user=true
 * 5. 硬性禁止自动交卷：绝不点击「去交卷」「确认交卷」「提交试卷」等提交控件
 */

(function (globalScope) {
  'use strict';

  const hasWindow = typeof window !== 'undefined';
  if (hasWindow && window.top !== window.self) return;
  if (hasWindow && window.__YKT_ANSWER_FILLER__) return;
  if (hasWindow) window.__YKT_ANSWER_FILLER__ = true;

  const IMPORT_MESSAGE_TYPE = 'YKT_IMPORT_SOLVE_RESULTS';
  const SWITCH_DELAY = 450;
  const MAX_WAIT_TIME = 5000;

  const FORBIDDEN_SUBMIT_TEXT_RE = /(去交卷|确认交卷|我要交卷|提前交卷|立即交卷|点击交卷|提交试卷|交卷|结束考试|final\s*submit|auto\s*submit|hand\s*in)/i;
  const FORBIDDEN_SUBMIT_TOKEN_RE = /(jiaojuan|submit[-_]?exam|submit[-_]?paper|submit[-_]?quiz|final[-_]?submit|auto[-_]?submit|hand[-_]?in)/i;
  const FORBIDDEN_KEY_RE = /^(auto[-_]?submit|final[-_]?submit|submit|submit[-_]?(quiz|exam|paper|answer)|hand[-_]?in|jiaojuan|commit[-_]?(paper|exam))$|交卷/i;
  const FORBIDDEN_CMD_RE = /(final[-_]?submit|auto[-_]?submit|submit[-_]?quiz|submit[-_]?exam|submit[-_]?paper|submit(?![a-z])|hand[-_]?in|jiaojuan|去交卷|确认交卷|提交试卷|交卷|结束考试)/i;
  const FORBIDDEN_GLOBAL_RE = /(去交卷|确认交卷|final[-_]?submit|auto[-_]?submit|提交试卷|我要交卷|提前交卷|立即交卷|点击交卷)/i;
  const COMMAND_LIKE_KEYS = new Set(['command', 'type', 'action', 'mode', 'target', 'selector', 'button', 'button_text', 'op', 'operation', 'endpoint']);
  const TRANSIENT_ERROR_RE = /(加载失败|网络错误|请求失败|连接失败|服务异常|稍后再试|请重试|network\s*error|failed\s*to\s*load)/i;
  const SAVE_SUCCESS_RE = /(保存成功|已保存|saved\s*successfully)/i;
  const BLANK_OPEN_TEXT_RE = /^(作答|修改作答|编辑作答|继续作答|填写答案|去作答)$/;
  const BLANK_SAVE_TEXT_RE = /^(保存|保存答案)$/;
  const BLANK_CLOSE_TEXT_RE = /^(返回|关闭|取消|返回列表)$/;
  const RETRY_TEXT_RE = /^(重试|重新加载|刷新)$/;
  const PROGRESS_FAST_SELECTORS = '.quiz-header, .quiz-card-header, .exam-aside, .card-header, .answer-card, .progress, .countdown, .timer, .header, header, [class*="progress"], [class*="header"], [class*="timer"], [class*="count"], [class*="card"]';
  const SEMANTIC_OPTION_SELECTORS = '.option-item, .choice-item, .quiz-option, [data-option], [data-key]';
  const SAVED_BADGE_RE = /(已作答|已保存|已完成)/;

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function showToast(message, type = 'info', duration = 3500) {
    if (!hasWindow || typeof document === 'undefined' || !document.body) return;
    const old = document.getElementById('ykt-answer-filler-toast');
    if (old) old.remove();

    const el = document.createElement('div');
    el.id = 'ykt-answer-filler-toast';
    const bg = type === 'success' ? '#27ae60' : type === 'error' ? '#c0392b' : '#0050b3';
    el.style.cssText = [
      'position:fixed',
      'right:20px',
      'bottom:20px',
      `background:${bg}`,
      'color:#fff',
      'padding:12px 16px',
      'border-radius:4px',
      'box-shadow:0 6px 18px rgba(0,0,0,.18)',
      'z-index:2147483647',
      'font-size:14px',
      'line-height:1.4',
      'max-width:420px'
    ].join(';');
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .2s';
      setTimeout(() => el.remove(), 250);
    }, duration);
  }

  // ============ 安全拦截：禁止自动交卷 ============
  function assertNoAutoSubmit(value, context = 'payload') {
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
      if (FORBIDDEN_GLOBAL_RE.test(value)) {
        const err = new Error('已拦截交卷相关指令：最终交卷必须由用户手动完成');
        err.code = 'AUTO_SUBMIT_FORBIDDEN';
        throw err;
      }
      return;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) assertNoAutoSubmit(value[i], `${context}[${i}]`);
      return;
    }
    if (typeof value === 'object') {
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEY_RE.test(key)) {
          const err = new Error(`已拦截禁止字段 "${key}"：最终交卷必须由用户手动完成`);
          err.code = 'AUTO_SUBMIT_FORBIDDEN';
          throw err;
        }
        const item = value[key];
        if (COMMAND_LIKE_KEYS.has(key.toLowerCase()) && typeof item === 'string' && FORBIDDEN_CMD_RE.test(item)) {
          const err = new Error(`已拦截禁止指令 "${key}"：最终交卷必须由用户手动完成`);
          err.code = 'AUTO_SUBMIT_FORBIDDEN';
          throw err;
        }
        assertNoAutoSubmit(item, `${context}.${key}`);
      }
    }
  }

  function isForbiddenSubmitElement(el) {
    if (!el) return false;
    const text = String(el.innerText ?? el.textContent ?? el.value ?? '').replace(/\s+/g, ' ').trim();
    const typeAttr = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
    const classId = `${el.className || ''} ${el.id || ''} ${el.getAttribute?.('aria-label') || ''}`;
    if (typeAttr === 'submit') return true;
    if (FORBIDDEN_SUBMIT_TEXT_RE.test(text)) return true;
    if (text === '提交') return true;
    if (FORBIDDEN_SUBMIT_TOKEN_RE.test(classId)) return true;
    return false;
  }

  function safeClick(el) {
    if (!el) return false;
    if (isForbiddenSubmitElement(el)) {
      const err = new Error('安全拦截：拒绝点击疑似交卷/提交按钮');
      err.code = 'AUTO_SUBMIT_FORBIDDEN';
      throw err;
    }
    if (typeof el.click === 'function') {
      el.click();
      return true;
    }
    return false;
  }

  // ============ 通用解析辅助 ============
  function normalizeResults(input) {
    if (Array.isArray(input)) return input;
    if (Array.isArray(input?.results)) return input.results;
    if (Array.isArray(input?.answers)) return input.answers;
    if (Array.isArray(input?.items)) return input.items;
    return [];
  }

  function getResultAnswer(result) {
    const answer = result?.answer ?? result?.result ?? result?.value ?? '';
    return Array.isArray(answer) ? answer.map(v => String(v ?? '').trim()).join(' | ') : String(answer || '').trim();
  }

  function getResultSolution(result) {
    const solution = result?.solution ?? result?.explanation ?? result?.reason ?? result?.source_note ?? '';
    return Array.isArray(solution) ? solution.join('\n') : String(solution || '').trim();
  }

  function isPlaceholderAnswer(answer) {
    return /^(参考解析|见解析|解析如下|主观题|略|无|答案见解析)$/.test(String(answer || '').trim());
  }

  function getResultOrder(result, fallbackIndex) {
    const explicit = result?.question_number ?? result?.order ?? result?.no ?? result?.number;
    if (Number.isFinite(Number(explicit)) && Number(explicit) > 0) return Number(explicit);

    const id = result?.id ?? result?.index ?? result?.questionId;
    if (Number.isFinite(Number(id))) return Number(id) + 1;

    return fallbackIndex + 1;
  }

  function normalizeOptionKey(value) {
    const text = String(value || '').replace(/\s+/g, '').trim();
    if (!text) return '';
    if (/^(true|正确|对)$/i.test(text)) return 'T';
    if (/^(false|错误|错)$/i.test(text)) return 'F';
    return text.charAt(0).toUpperCase();
  }

  function parseChoiceAnswer(answer) {
    const clean = String(answer || '')
      .replace(/[，、；;|/]+/g, ' ')
      .replace(/\bTRUE\b/ig, 'T')
      .replace(/\bFALSE\b/ig, 'F')
      .replace(/正确|对/g, 'T')
      .replace(/错误|错/g, 'F');

    const tokens = clean.match(/[A-Z]|T|F/g);
    return Array.from(new Set((tokens || []).map(token => normalizeOptionKey(token)).filter(Boolean)));
  }

  function splitBlankAnswer(answer, inputCount) {
    if (Array.isArray(answer)) {
      return answer.map(v => String(v ?? '').trim());
    }
    const clean = String(answer || '').trim();
    if (inputCount <= 1) return [clean];

    if (/^[A-Z](?:[\s,，、;；]+[A-Z])+$/.test(clean)) {
      return clean.split(/[\s,，、;；]+/).filter(Boolean);
    }

    const byLine = clean.split(/\n+/).map(v => v.trim()).filter(Boolean);
    if (byLine.length === inputCount) return byLine;

    const bySep = clean.split(/[|；;]/).map(v => v.trim()).filter(Boolean);
    if (bySep.length === inputCount) return bySep;

    return [clean];
  }

  function parseProgressText(text) {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    let answered = null;
    let total = null;
    let matchedText = '';

    const cardMatch = raw.match(/答题卡[^0-9]{0,8}\(?\s*(\d+)\s*\/\s*(\d+)\s*\)?/);
    if (cardMatch) {
      answered = Number(cardMatch[1]);
      total = Number(cardMatch[2]);
      matchedText = cardMatch[0];
    } else {
      const doneMatch = raw.match(/(?:已作答|已答|完成)[^0-9]{0,8}(\d+)\s*\/\s*(\d+)/);
      if (doneMatch) {
        answered = Number(doneMatch[1]);
        total = Number(doneMatch[2]);
        matchedText = doneMatch[0];
      }
    }

    let remainingTime = null;
    const timeMatch = raw.match(/(?:剩余时间|倒计时|剩余)\s*[:：]?\s*(\d{1,2}:\d{2}(?::\d{2})?)/);
    if (timeMatch) remainingTime = timeMatch[1];

    return {
      answered,
      total,
      raw_text: matchedText,
      remaining_time: remainingTime
    };
  }

  function inferQuestionType(meta, body, optionCount = 0, blankCount = 0) {
    const combined = `${meta || ''}`;
    if (/多选题|多选|multiple/i.test(combined)) return 'multiple_choice';
    if (/单选题|单选|single/i.test(combined)) return 'single_choice';
    if (/判断题|判断|true\s*\/\s*false|judg/i.test(combined)) return 'judgement';
    if (/填空题|填空|blank/i.test(combined)) return 'blank';
    if (/主观题|问答题|简答题|论述题|分析题|作文题|subjective/i.test(combined)) return 'subjective';

    const bodyText = String(body || '');
    if (/多选/.test(bodyText)) return 'multiple_choice';
    if (/单选/.test(bodyText)) return 'single_choice';
    if (/判断/.test(bodyText)) return 'judgement';
    if (/填空/.test(bodyText) || blankCount > 0) return 'blank';
    if (/主观|简答|论述|问答/.test(bodyText)) return 'subjective';
    if (optionCount >= 2) return 'single_choice';
    return 'unknown';
  }

  function parseScoreFromMeta(meta) {
    const match = String(meta || '').match(/(\d+(?:\.\d+)?)\s*分/);
    return match ? Number(match[1]) : null;
  }

  function parseQuestionNumber(meta, fallbackIndex) {
    const match = String(meta || '').match(/^\s*(\d+)\s*[.、:：\s]/);
    if (match) return Number(match[1]);
    return fallbackIndex + 1;
  }

  function extractQuizIdFromUrl(url) {
    const match = String(url || '').match(/\/(?:studentQuiz|quiz_result|exercise)\/(\d+)/i);
    return match ? match[1] : null;
  }

  function detectNeedsScreenshot(question) {
    const reasons = [];
    const stem = String(question?.stem || '');
    const optionsText = (question?.options || []).map(o => String(o?.text || '')).join(' ');
    const allText = `${stem} ${optionsText}`;

    const hasImage = Boolean(question?.has_image || (Array.isArray(question?.image_urls) && question.image_urls.length > 0));
    if (hasImage) reasons.push('has_image');
    if (question?.has_canvas_or_svg) reasons.push('has_canvas_or_svg');
    if (question?.has_encrypted_font) reasons.push('encrypted_font');

    const hasGlyphIssue = Boolean(
      question?.has_encrypted_font ||
      /\uFFFD/.test(allText) ||
      /[\uE000-\uF8FF]/.test(allText)
    );
    if (/\uFFFD|[\uE000-\uF8FF]/.test(allText)) reasons.push('missing_or_pua_glyph');

    const emptyStem = !stem.trim() || stem.trim() === '（题干提取失败）';
    if (emptyStem) reasons.push('empty_stem');

    return {
      has_image: hasImage,
      has_missing_glyph: hasGlyphIssue,
      needs_screenshot: reasons.length > 0,
      screenshot_reasons: Array.from(new Set(reasons))
    };
  }

  function isElementVisible(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return true;
    const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
    if (style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) return false;
    return true;
  }

  function getSearchDocumentsFromRoot(rootDoc) {
    const docs = [];
    if (!rootDoc) return docs;
    const visited = new Set();
    const pending = [rootDoc];
    let origin = '';
    try { origin = rootDoc.location?.origin || ''; } catch (_err) { origin = ''; }

    while (pending.length > 0 && docs.length < 16) {
      const current = pending.shift();
      if (!current || visited.has(current) || !current.documentElement) continue;
      visited.add(current);
      docs.push(current);

      const frames = current.querySelectorAll ? current.querySelectorAll('iframe') : [];
      for (const frame of Array.from(frames)) {
        try {
          const childDoc = frame.contentDocument || frame.contentWindow?.document;
          if (!childDoc?.documentElement) continue;
          const childOrigin = childDoc.location?.origin || '';
          if (!origin || !childOrigin || childOrigin === origin) {
            pending.push(childDoc);
          }
        } catch (_err) {
          // Cross-origin frame skipped here.
        }
      }
    }
    return docs;
  }

  // ============ 经典云作业 / 可见题目逻辑（保留原功能） ============
  function getNavItems() {
    return Array.from(document.querySelectorAll('.exam-aside .J_order[data-order]'))
      .sort((a, b) => Number(a.dataset.order) - Number(b.dataset.order));
  }

  function getNavItem(order) {
    return document.querySelector(`.exam-aside .J_order[data-order="${order}"]`);
  }

  function getCurrentQuestionElement() {
    return document.querySelector('.container-problem .el-scrollbar__view > .subject-item') ||
      document.querySelector('.container-problem .subject-item') ||
      document.querySelector('.exercise-item, .subject-item');
  }

  function getCurrentOrder() {
    const typeNode = getCurrentQuestionElement()?.querySelector('.item-type');
    const match = typeNode?.innerText.match(/^\s*(\d+)/);
    if (match) return Number(match[1]);

    const active = document.querySelector('.exam-aside .J_order.active[data-order], .exam-aside .J_order.is-active[data-order]');
    return active ? Number(active.dataset.order) : null;
  }

  function getQuestionSignature() {
    const current = getCurrentQuestionElement();
    if (!current) return '';

    const meta = current.querySelector('.item-type')?.innerText || '';
    const body = current.querySelector('.problem-body, .item-body')?.innerText || '';
    return `${meta} ${body}`.replace(/\s+/g, ' ').trim();
  }

  async function waitForQuestionOrder(order, previousSignature = '') {
    return waitForCondition(
      () => {
        const signature = getQuestionSignature();
        if (getCurrentOrder() === order && signature && signature !== previousSignature) return true;
        if (getCurrentOrder() === order && signature && !previousSignature) return true;
        return false;
      },
      [document],
      MAX_WAIT_TIME,
      SWITCH_DELAY
    );
  }

  // Background-tab resilient wait: MutationObserver + iframe load events fire immediately
  // without waiting for throttled background timers; single deadline timeout caps wait.
  function waitForCondition(predicate, docs, timeoutMs = 15000, fallbackIntervalMs = 500) {
    return new Promise((resolve) => {
      let settled = false;
      const observers = [];
      const observedDocs = new Set();
      const observedFrames = new WeakSet();
      let deadlineTimer = null;
      let fallbackTimer = null;

      const checkNow = () => {
        if (settled) return null;
        try {
          const val = predicate();
          if (val) {
            finish(val);
            return val;
          }
        } catch (_err) {
          // Keep waiting until deadline.
        }
        return null;
      };

      const finish = (value) => {
        if (settled) return;
        settled = true;
        observers.forEach(obs => { try { obs.disconnect(); } catch (_err) { /* ignore */ } });
        if (deadlineTimer) clearTimeout(deadlineTimer);
        if (fallbackTimer) clearInterval(fallbackTimer);
        resolve(value);
      };

      const scheduleCheck = (() => {
        let scheduled = false;
        return () => {
          if (settled || scheduled) return;
          scheduled = true;
          const run = () => {
            scheduled = false;
            if (settled) return;
            observeAll();
            checkNow();
          };
          if (typeof queueMicrotask === 'function') queueMicrotask(run);
          else Promise.resolve().then(run);
        };
      })();

      const attachToDoc = (doc) => {
        if (!doc || observedDocs.has(doc) || !doc.documentElement) return;
        observedDocs.add(doc);
        const MO = doc.defaultView?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
        if (MO) {
          const observer = new MO(scheduleCheck);
          try {
            observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
            observers.push(observer);
          } catch (_err) {
            // Ignore detached documents.
          }
        }
        if (doc.querySelectorAll) {
          for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
            if (observedFrames.has(frame)) continue;
            observedFrames.add(frame);
            frame.addEventListener?.('load', () => {
              observeAll();
              checkNow();
            });
          }
        }
      };

      const observeAll = () => {
        const list = typeof docs === 'function' ? docs() : (docs || []);
        for (const doc of list) {
          attachToDoc(doc);
        }
      };

      if (checkNow()) return;
      observeAll();
      deadlineTimer = setTimeout(() => finish(checkNow() || null), Math.max(50, timeoutMs));
      if (fallbackIntervalMs > 0) {
        fallbackTimer = setInterval(() => {
          observeAll();
          checkNow();
        }, Math.max(100, fallbackIntervalMs));
      }
    });
  }

  function findOptionItems(questionEl) {
    const listItems = Array.from(questionEl.querySelectorAll('.list-unstyled-radio > li, .list-unstyled-checkbox > li'));
    if (listItems.length > 0) return listItems;
    const elLabels = Array.from(questionEl.querySelectorAll('label.el-radio, label.el-checkbox'));
    if (elLabels.length > 0) return elLabels;
    return matchV2OptionElements(questionEl);
  }

  function matchV2OptionElements(questionEl) {
    if (!questionEl?.querySelectorAll) return [];
    const semantic = Array.from(questionEl.querySelectorAll(SEMANTIC_OPTION_SELECTORS));
    const candidates = semantic.length > 0
      ? semantic
      : Array.from(questionEl.querySelectorAll('div, span, li'));
    const seen = new Set();
    const out = [];
    for (const el of candidates) {
      if (seen.has(el)) continue;
      if (el.closest?.('.edui-toolbar, .item-type, .problem-body')) continue;
      const text = String(el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
      const hasOptionAttr = Boolean(el.getAttribute?.('data-option') || el.getAttribute?.('data-key'));
      const match = text.match(/^(?:\(?([A-H])\)?[.、:：\s])(.*)$/);
      if (!hasOptionAttr && !match) continue;
      if (match && text.length > 400) continue;
      // Skip wrapper containers that contain multiple option children.
      if (el.children && el.children.length > 0) {
        const matchingChildren = Array.from(el.children).filter(child => {
          const ct = String(child.innerText ?? child.textContent ?? '').replace(/\s+/g, ' ').trim();
          return /^(?:\(?[A-H]\)?[.、:：\s])/.test(ct);
        });
        if (matchingChildren.length >= 2) continue;
      }
      // Avoid matching inner span when parent row already matched.
      if (el.parentElement && out.includes(el.parentElement)) continue;
      const label = hasOptionAttr
        ? normalizeOptionKey(el.getAttribute('data-option') || el.getAttribute('data-key'))
        : normalizeOptionKey(match[1]);
      if (!label || !/^[A-H]$/.test(label)) continue;
      seen.add(el);
      out.push(el);
    }
    return out;
  }

  function getOptionKey(optionEl, index) {
    const labelText = optionEl.querySelector?.('.radioInput, .checkboxInput, .option-label')?.innerText ||
      optionEl.querySelector?.('input[type="radio"], input[type="checkbox"]')?.value ||
      optionEl.getAttribute?.('data-option') ||
      optionEl.getAttribute?.('data-key') ||
      '';

    const normalized = normalizeOptionKey(labelText);
    if (normalized) return normalized;

    const rawText = String(optionEl.innerText ?? optionEl.textContent ?? '').replace(/\s+/g, ' ').trim();
    const prefix = rawText.match(/^\(?([A-H])\)?[.、:：\s]/);
    if (prefix) return prefix[1].toUpperCase();

    return String.fromCharCode(65 + index);
  }

  function getOptionText(optionEl, key) {
    const contentNode = optionEl.querySelector?.('.radioText, .checkboxText, .option-content, .custom_ueditor_cn_body');
    const raw = String((contentNode ? (contentNode.innerText ?? contentNode.textContent) : (optionEl.innerText ?? optionEl.textContent)) || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!key) return raw;
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return raw.replace(new RegExp(`^\\(?${escaped}\\)?[.、:：\\s]*`, 'i'), '').trim();
  }

  function isOptionChecked(optionEl) {
    if (!optionEl) return false;
    const input = optionEl.querySelector?.('input[type="radio"], input[type="checkbox"]');
    if (input?.checked) return true;
    const cls = String(optionEl.className || '');
    if (/\b(is-checked|checked|selected|active|is-active|option-selected)\b/i.test(cls)) return true;
    if (optionEl.getAttribute?.('aria-checked') === 'true') return true;
    return Boolean(optionEl.querySelector?.('.is-checked, .checked, .selected, [aria-checked="true"]'));
  }

  function clickOption(optionEl) {
    const target = optionEl.matches?.('label, .el-radio, .el-checkbox')
      ? optionEl
      : optionEl.querySelector?.('label, .el-radio, .el-checkbox, input[type="radio"], input[type="checkbox"]') || optionEl;
    return safeClick(target);
  }

  function fillChoice(questionEl, answer, opts = {}) {
    const options = findOptionItems(questionEl);
    if (options.length === 0) return { ok: false, matched: 0, changed: 0, reason: 'no_options_found' };

    const wanted = parseChoiceAnswer(answer);
    if (wanted.length === 0) return { ok: false, matched: 0, changed: 0, reason: 'invalid_choice_answer' };

    const isMultiple = Boolean(opts.isMultiple || questionEl.querySelector?.('.list-unstyled-checkbox, input[type="checkbox"]'));
    let changed = 0;
    let matched = 0;

    options.forEach((optionEl, index) => {
      const key = getOptionKey(optionEl, index);
      const shouldCheck = wanted.includes(key);
      const alreadyChecked = isOptionChecked(optionEl);

      if (shouldCheck) {
        matched++;
        if (!alreadyChecked) {
          if (!opts.dryRun) clickOption(optionEl);
          changed++;
        }
      } else if (isMultiple && alreadyChecked && opts.syncUncheck) {
        if (!opts.dryRun) clickOption(optionEl);
        changed++;
      }
    });

    if (matched === 0) return { ok: false, matched: 0, changed: 0, reason: 'no_matching_option_label' };
    return { ok: true, matched, changed, wanted };
  }

  function setNativeValue(input, value) {
    const win = input?.ownerDocument?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
    const isTextarea = input?.tagName === 'TEXTAREA' || (win.HTMLTextAreaElement && input instanceof win.HTMLTextAreaElement);
    const proto = isTextarea ? win.HTMLTextAreaElement?.prototype : win.HTMLInputElement?.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor?.set) {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }
    const EventCtor = win.Event || Event;
    input.dispatchEvent(new EventCtor('input', { bubbles: true }));
    input.dispatchEvent(new EventCtor('change', { bubbles: true }));
    input.dispatchEvent(new EventCtor('blur', { bubbles: true }));
  }

  function isSubjectiveQuestion(questionEl) {
    const text = questionEl?.querySelector?.('.item-type')?.innerText || questionEl?.innerText || '';
    return /主观题|问答题|简答题|论述题|分析题|作文题/.test(text) ||
      Boolean(questionEl?.querySelector?.('[contenteditable="true"], .edui-editor, .ueditor, .ueditor-content'));
  }

  function getFillText(questionEl, result) {
    const answer = getResultAnswer(result);
    if (!isSubjectiveQuestion(questionEl)) return answer;

    const direct = result?.fillText ?? result?.subjectiveAnswer ?? result?.textAnswer;
    if (direct) return String(direct).trim();
    if (answer && !isPlaceholderAnswer(answer)) return answer;
    return getResultSolution(result) || answer;
  }

  function plainTextToEditorHtml(text) {
    const escapeHtml = value => String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const paragraphs = String(text || '')
      .replace(/\r\n/g, '\n')
      .split(/\n{2,}/)
      .map(part => part.trim())
      .filter(Boolean);

    if (paragraphs.length === 0) return '<p><br></p>';

    return paragraphs.map(part => {
      const lines = part.split(/\n/).map(line => escapeHtml(line.trim())).filter(Boolean);
      return `<p>${lines.join('<br>')}</p>`;
    }).join('');
  }

  function dispatchEditorEvents(node) {
    const EventCtor = node?.ownerDocument?.defaultView?.Event || Event;
    ['input', 'change', 'keyup', 'blur'].forEach(type => {
      node.dispatchEvent(new EventCtor(type, { bubbles: true }));
    });
  }

  function setContentEditableValue(editable, text) {
    editable.innerHTML = plainTextToEditorHtml(text);
    dispatchEditorEvents(editable);
  }

  function setIframeEditorValue(iframe, text) {
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc?.body) return false;
    doc.body.innerHTML = plainTextToEditorHtml(text);
    dispatchEditorEvents(doc.body);
    const EventCtor = iframe.ownerDocument?.defaultView?.Event || Event;
    iframe.dispatchEvent(new EventCtor('change', { bubbles: true }));
    return true;
  }

  function syncHiddenEditorFields(questionEl, text) {
    const html = plainTextToEditorHtml(text);
    const fields = Array.from(questionEl.querySelectorAll('textarea, input[type="hidden"]'))
      .filter(field => /ueditor|editor|answer|content|subject/i.test([field.id, field.name, field.className].join(' ')));

    fields.forEach(field => {
      const value = field.tagName === 'TEXTAREA' ? text : html;
      if ('value' in field) setNativeValue(field, value);
    });
  }

  function syncUEditorInstances(questionEl, text) {
    const html = plainTextToEditorHtml(text);
    const editorIds = Array.from(questionEl.querySelectorAll('[id]'))
      .map(node => node.id)
      .filter(id => /editor|ueditor/i.test(id));

    if (!hasWindow || !window.UE?.getEditor) return 0;

    let changed = 0;
    editorIds.forEach(id => {
      try {
        const editor = window.UE.getEditor(id);
        if (editor?.setContent) {
          editor.setContent(html);
          changed++;
        }
      } catch (_error) {
        // Ignore unregistered editor ids.
      }
    });
    return changed;
  }

  function fillRichTextEditor(questionEl, text) {
    if (!text) return false;
    const editables = Array.from(questionEl.querySelectorAll('[contenteditable="true"]'))
      .filter(node => !node.closest?.('.edui-toolbar'));
    const iframes = Array.from(questionEl.querySelectorAll('iframe'))
      .filter(iframe => {
        try {
          const src = String(iframe.getAttribute?.('src') || '');
          if (/blanks\/answer\/quiz/i.test(src)) return false;
          return Boolean((iframe.contentDocument || iframe.contentWindow?.document)?.body);
        } catch (_error) {
          return false;
        }
      });

    let changed = 0;
    editables.forEach(editable => {
      setContentEditableValue(editable, text);
      changed++;
    });
    iframes.forEach(iframe => {
      if (setIframeEditorValue(iframe, text)) changed++;
    });

    if (changed > 0) {
      syncHiddenEditorFields(questionEl, text);
      syncUEditorInstances(questionEl, text);
    }
    return changed > 0;
  }

  function getFillableInputs(container) {
    if (!container?.querySelectorAll) return [];
    return Array.from(container.querySelectorAll('textarea, input'))
      .filter(input => !/^(radio|checkbox|hidden|button|submit|reset)$/i.test(input.type || ''))
      .filter(isElementVisible);
  }

  function fillBlanks(questionEl, answer, opts = {}) {
    const inputs = getFillableInputs(questionEl);
    const editables = Array.from(questionEl.querySelectorAll('[contenteditable="true"]'))
      .filter(node => !node.closest?.('.edui-toolbar'));
    if (inputs.length === 0 && editables.length === 0) return false;

    const parts = splitBlankAnswer(answer, inputs.length || editables.length);
    let changed = 0;

    inputs.forEach((input, index) => {
      const value = parts[index] ?? parts[0] ?? '';
      if (!opts.dryRun) setNativeValue(input, value);
      changed++;
    });
    editables.forEach((editable, index) => {
      const value = parts[index] ?? parts[0] ?? '';
      if (!opts.dryRun) setContentEditableValue(editable, value);
      changed++;
    });

    return changed > 0;
  }

  function fillQuestion(questionEl, result) {
    if (!questionEl) return false;
    const answer = getFillText(questionEl, result);
    if (!answer) return false;

    if (!isSubjectiveQuestion(questionEl) && fillChoice(questionEl, answer).ok) return true;
    if (fillRichTextEditor(questionEl, answer)) return true;
    return fillBlanks(questionEl, answer);
  }

  // ============ Yuketang v2 Blank-Fill & 按钮定位 ============
  function findButtonByText(root, regex) {
    if (!root?.querySelectorAll) return null;
    const candidates = Array.from(root.querySelectorAll('button, a, div, span, li'));
    let best = null;
    for (const el of candidates) {
      if (isForbiddenSubmitElement(el)) continue;
      const text = String(el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 16 || !regex.test(text)) continue;
      if (!isElementVisible(el)) continue;
      // Prefer the deepest/most specific matching element (button/span/div leaf).
      const hasMatchingChild = Array.from(el.children || []).some(child => {
        const ct = String(child.innerText ?? child.textContent ?? '').replace(/\s+/g, ' ').trim();
        return regex.test(ct);
      });
      if (hasMatchingChild) continue;
      best = el;
      if (el.tagName === 'BUTTON' || el.tagName === 'A') return el;
    }
    return best;
  }

  function findBlankOpenTrigger(questionEl) {
    return findButtonByText(questionEl, BLANK_OPEN_TEXT_RE);
  }

  function findBlankSaveButton(doc) {
    return findButtonByText(doc, BLANK_SAVE_TEXT_RE);
  }

  function findBlankCloseButton(doc) {
    const byText = findButtonByText(doc, BLANK_CLOSE_TEXT_RE);
    if (byText) return byText;
    const icon = doc?.querySelector?.('.el-dialog__headerbtn, .el-dialog__close, .el-icon-close, .close-btn, .modal-close');
    if (icon && !isForbiddenSubmitElement(icon)) return icon;
    return null;
  }

  function findBlankIframeElements(docs) {
    const frames = [];
    for (const doc of docs) {
      if (!doc?.querySelectorAll) continue;
      for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
        const src = String(frame.getAttribute?.('src') || frame.src || '');
        let href = '';
        try { href = frame.contentWindow?.location?.href || ''; } catch (_err) { href = ''; }
        if (/\/blanks\/answer\/quiz/i.test(src) || /\/blanks\/answer\/quiz/i.test(href)) {
          frames.push(frame);
        }
      }
    }
    return frames;
  }

  function isBlankOverlayDoc(doc) {
    if (!doc) return false;
    const href = String(doc.location?.href || '');
    return /\/blanks\/answer\/quiz/i.test(href);
  }

  function extractProblemId(questionEl) {
    if (!questionEl) return null;
    const attrs = ['data-problem-id', 'data-question-id', 'data-exercise-id', 'data-id'];
    for (const attr of attrs) {
      const val = questionEl.getAttribute?.(attr);
      if (val) return String(val);
    }
    const frame = questionEl.querySelector?.('iframe[src*="blanks/answer/quiz"]');
    const src = frame?.getAttribute?.('src') || '';
    const match = src.match(/\/blanks\/answer\/quiz\/(\d+)/i);
    if (match) return match[1];
    return null;
  }

  function isFillableQuestionElement(el) {
    return Boolean(el?.querySelector?.('.item-body, .problem-body, .list-unstyled-radio, .list-unstyled-checkbox, .option-item, .choice-item, input, textarea, [contenteditable="true"], .edui-editor') ||
      findBlankOpenTrigger(el));
  }

  function collectQuestionElements(docs) {
    const all = [];
    const seen = new Set();
    for (const doc of docs) {
      if (!doc?.querySelectorAll) continue;
      if (isBlankOverlayDoc(doc)) continue;
      const groups = [
        Array.from(doc.querySelectorAll('.exercise-item')).filter(isFillableQuestionElement),
        Array.from(doc.querySelectorAll('.subject-item')).filter(isFillableQuestionElement).filter(el => !el.querySelector?.('.exercise-item')),
        Array.from(doc.querySelectorAll('.question-item, .question_item, .quiz-question, .quiz-item, [data-question-id]')).filter(isFillableQuestionElement)
      ];
      const chosen = groups.find(list => list.length > 0) || [];
      for (const el of chosen) {
        if (el.closest?.('#ykt-question-extractor')) continue;
        if (seen.has(el)) continue;
        // Dedupe parent/child duplicate matches.
        if (all.some(existing => existing.contains?.(el) || el.contains?.(existing))) continue;
        seen.add(el);
        all.push(el);
      }
    }
    return all;
  }

  function getVisibleQuestionElements() {
    return collectQuestionElements([document]);
  }

  // ============ 结构化题面提取 & 答题卡进度 ============
  function readHeaderProgress(documents) {
    const docs = Array.isArray(documents) && documents.length > 0 ? documents : getSearchDocumentsFromRoot(document);
    let best = { answered: null, total: null, raw_text: '', remaining_time: null };

    for (const doc of docs) {
      if (isBlankOverlayDoc(doc)) continue;
      let docFoundTotal = false;
      const nodes = doc.querySelectorAll ? Array.from(doc.querySelectorAll(PROGRESS_FAST_SELECTORS)).slice(0, 40) : [];
      for (const node of nodes) {
        if (node.closest?.('.subject-item, .exercise-item')) continue;
        const parsed = parseProgressText(String(node.innerText ?? node.textContent ?? ''));
        if (parsed.total !== null) {
          docFoundTotal = true;
          if (best.total === null || parsed.total > best.total) {
            best = Object.assign({}, parsed, {
              remaining_time: parsed.remaining_time || best.remaining_time
            });
          }
        } else if (!best.remaining_time && parsed.remaining_time) {
          best.remaining_time = parsed.remaining_time;
        }
      }
      if (!docFoundTotal && best.total === null && !best.remaining_time) {
        const parsed = parseProgressText(String(doc.body?.innerText ?? doc.body?.textContent ?? ''));
        if (parsed.total !== null) {
          best = Object.assign({}, parsed, {
            remaining_time: parsed.remaining_time || best.remaining_time
          });
        } else if (parsed.remaining_time) {
          best.remaining_time = parsed.remaining_time;
        }
      }
    }
    return best;
  }

  function isQuestionAnsweredFast(el) {
    const optEls = findOptionItems(el);
    if (optEls.some(isOptionChecked)) return true;
    const inlineInputs = getFillableInputs(el);
    if (inlineInputs.some(i => String(i.value || '').trim().length > 0)) return true;
    return SAVED_BADGE_RE.test(String(el.innerText ?? el.textContent ?? ''));
  }

  function countAnsweredQuestions(documents) {
    const els = collectQuestionElements(documents);
    let answered = 0;
    for (let i = 0; i < els.length; i++) {
      if (isQuestionAnsweredFast(els[i])) answered++;
    }
    return answered;
  }

  function indexQuestionElements(documents) {
    const questionEls = collectQuestionElements(documents);
    const indexed = new Array(questionEls.length);
    const byNumber = new Map();
    for (let i = 0; i < questionEls.length; i++) {
      const el = questionEls[i];
      const entry = { el, idx: i, info: inspectQuestionElement(el, i) };
      indexed[i] = entry;
      if (!byNumber.has(entry.info.question_number)) byNumber.set(entry.info.question_number, entry);
    }
    return { questionEls, indexed, byNumber };
  }

  function compactQuestion(q) {
    const out = {
      question_number: q.question_number,
      type: q.type,
      meta: q.meta,
      stem: q.stem,
      options: (q.options || []).map(o => (o.checked ? { label: o.label, text: o.text, checked: true } : { label: o.label, text: o.text })),
      answered: q.answered
    };
    if (q.problem_id) out.problem_id = q.problem_id;
    if (q.score !== null && q.score !== undefined) out.score = q.score;
    if (q.blank_count > 0) out.blank_count = q.blank_count;
    if (q.has_blank_trigger) out.has_blank_trigger = true;
    if (q.selected_answer) out.selected_answer = q.selected_answer;
    if (q.image_urls?.length) out.image_urls = q.image_urls;
    if (q.has_image) out.has_image = true;
    if (q.has_missing_glyph) out.has_missing_glyph = true;
    if (q.needs_screenshot) out.needs_screenshot = true;
    if (q.screenshot_reasons?.length) out.screenshot_reasons = q.screenshot_reasons;
    return out;
  }

  function getQuizProgress(documents) {
    const docs = Array.isArray(documents) && documents.length > 0 ? documents : getSearchDocumentsFromRoot(document);
    const bestProgress = readHeaderProgress(docs);
    const { indexed } = indexQuestionElements(docs);
    const items = indexed.map(({ info }) => ({
      question_number: info.question_number,
      problem_id: info.problem_id,
      type: info.type,
      answered: info.answered,
      selected_answer: info.selected_answer
    }));
    const answeredCount = items.reduce((acc, it) => acc + (it.answered ? 1 : 0), 0);

    if (bestProgress.total === null && items.length > 0) {
      bestProgress.total = items.length;
      bestProgress.answered = answeredCount;
    }

    return {
      progress: bestProgress,
      questions: items,
      answered_count: answeredCount,
      total_questions: items.length
    };
  }

  function inspectQuestionElement(el, idx) {
    const metaNode = el.querySelector?.('.item-type, .question-meta, .meta');
    const meta = String(metaNode?.innerText ?? metaNode?.textContent ?? '').replace(/\s+/g, ' ').trim() || `题 ${idx + 1}`;
    const qnum = parseQuestionNumber(meta, idx);
    const score = parseScoreFromMeta(meta);
    const problemId = extractProblemId(el);

    const bodyNode = el.querySelector?.('.problem-body .custom_ueditor_cn_body, .problem-body, .item-body h4, .question-content, .stem, .subject-content, .custom_ueditor_cn_body, h4') ||
      el.querySelector?.('.item-body');
    const stemRaw = String(bodyNode?.innerText ?? bodyNode?.textContent ?? '').replace(/\s+/g, ' ').trim();

    const optEls = findOptionItems(el);
    const options = optEls.map((optEl, optIdx) => {
      const label = getOptionKey(optEl, optIdx);
      const text = getOptionText(optEl, label);
      const checked = isOptionChecked(optEl);
      return { label, text, checked };
    });

    const inlineInputs = getFillableInputs(el);
    const hasBlankTrigger = Boolean(findBlankOpenTrigger(el));
    const underscoreCount = (stemRaw.match(/_{2,}|（\s{2,}）|\(\s{2,}\)/g) || []).length;
    let blankCount = inlineInputs.length || underscoreCount;
    const qtype = inferQuestionType(meta, stemRaw, options.length, blankCount || (hasBlankTrigger ? 1 : 0));
    if (qtype === 'blank' && blankCount === 0) blankCount = 1;

    const checkedLabels = options.filter(o => o.checked).map(o => o.label);
    const nonEmptyInputs = inlineInputs.map(i => String(i.value || '').trim()).filter(Boolean);
    const answered = checkedLabels.length > 0 ||
      nonEmptyInputs.length > 0 ||
      SAVED_BADGE_RE.test(String(el.innerText ?? el.textContent ?? ''));
    const selectedAnswer = checkedLabels.length > 0
      ? checkedLabels.join(',')
      : (nonEmptyInputs.length > 0 ? nonEmptyInputs.join(' | ').slice(0, 200) : '');

    const imgEls = Array.from(el.querySelectorAll?.('img') || []);
    const baseURI = el.ownerDocument?.baseURI || '';
    const imageUrls = [];
    for (const img of imgEls.slice(0, 20)) {
      const src = img.getAttribute?.('src') || img.src || '';
      if (!src) continue;
      try { imageUrls.push(new URL(src, baseURI).href); } catch (_err) { imageUrls.push(src); }
    }

    const hasEncryptedFont = Boolean(el.querySelector?.('.xuetangx-com-encrypted-font'));
    const hasCanvasOrSvg = Boolean(el.querySelector?.('canvas, svg.math, svg[class*="formula"], svg[class*="katex"]'));
    const screenshotFlags = detectNeedsScreenshot({
      stem: stemRaw,
      options,
      has_image: imageUrls.length > 0,
      has_canvas_or_svg: hasCanvasOrSvg,
      has_encrypted_font: hasEncryptedFont
    });

    return {
      question_number: qnum,
      index: idx,
      problem_id: problemId,
      type: qtype,
      score,
      meta,
      stem: stemRaw,
      options,
      blank_count: qtype === 'blank' ? blankCount : inlineInputs.length,
      has_blank_trigger: hasBlankTrigger,
      answered,
      selected_answer: selectedAnswer,
      image_urls: imageUrls,
      has_image: screenshotFlags.has_image,
      has_missing_glyph: screenshotFlags.has_missing_glyph,
      needs_screenshot: screenshotFlags.needs_screenshot,
      screenshot_reasons: screenshotFlags.screenshot_reasons
    };
  }

  function detectPageMode(url, docs) {
    const u = String(url || '');
    if (/\/v2\/web\/studentQuiz\//i.test(u)) return 'v2_student_quiz';
    if (/\/v2\/web\/cloud\/student\/exercise\//i.test(u)) return 'cloud_exercise';
    if (/examination\.xuetangx\.com\/result\//i.test(u)) return 'result_page';
    if (docs.some(d => d.querySelector?.('.problem_item .pptimg'))) return 'ppt_only';
    if (docs.some(d => d.querySelector?.('.subject-item, .exercise-item'))) return 'classic_exam';
    return 'unknown';
  }

  function extractQuizStructured(documents, options = {}) {
    const rootDoc = typeof document !== 'undefined' ? document : null;
    const docs = Array.isArray(documents) && documents.length > 0 ? documents : getSearchDocumentsFromRoot(rootDoc);
    const topDoc = docs[0] || rootDoc;
    const url = String(options.url || topDoc?.location?.href || '');
    const title = String(options.title || topDoc?.title || '');
    const frameUrls = docs.map(d => {
      try { return String(d.location?.href || ''); } catch (_err) { return ''; }
    }).filter(Boolean);

    const questionEls = collectQuestionElements(docs);
    const questions = questionEls.map((el, idx) => inspectQuestionElement(el, idx));
    const progress = readHeaderProgress(docs);
    const answeredCount = questions.reduce((acc, q) => acc + (q.answered ? 1 : 0), 0);
    if (progress.total === null && questions.length > 0) {
      progress.total = questions.length;
      progress.answered = answeredCount;
    }

    const warnings = [];
    const needsScreenshotCount = questions.filter(q => q.needs_screenshot).length;
    if (questions.length === 0) warnings.push('未在当前 DOM 及同源 iframe 中识别到题目；若页面含 PPT 卡片，可点击扩展图标提取截图。');
    if (needsScreenshotCount > 0) warnings.push(`有 ${needsScreenshotCount} 道题包含图片、公式或疑似加密字体，建议结合截图或向用户核对教材。`);

    const compact = Boolean(options.compact);
    const output = {
      schema_version: '1.0',
      site: 'yuketang',
      url,
      title,
      quiz_id: extractQuizIdFromUrl(url) || frameUrls.map(extractQuizIdFromUrl).find(Boolean) || null,
      mode: detectPageMode(url, docs),
      progress,
      questions: compact ? questions.map(compactQuestion) : questions,
      summary: {
        total_questions: questions.length,
        answered_count: answeredCount,
        unanswered_count: questions.length - answeredCount,
        needs_screenshot_count: needsScreenshotCount,
        frame_count: docs.length,
        warnings
      }
    };
    if (!compact || frameUrls.length > 1) {
      output.frame_urls = frameUrls;
    }

    if (options.cardsSummary) {
      output.cards_summary = options.cardsSummary;
    }
    return output;
  }

  // ============ v2 后台批量填答（含 nested blank iframe 等待与重试） ============
  async function fillBlankInV2(questionEl, docsProvider, answer, options = {}) {
    const startMs = Date.now();
    const saveBlanks = options.save_blanks !== false;
    const perTimeout = Math.max(1000, Math.min(Number(options.per_blank_timeout_ms || 15000), 45000));
    const maxRetries = Math.max(0, Math.min(Number(options.max_retries ?? 2), 3));
    const dryRun = Boolean(options.dry_run);

    // Case 1: Inline blank inputs exist directly inside the question card.
    const inlineInputs = getFillableInputs(questionEl);
    if (inlineInputs.length > 0) {
      const parts = splitBlankAnswer(answer, inlineInputs.length);
      if (!dryRun) {
        inlineInputs.forEach((input, idx) => setNativeValue(input, parts[idx] ?? parts[0] ?? ''));
      }
      let saved = false;
      if (!dryRun && saveBlanks) {
        const localSave = findBlankSaveButton(questionEl);
        if (localSave) {
          safeClick(localSave);
          saved = Boolean(await waitForCondition(
            () => SAVE_SUCCESS_RE.test(String(questionEl.innerText ?? questionEl.textContent ?? '')),
            docsProvider,
            Math.min(5000, perTimeout),
            300
          ));
        }
      }
      return {
        status: dryRun ? 'dry_run_ready' : (saved ? 'saved' : 'filled'),
        saved,
        matched_inputs: inlineInputs.length,
        blank_count: inlineInputs.length,
        elapsed_ms: Date.now() - startMs,
        reason: dryRun ? 'inline_blanks_ready' : (saved ? 'saved_inline' : 'filled_inline')
      };
    }

    // Case 2: Yuketang v2 opens nested iframe /v/index/blanks/answer/quiz/<problem_id>/<quiz_id> when clicking 作答.
    const trigger = findBlankOpenTrigger(questionEl);
    if (!trigger) {
      return {
        status: 'failed',
        saved: false,
        matched_inputs: 0,
        elapsed_ms: Date.now() - startMs,
        reason: 'blank_trigger_not_found'
      };
    }

    if (dryRun) {
      return {
        status: 'dry_run_ready',
        saved: false,
        matched_inputs: 0,
        elapsed_ms: Date.now() - startMs,
        reason: 'blank_modal_trigger_ready'
      };
    }

    let lastError = 'blank_iframe_timeout';
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const beforeFrames = new Set(findBlankIframeElements(docsProvider()));
      safeClick(trigger);

      const overlayInfo = await waitForCondition(
        () => {
          const allDocs = docsProvider();
          const blankFrames = findBlankIframeElements(allDocs);
          for (const frame of blankFrames) {
            if (beforeFrames.has(frame) && !isElementVisible(frame)) continue;
            let fdoc = null;
            try { fdoc = frame.contentDocument || frame.contentWindow?.document; } catch (_err) { continue; }
            if (!fdoc?.body) continue;
            const text = String(fdoc.body.innerText ?? fdoc.body.textContent ?? '');
            if (TRANSIENT_ERROR_RE.test(text)) return { kind: 'error', frame, doc: fdoc, text };
            const inputs = getFillableInputs(fdoc);
            if (inputs.length > 0 && (fdoc.readyState === 'complete' || !fdoc.readyState)) {
              return { kind: 'ready', frame, doc: fdoc, inputs };
            }
          }
          // Fallback: modal dialog inside same doc with fillable inputs.
          for (const d of allDocs) {
            const dialogs = Array.from(d.querySelectorAll?.('.el-dialog, .modal, [role="dialog"], .blank-dialog') || []);
            for (const dlg of dialogs) {
              if (!isElementVisible(dlg)) continue;
              const inputs = getFillableInputs(dlg);
              if (inputs.length > 0) return { kind: 'ready', frame: null, doc: d, container: dlg, inputs };
            }
          }
          return null;
        },
        docsProvider,
        perTimeout,
        400
      );

      if (!overlayInfo) {
        lastError = `blank_iframe_timeout_attempt_${attempt + 1}`;
        continue;
      }

      if (overlayInfo.kind === 'error') {
        lastError = 'blank_iframe_load_error';
        const retryBtn = findButtonByText(overlayInfo.doc, RETRY_TEXT_RE);
        if (retryBtn && attempt < maxRetries) {
          safeClick(retryBtn);
          await sleep(150);
          continue;
        }
        const closeBtn = findBlankCloseButton(overlayInfo.doc);
        if (closeBtn) safeClick(closeBtn);
        continue;
      }

      const targetContainer = overlayInfo.container || overlayInfo.doc;
      const inputs = overlayInfo.inputs;
      const parts = splitBlankAnswer(answer, inputs.length);
      inputs.forEach((input, idx) => {
        setNativeValue(input, parts[idx] ?? parts[0] ?? '');
      });

      let saved = false;
      let saveReason = 'filled_without_save';
      if (saveBlanks) {
        const saveBtn = findBlankSaveButton(targetContainer) || findBlankSaveButton(overlayInfo.doc);
        if (!saveBtn) {
          saveReason = 'save_button_not_found';
        } else {
          const initialDocs = docsProvider();
          const beforeHeader = readHeaderProgress(initialDocs);
          const useHeaderCount = beforeHeader.total !== null;
          const beforeCount = useHeaderCount ? beforeHeader.answered : countAnsweredQuestions(initialDocs);
          safeClick(saveBtn);
          const okSaved = await waitForCondition(
            () => {
              const docText = String(overlayInfo.doc.body?.innerText ?? overlayInfo.doc.body?.textContent ?? '');
              if (SAVE_SUCCESS_RE.test(docText)) return 'toast';
              if (overlayInfo.frame && !overlayInfo.frame.isConnected) return 'closed';
              if (beforeCount !== null) {
                const curDocs = docsProvider();
                const curCount = useHeaderCount ? readHeaderProgress(curDocs).answered : countAnsweredQuestions(curDocs);
                if (curCount !== null && curCount > beforeCount) return 'progress';
              }
              return null;
            },
            docsProvider,
            Math.min(8000, perTimeout),
            350
          );
          saved = Boolean(okSaved);
          saveReason = saved ? `saved_${okSaved}` : 'save_confirmation_timeout';
        }
      }

      // Close modal/overlay safely without calling window.history.back().
      const closeTarget = findBlankCloseButton(overlayInfo.doc) ||
        (overlayInfo.frame ? findBlankCloseButton(overlayInfo.frame.ownerDocument) : null);
      if (closeTarget && (!overlayInfo.frame || overlayInfo.frame.isConnected)) {
        safeClick(closeTarget);
        await waitForCondition(
          () => !overlayInfo.frame || !overlayInfo.frame.isConnected || !isElementVisible(overlayInfo.frame),
          docsProvider,
          3000,
          250
        );
      }

      return {
        status: saved ? 'saved' : 'filled',
        saved,
        matched_inputs: inputs.length,
        blank_count: inputs.length,
        attempts: attempt + 1,
        elapsed_ms: Date.now() - startMs,
        reason: saveReason
      };
    }

    return {
      status: 'failed',
      saved: false,
      matched_inputs: 0,
      attempts: maxRetries + 1,
      elapsed_ms: Date.now() - startMs,
      reason: lastError
    };
  }

  async function fillV2Quiz(documents, rawItems, options = {}) {
    const startMs = Date.now();
    assertNoAutoSubmit({ items: rawItems, options }, 'fill_v2_quiz');

    const dryRun = Boolean(options.dry_run);
    if (!dryRun && options.confirmed_by_user !== true) {
      const err = new Error('Confirm-First 拦截：非 dry_run 模式必须 confirmed_by_user=true');
      err.code = 'CONFIRMATION_REQUIRED';
      throw err;
    }

    const docsProvider = Array.isArray(documents) && documents.length > 0
      ? () => documents
      : () => getSearchDocumentsFromRoot(document);
    const items = normalizeResults(rawItems);
    const onlyUnanswered = options.only_unanswered !== false;
    const saveBlanks = options.save_blanks !== false;
    const initialDocs = docsProvider();
    const { indexed, byNumber } = indexQuestionElements(initialDocs);
    const beforeProgress = readHeaderProgress(initialDocs);
    if (beforeProgress.total === null && indexed.length > 0) {
      beforeProgress.total = indexed.length;
      beforeProgress.answered = indexed.reduce((acc, entry) => acc + (entry.info.answered ? 1 : 0), 0);
    }
    const receipts = [];

    const counts = {
      filled: 0,
      saved: 0,
      skipped_already_answered: 0,
      dry_run_ready: 0,
      failed: 0
    };

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const qnum = getResultOrder(item, i);
      const itemStart = Date.now();

      // O(1) lookup from pre-indexed question map, then positional fallback.
      const matchedEntry = byNumber.get(qnum) || indexed[qnum - 1] || null;
      const targetEl = matchedEntry ? matchedEntry.el : null;
      const targetInfo = matchedEntry ? matchedEntry.info : null;

      if (!targetEl || !targetInfo) {
        counts.failed++;
        receipts.push({
          question_number: qnum,
          type: item.type || 'unknown',
          status: 'failed',
          saved: false,
          reason: 'question_element_not_found',
          elapsed_ms: Date.now() - itemStart
        });
        continue;
      }

      if (onlyUnanswered && targetInfo.answered) {
        counts.skipped_already_answered++;
        receipts.push({
          question_number: qnum,
          problem_id: targetInfo.problem_id,
          type: targetInfo.type,
          status: 'skipped_already_answered',
          saved: false,
          reason: `already_answered:${targetInfo.selected_answer || 'yes'}`,
          elapsed_ms: Date.now() - itemStart
        });
        continue;
      }

      if (item.needs_user_info && !options.acknowledged_gaps && !dryRun) {
        counts.failed++;
        receipts.push({
          question_number: qnum,
          problem_id: targetInfo.problem_id,
          type: targetInfo.type,
          status: 'failed',
          saved: false,
          reason: 'needs_user_info_unresolved',
          elapsed_ms: Date.now() - itemStart
        });
        continue;
      }

      const rawAnswer = item.answer;
      const answerText = getResultAnswer(item);
      if (!answerText && !(Array.isArray(rawAnswer) && rawAnswer.length > 0)) {
        counts.failed++;
        receipts.push({
          question_number: qnum,
          problem_id: targetInfo.problem_id,
          type: targetInfo.type,
          status: 'failed',
          saved: false,
          reason: 'empty_answer',
          elapsed_ms: Date.now() - itemStart
        });
        continue;
      }

      const qtype = targetInfo.type !== 'unknown' ? targetInfo.type : String(item.type || 'unknown');
      if (qtype === 'single_choice' || qtype === 'multiple_choice' || qtype === 'judgement') {
        const res = fillChoice(targetEl, answerText, {
          isMultiple: qtype === 'multiple_choice',
          syncUncheck: !onlyUnanswered,
          dryRun
        });
        if (res.ok) {
          if (dryRun) {
            counts.dry_run_ready++;
            receipts.push({
              question_number: qnum,
              problem_id: targetInfo.problem_id,
              type: qtype,
              status: 'dry_run_ready',
              saved: false,
              reason: `would_select:${res.wanted.join(',')}`,
              elapsed_ms: Date.now() - itemStart
            });
          } else {
            counts.filled++;
            receipts.push({
              question_number: qnum,
              problem_id: targetInfo.problem_id,
              type: qtype,
              status: 'filled',
              saved: false,
              reason: `selected:${res.wanted.join(',')}`,
              elapsed_ms: Date.now() - itemStart
            });
          }
        } else {
          counts.failed++;
          receipts.push({
            question_number: qnum,
            problem_id: targetInfo.problem_id,
            type: qtype,
            status: 'failed',
            saved: false,
            reason: res.reason,
            elapsed_ms: Date.now() - itemStart
          });
        }
        continue;
      }

      if (qtype === 'blank' || targetInfo.has_blank_trigger) {
        const blankRes = await fillBlankInV2(targetEl, docsProvider, rawAnswer, {
          dry_run: dryRun,
          save_blanks: saveBlanks,
          per_blank_timeout_ms: options.per_blank_timeout_ms || Math.min(15000, Number(options.timeout_ms || 15000)),
          max_retries: options.max_retries ?? 2
        });
        if (blankRes.status === 'dry_run_ready') counts.dry_run_ready++;
        else if (blankRes.status === 'saved') counts.saved++;
        else if (blankRes.status === 'filled') counts.filled++;
        else counts.failed++;

        receipts.push(Object.assign({
          question_number: qnum,
          problem_id: targetInfo.problem_id,
          type: 'blank'
        }, blankRes));
        continue;
      }

      // Subjective / rich text fallback.
      if (dryRun) {
        const hasEditor = Boolean(targetEl.querySelector?.('[contenteditable="true"], .edui-editor, textarea, input'));
        if (hasEditor) {
          counts.dry_run_ready++;
          receipts.push({
            question_number: qnum,
            problem_id: targetInfo.problem_id,
            type: qtype,
            status: 'dry_run_ready',
            saved: false,
            reason: 'editor_ready',
            elapsed_ms: Date.now() - itemStart
          });
        } else {
          counts.failed++;
          receipts.push({
            question_number: qnum,
            problem_id: targetInfo.problem_id,
            type: qtype,
            status: 'failed',
            saved: false,
            reason: 'no_editor_found',
            elapsed_ms: Date.now() - itemStart
          });
        }
      } else {
        const ok = fillRichTextEditor(targetEl, getFillText(targetEl, item)) || fillBlanks(targetEl, answerText);
        if (ok) {
          counts.filled++;
          receipts.push({
            question_number: qnum,
            problem_id: targetInfo.problem_id,
            type: qtype,
            status: 'filled',
            saved: false,
            reason: 'editor_filled',
            elapsed_ms: Date.now() - itemStart
          });
        } else {
          counts.failed++;
          receipts.push({
            question_number: qnum,
            problem_id: targetInfo.problem_id,
            type: qtype,
            status: 'failed',
            saved: false,
            reason: 'fill_failed',
            elapsed_ms: Date.now() - itemStart
          });
        }
      }
    }

    const afterDocs = docsProvider();
    const afterProgress = readHeaderProgress(afterDocs);
    if (afterProgress.total === null && indexed.length > 0) {
      afterProgress.total = indexed.length;
      afterProgress.answered = dryRun ? beforeProgress.answered : countAnsweredQuestions(afterDocs);
    }
    return {
      ok: true,
      dry_run: dryRun,
      auto_submitted: false,
      elapsed_ms: Date.now() - startMs,
      before_progress: beforeProgress,
      after_progress: afterProgress,
      counts,
      receipts
    };
  }

  // ============ 原有回填入口（保持兼容） ============
  async function fillCloudExercise(results) {
    const originalOrder = getCurrentOrder();
    let filled = 0;
    let missed = 0;

    const ordered = results
      .map((result, index) => ({ result, order: getResultOrder(result, index), index }))
      .sort((a, b) => a.order - b.order);

    for (const item of ordered) {
      const navItem = getNavItem(item.order);
      if (!navItem) {
        missed++;
        continue;
      }

      if (getCurrentOrder() !== item.order) {
        const previousSignature = getQuestionSignature();
        safeClick(navItem);
        await waitForQuestionOrder(item.order, previousSignature);
      }

      await sleep(120);
      if (fillQuestion(getCurrentQuestionElement(), item.result)) {
        filled++;
      } else {
        missed++;
      }
      await sleep(180);
    }

    if (originalOrder && originalOrder !== getCurrentOrder()) {
      const backNav = getNavItem(originalOrder);
      if (backNav) safeClick(backNav);
    }

    return { filled, missed };
  }

  async function fillVisibleQuestions(results) {
    const questionEls = getVisibleQuestionElements();
    let filled = 0;
    let missed = 0;

    results.forEach((result, index) => {
      const order = getResultOrder(result, index);
      const questionEl = questionEls[order - 1] || questionEls[index];
      if (fillQuestion(questionEl, result)) {
        filled++;
      } else {
        missed++;
      }
    });

    return { filled, missed };
  }

  async function fillImportedResults(rawResults) {
    assertNoAutoSubmit(rawResults, 'fill_imported_results');
    const results = normalizeResults(rawResults);
    if (results.length === 0) {
      showToast('没有可导入的解题结果', 'error');
      return { filled: 0, missed: 0 };
    }

    showToast(`开始填入 ${results.length} 条解题结果，请不要切换页面`, 'info', 2500);

    const hasCloudNav = getNavItems().length > 0 && /\/v2\/web\/cloud\/student\/exercise\//.test(location.pathname);
    const stats = hasCloudNav ? await fillCloudExercise(results) : await fillVisibleQuestions(results);
    const type = stats.filled > 0 ? 'success' : 'error';
    showToast(`填入完成：成功 ${stats.filled} 题，未匹配 ${stats.missed} 题；未自动提交`, type, 5000);
    return stats;
  }

  // ============ 公开、解耦的纯前端 API (isolated world, 零网络调用) ============
  const assistantApi = {
    version: '1.0.0',
    autoSubmitDisabled: true,
    extractQuiz(options = {}) {
      const docs = getSearchDocumentsFromRoot(document);
      return extractQuizStructured(docs, Object.assign({
        cardsSummary: options.include_cards_summary ? (window.__YKT_LAST_CARDS_SUMMARY__ || null) : null
      }, options));
    },
    getProgress() {
      return getQuizProgress(getSearchDocumentsFromRoot(document));
    },
    proposeAnswers(items) {
      assertNoAutoSubmit(items, 'propose_answers');
      const list = normalizeResults(items);
      const { byNumber } = indexQuestionElements(getSearchDocumentsFromRoot(document));
      const diffRows = list.map((raw, idx) => {
        const qnum = getResultOrder(raw, idx);
        const q = byNumber.get(qnum)?.info;
        const confidence = ['high', 'medium', 'low'].includes(String(raw.confidence || '').toLowerCase())
          ? String(raw.confidence).toLowerCase()
          : 'medium';
        const needsUserInfo = Boolean(raw.needs_user_info);
        const flags = [];
        if (needsUserInfo) flags.push('needs_user_info');
        if (confidence === 'low') flags.push('low_confidence');
        if (q?.answered) flags.push('already_answered');
        if (q?.needs_screenshot) flags.push('needs_screenshot');
        const ansText = getResultAnswer(raw);
        if (q?.type === 'blank' && q.blank_count > 1) {
          const parts = splitBlankAnswer(raw.answer, q.blank_count);
          if (parts.length < q.blank_count) flags.push(`missing_blanks:${parts.length}/${q.blank_count}`);
        }
        return {
          question_number: qnum,
          type: q?.type || String(raw.type || 'unknown'),
          proposed_answer: ansText,
          current_answered: Boolean(q?.answered),
          current_selected: q?.selected_answer || '',
          confidence,
          needs_user_info: needsUserInfo,
          source_note: getResultSolution(raw),
          flags
        };
      });
      const hasGaps = diffRows.some(r => r.needs_user_info);
      return {
        ok: true,
        workflow_state: hasGaps ? 'awaiting_user_info' : 'awaiting_confirmation',
        items: list,
        summary: {
          total_proposed: diffRows.length,
          needs_user_info_numbers: diffRows.filter(r => r.needs_user_info).map(r => r.question_number),
          low_confidence_numbers: diffRows.filter(r => r.confidence === 'low').map(r => r.question_number),
          diff_rows: diffRows
        }
      };
    },
    async fillAnswers(items, options = {}) {
      assertNoAutoSubmit({ items, options }, 'api_fill_answers');
      const docs = getSearchDocumentsFromRoot(document);
      const hasCloudNav = getNavItems().length > 0 && /\/v2\/web\/cloud\/student\/exercise\//.test(location.pathname);
      if (hasCloudNav && !options.dry_run) {
        if (options.confirmed_by_user !== true) {
          const err = new Error('Confirm-First 拦截：非 dry_run 模式必须 confirmed_by_user=true');
          err.code = 'CONFIRMATION_REQUIRED';
          throw err;
        }
        const stats = await fillCloudExercise(normalizeResults(items));
        return {
          ok: true,
          dry_run: false,
          auto_submitted: false,
          counts: { filled: stats.filled, saved: 0, skipped_already_answered: 0, dry_run_ready: 0, failed: stats.missed },
          receipts: []
        };
      }
      return fillV2Quiz(docs, items, options);
    }
  };

  const exportsObj = {
    fillImportedResults,
    fillQuestion,
    getVisibleQuestionElements,
    parseChoiceAnswer,
    splitBlankAnswer,
    getResultOrder,
    setNativeValue,
    parseProgressText,
    inferQuestionType,
    detectNeedsScreenshot,
    isForbiddenSubmitElement,
    assertNoAutoSubmit,
    matchV2OptionElements,
    findBlankOpenTrigger,
    findBlankSaveButton,
    findBlankCloseButton,
    getSearchDocumentsFromRoot,
    readHeaderProgress,
    compactQuestion,
    getQuizProgress,
    extractQuizStructured,
    fillBlankInV2,
    fillV2Quiz,
    waitForCondition,
    assistantApi
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }

  if (hasWindow) {
    window.YktAnswerFiller = exportsObj;
    window.YktAssistantAPI = assistantApi;

    window.addEventListener('message', (event) => {
      const trustedWindows = window.__YKT_TRUSTED_RESULT_WINDOWS__;
      if (event.origin !== window.location.origin ||
          !trustedWindows?.has(event.source) ||
          event.data?.type !== IMPORT_MESSAGE_TYPE ||
          event.data?.source !== 'yuketang-assistant' ||
          !Array.isArray(event.data.results) ||
          event.data.results.length > 500) return;

      fillImportedResults(event.data.results).catch((error) => {
        console.error('导入解题结果失败', error);
        showToast(`导入解题结果失败：${error?.message || String(error)}`, 'error', 6000);
      });
    });
  }
})(typeof self !== 'undefined' ? self : globalThis);
