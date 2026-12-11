import { z } from 'zod'
import type { AssistantEvent } from '../../shared/assistant.ts'

const scalar = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()])
export const generatedQuerySchema = z.object({
  purpose: z.string().trim().min(1).max(500).transform((value) => value.slice(0, 100)), cypher: z.string().min(1).max(6000),
  parameters: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/), z.union([scalar, z.array(scalar).max(60)]))
}).strict()
export const queryPlanSchema = z.object({
  queries: z.array(generatedQuerySchema).max(4),
  analysis: z.object({
    mode: z.enum(['none', 'schedule', 'hypothetical']), unavailableIds: z.array(z.string().min(1).max(200)).max(5),
    focusIds: z.array(z.string().min(1).max(200)).max(8), includeCandidates: z.boolean()
  }).strict()
}).strict()
export type GeneratedQuery = z.infer<typeof generatedQuerySchema>
export type Emit = (event: AssistantEvent) => void
export class AssistantError extends Error {
  readonly code: string
  constructor(message: string, code = 'ASSISTANT_ERROR', options?: ErrorOptions) {
    super(message, options)
    this.name = 'AssistantError'
    this.code = code
  }
}
