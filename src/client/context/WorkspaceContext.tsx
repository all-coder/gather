import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { allNodes, type EventRecord, type PlanNode, type Snapshot } from '../../shared/schema'
import type { Page } from '../types/navigation'
import { getEventSnapshot, getWorkspace } from '../lib/api'
import { useAssistant, type AssistantState } from '../assistant/useAssistant'

interface Preferences { compactTables: boolean; showPlanningDate: boolean }
export type WorkspaceMode = 'default' | 'inspection' | 'assistant'
interface Workspace {
  snapshot: Snapshot | null; loading: boolean; error: string; refresh: () => Promise<void>
  event: EventRecord | undefined; selectEvent: (id: string) => void
  page: Page; navigate: (page: Page) => void; selectedId: string | null; selectNode: (id: string | null) => void
  openNode: (id: string) => void; acceptSnapshot: (snapshot: Snapshot, created?: boolean) => void
  trail: string[]; expandNode: (id: string) => void; goToLevel: (index: number) => void
  preferences: Preferences; savePreferences: (preferences: Preferences) => boolean
  mode: WorkspaceMode; closePanels: () => void; openInspector: () => void; openAssistant: () => void
  assistantContextId: string | null; assistant: AssistantState
}
const defaults: Preferences = { compactTables: false, showPlanningDate: true }
function readPreferences(): Preferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('gather.preferences.v1') ?? 'null')
    if (value && typeof value === 'object' && 'compactTables' in value && typeof value.compactTables === 'boolean') {
      return { compactTables: value.compactTables, showPlanningDate: 'showPlanningDate' in value && typeof value.showPlanningDate === 'boolean' ? value.showPlanningDate : true }
    }
  } catch {
    // use defaults when storage is unavailable
  }
  return defaults
}
const WorkspaceContext = createContext<Workspace | null>(null)
export function WorkspaceProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [eventId, setEventId] = useState('')
  const [page, setPage] = useState<Page>('Event Graph')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [mode, setMode] = useState<WorkspaceMode>('default')
  const [assistantContextId, setAssistantContextId] = useState<string | null>(null)
  const [trail, setTrail] = useState<string[]>([])
  const [preferences, setPreferences] = useState<Preferences>(readPreferences)
  const pending = useRef<AbortController | null>(null)
  const selectedEvent = useRef('')
  const refresh = useCallback(async (): Promise<void> => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError('')
    try {
      const workspace = await getWorkspace(controller.signal)
      const selected = workspace.data.events.find((item) => item.id === eventId) ?? workspace.data.events[0]
      const result = selected ? await getEventSnapshot(selected.id, controller.signal) : workspace
      if (!controller.signal.aborted) { selectedEvent.current = result.eventId ?? ''; setSnapshot(result) }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to load event data.')
    } finally { if (!controller.signal.aborted) setLoading(false) }
  }, [eventId])
  useEffect(() => { void refresh(); return () => pending.current?.abort() }, [refresh])
  const currentEventId = snapshot?.eventId
  const event = snapshot?.data.events.find((item) => item.id === currentEventId) ?? snapshot?.data.events[0]
  const selectNode = useCallback((id: string | null): void => {
    setSelectedId(id); setAssistantContextId(id)
    setMode((previous) => previous === 'assistant' ? previous : id ? 'inspection' : 'default')
  }, [])
  const closePanels = useCallback(() => setMode('default'), [])
  const openInspector = useCallback(() => setMode('inspection'), [])
  const openAssistant = useCallback(() => { setAssistantContextId(selectedId ?? trail.at(-1) ?? event?.id ?? null); setMode('assistant') }, [selectedId, trail, event?.id])
  const assistant = useAssistant(event?.id ?? '', assistantContextId)
  const selectEvent = useCallback((id: string): void => {
    if (id === selectedEvent.current) { setPage('Event Graph'); return }
    selectedEvent.current = id
    if (id !== eventId) { pending.current?.abort(); setEventId(id); setLoading(true) }
    setPage('Event Graph'); setSelectedId(null); setMode('default'); setAssistantContextId(null); setTrail([])
  }, [eventId])
  const navigate = useCallback((next: Page): void => { setPage(next) }, [])
  const openNode = useCallback((id: string): void => {
    setPage('Event Graph'); setSelectedId(id); setAssistantContextId(id)
    setMode((previous) => previous === 'assistant' ? previous : 'inspection')
    setTrail(id === selectedEvent.current ? [id] : [selectedEvent.current, id].filter(Boolean))
  }, [])
  const expandNode = useCallback((id: string): void => {
    setTrail((previous) => {
      const base = previous.length ? previous : [selectedEvent.current].filter(Boolean)
      const existing = base.indexOf(id)
      return existing >= 0 ? base.slice(0, existing + 1) : [...base, id]
    })
    setSelectedId(id); setAssistantContextId(id)
    setMode((previous) => previous === 'assistant' ? previous : 'inspection')
  }, [])
  const goToLevel = (index: number): void => {
    const target = trail[index] ?? event?.id ?? null
    setTrail((previous) => previous.slice(0, index + 1)); setSelectedId(null); setAssistantContextId(target)
    setMode((previous) => previous === 'assistant' ? previous : 'default')
  }
  const acceptSnapshot = useCallback((next: Snapshot, created = false): void => {
    if (!created && next.eventId !== selectedEvent.current) return
    pending.current?.abort(); setSnapshot(next); setError(''); setLoading(false)
    if (created && next.eventId) { selectedEvent.current = next.eventId; setEventId(next.eventId); setPage('Event Graph'); setSelectedId(null); setMode('default'); setAssistantContextId(null); setTrail([]) }
  }, [])
  const savePreferences = useCallback((next: Preferences): boolean => {
    setPreferences(next)
    try { localStorage.setItem('gather.preferences.v1', JSON.stringify(next)); return true } catch { return false }
  }, [])
  return <WorkspaceContext.Provider value={{ snapshot, loading, error, refresh, event, selectEvent, page, navigate, selectedId, selectNode, openNode, acceptSnapshot, trail, expandNode, goToLevel, preferences, savePreferences, mode, closePanels, openInspector, openAssistant, assistantContextId, assistant }}>{children}</WorkspaceContext.Provider>
}
export function useWorkspace(): Workspace {
  const context = useContext(WorkspaceContext)
  if (!context) throw new Error('WorkspaceProvider is required')
  return context
}
export function useNodes(): PlanNode[] {
  const { snapshot, event } = useWorkspace()
  return snapshot ? allNodes(snapshot.data).filter((node) => node.eventId === event?.id) : []
}
