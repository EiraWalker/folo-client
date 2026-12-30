import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { promisify } from "node:util"
import { join, resolve } from "pathe"
import {
  allocatePort,
  native,
  nativeCredentials,
  startMiniflux,
  stopMiniflux,
} from "./foloscale-miniflux-fixture.ts"

const [built, executablePath] = process.argv.slice(2)
if (!built) throw new Error("Supply the extracted Folo Web directory and optionally Chromium")
const { chromium, expect: playwrightExpect } = createRequire(
  new URL("../apps/desktop/package.json", import.meta.url),
)("@playwright/test")
const expect = playwrightExpect.configure({ timeout: 30_000 })
const secondaryDB = process.env.FOLOSCALE_TEST_SECOND_DATABASE_URL
assert.ok(
  secondaryDB && secondaryDB !== process.env.FOLOSCALE_TEST_DATABASE_URL,
  "Use a separate disposable database for the second Folo origin",
)

const run = promisify(execFile)

async function checkCli(context, origin, email) {
  const cli = process.env.FOLOSCALE_WEB_CLI
  if (!cli) return

  const session = (await context.cookies(origin)).find(({ name }) => name.endsWith("session_token"))
  assert.match(session?.value ?? "", /^fs_[a-zA-Z0-9_-]{43}$/)
  const home = await mkdtemp(join(tmpdir(), "foloscale-cli-"))
  try {
    const { stdout } = await run(process.execPath, [resolve(cli), "--api-url", origin, "whoami"], {
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, FOLO_TOKEN: session.value },
      timeout: 15_000,
    }).catch((error) => {
      throw new Error(
        `Folo CLI failed: ${String(error.stderr ?? error.message).replaceAll(session.value, "[fixture token]")}`,
      )
    })
    assert.equal(JSON.parse(stdout).data.user.email, email)
    console.log("The official Folo CLI authenticated against the same local Miniflux user.")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

const hits = new Set()
const fixture = createServer((req, res) => {
  const url = new URL(req.url, "http://fixture.invalid")
  const localRoute = /^\/hub\/browser\/item\/(\d+)$/.exec(url.pathname)
  if (url.pathname === "/hub/") return res.end("Test RSSHub ready")
  if (url.pathname !== "/ordinary/feed.xml" && !localRoute) return res.writeHead(404).end()
  if (localRoute && url.searchParams.get("key") !== "browser-fixture-access-key")
    return res.writeHead(403).end()
  hits.add(url.pathname)
  const title = localRoute ? `Browser Route ${localRoute[1]}` : "Web Smoke Feed"
  const article = localRoute ? `Browser Article ${localRoute[1]}` : "Web Smoke Article"
  return res.writeHead(200, { "content-type": "application/rss+xml" }).end(`<?xml version="1.0"?>
    <rss version="2.0"><channel><title>${title}</title><description>Local fixture</description>
    <link>http://127.0.0.1/</link><item><title>${article}</title>
    <guid isPermaLink="false">${article}</guid><link>https://example.invalid/article/${localRoute?.[1] ?? "ordinary"}</link>
    <pubDate>${new Date().toUTCString()}</pubDate>
    <description><![CDATA[<p>Fixture article rendered by the upstream Folo app.</p>]]></description></item>
    </channel></rss>`)
}).listen(0, "127.0.0.1")
await once(fixture, "listening")
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`
const hub = `${fixtureOrigin}/hub/`
const source = `${fixtureOrigin}/ordinary/feed.xml`
const firstPort = await allocatePort()
const secondPort = await allocatePort()
const first = `http://localhost:${firstPort}`
const second = `http://127.0.0.1:${secondPort}`
const shell = { FOLO_WEB_DIR: resolve(built), FOLO_SUBSCRIPTION_LIMIT: "50" }
const firstEnv = {
  ...shell,
  FOLO_WEB_HOSTS: `localhost:${firstPort}`,
  FOLO_TRUSTED_RSSHUB_BASES: hub,
  FOLO_TRUSTED_FEED_BASES: `${fixtureOrigin}/ordinary/`,
}
const secondEnv = {
  ...shell,
  FOLO_WEB_HOSTS: `127.0.0.1:${secondPort}`,
  FOLO_API_HOSTS: `127.0.0.1:${secondPort}`,
  DATABASE_URL: secondaryDB,
}
let one
let two
let browser
let page
const recent = []
const pageErrors = []
let foreignCookieReachedCustomServer = false
const email = `browser-${Date.now()}@example.test`
const password = "browser-fixture-password-only"
try {
  one = await startMiniflux(firstPort, firstEnv)
  two = await startMiniflux(secondPort, secondEnv)
  await native(one.origin, "/v1/users", "POST", { username: email, password, is_admin: false })

  browser = await chromium.launch({ executablePath, headless: true })
  const context = await browser.newContext({
    locale: "en-US",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1000 },
  })
  const foreignToken = "foreign-official-fixture-sentinel"
  await context.addCookies([
    { name: "better-auth.session_token", value: foreignToken, url: "https://api.folo.is" },
  ])
  await context.route("**/*", async (route) => {
    const request = route.request()
    if (![first, second].includes(new URL(request.url()).origin)) return route.abort()
    const headers = await request.allHeaders()
    if (
      (headers.cookie ?? "").includes(foreignToken) ||
      (headers.authorization ?? "").includes(foreignToken)
    ) {
      foreignCookieReachedCustomServer = true
    }
    return route.continue()
  })
  page = await context.newPage()
  page.setDefaultTimeout(30_000)
  page.on("pageerror", (error) => pageErrors.push(error.message))
  page.on("response", (response) => {
    const url = new URL(response.url())
    if (
      [first, second].includes(url.origin) &&
      !/\.(?:css|js|woff2|png|svg|json|ico)$/.test(url.pathname)
    ) {
      recent.push([response.request().method(), url.pathname, response.status()])
    }
  })
  const visible = (name) => page.getByTestId(name).filter({ visible: true }).last()
  const wait = (method, path) => {
    const pending = page.waitForResponse(
      (response) =>
        response.request().method() === method && new URL(response.url()).pathname === path,
    )
    void pending.catch(() => {})
    return pending
  }
  await page.goto(`${first}/folo/connect`, { waitUntil: "domcontentloaded" })
  await page.getByLabel("Self-hosted server URL").fill("http://unknown.example.test")
  await page.getByRole("button", { name: "Check and save" }).click()
  await expect(page.locator("#status")).toContainText("Enter a self-hosted HTTPS origin")
  await page.getByLabel("Self-hosted server URL").fill(first)
  await page.getByRole("button", { name: "Check and save" }).click()
  await expect(page).toHaveURL(/timeline\/articles/)
  const loginInput = visible("login-email-input")
  const provider = visible("login-provider-credential")
  const loginButton = visible("login-button")
  await expect(loginInput.or(provider).or(loginButton).first()).toBeVisible({ timeout: 65_000 })
  if (!(await loginInput.isVisible()) && !(await provider.isVisible())) {
    // An anonymous API response can open the sign-in dialog while the button is being clicked.
    try {
      await loginButton.click({ timeout: 3000 })
    } catch (error) {
      if (!(await loginInput.or(provider).first().isVisible())) throw error
    }
  }
  if (!(await loginInput.isVisible())) {
    await provider.click()
    if (await visible("register-email-input").isVisible())
      await visible("register-switch-login").click()
  }
  await loginInput.fill(email)
  await visible("login-password-input").fill(password)
  const signedIn = wait("POST", "/better-auth/sign-in/email")
  await visible("login-submit").click()
  assert.equal((await signedIn).status(), 200)
  await expect
    .poll(async () =>
      (await context.cookies(first)).some((cookie) => cookie.name.endsWith("session_token")),
    )
    .toBe(true)
  await expect(visible("profile-menu-trigger")).toBeVisible({ timeout: 30_000 })
  await page.waitForLoadState("domcontentloaded")
  console.log(
    "Browser connected using the server selector and signed in with a native Miniflux user.",
  )
  await checkCli(context, first, email)

  await page.goto(`${first}/rsshub`, { waitUntil: "domcontentloaded" })
  await page
    .getByRole("button", { name: /add new instance/i })
    .filter({ visible: true })
    .last()
    .click()
  await page.getByLabel("Base URL", { exact: true }).fill(hub)
  await page.getByLabel(/Access Key/).fill("browser-fixture-access-key")
  const onCreate = wait("POST", "/rsshub")
  await page
    .getByRole("button", { name: "Add", exact: true })
    .filter({ visible: true })
    .last()
    .click()
  assert.equal((await onCreate).status(), 200)
  const choose = page
    .getByRole("button", { name: "Use as Fallback", exact: true })
    .filter({ visible: true })
  await choose.first().click()
  const onUse = wait("POST", "/rsshub/use")
  await page
    .getByRole("dialog", { name: "RSSHub Instance" })
    .getByRole("button", { name: "Use as Fallback", exact: true })
    .click()
  assert.equal((await onUse).status(), 200)

  console.log("Browser selected the custom RSSHub instance.")
  await page.goto(`${first}/discover`, { waitUntil: "domcontentloaded" })
  const input = visible("discover-form-input")
  const routes = Array.from({ length: 31 }, (_, i) => `rsshub://browser/item/${i + 1}`)
  const guiRoutes = process.env.FOLO_WEB_ALL_UI === "1" ? routes.length : 2
  for (const url of [source, ...routes.slice(0, guiRoutes)]) {
    await input.fill(url)
    await input.press("Enter")
    const submit = visible("feed-form-submit")
    await expect(submit).toBeEnabled({ timeout: 15_000 })
    const onFollow = wait("POST", "/subscriptions")
    await submit.click()
    assert.equal((await onFollow).status(), 200, `Browser subscription for ${url}`)
    await expect(submit).toBeHidden({ timeout: 15_000 })
  }
  // The bulk phase uses the same authenticated browser and actual Folo subscription API.
  // FOLO_WEB_ALL_UI=1 executes every subscription through the graphical form instead.
  for (let i = guiRoutes; i < routes.length; i += 4) {
    const statuses = await page.evaluate(
      async (urls) =>
        Promise.all(
          urls.map(async (url) => {
            const response = await fetch("/subscriptions", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ url }),
            })
            return response.status
          }),
        ),
      routes.slice(i, i + 4),
    )
    assert.ok(
      statuses.every((status) => status === 200),
      `Browser bulk follow returned ${statuses}`,
    )
  }
  console.log(
    "Browser configured RSSHub, followed feeds through the Folo form, and verified 31 real RSSHub subscriptions.",
  )

  await page.goto(`${first}/timeline/articles/all/pending`, { waitUntil: "domcontentloaded" })
  const entryTitle = "Browser Article 31"
  const row = page.locator("[data-entry-id]").filter({ hasText: entryTitle, visible: true }).first()
  await expect(row).toBeVisible({ timeout: 55_000 })
  await row.locator("a[href]").first().click()
  await expect(visible("entry-render")).toContainText(
    "Fixture article rendered by the upstream Folo app.",
  )
  await expect(row).toHaveAttribute("data-read", "true")
  const toggle = visible("command-action-entry-read")
  const unread = wait("DELETE", "/reads")
  await toggle.click()
  assert.equal((await unread).status(), 200)
  await expect(row).toHaveAttribute("data-read", "false")
  const mark = wait("POST", "/reads")
  await toggle.click()
  assert.equal((await mark).status(), 200)
  await expect(row).toHaveAttribute("data-read", "true")
  const star = wait("POST", "/collections")
  await page
    .getByTestId(/command-action-entry-(star|collection)/)
    .filter({ visible: true })
    .last()
    .click()
  assert.equal((await star).status(), 200)
  const id = await row.getAttribute("data-entry-id")
  const owner = nativeCredentials(email, password)
  const feeds = await native(one.origin, "/v1/feeds", "GET", undefined, owner)
  assert.equal(feeds.length, 32)
  for (let i = 1; i <= 31; i++) {
    assert.ok(hits.has(`/hub/browser/item/${i}`))
    assert.ok(feeds.some((item) => item.feed_url === hub + `browser/item/${i}`))
  }
  const nativeFeed = feeds.find((item) => item.feed_url === hub + "browser/item/31")
  let nativeItems = await native(
    one.origin,
    `/v1/feeds/${nativeFeed.id}/entries`,
    "GET",
    undefined,
    owner,
  )
  assert.equal(nativeItems.entries[0].starred, true)
  assert.equal(nativeItems.entries[0].status, "read")
  await stopMiniflux(one.child)
  one = await startMiniflux(firstPort, firstEnv)
  nativeItems = await native(
    one.origin,
    `/v1/feeds/${nativeFeed.id}/entries`,
    "GET",
    undefined,
    owner,
  )
  assert.equal(nativeItems.entries[0].starred, true)
  assert.equal(nativeItems.entries[0].status, "read")
  await page.goto(`${first}/timeline/articles/all/${id}`, { waitUntil: "domcontentloaded" })
  await expect(visible("entry-render")).toContainText(
    "Fixture article rendered by the upstream Folo app.",
  )
  await expect(row).toHaveAttribute("data-read", "true")
  await page.locator("#foloscale-server-settings").click()
  await page.getByLabel("Self-hosted server URL").fill(second)
  await page.getByRole("button", { name: "Check and save" }).click()
  await page.waitForURL((url) => url.origin === second && url.pathname.startsWith("/timeline/"), {
    waitUntil: "domcontentloaded",
    timeout: 45_000,
  })
  await expect(loginInput.or(provider).or(loginButton).first()).toBeVisible({ timeout: 35_000 })
  const isolated = await page.evaluate(async () =>
    fetch("/better-auth/get-session").then((response) => response.json()),
  )
  assert.equal(isolated, null)
  assert.equal(foreignCookieReachedCustomServer, false)
  assert.equal(
    (await context.cookies(second)).some((cookie) => cookie.name.endsWith("session_token")),
    false,
  )
  assert.equal(await page.getByText(entryTitle, { exact: true }).count(), 0)
  await page.goto(`${second}/folo/connect`, { waitUntil: "domcontentloaded" })
  const officialNavigation = page.waitForRequest(
    (request) => new URL(request.url()).origin === "https://app.folo.is",
  )
  void officialNavigation.catch(() => {})
  await page.getByRole("link", { name: "Restore official server" }).click()
  assert.ok((await officialNavigation).isNavigationRequest())
  console.log(
    "Browser verified detail, read/unread, collection state after restart, server isolation and restore-default navigation.",
  )
} catch (error) {
  console.error("Recent local API responses:", JSON.stringify(recent.slice(-28)))
  console.error("Browser errors:", JSON.stringify(pageErrors.slice(-10)))
  if (page) console.error("Visible text:", (await page.locator("body").innerText()).slice(0, 2300))
  throw error
} finally {
  await browser?.close()
  await Promise.all([one, two].filter(Boolean).map((instance) => stopMiniflux(instance.child)))
  await new Promise((done) => fixture.close(done))
}
