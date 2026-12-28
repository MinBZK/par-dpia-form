/**
 * What the log says about an error. The error itself never goes there: a
 * failed query (DrizzleQueryError) repeats its parameters, a token subject or
 * the text of an answer, in its message, its stack and its own fields, and the
 * database error under it can quote a value too. Class names and a code say
 * what kind of failure it was.
 */
export function failureKind(err: unknown) {
  if (!(err instanceof Error)) return { error: typeof err }
  const cause = err.cause instanceof Error ? err.cause : undefined
  const { code } = (cause ?? err) as { code?: unknown }
  return {
    error: err.constructor.name,
    cause: cause?.constructor.name,
    code: typeof code === 'string' ? code : undefined,
  }
}
