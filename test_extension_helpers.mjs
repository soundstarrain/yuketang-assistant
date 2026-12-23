import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const filler = require('./answer_filler.js');
const promptIO = require('./prompt_io.js');

// Minimal mock DOM for testing extractQuizStructured & fillV2Quiz without a browser.
class MockEvent {
  constructor(type, opts = {}) {
    this.type = type;
    this.bubbles = Boolean(opts.bubbles);
  }
}

class MockElement {
  constructor(tagName, attrs = {}, text = '', ownerDocument = null) {
    this.tagName = tagName.toUpperCase();
    this.attributes = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.ownerDocument = ownerDocument;
    this._text = text;
    this._value = attrs.value || '';
    this.events = [];
    this.listeners = new Map();
    this.isConnected = true;
    this.checked = Boolean(attrs.checked);
    this.onClick = null;
    this.className = attrs.class || '';
    this.id = attrs.id || '';
    this.type = attrs.type || '';
    this.src = attrs.src || '';
    this.contentDocument = null;
    this.contentWindow = null;
  }

  get innerText() {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map(c => c.innerText)].filter(Boolean).join(' ');
  }
  set innerText(v) { this._text = String(v); }

  get textContent() { return this.innerText; }
  set textContent(v) { this._text = String(v); }

  get value() { return this._value; }
  set value(v) { this._value = String(v); }

  appendChild(child) {
    child.parentElement = this;
    child.ownerDocument = this.ownerDocument;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.isConnected = false;
    }
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  setAttribute(name, val) {
    this.attributes[name] = String(val);
    if (name === 'class') this.className = String(val);
    if (name === 'id') this.id = String(val);
    if (name === 'type') this.type = String(val);
    if (name === 'src') this.src = String(val);
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  closest(selector) {
    const parts = selector.split(',').map(s => s.trim());
    let cur = this;
    while (cur) {
      if (parts.some(sel => matchesSimple(cur, sel))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  matches(selector) {
    return selector.split(',').map(s => s.trim()).some(sel => matchesSimple(this, sel));
  }

  querySelectorAll(selector) {
    const selectors = selector.split(',').map(s => s.trim()).filter(Boolean);
    const out = [];
    const seen = new Set();
    const walk = (node) => {
      for (const child of node.children) {
        if (selectors.some(sel => matchesCompound(child, sel))) {
          if (!seen.has(child)) { seen.add(child); out.push(child); }
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  dispatchEvent(ev) {
    this.events.push(ev.type);
    const handlers = this.listeners.get(ev.type) || [];
    handlers.forEach(fn => fn(ev));
    return true;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  click() {
    this.events.push('click');
    if (typeof this.onClick === 'function') this.onClick(this);
  }

  getBoundingClientRect() {
    return { width: 100, height: 24, top: 0, left: 0 };
  }
}

function matchesSimple(el, sel) {
  if (!el || !sel) return false;
  if (sel === '*') return true;
  let rest = sel;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const idMatches = rest.match(/#[a-zA-Z0-9_-]+/g) || [];
  for (const idm of idMatches) {
    if (el.id !== idm.slice(1)) return false;
    rest = rest.replace(idm, '');
  }
  const attrMatches = rest.match(/\[[^\]]+\]/g) || [];
  for (const am of attrMatches) {
    const inner = am.slice(1, -1);
    const eqIdx = inner.indexOf('=');
    if (eqIdx === -1) {
      if (el.getAttribute(inner) === null) return false;
    } else {
      const k = inner.slice(0, eqIdx).trim();
      const op = k.endsWith('*') ? '*=' : '=';
      const attrName = op === '*=' ? k.slice(0, -1) : k;
      const v = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      const actual = el.getAttribute(attrName) || '';
      if (op === '*=' ? !actual.includes(v) : actual !== v) return false;
    }
    rest = rest.replace(am, '');
  }
  const clsMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) || [];
  const elClasses = String(el.className || '').split(/\s+/).filter(Boolean);
  for (const cm of clsMatches) {
    if (!elClasses.includes(cm.slice(1))) return false;
  }
  return true;
}

function matchesCompound(el, sel) {
  const parts = sel.split(/\s*>\s*|\s+/).filter(Boolean);
  if (parts.length === 1) return matchesSimple(el, parts[0]);
  if (!matchesSimple(el, parts[parts.length - 1])) return false;
  const hasDirect = sel.includes('>');
  let cur = el.parentElement;
  let idx = parts.length - 2;
  while (cur && idx >= 0) {
    if (matchesSimple(cur, parts[idx])) {
      idx--;
      if (idx < 0) return true;
    } else if (hasDirect) {
      return false;
    }
    cur = cur.parentElement;
  }
  return idx < 0;
}

function createMockDoc(url, title = 'Mock Quiz') {
  const doc = {
    location: { href: url, origin: new URL(url).origin },
    baseURI: url,
    title,
    readyState: 'complete',
    defaultView: {
      Event: MockEvent,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
    },
    documentElement: null,
    body: null,
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    querySelector(sel) { return this.body.querySelector(sel); }
  };
  doc.documentElement = new MockElement('html', {}, '', doc);
  doc.body = new MockElement('body', {}, '', doc);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

test('hard no-auto-submit guardrail blocks submit commands, keys, and buttons', () => {
  assert.throws(() => filler.assertNoAutoSubmit({ action: 'submit' }), /交卷/);
  assert.throws(() => filler.assertNoAutoSubmit({ final_submit: true }), /交卷/);
  assert.throws(() => filler.assertNoAutoSubmit({ command: '去交卷' }), /交卷/);
  assert.throws(() => filler.assertNoAutoSubmit({ note: '请点击确认交卷' }), /交卷/);
  assert.doesNotThrow(() => filler.assertNoAutoSubmit({ answer: 'HTTP submit method', note: 'user reviews manually' }));

  const doc = createMockDoc('https://www.yuketang.cn/v2/web/studentQuiz/123/1');
  const submitBtn = new MockElement('div', { class: 'btn-jiaojuan' }, '去交卷', doc);
  const saveBtn = new MockElement('div', { class: 'btn-save' }, '保存', doc);
  assert.equal(filler.isForbiddenSubmitElement(submitBtn), true);
  assert.equal(filler.isForbiddenSubmitElement(saveBtn), false);
});

test('pure parsing helpers handle choices, blanks, progress, types, and screenshot flags', () => {
  assert.deepEqual(filler.parseChoiceAnswer('A，C'), ['A', 'C']);
  assert.deepEqual(filler.parseChoiceAnswer('正确'), ['T']);
  assert.deepEqual(filler.splitBlankAnswer('alpha|beta', 2), ['alpha', 'beta']);
  assert.deepEqual(filler.splitBlankAnswer(['x', 'y'], 2), ['x', 'y']);

  const prog = filler.parseProgressText('答题卡 (12/23) 剩余时间 00:42:15');
  assert.equal(prog.answered, 12);
  assert.equal(prog.total, 23);
  assert.equal(prog.remaining_time, '00:42:15');

  assert.equal(filler.inferQuestionType('1. 多选题 (4分)', '', 4, 0), 'multiple_choice');
  assert.equal(filler.inferQuestionType('2. 填空题 (2分)', '____', 0, 1), 'blank');

  const flags = filler.detectNeedsScreenshot({ stem: '看图\uE001', options: [], has_image: true });
  assert.equal(flags.needs_screenshot, true);
  assert.equal(flags.has_image, true);
  assert.equal(flags.has_missing_glyph, true);
  assert.ok(flags.screenshot_reasons.includes('has_image'));
  assert.ok(flags.screenshot_reasons.includes('missing_or_pua_glyph'));

  const parsed = promptIO.parseImportedResultsText('```json\n{"items":[{"question_number":1,"answer":"B"}]}\n```');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].answer, 'B');
});

test('v2 studentQuiz extract + dry_run + Confirm-First gate + blank iframe retry/save/close', async () => {
  const topDoc = createMockDoc('https://www.yuketang.cn/v2/web/studentQuiz/4497988/1?is_chapter=1', '章节测验');
  const quizDoc = createMockDoc('https://www.yuketang.cn/v/quiz/quiz_result/4497988/', 'Quiz Result');

  // Attach quiz_result iframe inside topDoc.
  const quizFrame = new MockElement('iframe', { src: 'https://www.yuketang.cn/v/quiz/quiz_result/4497988/' }, '', topDoc);
  quizFrame.contentDocument = quizDoc;
  quizFrame.contentWindow = { document: quizDoc, location: quizDoc.location };
  topDoc.body.appendChild(quizFrame);

  // Progress bar in quizDoc.
  let answeredTotal = 1;
  const headerBar = new MockElement('div', { class: 'quiz-header' }, `答题卡 (${answeredTotal}/3) 剩余时间 00:35:00`, quizDoc);
  quizDoc.body.appendChild(headerBar);

  // Q1: already answered plain div single choice.
  const q1 = new MockElement('div', { class: 'subject-item', 'data-problem-id': '9001' }, '', quizDoc);
  q1.appendChild(new MockElement('div', { class: 'item-type' }, '1. 单选题 (2分)', quizDoc));
  q1.appendChild(new MockElement('div', { class: 'problem-body' }, '下面哪个是正确的？', quizDoc));
  const q1OptA = new MockElement('div', { class: 'option-item is-checked' }, 'A. 选项一', quizDoc);
  const q1OptB = new MockElement('div', { class: 'option-item' }, 'B. 选项二', quizDoc);
  q1.appendChild(q1OptA);
  q1.appendChild(q1OptB);
  quizDoc.body.appendChild(q1);

  // Q2: unanswered plain div single choice with image (needs_screenshot=true).
  const q2 = new MockElement('div', { class: 'subject-item', 'data-problem-id': '9002' }, '', quizDoc);
  q2.appendChild(new MockElement('div', { class: 'item-type' }, '2. 单选题 (2分)', quizDoc));
  const q2Body = new MockElement('div', { class: 'problem-body' }, '图中曲线峰值是多少？', quizDoc);
  q2Body.appendChild(new MockElement('img', { src: '/assets/chart.png' }, '', quizDoc));
  q2.appendChild(q2Body);
  const q2OptA = new MockElement('div', { class: 'option-item' }, 'A. 10', quizDoc);
  const q2OptB = new MockElement('div', { class: 'option-item' }, 'B. 20', quizDoc);
  q2OptB.onClick = () => { q2OptB.setAttribute('class', 'option-item is-checked'); answeredTotal++; headerBar.innerText = `答题卡 (${answeredTotal}/3) 剩余时间 00:35:00`; };
  q2.appendChild(q2OptA);
  q2.appendChild(q2OptB);
  quizDoc.body.appendChild(q2);

  // Q3: unanswered blank-fill opening nested iframe /v/index/blanks/answer/quiz/9003/4497988 with transient error on attempt 1.
  const q3 = new MockElement('div', { class: 'subject-item', 'data-problem-id': '9003' }, '', quizDoc);
  q3.appendChild(new MockElement('div', { class: 'item-type' }, '3. 填空题 (4分)', quizDoc));
  q3.appendChild(new MockElement('div', { class: 'problem-body' }, 'TCP 使用 ____ 次握手建立连接，____ 次挥手断开。', quizDoc));
  const openBlankBtn = new MockElement('div', { class: 'blank-btn' }, '作答', quizDoc);
  q3.appendChild(openBlankBtn);
  quizDoc.body.appendChild(q3);

  let blankAttempts = 0;
  let blankFrame = null;
  let filledValues = [];
  let savedClicked = false;
  let closedClicked = false;

  openBlankBtn.onClick = () => {
    blankAttempts++;
    if (blankFrame && blankFrame.isConnected) quizDoc.body.removeChild(blankFrame);
    blankFrame = new MockElement('iframe', { src: 'https://www.yuketang.cn/v/index/blanks/answer/quiz/9003/4497988' }, '', quizDoc);
    const bDoc = createMockDoc('https://www.yuketang.cn/v/index/blanks/answer/quiz/9003/4497988', 'Blank');
    if (blankAttempts === 1) {
      bDoc.body.appendChild(new MockElement('div', {}, '网络错误，请重试', bDoc));
      const retryBtn = new MockElement('div', {}, '重试', bDoc);
      retryBtn.onClick = () => {
        blankAttempts++;
        bDoc.body.children = [];
        mountReadyBlank(bDoc);
      };
      bDoc.body.appendChild(retryBtn);
    } else {
      mountReadyBlank(bDoc);
    }
    blankFrame.contentDocument = bDoc;
    blankFrame.contentWindow = { document: bDoc, location: bDoc.location };
    quizDoc.body.appendChild(blankFrame);
  };

  function mountReadyBlank(bDoc) {
    const t1 = new MockElement('textarea', { class: 'blank-input' }, '', bDoc);
    const t2 = new MockElement('textarea', { class: 'blank-input' }, '', bDoc);
    const saveBtn = new MockElement('div', { class: 'btn-save' }, '保存', bDoc);
    const closeBtn = new MockElement('div', { class: 'btn-close' }, '返回', bDoc);
    const statusTip = new MockElement('div', { class: 'save-tip' }, '', bDoc);
    saveBtn.onClick = () => {
      savedClicked = true;
      filledValues = [t1.value, t2.value];
      statusTip.innerText = '保存成功';
      answeredTotal++;
      headerBar.innerText = `答题卡 (${answeredTotal}/3) 剩余时间 00:34:55`;
    };
    closeBtn.onClick = () => {
      closedClicked = true;
      if (blankFrame) quizDoc.body.removeChild(blankFrame);
    };
    bDoc.body.appendChild(t1);
    bDoc.body.appendChild(t2);
    bDoc.body.appendChild(saveBtn);
    bDoc.body.appendChild(closeBtn);
    bDoc.body.appendChild(statusTip);
  }

  const docs = filler.getSearchDocumentsFromRoot(topDoc);
  assert.equal(docs.length, 2);

  // 1. Extract structured JSON
  const extracted = filler.extractQuizStructured(docs, { url: topDoc.location.href, title: topDoc.title });
  assert.equal(extracted.quiz_id, '4497988');
  assert.equal(extracted.mode, 'v2_student_quiz');
  assert.equal(extracted.questions.length, 3);
  assert.equal(extracted.questions[0].answered, true);
  assert.equal(extracted.questions[1].needs_screenshot, true);
  assert.equal(extracted.questions[1].image_urls[0], 'https://www.yuketang.cn/assets/chart.png');
  assert.equal(extracted.questions[2].blank_count, 2);

  const items = [
    { question_number: 1, type: 'single_choice', answer: 'B' },
    { question_number: 2, type: 'single_choice', answer: 'B' },
    { question_number: 3, type: 'blank', answer: ['三', '四'] }
  ];

  // 2. Non-dry_run without confirmed_by_user must throw
  await assert.rejects(() => filler.fillV2Quiz(docs, items, { dry_run: false, confirmed_by_user: false }), /Confirm-First/);

  // 3. dry_run succeeds without modifying DOM
  const dryRes = await filler.fillV2Quiz(docs, items, { dry_run: true, only_unanswered: true });
  assert.equal(dryRes.counts.skipped_already_answered, 1);
  assert.equal(dryRes.counts.dry_run_ready, 2);
  assert.equal(q2OptB.className, 'option-item');
  assert.equal(blankAttempts, 0);

  // 4. Confirmed fill executes in background, retries transient error, saves blanks, updates progress, closes modal safely
  const fillRes = await filler.fillV2Quiz(docs, items, {
    dry_run: false,
    confirmed_by_user: true,
    only_unanswered: true,
    save_blanks: true,
    per_blank_timeout_ms: 2000,
    max_retries: 2
  });
  assert.equal(fillRes.auto_submitted, false);
  assert.equal(fillRes.counts.skipped_already_answered, 1);
  assert.equal(fillRes.counts.filled, 1);
  assert.equal(fillRes.counts.saved, 1);
  assert.equal(fillRes.counts.failed, 0);
  assert.equal(savedClicked, true);
  assert.equal(closedClicked, true);
  assert.deepEqual(filledValues, ['三', '四']);
  assert.equal(fillRes.before_progress.answered, 1);
  assert.equal(fillRes.after_progress.answered, 3);
  assert.ok(blankAttempts >= 2);

  // 5. Compact extraction shrinks payload while preserving essential flags
  const fullBytes = Buffer.byteLength(JSON.stringify(extracted), 'utf8');
  const compact = filler.extractQuizStructured(docs, { url: topDoc.location.href, title: topDoc.title, compact: true });
  const compactBytes = Buffer.byteLength(JSON.stringify(compact), 'utf8');
  assert.ok(compactBytes < fullBytes, `expected compact (${compactBytes}) < full (${fullBytes})`);
  assert.equal(compact.questions[1].needs_screenshot, true);
  assert.equal(compact.questions[1].image_urls[0], 'https://www.yuketang.cn/assets/chart.png');
  assert.equal(compact.questions[2].blank_count, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(compact.questions[0], 'has_image'), false);

  // 6. readHeaderProgress targets header node without reading full body.innerText
  let bodyReads = 0;
  Object.defineProperty(quizDoc.body, 'innerText', {
    configurable: true,
    get() { bodyReads++; return 'should not read full body'; }
  });
  const fastProg = filler.readHeaderProgress([quizDoc]);
  assert.equal(fastProg.answered, 3);
  assert.equal(fastProg.total, 3);
  assert.equal(bodyReads, 0);
});
