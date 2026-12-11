import { createServer } from 'node:http'
import { readConfig } from './config.ts'
import { GatherDatabase } from './database.ts'
import { createHandler } from './http.ts'

const config = readConfig(process.argv.includes('--dev'))
const database = new GatherDatabase(config.databasePath)
try {
  database.initialize()
  console.info(`Gather RelateDB: ${config.databasePath}`)
} catch (error) {
  console.error('Gather RelateDB initialization failed; API requests will return HTTP 503:', error)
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
  process.exitCode = code
  const timer = setTimeout(() => { server.closeAllConnections() }, 5000)
  timer.unref()
  server.close(() => {
    clearTimeout(timer)
    try {
      database.close()
    } catch (error) {
      console.error('Gather database shutdown failed:', error)
      process.exitCode = 1
    }
  })
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
server.on('error', (error) => {
  console.error('Gather HTTP server failed:', error)
  shutdown(1)
})
server.listen(config.port, config.host, () => {
  console.info(`Gather ${config.development ? 'API' : 'application'} listening on ${config.host}:${config.port}`)
})
