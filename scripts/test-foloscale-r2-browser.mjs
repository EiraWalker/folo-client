// Opt-in integration test: real installed Chrome, production-built service
// worker, disposable loopback servers and a certificate pinned to this
// isolated browser only. No external R2 request or real credentials.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, X509Certificate } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer as createHTTP } from "node:http"
import { createServer as createHTTPS } from "node:https"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, join, resolve, sep } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const { chromium, expect } = createRequire(
  new URL("../apps/desktop/package.json", import.meta.url),
)("@playwright/test")
const output = resolve(process.argv[2] || "apps/desktop/out/web")
const host = `${"1".repeat(32)}.r2.cloudflarestorage.com`
const temp = await mkdtemp(join(tmpdir(), "foloscale-r2-chrome-"))
const fixtureJpeg = process.argv[3]
const body = fixtureJpeg
  ? await readFile(resolve(fixtureJpeg))
  : Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQ1sAAAAASUVORK5CYII=",
      "base64",
    )
assert.ok(
  body.length > 0 && body.length <= 8 * 1024 * 1024,
  "test image is outside the supported bound",
)
if (fixtureJpeg)
  assert.deepEqual([...body.subarray(0, 3)], [255, 216, 255], "optional fixture must be a JPEG")
const mediaType = fixtureJpeg ? "image/jpeg" : "image/png"
const extension = fixtureJpeg ? "jpg" : "png"
let dimensions
const digest = createHash("sha256").update(body).digest("hex")
const source = "c".repeat(64)
const sign = "b".repeat(64)
const endpoint = "/folo/media/image/fixture-signature/fixture-resource"
let mode = "cold"
let api = { manifest: 0, image: 0, bytes: 0 }
let r2 = { gets: 0, bytes: 0, options: 0 }
let origin = ""
let signedURL = ""
let browser, front, cloud

try {
  const opensslConfig = join(temp, "openssl.cnf")
  await writeFile(opensslConfig, "[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=" + host + "\n")
  execFileSync(
    "openssl",
    [
      "req",
      "-config",
      opensslConfig,
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${host}`,
      "-addext",
      `subjectAltName=DNS:${host}`,
      "-keyout",
      join(temp, "key.pem"),
      "-out",
      join(temp, "cert.pem"),
    ],
    { stdio: "ignore" },
  )
  const key = await readFile(join(temp, "key.pem"))
  const cert = await readFile(join(temp, "cert.pem"))
  const spki = createHash("sha256")
    .update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }))
    .digest("base64")
  cloud = createHTTPS({ key, cert }, (req, res) => {
    if (req.method === "OPTIONS") {
      r2.options++
      return res.writeHead(403).end()
    }
    if (req.url !== new URL(signedURL).pathname + new URL(signedURL).search || req.method !== "GET")
      return res.writeHead(404).end()
    r2.gets++
    assert.equal(req.headers.origin, origin)
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers.referer, undefined)
    if (mode === "blocked") return res.writeHead(403).end()
    const actual = mode === "corrupt" ? Buffer.alloc(body.length, 42) : body
    r2.bytes += actual.length
    return res
      .writeHead(200, {
        "Access-Control-Allow-Origin": origin,
        "Content-Type": mediaType,
        "Content-Length": actual.length,
        "Cache-Control": "private, no-store",
        Vary: "Origin",
      })
      .end(actual)
  }).listen(0, "127.0.0.1")
  await once(cloud, "listening")

  front = createHTTP(async (req, res) => {
    const url = new URL(req.url, origin)
    if (url.pathname === endpoint) {
      if (url.searchParams.get("folo_r2") === "1" && mode !== "cold") {
        api.manifest++
        return res
          .writeHead(200, {
            "Content-Type": "application/vnd.foloscale.image-location+json",
            "Cache-Control": "private, no-store",
          })
          .end(
            JSON.stringify({
              url: signedURL,
              content_type: mediaType,
              bytes: body.length,
              fresh_until_ms: Date.now() + 3600_000,
            }),
          )
      }
      api.image++
      api.bytes += body.length
      return res
        .writeHead(200, {
          "Content-Type": mediaType,
          "Content-Length": body.length,
          "Cache-Control": "private, max-age=3600",
        })
        .end(body)
    }
    if (url.pathname === "/") {
      return res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
        .end(
          '<!doctype html><meta charset=utf-8><title>R2 browser verification</title><script>navigator.serviceWorker.register("/sw.js")</script><main id="images"></main>',
        )
    }
    if (!/^\/(?:sw|workbox-[a-f0-9]+)\.js$/.test(url.pathname)) return res.writeHead(404).end()
    try {
      const js = await readFile(join(output, url.pathname.slice(1)))
      return res
        .writeHead(200, { "Content-Type": "application/javascript", "Cache-Control": "no-store" })
        .end(js)
    } catch {
      return res.writeHead(404).end()
    }
  }).listen(0, "127.0.0.1")
  await once(front, "listening")
  origin = `http://127.0.0.1:${front.address().port}`
  const now = Math.floor(Date.now() / 1000)
  signedURL = `https://${host}/fixture-bucket/foloscale-cache/v1/${source}/${digest}-${now + 3600}-${now + 3600}.${extension}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=${sign}&X-Amz-Credential=fixture&X-Amz-Expires=120`
  browser = await chromium.launch({
    channel: process.env.FOLOSCALE_R2_TEST_CHROMIUM === "1" ? undefined : "chrome",
    headless: true,
    args: [
      "--no-proxy-server",
      `--host-resolver-rules=MAP ${host}:443 127.0.0.1:${cloud.address().port}`,
      `--ignore-certificate-errors-spki-list=${spki}`,
    ],
  })
  const result = {
    chrome: browser.version(),
    sampleBytes: body.length,
    sampleSHA256: digest,
    cases: [],
  }
  for (const scenario of ["cold", "warm", "blocked", "corrupt"]) {
    mode = scenario
    api = { manifest: 0, image: 0, bytes: 0 }
    r2 = { gets: 0, bytes: 0, options: 0 }
    const ctx = await browser.newContext({ serviceWorkers: "allow" })
    try {
      const page = await ctx.newPage()
      await page.goto(origin)
      await expect
        .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 10000 })
        .toBe(true)
      const started = Date.now()
      const load = () =>
        page.evaluate(async (path) => {
          const image = new Image()
          document.querySelector("#images").replaceChildren(image)
          image.src = path
          await image.decode()
          return [image.naturalWidth, image.naturalHeight]
        }, endpoint)
      const actualDimensions = await load()
      if (!dimensions) dimensions = fixtureJpeg ? actualDimensions : [1, 1]
      assert.ok(dimensions.every((n) => n > 0))
      assert.deepEqual(actualDimensions, dimensions)
      const elapsed = Date.now() - started
      await expect
        .poll(
          () =>
            page.evaluate(async (path) => {
              const cache = await caches.open("image-assets-v3")
              const r = await cache.match(location.origin + path)
              return r
                ? { bytes: (await r.blob()).size, kind: r.headers.get("X-Folo-Image-Cache") }
                : null
            }, endpoint),
          { timeout: 8000 },
        )
        .not.toBeNull()
      const stored = await page.evaluate(async (path) => {
        const cache = await caches.open("image-assets-v3")
        const r = await cache.match(location.origin + path)
        return { bytes: (await r.blob()).size, kind: r.headers.get("X-Folo-Image-Cache") }
      }, endpoint)
      assert.equal(stored.bytes, body.length)
      if (scenario === "warm") {
        assert.equal(api.manifest, 1)
        assert.equal(api.image, 0)
        assert.equal(api.bytes, 0)
        assert.equal(r2.gets, 1)
        assert.equal(r2.bytes, body.length)
        assert.equal(stored.kind, "R2-DIRECT")
      } else if (scenario === "cold") {
        assert.equal(api.image, 1)
        assert.equal(r2.gets, 0)
      } else {
        assert.equal(api.manifest, 1)
        assert.equal(api.image, 1)
        assert.equal(r2.gets, 1)
      }
      assert.equal(r2.options, 0, "unexpected R2 CORS preflight")
      const first = { api: { ...api }, r2: { ...r2 } }
      await page.reload()
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      assert.deepEqual(await load(), dimensions)
      await delay(100)
      assert.deepEqual(api, first.api, "warm browser sent a first-party request")
      assert.deepEqual(r2, first.r2, "warm browser transferred R2 bytes again")
      result.cases.push({
        scenario,
        first,
        locallyStoredBytes: stored.bytes,
        direct: stored.kind,
        elapsedMs: elapsed,
        reloadNetworkRequests: 0,
      })
    } finally {
      await ctx.close()
    }
  }
  console.log(JSON.stringify({ ...result, decodedDimensions: dimensions }, null, 2))
} finally {
  await browser?.close()
  front?.closeAllConnections?.()
  cloud?.closeAllConnections?.()
  await Promise.all(
    [front, cloud].filter(Boolean).map((s) => new Promise((resolveClose) => s.close(resolveClose))),
  )
  // Temporary files are generated test certificates, never user credentials.
  assert.ok(
    resolve(temp).startsWith(resolve(tmpdir()) + sep) &&
      basename(temp).startsWith("foloscale-r2-chrome-"),
  )
  await rm(temp, { recursive: true, force: true })
}
