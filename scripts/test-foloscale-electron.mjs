// Attach to Chromium in the installed executable; Forge disables Node inspection in release builds.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const require = createRequire(new URL("../apps/desktop/package.json", import.meta.url))
const { chromium, expect } = require("@playwright/test")

const executable = process.env.FOLOSCALE_INSTALLED_EXE
assert.ok(executable, "Set FOLOSCALE_INSTALLED_EXE to the installed Windows x64 app")

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1")
  await once(socket, "listening")
  const { port } = socket.address()
  await new Promise((resolve) => socket.close(resolve))
  return port
}

const profile = await mkdtemp(join(tmpdir(), "foloscale-electron-"))
const port = await freePort()
const endpoint = `http://127.0.0.1:${port}`
let child
let browser
let page

async function launch() {
  child = spawn(
    executable,
    [
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
      "--no-proxy-server",
      "--lang=en-US",
    ],
    {
      cwd: dirname(executable),
      env: { ...process.env, FOLO_E2E_USER_DATA_DIR: profile },
      stdio: ["ignore", "inherit", "inherit"],
    },
  )
}
async function attach() {
  const deadline = Date.now() + 45_000
  let lastError
  browser = undefined
  while (!browser && Date.now() < deadline) {
    try {
      const response = await fetch(`${endpoint}/json/version`, {
        signal: AbortSignal.timeout(1000),
      })
      if (response.ok) browser = await chromium.connectOverCDP(endpoint, { timeout: 3000 })
    } catch (error) {
      lastError = error
    }
    if (!browser) await delay(200)
  }
  if (!browser) throw new Error("Electron DevTools did not reopen", { cause: lastError })
  const context = browser.contexts()[0]
  page =
    context.pages().find((candidate) => candidate.url().startsWith("app://")) ??
    context.pages()[0] ??
    (await context.waitForEvent("page", { timeout: 15_000 }))
  await page.waitForLoadState("domcontentloaded")
  await page.waitForURL(/^app:\/\//)
  // Exercise the desktop layout even when the CI display has a small work area.
  await page.setViewportSize({ width: 1440, height: 1000 })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1200)
  await expect(page.locator("html")).toHaveAttribute("data-viewport", "desktop")
  await expect
    .poll(() => page.evaluate(() => globalThis.__foloscaleDesktop?.server.api))
    .toBeTruthy()
}

const visible = (id) => page.getByTestId(id).filter({ visible: true }).last()
const button = (name) =>
  page.getByRole("button", { name, exact: true }).filter({ visible: true }).last()

async function serverSettings() {
  await page.waitForFunction(() => typeof window.router?.showSettings === "function")
  if (!(await visible("foloscale-server-settings").isVisible())) {
    await page.evaluate(() => window.router.showSettings({ tab: "general" }))
  }
  await visible("foloscale-server-settings").click({ timeout: 30_000 })
}

async function switchServer(api) {
  const disconnected = once(browser, "disconnected", { signal: AbortSignal.timeout(30_000) })
  void disconnected.catch(() => {})
  if (api) {
    await visible("foloscale-api-url").fill(api)
    await visible("foloscale-web-url").fill(api)
    await button("Check connection").click()
    await expect(visible("foloscale-server-result")).toHaveText("Connected to FoloScale.")
  }
  try {
    await button(api ? "Save and restart" : "Restore official servers").click({ noWaitAfter: true })
  } catch (error) {
    // The window may close before Playwright receives the click acknowledgement.
    if (!/Target page, context or browser has been closed/.test(String(error))) throw error
  }
  await disconnected
  await attach()
  await expect
    .poll(() => page.evaluate(() => globalThis.__foloscaleDesktop.server.api))
    .toBe(api ?? "https://api.folo.is")
}

try {
  await launch()
  await attach()
  await serverSettings()
  await expect(visible("foloscale-active-server")).toContainText("https://api.folo.is")
  await button("Check connection").click()
  await expect(visible("foloscale-server-result")).toContainText("Enter your FoloScale server URL")
  await visible("foloscale-api-url").fill("http://example.invalid")
  await button("Check connection").click()
  await expect(visible("foloscale-server-result")).toContainText("Connection failed")
  console.log("Installed Electron loaded its bundled UI and validated runtime server settings.")

  if (process.env.FOLOSCALE_WIN_LIVE === "1") {
    const { runAcceptance } = await import("./test-foloscale-electron-live.mjs")
    await runAcceptance({
      getPage: () => page,
      getBrowser: () => browser,
      button,
      visible,
      serverSettings,
      switchServer,
      launch,
      attach,
    })
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  // The app may exit before it acknowledges Browser.close.
  if (page && browser?.isConnected()) {
    const closeBrowser = async () => {
      const cdp = await browser.newBrowserCDPSession()
      await cdp.send("Browser.close")
    }
    await Promise.race([closeBrowser().catch(() => {}), delay(3000)])
  }
  if (child?.exitCode === null) child.kill()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
