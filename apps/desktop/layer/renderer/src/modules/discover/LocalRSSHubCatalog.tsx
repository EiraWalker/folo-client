import { Button } from "@follow/components/ui/button/index.js"
import { Input } from "@follow/components/ui/input/index.js"
import { LoadingCircle } from "@follow/components/ui/loading/index.js"
import { RSSHubCategories } from "@follow/constants"
import { useIsLoggedIn } from "@follow/store/user/hooks"
import type { RSSHubNamespace } from "@follow-app/client-sdk"
import { useDeferredValue, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router"

import { useLocalCapabilities } from "~/atoms/server-configs"
import { useModalStack } from "~/components/ui/modal/stacked/hooks"
import { useAuthQuery } from "~/hooks/common"
import { useRequireLogin } from "~/hooks/common/useRequireLogin"
import { getFetchErrorMessage } from "~/lib/error-parser"
import { InstanceSelect } from "~/modules/rsshub/InstanceSelect"
import { discover } from "~/queries/discover"

import { DiscoverFeedForm } from "./DiscoverFeedForm"

const pageSize = 40

export function LocalRSSHubCatalog() {
  const { t } = useTranslation("app")
  const [searchParams] = useSearchParams()
  const [keyword, setKeyword] = useState("")
  const [category, setCategory] = useState(() => searchParams.get("category") ?? "")
  const [instanceId, setInstanceId] = useState<string>()
  const deferredKeyword = useDeferredValue(keyword.trim())
  const capability = useLocalCapabilities()
  const isLoggedIn = useIsLoggedIn()
  const { ensureLogin } = useRequireLogin()
  const searchId = useId()
  const categoryId = useId()
  const catalog = useAuthQuery(
    discover.localCatalog({
      keyword: deferredKeyword,
      category: category || undefined,
      instanceId,
    }),
    { enabled: isLoggedIn && capability?.rsshubCatalog !== false },
  )

  if (capability?.rsshubCatalog === false) return null

  return (
    <section
      data-testid="rsshub-catalog"
      className="mx-auto w-full max-w-2xl rounded-2xl border border-fill-secondary bg-background/70 p-4 shadow-sm"
    >
      <h2 className="mb-4 text-xl font-semibold">{t("discover.local.catalog")}</h2>
      {!isLoggedIn ? (
        <Button variant="outline" onClick={ensureLogin}>
          {t("words.login")}
        </Button>
      ) : (
        <>
          {capability?.rsshubInstances !== false && (
            <InstanceSelect value={instanceId} onChange={setInstanceId} />
          )}
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
            <label htmlFor={searchId} className="flex flex-col gap-1 text-sm font-medium">
              {t("discover.local.search_routes")}
              <Input
                id={searchId}
                data-testid="rsshub-catalog-search"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </label>
            <label htmlFor={categoryId} className="flex flex-col gap-1 text-sm font-medium">
              {t("words.categories")}
              <select
                id={categoryId}
                className="rounded-md border border-fill-secondary bg-background p-2"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                <option value="">{t("words.all", { ns: "common" })}</option>
                {RSSHubCategories.filter((item) => item !== "all").map((item) => (
                  <option key={item} value={item}>
                    {t(`discover.category.${item}`, { ns: "common" })}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {catalog.isLoading ? (
            <LoadingCircle size="large" />
          ) : catalog.error ? (
            <div className="flex items-center justify-between gap-3">
              <p role="alert" className="text-sm text-red">
                {getFetchErrorMessage(catalog.error)}
              </p>
              <Button variant="outline" onClick={() => void catalog.refetch()}>
                {t("feed_form.retry")}
              </Button>
            </div>
          ) : (
            catalog.data && (
              <CatalogResults
                key={JSON.stringify([deferredKeyword, category, instanceId])}
                namespaces={catalog.data}
                instanceId={instanceId}
              />
            )
          )}
        </>
      )}
    </section>
  )
}

function CatalogResults({
  namespaces,
  instanceId,
}: {
  namespaces: Record<string, RSSHubNamespace>
  instanceId?: string
}) {
  const { t } = useTranslation("app")
  const { present } = useModalStack()
  const [limit, setLimit] = useState(pageSize)
  const routes = Object.entries(namespaces)
    .sort(([, a], [, b]) => a.name.localeCompare(b.name))
    .flatMap(([prefix, namespace]) =>
      Object.entries(namespace.routes ?? {}).map(([key, route]) => ({
        key,
        prefix,
        namespace,
        route,
      })),
    )

  if (!routes.length)
    return <p className="py-5 text-sm text-text-secondary">{t("search.empty.no_results")}</p>

  return (
    <>
      <ul className="divide-y divide-fill-secondary">
        {routes.slice(0, limit).map(({ key, prefix, namespace, route }) => (
          <li key={`${prefix}:${key}`}>
            <button
              type="button"
              data-testid="rsshub-catalog-route"
              className="w-full rounded-md px-2 py-2 text-left hover:bg-fill-secondary"
              onClick={() =>
                present({
                  title: `${namespace.name} · ${route.name}`,
                  content: () => (
                    <DiscoverFeedForm route={route} routePrefix={prefix} instanceId={instanceId} />
                  ),
                })
              }
            >
              <span className="block break-words text-sm font-medium">
                {namespace.name} · {route.name}
              </span>
              <code className="block break-all text-xs text-text-secondary">{`rsshub://${prefix}${route.path}`}</code>
            </button>
          </li>
        ))}
      </ul>
      {routes.length > limit && (
        <Button
          variant="outline"
          buttonClassName="mt-4"
          onClick={() => setLimit((previous) => previous + pageSize)}
        >
          {t("discover.local.more_routes")}
        </Button>
      )}
    </>
  )
}
