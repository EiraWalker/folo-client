import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"

import { join } from "pathe"
import { afterEach, expect, it, vi } from "vitest"

const { fetch, cookies } = vi.hoisted(() => ({
  fetch: vi.fn(),
  cookies: { get: vi.fn().mockResolvedValue([]), set: vi.fn() },
}))

vi.mock("electron", () => ({
  app: { getPath: () => process.env.FOLO_E2E_USER_DATA_DIR, setName: vi.fn(), setPath: vi.fn() },
  net: { fetch },
  protocol: { registerSchemesAsPrivileged: vi.fn() },
}))
vi.mock("electron-ipc-decorator", () => ({ IpcMethod: () => () => {}, IpcService: class {} }))
vi.mock("~/manager/window", () => ({
  WindowManager: { getMainWindow: () => ({ webContents: { session: { cookies } } }) },
}))
vi.mock("~/lib/cli-session-sync", () => ({}))
vi.mock("~/lib/foloscale-browser-login", () => ({}))
vi.mock("~/lib/user", () => ({}))
vi.mock("~/logger", () => ({}))
vi.mock("./bootstrap", () => ({}))

let profileRoot: string | undefined

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  if (profileRoot) rmSync(profileRoot, { recursive: true, force: true })
})

it.each([
  { api: "http://127.0.0.1:3210", previous: "https://api.folo.is" },
  { api: "http://127.0.0.1:4321", previous: "http://127.0.0.1:3210" },
])("uses the saved API $api on launch and rejects $previous", async ({ api, previous }) => {
  vi.resetModules()
  vi.stubGlobal("ELECTRON", true)
  vi.stubGlobal("FOLOSCALE_DESKTOP", true)
  vi.stubGlobal("__foloscaleDesktop", undefined)
  vi.stubEnv("VITE_API_URL", "https://api.folo.is")
  profileRoot = mkdtempSync(join(tmpdir(), "foloscale-startup-"))
  vi.stubEnv("FOLO_E2E_USER_DATA_DIR", profileRoot)
  writeFileSync(join(profileRoot, "server.json"), JSON.stringify({ server: { api, web: api } }))

  await import("./index")
  const { AuthService } = await import("./ipc/services/auth")
  const service = new AuthService()
  const login = "/better-auth/sign-in/email"
  const request = {
    method: "POST",
    headers: { authorization: "Bearer fixture-token", cookie: "fixture=renderer" },
    body: JSON.stringify({ email: "reader", password: "fixture-password" }),
  }
  fetch.mockResolvedValueOnce(
    Response.json(
      { user: { name: "reader" } },
      {
        headers: { "set-cookie": "better-auth.session_token=fixture-session; Path=/; HttpOnly" },
      },
    ),
  )

  await expect(service.fetchWithAuth({ ...request, url: `${api}${login}` })).resolves.toMatchObject(
    {
      status: 200,
      headers: [["content-type", "application/json"]],
    },
  )
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledWith(
    `${api}${login}`,
    expect.objectContaining({
      body: request.body,
      credentials: "omit",
      redirect: "error",
    }),
  )
  const headers = new Headers(fetch.mock.calls[0]?.[1].headers)
  expect(headers.get("origin")).toBe(api)
  expect(headers.has("authorization")).toBe(false)
  expect(headers.has("cookie")).toBe(false)
  expect(cookies.set).toHaveBeenCalledWith(expect.objectContaining({ url: api, httpOnly: true }))

  fetch.mockClear()
  cookies.get.mockClear()
  await expect(service.fetchWithAuth({ ...request, url: `${previous}${login}` })).rejects.toThrow(
    "Refusing to proxy non-API request",
  )
  expect(fetch).not.toHaveBeenCalled()
  expect(cookies.get).not.toHaveBeenCalled()
})
