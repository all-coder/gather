import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type KeyboardEvent } from 'react'

const key = 'gather.assistant.width.v1'
export function useAssistantWidth(active: boolean) {
  const workspace = useRef<HTMLDivElement>(null)
  const [preferred, setPreferred] = useState(() => {
    try { const saved = Number(localStorage.getItem(key)); return saved >= 320 && saved <= 800 ? saved : 420 } catch { return 420 }
  })
  const [available, setAvailable] = useState(1200)
  const [dragging, setDragging] = useState(false)
  const pointer = useRef<{ id: number; right: number; element: HTMLElement } | null>(null)
  const maximum = Math.max(240, Math.min(800, available - (available > 760 ? 400 : 64)))
  const minimum = Math.min(320, maximum)
  const width = Math.min(maximum, Math.max(minimum, preferred))
  useEffect(() => {
    const element = workspace.current
    if (!element) return
    const observer = new ResizeObserver(() => setAvailable(element.clientWidth))
    setAvailable(element.clientWidth); observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => { try { localStorage.setItem(key, String(preferred)) } catch { /* preference is optional */ } }, [preferred])
  useEffect(() => {
    if (active) return
    const previous = pointer.current
    pointer.current = null
    if (previous?.element.hasPointerCapture(previous.id)) previous.element.releasePointerCapture(previous.id)
    document.body.classList.remove('assistant-resizing'); setDragging(false)
  }, [active])
  useEffect(() => () => { document.body.classList.remove('assistant-resizing'); pointer.current = null }, [])
  const stop = (): void => {
    const active = pointer.current
    pointer.current = null
    if (active?.element.hasPointerCapture(active.id)) active.element.releasePointerCapture(active.id)
    document.body.classList.remove('assistant-resizing'); setDragging(false)
  }
  return {
    workspace, dragging, style: { '--assistant-width': `${width}px` } as CSSProperties,
    handle: {
      role: 'separator' as const, tabIndex: 0, 'aria-orientation': 'vertical' as const,
      'aria-label': 'Resize assistant. Drag left to expand, or use arrow keys.',
      'aria-valuemin': minimum, 'aria-valuemax': maximum, 'aria-valuenow': width,
      onPointerDown: (event: PointerEvent<HTMLElement>): void => {
        if (event.button !== 0 || !workspace.current) return
        event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
        pointer.current = { id: event.pointerId, right: workspace.current.getBoundingClientRect().right, element: event.currentTarget }
        document.body.classList.add('assistant-resizing'); setDragging(true)
      },
      onPointerMove: (event: PointerEvent<HTMLElement>): void => {
        if (pointer.current?.id === event.pointerId) setPreferred(Math.max(minimum, Math.min(maximum, pointer.current.right - event.clientX)))
      },
      onPointerUp: stop, onPointerCancel: stop, onLostPointerCapture: stop,
      onKeyDown: (event: KeyboardEvent<HTMLElement>): void => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault(); event.stopPropagation()
        setPreferred(event.key === 'Home' ? minimum : event.key === 'End' ? maximum : Math.max(minimum, Math.min(maximum, width + (event.key === 'ArrowLeft' ? 24 : -24))))
      }
    }
  }
}
