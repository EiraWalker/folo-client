import { describe, expect, it } from "vitest"

import { getFoloVideoEmbed, parseMediaURL } from "./foloscale-media"

describe("FoloScale video playback", () => {
  it("constructs a Bilibili embed from the source URL", () => {
    expect(
      getFoloVideoEmbed({ url: "https://www.bilibili.com/video/BV1xx411c7mD/?p=2&autoplay=true" }),
    ).toBe(
      "https://player.bilibili.com/player.html?isOutside=true&bvid=BV1xx411c7mD&page=2&autoplay=false&muted=false",
    )
  })

  it("extracts known embed identifiers without carrying feed options", () => {
    expect(
      getFoloVideoEmbed({
        attachments: [
          {
            mime_type: "text/html",
            url: "https://player.bilibili.com/player.html?aid=123&cid=456&redirect=https://example.com",
          },
        ],
        autoPlay: true,
        mini: true,
      }),
    ).toBe(
      "https://player.bilibili.com/player.html?isOutside=true&aid=123&cid=456&autoplay=true&muted=true",
    )
  })

  it("chooses the original link for unsupported providers or forged embeds", () => {
    const original = "https://video.example.org/posts/entry"
    expect(parseMediaURL(original)?.href).toBe(original)
    expect(parseMediaURL("javascript:alert(1)")).toBeNull()
    expect(
      getFoloVideoEmbed({
        url: "https://www.bilibili.com.attacker.example/video/BV1xx411c7mD",
        attachments: [
          { mime_type: "text/html", url: "https://video.example.org/embed/malicious" },
          { mime_type: "text/html", url: "https://player.bilibili.com:444/player.html?aid=123" },
          { mime_type: "text/html", url: "https://player.bilibili.com/other?aid=123" },
        ],
      }),
    ).toBeNull()
  })

  it("uses YouTube privacy-enhanced and Vimeo player URLs", () => {
    expect(getFoloVideoEmbed({ url: "https://youtu.be/abcdefghijk", autoPlay: true })).toBe(
      "https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&mute=0",
    )
    expect(getFoloVideoEmbed({ url: "https://vimeo.com/1234567" })).toBe(
      "https://player.vimeo.com/video/1234567?autoplay=0",
    )
  })
})
