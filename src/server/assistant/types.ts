import { z } from 'zod'
import type { AssistantEvent } from '../../shared/assistant.ts'

const scalar = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()])
export const maxReadQueries = 16
export const generatedQuerySchema = z.object({
  purpose: z.string().trim().min(1).max(500).transform((value) => value.slice(0, 100)), cypher: z.string().min(1).max(6000),
  parameters: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/), z.union([scalar, z.array(scalar).max(60)]))
}).strict()
export const queryPlanSchema = z.object({
  queries: z.array(generatedQuerySchema).max(maxReadQueries),
  responseMode: z.enum(['information', 'interactive', 'operation']).optional(),
  tools: z.array(z.unknown()).max(8).default([]),
  retrieval: z.object({
    mode: z.enum(['required', 'reuse', 'unnecessary']),
    reason: z.string().trim().min(1).max(2000),
    nodeIds: z.array(z.string()).max(60).default([]),
    relationshipIds: z.array(z.string()).max(120).default([]),
    fields: z.array(z.object({ nodeId: z.string(), properties: z.array(z.string()).min(1).max(40) }).strict()).max(60).default([])
  }).strict().optional(),
  analysis: z.object({
    mode: z.enum(['none', 'schedule', 'hypothetical']), unavailableIds: z.array(z.string().min(1).max(200)).max(5).default([]),
    focusIds: z.array(z.string().min(1).max(200)).max(8).default([]), includeCandidates: z.boolean()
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
