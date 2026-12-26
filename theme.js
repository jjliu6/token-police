// The panel and dashboard follow one preference, defaulting to the classic Token Police dark cockpit.
(() => {
  const light = window.matchMedia('(prefers-color-scheme: light)');
  let mode = 'dark';
  function apply(nextMode) {
    if (nextMode !== undefined) mode = nextMode || 'dark';
    const resolved = mode === 'dark' || mode === 'light'
      ? mode
      : (mode === 'system' ? (light.matches ? 'light' : 'dark') : 'dark');
    document.documentElement.dataset.theme = resolved;
  }
  window.applyTheme = apply;
  apply('dark');
  light.addEventListener('change', () => apply());
  if (typeof chrome === 'undefined' || !chrome.storage) return;
  chrome.storage.local.get(['uiTheme'], ({ uiTheme }) => { apply(uiTheme || 'dark'); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.uiTheme) { apply(changes.uiTheme.newValue || 'dark'); }
  });
})();
