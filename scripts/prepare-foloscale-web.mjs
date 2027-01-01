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
// The user may bookmark a normal app route, not just the first-time selector.
// A deliberate cross-origin connection hands off only a one-bit marker;
// credentials and unrelated origins' preferences are never transferred.
function rememberServer() {
  const key = "foloscale.server-origin"
  const current = new URL(location.href)
  const explicit = current.searchParams.get("foloscale-connect") === "1"
  try {
    if (explicit || !localStorage.getItem(key)) {
      localStorage.setItem(key, current.origin)
    }
  } catch {
    // Storage may be unavailable; the current visit still works.
  }
  if (explicit) {
    current.searchParams.delete("foloscale-connect")
    history.replaceState(history.state, "", current.href)
  }
}

configured = configured.replace(
  "</script>",
  `;globalThis.__followEnv.VITE_FOLOSCALE="true";(${rememberServer.toString()})();</script>`,
)
await writeFile(
  index,
  source.replace(injector, () => configured),
)
