import { createHash } from "node:crypto"
import { mkdirSync, readFileSync } from "node:fs"
import { rename, writeFile } from "node:fs/promises"

import { DEFAULT_VALUES } from "@follow/shared/env.common"
import type { FoloScaleDesktop, FoloScaleServer } from "@follow/shared/foloscale-desktop"
import { app, net, session } from "electron"
import { dirname, join } from "pathe"

declare const FOLOSCALE_DESKTOP: boolean

const official = { api: DEFAULT_VALUES.PROD.API_URL, web: DEFAULT_VALUES.PROD.WEB_URL }

export function normalizeServer(input: FoloScaleServer): FoloScaleServer {
  const origin = (value: string) => {
    const url = new URL(value.trim())
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      throw new Error("Expected an HTTPS origin or a loopback HTTP origin")
    }
    return url.origin
  }
  const api = origin(input.api)
  const web = origin(input.web || input.api)
  if (
    [api, web].some((address) => {
      const { hostname } = new URL(address)
      return /(?:^|\.)(?:folo\.is|follow\.is|follow\.rssnext\.io)$/.test(hostname)
    })
  ) {
    throw new Error("Use Restore official servers to connect to Folo")
  }
  return { api, web }
}

const enabled = typeof FOLOSCALE_DESKTOP !== "undefined" && FOLOSCALE_DESKTOP
const root = enabled
  ? process.env.FOLO_E2E_USER_DATA_DIR || join(app.getPath("appData"), "FoloScale")
  : ""
const configPath = join(root, "server.json")

function loadProfile(): FoloScaleDesktop {
  try {
    const server = normalizeServer(JSON.parse(readFileSync(configPath, "utf8")).server)
    return { server, custom: true }
  } catch {
    return { server: official, custom: false }
  }
}

export const desktopProfile = enabled ? loadProfile() : undefined

// Runs before imports that construct clients, open databases, or start Electron sessions.
if (desktopProfile) {
  const key = desktopProfile.custom
    ? createHash("sha256").update(JSON.stringify(desktopProfile.server)).digest("hex")
    : "official"
  const profilePath = join(root, "profiles", key)
  mkdirSync(profilePath, { recursive: true })
  app.setName("FoloScale")
  app.setPath("userData", profilePath)
  app.setPath("sessionData", profilePath)
  Object.defineProperty(globalThis, "__foloscaleDesktop", { value: desktopProfile })
}

async function readProbe(response: Response): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Empty server response")
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 4096) throw new Error("Unexpected server response")
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

export async function checkServer(input: FoloScaleServer) {
  if (!desktopProfile) throw new Error("Server settings are unavailable in this build")
  const configured = normalizeServer(input)
  const signal = AbortSignal.timeout(8000)
  const options = {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal,
  } as const
  const response = await net.fetch(new URL("/folo/healthz", configured.api).href, options)
  if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
    throw new Error("The API origin did not return a FoloScale health response")
  }
  const health = await readProbe(response)
  if (health.service !== "foloscale" || health.status !== "ok") {
    throw new Error("The API origin did not return a FoloScale health response")
  }
  const api = await net.fetch(new URL("/status/configs", configured.api).href, options)
  if (!api.ok || (await readProbe(api)).code !== 0) {
    throw new Error("The API origin is missing the Folo API routes")
  }
  const web = await net.fetch(new URL("/folo/connect", configured.web).href, {
    ...options,
    method: "HEAD",
  })
  if (!web.ok || !web.headers.get("content-type")?.startsWith("text/html")) {
    throw new Error("The Web origin did not return the FoloScale connection page")
  }
  return configured
}

let switching = false

export async function switchServer(input: FoloScaleServer | null) {
  if (!desktopProfile || switching) throw new Error("Server settings are unavailable")
  switching = true
  try {
    const server = input && (await checkServer(input))
    await session.defaultSession.cookies.flushStore()
    mkdirSync(dirname(configPath), { recursive: true })
    const temporary = `${configPath}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify({ server }), { mode: 0o600 })
    await rename(temporary, configPath)
    setTimeout(() => {
      const args = process.argv
        .slice(1)
        .filter((arg) => !/^(?:folo|follow|foloscale):\/\//i.test(arg))
      app.relaunch({ args })
      app.quit()
    }, 100)
  } catch (error) {
    switching = false
    throw error
  }
}
