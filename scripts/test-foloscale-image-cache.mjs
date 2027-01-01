// Opt-in local benchmark. Only disposable loopback data and an anonymous public cover.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, request } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { allocatePort } from "./foloscale-miniflux-fixture.ts"

const { chromium, expect } = createRequire(
  new URL("../apps/desktop/package.json", import.meta.url),
)("@playwright/test")
const [baseBin, baseWeb, newBin, newWeb, output] = process.argv.slice(2)
const database = process.env.FOLOSCALE_TEST_DATABASE_URL
assert.ok(database && new URL(database).hostname === "127.0.0.1", "Use a disposable loopback DB")
assert.ok(
  baseBin && baseWeb && newBin && newWeb,
  "Pass BASE_EXE BASE_WEB NEW_EXE NEW_WEB [RESULT_JSON]",
)
const username = "image-cache-benchmark@example.test"
const password = "fixture-only-image-cache"
const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
const cover =
  process.env.FOLOSCALE_TEST_PUBLIC_COVER ??
  "https://i1.hdslb.com/bfs/archive/acbc8c10a8f232c5066a71356203e7fb3983b419.jpg"
assert.match(cover, /^https:\/\/i\d\.hdslb\.com\/bfs\/archive\/[a-f0-9]{40}\.jpg$/)
const title = `Image cache benchmark: real Bilibili cover ${Date.now()}`
const imageSelector = 'img[src*="/folo/media/image/"]'
const cacheDir = await mkdtemp(join(tmpdir(), "folo-image-cache-accept-"))
const results = []

const feedFixture = createServer((req, res) => {
  if (req.url !== "/public-benchmark/rss.xml") return res.writeHead(404).end()
  res.setHeader("Content-Type", "application/rss+xml")
  return res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Media Cache QA</title><link>https://www.bilibili.com/</link><description>Disposable fixture</description>
    <item><title>${title}</title><guid isPermaLink="false">${title}</guid><pubDate>${new Date().toUTCString()}</pubDate>
    <link>https://www.bilibili.com/</link><description><![CDATA[<p>Real public cover; disposable local subscription.</p><img src="${cover}" alt="Bilibili cover fixture" width="640" height="360">]]></description></item>
    </channel></rss>`)
}).listen(0, "127.0.0.1")
await once(feedFixture, "listening")
const rss = `http://127.0.0.1:${feedFixture.address().port}/public-benchmark/rss.xml`

async function start(executable, web, backend, publicPort, mode) {
  const url = `http://localhost:${publicPort}`
  const child = spawn(resolve(executable), [], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      LISTEN_ADDR: `127.0.0.1:${backend}`,
      DATABASE_URL: database,
      BASE_URL: url,
      RUN_MIGRATIONS: "1",
      CREATE_ADMIN: "1",
      ADMIN_USERNAME: username,
      ADMIN_PASSWORD: password,
      FOLO_ENABLED: "1",
      FOLO_API_HOSTS: `localhost:${publicPort}`,
      FOLO_WEB_DIR: resolve(web),
      FOLO_WEB_HOSTS: `localhost:${publicPort}`,
      FOLO_TRUSTED_FEED_BASES: new URL("./", rss).href,
      FETCHER_ALLOW_PRIVATE_NETWORKS: "0",
      MEDIA_PROXY_PRIVATE_KEY: "ephemeral-benchmark-key-not-production",
      FOLO_IMAGE_CACHE_DIR: mode === "candidate" ? cacheDir : "",
    },
  })
  let logs = ""
  for (const stream of [child.stderr, child.stdout])
    stream.on("data", (b) => {
      logs = (logs + b).slice(-5000)
    })
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(url + "/folo/healthz").then(
        (r) => r.ok,
        () => false,
      )
    )
      return child
    if (child.exitCode !== null) break
    await delay(100)
  }
  child.kill()
  throw new Error(`Miniflux startup failed: ${logs.replaceAll(password, "[fixture password]")}`)
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, "exit")
  child.kill()
  await exit
}

const browser = await chromium.launch({
  channel: "chrome",
  headless: process.env.FOLO_CHROME_HEADED !== "1",
})
try {
  for (const [mode, executable, web] of [
    ["baseline", baseBin, baseWeb],
    ["candidate", newBin, newWeb],
  ]) {
    if (process.env.FOLOSCALE_TEST_STAGE && mode !== process.env.FOLOSCALE_TEST_STAGE) continue
    const backend = await allocatePort()
    const received = []
    // This is a separate loopback wire observer, NOT Playwright routing. The
    // browser still sees actual network traffic and uses its normal caches.
    const wire = createServer((req, res) => {
      if (/^\/cache-verification\/(?:\d+|no-store)\.svg$/.test(req.url ?? "")) {
        return res
          .writeHead(200, {
            "Content-Type": "image/svg+xml",
            "Cache-Control": req.url.includes("no-store") ? "no-store" : "public,max-age=3600",
          })
          .end(
            '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>',
          )
      }
      const start = performance.now()
      const watch = req.url?.startsWith("/folo/media/image/")
      const upstream = request(
        {
          hostname: "127.0.0.1",
          port: backend,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (response) => {
          let size = 0
          res.writeHead(response.statusCode, response.headers)
          if (watch) {
            response.on("data", (b) => {
              size += b.length
            })
            response.on("end", () =>
              received.push({
                path: req.url,
                status: response.statusCode,
                bodyBytes: size,
                ms: Math.round(performance.now() - start),
                cache: response.headers["x-folo-image-cache"] ?? null,
              }),
            )
          }
          response.pipe(res)
        },
      )
      upstream.on("error", () => {
        if (!res.headersSent) res.writeHead(502)
        res.end()
      })
      req.pipe(upstream)
    }).listen(0, "127.0.0.1")
    await once(wire, "listening")
    const port = wire.address().port
    const origin = `http://localhost:${port}`
    const native = (path, init = {}) =>
      fetch(origin + path, {
        ...init,
        headers: { Authorization: authorization, "Content-Type": "application/json" },
      })
    let app
    let albumPath
    let readingPath
    async function openChrome() {
      const context = await browser.newContext({
        locale: "en-US",
        viewport: { width: 1440, height: 1040 },
      })
      const page = await context.newPage()
      const fixtureError = []
      page.on("pageerror", (e) => fixtureError.push(e.name))
      // Set up only the disposable local fixture account, no real user data.
      await page.goto(origin + "/folo/connect", { waitUntil: "domcontentloaded" })
      await page.getByLabel("Self-hosted server URL").fill(origin)
      await page.getByRole("button", { name: "Check and save" }).click()
      await page.waitForURL(/timeline\/articles/)
      const visible = (id) => page.getByTestId(id).filter({ visible: true }).last()
      const email = visible("login-email-input")
      await expect(
        email.or(visible("login-provider-credential")).or(visible("login-button")).first(),
      ).toBeVisible({ timeout: 60000 })
      if (!(await email.isVisible()) && !(await visible("login-provider-credential").isVisible())) {
        await visible("login-button")
          .click({ timeout: 6000 })
          .catch(() => {})
      }
      if (!(await email.isVisible()) && (await visible("login-provider-credential").isVisible())) {
        await visible("login-provider-credential").click()
        if (await visible("register-email-input").isVisible())
          await visible("register-switch-login").click()
      }
      await email.fill(username)
      await visible("login-password-input").fill(password)
      const signed = page.waitForResponse(
        (r) => r.url().endsWith("/better-auth/sign-in/email") && r.request().method() === "POST",
      )
      await visible("login-submit").click()
      assert.equal((await signed).status(), 200)
      await expect(visible("profile-menu-trigger")).toBeVisible({ timeout: 30000 })
      return { context, page, fixtureError }
    }
    async function observe(session, stage, { reload = false, mark = received.length } = {}) {
      const { page } = session
      const observationStart = performance.now()
      if (reload) await page.reload({ waitUntil: "domcontentloaded" })
      else await page.goto(origin + readingPath, { waitUntil: "domcontentloaded" })
      const image = page
        .getByTestId("entry-render")
        .locator(imageSelector)
        .filter({ visible: true })
        .last()
      try {
        await image.waitFor({ state: "visible", timeout: 15000 })
      } catch (error) {
        console.error(
          "fixture DOM",
          await page
            .locator("body")
            .innerText()
            .then((i) => i.slice(-1000)),
          await page
            .locator("img")
            .evaluateAll((imgs) => imgs.map((i) => i.src.replace(/[?].*/, ""))),
        )
        throw error
      }
      await image.scrollIntoViewIfNeeded()
      await image.evaluate(async (im) => {
        await im.decode()
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      const timeToDecoded = Math.round(performance.now() - observationStart)
      const timing = await image.evaluate((im) => {
        const e = performance.getEntriesByName(im.currentSrc).at(-1)
        return {
          srcPath: new URL(im.currentSrc).pathname,
          naturalWidth: im.naturalWidth,
          workerControlled: !!navigator.serviceWorker?.controller,
          ttfbMs: e ? Math.round(e.responseStart - e.startTime) : null,
          imageMs: e ? Math.round(e.duration) : null,
          transferredBytes: e?.transferSize ?? null,
          resourceBodyBytes: e?.encodedBodySize ?? null,
          workerStart: e?.workerStart ?? null,
        }
      })
      if (albumPath) assert.equal(timing.srcPath, albumPath, "signed cover path changed")
      else albumPath = timing.srcPath
      // Report the worker cache independently of HTTP transfer/observer logs.
      const saved =
        timing.workerControlled &&
        (await page.evaluate(async (src) => {
          for (const key of await caches.keys()) {
            if (!key.startsWith("image-assets")) continue
            if (await (await caches.open(key)).match(src)) return key
          }
          return null
        }, origin + albumPath))
      delete timing.srcPath
      const row = {
        mode,
        stage,
        ...timing,
        cacheStorage: saved,
        timeToDecoded,
        wire: received
          .slice(mark)
          .filter((r) => r.path === albumPath)
          .map(({ path, ...r }) => r),
      }
      results.push(row)
      console.log(JSON.stringify(row))
    }
    try {
      app = await start(executable, web, backend, port, mode)
      const opening = received.length
      const first = await openChrome()
      const feeds = (await (await native("/v1/feeds")).json()) ?? []
      let feed = feeds.find((f) => f.feed_url === rss)
      if (!feed) {
        await first.page.goto(origin + "/discover", { waitUntil: "domcontentloaded" })
        const input = first.page.getByTestId("discover-form-input").filter({ visible: true }).last()
        await input.fill(rss)
        await input.press("Enter")
        const follow = first.page.getByTestId("feed-form-submit").filter({ visible: true }).last()
        await expect(follow).toBeEnabled({ timeout: 15000 })
        const added = first.page.waitForResponse(
          (r) => r.url() === origin + "/subscriptions" && r.request().method() === "POST",
        )
        await follow.click()
        assert.equal((await added).status(), 200)
        const updated = (await (await native("/v1/feeds")).json()) ?? []
        feed = updated.find((f) => f.feed_url === rss)
        assert.ok(feed, "fixture subscription missing")
      }
      const entries = await (await native(`/v1/feeds/${feed.id}/entries`)).json()
      const entry = entries.entries.find((e) => e.title === title)
      assert.ok(entry, "fixture entry not imported")
      await first.page.goto(origin + "/timeline/articles/all/pending", {
        waitUntil: "domcontentloaded",
      })
      const row = first.page
        .locator("[data-entry-id]")
        .filter({ hasText: title, visible: true })
        .first()
      const wireID = await row.getAttribute("data-entry-id", { timeout: 30000 })
      assert.ok(wireID, "entry is not visible in the Folo timeline")
      readingPath = `/timeline/articles/all/${wireID}`
      await observe(first, "first-view", { mark: opening })
      await first.page
        .waitForFunction(() => !!navigator.serviceWorker?.controller, undefined, { timeout: 15000 })
        .catch(() => {})
      // Navigate away and return rather than reuse the same DOM image.
      await first.page.goto(origin + "/discover", { waitUntil: "domcontentloaded" })
      await observe(first, "return")
      await observe(first, "reload", { reload: true })
      if (mode === "candidate") {
        const capacity = await first.page.evaluate(async () => {
          const cache = await caches.open("image-assets-v3")
          const draw = async (id) => {
            const image = new Image()
            image.src = "/cache-verification/" + id + ".svg"
            await image.decode()
          }
          const count = 1009
          for (let batch = 0; batch < count; batch += 8) {
            const ids = Array.from({ length: Math.min(8, count - batch) }, (_, i) => batch + i)
            await Promise.all(ids.map(draw))
            for (let i = 0; i < 60; i++) {
              if (
                (
                  await Promise.all(
                    ids.map((id) => cache.match("/cache-verification/" + id + ".svg")),
                  )
                ).every(Boolean)
              )
                break
              await new Promise((resolve) => setTimeout(resolve, 25))
            }
          }
          await draw("no-store")
          const keys = (await cache.keys()).filter((req) =>
            new URL(req.url).pathname.startsWith("/cache-verification/"),
          )
          return {
            syntheticEntries: keys.length,
            noStoreCached: !!(await cache.match("/cache-verification/no-store.svg")),
          }
        })
        const row = { mode, stage: "byte-cache-over-1000", ...capacity }
        results.push(row)
        console.log(JSON.stringify(row))
        assert.equal(capacity.syntheticEntries, 1009)
        assert.equal(capacity.noStoreCached, false)
      }
      await first.context.close()
      let freshMark = received.length
      let fresh = await openChrome()
      await observe(fresh, "cold-browser", { mark: freshMark })
      await fresh.context.close()
      await stop(app)
      app = await start(executable, web, backend, port, mode)
      freshMark = received.length
      fresh = await openChrome()
      await observe(fresh, "restart-cold-browser", { mark: freshMark })
      await fresh.context.close()
      const cold = results.find((r) => r.mode === mode && r.stage === "cold-browser")?.wire
      const restarted = results.find(
        (r) => r.mode === mode && r.stage === "restart-cold-browser",
      )?.wire
      if (mode === "candidate") {
        const cacheResult = await fetch(origin + albumPath)
        const conditional = await fetch(origin + albumPath, {
          headers: { "If-None-Match": cacheResult.headers.get("etag") },
        })
        await cacheResult.arrayBuffer()
        const probe = {
          mode,
          stage: "http-conditional",
          status: conditional.status,
          bodyBytes: (await conditional.arrayBuffer()).byteLength,
          cache: conditional.headers.get("x-folo-image-cache"),
        }
        results.push(probe)
        console.log(JSON.stringify(probe))
        assert.equal(probe.status, 304)
        assert.equal(probe.bodyBytes, 0)
        assert.ok(
          cold?.some((r) => r.cache === "HIT"),
          "cold browser did not use warm server disk",
        )
        assert.ok(
          restarted?.some((r) => r.cache === "HIT"),
          "cache did not survive process restart",
        )
        assert.ok(
          results
            .filter((r) => r.mode === mode && ["return", "reload"].includes(r.stage))
            .some((r) => r.cacheStorage === "image-assets-v3"),
          "candidate worker cache never contained the actual image",
        )
      }
    } finally {
      await stop(app)
      wire.closeAllConnections()
      await new Promise((done) => wire.close(done))
    }
  }
} finally {
  console.log(JSON.stringify({ browser: "Google Chrome", version: browser.version(), results }))
  if (output)
    await writeFile(
      resolve(output),
      JSON.stringify({ browserVersion: browser.version(), results }, null, 2),
    )
  await browser.close()
  feedFixture.closeAllConnections()
  await new Promise((done) => feedFixture.close(done))
  await rm(cacheDir, { recursive: true, force: true })
}
