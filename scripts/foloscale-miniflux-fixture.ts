import assert from "node:assert/strict"
import type { ChildProcess } from "node:child_process"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:net"
import { setTimeout as delay } from "node:timers/promises"

export const binary = process.env.FOLOSCALE_BIN
export const adminName = "fixture-foloscale-admin"
export const adminPassword = "fixture-foloscale-admin-only"
const authorization = `Basic ${Buffer.from(`${adminName}:${adminPassword}`).toString("base64")}`

export async function allocatePort() {
  const reservation = createServer().listen(0, "127.0.0.1")
  await once(reservation, "listening")
  const bound = reservation.address()
  assert.ok(bound && typeof bound !== "string")
  await new Promise<void>((done) => reservation.close(() => done()))
  return bound.port
}

export async function native<T>(
  origin: string,
  path: string,
  method = "GET",
  value?: unknown,
  credentials = authorization,
) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { Authorization: credentials, "Content-Type": "application/json" },
    body: value === undefined ? undefined : JSON.stringify(value),
  })
  assert.ok(response.ok, `Miniflux ${method} ${path} -> HTTP ${response.status}`)
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>)
}

export function nativeCredentials(name: string, password: string) {
  return `Basic ${Buffer.from(`${name}:${password}`).toString("base64")}`
}

export async function stopMiniflux(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, "exit")
  const deadline = setTimeout(() => child.kill("SIGKILL"), 35_000)
  try {
    child.kill("SIGTERM")
    const [code, signal] = await exit
    assert.equal(signal, null, "Miniflux shutdown did not finish gracefully")
    assert.equal(code, 0)
  } finally {
    clearTimeout(deadline)
  }
}

export async function startMiniflux(port: number, env: Record<string, string | undefined> = {}) {
  const db = env.DATABASE_URL ?? process.env.FOLOSCALE_TEST_DATABASE_URL
  assert.ok(binary, "Set FOLOSCALE_BIN to the built custom Miniflux binary")
  assert.ok(db, "Set FOLOSCALE_TEST_DATABASE_URL to a disposable PostgreSQL database")
  assert.ok(
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(db).hostname),
    "Test database must use loopback",
  )
  const listener = `127.0.0.1:${port}`
  const origin = `http://${listener}`
  const child = spawn(binary, [], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      LISTEN_ADDR: listener,
      DATABASE_URL: db,
      BASE_URL: origin,
      RUN_MIGRATIONS: "1",
      CREATE_ADMIN: "1",
      ADMIN_USERNAME: adminName,
      ADMIN_PASSWORD: adminPassword,
      FOLO_ENABLED: "1",
      FOLO_API_HOSTS: `localhost:${port}`,
      FETCHER_ALLOW_PRIVATE_NETWORKS: "0",
      HTTP_CLIENT_TIMEOUT: "2",
      LOG_LEVEL: "info",
      POLLING_FREQUENCY: "1",
      BATCH_SIZE: "200",
      ...env,
    },
  })
  let startup = ""
  for (const pipe of [child.stdout, child.stderr])
    pipe?.on("data", (text) => {
      startup = (startup + text).slice(-6500)
    })
  for (let i = 0; i < 600; i++) {
    if (child.exitCode !== null) break
    if (
      await fetch(`${origin}/folo/healthz`).then(
        (response) => response.ok,
        () => false,
      )
    ) {
      return { child, origin, url: `http://localhost:${port}` }
    }
    await delay(100)
  }
  await stopMiniflux(child).catch(() => {})
  throw new Error(
    `Custom Miniflux did not start.\n${startup.replaceAll(adminPassword, "[fixture password]")}`,
  )
}
