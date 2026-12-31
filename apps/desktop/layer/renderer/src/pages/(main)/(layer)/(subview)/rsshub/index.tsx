import { Logo } from "@follow/components/icons/logo.jsx"
import { Button } from "@follow/components/ui/button/index.js"
import { RSSHubLogo } from "@follow/components/ui/platform-icon/icons.js"
import { whoami } from "@follow/store/user/getters"
import { cn } from "@follow/utils/utils"
import type { RSSHubListItem } from "@follow-app/client-sdk"
import { useMutation } from "@tanstack/react-query"
import { memo, useCallback, useEffect } from "react"
import { useTranslation } from "react-i18next"

import { isSelfHosted, useLocalCapabilities } from "~/atoms/server-configs"
import { ErrorTooltip } from "~/components/common/ErrorTooltip"
import { HeaderActionButton, HeaderActionGroup } from "~/components/ui/button/HeaderActionButton"
import { useModalStack } from "~/components/ui/modal/stacked/hooks"
import { useAuthQuery } from "~/hooks/common"
import { useRequireLogin } from "~/hooks/common/useRequireLogin"
import { followClient } from "~/lib/api-client"
import { getFetchErrorMessage } from "~/lib/error-parser"
import { useSetSubViewRightView, useSubViewTitle } from "~/modules/app-layout/subview/hooks"
import { useTOTPModalWrapper } from "~/modules/profile/hooks"
import { AddModalContent } from "~/modules/rsshub/add-modal-content"
import { ConfirmDeleteModalContent } from "~/modules/rsshub/delete-modal-content"
import { SetModalContent } from "~/modules/rsshub/set-modal-content"
import { UserAvatar } from "~/modules/user/UserAvatar"
import { Queries } from "~/queries"
import type { LocalRSSHubInstance } from "~/queries/rsshub"
import { useSetRSSHubMutation } from "~/queries/rsshub"

export function Component() {
  const { t } = useTranslation("settings")
  const { present } = useModalStack()

  const { ensureLogin } = useRequireLogin()
  const capabilities = useLocalCapabilities()
  const enabled = !isSelfHosted || capabilities?.rsshubInstances !== false
  useSubViewTitle("words.rsshub")
  const setRightView = useSetSubViewRightView()
  const handleAddInstance = useCallback(() => {
    if (isSelfHosted && (!enabled || !ensureLogin())) return
    present({
      title: t("rsshub.add_new_instance"),
      content: ({ dismiss }) => <AddModalContent dismiss={dismiss} />,
    })
  }, [enabled, ensureLogin, present, t])
  useEffect(() => {
    if (!enabled) return
    setRightView(
      <HeaderActionGroup>
        <HeaderActionButton variant="accent" icon="i-mingcute-add-line" onClick={handleAddInstance}>
          {t("rsshub.add_new_instance")}
        </HeaderActionButton>
      </HeaderActionGroup>,
    )
    return () => {
      setRightView(null)
    }
  }, [enabled, setRightView, handleAddInstance, t])
  const list = useAuthQuery(Queries.rsshub.list(), { enabled, meta: { persist: !isSelfHosted } })

  return (
    <div className="flex size-full flex-col px-6 py-8">
      {/* Simple Header */}
      <div className="mx-auto mb-8 max-w-6xl text-center">
        <div className="mb-4 flex justify-center">
          <RSSHubLogo className="size-16" />
        </div>
        <h1 className="mb-4 text-3xl font-bold text-text">{t("words.rsshub", { ns: "common" })}</h1>
        <p className="mx-auto max-w-2xl text-sm leading-relaxed text-text-secondary">
          {t(isSelfHosted ? "rsshub.local.description" : "rsshub.description")}
        </p>
      </div>

      <div className="mx-auto w-full max-w-6xl">
        {/* Add Instance Section */}
        {enabled && (
          <div className="mb-8 flex justify-center">
            <Button onClick={handleAddInstance}>
              <i className="i-mgc-add-cute-re mr-2 size-4" />
              <span>{t("rsshub.add_new_instance")}</span>
            </Button>
          </div>
        )}

        {/* Instances Section */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold text-text">
              {t(isSelfHosted ? "rsshub.local.manage" : "rsshub.public_instances")}
            </h2>
          </div>
          {!enabled ? (
            <p role="status">{t("rsshub.local.unavailable")}</p>
          ) : isSelfHosted && list.error ? (
            <p role="alert">{getFetchErrorMessage(list.error)}</p>
          ) : isSelfHosted && !list.isLoading && !list.data?.length ? (
            <p>{t("rsshub.local.empty")}</p>
          ) : (
            <List data={list.data} />
          )}
        </div>
      </div>
    </div>
  )
}

type InstanceItem = LocalRSSHubInstance | { id: string; isOfficial: true }

const InstanceCard = memo(({ item }: { item: InstanceItem }) => {
  const { t } = useTranslation("settings")
  const me = whoami()
  const status = useAuthQuery(Queries.rsshub.status())
  const setRSSHubMutation = useSetRSSHubMutation()
  const presetTOTPModal = useTOTPModalWrapper(setRSSHubMutation.mutateAsync)
  const { present } = useModalStack()

  const isOfficial = "isOfficial" in item && item.isOfficial
  const instance = isOfficial ? ({} as Partial<LocalRSSHubInstance>) : (item as LocalRSSHubInstance)

  const chosenInstanceId = status?.data?.usage?.rsshubId
  // The built-in instance always fetches first; the instance the user chose is a fallback for
  // feeds it cannot fetch, so it does not replace the built-in one
  const fallbackIds = status.data?.fallbackIds ?? []
  const fallbackIndex = instance.id ? fallbackIds.indexOf(instance.id) : -1
  const isInUse = isSelfHosted ? !!instance.id && chosenInstanceId === instance.id : isOfficial
  const isFallback = isSelfHosted
    ? fallbackIndex >= 0
    : !isOfficial && chosenInstanceId === instance.id
  const isOwner = !isOfficial && !instance.managed && instance.ownerUserId === me?.id
  const moveFallback = (offset: -1 | 1) => {
    const neighbor = fallbackIndex + offset
    if (!chosenInstanceId || fallbackIndex < 0 || neighbor < 0 || neighbor >= fallbackIds.length)
      return
    const order = [...fallbackIds]
    ;[order[fallbackIndex], order[neighbor]] = [order[neighbor]!, order[fallbackIndex]!]
    setRSSHubMutation.mutate({ id: chosenInstanceId, fallbackIds: order })
  }
  const hasError = !isOfficial && !!instance.errorMessage

  const headerIcon = isSelfHosted ? (
    <RSSHubLogo className="size-8 shrink-0" />
  ) : isOfficial ? (
    <Logo className="size-8" />
  ) : (
    <UserAvatar
      userId={instance.ownerUserId}
      className="h-auto justify-start p-0"
      avatarClassName="size-8"
    />
  )

  const title = isSelfHosted
    ? instance.managed
      ? t("rsshub.local.server_with_url", { url: instance.baseUrl })
      : instance.baseUrl
    : isOfficial
      ? t("rsshub.official.title")
      : ""
  const description = isSelfHosted
    ? t(instance.hasAccessKey ? "rsshub.local.has_key" : "rsshub.local.no_key")
    : isOfficial
      ? t("rsshub.official.description")
      : instance.description

  const usersStat = isOfficial ? "*" : instance.userCount || 0
  const limitStat = isOfficial
    ? t("rsshub.table.unlimited")
    : instance.userLimit == null
      ? t("rsshub.table.unlimited")
      : instance.userLimit > 1
        ? instance.userLimit
        : t("rsshub.table.private")

  const tags = (
    <>
      {isOfficial && (
        <span className="rounded bg-accent/10 px-1.5 py-0.5 text-xs text-accent">
          {t("rsshub.table.official")}
        </span>
      )}
      {isInUse && (
        <span className="rounded bg-green/10 px-1.5 py-0.5 text-xs text-green">
          {t(isSelfHosted ? "rsshub.local.primary" : "rsshub.table.inuse")}
        </span>
      )}
      {isFallback && (
        <span className="rounded bg-blue/10 px-1.5 py-0.5 text-xs text-blue">
          {isSelfHosted
            ? t("rsshub.local.fallback_position", { position: fallbackIndex + 1 })
            : t("rsshub.table.fallback")}
        </span>
      )}
      {isOwner && (
        <span className="rounded bg-purple/10 px-1.5 py-0.5 text-xs text-purple">
          {t("rsshub.table.yours")}
        </span>
      )}
      {hasError && (
        <span className="rounded bg-red/10 px-1.5 py-0.5 text-xs text-red">
          {t("rsshub.table.error")}
        </span>
      )}
    </>
  )

  const containerClassName = cn(
    "border-fill-secondary relative rounded-lg border p-4",
    isOfficial ? "bg-fill-vibrant-quaternary" : "bg-fill-vibrant-quinary",
    (isInUse || isFallback) && "ring-accent/20 ring-2",
    hasError && "border-red/30 bg-red/5",
  )

  const instanceUserCountExceptOwner = isOfficial
    ? 0
    : instance.userCount
      ? instance.userCount - (instance.ownerUserId === me?.id ? 1 : 0)
      : 0

  return (
    <div className={containerClassName} data-testid="rsshub-instance-card">
      <div className="mb-3 flex items-start justify-between">
        <div className="flex items-center gap-2">
          {headerIcon}
          <div>
            <h3 className={cn("text-sm font-semibold text-text", isSelfHosted && "break-all")}>
              {title}
            </h3>
            <div className="flex items-center gap-1">{tags}</div>
          </div>
        </div>
      </div>

      <p className="mb-3 line-clamp-1 text-xs text-text-secondary">{description}</p>

      {!isSelfHosted && (
        <div className="flex items-center justify-between text-xs">
          <div className="flex gap-4">
            <div>
              <span className="text-text-secondary">{t("rsshub.table.users_label")}</span>{" "}
              <span className="text-text">{String(usersStat)}</span>
            </div>
            <div>
              <span className="text-text-secondary">{t("rsshub.table.limit_label")}</span>{" "}
              <span className="text-text">{String(limitStat)}</span>
            </div>
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {!isOfficial && isOwner && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  present({
                    title: t("rsshub.table.edit"),
                    content: ({ dismiss }) => (
                      <AddModalContent dismiss={dismiss} instance={instance as RSSHubListItem} />
                    ),
                  })
                }
              >
                {t("rsshub.table.edit")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!!instanceUserCountExceptOwner}
                onClick={() =>
                  present({
                    title: t("rsshub.table.delete.label"),
                    content: ({ dismiss }) => (
                      <ConfirmDeleteModalContent dismiss={dismiss} id={instance.id!} />
                    ),
                  })
                }
              >
                {t("rsshub.table.delete.label")}
              </Button>
            </>
          )}
        </div>
        <div className="flex items-center">
          {isSelfHosted && instance.id ? (
            <div className="flex flex-wrap items-center gap-1">
              {!isInUse && (
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="rsshub-set-default"
                  disabled={!chosenInstanceId || setRSSHubMutation.isPending}
                  onClick={() => setRSSHubMutation.mutate({ id: instance.id! })}
                >
                  {t("rsshub.local.set_default")}
                </Button>
              )}
              {isFallback && fallbackIds.length > 1 && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={t("rsshub.local.move_up")}
                    title={t("rsshub.local.move_up")}
                    disabled={fallbackIndex === 0 || setRSSHubMutation.isPending}
                    onClick={() => moveFallback(-1)}
                  >
                    ↑
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={t("rsshub.local.move_down")}
                    title={t("rsshub.local.move_down")}
                    disabled={
                      fallbackIndex === fallbackIds.length - 1 || setRSSHubMutation.isPending
                    }
                    onClick={() => moveFallback(1)}
                  >
                    ↓
                  </Button>
                </>
              )}
              <InstanceCheck id={instance.id} />
            </div>
          ) : isOfficial ? (
            <div>
              {chosenInstanceId ? (
                // Stops using the chosen instance as a fallback
                <Button size="sm" onClick={() => presetTOTPModal({ id: null })}>
                  {t("rsshub.table.use_only")}
                </Button>
              ) : (
                <Button disabled size="sm">
                  {t("rsshub.table.inuse")}
                </Button>
              )}
            </div>
          ) : (
            <SelectInstanceButton instance={instance as RSSHubListItem} />
          )}
        </div>
      </div>
    </div>
  )
})

function List({ data }: { data?: LocalRSSHubInstance[] }) {
  const status = useAuthQuery(Queries.rsshub.status())

  const sortedData: InstanceItem[] = isSelfHosted
    ? (data ?? [])
    : [
        // Official instance first
        {
          id: "official",
          isOfficial: true,
        },
        // Then user instances
        ...(data?.toSorted((a, b) => {
          // in use first
          if (status?.data?.usage?.rsshubId === a.id) {
            return -1
          }
          if (status?.data?.usage?.rsshubId === b.id) {
            return 1
          }

          if (a.errorMessage && !b.errorMessage) {
            return 1
          }
          if (!a.errorMessage && b.errorMessage) {
            return -1
          }

          const loadA = Math.min((a.userCount ?? 0) / (a.userLimit ?? Infinity), 1)
          const loadB = Math.min((b.userCount ?? 0) / (b.userLimit ?? Infinity), 1)

          // full load last
          if (loadA === 1 && loadB === 1) {
            return 0
          }
          if (loadA === 1) {
            return 1
          }
          if (loadB === 1) {
            return -1
          }

          return loadA - loadB
        }) || []),
      ]

  return (
    <div className="grid gap-3 sm:grid-cols-1 lg:grid-cols-2 xl:grid-cols-3">
      {sortedData.map((item) => (
        <InstanceCard key={item.id} item={item} />
      ))}
    </div>
  )
}

function SelectInstanceButton({ instance }: { instance: RSSHubListItem }) {
  const { t } = useTranslation("settings")
  const { present } = useModalStack()
  const status = useAuthQuery(Queries.rsshub.status())

  const isNotAvailable = !!instance.errorMessage
  const limitReached =
    instance.userCount && instance.userLimit ? instance.userCount >= instance.userLimit : false

  return (
    <ErrorTooltip errorAt={instance.errorAt} errorMessage={instance.errorMessage} showWhenError>
      <Button
        buttonClassName="shrink-0"
        disabled={isNotAvailable || limitReached}
        variant={status?.data?.usage?.rsshubId === instance.id ? "outline" : "primary"}
        onClick={() => {
          present({
            title: t("rsshub.useModal.title"),
            content: ({ dismiss }) => <SetModalContent dismiss={dismiss} instance={instance} />,
          })
        }}
      >
        {t(
          status?.data?.usage?.rsshubId === instance.id
            ? "rsshub.table.fallback"
            : isNotAvailable
              ? "rsshub.table.unavailable"
              : limitReached
                ? "rsshub.table.limit_reached"
                : "rsshub.table.use_as_fallback",
        )}
      </Button>
    </ErrorTooltip>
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
        size="sm"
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
