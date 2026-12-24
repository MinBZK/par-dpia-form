// JSON Canonicalization Scheme (RFC 8785): one text for one JSON value, however
// it was built. JSON.stringify already writes strings and numbers the way the
// RFC asks (the ECMAScript rules), so this adds the order of the property names
// and refuses what the RFC refuses.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return String(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${value} has no JSON form`)
    return JSON.stringify(value)
  }
  if (typeof value === 'string') return canonicalString(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>
    // The default sort compares UTF-16 code units, which is the order the RFC sets.
    const members = Object.keys(object).sort().map(key => `${canonicalString(key)}:${canonicalJson(object[key])}`)
    return `{${members.join(',')}}`
  }
  throw new TypeError(`A value of type ${typeof value} has no JSON form`)
}

function canonicalString(value: string): string {
  // With the u flag a surrogate pair is one code point, so this only matches a
  // lone one. JSON.stringify would escape it, the RFC wants it refused.
  if (/\p{Surrogate}/u.test(value)) throw new TypeError('A lone surrogate has no canonical JSON form')
  return JSON.stringify(value)
}
