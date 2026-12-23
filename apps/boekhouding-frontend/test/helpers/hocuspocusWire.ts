// The Hocuspocus wire format, written out by hand so that a test can play the
// server without the server package: every message is the document name, a
// message type and a body, in lib0 variable-length encoding.
export const MESSAGE = { sync: 0, awareness: 1, auth: 2, stateless: 5 } as const
export const AUTH = { token: 0, permissionDenied: 1, authenticated: 2 } as const

export function varUint(value: number): number[] {
  const bytes: number[] = []
  while (value > 0x7f) {
    bytes.push(0x80 | (value & 0x7f))
    value = Math.floor(value / 128)
  }
  bytes.push(value)
  return bytes
}

export function varString(text: string): number[] {
  const utf8 = [...new TextEncoder().encode(text)]
  return [...varUint(utf8.length), ...utf8]
}

export function varBytes(bytes: Uint8Array): number[] {
  return [...varUint(bytes.length), ...bytes]
}

export function message(documentName: string, type: number, body: number[]): ArrayBuffer {
  return new Uint8Array([...varString(documentName), ...varUint(type), ...body]).buffer
}

export class WireReader {
  private at = 0

  constructor(private bytes: Uint8Array) {}

  uint(): number {
    let value = 0
    let factor = 1
    for (;;) {
      const byte = this.bytes[this.at++]
      value += (byte & 0x7f) * factor
      if (byte < 0x80) return value
      factor *= 128
    }
  }

  bytesOf(): Uint8Array {
    const length = this.uint()
    const slice = this.bytes.slice(this.at, this.at + length)
    this.at += length
    return slice
  }

  string(): string {
    return new TextDecoder().decode(this.bytesOf())
  }
}
