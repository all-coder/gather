import axios from 'axios'
import { apiErrorSchema, contextResultSchema, graphResultSchema, snapshotResultSchema, type CreateEventInput, type GraphView, type NodeContext, type PatchNodeInput, type Snapshot } from '../../shared/schema'

const client = axios.create({ baseURL: '/api', timeout: 20_000 })
function failure(error: unknown): never {
  if (axios.isAxiosError(error)) {
    const parsed = apiErrorSchema.safeParse(error.response?.data)
    throw new Error(parsed.success ? parsed.data.error.message : 'Gather could not reach the API. Check the server and RelateDB connection.')
  }
  throw error
}
async function snapshotRequest(method: 'get' | 'post' | 'patch', path: string, data?: unknown, signal?: AbortSignal): Promise<Snapshot> {
  try {
    const response = await client.request<unknown>({ method, url: path, data, signal })
    const result = snapshotResultSchema.parse(response.data)
    if (!result.ok) throw new Error(result.error.message)
    return result.snapshot
  } catch (error) { return failure(error) }
}
export const getWorkspace = (signal?: AbortSignal): Promise<Snapshot> => snapshotRequest('get', '/workspace', undefined, signal)
export const getEventSnapshot = (eventId: string, signal?: AbortSignal): Promise<Snapshot> => snapshotRequest('get', `/events/${encodeURIComponent(eventId)}/snapshot`, undefined, signal)
export const createEvent = (data: CreateEventInput): Promise<Snapshot> => snapshotRequest('post', '/events', data)
export const updateNode = (eventId: string, id: string, data: PatchNodeInput): Promise<Snapshot> => snapshotRequest('patch', `/events/${encodeURIComponent(eventId)}/nodes/${encodeURIComponent(id)}`, data)
export async function getGraphView(eventId: string, rootId: string, signal: AbortSignal): Promise<GraphView> {
  try {
    const response = await client.get<unknown>(`/events/${encodeURIComponent(eventId)}/graph/${encodeURIComponent(rootId)}`, { signal })
    const result = graphResultSchema.parse(response.data)
    if (!result.ok) throw new Error(result.error.message)
    return result.graph
  } catch (error) { return failure(error) }
}
export async function inspectNode(eventId: string, id: string, signal: AbortSignal): Promise<NodeContext> {
  try {
    const response = await client.get<unknown>(`/events/${encodeURIComponent(eventId)}/nodes/${encodeURIComponent(id)}`, { signal })
    const result = contextResultSchema.parse(response.data)
    if (!result.ok) throw new Error(result.error.message)
    return result.context
  } catch (error) { return failure(error) }
}
