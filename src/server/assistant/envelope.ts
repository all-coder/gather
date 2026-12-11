import { z } from 'zod'
import { agentToolSchema, type AgentTool } from './tools.ts'
import { validAnswerText } from './response.ts'

// Content and optional components have independent contracts. Execution still
// uses the full tool validators and transactional mutation preview.
const envelopeSchema = z.object({ message: z.unknown().optional(), tools: z.unknown().optional() })
const messageSchema = z.string().max(20000).refine((text) => validAnswerText(text.trim()), 'Return conversational Markdown without JSON or internal reasoning markers.')
export function parseEnvelope(raw: string) {
  const decoded: unknown = JSON.parse(raw)
  const envelope = envelopeSchema.parse(decoded)
  let message = envelope.message
  let contentSource = 'message'
  if (message === undefined && decoded && typeof decoded === 'object') {
    const aliases = Object.entries(decoded).filter(([key, value]) => ['content','answer','text',''].includes(key) && typeof value === 'string')
    if (aliases.length === 1) { contentSource = aliases[0][0]; message = aliases[0][1] }
  }
  const content = messageSchema.safeParse(message ?? '')
  const rejected: { input: unknown; diagnostic: string; required: boolean }[] = []
  const deferred: unknown[] = []
  const tools: AgentTool[] = []
  const inputs = Array.isArray(envelope.tools) ? envelope.tools : []
  if (envelope.tools !== undefined && !Array.isArray(envelope.tools)) rejected.push({ input: envelope.tools, diagnostic: 'tools must be an array; conversational content retained.', required: false })
  let decision = false
  const proposalCount = inputs.filter((input) => input?.tool === 'propose_changes').length
  for (const input of inputs) {
    if (decision && (input?.tool === 'propose_changes' || input?.tool === 'request_input' && ['input','selection'].includes(input?.output?.type))) { deferred.push(input); continue }
    const parsed = agentToolSchema.safeParse(input)
    const required = ['propose_changes', 'query_graph', 'find_availability', 'check_conflicts'].includes(input?.tool)
    if (!parsed.success) { rejected.push({ input, diagnostic: JSON.stringify(parsed.error.issues), required }); continue }
    const tool = parsed.data
    const asks = tool.tool === 'request_input' && ['input', 'selection'].includes(tool.output.type)
    if (tool.tool === 'propose_changes' && proposalCount > 1) {
      rejected.push({ input, diagnostic: 'Return one complete atomic propose_changes call, not multiple independent proposals.', required: true }); continue
    }
    if ((asks || tool.tool === 'propose_changes') && decision) { deferred.push(input); continue }
    if (tools.length >= 12) {
      rejected.push({ input, diagnostic: 'At most twelve tool calls per response.', required }); continue
    }
    if (asks || tool.tool === 'propose_changes') decision = true
    tools.push(tool)
  }
  return { message: content.success ? content.data : '', contentSource, contentFailure: content.success ? '' : JSON.stringify(content.error.issues), tools, rejected, deferred }
}
