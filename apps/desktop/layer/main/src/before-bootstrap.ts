import { env } from "@follow/shared/env.desktop"
import { app, protocol } from "electron"
import path from "pathe"

import { e2eUserDataDir } from "./env"

if (env.VITE_FOLOSCALE === "true" && !e2eUserDataDir) {
  throw new Error("Start the self-hosted Folo build with an isolated FoloScale profile")
}

if (e2eUserDataDir) {
  app.setPath("userData", e2eUserDataDir)
} else if (import.meta.env.DEV) {
  app.setPath("userData", path.join(app.getPath("appData"), "Folo(dev)"))
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      bypassCSP: true,
      supportFetchAPI: true,
      secure: true,
    },
  },
])
