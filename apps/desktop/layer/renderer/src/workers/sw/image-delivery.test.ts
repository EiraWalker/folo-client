// @vitest-environment node
import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

const now = 1_800_000_000_000
const key = "a".repeat(64)
const body = new Uint8Array([1, 2, 3, 4])
const digest = createHash("sha256").update(body).digest("hex")
const signature = "b".repeat(64)
const media = new Request("https://reader.example/folo/media/image/signed/encoded")
const location = {
  url: `https://${"1".repeat(32)}.r2.cloudflarestorage.com/fixture-bucket/foloscale-cache/v1/${key}/${digest}-1800003600-1800003600.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=${signature}&X-Amz-Credential=fixture&X-Amz-Expires=120`,
  content_type: "image/jpeg",
  bytes: body.byteLength,
  fresh_until_ms: now + 3600 * 1000,
}
const manifest = (data: unknown = location) =>
  new Response(JSON.stringify(data), {
    headers: {
      "Content-Type": "application/vnd.foloscale.image-location+json",
      "Cache-Control": "private, no-store",
    },
  })
const normal = () =>
  new Response(body, {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=60" },
  })
const remote = (data = body) =>
  new Response(data, {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store" },
  })

beforeEach(() => vi.resetModules())
describe("first-party signed media delivery", () => {
  it("downloads from R2, produces cacheable stable response, and does not send credentials or referrer", async () => {
    const { fetchDeliveredImage } = await import("./image-delivery")
    const transport = vi.fn().mockResolvedValueOnce(manifest()).mockResolvedValueOnce(remote())
    const image = await fetchDeliveredImage(media, transport, () => now)
    expect(transport).toHaveBeenCalledTimes(2)
    const lookup = transport.mock.calls[0]![0] as Request
    const direct = transport.mock.calls[1]![0] as Request
    expect(lookup.url).toBe(media.url + "?folo_r2=1")
    expect(direct.url).toBe(location.url)
    expect(direct.mode).toBe("cors")
    expect(direct.credentials).toBe("omit")
    expect(direct.referrerPolicy).toBe("no-referrer")
    expect(image.headers.get("X-Folo-Image-Cache")).toBe("R2-DIRECT")
    expect(image.headers.get("Cache-Control")).toBe("private, max-age=3600")
    expect(image.url).toBe("")
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(body)
  })

  it("keeps cold and R2-disabled responses working without a second image request", async () => {
    const { fetchDeliveredImage } = await import("./image-delivery")
    const transport = vi.fn().mockResolvedValueOnce(normal())
    const result = await fetchDeliveredImage(media, transport, () => now)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(result.headers.get("Content-Type")).toBe("image/jpeg")
  })

  it("falls back to signed first-party bytes after cross-origin failure and pauses repeated failing links", async () => {
    const { fetchDeliveredImage } = await import("./image-delivery")
    const transport = vi
      .fn()
      .mockResolvedValueOnce(manifest())
      .mockRejectedValueOnce(new TypeError("blocked CORS"))
      .mockResolvedValueOnce(normal())
      .mockResolvedValueOnce(normal())
    await fetchDeliveredImage(media, transport, () => now)
    expect(transport.mock.calls[2]![0]).toBe(media)
    await fetchDeliveredImage(media, transport, () => now + 1000)
    expect(transport.mock.calls[3]![0]).toBe(media)
  })

  it("falls back on a corrupted R2 response", async () => {
    const { fetchDeliveredImage } = await import("./image-delivery")
    const transport = vi
      .fn()
      .mockResolvedValueOnce(manifest())
      .mockResolvedValueOnce(remote(new Uint8Array([5, 6, 7, 8])))
      .mockResolvedValueOnce(normal())
    const image = await fetchDeliveredImage(media, transport, () => now)
    expect(transport.mock.calls[2]![0]).toBe(media)
    expect(image.headers.get("X-Folo-Image-Cache")).toBeNull()
  })

  it("rejects unauthorized hosts, arbitrary paths, long links, stale metadata and SVG", async () => {
    const { parseImageLocation } = await import("./image-delivery")
    for (const wrong of [
      { ...location, url: location.url.replace(".r2.cloudflarestorage.com", ".evil.invalid") },
      { ...location, url: location.url.replace("foloscale-cache/v1", "another-prefix") },
      { ...location, url: location.url.replace("X-Amz-Expires=120", "X-Amz-Expires=999") },
      { ...location, fresh_until_ms: now },
      { ...location, content_type: "image/svg+xml" },
      { ...location, bytes: 9 * 1024 * 1024 },
    ])
      expect(parseImageLocation(wrong, now)).toBeUndefined()
    expect(parseImageLocation(location, now)).toEqual(location)
  })
})
