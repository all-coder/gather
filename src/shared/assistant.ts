import { z } from 'zod'
import { graphUpdateSchema, interactionSchema, interactionValuesSchema, structuredOutputSchema } from './agent.ts'

const identifier = z.string().min(1).max(200)
export const actionSchema = z.object({ label: z.string().min(1).max(70), prompt: z.string().min(1).max(500) }).strict()
export type SuggestedAction = z.infer<typeof actionSchema>
export const assistantRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(4000), selectedId: identifier.nullable(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000), contextId: identifier.nullable().optional() }).strict()).max(32),
  conversationId: identifier.optional(), interaction: interactionSchema.optional()
}).strict()
export type AssistantRequest = z.infer<typeof assistantRequestSchema>
export const assistantQuerySchema = z.object({
  id: z.string(), purpose: z.string(), query: z.string(), parameters: z.record(z.string(), z.unknown()),
  rowCount: z.number().int().nonnegative(), durationMs: z.number().nonnegative(),
  results: z.array(z.record(z.string(), z.unknown())), limited: z.boolean(), previewTruncated: z.boolean(), mode: z.enum(['read', 'write']).optional()
})
export type AssistantQuery = z.infer<typeof assistantQuerySchema>
export const queryFailureSchema = z.object({ id: z.string(), purpose: z.string(), query: z.string(), parameters: z.record(z.string(), z.unknown()), message: z.string(), mode: z.enum(['read', 'write']).optional(), state: z.enum(['rejected', 'failed']).optional() })
export type AssistantQueryFailure = z.infer<typeof queryFailureSchema>
export const assistantEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agent_session'), sessionId: identifier }),
  z.object({ type: z.literal('structured_output'), output: structuredOutputSchema }),
  z.object({ type: z.literal('interaction_status'), id: identifier, status: z.enum(['submitted', 'confirmed', 'cancelled', 'failed', 'stale']), values: interactionValuesSchema.optional() }),
  graphUpdateSchema,
  z.object({ type: z.literal('status'), message: z.string(), queued: z.boolean().optional() }),
  z.object({ type: z.literal('cypher_started'), id: z.string(), purpose: z.string(), query: z.string(), parameters: z.record(z.string(), z.unknown()) }),
  assistantQuerySchema.extend({ type: z.literal('cypher_result') }),
  queryFailureSchema.extend({ type: z.literal('cypher_error') }),
  z.object({ type: z.literal('text_delta'), text: z.string() }),
  z.object({ type: z.literal('suggested_actions'), actions: z.array(actionSchema).max(3) }),
  z.object({ type: z.literal('error'), message: z.string() }),
  z.object({ type: z.literal('done'), cancelled: z.boolean(), calls: z.number().int().min(0).max(3) })
])
export type AssistantEvent = z.infer<typeof assistantEventSchema>
export const chatMessageSchema = z.object({
  id: z.string(), role: z.enum(['user', 'assistant']), text: z.string().max(20000),
  contextId: identifier.nullable().optional(),
  queries: z.array(assistantQuerySchema).max(100), actions: z.array(actionSchema).max(3),
  queryErrors: z.array(queryFailureSchema).max(80).optional(),
  components: z.array(structuredOutputSchema).max(40).optional(),
  error: z.string().optional(), interrupted: z.boolean().optional()
})
export type ChatMessage = z.infer<typeof chatMessageSchema>
export const conversationSchema = z.object({
  id: z.string(), eventId: identifier, title: z.string().max(80), updatedAt: z.string(), draft: z.string().max(4000),
  messages: z.array(chatMessageSchema).max(80)
})
export type Conversation = z.infer<typeof conversationSchema>
