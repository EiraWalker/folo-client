import type { FoloScaleServer as Server } from "@follow/shared/foloscale-desktop"
import { env } from "@follow/shared/env.desktop"
import { getFoloScaleDesktop } from "@follow/shared/foloscale-desktop"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import { useModalStack } from "~/components/ui/modal/stacked/hooks"
import { ipcServices } from "~/lib/client"

const profile = getFoloScaleDesktop()

function ServerSettings() {
  const { t } = useTranslation("settings")
  const [api, setApi] = useState(profile?.custom ? profile.server.api : "")
  const [web, setWeb] = useState(profile?.custom ? profile.server.web : "")
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const setting = ipcServices?.setting

  const run = async (action: "check" | "save" | "restore") => {
    if (!setting) return
    const input: Server = { api: api.trim(), web: web.trim() }
    if (!input.api && action !== "restore") {
      setMessage(t("foloscale.missing"))
      return
    }
    setBusy(true)
    setMessage("")
    try {
      if (action === "check") {
        await setting.checkFoloScaleServer(input)
        setMessage(t("foloscale.connected"))
        setBusy(false)
        return
      }
      await setting.switchFoloScaleServer(action === "restore" ? null : input)
      setMessage(t("foloscale.restarting"))
    } catch {
      setMessage(t("foloscale.failed"))
      setBusy(false)
    }
  }

  return (
    <form
      className="flex w-[min(420px,80vw)] flex-col gap-3 p-4"
      onSubmit={(event) => {
        event.preventDefault()
        void run("save")
      }}
    >
      <p data-testid="foloscale-active-server" className="break-all text-sm text-text-secondary">
        {t("foloscale.active", { api: profile?.server.api, web: profile?.server.web })}
      </p>
      <label className="flex flex-col gap-1 text-sm">
        {t("foloscale.api")}
        <input
          className="rounded border border-border bg-background p-2"
          data-testid="foloscale-api-url"
          value={api}
          onChange={(event) => setApi(event.target.value)}
          placeholder="https://rss.example.com"
          disabled={busy}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("foloscale.web")}
        <input
          className="rounded border border-border bg-background p-2"
          data-testid="foloscale-web-url"
          value={web}
          onChange={(event) => setWeb(event.target.value)}
          placeholder="https://rss.example.com"
          disabled={busy}
        />
      </label>
      <div className="flex flex-wrap gap-2 [&>button:disabled]:opacity-50 [&>button]:rounded [&>button]:bg-fill-secondary [&>button]:p-2">
        <button type="button" disabled={busy} onClick={() => void run("check")}>
          {t("foloscale.check")}
        </button>
        <button type="submit" disabled={busy}>
          {t("foloscale.save")}
        </button>
        <button
          type="button"
          disabled={busy || !profile?.custom}
          onClick={() => void run("restore")}
        >
          {t("foloscale.restore")}
        </button>
      </div>
      <p data-testid="foloscale-server-result" role="status" className="text-sm">
        {message}
      </p>
    </form>
  )
}

export function FoloScaleServerSettingsButton() {
  const { present } = useModalStack()
  const { t } = useTranslation("settings")
  // Web sessions stay on the selected origin; only Settings opens the chooser.
  if (!profile && env.VITE_FOLOSCALE === "true") {
    return (
      <a
        className="inline-flex rounded-md bg-fill-secondary px-3 py-2 text-sm"
        data-testid="foloscale-server-settings"
        href="/folo/connect?settings=1"
      >
        {t("foloscale.title")}
      </a>
    )
  }
  if (!profile) return null
  return (
    <button
      className="rounded-md bg-fill-secondary px-3 py-2 text-sm"
      data-testid="foloscale-server-settings"
      type="button"
      onClick={() =>
        present({
          id: "foloscale-server",
          title: t("foloscale.title"),
          content: () => <ServerSettings />,
        })
      }
    >
      {t("foloscale.title")}
    </button>
  )
}
