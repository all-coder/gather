import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { ZodType } from 'zod'
import { createEventSchema, eventRequestSchema, patchNodeSchema } from '../shared/schema.ts'
import { ConflictError, DatabaseUnavailableError, EventNotFoundError, RecordNotFoundError, ValidationError, type GatherDatabase } from './database.ts'
import type { readConfig } from './config.ts'
import { assistantRequestSchema } from '../shared/assistant.ts'
import { assistantStream } from './assistant/http.ts'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { log, withDiagnostics } from './diagnostics.ts'

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.webp': 'image/webp'
}
const clientRoot = resolve(import.meta.dirname, '../../client')
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'"

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value))
}

async function readBody(request: IncomingMessage, maximum = 24_000): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new ValidationError('Use application/json')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maximum) throw new ValidationError('The request is too large')
    chunks.push(buffer)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new ValidationError('Invalid JSON request') }
}

function failure(response: ServerResponse, status: number, code: string, message: string): void {
  json(response, status, { ok: false, error: { code, message } })
}

function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ValidationError('Invalid fields. Check names, dates, timing and required values.')
  return parsed.data
}

export function createHandler(database: GatherDatabase, config: ReturnType<typeof readConfig>) {
  const allowedHosts = new Set([
    'localhost:5173', '127.0.0.1:5173', '[::1]:5173',
    ...(config.development ? ['127.0.0.1:3001', 'localhost:3001'] : []),
    ...(config.publicOrigin ? [new URL(config.publicOrigin).host] : [])
  ])
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => withDiagnostics(randomUUID(), async () => {
    const started = performance.now()
    const route = request.url?.split('?')[0]
    log('info', 'http', 'request_started', { method: request.method, route })
    response.once('finish', AsyncLocalStorage.bind(() => log('info', 'http', 'request_completed', { method: request.method, route, status: response.statusCode, durationMs: performance.now() - started })))
    response.once('close', AsyncLocalStorage.bind(() => { if (!response.writableFinished) log('warn', 'http', 'request_disconnected', { method: request.method, route, status: response.statusCode, durationMs: performance.now() - started }) }))
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('X-Frame-Options', 'DENY')
    response.setHeader('Referrer-Policy', 'same-origin')
    response.setHeader('Content-Security-Policy', csp)
    try {
      const host = request.headers.host
      if (!host || !allowedHosts.has(host)) {
        failure(response, 403, 'FORBIDDEN_HOST', 'This host is not configured for Gather.')
        return
      }
      const method = request.method ?? 'GET'
      const allowedOrigins = new Set(config.publicOrigin ? [config.publicOrigin] : ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://[::1]:5173'])
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !allowedOrigins.has(request.headers.origin ?? '')) {
        failure(response, 403, 'FORBIDDEN_ORIGIN', 'State-changing requests require the configured application origin.')
        return
      }
      if (request.headers['sec-fetch-site'] === 'cross-site') {
        failure(response, 403, 'FORBIDDEN_ORIGIN', 'Cross-site requests are not allowed.')
        return
      }
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) {
        failure(response, 400, 'INVALID_REQUEST', 'Invalid request URL.')
        return
      }
      const url = new URL(request.url, `http://${host}`)
      const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/')
      if (isApi) {
        if (url.search) {
          failure(response, 400, 'INVALID_REQUEST', 'This endpoint does not accept query parameters.')
          return
        }
        const assistantMatch = /^\/api\/events\/([^/]+)\/assistant$/.exec(url.pathname)
        if (assistantMatch) {
          if (method !== 'POST') { failure(response, 405, 'METHOD_NOT_ALLOWED', 'Use POST for assistant conversations.'); return }
          const { eventId } = parseInput(eventRequestSchema, { eventId: decodeURIComponent(assistantMatch[1]) })
          const input = parseInput(assistantRequestSchema, await readBody(request, 128_000))
          await assistantStream(request, response, database, eventId, input)
          return
        }
        if (url.pathname === '/api/workspace') {
          if (method !== 'GET') { failure(response, 405, 'METHOD_NOT_ALLOWED', 'Use GET for the workspace.'); return }
          json(response, 200, { ok: true, snapshot: database.getSnapshot() })
          return
        }
        if (url.pathname === '/api/events') {
          if (method !== 'POST') { failure(response, 405, 'METHOD_NOT_ALLOWED', 'Use POST to create an event.'); return }
          json(response, 201, { ok: true, snapshot: database.createEvent(parseInput(createEventSchema, await readBody(request))) })
          return
        }
        const graphMatch = /^\/api\/events\/([^/]+)\/graph\/([^/]+)$/.exec(url.pathname)
        if (graphMatch) {
          if (method !== 'GET') { failure(response, 405, 'METHOD_NOT_ALLOWED', 'Use GET for graph views.'); return }
          const { eventId } = parseInput(eventRequestSchema, { eventId: decodeURIComponent(graphMatch[1]) })
          const rootId = decodeURIComponent(graphMatch[2])
          if (!rootId || rootId.length > 200) throw new ValidationError('Invalid graph identifier')
          json(response, 200, { ok: true, graph: database.getGraph(eventId, rootId) })
          return
        }
        const nodeMatch = /^\/api\/events\/([^/]+)\/nodes\/([^/]+)$/.exec(url.pathname)
        if (nodeMatch) {
          const { eventId } = parseInput(eventRequestSchema, { eventId: decodeURIComponent(nodeMatch[1]) })
          const nodeId = decodeURIComponent(nodeMatch[2])
          if (!nodeId || nodeId.length > 200) throw new ValidationError('Invalid node identifier')
          if (method === 'GET') json(response, 200, { ok: true, context: database.inspect(eventId, nodeId) })
          else if (method === 'PATCH') json(response, 200, { ok: true, snapshot: database.updateNode(eventId, nodeId, parseInput(patchNodeSchema, await readBody(request))) })
          else failure(response, 405, 'METHOD_NOT_ALLOWED', 'Use GET or PATCH for operational records.')
          return
        }
        const match = /^\/api\/events\/([^/]+)\/snapshot$/.exec(url.pathname)
        if (match) {
          if (method !== 'GET') { failure(response, 405, 'METHOD_NOT_ALLOWED', 'Use GET for a snapshot.'); return }
          const parameters = eventRequestSchema.safeParse({ eventId: decodeURIComponent(match[1]) })
          if (!parameters.success) {
            failure(response, 400, 'INVALID_REQUEST', 'Invalid event identifier.')
            return
          }
          json(response, 200, { ok: true, snapshot: database.getSnapshot(parameters.data.eventId) })
          return
        }
        failure(response, 404, 'NOT_FOUND', 'API endpoint not found.')
        return
      }
      if (!['GET', 'HEAD'].includes(method)) {
        response.setHeader('Allow', 'GET, HEAD')
        failure(response, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.')
        return
      }
      if (config.development) {
        failure(response, 404, 'NOT_FOUND', 'Open Gather through the Vite server on port 5173.')
        return
      }
      const pathname = decodeURIComponent(url.pathname)
      if (pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').some((part) => part.startsWith('.'))) {
        failure(response, 404, 'NOT_FOUND', 'File not found.')
        return
      }
      const file = resolve(clientRoot, pathname === '/' ? 'index.html' : `.${pathname}`)
      const contentType = contentTypes[extname(file)]
      if (!file.startsWith(`${clientRoot}${sep}`) || !contentType) {
        failure(response, 404, 'NOT_FOUND', 'File not found.')
        return
      }
      const body = await readFile(file)
      response.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': body.length,
        'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
      })
      response.end(method === 'HEAD' ? undefined : body)
    } catch (error) {
      log('error', 'http', 'request_failed', { error, route })
      if (response.headersSent || response.destroyed) {
        response.destroy()
        return
      }
      if (error instanceof ValidationError) {
        failure(response, 400, 'INVALID_REQUEST', error.message)
      } else if (error instanceof ConflictError) {
        failure(response, 409, 'STALE_RECORD', error.message)
      } else if (error instanceof RecordNotFoundError) {
        failure(response, 404, 'NODE_NOT_FOUND', error.message)
      } else if (error instanceof URIError) {
        failure(response, 400, 'INVALID_REQUEST', 'Invalid event identifier or URL.')
      } else if (error instanceof EventNotFoundError) {
        failure(response, 404, 'EVENT_NOT_FOUND', 'The selected event does not exist.')
      } else if (error instanceof DatabaseUnavailableError) {
        failure(response, 503, 'DATABASE_UNAVAILABLE', 'RelateDB is unavailable. Check server diagnostics and the database path, then restart Gather.')
      } else if (error && typeof error === 'object' && 'code' in error && ['ENOENT', 'EISDIR', 'ENOTDIR'].includes(String(error.code))) {
        failure(response, 404, 'NOT_FOUND', 'File not found. Build Gather before starting the production server.')
      } else {
        failure(response, 500, 'INTERNAL_ERROR', 'Gather could not complete this operation. Review the server diagnostics before retrying.')
      }
    }
  })
}
