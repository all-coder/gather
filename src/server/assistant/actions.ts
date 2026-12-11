import type { SuggestedAction } from '../../shared/assistant.ts'
import type { PlanNode } from '../../shared/schema.ts'

export function followUpCatalog(selected: PlanNode | undefined): Record<string, SuggestedAction> {
  const subject = selected?.name ?? 'this event'
  const catalog: Record<string, SuggestedAction> = {
    conflicts: { label: 'Check overlapping assignments', prompt: `Check recorded overlapping assignments for ${subject}.` },
    commitments: { label: 'List outstanding commitments', prompt: `List outstanding commitments connected to ${subject}.` },
    responsibilities: { label: 'Show recorded responsibilities', prompt: `Who is responsible for ${subject}, based on recorded relationships?` }
  }
  if (selected && ['Person', 'Vendor'].includes(selected.kind)) {
    catalog.impact = { label: 'List affected activities', prompt: `If ${subject} becomes unavailable, which activities and tasks might be affected? Keep the analysis hypothetical.` }
    catalog.replacements = { label: 'Find potential replacement managers', prompt: `If ${subject} becomes unavailable, which recorded managers have explicit availability and no conflicting assignments during the affected slots? Do not assume missing availability or qualifications.` }
    catalog.coverage = { label: 'Check remaining personnel coverage', prompt: `If ${subject} becomes unavailable, which recorded personnel assignments would be lost and which have remaining recorded coverage?` }
  } else {
    catalog.availability = { label: 'Check manager availability', prompt: `Which recorded managers have explicit availability and no conflicting assignments during the scheduled slots for ${subject}?` }
  }
  return catalog
}
