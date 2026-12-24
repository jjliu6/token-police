// Local-only scrape audit log helpers. This file is shared by the service
// worker and side panel; it performs no network I/O.
const CAPTURE_LOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const CAPTURE_LOG_MAX_ENTRIES = 5000;

function sanitizeSourceUrl(value) {
  if (!value) return '';
  try {
    const u = new URL(value);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch (e) {
    return '';
  }
}

function pruneCaptureLogs(logs, now) {
  now = now == null ? Date.now() : now;
  const cutoff = now - CAPTURE_LOG_MAX_AGE_MS;
  return (Array.isArray(logs) ? logs : [])
    .filter((entry) => entry && Number(entry.timestamp) >= cutoff)
    .sort((a, b) => Number(a.timestamp) - Number(b.timestamp))
    .slice(-CAPTURE_LOG_MAX_ENTRIES);
}

function captureLogsJson(logs) {
  return JSON.stringify((Array.isArray(logs) ? logs : []).slice()
    .sort((a, b) => Number(b.timestamp) - Number(a.timestamp)), null, 2);
}

function csvSafe(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function captureLogsCsv(logs) {
  const columns = [
    'timestamp', 'attempted_at', 'status', 'agent_id', 'agent_name', 'trigger', 'duration_ms',
    'reason', 'percent_left', 'limits', 'tokens_total', 'credits', 'plan',
    'source_url', 'extension_version', 'detail',
  ];
  const rows = (Array.isArray(logs) ? logs : []).slice()
    .sort((a, b) => Number(b.timestamp) - Number(a.timestamp))
    .map((entry) => columns.map((key) => {
      const value = key === 'limits' ? JSON.stringify(entry.limits || []) : entry[key];
      return csvSafe(value);
    }).join(','));
  return [columns.map(csvSafe).join(','), ...rows].join('\r\n');
}

// --- What a reading may carry as text ----------------------------------------
// A reading is numbers plus a few short labels. Anything a page could slip in
// as free text is checked against the shapes a quota page really shows before
// it is stored, logged or exported; what does not fit is recorded as unknown.

const QUOTA_RESET_WORDS = new Set((
  'in at on the and a an of by until resets reset left remaining about less than next this '
  + 'hour hours hr hrs h minute minutes min mins m second seconds sec secs s day days d week weeks month months '
  + 'today tomorrow tonight midnight noon now soon am pm a.m. p.m. '
  + 'monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun '
  + 'january february march april may june july august september october november december '
  + 'jan feb mar apr jun jul aug sep sept oct nov dec '
  + 'utc gmt pst pdt mst mdt cst cdt est edt bst cet cest ist sgt hkt jst aest aedt '
  + 'dans à a le la les et de du des dès jusqu reste restant restants restante restantes '
  + 'heure heures jour jours semaine semaines mois minuit midi demain aujourd hui '
  + 'lundi mardi mercredi jeudi vendredi samedi dimanche '
  + 'janvier février fevrier mars avril mai juin juillet août aout septembre octobre novembre décembre decembre '
  + 'réinitialisation réinitialise prochain prochaine'
).split(/\s+/));
const QUOTA_RESET_CJK = /^[0-9年月日号时時点點分秒周週天小钟鐘后後内內明今上午下星期一二三四五六七八九十两半个個约約剩余餘还還有将將于於重置刷新恢复復本次每的了在到起]+$/;

function quotaResetText(value) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text || text.length > 80) return null;
  const tokens = text.toLowerCase().split(/[\s,;:()（）·，。：'’]+/).filter(Boolean);
  if (!tokens.length || tokens.length > 16) return null;
  const fits = (raw) => {
    const tok = raw.replace(/\.$/, '');
    if (/^-?\d{1,4}$/.test(tok) || /^\d{1,2}(st|nd|rd|th|er|e)$/.test(tok)) return true;
    if (/^\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?$/.test(tok) || /^\d{4}-\d{2}-\d{2}$/.test(tok)) return true;
    if (/^\d{1,3}(h|hr|hrs|m|min|mins|d|s|am|pm|j)$/.test(tok) || /^\d{1,2}h\d{0,2}$/.test(tok)) return true;
    if (/^(utc|gmt)[+-]\d{1,2}$/.test(tok)) return true;
    if (QUOTA_RESET_WORDS.has(tok) || QUOTA_RESET_WORDS.has(raw)) return true;
    return QUOTA_RESET_CJK.test(tok);
  };
  return tokens.every(fits) ? text : null;
}

const quotaShortText = (value, shape, max) => {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text && text.length <= max && shape.test(text) ? text : null;
};

// A copy of a page's reading with every text field held to its shape.
function quotaCleanAgent(agent) {
  if (!agent || typeof agent !== 'object') return agent;
  const out = Object.assign({}, agent);
  const label = (v) => quotaShortText(v, /^[\p{L}\p{N} ()/&+.\-]+$/u, 48);
  if (Array.isArray(agent.limits)) {
    out.limits = agent.limits.filter((l) => l && typeof l === 'object').map((l) => Object.assign({}, l, {
      label: label(l.label) || '', resets_text: quotaResetText(l.resets_text),
    }));
  }
  // Query strings and fragments can hold anything; the address is kept without them.
  if ('capture_source_url' in agent) out.capture_source_url = sanitizeSourceUrl(agent.capture_source_url);
  if ('plan' in agent) out.plan = quotaShortText(agent.plan, /^[A-Za-z][A-Za-z0-9+ ]*$/, 24);
  if ('credits' in agent) out.credits = quotaShortText(agent.credits, /^[\d][\d,.]*$/, 18);
  if (Array.isArray(agent.breakdown)) {
    out.breakdown = agent.breakdown.filter((b) => b && typeof b === 'object')
      .map((b) => Object.assign({}, b, 'label' in b ? { label: label(b.label) || '' } : null, 'name' in b ? { name: label(b.name) || '' } : null));
  }
  return out;
}
