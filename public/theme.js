// Apply the saved appearance before styles and the application can paint.
;(() => {
  let preference = 'system'
  try {
    const stored = localStorage.getItem('gather.theme.v1')
    if (stored === 'light' || stored === 'dark' || stored === 'system') preference = stored
  } catch {
    // System appearance remains available when storage is blocked.
  }
  const theme = preference === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : preference
  document.documentElement.dataset.themePreference = preference
  document.documentElement.dataset.theme = theme
})()
