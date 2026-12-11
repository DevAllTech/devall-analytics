import { v4 as uuidv4 } from "uuid"
import { detectEnvironment, nodeRequire } from "../platform"

const DEVICE_ID_KEY = "devall_device_id"

let _cachedDeviceId: string | null = null

export async function getDeviceId(): Promise<string> {
  if (_cachedDeviceId) return _cachedDeviceId

  const env = detectEnvironment()

  switch (env) {
    case "react-native":
      return getDeviceIdNative()
    case "browser":
      return getDeviceIdBrowser()
    case "node":
    default:
      return getDeviceIdNode()
  }
}

async function getDeviceIdBrowser(): Promise<string> {
  try {
    const stored = localStorage.getItem(DEVICE_ID_KEY)
    if (stored) {
      _cachedDeviceId = stored
      return stored
    }

    const id = uuidv4()
    _cachedDeviceId = id
    localStorage.setItem(DEVICE_ID_KEY, id)
    return id
  } catch (_error) {
    // localStorage blocked (private mode, sandboxed iframe): keep an in-memory id.
    const id = _cachedDeviceId ?? uuidv4()
    _cachedDeviceId = id
    return id
  }
}

async function getDeviceIdNative(): Promise<string> {
  try {
    const AsyncStorage = await import(
      "@react-native-async-storage/async-storage"
    )
    const stored = await AsyncStorage.default.getItem(DEVICE_ID_KEY)
    if (stored) {
      _cachedDeviceId = stored
      return stored
    }

    const id = uuidv4()
    _cachedDeviceId = id
    await AsyncStorage.default.setItem(DEVICE_ID_KEY, id)
    return id
  } catch (error) {
    console.warn("Erro ao acessar AsyncStorage", error)
    return uuidv4()
  }
}

function getDeviceIdNode(): string {
  try {
    const fs = nodeRequire("fs")
    const path = nodeRequire("path")
    // __dirname does not exist in the ESM build: fall back to the home directory.
    const os = nodeRequire("os")
    const dir = typeof __dirname !== "undefined" ? __dirname : os.homedir()
    const filePath = path.resolve(dir, ".devall-device-id")
    if (fs.existsSync(filePath)) {
      const storedId = fs.readFileSync(filePath, "utf8").trim()
      if (storedId) {
        _cachedDeviceId = storedId
        return storedId
      }
    }
    const newId = uuidv4()
    fs.writeFileSync(filePath, newId)
    _cachedDeviceId = newId
    return newId
  } catch (error) {
    console.error("Erro ao lidar com deviceId no Node.js:", error)
    const fallback = uuidv4()
    _cachedDeviceId = fallback
    return fallback
  }
}
