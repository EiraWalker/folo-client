import { Button } from "@follow/components/ui/button/index.js"
import { LoadingCircle } from "@follow/components/ui/loading/index.js"
import { RSSHubLogo } from "@follow/components/ui/platform-icon/icons.js"
import { useMutation } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"

import { useLocalCapabilities } from "~/atoms/server-configs"
import { useModalStack } from "~/components/ui/modal/stacked/hooks"
import { useAuthQuery } from "~/hooks/common"
import { useRequireLogin } from "~/hooks/common/useRequireLogin"
import { followClient } from "~/lib/api-client"
import { getFetchErrorMessage } from "~/lib/error-parser"
import { useSubViewTitle } from "~/modules/app-layout/subview/hooks"
import { rsshub, useSetRSSHubMutation } from "~/queries/rsshub"

import { AddModalContent } from "./add-modal-content"
import { ConfirmDeleteModalContent } from "./delete-modal-content"

export function LocalInstances() {
  const { t } = useTranslation("settings")
  const { present } = useModalStack()
  const { ensureLogin } = useRequireLogin()
  const capabilities = useLocalCapabilities()
  const enabled = capabilities?.rsshubInstances !== false
  const list = useAuthQuery(rsshub.list(), { enabled })
  const status = useAuthQuery(rsshub.status(), { enabled })
  const setDefault = useSetRSSHubMutation()
  useSubViewTitle("words.rsshub")

  const defaultId = status.data?.usage?.rsshubId ?? (status.data?.configured ? "server" : undefined)
  const error = list.error || status.error

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-6">
      <div className="flex items-center gap-3">
        <RSSHubLogo className="size-9 shrink-0" />
        <div>
          <h1 className="text-2xl font-semibold">{t("rsshub.local.manage")}</h1>
          <p className="mt-1 text-sm text-text-secondary">{t("rsshub.local.description")}</p>
        </div>
      </div>
      {!enabled ? (
        <p role="status">{t("rsshub.local.unavailable")}</p>
      ) : (
        <>
          <div>
            <Button
              onClick={() => {
                if (!ensureLogin()) return
                present({
                  title: t("rsshub.add_new_instance"),
                  content: ({ dismiss }) => <AddModalContent dismiss={dismiss} />,
                })
              }}
            >
              {t("rsshub.add_new_instance")}
            </Button>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-red">
              {getFetchErrorMessage(error)}
            </p>
          ) : list.isLoading || status.isLoading ? (
            <LoadingCircle size="large" />
          ) : !list.data?.length ? (
            <p className="text-sm text-text-secondary">{t("rsshub.local.empty")}</p>
          ) : (
            <ul className="grid gap-3">
              {list.data.map((instance) => (
                <li key={instance.id} className="rounded-lg border border-fill-secondary p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="break-all font-medium">
                      {instance.managed
                        ? t("rsshub.local.server_with_url", { url: instance.baseUrl })
                        : instance.baseUrl}
                    </p>
                    {instance.id === defaultId && (
                      <span className="rounded bg-accent/10 px-2 py-1 text-xs text-accent">
                        {t("rsshub.local.default")}
                      </span>
                    )}
                  </div>
                  <p className="my-2 text-sm text-text-secondary">
                    {t(instance.hasAccessKey ? "rsshub.local.has_key" : "rsshub.local.no_key")}
                  </p>
                  {instance.errorMessage && (
                    <p role="alert" className="text-sm text-red">
                      {instance.errorMessage}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {instance.id !== defaultId && (
                      <Button
                        data-testid="rsshub-set-default"
                        variant="outline"
                        disabled={setDefault.isPending}
                        onClick={() =>
                          setDefault.mutate({ id: instance.managed ? null : instance.id })
                        }
                      >
                        {t("rsshub.local.set_default")}
                      </Button>
                    )}
                    <InstanceCheck id={instance.id} />
                    {!instance.managed && (
                      <>
                        <Button
                          variant="outline"
                          onClick={() =>
                            present({
                              title: t("rsshub.table.edit"),
                              content: ({ dismiss }) => (
                                <AddModalContent dismiss={dismiss} instance={instance} />
                              ),
                            })
                          }
                        >
                          {t("rsshub.table.edit")}
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() =>
                            present({
                              title: t("rsshub.table.delete.label"),
                              content: ({ dismiss }) => (
                                <ConfirmDeleteModalContent dismiss={dismiss} id={instance.id} />
                              ),
                            })
                          }
                        >
                          {t("rsshub.table.delete.label")}
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

function InstanceCheck({ id }: { id: string }) {
  const { t } = useTranslation("settings")
  const check = useMutation({
    mutationFn: () =>
      followClient.request<{ data: { reachable: boolean } }>("/rsshub/check", {
        query: { id },
      }),
  })

  return (
    <div className="flex items-center gap-2">
      <Button
        data-testid="rsshub-test-instance"
        variant="outline"
        isLoading={check.isPending}
        onClick={() => check.mutate()}
      >
        {t("foloscale.check")}
      </Button>
      {check.data?.data.reachable && (
        <span role="status" className="text-sm text-green">
          {t("rsshub.local.reachable")}
        </span>
      )}
      {check.error && (
        <span role="alert" className="text-sm text-red">
          {getFetchErrorMessage(check.error)}
        </span>
      )}
    </div>
  )
}
