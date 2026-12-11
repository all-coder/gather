import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'

export function readConfig(development = false) {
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
