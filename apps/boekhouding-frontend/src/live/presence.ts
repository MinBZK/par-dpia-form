// A type and not an interface: it goes into the awareness state as it is,
// and only a type alias passes for a plain record there.
export type Place = {
  namespace: string | null
  section: string | null
  field: string | null
}
