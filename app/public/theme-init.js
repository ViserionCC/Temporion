// Setzt Theme und Akzentfarbe aus dem localStorage-Cache, bevor React rendert (kein Flackern).
// Die maßgeblichen Werte kommen aus /api/settings; dies ist nur ein Start-Cache.
(function () {
  try {
    var root = document.documentElement;
    var theme = localStorage.getItem('azb.theme') || 'system';
    var accent = localStorage.getItem('azb.accent');
    var dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) root.classList.add('dark');
    root.style.colorScheme = dark ? 'dark' : 'light';
    if (accent && /^#[0-9a-fA-F]{6}$/.test(accent)) {
      root.style.setProperty('--accent', accent);
      var n = parseInt(accent.slice(1), 16);
      var c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) {
        v = v / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      });
      var L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      root.style.setProperty('--accent-fg', (1.05 / (L + 0.05)) >= 3 || (1.05 / (L + 0.05)) >= ((L + 0.05) / 0.05) ? '#ffffff' : '#09090b');
    }
  } catch (e) {
    /* localStorage nicht verfügbar – Standardwerte bleiben aktiv */
  }
})();
