import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from './ui'

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }): React.JSX.Element {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  useEffect(() => setStatus('idle'), [value])
  const copy = async (): Promise<void> => {
    try { await navigator.clipboard.writeText(value); setStatus('copied') }
    catch { setStatus('error') }
  }
  return <span className="copy-control"><Button variant="ghost" className="copy-button" aria-label={label} title={label} onClick={() => { void copy() }}>{status === 'copied' ? <Check size={14} /> : <Copy size={14} />}</Button><span className={status === 'error' ? 'copy-error' : 'sr-only'} role="status">{status === 'error' ? 'Copy unavailable. Select the text to copy.' : status === 'copied' ? 'Copied' : ''}</span></span>
}
