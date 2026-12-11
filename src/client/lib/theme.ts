export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

// Keep this key and the accepted values aligned with public/theme.js.
export const themeStorageKey = 'gather.theme.v1'
export const systemThemeQuery = '(prefers-color-scheme: dark)'

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function readThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(themeStorageKey)
    return isThemePreference(stored) ? stored : 'system'
  } catch {
    const initial = document.documentElement.dataset.themePreference
    return isThemePreference(initial) ? initial : 'system'
  }
}

export function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = preference === 'system'
    ? (window.matchMedia(systemThemeQuery).matches ? 'dark' : 'light')
    : preference
  document.documentElement.dataset.themePreference = preference
  document.documentElement.dataset.theme = resolved
  return resolved
}
