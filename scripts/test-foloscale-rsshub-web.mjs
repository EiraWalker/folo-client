import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { createRequire } from "node:module"

import { join, resolve } from "pathe"

import {
  adminName,
  adminPassword,
  allocatePort,
  startMiniflux,
  stopMiniflux,
} from "./foloscale-miniflux-fixture.ts"

const [built, executablePath, evidence] = process.argv.slice(2)
assert.ok(built, "Pass the built Web directory and optionally Chromium and a screenshot directory")
const { chromium, expect } = createRequire(
  new URL("../apps/desktop/package.json", import.meta.url),
)("@playwright/test")
const names = ["ali", "japan", "reserve"]
const logical = "rsshub://creator/video/946974"
const fixture = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const [, hub, ...parts] = url.pathname.split("/")
  const path = parts.join("/")
  if (names.includes(hub) && url.searchParams.get("key") !== `${hub}-fixture-key`) {
    return res.writeHead(403).end()
  }
  if (names.includes(hub) && path === "api/namespace") {
    return res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        creator: {
          name: "Fixture creator",
          routes: {
            "/video/:uid": {
              name: "Creator videos",
              radar: [{ source: ["127.0.0.1/site/:uid"], target: "/video/:uid" }],
            },
          },
        },
      }),
    )
  }
  if (hub === "site" && path === "946974") {
    return res
      .writeHead(200, { "content-type": "text/html" })
      .end("<!doctype html><title>Creator</title>")
  }
  const title =
    names.includes(hub) && path === "creator/video/946974"
      ? `Video from ${hub}`
      : url.pathname === "/ordinary/feed.xml"
        ? "Ordinary article"
        : null
  if (!title) return res.writeHead(404).end()
  return res.writeHead(200, { "content-type": "application/rss+xml" }).end(
    `<rss version="2.0"><channel><title>${hub} feed</title><link>${url.origin}/site/946974</link>
     <description>Fixture feed</description><item><title>${title}</title>
     <link>${url.origin}/site/946974</link><guid isPermaLink="false">fixture-${hub === "ordinary" ? "article" : "video"}</guid>
     <pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
  )
}).listen(0, "127.0.0.1")
await once(fixture, "listening")
const source = `http://127.0.0.1:${fixture.address().port}`
const origins = Object.fromEntries(names.map((hub) => [hub, `${source}/${hub}/`]))
const port = await allocatePort()
const origin = `http://localhost:${port}`
let miniflux
let browser
try {
  miniflux = await startMiniflux(port, {
    FOLO_WEB_DIR: resolve(built),
    FOLO_WEB_HOSTS: `localhost:${port}`,
    FOLO_TRUSTED_RSSHUB_BASES: Object.values(origins).join(","),
    FOLO_TRUSTED_FEED_BASES: `${source}/site/,${source}/ordinary/`,
  })
  browser = await chromium.launch({ executablePath, headless: true })
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1400, height: 1000 },
  })
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  assert.equal(
    (
      await context.request.post(`${origin}/better-auth/sign-in/email`, {
        data: { email: adminName, password: adminPassword },
      })
    ).status(),
    200,
  )
  const page = await context.newPage()
  const visible = (name) => page.getByTestId(name).filter({ visible: true }).last()
  const api = async (path) => (await (await context.request.get(`${origin}${path}`)).json()).data
  const response = (method, path) =>
    page.waitForResponse(
      (res) => res.request().method() === method && new URL(res.url()).pathname === path,
    )
  const go = (path) => page.goto(origin + path, { waitUntil: "domcontentloaded" })
  const card = (hub) => page.getByTestId("rsshub-instance-card").filter({ hasText: origins[hub] })
  const noCatalog = () =>
    expect(page.getByRole("heading", { name: "RSSHub route catalog" })).toHaveCount(0)
  await go("/rsshub")
  for (const hub of names) {
    await page
      .getByRole("button", { name: /add new instance/i })
      .filter({ visible: true })
      .last()
      .click()
    await page.getByLabel("Base URL", { exact: true }).fill(origins[hub])
    await page.getByLabel(/Access Key/).fill(`${hub}-fixture-key`)
    const added = response("POST", "/rsshub")
    await page.getByRole("button", { name: "Add", exact: true }).last().click()
    assert.equal((await added).status(), 200)
    await expect(card(hub)).toBeVisible()
  }
  const ids = Object.fromEntries(
    (await api("/rsshub/list")).map(({ baseUrl, id }) => [baseUrl, id]),
  )
  const selectPrimary = async (hub) => {
    const changed = response("POST", "/rsshub/use")
    await card(hub).getByTestId("rsshub-set-default").click()
    assert.equal((await changed).status(), 200)
    await expect(card(hub).getByText("Primary", { exact: true })).toBeVisible()
  }
  await selectPrimary("japan")
  await selectPrimary("ali")
  const reordered = response("POST", "/rsshub/use")
  await card("reserve").getByRole("button", { name: "Move fallback up" }).click()
  assert.equal((await reordered).status(), 200)
  assert.deepEqual((await api("/rsshub/status")).fallbackIds, [
    ids[origins.reserve],
    ids[origins.japan],
  ])
  await expect(page.getByRole("button", { name: "Use official only" })).toHaveCount(0)
  const discover = async (url) => {
    await go("/discover")
    await noCatalog()
    await visible("discover-form-input").fill(url)
    const searched = response("POST", "/discover")
    await visible("discover-form-submit").click()
    return searched
  }
  const creator = `${source}/site/946974`
  assert.equal((await discover(creator)).status(), 200)
  const result = page.getByTestId("discover-feed-card").filter({ hasText: "Creator videos" })
  await expect(result).toBeVisible()
  for (const hub of names)
    await expect(page.getByRole("button", { name: origins[hub], exact: true })).toBeVisible()
  await noCatalog()
  if (evidence) await page.screenshot({ path: join(evidence, "rsshub-discover.png") })
  await result.getByRole("button", { name: "Preview", exact: true }).click()
  const select = visible("feed-form-container").getByTestId("rsshub-instance-select")
  await expect(select).toHaveValue("")
  await expect(
    page.getByTestId("feed-form-preview-entries").getByText("Video from ali"),
  ).toBeVisible()
  await expect(page.getByText(`Preview fetched from ${origins.ali}`)).toBeVisible()
  if (evidence) await page.screenshot({ path: join(evidence, "rsshub-preview.png") })
  const save = async (method) => {
    const saved = response(method, "/subscriptions")
    await visible("feed-form-submit").click()
    assert.equal((await saved).status(), 200)
    await expect(visible("feed-form-container")).toBeHidden()
  }
  await save("POST")
  const followed = async () => {
    const rows = (await api("/subscriptions")).filter(({ feeds }) => feeds.url === logical)
    assert.equal(rows.length, 1)
    return rows[0]
  }
  const initial = await followed()
  assert.equal(initial.feeds.rsshubInstanceId, null)
  await discover(creator)
  await page.getByRole("button", { name: origins.japan, exact: true }).click()
  await expect(select).toHaveValue(ids[origins.japan])
  await save("PATCH")
  assert.equal((await followed()).feeds.rsshubInstanceId, ids[origins.japan])
  assert.equal((await followed()).feedId, initial.feedId)
  await discover(creator)
  await result.getByRole("button", { name: "Preview", exact: true }).click()
  await expect(select).toHaveValue(ids[origins.japan])
  await select.selectOption("")
  await save("PATCH")
  assert.equal((await followed()).feeds.rsshubInstanceId, null)
  assert.equal((await followed()).feedId, initial.feedId)
  assert.equal((await discover(`${source}/ordinary/feed.xml`)).status(), 200)
  await expect(
    page.getByTestId("feed-form-preview-entries").getByText("Ordinary article"),
  ).toBeVisible()
  await expect(select).toHaveCount(0)
  await save("POST")
  assert.equal((await discover(`${source}/ordinary/missing`)).status(), 404)
  await expect(page.getByRole("alert").filter({ hasText: "does not exist" })).toBeVisible()
  await noCatalog()
  console.log(
    `Creator URL ${creator} followed as ${logical} with stable feed ID ${initial.feedId}.`,
  )
  console.log(
    "Chromium verified the top URL flow, three providers, default preview and follow, stable edit and clear, ordinary RSS, and error feedback.",
  )
} finally {
  await browser?.close()
  if (miniflux) await stopMiniflux(miniflux.child)
  await new Promise((done) => fixture.close(done))
}
