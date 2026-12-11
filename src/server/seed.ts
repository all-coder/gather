import { readConfig } from './config.ts'
import { GatherDatabase } from './database.ts'

let database: GatherDatabase | undefined
try {
  const config = readConfig()
  database = new GatherDatabase(config.databasePath)
  database.initialize({ seed: true })
  const snapshot = database.getSnapshot()
  console.info(`Gather: initialized ${snapshot.data.events.length} events in ${config.databasePath}`)
} catch (error) {
  console.error('Gather seed failed:', error)
  process.exitCode = 1
} finally {
  try {
    database?.close()
  } catch (error) {
    console.error('Gather database shutdown failed:', error)
    process.exitCode = 1
  }
}
