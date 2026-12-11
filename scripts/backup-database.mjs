import { existsSync, statSync, mkdirSync, cpSync, writeFileSync, realpathSync, readdirSync } from 'node:fs'
import { resolve, relative, isAbsolute, sep } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const store = process.env.GATHER_DB_PATH || '/data/gather-store'
if (!process.argv.includes('--stopped')) throw new Error('Stop every Gather writer, keep them stopped throughout this backup, then pass --stopped.')
if (!isAbsolute(store) || !existsSync(store) || !statSync(store).isDirectory()) throw new Error('GATHER_DB_PATH must identify the existing database directory. No store was created.')
if (!readdirSync(store).length) throw new Error('The database directory is empty. Locate the operational store before backing it up.')
const backupRoot = resolve(root, 'backups')
mkdirSync(backupRoot, { recursive: true })
const storePath = realpathSync(store)
const inside = relative(storePath, realpathSync(backupRoot))
if (!inside || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside))) throw new Error('The backup destination must be outside the database directory.')
const { Database } = createRequire(import.meta.url)('@relate/relate')
const database = Database.open(storePath)
try { database.checkpoint() } finally { database.close() }
const destination = resolve(backupRoot, `database-${new Date().toISOString().replace(/[:.]/g, '-')}`)
mkdirSync(destination, { recursive: false })
try {
  cpSync(storePath, resolve(destination, 'store'), { recursive: true, errorOnExist: true, force: false })
  writeFileSync(resolve(destination, 'BACKUP.txt'), 'Offline full-directory backup after Database.checkpoint() and Database.close(). All writers must have remained stopped.\n')
} catch (error) {
  writeFileSync(resolve(destination, 'INCOMPLETE.txt'), 'Backup failed. Do not restore this directory.\n')
  throw error
}
console.info(`Gather database backup: ${destination}`)
