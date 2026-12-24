// Page Bridge (all_frames: false, document_idle)
// Handles:
// 1. Whole-conversation reading (scroll-to-top + restore, coverage verification,
//    branch signature, code fences, links, attachment names, streaming detection).
// 2. Non-intrusive per-answer anchor actions (Second opinion anchored to exact reply).
// 3. One-click "Bring back to [Source AI]" button next to matching completed target replies.
// 4. Safe Bring Back restoration on the source tab (verifies identity, branch, not streaming,
//    empty draft, async read-back; never overwrites or appends to existing drafts, never auto-sends).

(function initTokenPolicePageBridge() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window !== window.top) return;

  const TP_CONTROLS_SEL = 'button, [role="button"], [role="toolbar"], [role="menu"], script, style, noscript, template, svg, [hidden], [inert], .sr-only, .visually-hidden, .thinking-container, [data-tp-ui]';
  const TP_EARLIER_RE = /^(load|show|view|see)\s+(earlier|older|previous|more)(\s+(messages|history))?$|加载更早|显示更早|查看更早|更早的消息|加载更多|messages précédents|charger plus/i;
  const TP_STOP_RE = /^(stop|停止|arrêter|interrompre)/i;
  const TP_NOT_STOP_RE = /dictat|record|listen|voice|audio|shar|录音|听写|语音|朗读|分享|enregistr/i;
  const TP_DONE_RE = /copy|复制|copier|good response|bad response|thumb|regenerat|retry|重新生成|重试|réessayer|régénérer|share|分享/i;

  function detectSiteIdentity() {
    const loc = location;
    const h = (loc.hostname || '').toLowerCase();
    const p = loc.pathname || '/';
    if (h.includes('chatgpt.com')) {
      if (p.includes('/codex')) {
        const m = p.match(/\/codex\/tasks\/([A-Za-z0-9_-]+)/);
        return { site: 'codex', kind: 'code', name: 'Codex', virtual: false, conversationId: m ? m[1] : p };
      }
      const m = p.match(/\/c\/([A-Za-z0-9_-]+)/);
      return { site: 'chatgpt', kind: 'chat', name: 'ChatGPT', virtual: false, conversationId: m ? m[1] : (p !== '/' ? p : '') };
    }
    if (h.includes('claude.ai')) {
      if (/^\/code(\/|$)/.test(p)) {
        const m = p.match(/\/code\/([A-Za-z0-9_-]+)/);
        return { site: 'claude-code', kind: 'code', name: 'Claude Code', virtual: false, conversationId: m ? m[1] : p };
      }
      const m = p.match(/\/chat\/([A-Za-z0-9_-]+)/);
      return { site: 'claude-chat', kind: 'chat', name: 'Claude', virtual: false, conversationId: m ? m[1] : '' };
    }
    if (h.includes('grok.com')) {
      const m = p.match(/\/(?:c|chat)\/([A-Za-z0-9_-]+)/);
      return { site: 'grok-build', kind: 'chat', name: 'Grok', virtual: true, conversationId: m ? m[1] : (p !== '/' ? p : '') };
    }
    if (h.includes('gemini.google.com')) {
      const m = p.match(/\/app\/([A-Za-z0-9_-]+)/);
      return { site: 'gemini', kind: 'chat', name: 'Gemini', virtual: false, conversationId: m ? m[1] : '' };
    }
    if (h.includes('cursor.com')) {
      const m = p.match(/\/agents\/([A-Za-z0-9_-]+)/);
      return { site: 'cursor', kind: 'code', name: 'Cursor', virtual: false, conversationId: m ? m[1] : '' };
    }
    return { site: null, kind: 'chat', name: '', virtual: false, conversationId: '' };
  }

  function isElVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function isPageStreaming() {
    const busyNodes = document.querySelectorAll('[data-is-streaming="true"], .result-streaming, [data-testid="stop-button"], [data-testid*="stop-generat" i], [aria-busy="true"][data-testid="assistant-message"], button.stop');
    for (const n of busyNodes) {
      if (isElVisible(n)) return true;
    }
    const btns = document.querySelectorAll('button, [role="button"]');
    for (const b of btns) {
      if (!isElVisible(b) || b.closest('nav, aside, [data-tp-ui]')) continue;
      const lbl = ((b.getAttribute('aria-label') || '') || (b.textContent || '')).trim();
      if (lbl.length < 40 && TP_STOP_RE.test(lbl) && !TP_NOT_STOP_RE.test(lbl)) return true;
    }
    return false;
  }

  function readFencedText(root) {
    if (!root) return '';
    let out = '';
    const gap = (n) => {
      if (!out) return;
      const tail = out.length - out.replace(/\n+$/, '').length;
      if (tail < n) out = out.replace(/[ \t]+$/, '') + '\n'.repeat(n - tail);
    };
    const walk = (node, pre) => {
      if (!node) return;
      if (node.nodeType === 3) {
        if (pre) { out += node.nodeValue; return; }
        const s = node.nodeValue.replace(/\s+/g, ' ');
        out += /(^|\s)$/.test(out) ? s.replace(/^ /, '') : s;
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.matches && node.matches(TP_CONTROLS_SEL)) return;
      const css = typeof getComputedStyle === 'function' ? getComputedStyle(node) : { display: 'block', visibility: 'visible', whiteSpace: 'normal' };
      if (css.display === 'none' || css.visibility === 'hidden') return;
      const tag = node.tagName.toUpperCase();
      if (tag === 'BR') { out += '\n'; return; }
      if (tag === 'PRE') {
        const code = node.querySelector('code') || node;
        const lang = ((code.className || '').match(/language-([\w+#-]+)/) || [])[1] || '';
        gap(2);
        out += '```' + lang + '\n' + (code.textContent || '').replace(/\n+$/, '') + '\n```';
        gap(2);
        return;
      }
      const keep = /^(pre|break-spaces)/.test(css.whiteSpace || '');
      const block = !/^(inline|contents|none|ruby|table-cell)/.test(css.display || '');
      const wide = /^(P|H[1-6]|PRE|UL|OL|BLOCKQUOTE|TABLE|HR)$/.test(tag);
      if (block) gap(wide ? 2 : 1);
      if (tag === 'LI') {
        const list = node.parentElement;
        const ordered = list && list.tagName === 'OL';
        const items = list ? Array.from(list.children).filter((c) => c.tagName === 'LI') : [node];
        out += ordered ? ((Number(list.getAttribute('start')) || 1) + items.indexOf(node)) + '. ' : '- ';
      }
      const kids = (node.shadowRoot || node).childNodes || [];
      kids.forEach((c) => walk(c, keep));
      if (block) gap(wide ? 2 : 1);
    };
    walk(root, false);
    return out.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function readMessagesRaw(siteId) {
    if (typeof extractMessagesFor !== 'function') return [];
    const list = extractMessagesFor({ sourceAgent: siteId }, document) || [];
    return list.map((m, idx) => {
      const el = m.el || null;
      const text = el ? (readFencedText(el) || m.text || '') : (m.text || '');
      const domId = (el && (el.getAttribute('data-message-id') || el.getAttribute('data-testid') || el.id)) || `msg-${idx + 1}`;
      return {
        id: `${domId}#${idx + 1}`,
        role: m.role,
        text,
        files: Array.isArray(m.attachments) ? m.attachments : [],
        links: Array.isArray(m.links) ? m.links : [],
        el,
      };
    }).filter((m) => m.text || m.files.length || m.links.length);
  }

  function computeBranchSig(messages, anchor) {
    const slice = (messages || []).slice(0, anchor != null ? anchor : messages.length);
    const sigStr = slice.map((m, i) => `${i}:${m.role}:${(m.text || '').length}:${(m.text || '').slice(0, 32)}`).join('|');
    return typeof tpQuickHash === 'function' ? tpQuickHash(sigStr) : sigStr.slice(0, 64);
  }

  function findScrollAncestors(el) {
    const out = [];
    for (let p = el && el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (p.scrollHeight > p.clientHeight + 8) out.push(p);
    }
    return out;
  }

  function checkStartCoverage(identity, messages) {
    if (identity.virtual) return { start: 'unverified', why: 'virtual_list' };
    const btns = document.querySelectorAll('button, [role="button"], a');
    for (const b of btns) {
      if (!isElVisible(b) || b.closest('[data-tp-ui]')) continue;
      const txt = (b.innerText || b.textContent || '').trim();
      if (txt && txt.length < 60 && TP_EARLIER_RE.test(txt)) {
        return { start: 'unverified', why: 'more_available' };
      }
    }
    const first = messages[0] && messages[0].el;
    if (!first) return { start: 'reached', why: null };
    for (let p = first.parentElement; p; p = p.parentElement) {
      if (p.scrollTop > 8) return { start: 'unverified', why: 'not_at_top' };
    }
    const se = document.scrollingElement;
    if ((se && se.scrollTop > 8) || window.scrollY > 8) return { start: 'unverified', why: 'not_at_top' };
    const r = first.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= window.innerHeight) return { start: 'unverified', why: 'not_at_top' };
    return { start: 'reached', why: null };
  }

  async function readThreadWithScrollToTop(opts) {
    const identity = detectSiteIdentity();
    if (!identity.site) return { ok: false, reason: 'unsupported' };
    const initial = readMessagesRaw(identity.site);
    const firstEl = initial[0] && initial[0].el;
    const scrollers = findScrollAncestors(firstEl);
    const savedScrolls = scrollers.map((s) => ({ el: s, top: s.scrollTop }));
    const savedWinY = window.scrollY;

    // Scroll to top to load any lazy earlier messages, wait briefly if DOM grows, read AT THE TOP, then restore
    if (!opts || opts.scrollToTop !== false) {
      scrollers.forEach((s) => { s.scrollTop = 0; });
      if (window.scrollY > 0) window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 120));
    }

    const loaded = readMessagesRaw(identity.site);
    const coverage = checkStartCoverage(identity, loaded);
    const streaming = isPageStreaming();

    // Restore user's exact scroll position
    savedScrolls.forEach((s) => { try { s.el.scrollTop = s.top; } catch (e) {} });
    if (savedWinY > 0) { try { window.scrollTo(0, savedWinY); } catch (e) {} }

    const selection = (() => {
      try { return String((window.getSelection && window.getSelection().toString()) || '').trim(); } catch (e) { return ''; }
    })();

    const composer = typeof findComposer === 'function' ? findComposer() : null;
    const hasDraft = !!(composer && typeof composerText === 'function' && String(composerText(composer) || '').trim());

    let anchor = loaded.length;
    if (opts && opts.anchor != null) {
      anchor = Math.max(1, Math.min(loaded.length, Number(opts.anchor)));
    } else if (streaming && loaded.length && loaded[loaded.length - 1].role === 'assistant') {
      anchor = Math.max(0, loaded.length - 1);
    }

    const serializable = loaded.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      files: m.files,
      links: m.links,
    }));

    const repoCtx = typeof detectGithubContext === 'function'
      ? detectGithubContext({ sessionUrl: location.href, conversation: serializable })
      : { repository: '', pullRequest: '' };

    return {
      ok: true,
      sourceSite: identity.site,
      sourceName: identity.name,
      sourceKind: identity.kind,
      conversationId: identity.conversationId,
      sessionUrl: location.href,
      messages: serializable,
      anchor,
      streaming,
      coverage,
      selection,
      hasDraft,
      repository: repoCtx.repository || '',
      pullRequest: repoCtx.pullRequest || '',
      branchSig: computeBranchSig(serializable, anchor),
    };
  }

  function hasReplyDoneSignal(msg) {
    if (!msg || !msg.el) return false;
    const flag = msg.el.closest && msg.el.closest('[data-is-streaming]');
    if (flag && flag.getAttribute('data-is-streaming') === 'false') return true;
    const parent = msg.el.parentElement || msg.el;
    const btns = parent.querySelectorAll ? parent.querySelectorAll('button, [role="button"]') : [];
    for (const b of btns) {
      if (!isElVisible(b) || b.closest('pre, code, [data-tp-ui]')) continue;
      const lbl = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-testid') || ''} ${b.getAttribute('title') || ''} ${b.textContent || ''}`;
      if (TP_DONE_RE.test(lbl)) return true;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Fallback Modal (Copy Reply Safely Without Overwriting Any Draft)
  // -------------------------------------------------------------------------

  function showFallbackModal(title, reasonText, text) {
    const old = document.getElementById('tp-fallback-host');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = 'tp-fallback-host';
    host.setAttribute('data-tp-ui', '1');
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .backdrop{position:fixed;inset:0;background:rgba(12,24,28,.55);z-index:2147483646;display:grid;place-items:center;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
        .card{background:#fff;color:#18262a;border-radius:12px;padding:16px;width:min(440px,92vw);box-shadow:0 12px 36px rgba(0,0,0,.28);display:grid;gap:10px}
        @media(prefers-color-scheme:dark){.card{background:#182328;color:#eaf2f1;border:1px solid #304148}textarea{background:#10191d;color:#eaf2f1;border-color:#304148}}
        h3{margin:0;font-size:15px} p{margin:0;font-size:12px;opacity:.85}
        textarea{width:100%;min-height:130px;border:1px solid #cfd8dc;border-radius:8px;padding:8px;font:12px/1.45 ui-monospace,monospace;box-sizing:border-box}
        .row{display:flex;gap:8px;justify-content:flex-end}
        button{cursor:pointer;border:1px solid #cfd8dc;border-radius:7px;padding:7px 12px;font:inherit;background:transparent;color:inherit}
        .primary{background:#168066;color:#fff;border-color:#168066;font-weight:600}
      </style>
      <div class="backdrop" role="dialog" aria-modal="true">
        <div class="card">
          <h3></h3>
          <p></p>
          <textarea readonly></textarea>
          <div class="row">
            <button type="button" class="primary" id="copy">Copy text</button>
            <button type="button" id="close">Close</button>
          </div>
        </div>
      </div>`;
    shadow.querySelector('h3').textContent = title;
    shadow.querySelector('p').textContent = reasonText;
    const ta = shadow.querySelector('textarea');
    ta.value = text;
    shadow.getElementById('copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        shadow.getElementById('copy').textContent = 'Copied';
      } catch (e) {
        ta.select();
        try { document.execCommand('copy'); } catch (_) {}
      }
    });
    const dismiss = () => host.remove();
    shadow.getElementById('close').addEventListener('click', dismiss);
    shadow.querySelector('.backdrop').addEventListener('click', (e) => { if (e.target === e.currentTarget) dismiss(); });
    document.body.appendChild(host);
  }

  // -------------------------------------------------------------------------
  // One-Click "Bring back to [Source AI]" Bar on Target Tabs (R01–R04)
  // -------------------------------------------------------------------------

  let activeTabTasks = [];
  let bringBackMountedKey = '';

  function refreshTabTasks() {
    if (!chrome.runtime || !chrome.runtime.sendMessage) return;
    try {
      chrome.runtime.sendMessage({ type: 'tpGetTabTasks' }, (list) => {
        if (chrome.runtime.lastError || !Array.isArray(list)) return;
        activeTabTasks = list;
        syncBringBackBar();
      });
    } catch (e) {}
  }

  function syncBringBackBar() {
    const existing = document.getElementById('tp-bringback-host');
    const task = activeTabTasks.find((t) => t && t.sourceSite && t.type !== 'audit');
    if (!task) { if (existing) existing.remove(); bringBackMountedKey = ''; return; }
    const identity = detectSiteIdentity();
    const msgs = readMessagesRaw(identity.site);
    const assistants = msgs.filter((m) => m.role === 'assistant' && m.text.trim());
    const lastReply = assistants[assistants.length - 1];
    if (!lastReply || isPageStreaming()) {
      if (existing) existing.remove();
      bringBackMountedKey = '';
      return;
    }
    const doneConfirmed = hasReplyDoneSignal(lastReply) || msgs.length >= 2;
    if (!doneConfirmed) return;

    // Notify background once that reply is ready
    if (task.state !== 'reply_ready') {
      task.state = 'reply_ready';
      try {
        chrome.runtime.sendMessage({ type: 'tpTaskStatus', taskId: task.taskId, outcome: 'reply_ready' }, () => void chrome.runtime.lastError);
      } catch (e) {}
    }

    const key = `${task.taskId}:${lastReply.text.length}`;
    if (existing && bringBackMountedKey === key) return;
    if (existing) existing.remove();
    bringBackMountedKey = key;

    const srcMeta = typeof dispatchById === 'function' ? dispatchById(task.sourceSite) : null;
    const srcName = (srcMeta && srcMeta.name) || task.sourceSite;

    const host = document.createElement('div');
    host.id = 'tp-bringback-host';
    host.setAttribute('data-tp-ui', '1');
    host.style.cssText = 'margin:8px 0;display:block;';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .bar{display:inline-flex;align-items:center;gap:8px;background:#e7f5ee;color:#125c49;border:1px solid #8ad0b6;border-radius:10px;padding:6px 10px;font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.08)}
        button{cursor:pointer;background:#168066;color:#fff;border:0;border-radius:7px;padding:5px 10px;font:600 12px/1.3 inherit}
        button:hover{filter:brightness(1.06)}
        button:disabled{opacity:.55;cursor:not-allowed}
      </style>
      <div class="bar">
        <button type="button" id="bring">↩ Bring back to ${srcName.replace(/[<>&"]/g, '')}</button>
      </div>`;
    const btn = shadow.getElementById('bring');
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      btn.disabled = true;
      chrome.runtime.sendMessage({
        type: 'tpBringBack',
        taskId: task.taskId,
        replyText: lastReply.text,
      }, (res) => {
        if (chrome.runtime.lastError || !res || !res.ok) {
          btn.disabled = false;
          const fallback = (res && res.fallbackText) || lastReply.text;
          const reasonMap = {
            draft_kept: 'Your original conversation already has an unsent draft. Nothing was overwritten — copy the reply below.',
            source_closed: 'The original tab is closed. Copy the reply below to paste it manually.',
            source_navigated: 'The original tab navigated away from that conversation. Copy the reply below.',
            source_conversation_changed: 'The original tab is now on a different conversation. Copy the reply below.',
            branch_changed: 'The original conversation branch changed. Copy the reply below to avoid cross-wiring.',
            streaming: 'The original conversation is still generating. Copy the reply below or try again once it finishes.',
          };
          showFallbackModal(
            'Could not safely prefill original chat',
            reasonMap[res && res.reason] || 'Could not confirm safe prefill. No existing draft was modified.',
            fallback,
          );
          return;
        }
        host.remove();
        activeTabTasks = activeTabTasks.filter((t) => t.taskId !== task.taskId);
      });
    });

    if (lastReply.el && lastReply.el.parentElement) {
      lastReply.el.insertAdjacentElement('afterend', host);
    } else {
      document.body.appendChild(host);
    }
  }

  // -------------------------------------------------------------------------
  // Message Listener (tpReadThread, tpRestoreBringBack, tpPageContext)
  // -------------------------------------------------------------------------

  if (chrome.runtime && chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg.type !== 'string') return false;

      if (msg.type === 'tpReadThread') {
        readThreadWithScrollToTop(msg.opts || {})
          .then((res) => { try { sendResponse(res); } catch (e) {} })
          .catch(() => { try { sendResponse({ ok: false, reason: 'read_error' }); } catch (e) {} });
        return true;
      }

      if (msg.type === 'tpPageContext') {
        const identity = detectSiteIdentity();
        const msgs = identity.site ? readMessagesRaw(identity.site) : [];
        const selection = (() => {
          try { return String((window.getSelection && window.getSelection().toString()) || '').trim(); } catch (e) { return ''; }
        })();
        const lastRole = msgs.length ? msgs[msgs.length - 1].role : null;
        const matchingTask = activeTabTasks.find((t) => t && t.state === 'reply_ready' && t.sourceSite);
        sendResponse({
          ok: true,
          site: identity.site,
          name: identity.name,
          kind: identity.kind,
          conversationId: identity.conversationId,
          messageCount: msgs.length,
          lastRole,
          selectedText: selection,
          streaming: isPageStreaming(),
          matchingTask: matchingTask ? { taskId: matchingTask.taskId, sourceSite: matchingTask.sourceSite } : null,
        });
        return false;
      }

      if (msg.type === 'tpRestoreBringBack' && typeof msg.text === 'string') {
        const identity = detectSiteIdentity();
        if (msg.expectedConversationId && identity.conversationId && identity.conversationId !== msg.expectedConversationId) {
          sendResponse({ ok: false, reason: 'source_conversation_changed' });
          return false;
        }
        if (isPageStreaming()) {
          sendResponse({ ok: false, reason: 'streaming' });
          return false;
        }
        if (msg.expectedBranchSig) {
          const curMsgs = readMessagesRaw(identity.site);
          // Branch verification: check that the prefix up to original anchor still matches
          const sigFull = computeBranchSig(curMsgs);
          const prefixMatch = curMsgs.some((_, idx) => computeBranchSig(curMsgs, idx + 1) === msg.expectedBranchSig);
          if (curMsgs.length && sigFull !== msg.expectedBranchSig && !prefixMatch) {
            sendResponse({ ok: false, reason: 'branch_changed' });
            return false;
          }
        }
        if (typeof handleInPlaceFill === 'function') {
          handleInPlaceFill(msg.text).then((res) => {
            try { sendResponse(res); } catch (e) {}
          });
          return true;
        }
        sendResponse({ ok: false, reason: 'fill_unavailable' });
        return false;
      }

      return false;
    });
  }

  // Watch for completed target replies so Bring Back appears automatically
  refreshTabTasks();
  let syncTimer = null;
  const obs = new MutationObserver(() => {
    if (syncTimer) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncBringBackBar();
    }, 500);
  });
  if (document.body) obs.observe(document.body, { childList: true, subtree: true });
  setInterval(refreshTabTasks, 4000);
})();
