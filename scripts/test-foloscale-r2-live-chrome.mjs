// Live R2 smoke helper. The Go test sends a short-lived signed URL only
// over stdin. Never print the URL, headers, credentials, or raw errors.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
const { chromium } = createRequire(new URL("../apps/desktop/package.json", import.meta.url))(
  "@playwright/test",
)

let browser
try {
  const pieces = []
  for await (const part of process.stdin) pieces.push(part)
  const input = JSON.parse(Buffer.concat(pieces).toString("utf8"))
  const firstParty = new URL(input.origin)
  assert.equal(firstParty.origin, input.origin)
  assert.equal(firstParty.protocol, "https:")
  assert.ok(!firstParty.username && !firstParty.password && !firstParty.port)
  const remote = new URL(input.url)
  assert.match(remote.hostname, /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/)
  assert.equal(remote.protocol, "https:")
  assert.ok(remote.searchParams.has("X-Amz-Signature"))
  browser = await chromium.launch({ channel: "chrome", headless: true })
  const context = await browser.newContext({ serviceWorkers: "block" })
  // The isolated page has the exact production Web origin for a live,
  // non-mocked R2 CORS request. No actual production app or user session is
  // loaded; all first-party requests are locally fulfilled or blocked.
  await context.route(input.origin + "/**", async (route) => {
    if (route.request().url() === input.origin + "/__r2_validation_fixture") {
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>R2 live test origin</title><main></main>",
      })
    }
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto(input.origin + "/__r2_validation_fixture", { timeout: 15000 })
  const sample = await page.evaluate(async ({ url, origin, bytes, sha }) => {
    if (location.origin !== origin) throw new Error("origin mismatch")
    const start = performance.now()
    const response = await fetch(url, {
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(25000),
    })
    if (response.status !== 200 || response.type !== "cors")
      throw new Error("R2 CORS response rejected")
    const file = await response.blob()
    if (file.size !== bytes || file.type !== "image/jpeg") throw new Error("unexpected image")
    const hash = [
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())),
    ]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
    if (hash !== sha) throw new Error("body digest mismatch")
    const image = document.createElement("img")
    const objectURL = URL.createObjectURL(file)
    try {
      document.querySelector("main").append(image)
      image.src = objectURL
      await image.decode()
      if (!image.naturalWidth || !image.naturalHeight) throw new Error("decode failed")
      return {
        status: response.status,
        bytes: file.size,
        sha256: hash,
        width: image.naturalWidth,
        height: image.naturalHeight,
        contentType: file.type,
        cors: response.type,
        durationMs: Math.round(performance.now() - start),
      }
    } finally {
      URL.revokeObjectURL(objectURL)
    }
  }, input)
  console.log(JSON.stringify({ chrome: browser.version(), ...sample }))
  await context.close()
} catch {
  console.error("Real Chrome R2 fetch failed (redacted)")
  process.exitCode = 1
} finally {
  await browser?.close()
}
