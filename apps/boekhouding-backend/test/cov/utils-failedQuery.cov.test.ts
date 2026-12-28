import { describe, it, expect, vi } from 'vitest'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import postgres from 'postgres'
import { loggerHooks, withoutQueryValues } from '../../src/utils/failedQuery.js'

const VALUE = 'Eerste regel\n    at de tweede regel'
const QUERY = 'insert into "projects" ("name") values ($1)'

type LoggedError = Error & Record<string, unknown>

function describeError(error: unknown) {
  const loggable = withoutQueryValues(error) as LoggedError
  const printed = [loggable.message, loggable.stack, JSON.stringify(loggable)].join('\n')
  return { loggable, printed }
}

describe('withoutQueryValues', () => {
  it('keeps the fields that identify the cause and drops the free text', () => {
    const cause = new postgres.PostgresError({
      message: VALUE,
      detail: VALUE,
      hint: VALUE,
      where: VALUE,
      code: '23502',
      schema_name: 'public',
      table_name: 'projects',
      column_name: 'name',
      routine: 'ExecConstraints',
    })
    const { loggable, printed } = describeError(new DrizzleQueryError(QUERY, [VALUE], cause))

    expect(printed).not.toContain('tweede regel')
    expect(loggable.message).toBe('Failed query: PostgresError 23502')
    expect({ ...loggable }).toEqual({
      code: '23502',
      schema_name: 'public',
      table_name: 'projects',
      column_name: 'name',
      routine: 'ExecConstraints',
      query: QUERY,
    })
    expect(loggable.stack).toMatch(/^Failed query: PostgresError 23502\n {4}at .+utils-failedQuery/)
    expect(loggable.stack).toMatch(/\ncaused by: PostgresError 23502\n {4}at .+utils-failedQuery/)
  })

  it('describes a cause that does not come from Postgres by its name and code', () => {
    const cause = Object.assign(new TypeError(VALUE), { code: 'ERR_INVALID_ARG_TYPE' })
    const { loggable, printed } = describeError(new DrizzleQueryError(QUERY, [VALUE], cause))

    expect(printed).not.toContain('tweede regel')
    expect(loggable.message).toBe('Failed query: TypeError ERR_INVALID_ARG_TYPE')
  })

  it('describes a failed query without a cause', () => {
    const { loggable, printed } = describeError(new DrizzleQueryError(QUERY, [VALUE]))

    expect(printed).not.toContain('tweede regel')
    expect(loggable.message).toBe('Failed query: Error')
    expect(loggable.stack).not.toContain('caused by')
  })

  it('describes the failed query behind another error', () => {
    const failed = new DrizzleQueryError(QUERY, [VALUE])
    const { loggable, printed } = describeError(new Error('Opslaan mislukt', { cause: failed }))

    expect(printed).not.toContain('tweede regel')
    expect(loggable.query).toBe(QUERY)
  })

  it.each([
    ['holds another message', `Error: ${VALUE}`],
    ['has no frames', `PostgresError: ongeldig`],
    ['is missing', undefined],
  ])('leaves out a stack that %s', (_label, stack) => {
    const error = new postgres.PostgresError({ message: 'ongeldig', code: '22P02' })
    error.stack = stack

    expect(describeError(error).loggable.stack).toBe('Failed query: PostgresError 22P02')
  })

  it.each([
    ['an error', new Error('iets ging mis')],
    ['an error with a cause', new Error('iets ging mis', { cause: new Error('oorzaak') })],
    ['something else', 'geen fout'],
  ])('returns %s that is not a failed query as is', (_label, error) => {
    expect(withoutQueryValues(error)).toBe(error)
  })
})

describe('loggerHooks', () => {
  function logged(...args: unknown[]) {
    const method = vi.fn()
    loggerHooks!.logMethod!.call({} as never, args as never, method, 50)
    return method.mock.calls[0]
  }

  it('describes a failed query, on its own and in the fields of a line', () => {
    const failed = new DrizzleQueryError(QUERY, [VALUE])

    expect(logged(failed, 'Opslaan')).toEqual([expect.objectContaining({ message: 'Failed query: Error' }), 'Opslaan'])
    expect(logged({ err: failed, step: 1 })).toEqual([
      { err: expect.objectContaining({ message: 'Failed query: Error' }), step: 1 },
    ])
  })

  it.each([
    ['a message', ['Gereed']],
    ['fields', [{ step: 1 }, 'Gereed']],
    ['nothing', [null]],
  ])('passes on %s', (_label, args) => {
    expect(logged(...args)).toEqual(args)
  })
})
