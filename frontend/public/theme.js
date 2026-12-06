// Apply the saved theme before first paint to avoid a flash of the wrong theme.
(function () {
  try {
    var stored = localStorage.getItem('droply-theme');
    var dark =
      stored === 'dark' ||
      (stored !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  } catch (e) {
    // Storage unavailable — CSS follows the system theme.
  }
})();
