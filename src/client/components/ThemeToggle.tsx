import { Monitor, Moon, Sun } from 'lucide-react'
import { useTheme } from '../context/ThemeContext'
import { Button } from './ui'

export function ThemeToggle(): React.JSX.Element {
  const { theme, resolvedTheme, setTheme, storageUnavailable } = useTheme()
  const Icon = theme === 'system' ? Monitor : theme === 'dark' ? Moon : Sun
  const next = resolvedTheme === 'dark' ? 'light' : 'dark'
  const label = `Theme: ${theme}${theme === 'system' ? ` (${resolvedTheme})` : ''}. Switch to ${next} theme.`

  return (
    <>
      <Button variant="ghost" className="icon-button theme-toggle" aria-label={label} title={`${label} Use Settings for system appearance.`} onClick={() => setTheme(next)}>
        <Icon size={19} aria-hidden="true" />
      </Button>
      <span className="sr-only" role="status">{storageUnavailable ? 'Theme applied for this session. Local storage is unavailable.' : ''}</span>
    </>
  )
}
