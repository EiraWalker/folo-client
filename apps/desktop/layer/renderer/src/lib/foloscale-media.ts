import type { AttachmentsModel } from "@follow/database/schemas/types"

export const parseMediaURL = (raw: string | null | undefined) => {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) {
      return url
    }
  } catch {
    return null
  }
  return null
}

export const getFoloVideoEmbed = ({
  url,
  attachments,
  autoPlay = false,
  mini = false,
}: {
  url?: string | null
  attachments?: AttachmentsModel[] | null
  autoPlay?: boolean
  mini?: boolean
}) => {
  const original = parseMediaURL(url)
  if (original && !original.port) {
    if (original.hostname === "www.bilibili.com" || original.hostname === "bilibili.com") {
      const id = original.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/)?.[1]
      if (id) {
        const player = new URL("https://player.bilibili.com/player.html")
        player.searchParams.set("isOutside", "true")
        player.searchParams.set(id.startsWith("BV") ? "bvid" : "aid", id.replace(/^av/, ""))
        const page = original.searchParams.get("p")
        if (page && /^[1-9]\d{0,3}$/.test(page)) player.searchParams.set("page", page)
        player.searchParams.set("autoplay", String(autoPlay))
        player.searchParams.set("muted", String(mini))
        return player.href
      }
    }
    if (
      ["www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"].includes(original.hostname)
    ) {
      const id =
        original.pathname === "/watch"
          ? original.searchParams.get("v")
          : original.pathname.match(/^\/(?:shorts\/|live\/)?([\w-]+)\/?$/)?.[1]
      if (id && /^[\w-]{11}$/.test(id)) {
        const player = new URL(`https://www.youtube-nocookie.com/embed/${id}`)
        player.searchParams.set("autoplay", autoPlay ? "1" : "0")
        player.searchParams.set("mute", mini ? "1" : "0")
        return player.href
      }
    }
    if (original.hostname === "vimeo.com" || original.hostname === "www.vimeo.com") {
      const id = original.pathname.match(/^\/(\d+)\/?$/)?.[1]
      if (id) return `https://player.vimeo.com/video/${id}?autoplay=${autoPlay ? "1" : "0"}`
    }
  }

  for (const attachment of attachments ?? []) {
    if (attachment.mime_type !== "text/html") continue
    const player = parseMediaURL(attachment.url)
    if (player?.protocol !== "https:" || player.port) continue
    if (player.hostname === "player.bilibili.com" && player.pathname === "/player.html") {
      // Copy identifiers only; the feed cannot turn on player options.
      const sanitized = new URL(`${player.origin}${player.pathname}`)
      sanitized.searchParams.set("isOutside", "true")
      for (const name of ["bvid", "aid", "cid", "page"]) {
        const value = player.searchParams.get(name)
        if (value && /^(?:BV[a-zA-Z0-9]{10}|\d+)$/.test(value)) {
          sanitized.searchParams.set(name, value)
        }
      }
      if (!sanitized.searchParams.has("bvid") && !sanitized.searchParams.has("aid")) continue
      sanitized.searchParams.set("autoplay", String(autoPlay))
      sanitized.searchParams.set("muted", String(mini))
      return sanitized.href
    }
    if (
      ([
        "www.youtube.com",
        "www.youtube-nocookie.com",
        "youtube.com",
        "youtube-nocookie.com",
      ].includes(player.hostname) &&
        /^\/embed\/[\w-]{11}\/?$/.test(player.pathname)) ||
      (player.hostname === "player.vimeo.com" && /^\/video\/\d+\/?$/.test(player.pathname))
    ) {
      player.search = new URLSearchParams({
        autoplay: autoPlay ? "1" : "0",
        mute: mini ? "1" : "0",
      }).toString()
      player.hash = ""
      return player.href
    }
  }
  return null
}
