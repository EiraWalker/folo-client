// Configure one Folo Web build to run on any FoloScale Web origin.
import { readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

const directory = resolve(process.argv[2] ?? "apps/desktop/out/web")
const index = join(directory, "index.html")
const source = await readFile(index, "utf8")
const injector = /<script\b[^>]*\sid=["']env_injection["'][^>]*>[\s\S]*?<\/script>/
const match = injector.exec(source)
if (!match) throw new Error("The Folo Web build is missing its runtime environment injector.")
let configured = match[0]
for (const [key, replacement] of [
  ["VITE_API_URL", "location.origin"],
  ["VITE_WEB_URL", "location.origin"],
]) {
  const literal = new RegExp(
    `(["']?${key}["']?\\s*:\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*')`,
  )
  if (!literal.test(configured))
    throw new Error(`Build with ${key} set before running this script.`)
  configured = configured.replace(literal, (_literal, property) => property + replacement)
}
configured = configured.replace(
  "</script>",
  ';globalThis.__followEnv.VITE_FOLOSCALE="true";</script>',
)
const link =
  '<a id="foloscale-server-settings" href="/folo/connect" style="position:fixed;right:1rem;bottom:1rem;z-index:50;padding:.45rem .7rem;background:Canvas;color:CanvasText;border:1px solid ButtonBorder;border-radius:.45rem;font:13px system-ui">Server settings</a>'
const updated = source.replace(injector, () => configured).replace("</body>", `${link}</body>`)
await writeFile(index, updated)
