// @vitest-environment node
import { indexedDB } from "fake-indexeddb"
import { describe, expect, it, vi } from "vitest"

import { ImageBudgetCache, imageCacheLimit, openImageLedger } from "./image-cache"

const imageRequest = (name: string) => new Request("https://test.example/" + name)
const image = (size: number, control = "public, max-age=7200") =>
  new Response(new Uint8Array(size), {
    headers: { "Content-Type": "image/png", "Cache-Control": control },
  })
let namespace = 0

async function fixture(limit: number) {
  vi.stubGlobal("indexedDB", indexedDB)
  const stored = new Map<string, Response>()
  const cache = {
    keys: async () => [...stored.keys()].map((url) => new Request(url)),
    match: async (request: Request) => stored.get(request.url)?.clone(),
    delete: async (input: string | Request) =>
      stored.delete(typeof input === "string" ? input : input.url),
    put: vi.fn(async (request: Request, response: Response) => {
      stored.set(
        request.url,
        new Response(await response.arrayBuffer(), { headers: response.headers }),
      )
    }),
  }
  const ledger = await openImageLedger("fixture-" + ++namespace)
  let now = 10_000
  const fakeCache = cache as unknown as Cache
  const storage = new ImageBudgetCache(fakeCache, ledger, limit, () => now)
  return {
    storage,
    cache,
    ledger,
    stored,
    restart: () => new ImageBudgetCache(fakeCache, ledger, limit, () => now),
    advance: (ms: number) => {
      now += ms
    },
  }
}

describe("browser image byte budget", () => {
  it("counts actual response bytes, evicts LRU and survives a worker restart", async () => {
    const { storage, ledger, restart } = await fixture(11)
    const a = imageRequest("a"),
      b = imageRequest("b"),
      c = imageRequest("c")
    await Promise.all([storage.remember(a, image(4)), storage.remember(b, image(4))])
    expect(await storage.lookup(a)).toBeDefined()
    const third = image(5)
    third.headers.set("Content-Length", "1")
    await storage.remember(c, third)
    const next = restart()
    expect(await next.lookup(a)).toBeDefined()
    expect(await next.lookup(b)).toBeUndefined()
    expect(await next.lookup(c)).toBeDefined()
    expect((await ledger.list()).map(({ bytes }) => bytes).sort()).toEqual([4, 5])
    expect(imageCacheLimit).toBe(5_000_000_000)
  })

  it("does not purge all images or fail the network response if quota stays exhausted", async () => {
    const { storage, cache, stored } = await fixture(100)
    await Promise.all(["a", "b", "c"].map((name) => storage.remember(imageRequest(name), image(5))))
    cache.put.mockRejectedValue(new DOMException("disk full", "QuotaExceededError"))
    const incoming = image(7)
    await expect(storage.remember(imageRequest("d"), incoming)).resolves.toBeUndefined()
    expect((await incoming.arrayBuffer()).byteLength).toBe(7)
    expect([...stored.keys()].map((url) => new URL(url).pathname)).toEqual(["/b", "/c"])
  })

  it("does not cache no-store or stale images and audits orphaned records", async () => {
    const { storage, stored, restart, ledger, advance } = await fixture(100)
    const a = imageRequest("a"),
      b = imageRequest("b"),
      c = imageRequest("c")
    await storage.remember(a, image(8, "no-store"))
    await storage.remember(b, image(5, "public, max-age=1"))
    await storage.remember(c, image(7))
    stored.delete(c.url)
    stored.set(a.url, image(3))
    advance(2000)
    const next = restart()
    expect(await next.lookup(a)).toBeDefined()
    expect(await next.lookup(b)).toBeUndefined()
    expect(await next.lookup(c)).toBeUndefined()
    expect((await ledger.list()).map(({ bytes }) => bytes)).toEqual([3])
  })
})
