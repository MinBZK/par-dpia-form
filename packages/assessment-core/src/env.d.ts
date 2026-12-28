declare module '*.png' {
  const src: string
  export default src
}

declare module '*.css'

interface ImportMeta {
  glob(pattern: string | string[], options?: Record<string, unknown>): Record<string, unknown>
}
