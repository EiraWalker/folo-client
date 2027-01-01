const manifestType = "application/vnd.foloscale.image-location+json"
const maxImageBytes = 8 * 1024 * 1024
const maxManifestBytes = 16 * 1024
const r2Host = /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/
const r2Key =
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/foloscale-cache\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}-\d{1,12}-\d{1,12}\.(jpg|png|gif|webp|avif)$/
const raster = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"])
const maxFreshness = 7 * 24 * 60 * 60 * 1000

export interface ImageLocation {
  url: string
  content_type: string
  bytes: number
  fresh_until_ms: number
}

export function parseImageLocation(value: unknown, now: number): ImageLocation | undefined {
  if (!value || typeof value !== "object") return
  const item = value as Partial<ImageLocation>
  if (
    typeof item.url !== "string" ||
    item.url.length > 8192 ||
    !raster.has(item.content_type ?? "") ||
    !Number.isSafeInteger(item.bytes) ||
    item.bytes! < 1 ||
    item.bytes! > maxImageBytes ||
    !Number.isSafeInteger(item.fresh_until_ms) ||
    item.fresh_until_ms! <= now ||
    item.fresh_until_ms! - now > maxFreshness
  )
    return
  let url: URL
  try {
    url = new URL(item.url)
  } catch {
    return
  }
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !r2Host.test(url.hostname) ||
    !r2Key.test(url.pathname) ||
    url.searchParams.get("X-Amz-Algorithm") !== "AWS4-HMAC-SHA256" ||
    !/^[a-f0-9]{64}$/.test(url.searchParams.get("X-Amz-Signature") ?? "") ||
    !url.searchParams.get("X-Amz-Credential") ||
    !/^\d{1,3}$/.test(url.searchParams.get("X-Amz-Expires") ?? "") ||
    Number(url.searchParams.get("X-Amz-Expires")) > 120 ||
    Number(url.searchParams.get("X-Amz-Expires")) < 1
  )
    return
  return item as ImageLocation
}

async function readBounded(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Missing response body")
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) throw new Error("Media response exceeded its limit")
      chunks.push(value)
    }
  } catch (err) {
    void reader.cancel().catch(() => {})
    throw err
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

let pausedUntil = 0
let directCount = 0
const maxConcurrentDirect = 12

/**
 * Negotiate only on the already signed first-party image endpoint.
 * Cold, legacy, unauthenticated/R2-disabled and failed requests keep the
 * previous byte-serving route. Cross-origin R2 responses are validated and
 * reconstituted under the original URL, preserving its stable cache key and
 * absolute first-party freshness. R2 never receives app cookies/referrers.
 */
export async function fetchDeliveredImage(
  request: Request,
  transport: typeof fetch = fetch,
  now = () => Date.now(),
): Promise<Response> {
  const url = new URL(request.url)
  if (
    !url.pathname.includes("/folo/media/image/") ||
    url.search ||
    request.headers.has("Range") ||
    request.headers.has("Authorization") ||
    request.cache === "reload" ||
    request.cache === "no-cache" ||
    request.cache === "no-store" ||
    now() < pausedUntil ||
    directCount >= maxConcurrentDirect
  )
    return transport(request)

  url.searchParams.set("folo_r2", "1")
  let negotiated: Response
  try {
    negotiated = await transport(
      new Request(url, {
        credentials: "omit",
        mode: "same-origin",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: request.signal,
      }),
    )
  } catch {
    // If the caller cancelled, avoid a redundant upstream request.
    if (request.signal.aborted) throw new DOMException("Image request aborted", "AbortError")
    return transport(request)
  }

  if (negotiated.headers.get("Content-Type")?.split(";")[0] !== manifestType) return negotiated // Ordinary first-party proxy bytes (including errors).
  let acquired = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    if (negotiated.status !== 200) throw new Error("Image location unavailable")
    const metadata = await readBounded(negotiated, maxManifestBytes)
    const location = parseImageLocation(JSON.parse(new TextDecoder().decode(metadata)), now())
    if (!location || directCount >= maxConcurrentDirect)
      throw new Error("Invalid or busy R2 location")
    directCount++
    acquired = true
    const controller = new AbortController()
    const abort = () => controller.abort()
    request.signal.addEventListener("abort", abort, { once: true })
    if (request.signal.aborted) abort()
    timeout = setTimeout(abort, 5000)
    try {
      const remote = await transport(
        new Request(location.url, {
          mode: "cors",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          redirect: "error",
          cache: "no-store",
          signal: controller.signal,
        }),
      )
      if (
        remote.status !== 200 ||
        remote.type === "opaque" ||
        remote.headers.get("Content-Type")?.split(";")[0] !== location.content_type
      ) {
        void remote.body?.cancel().catch(() => {})
        throw new Error("R2 image response is unavailable")
      }
      const body = await readBounded(remote, location.bytes)
      if (body.byteLength !== location.bytes) throw new Error("R2 image size mismatch")
      const expectedDigest = new URL(location.url).pathname.split("/").pop()!.split("-")[0]
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", body)),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("")
      if (digest !== expectedDigest) throw new Error("R2 image integrity mismatch")
      const time = now()
      const ttl = Math.floor((location.fresh_until_ms - time) / 1000)
      if (ttl < 1) throw new Error("R2 image freshness expired")
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": location.content_type,
          "Content-Length": String(body.byteLength),
          "Cache-Control": `private, max-age=${ttl}`,
          Date: new Date(time).toUTCString(),
          "X-Folo-Image-Cache": "R2-DIRECT",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      })
    } finally {
      request.signal.removeEventListener("abort", abort)
    }
  } catch {
    // A failure to log in to R2, a blocked network, a stale signed URL, or a
    // rejected CORS request must not break the existing image path.
    if (request.signal.aborted) throw new DOMException("Image request aborted", "AbortError")
    if (acquired) pausedUntil = now() + 30_000
    return transport(request)
  } finally {
    clearTimeout(timeout)
    if (acquired) directCount--
  }
}
