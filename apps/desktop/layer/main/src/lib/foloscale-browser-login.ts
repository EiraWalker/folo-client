import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"

import { callWindowExpose } from "@follow/shared/bridge"
import { DEFAULT_VALUES } from "@follow/shared/env.common"
import { getFoloScaleDesktop } from "@follow/shared/foloscale-desktop"
import { shell } from "electron"

import { WindowManager } from "~/manager/window"

let pending: (() => void) | undefined

export async function beginOfficialBrowserLogin(provider: string) {
  if (
    getFoloScaleDesktop()?.custom !== false ||
    !["apple", "github", "google"].includes(provider)
  ) {
    throw new Error("Official browser sign-in is unavailable for this server")
  }

  pending?.()
  const path = `/callback/${randomBytes(24).toString("base64url")}`
  let callbackOrigin = ""
  const server = createServer((request, response) => {
    if (!URL.canParse(request.url ?? "/", callbackOrigin)) {
      response.writeHead(400).end()
      return
    }
    const url = new URL(request.url ?? "/", callbackOrigin)
    const token = url.searchParams.get("token")
    if (
      request.method !== "GET" ||
      url.origin !== callbackOrigin ||
      request.headers.host !== new URL(callbackOrigin).host ||
      url.pathname !== path ||
      !token ||
      token.length > 1024
    ) {
      response.writeHead(404).end()
      return
    }
    const window = WindowManager.getMainWindow()
    if (!window || window.isDestroyed()) {
      response.writeHead(410).end()
      stop()
      return
    }
    response
      .writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
      })
      .end("Return to FoloScale to finish signing in.")
    stop()
    void callWindowExpose(window)
      .applyOneTimeToken(token)
      .catch(() => {})
  })

  const stop = () => {
    clearTimeout(timeout)
    server.close()
    server.closeIdleConnections()
    if (pending === stop) pending = undefined
  }
  server.requestTimeout = 10_000
  const timeout = setTimeout(stop, 180_000)
  timeout.unref()
  pending = stop
  try {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Could not bind sign-in callback")
    callbackOrigin = `http://127.0.0.1:${address.port}`

    // The official Web login already uses this loopback callback for the upstream CLI.
    const url = new URL("/login", DEFAULT_VALUES.PROD.WEB_URL)
    url.searchParams.set("provider", provider)
    url.searchParams.set("cli_callback", callbackOrigin + path)
    await shell.openExternal(url.href)
  } catch (error) {
    stop()
    throw error
  }
}
