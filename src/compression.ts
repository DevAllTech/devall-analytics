import { detectEnvironment, nodeRequire } from "./platform"

/**
 * gzip-encodes a string.
 * Node: zlib. Browser: CompressionStream. Throws when neither is available
 * (the caller falls back to the uncompressed body, like the Flutter SDK).
 */
export async function gzipEncode(input: string): Promise<Uint8Array> {
  if (detectEnvironment() === "node") {
    const zlib = nodeRequire("zlib")
    if (zlib && typeof zlib.gzipSync === "function") {
      return zlib.gzipSync(input)
    }
  }

  const g = globalThis as any
  if (typeof g.CompressionStream === "function" && typeof g.Response === "function" && typeof g.Blob === "function") {
    const stream = new g.Blob([input]).stream().pipeThrough(new g.CompressionStream("gzip"))
    return new Uint8Array(await new g.Response(stream).arrayBuffer())
  }

  throw new Error("Gzip compression not available on this platform")
}
