import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { config } from '../config.js'
import { withoutQueryValues } from '../utils/failedQuery.js'

const migrationClient = postgres(config.databaseUrl, { max: 1 })
const db = drizzle(migrationClient)

try {
  await migrate(db, { migrationsFolder: './drizzle' })
} catch (err) {
  // Node prints an uncaught error to the log of the container.
  throw withoutQueryValues(err)
}
await migrationClient.end()
