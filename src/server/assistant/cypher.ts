import { DATASET, MODEL } from '../../../data/seed.ts'
import { AssistantError, generatedQuerySchema, type GeneratedQuery } from './types.ts'

export interface SafeQuery { cypher: string; parameters: GeneratedQuery['parameters']; purpose: string; limit: number }

// Syntax and read/write classification belong to RelateDB. Event isolation is
// structural: generated queries only receive an event-only, native read-only DB.
export function validateReadQuery(input: GeneratedQuery, eventId: string): SafeQuery {
  const parsed = generatedQuerySchema.parse(input)
  const fixed = { dataset: DATASET, model: MODEL, eventId }
  for (const [key, value] of Object.entries(fixed)) {
    if (Object.hasOwn(parsed.parameters, key) && parsed.parameters[key] !== value) throw new AssistantError(`Query parameter ${key} cannot override the backend event scope.`, 'QUERY_PARAMETERS')
  }
  return {
    cypher: parsed.cypher,
    parameters: { ...parsed.parameters, ...fixed }, purpose: parsed.purpose, limit: 60
  }
}
