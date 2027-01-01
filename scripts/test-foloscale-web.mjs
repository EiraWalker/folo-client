import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { promisify } from "node:util"

import { join, resolve } from "pathe"

import { fixtureRSSHub, subscribeBilibili } from "./foloscale-feed-fixture.mjs"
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
  assert.match(session?.value ?? "", /^fs_[\w-]{43}$/)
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
const fixtureKey = "browser-fixture-access-key"
const fixture = createServer((req, res) => {
  const url = new URL(req.url, "http://fixture.invalid")
  const localRoute = /^\/hub\/browser\/item\/(\d+)$/.exec(url.pathname)
  if (fixtureRSSHub(req, res, fixtureKey)) return
  if (url.pathname !== "/ordinary/feed.xml" && !localRoute) return res.writeHead(404).end()
  if (localRoute && url.searchParams.get("key") !== fixtureKey) return res.writeHead(403).end()
  hits.add(url.pathname)
  const title = localRoute ? `Browser Route ${localRoute[1]}` : "Web Smoke Feed"
  const article = localRoute ? `Browser Article ${localRoute[1]}` : "Web Smoke Article"
  const articleURL = localRoute
    ? `https://example.invalid/article/${localRoute[1]}`
    : `http://${req.headers.host}/ordinary/article`
  return res.writeHead(200, { "content-type": "application/rss+xml" }).end(`<?xml version="1.0"?>
    <rss version="2.0"><channel><title>${title}</title><description>Local fixture</description>
    <link>http://127.0.0.1/</link><item><title>${article}</title>
    <guid isPermaLink="false">${article}</guid><link>${articleURL}</link>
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
  FOLO_TRUSTED_RSSHUB_BASES: `${hub},${fixtureOrigin}/hub-two/`,
  FOLO_TRUSTED_FEED_BASES: `${fixtureOrigin}/ordinary/,${hub}`,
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
let firstCookieReachedSecond = false
let firstSessionToken = ""
const profileKey = "foloscale.server-origin"
const email = `browser-fixture-${Date.now()}`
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
    if (
      new URL(request.url()).origin === second &&
      firstSessionToken &&
      ((headers.cookie ?? "").includes(firstSessionToken) ||
        (headers.authorization ?? "").includes(firstSessionToken))
    ) {
      firstCookieReachedSecond = true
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
  await page.goto(`${first}/`, { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("heading", { name: "Choose a Folo server" })).toBeVisible()
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), profileKey), null)
  await page.getByLabel("Self-hosted server URL").fill("http://unknown.example.test")
  await page.getByRole("button", { name: "Check and save" }).click()
  await expect(page.locator("#status")).toContainText("Enter a self-hosted HTTPS origin")
  await page.getByLabel("Self-hosted server URL").fill(`http://localhost:${secondPort}`)
  await page.getByRole("button", { name: "Check and save" }).click()
  await expect(page.locator("#status")).toContainText("Use a separate hostname")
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
  if (!(await loginInput.isVisible()) && (await provider.isVisible())) {
    await provider.click()
    if (await visible("register-email-input").isVisible())
      await visible("register-switch-login").click()
  }
  await expect(loginInput).toBeVisible()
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
  firstSessionToken =
    (await context.cookies(first)).find(({ name }) => name.endsWith("session_token"))?.value ?? ""
  assert.ok(firstSessionToken)
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), profileKey), first)
  assert.equal(await page.locator("#foloscale-server-settings").count(), 0)

  // A remembered selection is independent of a connection probe and authentication.
  // Simulate a failing health endpoint without losing either the profile or the login.
  const blockedHealth = `${first}/folo/healthz`
  await context.route(blockedHealth, (route) => route.abort())
  for (const path of ["/", "/folo/connect"]) {
    await page.goto(`${first}${path}`, { waitUntil: "commit" })
    await expect(page).toHaveURL(/timeline\/articles/)
    await expect(visible("profile-menu-trigger")).toBeVisible()
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), profileKey), first)
  }
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(visible("profile-menu-trigger")).toBeVisible()
  const reopened = await context.newPage()
  await reopened.goto(`${first}/`, { waitUntil: "commit" })
  await expect(reopened).toHaveURL(/timeline\/articles/)
  await reopened.close()

  // Explicit server settings still permit changing the server, but a failed check
  // cannot discard the remembered origin.
  await page.evaluate(() => window.router.showSettings({ tab: "general" }))
  await expect(visible("foloscale-server-settings")).toBeVisible()
  await visible("foloscale-server-settings").click()
  await expect(page).toHaveURL(/folo\/connect\?settings=1/)
  await expect(page.getByRole("heading", { name: "Server settings" })).toBeVisible()
  await page.getByRole("button", { name: "Check and save" }).click()
  await expect(page.locator("#status")).toContainText("Could not reach that server")
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), profileKey), first)
  await page.getByRole("link", { name: "Back to Folo" }).click()
  await expect(page).toHaveURL(/timeline\/articles/)
  await context.unroute(blockedHealth)

  const persisted = await context.storageState()
  // Browser restart restores persisted profile but does not require a surviving session.
  // A legacy authenticated visitor without a profile also migrates automatically.
  for (const [label, state] of [
    ["expired", { cookies: [], origins: persisted.origins }],
    ["legacy", { cookies: persisted.cookies, origins: [] }],
  ]) {
    const restored = await browser.newContext({
      storageState: state,
      serviceWorkers: "block",
      locale: "en-US",
    })
    try {
      await restored.route("**/*", (route) =>
        [first, second].includes(new URL(route.request().url()).origin)
          ? route.continue()
          : route.abort(),
      )
      const restoredPage = await restored.newPage()
      await restoredPage.goto(`${first}/folo/connect`, { waitUntil: "commit" })
      await expect(restoredPage).toHaveURL(/timeline\/articles/)
      assert.equal(
        await restoredPage.evaluate((key) => localStorage.getItem(key), profileKey),
        first,
      )
      if (label === "expired") {
        const signIn = restoredPage
          .getByTestId("login-email-input")
          .or(restoredPage.getByTestId("login-provider-credential"))
          .or(restoredPage.getByTestId("login-button"))
          .filter({ visible: true })
          .first()
        await expect(signIn).toBeVisible({ timeout: 60_000 })
      } else {
        await expect(
          restoredPage.getByTestId("profile-menu-trigger").filter({ visible: true }).last(),
        ).toBeVisible()
      }
      assert.equal(
        await restoredPage.getByRole("heading", { name: "Choose a Folo server" }).count(),
        0,
      )
    } finally {
      await restored.close()
    }
  }
  console.log(
    "Remembered root, reload, old selector, reopened tab, failed probe, migrated login and expired session passed.",
  )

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
  await expect(
    page.getByTestId("rsshub-instance-card").getByText("Primary", { exact: true }),
  ).toBeVisible()

  console.log("Browser selected the custom RSSHub instance.")
  await subscribeBilibili({
    page,
    visible,
    expect,
    homepage: `${fixtureOrigin}/ordinary/creator/946974`,
    navigate: (path) => page.goto(new URL(path, first).href, { waitUntil: "domcontentloaded" }),
  })
  console.log(
    "Browser resolved the Bilibili homepage, rendered real preview entries, and displayed the subscribed cover in Videos.",
  )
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
  const otherEntryId = await page
    .locator("[data-entry-id]")
    .filter({ hasText: "Browser Article 30", visible: true })
    .first()
    .getAttribute("data-entry-id")
  assert.ok(otherEntryId)
  const secondDevice = await browser.newContext({
    locale: "en-US",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1000 },
  })
  await secondDevice.route("**/*", (route) =>
    new URL(route.request().url()).origin === first ? route.continue() : route.abort(),
  )
  const otherPage = await secondDevice.newPage()
  const other = (name) => otherPage.getByTestId(name).filter({ visible: true }).last()
  await otherPage.goto(`${first}/timeline/articles/all/${otherEntryId}`, {
    waitUntil: "domcontentloaded",
  })
  await expect(other("login-email-input").or(other("login-button")).first()).toBeVisible()
  if (
    !(await other("login-email-input").isVisible()) &&
    (await other("login-button").isVisible())
  ) {
    await other("login-button")
      .click({ timeout: 3000 })
      .catch(() => {})
  }
  await expect(other("login-email-input")).toBeVisible()
  await other("login-email-input").fill(email)
  await other("login-password-input").fill(password)
  await other("login-submit").click()
  const otherRow = otherPage
    .locator("[data-entry-id]")
    .filter({ hasText: entryTitle, visible: true })
    .first()
  await expect(otherRow).toBeVisible()
  await row.locator("a[href]").first().click()
  await expect(visible("entry-render")).toContainText(
    "Fixture article rendered by the upstream Folo app.",
  )
  await expect(row).toHaveAttribute("data-read", "true")
  const focusOtherPage = () => otherPage.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect
    .poll(
      async () => {
        await focusOtherPage()
        return otherRow.getAttribute("data-read")
      },
      { timeout: 65_000, intervals: [500, 1000, 1500] },
    )
    .toBe("true")
  const originalCursor = await otherPage.evaluate(() =>
    fetch("/sync/state")
      .then((result) => result.json())
      .then(({ data }) => data.lastSyncId),
  )
  await secondDevice.setOffline(true)
  const toggle = visible("command-action-entry-read")
  const unread = wait("DELETE", "/reads")
  await toggle.click()
  assert.equal((await unread).status(), 200)
  await expect(row).toHaveAttribute("data-read", "false")
  const star = wait("POST", "/collections")
  await page
    .getByTestId(/command-action-entry-(star|collection)/)
    .filter({ visible: true })
    .last()
    .click()
  assert.equal((await star).status(), 200)
  await expect(otherRow).toHaveAttribute("data-read", "true")
  await secondDevice.setOffline(false)
  await expect
    .poll(
      async () => {
        await focusOtherPage()
        return otherRow.getAttribute("data-read")
      },
      { timeout: 65_000, intervals: [500, 1000, 1500] },
    )
    .toBe("false")
  const mark = wait("POST", "/reads")
  await toggle.click()
  assert.equal((await mark).status(), 200)
  await expect(row).toHaveAttribute("data-read", "true")
  const delta = await otherPage.evaluate(
    (cursor) =>
      fetch(`/sync/delta?lastSyncId=${cursor}&limit=4`)
        .then((result) => result.json())
        .then(({ data }) => data),
    originalCursor,
  )
  assert.ok(delta.lastSyncId > originalCursor && !delta.reset)
  assert.ok(delta.actions.some(({ model }) => model === "collection"))
  await otherPage.evaluate(() => window.router.navigate("/timeline/articles/collections/pending"))
  await expect(otherRow).toBeVisible()

  await page.evaluate(() => window.router.showSettings({ tab: "general" }))
  const fadeRead = page.getByRole("switch", { name: "Fade Read Items" })
  await expect(fadeRead).toHaveAttribute("aria-checked", "false")
  const updatedSettings = wait("PATCH", "/settings/general")
  await fadeRead.click()
  const savedSettings = await updatedSettings
  assert.equal(savedSettings.status(), 200)
  const { version } = await savedSettings.json()
  assert.ok(Number.isInteger(version) && version > 0)
  const conflictingSetting = await otherPage.evaluate(async (expectedVersion) => {
    const response = await fetch("/settings/general", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dimRead: false, expectedVersion }),
    })
    return response.status
  }, version - 1)
  assert.equal(conflictingSetting, 409)
  await otherPage.evaluate(() => {
    window.router.showSettings({ tab: "general" })
    window.dispatchEvent(new Event("focus"))
  })
  await expect
    .poll(
      async () => {
        await focusOtherPage()
        return otherPage
          .getByRole("switch", { name: "Fade Read Items" })
          .getAttribute("aria-checked")
      },
      { timeout: 65_000, intervals: [500, 1000, 1500] },
    )
    .toBe("true")
  await page.keyboard.press("Escape")
  await secondDevice.close()
  console.log(
    "Two browser profiles received read, collection and preference changes from the same local account.",
  )

  const id = await row.getAttribute("data-entry-id")
  const owner = nativeCredentials(email, password)
  const feeds = await native(one.origin, "/v1/feeds", "GET", undefined, owner)
  assert.equal(feeds.length, 33)
  for (let i = 1; i <= 31; i++) {
    assert.ok(hits.has(`/hub/browser/item/${i}`))
    assert.ok(feeds.some((item) => item.feed_url === `${hub}browser/item/${i}`))
  }
  const nativeFeed = feeds.find((item) => item.feed_url === `${hub}browser/item/31`)
  let nativeItems = await native(
    one.origin,
    `/v1/feeds/${nativeFeed.id}/entries`,
    "GET",
    undefined,
    owner,
  )
  assert.equal(nativeItems.entries[0].starred, true)
  assert.equal(nativeItems.entries[0].status, "read")
  const accountRequest = async ({ path, method, body }) =>
    page.evaluate(
      async ({ path, method, body }) => {
        const response = await fetch(path, {
          method,
          headers: { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        return { status: response.status, json: await response.json() }
      },
      { path, method, body },
    )
  const snapshot = await accountRequest({ path: "/subscriptions" })
  const video = snapshot.json.data.find(({ view }) => view === 3)
  assert.equal(video.category, "Fixture video category")
  await page.goto(`${first}/timeline/videos/all/pending`, { waitUntil: "domcontentloaded" })
  const categoryRow = page.getByText(video.category, { exact: true }).first()
  await categoryRow.click({ button: "right" })
  await page.getByText("Rename Category", { exact: true }).click()
  const categoryInput = page.locator('input[name="category"]')
  await categoryInput.fill("Renamed fixture videos")
  const renamed = wait("PATCH", "/categories")
  await categoryInput.press("Enter")
  assert.equal((await renamed).status(), 200)
  await expect(page.getByText("Renamed fixture videos", { exact: true }).first()).toBeVisible()

  await page.goto(`${first}/rsshub`, { waitUntil: "domcontentloaded" })
  await page
    .getByRole("button", { name: /add new instance/i })
    .last()
    .click()
  await page.getByLabel("Base URL", { exact: true }).fill(`${fixtureOrigin}/hub-two/`)
  await page.getByLabel(/Access Key/).fill(`${fixtureKey}-second`)
  const secondCreated = wait("POST", "/rsshub")
  await page.getByRole("button", { name: "Add", exact: true }).last().click()
  assert.equal((await secondCreated).status(), 200)
  const alternate = (await accountRequest({ path: "/rsshub/list" })).json.data.find(({ baseUrl }) =>
    baseUrl.endsWith("/hub-two/"),
  )
  assert.ok(alternate)
  await page.goto(`${first}/discover`, { waitUntil: "domcontentloaded" })
  await input.fill("rsshub://bilibili/user/video/946974")
  await visible("discover-form-submit").click()
  const feedForm = visible("feed-form-container")
  await expect(feedForm).toBeVisible()
  await feedForm.getByTestId("rsshub-instance-select").selectOption(alternate.id)
  const providerUpdate = wait("PATCH", "/subscriptions")
  await visible("feed-form-submit").click()
  assert.equal((await providerUpdate).status(), 200)
  const changedVideo = (await accountRequest({ path: `/feeds?id=${video.feedId}` })).json.data
  assert.equal(changedVideo.feed.rsshubInstanceId, alternate.id)
  await page.goto(`${first}/rsshub`, { waitUntil: "domcontentloaded" })
  const defaultChange = wait("POST", "/rsshub/use")
  await page
    .getByTestId("rsshub-instance-card")
    .filter({ hasText: `${fixtureOrigin}/hub-two/` })
    .getByTestId("rsshub-set-default")
    .click()
  assert.equal((await defaultChange).status(), 200)
  const sameVideo = (await accountRequest({ path: `/feeds?id=${video.feedId}` })).json.data
  assert.equal(sameVideo.feed.rsshubInstanceId, alternate.id)

  assert.ok(
    !JSON.stringify(await accountRequest({ path: `/rsshub?id=${alternate.id}` })).includes(
      fixtureKey,
    ),
  )

  const ordinary = snapshot.json.data.find(({ feeds }) => feeds.url === source)
  assert.ok(ordinary)
  await page.goto(`${first}/timeline/articles/${ordinary.feedId}/pending`, {
    waitUntil: "domcontentloaded",
  })
  const ordinaryRow = page
    .locator("[data-entry-id]")
    .filter({ hasText: "Web Smoke Article", visible: true })
    .first()
  await expect(ordinaryRow).toBeVisible()
  await ordinaryRow.locator("a[href]").first().click()
  await expect(visible("entry-render")).toContainText("Fixture article rendered")
  await visible("command-action-entry-ability").click()
  await expect(visible("entry-render")).toContainText("This complete article came from the page")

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
  const persistedSettings = await accountRequest({ path: "/settings" })
  assert.equal(persistedSettings.json.settings.general.dimRead, true)

  await page.evaluate(() => window.router.showSettings({ tab: "general" }))
  await visible("foloscale-server-settings").click()
  await expect(page).toHaveURL(/folo\/connect\?settings=1/)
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
  assert.equal(firstCookieReachedSecond, false)
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), profileKey))
    .toBe(second)
  await expect(page).not.toHaveURL(/foloscale-connect/)
  await page.goto(`${first}/folo/connect`, { waitUntil: "commit" })
  await page.waitForURL((url) => url.origin === second && url.pathname.startsWith("/timeline/"))
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), profileKey), second)
  await page.goto(`${second}/folo/connect?settings=1`, { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("heading", { name: "Server settings" })).toBeVisible()
  const officialNavigation = page.waitForRequest(
    (request) => new URL(request.url()).origin === "https://app.folo.is",
  )
  void officialNavigation.catch(() => {})
  await page.getByRole("link", { name: "Restore official server" }).click()
  assert.ok((await officialNavigation).isNavigationRequest())
  const savedOfficial = (await context.storageState()).origins.find(
    ({ origin }) => origin === second,
  )
  assert.equal(
    savedOfficial?.localStorage.find(({ name }) => name === profileKey)?.value,
    "https://app.folo.is",
  )
  assert.equal(firstCookieReachedSecond, false)
  console.log(
    "Browser verified detail, read/unread, collection state after restart, server isolation and restore-default navigation.",
  )
} catch (error) {
  console.error("Recent local API responses:", JSON.stringify(recent.slice(-28)))
  console.error("Browser errors:", JSON.stringify(pageErrors.slice(-10)))
  if (page)
    console.error("Visible text:", (await page.locator("body").ariaSnapshot()).slice(0, 2300))
  throw error
} finally {
  await browser?.close()
  await Promise.all([one, two].filter(Boolean).map((instance) => stopMiniflux(instance.child)))
  await new Promise((done) => fixture.close(done))
}
