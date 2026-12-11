import { z } from 'zod'

const id = z.string().trim().min(1).max(200)
export const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}, 'Invalid calendar date')
export const localTime = z.string().refine((value) => /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) && calendarDate.safeParse(value.slice(0, 10)).success, 'Use YYYY-MM-DDTHH:mm')
export const kinds = ['Event', 'Department', 'Activity', 'Person', 'Vendor', 'Task', 'Resource', 'Commitment', 'Message'] as const
export const statuses = ['draft', 'pending', 'confirmed', 'active', 'blocked', 'fulfilled', 'complete', 'resolved', 'archived'] as const
export const availabilitySlotSchema = z.object({
  startAt: localTime, endAt: localTime, status: z.enum(['available', 'unavailable', 'unknown']),
  note: z.string().max(200).optional()
}).refine((slot) => slot.endAt > slot.startAt, 'Availability end must follow start')
const contactFields = {
  email: z.union([z.email(), z.literal('')]).optional(), phone: z.string().max(80).optional(),
  role: z.string().max(180).optional(), personType: z.enum(['coordinator', 'manager', 'volunteer', 'instructor', 'personnel']).optional(),
  services: z.string().max(1500).optional(), responsibilities: z.string().max(2000).optional(),
  availability: z.string().max(1000).optional(), availabilitySlots: z.array(availabilitySlotSchema).max(60).optional(),
  requirements: z.string().max(2000).optional()
}
export const nodeSchema = z.object({
  id, eventId: id, kind: z.enum(kinds), name: z.string().trim().min(1).max(180),
  status: z.enum(statuses), description: z.string().max(6000).default(''), ...contactFields,
  startAt: localTime.optional(), endAt: localTime.optional(), dueAt: localTime.optional(),
  capacity: z.number().int().positive().max(10000).optional(),
  unread: z.boolean().optional(), receivedAt: localTime.optional(), revision: z.number().int().nonnegative().default(0)
})
export const eventSchema = nodeSchema.extend({
  kind: z.literal('Event'), shortName: z.string().trim().min(1).max(80),
  startDate: calendarDate, endDate: calendarDate, referenceAt: localTime,
  attendeeTarget: z.number().int().nonnegative().max(1000000)
})
export const relationshipTypes = ['CONTAINS', 'POINT_OF_CONTACT', 'REPORTS_TO', 'MANAGES', 'SUPERVISES', 'PERFORMS', 'ASSIGNED_TO', 'SERVES', 'PROVIDES', 'COORDINATES_WITH', 'SUPPORTS', 'DEPENDS_ON', 'REQUIRES', 'MADE', 'CONCERNS', 'ABOUT'] as const
export const relationshipSchema = z.object({
  id, eventId: id, source: id, target: id, type: z.enum(relationshipTypes), label: z.string().min(1).max(120),
  responsibility: z.string().max(1000).optional(), startAt: localTime.optional(), endAt: localTime.optional(), dueAt: localTime.optional()
})
export const datasetSchema = z.object({ events: z.array(eventSchema), nodes: z.array(nodeSchema), relationships: z.array(relationshipSchema) })
export type PlanNode = z.infer<typeof nodeSchema>
export type EventRecord = z.infer<typeof eventSchema>
export type Relationship = z.infer<typeof relationshipSchema>
export type RelationshipType = typeof relationshipTypes[number]
export type Dataset = z.infer<typeof datasetSchema>
export const queryTraceSchema = z.object({
  name: z.string(), cypher: z.string(), parameters: z.record(z.string(), z.unknown()),
  rows: z.array(z.record(z.string(), z.unknown())), elapsedMs: z.number().optional(), rowCount: z.number(), truncated: z.boolean()
})
export type QueryTrace = z.infer<typeof queryTraceSchema>
export const snapshotSchema = z.object({ data: datasetSchema, eventId: id.nullable(), source: z.literal('relatedb'), notice: z.string(), queries: z.array(queryTraceSchema) })
export type Snapshot = z.infer<typeof snapshotSchema>
export const graphViewSchema = z.object({ rootId: id, nodes: z.array(nodeSchema), relationships: z.array(relationshipSchema), defaultNodeIds: z.array(id), parentNodeIds: z.array(id).default([]), queries: z.array(queryTraceSchema) })
  .refine((view) => view.nodes.some((node) => node.id === view.rootId), 'The focal record is missing from this graph response')
export type GraphView = z.infer<typeof graphViewSchema>
export const contextSchema = z.object({ node: nodeSchema, nodes: z.array(nodeSchema), relationships: z.array(relationshipSchema), queries: z.array(queryTraceSchema) })
export type NodeContext = z.infer<typeof contextSchema>
export const apiErrorSchema = z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) })
export const snapshotResultSchema = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), snapshot: snapshotSchema }), apiErrorSchema])
export const graphResultSchema = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), graph: graphViewSchema }), apiErrorSchema])
export const contextResultSchema = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), context: contextSchema }), apiErrorSchema])
export const eventRequestSchema = z.object({ eventId: id }).strict()
export const createEventSchema = z.object({
  name: z.string().trim().min(1).max(180), startDate: calendarDate, endDate: calendarDate, description: z.string().max(6000).default('')
}).strict().refine((value) => value.endDate >= value.startDate, 'End date must follow start date')
export type CreateEventInput = z.infer<typeof createEventSchema>
export const patchNodeSchema = z.object({
  revision: z.number().int().nonnegative(), name: z.string().trim().min(1).max(180),
  status: z.enum(statuses), description: z.string().max(6000), ...contactFields,
  startAt: localTime.nullable(), endAt: localTime.nullable(), dueAt: localTime.nullable()
}).strict()
export type PatchNodeInput = z.infer<typeof patchNodeSchema>
export function allNodes(data: Dataset): PlanNode[] { return [...data.events, ...data.nodes] }
export function isDone(node: PlanNode): boolean { return ['fulfilled', 'complete', 'resolved', 'archived'].includes(node.status) }
