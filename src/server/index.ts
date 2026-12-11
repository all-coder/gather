import { createServer } from 'node:http'
import { readConfig, readNvidiaConfig } from './config.ts'
import { GatherDatabase } from './database.ts'
import { createHandler } from './http.ts'
import { log } from './diagnostics.ts'
import { prepareStore } from './lifecycle.ts'
import { modelContextProfile } from './assistant/model-context.ts'

log('info', 'server', 'startup', { logLevel: process.env.GATHER_LOG_LEVEL ?? 'info' })
const config = (() => {
  try { return readConfig(process.argv.includes('--dev')) }
  catch (error) { log('error', 'server.config', 'invalid', { error }); throw new Error('Gather server configuration is invalid. See sanitized server diagnostics.') }
})()
log('info', 'server.config', 'validated', { ...config })
try {
  const { model, baseURL } = readNvidiaConfig()
  log('info', 'assistant.config', 'validated', { model, baseURL, contextProfile: modelContextProfile(), maxTokens: 16384, thinking: false, maxCalls: 3, requestsPerMinute: 35, sdkRetries: 0, queueTimeoutMs: 60_000, initialTimeoutMs: 90_000, streamingInitialTimeoutMs: 45_000, inactivityTimeoutMs: 30_000, inferenceTimeoutMs: 120_000, turnTimeoutMs: 300_000 })
} catch (error) { log('error', 'assistant.config', 'invalid', { error }) }
const lifecycle = await prepareStore(config.databasePath)
const database = new GatherDatabase(lifecycle.activePath)
try {
  database.initialize()
} catch (error) {
  log('error', 'server', 'database_unavailable', { error, status: 503 })
}

const handler = createHandler(database, config)
const server = createServer((request, response) => { void handler(request, response) })
server.requestTimeout = 15_000
server.headersTimeout = 10_000
server.keepAliveTimeout = 5_000
let stopping = false

function shutdown(code: number): void {
  if (stopping) return
  stopping = true
  log('info', 'server', 'shutdown', { code })
  process.exitCode = code
  const timer = setTimeout(() => { server.closeAllConnections() }, 5000)
  timer.unref()
  server.close(() => {
    clearTimeout(timer)
    let databaseClosed = true
    try {
      database.close()
    } catch (error) {
      databaseClosed = false
      log('error', 'server', 'database_shutdown_failed', { error })
      process.exitCode = 1
    }
    void lifecycle.close(databaseClosed).catch((error) => { log('error', 'database.lifecycle', 'cleanup_failed', { error }); process.exitCode = 1 })
  })
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
server.on('error', (error) => {
  log('error', 'server', 'http_failed', { error })
  shutdown(1)
})
server.listen(config.port, config.host, () => {
  log('info', 'server', 'listening', { host: config.host, port: config.port, development: config.development })
})
