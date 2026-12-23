// @ts-nocheck
/**
 * 雨课堂考试助手 - 公共 Confirm-First 审阅与回填面板（零网络请求、永不自动交卷）
 *
 * 适用于 PPTRenderer（23 张卡片视图）、QuestionRenderer 与 ResultRenderer。
 * 固定停靠在右下角，默认收起为小胶囊，不遮挡顶部工具栏与题目/卡片网格。
 * 仅通过 window.opener.postMessage 与打开本窗口的同源雨课堂页面通信。
 */

(function () {
  'use strict';

  if (window.__YKT_CONFIRM_PANEL__) return;
  window.__YKT_CONFIRM_PANEL__ = true;

  const WORKFLOW_LABELS = {
    idle: '待提取',
    extracted: '已提取题面',
    awaiting_user_info: '需补充教材资料',
    awaiting_confirmation: '待用户确认',
    filled_saved: '已填好已保存（请手动交卷）'
  };

  const pending = new Map();
  let seq = 0;
  let panelOpen = false;
  let currentQuiz = null;
  let currentProposal = null;
  let lastRenderedProposal = undefined;
  let workflowState = 'idle';
  let busy = false;

  function hasOpener() {
    try {
      return Boolean(window.opener && !window.opener.closed);
    } catch (_err) {
      return false;
    }
  }

  function callOpener(action, payload = {}, timeoutMs = 60000) {
    if (!hasOpener()) {
      return Promise.reject(new Error('未找到原雨课堂页面窗口，请从原页面重新点击插件图标打开'));
    }
    const requestId = `yktcp_${Date.now()}_${++seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('操作超时，请确认原页面仍然打开'));
      }, timeoutMs);
      pending.set(requestId, { resolve, reject, timer });
      window.opener.postMessage({
        type: 'YKT_ASSISTANT_API_REQUEST',
        source: 'yuketang-assistant-confirm-panel',
        requestId,
        action,
        payload
      }, window.location.origin);
    });
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== 'yuketang-assistant-host' || data.type !== 'YKT_ASSISTANT_API_RESPONSE') return;
    const entry = pending.get(data.requestId);
    if (!entry) return;
    pending.delete(data.requestId);
    clearTimeout(entry.timer);
    if (data.ok) entry.resolve(data.data);
    else entry.reject(new Error(data.error || '操作失败'));
  });

  function escapeText(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function showMsg(text, kind = 'info') {
    const el = document.getElementById('ykt-cp-msg');
    if (el) {
      el.textContent = text;
      el.dataset.kind = kind;
    }
    if (window.Notification && typeof window.Notification[kind] === 'function') {
      window.Notification[kind](text);
    }
  }

  function injectStyles() {
    if (document.getElementById('ykt-cp-style')) return;
    const style = document.createElement('style');
    style.id = 'ykt-cp-style';
    style.textContent = `
      #ykt-cp-root {
        position: fixed; right: 14px; bottom: 14px; z-index: 25000;
        font-family: "Microsoft YaHei", system-ui, -apple-system, sans-serif;
        font-size: 12px; color: #1f2937; display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
      }
      #ykt-cp-pill {
        display: inline-flex; align-items: center; gap: 8px; background: rgba(255,255,255,0.96);
        border: 1px solid #cbd5e1; border-radius: 999px; padding: 6px 12px; cursor: pointer;
        box-shadow: 0 4px 16px rgba(0,0,0,0.16); font-weight: 600; color: #0f172a;
      }
      #ykt-cp-pill:hover { background: #fff; }
      .ykt-cp-badge {
        padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
        background: #f1f5f9; color: #334155;
      }
      .ykt-cp-badge.warn { background: #fef3c7; color: #92400e; }
      .ykt-cp-badge.ready { background: #dbeafe; color: #1e40af; }
      .ykt-cp-badge.done { background: #dcfce7; color: #166534; }
      #ykt-cp-drawer {
        display: none; width: min(560px, calc(100vw - 28px)); max-height: min(72vh, 620px);
        background: #fff; border: 1px solid #cbd5e1; border-radius: 10px;
        box-shadow: 0 12px 36px rgba(15,23,42,0.24); flex-direction: column; overflow: hidden;
      }
      #ykt-cp-drawer.open { display: flex; }
      .ykt-cp-hdr {
        display: flex; justify-content: space-between; align-items: center;
        padding: 8px 12px; background: #f8fafc; border-bottom: 1px solid #e2e8f0;
      }
      .ykt-cp-body { padding: 10px 12px; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
      .ykt-cp-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .ykt-cp-btn {
        border: 1px solid #cbd5e1; background: #f8fafc; color: #0f172a;
        padding: 4px 9px; border-radius: 5px; font-size: 12px; cursor: pointer;
      }
      .ykt-cp-btn:hover { background: #e2e8f0; }
      .ykt-cp-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      .ykt-cp-btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
      .ykt-cp-btn.confirm { background: #16a34a; border-color: #16a34a; color: #fff; font-weight: 600; }
      .ykt-cp-input { width: 100%; box-sizing: border-box; border: 1px solid #cbd5e1; border-radius: 5px; padding: 6px; font-family: monospace; font-size: 11px; }
      .ykt-cp-table-wrap { max-height: 210px; overflow: auto; border: 1px solid #e2e8f0; border-radius: 6px; }
      table.ykt-cp-table { width: 100%; border-collapse: collapse; font-size: 11px; }
      table.ykt-cp-table th, table.ykt-cp-table td { padding: 4px 6px; border-bottom: 1px solid #e2e8f0; text-align: left; vertical-align: top; }
      table.ykt-cp-table th { background: #f8fafc; position: sticky; top: 0; }
      tr.ykt-cp-danger { background: #fef2f2; }
      tr.ykt-cp-warn { background: #fffbeb; }
      .ykt-cp-tag { display: inline-block; padding: 1px 5px; border-radius: 4px; font-size: 10px; background: #fef3c7; color: #92400e; margin-right: 3px; }
      .ykt-cp-tag.danger { background: #fee2e2; color: #991b1b; }
      #ykt-cp-msg { font-size: 11px; padding: 5px 8px; border-radius: 4px; background: #f1f5f9; color: #334155; }
      #ykt-cp-msg[data-kind="success"] { background: #dcfce7; color: #166534; }
      #ykt-cp-msg[data-kind="warn"] { background: #fef3c7; color: #92400e; }
      #ykt-cp-msg[data-kind="error"] { background: #fee2e2; color: #991b1b; }
    `;
    document.head.appendChild(style);
  }

  function parseAnswerText(rawText) {
    const text = String(rawText || '').trim();
    if (!text) throw new Error('请先粘贴答案 JSON');
    let parsed;
    if (window.YktPromptIO && typeof window.YktPromptIO.parseImportedResultsText === 'function') {
      parsed = window.YktPromptIO.parseImportedResultsText(text);
    } else {
      const obj = JSON.parse(text);
      parsed = Array.isArray(obj) ? obj : (obj.items || obj.results || obj.answers || []);
    }
    if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('未解析出有效答案项');
    return parsed.map((row, idx) => {
      const qnum = Number(row.question_number ?? row.order ?? row.no ?? row.number ?? (Number.isFinite(Number(row.id)) ? Number(row.id) + 1 : idx + 1));
      const answer = row.answer ?? row.result ?? '';
      return {
        question_number: qnum,
        type: String(row.type || 'unknown'),
        answer: Array.isArray(answer) ? answer.map(String) : String(answer ?? ''),
        confidence: ['high', 'medium', 'low'].includes(String(row.confidence || '').toLowerCase()) ? String(row.confidence).toLowerCase() : 'medium',
        needs_user_info: Boolean(row.needs_user_info),
        source_note: String(row.source_note ?? row.solution ?? row.explanation ?? '')
      };
    });
  }

  function badgeClass(wf) {
    if (wf === 'awaiting_user_info') return 'warn';
    if (wf === 'awaiting_confirmation') return 'ready';
    if (wf === 'filled_saved') return 'done';
    return '';
  }

  function buildDom() {
    if (document.getElementById('ykt-cp-root')) return;
    injectStyles();
    const root = document.createElement('div');
    root.id = 'ykt-cp-root';
    root.innerHTML = `
      <div id="ykt-cp-drawer" aria-label="Confirm-First 确认回填面板">
        <div class="ykt-cp-hdr">
          <strong>确认后回填 <span style="font-weight:400;color:#64748b;">（绝不自动交卷）</span></strong>
          <button type="button" class="ykt-cp-btn" id="ykt-cp-close">收起</button>
        </div>
        <div class="ykt-cp-body">
          <div class="ykt-cp-row" style="justify-content:space-between;">
            <div class="ykt-cp-row">
              <button type="button" class="ykt-cp-btn" id="ykt-cp-export">导出结构化题面 JSON</button>
              <label style="font-size:11px;color:#475569;"><input type="checkbox" id="ykt-cp-only-unanswered" checked> 仅填未答</label>
            </div>
            <span id="ykt-cp-wf" class="ykt-cp-badge">待提取</span>
          </div>
          <textarea id="ykt-cp-input" class="ykt-cp-input" rows="4" placeholder='粘贴 JSON 答案包，例如 {"items":[{"question_number":1,"type":"single_choice","answer":"A","confidence":"high","needs_user_info":false}]}'></textarea>
          <div class="ykt-cp-row" style="justify-content:flex-end;">
            <button type="button" class="ykt-cp-btn primary" id="ykt-cp-preview">加载到预览表</button>
          </div>
          <div id="ykt-cp-table-box"></div>
          <div class="ykt-cp-row" style="justify-content:space-between;">
            <button type="button" class="ykt-cp-btn" id="ykt-cp-dry-run" disabled>预览填充（不写入）</button>
            <button type="button" class="ykt-cp-btn confirm" id="ykt-cp-confirm" disabled>我已确认，填入并保存（不交卷）</button>
          </div>
          <div id="ykt-cp-msg" data-kind="info">提示：先导出题面给 AI 解答，粘贴答案包核对高亮警告后再确认填入。</div>
        </div>
      </div>
      <button type="button" id="ykt-cp-pill" title="打开/收起确认回填面板">
        <span>确认回填</span>
        <span id="ykt-cp-pill-wf" class="ykt-cp-badge">待提取</span>
      </button>
    `;
    document.body.appendChild(root);

    document.getElementById('ykt-cp-pill').onclick = () => {
      panelOpen = !panelOpen;
      render();
    };
    document.getElementById('ykt-cp-close').onclick = () => {
      panelOpen = false;
      render();
    };
    document.getElementById('ykt-cp-export').onclick = exportStructuredQuiz;
    document.getElementById('ykt-cp-preview').onclick = loadPreview;
    document.getElementById('ykt-cp-dry-run').onclick = () => runFill(true);
    document.getElementById('ykt-cp-confirm').onclick = () => runFill(false);
  }

  function setBusy(next) {
    busy = next;
    ['ykt-cp-export', 'ykt-cp-preview', 'ykt-cp-dry-run', 'ykt-cp-confirm'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = next;
    });
    if (!next) {
      const hasRows = Boolean(currentProposal?.items?.length);
      const dry = document.getElementById('ykt-cp-dry-run');
      const conf = document.getElementById('ykt-cp-confirm');
      if (dry) dry.disabled = !hasRows;
      if (conf) conf.disabled = !hasRows;
    }
  }

  function render() {
    buildDom();
    document.getElementById('ykt-cp-drawer').classList.toggle('open', panelOpen);
    const label = WORKFLOW_LABELS[workflowState] || workflowState;
    const cls = badgeClass(workflowState);
    const wf = document.getElementById('ykt-cp-wf');
    const pillWf = document.getElementById('ykt-cp-pill-wf');
    wf.textContent = label;
    wf.className = `ykt-cp-badge ${cls}`;
    pillWf.textContent = label;
    pillWf.className = `ykt-cp-badge ${cls}`;

    if (currentProposal !== lastRenderedProposal) {
      lastRenderedProposal = currentProposal;
      const box = document.getElementById('ykt-cp-table-box');
      const rows = currentProposal?.summary?.diff_rows || [];
      if (rows.length === 0) {
        box.innerHTML = '';
      } else {
        const trs = rows.map(row => {
          const danger = Boolean(row.needs_user_info) || (row.flags || []).some(f => String(f).startsWith('missing_blanks'));
          const warn = !danger && (row.confidence === 'low' || (row.flags || []).includes('needs_screenshot'));
          const tags = (row.flags || []).map(flag => {
            const isD = flag === 'needs_user_info' || String(flag).startsWith('missing_blanks');
            const txt = flag === 'needs_user_info' ? '需补充资料' : (flag === 'low_confidence' ? '低置信' : (flag === 'needs_screenshot' ? '需看图' : flag));
            return `<span class="ykt-cp-tag ${isD ? 'danger' : ''}">${escapeText(txt)}</span>`;
          }).join('');
          const cur = row.current_answered ? `已答${row.current_selected ? `(${row.current_selected})` : ''}` : '未答';
          return `<tr class="${danger ? 'ykt-cp-danger' : (warn ? 'ykt-cp-warn' : '')}">
            <td><b>${escapeText(row.question_number)}</b></td>
            <td>${escapeText(row.type)}</td>
            <td>${escapeText(cur)}</td>
            <td>${escapeText(row.proposed_answer || '(待补充)')}</td>
            <td>${escapeText(row.confidence)}</td>
            <td>${tags}${escapeText(row.source_note || '')}</td>
          </tr>`;
        }).join('');
        box.innerHTML = `<div class="ykt-cp-table-wrap"><table class="ykt-cp-table"><thead><tr><th>#</th><th>题型</th><th>当前</th><th>建议答案</th><th>置信</th><th>提醒</th></tr></thead><tbody>${trs}</tbody></table></div>`;
      }
    }

    if (!busy) {
      const hasRows = Boolean(currentProposal?.items?.length);
      document.getElementById('ykt-cp-dry-run').disabled = !hasRows;
      document.getElementById('ykt-cp-confirm').disabled = !hasRows;
    }
  }

  async function exportStructuredQuiz() {
    setBusy(true);
    try {
      const quiz = await callOpener('extract_quiz', { include_cards_summary: true });
      currentQuiz = quiz;
      workflowState = 'extracted';
      const jsonText = JSON.stringify(quiz, null, 2);
      const old = document.getElementById('ykt-cp-json-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'ykt-cp-json-modal';
      modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:35000;display:flex;align-items:center;justify-content:center;';
      modal.innerHTML = '<div style="background:#fff;width:min(860px,92vw);height:min(620px,84vh);padding:14px;border-radius:8px;display:flex;flex-direction:column;gap:8px;"><div style="display:flex;justify-content:space-between;align-items:center;"><strong>结构化题面 JSON</strong><div style="display:flex;gap:8px;"><button type="button" class="ykt-cp-btn primary" id="ykt-cp-copy-json">复制</button><button type="button" class="ykt-cp-btn" id="ykt-cp-close-json">关闭</button></div></div><textarea id="ykt-cp-json-area" style="flex:1;font-family:monospace;font-size:12px;"></textarea></div>';
      document.body.appendChild(modal);
      const area = document.getElementById('ykt-cp-json-area');
      area.value = jsonText;
      document.getElementById('ykt-cp-close-json').onclick = () => modal.remove();
      document.getElementById('ykt-cp-copy-json').onclick = async () => {
        area.select();
        try { await navigator.clipboard.writeText(jsonText); } catch (_err) { document.execCommand('copy'); }
        showMsg('已复制结构化题面 JSON', 'success');
      };
      showMsg(`已提取 ${quiz?.questions?.length || 0} 题${quiz?.summary?.needs_screenshot_count ? `（其中 ${quiz.summary.needs_screenshot_count} 题建议看图/教材）` : ''}`, 'success');
      render();
    } catch (err) {
      showMsg(`提取失败：${err.message}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function loadPreview() {
    setBusy(true);
    try {
      const items = parseAnswerText(document.getElementById('ykt-cp-input').value);
      const proposal = await callOpener('propose_answers', { items });
      currentProposal = proposal;
      workflowState = proposal.workflow_state || (items.some(i => i.needs_user_info) ? 'awaiting_user_info' : 'awaiting_confirmation');
      showMsg(workflowState === 'awaiting_user_info'
        ? '已加载预览，存在「需补充教材资料」题目，请核对后再操作'
        : `已加载 ${items.length} 条候选答案，请确认后再点击填入（不交卷）`, workflowState === 'awaiting_user_info' ? 'warn' : 'success');
      render();
    } catch (err) {
      showMsg(`解析失败：${err.message}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runFill(dryRun) {
    if (!currentProposal?.items?.length) return;
    const onlyUnanswered = Boolean(document.getElementById('ykt-cp-only-unanswered').checked);
    const missing = currentProposal.items.filter(it => it.needs_user_info).map(it => it.question_number);
    let acknowledgedGaps = false;
    if (!dryRun && missing.length > 0) {
      const ok = window.confirm(`第 ${missing.join(', ')} 题标记为「需补充教材资料」，确定仍要继续填入吗？（不会自动交卷）`);
      if (!ok) return;
      acknowledgedGaps = true;
    }
    setBusy(true);
    try {
      const res = await callOpener('fill_answers', {
        items: currentProposal.items,
        only_unanswered: onlyUnanswered,
        dry_run: dryRun,
        confirmed_by_user: !dryRun,
        acknowledged_gaps: acknowledgedGaps,
        save_blanks: true
      });
      const c = res?.counts || {};
      const prog = res?.after_progress?.total ? ` | 答题卡 ${res.after_progress.answered}/${res.after_progress.total}` : '';
      if (dryRun) {
        showMsg(`预览完成（未写入页面）：可填 ${c.dry_run_ready || 0}，跳过已答 ${c.skipped_already_answered || 0}，失败 ${c.failed || 0}${prog}`, 'info');
      } else {
        workflowState = 'filled_saved';
        showMsg(`已后台填入并保存（未交卷）：已填 ${c.filled || 0}，已保存填空 ${c.saved || 0}，跳过已答 ${c.skipped_already_answered || 0}，失败 ${c.failed || 0}${prog}`, c.failed ? 'warn' : 'success');
      }
      render();
    } catch (err) {
      showMsg(`${dryRun ? '预览' : '填入'}失败：${err.message}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  function init() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', init, { once: true });
      return;
    }
    render();
  }

  init();
})();
