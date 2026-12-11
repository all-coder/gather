import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { applyTheme, isThemePreference, readThemePreference, systemThemeQuery, themeStorageKey, type ResolvedTheme, type ThemePreference } from '../lib/theme'

interface Appearance {
  theme: ThemePreference
  resolvedTheme: ResolvedTheme
  setTheme: (theme: ThemePreference) => void
  storageUnavailable: boolean
}

const ThemeContext = createContext<Appearance | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [theme, setPreference] = useState<ThemePreference>(readThemePreference)
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  )
  const [storageUnavailable, setStorageUnavailable] = useState(false)

  const setTheme = useCallback((next: ThemePreference): void => {
    setResolvedTheme(applyTheme(next))
    setPreference(next)
    try {
      localStorage.setItem(themeStorageKey, next)
      setStorageUnavailable(false)
    } catch {
      setStorageUnavailable(true)
    }
  }, [])

  useLayoutEffect(() => {
    const update = (): void => { setResolvedTheme(applyTheme(theme)) }
    update()
    if (theme !== 'system') return
    const system = window.matchMedia(systemThemeQuery)
    system.addEventListener('change', update)
    return () => system.removeEventListener('change', update)
  }, [theme])

  useEffect(() => {
    const sync = (event: StorageEvent): void => {
      if (event.key !== themeStorageKey && event.key !== null) return
      const next = isThemePreference(event.newValue) ? event.newValue : 'system'
      setResolvedTheme(applyTheme(next))
      setPreference(next)
      setStorageUnavailable(false)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  return <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme, storageUnavailable }}>{children}</ThemeContext.Provider>
}

export function useTheme(): Appearance {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('ThemeProvider is required')
  return context
}
