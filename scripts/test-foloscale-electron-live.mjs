import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { setTimeout as delay } from "node:timers/promises"

import { fixtureRSSHub, subscribeBilibili } from "./foloscale-feed-fixture.mjs"

const require = createRequire(new URL("../apps/desktop/package.json", import.meta.url))
const { expect: playwrightExpect } = require("@playwright/test")
const expect = playwrightExpect.configure({ timeout: 30_000 })

const database = process.env.FOLOSCALE_WINDOWS_DB
const executable = process.env.FOLOSCALE_BIN
const email = "windows-fixture-reader"
const fixtureKey = "windows-fixture-key"
const password = "windows-fixture-password-only"
const admin = "windows-fixture-admin"
const hits = new Set()

async function listen(handler) {
  const socket = createServer(handler).listen(0, "127.0.0.1")
  await once(socket, "listening")
  return socket
}

const close = (server) => new Promise((resolve) => server.close(resolve))
async function freePort() {
  const socket = await listen()
  const { port } = socket.address()
  await close(socket)
  return port
}

async function stop(child) {
  if (child?.exitCode === null && !child.killed) {
    const exit = once(child, "exit")
    child.kill()
    await exit
  }
}

async function start(port, db, fixture) {
  const origin = `http://127.0.0.1:${port}`
  const child = spawn(executable, [], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      LISTEN_ADDR: `127.0.0.1:${port}`,
      BASE_URL: origin,
      DATABASE_URL: `${database}/${db}?sslmode=disable`,
      RUN_MIGRATIONS: "1",
      CREATE_ADMIN: "1",
      ADMIN_USERNAME: admin,
      ADMIN_PASSWORD: password,
      FOLO_ENABLED: "1",
      FOLO_API_HOSTS: `127.0.0.1:${port}`,
      FOLO_TRUSTED_RSSHUB_BASES: `${fixture}/hub/`,
      FOLO_TRUSTED_FEED_BASES: `${fixture}/ordinary/,${fixture}/hub/`,
      FOLO_SUBSCRIPTION_LIMIT: "50",
      FETCHER_ALLOW_PRIVATE_NETWORKS: "0",
      HTTP_CLIENT_TIMEOUT: "2",
    },
  })
  let log = ""
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (value) => {
      log = (log + value).slice(-4000)
    })
  }
  for (let attempt = 0; attempt < 300 && child.exitCode === null; attempt++) {
    if (
      await fetch(`${origin}/folo/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    ) {
      return { child, origin }
    }
    await delay(150)
  }
  await stop(child)
  throw new Error(`Miniflux failed to start: ${log}`)
}

async function native(origin, path, { username = email, method = "GET", body } = {}) {
  const response = await fetch(`${origin}/v1/${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  assert.ok(response.ok, `Native Miniflux API ${method} ${path} returned ${response.status}`)
  return response.json()
}

export async function runAcceptance({
  getPage,
  getBrowser,
  visible,
  button,
  serverSettings,
  switchServer,
}) {
  assert.ok(executable && database && new URL(database).hostname === "127.0.0.1")
  const fixture = await listen((req, res) => {
    const url = new URL(req.url, "http://fixture.invalid")
    const route = /^\/hub\/windows\/item\/(\d+)$/.exec(url.pathname)
    if (fixtureRSSHub(req, res, fixtureKey)) return
    if (url.pathname !== "/ordinary/rss.xml" && !route) return res.writeHead(404).end()
    if (route && url.searchParams.get("key") !== fixtureKey) return res.writeHead(403).end()
    hits.add(url.pathname)
    const id = route?.[1] ?? "RSS"
    return res.writeHead(200, { "Content-Type": "application/rss+xml" }).end(
      `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture Feed ${id}</title>
      <link>https://example.invalid</link><description>Local fixture</description>
      <item><title>Fixture Article ${id}</title><link>https://example.invalid/${id}</link>
      <guid isPermaLink="false">windows-${id}</guid><pubDate>${new Date().toUTCString()}</pubDate>
      <description><![CDATA[<p>Miniflux fetched this Windows fixture article.</p>]]></description>
      </item></channel></rss>`,
    )
  })
  const fixtureURL = `http://127.0.0.1:${fixture.address().port}`
  const hub = `${fixtureURL}/hub/`
  const port = await freePort()
  let first
  let second
  const navigate = (path) => getPage().evaluate((to) => window.router.navigate(to), path)
  try {
    first = await start(port, "first", fixtureURL)
    second = await start(await freePort(), "second", fixtureURL)
    await native(first.origin, "users", {
      username: admin,
      method: "POST",
      body: { username: email, password, is_admin: false },
    })

    const officialContext = getBrowser().contexts()[0]
    await officialContext.addCookies([
      {
        name: "better-auth.session_token",
        value: "synthetic-official-sentinel",
        url: first.origin,
      },
    ])
    await getPage().evaluate(() => localStorage.setItem("fixture-official-storage", "official"))
    await switchServer(first.origin)
    const context = getBrowser().contexts()[0]
    const currentSessionCookie = async () =>
      (await getBrowser().contexts()[0].cookies(first.origin)).find(
        ({ name, value }) => name.endsWith("session_token") && value.startsWith("fs_"),
      )
    const foloscale = async (path) => {
      const session = await currentSessionCookie()
      assert.ok(session, "The app must keep its local session")
      const response = await fetch(`${first.origin}${path}`, {
        headers: { Cookie: `${session.name}=${session.value}` },
      })
      assert.ok(response.ok, `Local FoloScale request failed: ${path} HTTP ${response.status}`)
      return response.json()
    }
    assert.equal((await context.cookies(first.origin)).length, 0)
    assert.equal(
      await getPage().evaluate(() => localStorage.getItem("fixture-official-storage")),
      null,
    )

    const login = visible("login-email-input")
    const loginButton = visible("login-button")
    await expect(login.or(loginButton).first()).toBeVisible({ timeout: 30_000 })
    if (!(await login.isVisible())) {
      try {
        await loginButton.click({ timeout: 3000 })
      } catch (error) {
        if (!(await login.isVisible())) throw error
      }
    }
    await login.fill(email)
    await visible("login-password-input").fill(password)
    await visible("login-submit").click()
    await expect
      .poll(async () => !!(await currentSessionCookie()), {
        timeout: 35_000,
        message: "The Miniflux login must issue a scoped FoloScale cookie",
      })
      .toBe(true)
    assert.equal((await foloscale("/better-auth/get-session")).user.name, email)
    await expect(login).toBeHidden({ timeout: 35_000 })
    await expect(visible("profile-menu-trigger")).toBeVisible({ timeout: 35_000 })

    console.log("Electron restarted on the custom origin and signed in with a Miniflux user.")
    await navigate("/rsshub")
    await getPage()
      .getByRole("button", { name: /add new instance/i })
      .filter({ visible: true })
      .last()
      .click()
    await getPage().getByLabel("Base URL", { exact: true }).fill(hub)
    await getPage()
      .getByLabel(/Access Key/)
      .fill(fixtureKey)
    await button("Add").click()
    await expect(
      getPage().getByTestId("rsshub-instance-card").getByText("Primary", { exact: true }),
    ).toBeVisible()
    await navigate("/discover")

    const input = visible("discover-form-input")
    const routes = Array.from({ length: 31 }, (_, i) => `rsshub://windows/item/${i + 1}`)
    for (const [index, source] of [`${fixtureURL}/ordinary/rss.xml`, ...routes].entries()) {
      const label = index === 0 ? "ordinary RSS" : `RSSHub route ${index}`
      const fixturePath = index === 0 ? "/ordinary/rss.xml" : `/hub/windows/item/${index}`
      const initialFeedCount = index
      await input.fill(source)
      await getPage().waitForURL(
        (url) => new URLSearchParams(url.hash.split("?")[1]).get("keyword") === source,
      )
      const submit = visible("feed-form-submit")
      await visible("discover-form-submit").click()
      try {
        await expect(submit).toBeEnabled({ timeout: 30_000 })
        await submit.click()
        await expect(submit).toBeHidden({ timeout: 30_000 })
        await expect
          .poll(async () => (await native(first.origin, "feeds")).length)
          .toBe(initialFeedCount + 1)
        assert.ok(hits.has(fixturePath))
      } catch (error) {
        const feeds = await native(first.origin, "feeds")
        throw new Error(
          `Could not follow ${label} through Electron (fixture hit: ${hits.has(fixturePath)}, native feed count: ${feeds.length})`,
          { cause: error },
        )
      }
    }
    console.log(
      "Electron configured RSSHub and followed 31 RSSHub routes and ordinary RSS in the GUI.",
    )

    await subscribeBilibili({
      page: getPage(),
      navigate,
      visible,
      expect,
      observeResponses: false,
      homepage: `${fixtureURL}/ordinary/creator/946974`,
      confirmSubscription: async () => {
        const result = await foloscale("/subscriptions?view=3")
        const subscription = result.data.find(
          ({ feeds }) => feeds.url === "rsshub://bilibili/user/video/946974",
        )
        assert.ok(subscription, "Windows must store the Bilibili subscription in Videos")
        assert.equal(subscription.category, "Fixture video category")
      },
    })
    console.log(
      "Electron resolved the Bilibili homepage and displayed its subscribed cover in Videos.",
    )

    await navigate("/timeline/articles/all/pending")
    const row = () =>
      getPage()
        .locator("[data-entry-id]")
        .filter({ hasText: "Fixture Article 31", visible: true })
        .first()
    await expect(row()).toBeVisible({ timeout: 55_000 })
    await row().locator("a[href]").first().click()
    const article = visible("entry-render").getByText(
      "Miniflux fetched this Windows fixture article.",
      {
        exact: true,
      },
    )
    await expect(article).toBeVisible()
    await expect(row()).toHaveAttribute("data-read", "true")
    const feeds = await native(first.origin, "feeds")
    assert.equal(feeds.length, 33)
    assert.equal(hits.size, 32)
    const feed = feeds.find(({ feed_url }) => feed_url === `${hub}windows/item/31`)
    assert.ok(feed)
    const verify = () =>
      native(first.origin, `feeds/${feed.id}/entries`).then(({ entries }) => {
        const entry = entries.find(({ title }) => title === "Fixture Article 31")
        return { starred: entry?.starred, status: entry?.status }
      })
    await expect.poll(verify).toEqual({ starred: false, status: "read" })

    // The entry shortcuts are available even when the desktop toolbar collapses its buttons.
    await article.click()
    await getPage().keyboard.press("m")
    await expect(row()).toHaveAttribute("data-read", "false")
    await expect.poll(verify).toEqual({ starred: false, status: "unread" })
    await getPage().keyboard.press("m")
    await expect(row()).toHaveAttribute("data-read", "true")
    await expect.poll(verify).toEqual({ starred: false, status: "read" })
    await getPage().keyboard.press("s")
    await expect.poll(verify).toEqual({ starred: true, status: "read" })
    console.log(
      "Electron verified article detail, both read transitions, and the collection in Miniflux.",
    )
    const verifyPreference = async () => (await foloscale("/settings")).settings.general?.dimRead
    await getPage().evaluate(() => window.router.showSettings({ tab: "general" }))
    const fadeRead = getPage().getByRole("switch", { name: "Fade Read Items" })
    await expect(fadeRead).toHaveAttribute("aria-checked", "false")
    await fadeRead.click()
    await expect.poll(verifyPreference).toBe(true)
    await getPage().keyboard.press("Escape")
    await stop(first.child)
    first = await start(port, "first", fixtureURL)
    assert.deepEqual(await verify(), { starred: true, status: "read" })
    assert.equal(await verifyPreference(), true)

    await getPage().evaluate(async () => {
      localStorage.setItem("fixture-custom-storage", "first")
      await new Promise((resolve, reject) => {
        const request = indexedDB.open("foloscale-fixture-indexeddb", 1)
        request.onerror = reject
        request.onsuccess = () => {
          request.result.close()
          resolve()
        }
      })
    })
    await serverSettings()
    await switchServer(second.origin)
    assert.equal((await getBrowser().contexts()[0].cookies(second.origin)).length, 0)
    assert.equal(
      await getPage().evaluate(() => localStorage.getItem("fixture-custom-storage")),
      null,
    )
    assert.equal(
      await getPage().evaluate(async () =>
        (await indexedDB.databases()).some(({ name }) => name === "foloscale-fixture-indexeddb"),
      ),
      false,
    )
    await expect(visible("login-modal").or(visible("login-button")).first()).toBeVisible()
    await serverSettings()
    await switchServer(null)
    assert.equal(
      (await getBrowser().contexts()[0].cookies(first.origin)).some((cookie) =>
        cookie.value.startsWith("fs_"),
      ),
      false,
    )
    assert.equal(
      await getPage().evaluate(() => localStorage.getItem("fixture-official-storage")),
      "official",
    )
    await serverSettings()
    await switchServer(first.origin)
    await expect(visible("profile-menu-trigger")).toBeVisible({ timeout: 35_000 })
    assert.equal(
      await getPage().evaluate(() => localStorage.getItem("fixture-custom-storage")),
      "first",
    )
    await navigate("/timeline/articles/all/pending")
    await expect(row()).toHaveAttribute("data-read", "true")
    console.log(
      "Electron verified native feeds, read and starred persistence, profile isolation, and restore.",
    )
  } finally {
    await Promise.all([stop(first?.child), stop(second?.child)])
    await close(fixture)
  }
}
