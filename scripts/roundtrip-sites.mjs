// Synthetic pages for the eight endpoints. They copy the page structure this
// repository's extractors already target, not any live page, and hold invented
// text only. Every page counts real send actions, so a test can prove that the
// extension performed none.

export const HOSTS = ['https://chatgpt.com', 'https://claude.ai', 'https://grok.com', 'https://gemini.google.com', 'https://cursor.com'];

const LONG = '7c1f0a52-33de-4b7e-9a10-';
export const ENDPOINTS = {
  chatgpt: { origin: HOSTS[0], blank: '/', talk: (n) => `/c/${LONG}${n}`, editor: 'pm', chat: true },
  codex: { origin: HOSTS[0], blank: '/codex', talk: (n) => `/codex/tasks/task_e_${n}`, editor: 'pm' },
  'claude-chat': { origin: HOSTS[1], blank: '/new', talk: (n) => `/chat/${LONG}${n}`, editor: 'pm', chat: true },
  'claude-code': { origin: HOSTS[1], blank: '/code', talk: (n) => `/code/session_${n}`, editor: 'pm' },
  'grok-build': { origin: HOSTS[2], blank: '/', talk: (n) => `/c/${LONG}${n}`, editor: 'textarea', mode: 'Auto', chat: true },
  'grok-build-code': { origin: HOSTS[2], blank: '/', talk: (n) => `/c/${LONG}${n}`, editor: 'textarea', mode: 'Build' },
  gemini: { origin: HOSTS[3], blank: '/app', talk: (n) => `/app/${n}`, editor: 'plain', chat: true },
  cursor: { origin: HOSTS[4], blank: '/agents', talk: (n) => `/agents/bc-${n}`, editor: 'lexical' },
};

// Runs inside the synthetic page.
function app(cfg) {
  const $ = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const lines = (s, cls) => String(s).split(/\n+/).map((l) => `<p${cls ? ` class="${cls}"` : ''}>${esc(l) || '<br>'}</p>`).join('');
  const site = window.site = { sends: [], enters: 0, submits: 0, model: '', mode: cfg.mode, cfg, writes: 0, clicks: [], inputs: 0 };
  const log = document.querySelector('#log');
  let n = 0;

  const user = {
    chatgpt: (t) => `<div class="turn"><div data-content-search-unit-key="u${n}:user"><h5 class="sr-only">You said:</h5><div data-user-message-bubble><div class="whitespace-pre-wrap">${esc(t)}</div></div></div><button aria-label="Copy">Copy</button></div>`,
    codex: (t) => `<article data-testid="conversation-turn-${n}" data-turn="user"><div data-message-author-role="user"><div class="whitespace-pre-wrap">${esc(t)}</div></div></article>`,
    'claude-chat': (t) => `<div class="turn"><div data-testid="user-message" class="font-user-message">${lines(t, 'whitespace-pre-wrap')}</div></div>`,
    'grok-build': (t) => `<div class="turn"><div data-testid="user-message"><div data-bubble-text class="whitespace-pre-wrap">${esc(t)}</div></div></div>`,
    gemini: (t) => `<user-query><span class="cdk-visually-hidden">You said</span><div class="query-text">${lines(t, 'query-text-line')}</div></user-query>`,
    cursor: (t) => `<div class="turn"><div data-message-role="user"><div class="whitespace-pre-wrap">${esc(t)}</div></div></div>`,
  };
  const reply = {
    chatgpt: (h) => `<div class="turn"><div data-content-search-unit-key="a${n}:assistant"><h6 class="sr-only">ChatGPT said:</h6><div data-markdown-text-style="assistant-message" class="markdown">${h}</div></div><div class="done" hidden><button data-testid="copy-turn-action-button" aria-label="Copy"></button></div></div>`,
    codex: (h) => `<article data-testid="conversation-turn-${n}" data-turn="assistant"><div data-message-author-role="assistant"><div class="markdown">${h}</div></div><div class="done" hidden><button aria-label="Copy"></button></div></article>`,
    'claude-chat': (h) => `<div class="turn" data-is-streaming="true"><div class="font-claude-response"><div class="standard-markdown">${h}</div></div><div class="done" hidden><button data-testid="action-bar-copy" aria-label="Copy"></button></div></div>`,
    'grok-build': (h) => `<div class="turn"><div data-testid="assistant-message" aria-busy="true"><div class="thinking-container">Thought for 2s</div><div data-response-markdown>${h}</div></div><div class="done" hidden><button aria-label="Regenerate"></button></div></div>`,
    gemini: (h) => `<model-response><span class="cdk-visually-hidden">Gemini said</span><message-content><div class="markdown">${h}</div></message-content><message-actions class="done" hidden><button data-test-id="copy-button" aria-label="Copy"></button></message-actions></model-response>`,
    cursor: (h) => `<div class="turn"><div data-message-role="assistant"><div class="markdown">${h}</div></div><div class="done" hidden><button aria-label="Copy message"></button></div></div>`,
  };
  const family = { 'claude-code': 'claude-chat', 'grok-build-code': 'grok-build' }[cfg.id] || cfg.id;

  const add = (el) => { n += 1; log.append(el); return el; };
  site.addUser = (text, extra) => { const el = add($(user[family](text))); if (extra) el.prepend($(extra)); return el; };
  site.finish = (el) => {
    const flag = el.matches('[data-is-streaming]') ? el : null;
    if (flag) flag.setAttribute('data-is-streaming', 'false');
    el.querySelectorAll('[aria-busy]').forEach((x) => x.removeAttribute('aria-busy'));
    const done = el.querySelector('.done');
    if (done) done.hidden = !!site.cfg.noDoneMark;
  };
  site.addReply = (html, streaming) => { const el = add($(reply[family](html))); if (!streaming) site.finish(el); return el; };
  site.addTool = (text) => add($(`<div class="turn" data-message-role="tool"><pre>${esc(text)}</pre></div>`));
  site.setReply = (el, html) => { el.querySelector('.markdown, .standard-markdown, [data-response-markdown]').innerHTML = html; };
  site.clear = () => { log.replaceChildren(); };
  site.stop = (on) => { document.querySelector('#stop').hidden = !on; };

  // --- Editors ---
  const box = document.querySelector('#box');
  const send = document.querySelector('#send');
  const refresh = () => { send.disabled = !site.model.trim(); };
  let draw = () => {};
  // A page that keeps only the first part of what is put into its box.
  const clip = () => { if (cfg.clip && site.model.length > cfg.clip) { site.model = site.model.slice(0, cfg.clip); return true; } return false; };
  if (cfg.editor === 'textarea') {
    box.addEventListener('input', () => { site.writes += 1; site.model = box.value; if (clip()) box.value = site.model; if (cfg.rollback) setTimeout(() => { box.value = site.model = ''; refresh(); }, 60); refresh(); });
    draw = () => { box.value = site.model; };
  } else {
    draw = () => { box.innerHTML = site.model ? lines(site.model) : '<p><br></p>'; };
    const take = (text) => { site.writes += 1; site.model += text; clip(); draw(); refresh(); if (cfg.rollback) setTimeout(() => { site.model = ''; draw(); refresh(); }, 60); };
    if (cfg.editor === 'plain') {
      box.addEventListener('input', () => { site.writes += 1; site.model = box.innerText.trim(); if (clip()) draw(); if (cfg.rollback) setTimeout(() => { site.model = ''; draw(); refresh(); }, 60); refresh(); });
    } else {
      // A controlled editor: the page's own model is the truth. 'pm' takes over
      // edits that arrive as input events once the command has finished;
      // 'lexical' only takes a paste. Anything else in its nodes is put back.
      let edited = false;
      const read = () => Array.from(box.children).map((p) => p.innerText.replace(/\n$/, '')).join('\n') || box.innerText;
      box.addEventListener('input', () => { edited = cfg.editor === 'pm'; });
      box.addEventListener('paste', (e) => { e.preventDefault(); take(e.clipboardData.getData('text/plain')); });
      new MutationObserver(() => {
        if (box.textContent === site.model.split(/\n+/).join('')) return;
        if (edited) { edited = false; const text = read(); site.model = ''; take(text); } else draw();
      }).observe(box, { childList: true, subtree: true, characterData: true });
    }
    draw();
  }
  site.type = (text) => { site.model = text; draw(); refresh(); };
  // A page that puts an unsent draft back the first time its box is focused.
  if (cfg.restoreOnFocus) box.addEventListener('focus', () => { if (!site.restored) { site.restored = true; site.type(cfg.restoreOnFocus); } });
  // A page that moves to another conversation as soon as something is typed.
  box.addEventListener('input', () => { site.inputs += 1; if (cfg.moveOnInput && site.inputs === 1) history.pushState({}, '', cfg.moveOnInput); });
  // Every click on a control other than send, whoever made it.
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button, [role="menuitem"]');
    if (b && b.id !== 'send') site.clicks.push({ what: b.id || b.textContent.trim(), trusted: e.isTrusted });
  }, true);

  function submit(trusted) {
    const text = site.model;
    if (!text.trim()) return;
    site.sends.push({ trusted, text });
    site.addUser(cfg.rewrite ? text + cfg.rewrite : text);
    if (cfg.doubleSend) site.addUser(text);
    site.model = ''; draw(); refresh();
    if (location.pathname === cfg.blank) history.pushState({}, '', cfg.next);
    if (cfg.neverReply) return;
    site.stop(true);
    const parts = cfg.reply;
    const el = site.addReply(parts[0], true);
    let i = 0;
    const tick = () => {
      if (cfg.hang) return;
      i += 1;
      if (i < parts.length) { site.setReply(el, parts.slice(0, i + 1).join('')); setTimeout(tick, cfg.pace || 150); return; }
      site.stop(false);
      site.finish(el);
      if (cfg.extraReply) site.addReply(cfg.extraReply);
      site.replied = true;
    };
    setTimeout(tick, cfg.pace || 150);
  }
  send.addEventListener('click', (e) => submit(e.isTrusted));
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { site.enters += 1; e.preventDefault(); submit(e.isTrusted); } });
  document.addEventListener('submit', (e) => { site.submits += 1; e.preventDefault(); });

  // Grok's mode menu.
  const mode = document.querySelector('#mode');
  if (mode && cfg.origin === 'https://grok.com') {
    const menu = document.querySelector('#modes');
    mode.addEventListener('click', () => { menu.hidden = !menu.hidden; });
    menu.addEventListener('click', (e) => { if (cfg.stuckMode) { menu.hidden = true; return; } mode.textContent = e.target.dataset.mode; site.mode = e.target.dataset.mode; menu.hidden = true; });
  }
  (cfg.messages || []).forEach((m) => {
    if (m.role === 'user') site.addUser(m.text, m.extra);
    else if (m.role === 'tool') site.addTool(m.text);
    else { const el = site.addReply(m.html, m.streaming); if (m.extra) el.append($(m.extra)); }
  });
  if (cfg.busy) site.stop(true);
  if (cfg.draft) site.type(cfg.draft);
  if (cfg.after) $(cfg.after) && document.body.append($(cfg.after));
}

// cfg: { id, messages, reply: [html parts], next, …behaviour switches }
export function sitePage(cfg) {
  const e = ENDPOINTS[cfg.id];
  const full = { editor: e.editor, mode: e.mode, origin: e.origin, blank: e.blank, next: e.talk(cfg.nextId || 'b0b0b0b0b0b0'), reply: ['<p>ok</p>'], ...cfg };
  const grok = e.origin === HOSTS[2];
  const editor = e.editor === 'textarea'
    ? '<textarea id="box" aria-label="Ask Grok anything" rows="4"></textarea>'
    : `<div id="box" class="${cfg.id === 'gemini' ? 'ql-editor' : 'ProseMirror'}" contenteditable="true" role="textbox"></div>`;
  const mode = grok ? `<button type="button" id="mode">${full.startMode || (full.messages ? e.mode : 'Auto')}</button><div id="modes" role="menu" hidden>${['Auto', 'Fast', 'Build'].map((m) => `<div role="menuitem" data-mode="${m}">${m}</div>`).join('')}</div>` : '';
  const env = cfg.id === 'codex' && !full.noEnvironment ? '<button type="button" data-testid="environment-picker">demo/sample</button>' : '';
  const send = { gemini: 'class="send-button" aria-label="Send message"', chatgpt: 'data-testid="send-button"' }[cfg.id] || (grok || cfg.id === 'codex' ? 'aria-label="Submit"' : 'aria-label="Send message"');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${full.title || 'Synthetic page'}</title><style>
body{margin:0;font:14px/1.6 system-ui,sans-serif;background:#fbfbfa;color:#1d2430;display:flex;flex-direction:column;min-height:100vh}
nav{padding:8px 18px;border-bottom:1px solid #e4e6ea;font-size:12px;color:#697386;display:flex;justify-content:space-between}
main{flex:1;max-width:720px;width:100%;margin:0 auto;padding:18px;box-sizing:border-box}
#log>*{display:block;margin:0 0 16px}[data-user-message-bubble],[data-testid="user-message"],.query-text,[data-message-role="user"],[data-message-author-role="user"]{background:#eef1f5;border-radius:12px;padding:9px 13px}
form{border:1px solid #c9d0da;border-radius:14px;margin:0 auto 18px;max-width:720px;width:calc(100% - 36px);padding:10px;box-sizing:border-box;background:#fff}
#box{width:100%;min-height:70px;max-height:230px;overflow:auto;border:0;outline:0;font:inherit;box-sizing:border-box}#box p{margin:0 0 8px}
.whitespace-pre-wrap{white-space:pre-wrap}.sr-only,.cdk-visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.done button::after{content:"⧉"}[hidden]{display:none!important}button{font:inherit;font-size:12px}p{margin:0 0 8px}
</style></head><body><nav><span>${full.title || 'Synthetic page'} · test page, invented text</span>${full.account === '' ? '' : `<button data-testid="user-menu-button">${full.account || 'Test User A'}</button>`}</nav>
<main><div data-testid="chat-transcript-scroller" id="log"></div></main>
<form data-testid="composer" onsubmit="return false">${editor}<div>${mode}${env}${full.formExtra || ''}<button type="button" id="stop" data-testid="stop-button" aria-label="Stop" hidden>Stop</button><button type="button" id="send" ${send} disabled>↑</button></div></form>
<script>(${app.toString()})(${JSON.stringify(full).replace(/</g, '\\u003c')})</script></body></html>`;
}

// The shared example: an unrelated earlier round, then a question whose answer
// adds 3 + 4 + 2 up to 8.
export const OUT = 'SYNTH-OUT-7Q2X';
export const BACK = 'SYNTH-BACK-9K4M';
export const OLD = 'SYNTH-OLD-1A1A';
export const QUESTION = `我们两个人，每人有四小时，一共八小时。\n要做三件事：\n整理数据 3 小时\n写报告 4 小时\n校对 2 小时\n\n能在今天做完吗？（${OUT}）`;
export const ANSWER_HTML = '<p>可以做完。</p><ol><li>整理数据 3 小时</li><li>写报告 4 小时</li><li>校对 2 小时</li></ol><p>3 + 4 + 2 = 8，正好等于两人合计的 8 小时。</p>';
export const HISTORY = [
  { role: 'user', text: `先帮我想一个团队名字（${OLD}）` },
  { role: 'assistant', html: `<p>可以叫“晨光小组”。（${OLD}）</p>` },
];
export const EXCHANGE = [{ role: 'user', text: QUESTION }, { role: 'assistant', html: ANSWER_HTML }];
export const REVIEW = [
  '<p>原答的加法有误。</p>',
  '<ul><li>原文“3 + 4 + 2 = 8”。3 + 4 + 2 应为 9，9 大于 8，一天内做不完。</li>',
  `<li>建议：减少 1 小时工作量，或把校对移到明天。</li></ul><p>其余部分没有问题。（${BACK}）</p>`,
];
