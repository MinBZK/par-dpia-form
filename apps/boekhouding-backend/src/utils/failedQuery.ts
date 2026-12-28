import { DrizzleQueryError } from 'drizzle-orm/errors'
import type { PinoLoggerOptions } from 'fastify/types/logger.js'
import postgres from 'postgres'

// The fields of a Postgres error that identify its cause. The others are free
// text and stay out of the log.
const CAUSE_FIELDS = [
  'code',
  'schema_name',
  'table_name',
  'column_name',
  'data_type_name',
  'constraint_name',
  'position',
  'routine',
] as const

type CauseFields = Partial<Record<typeof CAUSE_FIELDS[number], string>>

// A stack repeats the message of the error, which can span several lines, so the
// frames are looked up after it. No message in the stack: no telling what is.
function stackFrames({ message, stack = '' }: Error): string {
  const messageAt = stack.indexOf(message)
  const framesAt = messageAt === -1 ? -1 : stack.indexOf('\n    at ', messageAt + message.length)
  return framesAt === -1 ? '' : stack.slice(framesAt)
}

/**
 * The error to log for a failed query: its cause, the place in the code and the
 * text of the query, without the parameters. Any other error is returned as is.
 */
export function withoutQueryValues(error: unknown): unknown {
  if (!(error instanceof Error)) return error
  if (!(error instanceof DrizzleQueryError || error instanceof postgres.PostgresError)) {
    // The logger also prints the message and the stack of the causes.
    const cause = withoutQueryValues(error.cause)
    return cause === error.cause ? error : cause
  }

  const cause: Error & CauseFields = error.cause instanceof Error ? error.cause : error
  const summary = [cause.name, cause.code].filter(Boolean).join(' ')

  const loggable = new Error(`Failed query: ${summary}`)
  loggable.stack = `${loggable.message}${stackFrames(error)}`
  if (cause !== error) loggable.stack += `\ncaused by: ${summary}${stackFrames(cause)}`

  const fields = CAUSE_FIELDS.filter((field) => cause[field] !== undefined).map((field) => [field, cause[field]])
  return Object.assign(loggable, Object.fromEntries(fields), { query: error.query })
}

// A hook and not an `err` serializer: pino copies the message of an error to
// `msg` without passing it through the serializers.
export const loggerHooks: PinoLoggerOptions['hooks'] = {
  logMethod(args, method) {
    const first: unknown = args[0]
    if (first instanceof Error) {
      args[0] = withoutQueryValues(first)
    } else if (typeof first === 'object' && first !== null && 'err' in first) {
      args[0] = { ...first, err: withoutQueryValues(first.err) }
    }
    method.apply(this, args)
  },
}
