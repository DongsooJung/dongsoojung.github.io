(() => {
  /* 사이트 기본은 흰색(라이트)입니다. 다크는 사용자가 직접 고르는 옵션입니다. */
  const KEY = 'stargate-theme';
  const THEMES = ['dark', 'light', 'ocean', 'mono'];
  try {
    const saved = localStorage.getItem(KEY);
    const legacy = localStorage.getItem('reading-theme');
    const picked = THEMES.includes(saved)
      ? saved
      : (legacy === 'light' || legacy === 'dark' ? legacy : null);
    document.documentElement.dataset.theme = picked || 'light';
  } catch (_) {
    document.documentElement.dataset.theme = 'light';
  }
})();
