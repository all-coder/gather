import { ArrowUpRight } from 'lucide-react'
import type { SuggestedAction } from '../../../shared/assistant'

export function AssistantSuggestions({ actions, disabled, send }: { actions: SuggestedAction[]; disabled: boolean; send: (prompt: string) => void }): React.JSX.Element {
  return <div className="suggested-prompts" aria-label="Read-only follow-up questions">{actions.map((action) => <button type="button" key={action.prompt} disabled={disabled} onClick={() => send(action.prompt)}>{action.label}<ArrowUpRight size={12} /></button>)}</div>
}
