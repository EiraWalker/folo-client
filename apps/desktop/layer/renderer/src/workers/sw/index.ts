/// <reference lib="webworker" />
import { registerRoute } from "workbox-routing"

import { imageCacheReady } from "./image-cache"
import { fetchDeliveredImage } from "./image-delivery"
import { registerPusher } from "./pusher"

declare let self: ServiceWorkerGlobalScope

let ready: ReturnType<typeof imageCacheReady> | undefined

registerPusher(self)
self.addEventListener("activate", (event) => {
  // Legacy caches lacked audited HTTP freshness or byte accounting. Retire
  // only these two image stores, not site data or Chrome's own HTTP cache.
  event.waitUntil(
    Promise.allSettled([caches.delete("image-assets"), caches.delete("image-assets-v2")]).then(() =>
      self.clients.claim(),
    ),
  )
})

registerRoute(
  ({ request, url }) =>
    request.destination === "image" &&
    self.location.origin === url.origin &&
    !request.headers.has("Authorization") &&
    !request.headers.has("Range") &&
    request.cache !== "reload" &&
    request.cache !== "no-store" &&
    request.cache !== "no-cache",
  ({ request, event }) => {
    async function response() {
      const found = (ready ??= imageCacheReady())
        .then(async (cache) => ({
          cache,
          hit: await cache.lookup(request),
        }))
        .catch(() => {
          ready = undefined
          return undefined
        })
      // Budget bookkeeping and blocked/slow browser storage must not block images.
      let deadline: ReturnType<typeof setTimeout> | undefined
      const answer = await Promise.race([
        found,
        new Promise<undefined>((resolve) => {
          deadline = setTimeout(resolve, 250)
        }),
      ])
      clearTimeout(deadline)
      const cache = answer?.cache
      if (answer?.hit) return { image: answer.hit, written: undefined }

      const image = await fetchDeliveredImage(request)
      try {
        return { image, written: cache?.remember(request, image) }
      } catch {
        return { image, written: undefined }
      }
    }
    const result = response()
    event.waitUntil(result.then(({ written }) => written).catch(() => {}))
    return result.then(({ image }) => image)
  },
)
