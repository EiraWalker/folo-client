import "./lib/foloscale-server"

import { env } from "@follow/shared/env.desktop"
import { app, protocol } from "electron"
import path from "pathe"

import { e2eUserDataDir } from "./env"
import { desktopProfile } from "./lib/foloscale-server"

if (!desktopProfile && env.VITE_FOLOSCALE === "true" && !e2eUserDataDir) {
  throw new Error("Start the self-hosted Folo build with an isolated FoloScale profile")
}

if (!desktopProfile && e2eUserDataDir) {
  app.setPath("userData", e2eUserDataDir)
} else if (!desktopProfile && import.meta.env.DEV) {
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
