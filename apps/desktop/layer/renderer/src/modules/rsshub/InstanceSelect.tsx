import { useIsLoggedIn } from "@follow/store/user/hooks"
import { useId } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"

import { useAuthQuery } from "~/hooks/common"
import { rsshub } from "~/queries/rsshub"

export function InstanceSelect({
  value,
  onChange,
}: {
  value?: string
  onChange: (value?: string) => void
}) {
  const { t } = useTranslation("settings")
  const id = useId()
  const loggedIn = useIsLoggedIn()
  const list = useAuthQuery(rsshub.list(), { enabled: loggedIn })
  const status = useAuthQuery(rsshub.status(), { enabled: loggedIn })
  const defaultInstance = list.data?.find(
    (instance) => instance.id === status.data?.usage?.rsshubId,
  )

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
      <label className="font-medium" htmlFor={id}>
        {t("rsshub.local.instance")}
      </label>
      <select
        id={id}
        data-testid="rsshub-instance-select"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value || undefined)}
        className="min-w-0 max-w-full rounded-md border border-fill-secondary bg-background p-2"
      >
        <option value="">
          {defaultInstance?.baseUrl
            ? t("rsshub.local.default_with_url", { url: defaultInstance.baseUrl })
            : t("rsshub.local.default")}
        </option>
        {value && list.isSuccess && !list.data.some((instance) => instance.id === value) && (
          <option value={value} disabled>
            {t("rsshub.table.unavailable")}
          </option>
        )}
        {list.data?.map((instance) => (
          <option key={instance.id} value={instance.id}>
            {instance.managed
              ? t("rsshub.local.server_with_url", { url: instance.baseUrl })
              : (instance.baseUrl ?? instance.id)}
          </option>
        ))}
      </select>
      <Link to="/rsshub" className="text-accent hover:underline">
        {t("rsshub.local.manage")}
      </Link>
      {list.isError && (
        <p role="alert" className="text-red">
          {t("rsshub.local.failed")}
        </p>
      )}
    </div>
  )
}
