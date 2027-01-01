const maxAgeMs = 10 * 24 * 60 * 60 * 1000
// The proxy already rejects bodies over 8 MiB; do not queue huge direct assets.
const maxObjectBytes = 8 * 1024 * 1024
const maxPendingWrites = 16
const reconcileMs = 5 * 60 * 1000

export const imageCacheName = "image-assets-v3"
export const imageCacheLimit = 5_000_000_000

export interface Entry {
  url: string
  bytes: number
  accessed: number
  expiry: number
}

export interface Ledger {
  list(): Promise<Entry[]>
  change(remove: string[], put: Entry[]): Promise<void>
}

function asPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function openImageLedger(name: string): Promise<Ledger> {
  const request = indexedDB.open(name, 1)
  request.onupgradeneeded = () => request.result.createObjectStore("images", { keyPath: "url" })
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error("Image-cache metadata is blocked"))
    }
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
  db.onversionchange = () => db.close()
  return {
    list: () => asPromise(db.transaction("images").objectStore("images").getAll()),
    change: (remove, put) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("images", "readwrite")
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
        const store = tx.objectStore("images")
        for (const url of remove) store.delete(url)
        for (const entry of put) store.put(entry)
      }),
  }
}

export function freshness(request: Request, response: Response, now: number) {
  if (
    response.status !== 200 ||
    response.type === "opaque" ||
    !response.headers.get("Content-Type")?.startsWith("image/")
  )
    return 0
  const control = response.headers.get("Cache-Control") ?? ""
  if (/\b(?:no-store|no-cache)\b/i.test(control)) return 0
  const matches = [...control.matchAll(/(?:^|,)\s*max-age\s*=\s*"?(\d+)"?(?=\s*(?:,|$))/gi)]
  if (matches.length > 1 || (/\bmax-age\s*=/i.test(control) && matches.length === 0)) return 0
  const date = Date.parse(response.headers.get("Date") ?? "")
  const proxied = new URL(request.url).pathname.includes("/folo/media/image/")
  if (proxied && (matches.length === 0 || !Number.isFinite(date))) return 0
  if (!proxied && /\bprivate\b/i.test(control)) return 0
  const base = Number.isFinite(date) ? Math.min(now, date) : now
  const age = Number(response.headers.get("Age") ?? "0")
  if (!Number.isFinite(age) || age < 0) return 0
  const deadline = base + maxAgeMs
  if (matches.length) {
    const ms = Number(matches[0]![1]) * 1000
    return now + Math.min(deadline - now, ms - Math.max(now - base, age * 1000))
  }
  const expires = Date.parse(response.headers.get("Expires") ?? "")
  return Number.isFinite(expires) ? Math.min(expires, deadline) : deadline
}

async function inspectBytes(response: Response, limit: number): Promise<number> {
  const reader = response.body?.getReader()
  if (!reader) return 0
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return bytes
      bytes += value.byteLength
      if (bytes > limit) {
        void reader.cancel().catch(() => {})
        return 0
      }
    }
  } finally {
    reader.releaseLock()
  }
}

function discard(response: Response) {
  void response.body?.cancel().catch(() => {})
}

/** A single active service worker serializes all LRU changes for one origin. */
export class ImageBudgetCache {
  private readonly entries = new Map<string, Entry>()
  private readonly pending = new Set<string>()
  private queue: Promise<void> = Promise.resolve()
  private startup: Promise<void> | undefined
  private bytes = 0
  private accessed = 0
  private lastReconcile = -Infinity

  constructor(
    private readonly cache: Cache,
    private readonly ledger: Ledger,
    private readonly maxBytes = imageCacheLimit,
    private readonly now = () => Date.now(),
  ) {}

  private enqueue(task: () => Promise<void>) {
    this.queue = this.queue.then(task).catch(() => {
      // Force an audit before the next mutation after an interrupted operation.
      this.lastReconcile = -Infinity
    })
    return this.queue
  }

  private removeEntry(url: string) {
    this.bytes -= this.entries.get(url)?.bytes ?? 0
    this.entries.delete(url)
  }

  private addEntry(entry: Entry) {
    this.removeEntry(entry.url)
    this.bytes += entry.bytes
    this.entries.set(entry.url, entry)
    this.accessed = Math.max(this.accessed, entry.accessed)
  }

  private touchTime() {
    this.accessed = Math.max(this.now(), this.accessed + 1)
    return this.accessed
  }

  private async deleteEntry(url: string) {
    await this.cache.delete(url)
    this.removeEntry(url)
    await this.ledger.change([url], [])
  }

  private async evictOne() {
    let oldest: Entry | undefined
    for (const entry of this.entries.values()) {
      if (!oldest || entry.accessed < oldest.accessed) oldest = entry
    }
    if (!oldest) return false
    await this.deleteEntry(oldest.url)
    return true
  }

  private async reconcile() {
    if (this.now() - this.lastReconcile < reconcileMs) return
    const [saved, stored] = await Promise.all([this.ledger.list(), this.cache.keys()])
    const known = new Map(saved.map((entry) => [entry.url, entry]))
    const remove = new Set(known.keys())
    const recover: Entry[] = []
    this.entries.clear()
    this.bytes = 0
    for (const request of stored) {
      const found = known.get(request.url)
      if (
        found &&
        found.expiry > this.now() &&
        Number.isSafeInteger(found.bytes) &&
        found.bytes > 0 &&
        found.bytes <= Math.min(maxObjectBytes, this.maxBytes)
      ) {
        this.addEntry(found)
        remove.delete(found.url)
      } else {
        // Retain a valid entry even if IndexedDB was evicted or the process
        // stopped between CacheStorage and the metadata commit.
        const response = await this.cache.match(request)
        const expiry = response ? freshness(request, response, this.now()) : 0
        if (response && expiry > this.now() && !found) {
          const bytes = await inspectBytes(response, Math.min(maxObjectBytes, this.maxBytes))
          if (bytes) {
            const entry = { url: request.url, bytes, expiry, accessed: this.touchTime() }
            this.addEntry(entry)
            recover.push(entry)
            remove.delete(entry.url)
            continue
          }
        } else if (response) discard(response)
        await this.cache.delete(request)
      }
    }
    await this.ledger.change([...remove], recover)
    while (this.bytes > this.maxBytes && (await this.evictOne())) {
      // Keep the most recently used entries when the budget shrinks.
    }
    this.lastReconcile = this.now()
  }

  async lookup(request: Request): Promise<Response | undefined> {
    await (this.startup ??= this.enqueue(() => this.reconcile()))
    const entry = this.entries.get(request.url)
    if (!entry || entry.expiry <= this.now()) {
      if (entry)
        void this.enqueue(async () => {
          if (this.entries.get(request.url) === entry) await this.deleteEntry(request.url)
        })
      return
    }
    const response = await this.cache.match(request)
    if (!response) {
      void this.enqueue(async () => {
        if (this.entries.get(request.url) === entry) await this.deleteEntry(request.url)
      })
      return
    }
    void this.enqueue(async () => {
      if (this.entries.get(request.url) !== entry) return
      entry.accessed = this.touchTime()
      await this.ledger.change([], [entry])
    })
    return response
  }

  remember(request: Request, response: Response) {
    const expiry = freshness(request, response, this.now())
    const maxBytes = Math.min(maxObjectBytes, this.maxBytes)
    const predictedBytes = Number(response.headers.get("Content-Length") ?? "0")
    if (
      expiry <= this.now() ||
      predictedBytes > maxBytes ||
      this.pending.has(request.url) ||
      this.pending.size >= maxPendingWrites
    )
      return Promise.resolve()
    const copy = response.clone()
    this.pending.add(request.url)
    return this.enqueue(async () => {
      try {
        await this.reconcile()
        const bytes = await inspectBytes(copy.clone(), maxBytes)
        if (!bytes || expiry <= this.now()) return
        if (this.entries.has(request.url)) await this.deleteEntry(request.url)
        while (this.bytes + bytes > this.maxBytes) {
          if (!(await this.evictOne())) return
        }
        try {
          await this.cache.put(request, copy.clone())
        } catch (error) {
          if (!(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error
          this.lastReconcile = -Infinity
          await this.reconcile()
          // Recover a little space, but never purge the entire cache on quota failure.
          if (!(await this.evictOne()) || this.bytes + bytes > this.maxBytes) return
          await this.cache.put(request, copy.clone())
        }
        const entry = { url: request.url, bytes, expiry, accessed: this.touchTime() }
        try {
          await this.ledger.change([], [entry])
        } catch (error) {
          await this.cache.delete(request)
          throw error
        }
        this.addEntry(entry)
      } finally {
        discard(copy)
        this.pending.delete(request.url)
      }
    })
  }
}

export const imageCacheReady = () =>
  Promise.all([caches.open(imageCacheName), openImageLedger(imageCacheName)]).then(
    ([cache, ledger]) => new ImageBudgetCache(cache, ledger),
  )
