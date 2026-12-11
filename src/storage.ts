import type { DevAllStorage } from "./types"
import { detectEnvironment, nodeRequire } from "./platform"

/** In-memory storage (default on Node). */
export class MemoryStorage implements DevAllStorage {
  private data = new Map<string, string>()
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
  removeItem(key: string): void {
    this.data.delete(key)
  }
  clear(): void {
    this.data.clear()
  }
}

/** JSON file storage (Node only, opt-in via `offlineStoragePath`). */
export class FileStorage implements DevAllStorage {
  constructor(private readonly filePath: string) {}

  private read(): Record<string, string> {
    const fs = nodeRequire("fs")
    try {
      if (fs && fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"))
        if (parsed && typeof parsed === "object") return parsed
      }
    } catch (_e) {
      // corrupted file: start over
    }
    return {}
  }

  private write(data: Record<string, string>): void {
    const fs = nodeRequire("fs")
    const path = nodeRequire("path")
    if (!fs) return
    try {
      if (path) fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      fs.writeFileSync(this.filePath, JSON.stringify(data))
    } catch (_e) {
      // read-only disk etc.: analytics must never break the app
    }
  }

  getItem(key: string): string | null {
    const data = this.read()
    return key in data ? data[key] : null
  }
  setItem(key: string, value: string): void {
    const data = this.read()
    data[key] = value
    this.write(data)
  }
  removeItem(key: string): void {
    const data = this.read()
    delete data[key]
    this.write(data)
  }
}

/** localStorage wrapper (browser). Falls back to memory if localStorage throws. */
class LocalStorageAdapter implements DevAllStorage {
  private fallback = new MemoryStorage()
  getItem(key: string): string | null {
    try {
      return (globalThis as any).localStorage.getItem(key)
    } catch (_e) {
      return this.fallback.getItem(key)
    }
  }
  setItem(key: string, value: string): void {
    try {
      ;(globalThis as any).localStorage.setItem(key, value)
    } catch (_e) {
      this.fallback.setItem(key, value)
    }
  }
  removeItem(key: string): void {
    try {
      ;(globalThis as any).localStorage.removeItem(key)
    } catch (_e) {
      this.fallback.removeItem(key)
    }
  }
}

/** React Native AsyncStorage (optional peer dependency), loaded lazily. */
class AsyncStorageAdapter implements DevAllStorage {
  private fallback = new MemoryStorage()
  private async lib(): Promise<any | null> {
    try {
      const mod: any = await import("@react-native-async-storage/async-storage")
      return mod.default ?? mod
    } catch (_e) {
      return null
    }
  }
  async getItem(key: string): Promise<string | null> {
    const lib = await this.lib()
    return lib ? lib.getItem(key) : this.fallback.getItem(key)
  }
  async setItem(key: string, value: string): Promise<void> {
    const lib = await this.lib()
    if (lib) await lib.setItem(key, value)
    else this.fallback.setItem(key, value)
  }
  async removeItem(key: string): Promise<void> {
    const lib = await this.lib()
    if (lib) await lib.removeItem(key)
    else this.fallback.removeItem(key)
  }
}

const sharedMemory = new MemoryStorage()
let _custom: DevAllStorage | null = null
let _resolved: DevAllStorage | null = null

/** Chooses the storage for the current runtime. */
function resolveDefault(): DevAllStorage {
  switch (detectEnvironment()) {
    case "browser":
      return new LocalStorageAdapter()
    case "react-native":
      return new AsyncStorageAdapter()
    default:
      return sharedMemory
  }
}

export function configureStorage(options: { storage?: DevAllStorage; filePath?: string }): void {
  _resolved = null
  _custom = options.storage ?? (options.filePath ? new FileStorage(options.filePath) : null)
}

export function getStorage(): DevAllStorage {
  if (_custom) return _custom
  if (!_resolved) _resolved = resolveDefault()
  return _resolved
}

export function resetStorage(): void {
  _custom = null
  _resolved = null
  sharedMemory.clear()
}
