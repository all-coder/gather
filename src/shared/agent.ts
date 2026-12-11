import { z } from 'zod'

const id = z.string().min(1).max(200)
const title = z.string().min(1).max(240)
export const interactionStatusSchema = z.enum(['pending', 'submitted', 'confirmed', 'cancelled', 'failed', 'stale'])
export const interactionValuesSchema = z.record(z.string(), z.union([z.string().max(4000), z.array(z.string().max(200)).max(80)]))
const base = { id, title, notice: z.string().max(500).optional(), sessionId: id.optional(), expiresAt: z.number().int().positive().optional(), submittedValues: interactionValuesSchema.optional(), status: interactionStatusSchema.default('pending') }
export const structuredOutputSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('message'), text: z.string().max(20000) }),
  z.object({ ...base, type: z.literal('selection'), multiple: z.boolean(), options: z.array(z.object({ label: title, value: id, description: z.string().max(1200).optional(), entityId: id.optional() })).min(1).max(80) }),
  z.object({ ...base, type: z.literal('input'), fields: z.array(z.object({ key: id, label: title, kind: z.enum(['text', 'email', 'date', 'datetime-local', 'number']), required: z.boolean(), value: z.union([z.string().max(2000), z.number().finite()]).transform(String).optional() })).min(1).max(12) }),
  z.object({ ...base, type: z.literal('table'), columns: z.array(title).max(12), rows: z.array(z.array(z.string().max(2000))).max(80) }),
  z.object({ ...base, type: z.literal('confirmation'), operationId: id, summary: z.array(z.string().max(2000)).max(100), warnings: z.array(z.string().max(1000)).max(80), queries: z.array(z.object({ purpose: title, cypher: z.string().max(12000), parameters: z.record(z.string(), z.unknown()) })).max(60) }),
  z.object({ ...base, type: z.literal('action_result'), operationId: id, success: z.boolean(), summary: z.array(z.string().max(2000)).max(100) }),
  z.object({ ...base, type: z.literal('email_draft'), recipientIds: z.array(id).max(60), to: z.array(z.email()).max(60), subject: title, body: z.string().max(16000) }),
  z.object({ ...base, type: z.literal('suggested_actions'), actions: z.array(z.object({ label: title, prompt: z.string().max(1000) })).max(5) }),
  z.object({ ...base, type: z.literal('graph_focus'), eventId: id, nodeId: id })
])
export type StructuredOutput = z.infer<typeof structuredOutputSchema>
export const interactionSchema = z.object({ id, sessionId: id, action: z.enum(['submit', 'confirm', 'cancel']), values: interactionValuesSchema.default({}) }).strict()
export type AgentInteraction = z.infer<typeof interactionSchema>
export const graphUpdateSchema = z.object({
  type: z.literal('graph_updated'), sessionId: id, operationId: id, eventId: id,
  affectedNodeIds: z.array(id), createdNodeIds: z.array(id), updatedNodeIds: z.array(id), removedNodeIds: z.array(id),
  createdRelationshipIds: z.array(id), updatedRelationshipIds: z.array(id), removedRelationshipIds: z.array(id), focusNodeId: id.optional()
})
export type GraphUpdate = z.infer<typeof graphUpdateSchema>
