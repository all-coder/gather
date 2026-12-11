import { existsSync, statSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'

export function readNvidiaConfig() {
  const apiKey = process.env.NVIDIA_NIM_API_KEY?.trim()
  const model = process.env.NVIDIA_MODEL?.trim()
  const baseURL = process.env.NVIDIA_BASE_URL?.trim()
  if (!apiKey || !model || !baseURL) throw new Error('Set NVIDIA_NIM_API_KEY, NVIDIA_MODEL and NVIDIA_BASE_URL in the backend .env, then restart Gather.')
  const url = new URL(baseURL)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('NVIDIA_BASE_URL must be an HTTPS provider URL without credentials, query or fragment.')
  return { apiKey, model, baseURL }
}

export function readConfig(development = false) {
  if (process.env.GATHER_LOG_LEVEL && !['debug', 'info', 'warn', 'error'].includes(process.env.GATHER_LOG_LEVEL)) throw new Error('GATHER_LOG_LEVEL must be debug, info, warn or error')
  const environment = z.object({
    GATHER_DB_PATH: z.string().optional(),
    GATHER_PUBLIC_ORIGIN: z.url().optional()
  }).parse({
    GATHER_DB_PATH: process.env.GATHER_DB_PATH || undefined,
    GATHER_PUBLIC_ORIGIN: process.env.GATHER_PUBLIC_ORIGIN || undefined
  })
  const configuredPath = environment.GATHER_DB_PATH ?? '/data/gather-store'
  if (!isAbsolute(configuredPath)) {
    throw new Error('GATHER_DB_PATH must be an absolute database directory path')
  }
  const databasePath = resolve(configuredPath)
  if (databasePath.split('/').some((part) => part.endsWith('.original')) || existsSync(databasePath) && realpathSync(databasePath) !== databasePath) throw new Error('GATHER_DB_PATH cannot refer to an original backup or a symbolic-link alias')
  if (databasePath.endsWith('.rl') || databasePath === '/') {
    throw new Error('GATHER_DB_PATH must be an absolute database directory path')
  }
  if (existsSync(databasePath) && !statSync(databasePath).isDirectory()) {
    throw new Error('GATHER_DB_PATH must point to a directory, not a database file')
  }
  const legacyRoot = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const legacyPaths = [join(legacyRoot, 'Gather', 'gather-store'), join(legacyRoot, 'gather', 'gather-store')]
  if (!environment.GATHER_DB_PATH && !existsSync(databasePath) && legacyPaths.some(existsSync)) {
    throw new Error('An existing Gather store was found. Set GATHER_DB_PATH to its absolute directory or relocate the complete store to /data/gather-store while Gather is stopped.')
  }
  const publicOrigin = environment.GATHER_PUBLIC_ORIGIN ? new URL(environment.GATHER_PUBLIC_ORIGIN) : undefined
  if (publicOrigin && (!['http:', 'https:'].includes(publicOrigin.protocol) ||
      publicOrigin.username || publicOrigin.password || publicOrigin.pathname !== '/' ||
      publicOrigin.search || publicOrigin.hash)) {
    throw new Error('GATHER_PUBLIC_ORIGIN must contain only an HTTP or HTTPS origin')
  }
  return {
    development,
    databasePath,
    host: development ? '127.0.0.1' : '0.0.0.0',
    port: development ? 3001 : 5173,
    publicOrigin: publicOrigin?.origin
  }
}
