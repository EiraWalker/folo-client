import assert from "node:assert/strict"

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQCp0JAAGtARHREm6KAAAAAElFTkSuQmCC",
  "base64",
)
const namespaces = {
  bilibili: {
    name: "Bilibili fixture",
    url: "https://www.bilibili.com",
    lang: "zh-CN",
    routes: {
      "/user/video/:uid/:embed?": {
        name: "Fixture Bilibili Videos",
        categories: ["social-media"],
        parameters: { uid: "Bilibili user ID", embed: "Optional embed mode" },
        view: 3,
        radar: [
          {
            source: ["space.bilibili.com/:uid", "127.0.0.1/ordinary/creator/:uid"],
            target: "/user/video/:uid",
          },
        ],
      },
    },
  },
  twitter: {
    name: "X fixture",
    url: "https://x.com",
    routes: {
      "/user/:id/:params?": {
        name: "Fixture X timeline",
        categories: ["social-media"],
        parameters: { id: "Account name", params: "Optional settings" },
        view: 1,
        radar: [{ source: ["x.com/:id"], target: "/user/:id" }],
      },
    },
  },
}

export const bilibiliTitle = "Fixture Bilibili Video"
const bilibiliRoute = "/bilibili/user/video/946974"

export function fixtureRSSHub(req, res, key) {
  const { pathname, searchParams } = new URL(req.url, "http://fixture.invalid")
  const base = pathname.startsWith("/hub-two/") ? "/hub-two" : "/hub"
  if (pathname === `${base}/`) return res.end("RSSHub fixture ready")
  if (pathname === "/ordinary/creator/946974") {
    return res
      .writeHead(200, { "Content-Type": "text/html" })
      .end("<!doctype html><title>Fixture creator</title>")
  }
  if (pathname === "/hub/cover.png") {
    if (searchParams.has("key") || req.headers.authorization || req.headers.cookie) {
      return res.writeHead(400).end()
    }
    return res.writeHead(200, { "Content-Type": "image/png" }).end(png)
  }
  if (pathname === `${base}/api/namespace` || pathname === `${base}${bilibiliRoute}`) {
    const expectedKey = base === "/hub-two" ? `${key}-second` : key
    if (searchParams.get("key") !== expectedKey) return res.writeHead(403).end()
    if (pathname.endsWith("/api/namespace")) {
      return res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(namespaces))
    }
    const origin = `http://${req.headers.host}`
    const cover = `${origin}/hub/cover.png`
    const title = base === "/hub-two" ? `${bilibiliTitle} (second instance)` : bilibiliTitle
    return res.writeHead(200, { "Content-Type": "application/rss+xml" }).end(
      `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
      <channel><title>Fixture Bilibili Videos</title><link>${origin}/hub/</link>
      <description>Isolated Bilibili RSSHub fixture</description><item>
      <title>${title}</title><link>https://www.bilibili.com/video/BV1xx411c7mD</link>
      <guid isPermaLink="false">fixture-video-946974</guid><pubDate>${new Date().toUTCString()}</pubDate>
      <media:thumbnail url="${cover}"/><description><![CDATA[
        <p>Isolated video fixture</p><img src="${cover}" alt="Fixture cover">
        <iframe src="https://player.bilibili.com/player.html?bvid=BV1xx411c7mD"></iframe>
      ]]></description></item></channel></rss>`,
    )
  }
  if (pathname === "/ordinary/article") {
    return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
      `<!doctype html><html lang="en"><head><title>Fixture full article</title></head><body><main>
      <article><h1>Fixture full article</h1>
      <p>This complete article came from the page, not the RSS description.</p>
      <p>A second long paragraph lets the native extraction distinguish real prose from
      page furniture. The sample contains only fixture text and is served over loopback.</p>
      <p>A third paragraph gives the reader enough substantive material to identify the
      full body. The browser should render these words after choosing the full article.</p>
      </article></main></body></html>`,
    )
  }
}

export async function subscribeBilibili({
  page,
  navigate,
  visible,
  expect,
  observeResponses = true,
  confirmSubscription,
  homepage,
}) {
  await navigate("/discover")
  const input = visible("discover-form-input")
  await input.fill(homepage)
  await visible("discover-form-submit").click()
  const form = page.getByTestId("feed-form").filter({ visible: true }).last()
  const result = page.getByText("Fixture Bilibili Videos", { exact: true }).first()
  const operation = form.or(result).first()
  await expect(operation).toBeVisible({ timeout: 35_000 })
  if (!(await form.isVisible())) {
    await page
      .getByTestId("discover-feed-card")
      .filter({ hasText: "Fixture Bilibili Videos" })
      .getByRole("button", { name: "Preview", exact: true })
      .click()
  }
  await expect(form.getByText(bilibiliTitle, { exact: true }).first()).toBeVisible()
  await form.locator('label[for="feed_view_type.videos"]').click()
  await expect(form.locator('input[id="feed_view_type.videos"]')).toBeChecked()
  await form.getByTestId("feed-form-category-input").fill("Fixture video category")
  const submit = visible("feed-form-submit")
  const submitted = observeResponses
    ? page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/subscriptions",
      )
    : undefined
  void submitted?.catch(() => {})
  await submit.click()
  if (submitted) assert.equal((await submitted).status(), 200)
  await expect(submit).toBeHidden()
  await confirmSubscription?.()
  await visible("timeline-tab-videos").click()
  await expect(page).toHaveURL(/timeline\/videos/)
  const card = page
    .locator("[data-entry-id]")
    .filter({ hasText: bilibiliTitle, visible: true })
    .first()
  try {
    await expect(card).toBeVisible({ timeout: 35_000 })
    const cover = card.locator('img[src*="/folo/media/image/"]').filter({ visible: true }).first()
    await expect.poll(() => cover.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0)
  } catch (error) {
    const visibleText = (await page.locator("body").ariaSnapshot()).slice(0, 1700)
    throw new Error(
      `Could not verify the Videos cover on ${new URL(page.url()).hash || new URL(page.url()).pathname}. ${visibleText}`,
      {
        cause: error,
      },
    )
  }
  return card
}
