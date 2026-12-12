import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, openSync, closeSync, realpathSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve, isAbsolute } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { loadSeedData, DATASET, MODEL } from '../../data/seed.ts'
import { log } from './diagnostics.ts'

const native = createRequire(import.meta.url)
export function environmentBoolean(name: string, fallback = false): boolean {
  const value = process.env[name]?.trim().toLowerCase()
  if (!value) return fallback
  if (value !== 'true' && value !== 'false') throw new Error(`${name} must be true or false`)
  return value === 'true'
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(canonical).sort())
  if (value && typeof value === 'object') return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])))
  return JSON.stringify(value)
}
function digest(path: string): string {
  const hash = createHash('sha256')
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) throw new Error('Database copies cannot contain symbolic links')
      const file = join(directory, entry.name)
      if (entry.isDirectory()) visit(file)
      else { hash.update(file.slice(path.length)); hash.update(readFileSync(file)) }
    }
  }
  if (statSync(path).isFile()) hash.update(readFileSync(path))
  else visit(path)
  return hash.digest('hex')
}

/** All Gather backend sessions coordinate before opening native connections.
 * Copy only a CLOSED database; acquiring its native POSIX writer lock additionally
 * excludes independent Relate writers throughout the entire copy window.
 */
async function lock(path: string): Promise<() => Promise<void>> {
  mkdirSync(dirname(path), { recursive: true })
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) throw new Error('Closed-store copying currently requires Linux x64/arm64 POSIX locks')
  // Relate's installed Linux library uses fcntl, not flock(2). Those lock
  // domains differ. Reuse its already installed FFI dependency; no new package.
  const koffi = createRequire(native.resolve('@relate/relate'))('koffi') as typeof import('koffi')
  const lease = koffi.struct({ l_type: 'short', l_whence: 'short', l_start: 'int64_t', l_len: 'int64_t', l_pid: 'int' })
  const fcntl = koffi.load('libc.so.6').func('fcntl', 'int', ['int', 'int', koffi.pointer(lease)])
  const descriptor = openSync(path, 'a+', 0o600)
  // F_OFD_SETLK (37) conflicts with native POSIX locks, and survives other
  // opens/closes of the copied lock file. F_SETLK would be released by cpSync.
  if (fcntl(descriptor, 37, { l_type: 1, l_whence: 0, l_start: 0, l_len: 0, l_pid: 0 }) !== 0) {
    closeSync(descriptor)
    throw new Error('Another writer holds the database lock. Stop that writer before startup.')
  }
  return async () => { closeSync(descriptor) }
}

function validateClosedCopy(path: string): void {
  const { Database } = native('@relate/relate') as typeof import('@relate/relate')
  const database = Database.open(path, { readOnly: true })
  try { const connection = database.connect(); try { connection.query('RETURN 1').consume() } finally { connection.close() } }
  finally { database.close() }
}

function copyOriginalClosed(source: string, original: string, proof: string): void {
  if (existsSync(original)) throw new Error('The original backup already exists and will never be overwritten')
  const staged = `${original}.staging-${randomUUID()}`
  try {
    mkdirSync(staged, { mode: 0o700 })
    const stored = join(staged, statSync(source).isFile() ? 'store.rl' : 'store')
    cpSync(source, stored, { recursive: true, force: false, errorOnExist: true })
    const checksum = digest(stored)
    validateClosedCopy(stored)
    if (checksum !== digest(stored)) throw new Error('The closed backup changed during validation')
    writeFileSync(join(staged, 'BASELINE.json'), JSON.stringify({ version: 1, dataset: DATASET, model: MODEL, proof, digest: checksum }), { flag: 'wx', mode: 0o400 })
    renameSync(staged, original)
    log('info', 'database.lifecycle', 'original_created', { original, proof })
  } catch (error) { rmSync(staged, { recursive: true, force: true }); throw error }
}

/** Explicit offline operator entry point, never available to agent tools. */
export async function createConfirmedOriginal(databasePath: string, sourcePath: string): Promise<void> {
  if (!isAbsolute(databasePath) || !isAbsolute(sourcePath)) throw new Error('Use absolute database and original-source paths')
  const path = resolve(databasePath), source = resolve(sourcePath), original = `${path}.original`
  if (path.split('/').some((part) => part.endsWith('.original')) || existsSync(path) && realpathSync(path) !== path) throw new Error('The persistent target cannot be an original backup or a symbolic-link alias')
  if (source === original || source.startsWith(`${original}/`) || (!existsSync(source) || !(statSync(source).isFile() && source.endsWith('.rl') || existsSync(join(source, 'manifest.json'))))) throw new Error('The original source must be an existing closed RelateDB store, outside the protected original')
  const release = await lock(`${path}.session-lock`)
  try {
    const releaseWriter = await lock(statSync(source).isFile() ? source : join(source, '.relate.writer'))
    try { copyOriginalClosed(source, original, 'Operator explicitly confirmed this closed source is the intended pristine baseline') }
    finally { await releaseWriter() }
  } finally { await release() }
}

export async function prepareStore(path: string): Promise<{ activePath: string; close: (databaseClosed?: boolean) => Promise<void> }> {
  const persist = environmentBoolean('TO_PERSIST')
  const restore = environmentBoolean('LOAD_BACKUP')
  const original = `${path}.original`
  const old = `${path}.restore-old`
  const sessions = `${path}.sessions`
  const release = await lock(`${path}.session-lock`)
  let session: string | undefined
  try {
    // A crash between the two renames leaves the old store recoverable.
    if (!existsSync(path) && existsSync(old)) renameSync(old, path)
    if (!existsSync(path) || !statSync(path).isFile() || !statSync(path).size) throw new Error('The persistent store is absent or empty. Restore the existing store; startup never seeds data.')
    if (existsSync(sessions)) rmSync(sessions, { recursive: true })
    mkdirSync(sessions, { recursive: true, mode: 0o700 })
    if (!existsSync(original)) {
      // A modified or unfamiliar dataset cannot silently become pristine.
      const { Database } = native('@relate/relate') as typeof import('@relate/relate')
      const baselineDigest = digest(path)
      const db = Database.open(path, { readOnly: true })
      const connection = db.connect()
      let baseline = false
      try {
        const scope = { dataset: DATASET, model: MODEL }
        const nodes = connection.query('MATCH (n:GatherPlan {dataset:$dataset, model:$model}) RETURN n.payload AS payload', scope).rows.map((row) => JSON.parse(String(row.payload)))
        const edges = connection.query('MATCH ()-[r {dataset:$dataset, model:$model}]->() RETURN r.payload AS payload', scope).rows.map((row) => JSON.parse(String(row.payload)))
        const totalNodes = connection.query('MATCH (n) RETURN count(n) AS total').rows[0]?.total
        const totalEdges = connection.query('MATCH ()-[r]->() RETURN count(r) AS total').rows[0]?.total
        const seed = loadSeedData()
        baseline = totalNodes === nodes.length && totalEdges === edges.length && canonical(nodes) === canonical([...seed.events, ...seed.nodes]) && canonical(edges) === canonical(seed.relationships)
      } finally { connection.close(); db.close() }
      if (baseline) {
        const releaseBaseline = await lock(path)
        try {
          if (baselineDigest !== digest(path)) throw new Error('Store changed during baseline verification')
          copyOriginalClosed(path, original, 'The complete closed store exactly matches the bundled baseline')
        } finally { await releaseBaseline() }
      } else log('warn', 'database.lifecycle', 'baseline_unconfirmed', { message: 'The complete store cannot be established as the bundled baseline (modified or additional historical records may exist). No original backup was created. LOAD_BACKUP requires a verified original.' })
    }
    const releaseWriter = await lock(path)
    let releaseRestored: (() => Promise<void>) | undefined
    try {
      if (restore) {
        if (!existsSync(join(original, 'BASELINE.json'))) throw new Error('LOAD_BACKUP requires an original backup with verified baseline provenance')
        const manifest = JSON.parse(readFileSync(join(original, 'BASELINE.json'), 'utf8')) as { digest: string }
        const originalStore = join(original, existsSync(join(original, 'store.rl')) ? 'store.rl' : 'store')
        if (digest(originalStore) !== manifest.digest) throw new Error('Original backup integrity check failed; restoration refused')
        const staged = `${path}.restore-${randomUUID()}.rl`
        try {
          if (statSync(originalStore).isFile()) cpSync(originalStore, staged, { force: false, errorOnExist: true })
          else execFileSync(join(process.env.HOME ?? '/home/node', '.local/bin/relate'), ['clone', originalStore, staged], { stdio: 'pipe' })
          validateClosedCopy(staged)
          if (statSync(originalStore).isFile() && digest(staged) !== manifest.digest) throw new Error('Restored copy integrity check failed before activation')
          releaseRestored = await lock(staged)
          if (existsSync(old)) rmSync(old, { recursive: true })
          renameSync(path, old)
          try { renameSync(staged, path) } catch (error) { renameSync(old, path); throw error }
          rmSync(old, { recursive: true })
        } finally { rmSync(staged, { recursive: true, force: true }) }
        log('info', 'database.lifecycle', 'original_restored', { path })
      }
      if (!persist) {
        session = join(sessions, `${randomUUID()}.rl`)
        cpSync(path, session, { recursive: true, force: false, errorOnExist: true })
      }
    } finally { try { await releaseRestored?.() } finally { await releaseWriter() } }
    const activePath = session ?? path
    log('info', 'database.lifecycle', 'ready', { persist, restore, activePath, original })
    return { activePath, close: async (databaseClosed = true) => { try {
      if (session && databaseClosed) rmSync(session, { recursive: true, force: true })
      else if (session) log('warn', 'database.lifecycle', 'cleanup_deferred', { session, reason: 'Native close failed; keep the abandoned working store until the next guarded startup.' })
    } finally { await release() } } }
  } catch (error) { if (session) rmSync(session, { recursive: true, force: true }); await release(); throw error }
}
