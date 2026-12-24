// The panel and dashboard follow one preference, including OS changes.
(() => {
  const light = window.matchMedia('(prefers-color-scheme: light)');
  let mode = 'system';
  function apply() {
    document.documentElement.dataset.theme = mode === 'dark' || mode === 'light'
      ? mode : light.matches ? 'light' : 'dark';
  }
  apply();
  light.addEventListener('change', apply);
  if (typeof chrome === 'undefined' || !chrome.storage) return;
  chrome.storage.local.get(['uiTheme'], ({ uiTheme }) => { mode = uiTheme; apply(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.uiTheme) { mode = changes.uiTheme.newValue; apply(); }
  });
})();
