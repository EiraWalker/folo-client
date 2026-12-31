import { Button } from "@follow/components/ui/button/index.js"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@follow/components/ui/form/index.jsx"
import { Input } from "@follow/components/ui/input/index.js"
import { LoadingCircle } from "@follow/components/ui/loading/index.jsx"
import { RootPortal } from "@follow/components/ui/portal/index.js"
import { ScrollArea } from "@follow/components/ui/scroll-area/index.js"
import { Switch } from "@follow/components/ui/switch/index.jsx"
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipTrigger,
} from "@follow/components/ui/tooltip/index.js"
import { FeedViewType, UserRole } from "@follow/constants"
import { useFeedByIdOrUrl } from "@follow/store/feed/hooks"
import type { FeedModel } from "@follow/store/feed/types"
import { useCategories, useSubscriptionByFeedId } from "@follow/store/subscription/hooks"
import { subscriptionSyncService } from "@follow/store/subscription/store"
import { whoami } from "@follow/store/user/getters"
import { useIsLoggedIn, useUserRole } from "@follow/store/user/hooks"
import { tracker } from "@follow/tracker"
import { cn } from "@follow/utils/utils"
import type { FeedAnalyticsModel, ParsedEntry } from "@follow-app/client-sdk"
import { zodResolver } from "@hookform/resolvers/zod"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { z } from "zod"

import { isSelfHosted, useIsPaymentEnabled } from "~/atoms/server-configs"
import { Autocomplete } from "~/components/ui/auto-completion"
import {
  useCurrentModal,
  useIsInModal,
  useModalUnsavedChanges,
} from "~/components/ui/modal/stacked/hooks"
import { getRouteParams } from "~/hooks/biz/useRouteParams"
import { useI18n } from "~/hooks/common"
import { useFormHasChanges } from "~/hooks/common/useFormHasChanges"
import { followApi } from "~/lib/api-client"
import { getFetchErrorMessage, isPaidRSSHubRouteError, toastFetchError } from "~/lib/error-parser"
import { InstanceSelect } from "~/modules/rsshub/InstanceSelect"
import { useSettingModal } from "~/modules/settings/modal/useSettingModal"
import { feed as feedQuery, useFeedQuery } from "~/queries/feed"

import { ViewSelectorRadioGroup } from "../shared/ViewSelectorRadioGroup"
import { FeedSummary } from "./FeedSummary"

const formSchema = z.object({
  view: z.string(),
  category: z.string().nullable().optional(),
  isPrivate: z.boolean().optional(),
  hideFromTimeline: z.boolean().optional(),
  title: z.string().optional(),
})
export type FeedFormDataValuesType = z.infer<typeof formSchema>

export const PaidBadge = () => {
  const { t } = useTranslation("settings")
  const settingModalPresent = useSettingModal()
  const isPaymentEnabled = useIsPaymentEnabled()

  const handleClick = useCallback(
    (e) => {
      e.preventDefault()
      settingModalPresent("plan")
    },
    [settingModalPresent],
  )

  if (!isPaymentEnabled) {
    return null
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <i className="i-mgc-power block text-accent" onClick={handleClick} />
      </TooltipTrigger>
      <TooltipPortal>
        <TooltipContent>{t("control.paid_badge.basic_or_higher")}</TooltipContent>
      </TooltipPortal>
    </Tooltip>
  )
}

/** The preview of a feed whose route is for paid plans only, such as Twitter */
const PaidRouteRequired = ({ error }: { error: Error }) => {
  const { t } = useTranslation("settings")
  const settingModalPresent = useSettingModal()
  const isPaymentEnabled = useIsPaymentEnabled()

  return (
    <div className="center grow flex-col gap-3 px-8 text-center">
      <i className="i-mgc-power size-7 text-accent" />
      <p>{getFetchErrorMessage(error)}</p>
      {isPaymentEnabled && (
        <>
          <p className="text-sm text-text-secondary">{t("control.paid_badge.basic_or_higher")}</p>
          <Button onClick={() => settingModalPresent("plan")}>
            {t("subscription.actions.upgrade")}
          </Button>
        </>
      )}
    </div>
  )
}

export const FeedForm: Component<{
  url?: string
  id?: string
  instanceId?: string
  defaultValues?: FeedFormDataValuesType

  onSuccess?: () => void
}> = ({ id: _id, defaultValues, url, instanceId: initialInstanceId, onSuccess }) => {
  const [instanceOverride, setInstanceOverride] = useState<string | null | undefined>(
    initialInstanceId,
  )
  const isRSSHubURL = isSelfHosted && !!url?.startsWith("rsshub://")
  const queryParams = {
    id: _id,
    url,
    instanceId: isRSSHubURL && !_id ? (instanceOverride ?? undefined) : undefined,
  }

  const feedQuery = useFeedQuery(queryParams)

  const id = feedQuery.data?.feed.id || _id
  const feedFromStore = useFeedByIdOrUrl({
    id,
    url,
  }) as FeedModel | undefined
  const preview = feedQuery.data?.feed as
    | (FeedModel & {
        rsshubProvider?: { id: string; baseUrl: string }
      })
    | undefined
  const selectInstance = isRSSHubURL || (isSelfHosted && !!preview?.url?.startsWith("rsshub://"))
  const feed = selectInstance ? preview : feedFromStore || preview
  const boundProvider = feedQuery.data?.subscription ? (preview?.rsshubInstanceId ?? null) : null
  const instanceId = instanceOverride === undefined ? boundProvider : instanceOverride
  const providerChanged = selectInstance && instanceId !== boundProvider

  const { t } = useTranslation()

  const isInModal = useIsInModal()
  const placeholderRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!feedQuery.isLoading) {
      tracker.subscribeModalOpened({
        feedId: id,
        feedUrl: feedQuery.data?.feed.url || url,
        isError: feedQuery.isError,
      })
    }
  }, [feedQuery.data?.feed.url, feedQuery.isError, feedQuery.isLoading, id, url])

  return (
    <div
      data-testid="feed-form-container"
      className={cn(
        "flex h-full max-h-[calc(100vh-300px)] flex-col",
        "mx-auto min-h-[420px] w-full max-w-[550px] lg:min-w-[550px]",
      )}
    >
      {selectInstance && (
        <InstanceSelect
          value={instanceId ?? undefined}
          onChange={(id) => setInstanceOverride(id ?? null)}
        />
      )}
      {preview?.rsshubProvider && isSelfHosted && (
        <p className="mb-2 text-xs text-text-secondary">
          {t("discover.local.preview_provider", { url: preview.rsshubProvider.baseUrl })}
        </p>
      )}
      {useMemo(() => {
        switch (true) {
          case !!feed: {
            return (
              <ScrollArea.ScrollArea
                flex
                rootClassName={cn(isInModal && "-mx-4 px-4 -mt-4", "h-[500px] grow")}
                viewportClassName="pt-4"
              >
                {/* // Workaround for the issue with the scroll area viewport setting the display to
                table // Learn more about the issue here: //
                https://github.com/radix-ui/primitives/issues/926
                https://github.com/radix-ui/primitives/issues/3129
                https://github.com/radix-ui/primitives/pull/3225 */}
                <div className="flex">
                  <div className="w-0 grow truncate">
                    <FeedInnerForm
                      {...{
                        defaultValues,
                        id,
                        url,
                        instanceId: providerChanged ? instanceId : undefined,

                        onSuccess,
                        isLoading: feedQuery.isLoading,
                        subscriptionData: feedQuery.data?.subscription,
                        entries: feedQuery.data?.entries,
                        feed,
                        analytics: feedQuery.data?.analytics,
                        placeholderRef,
                      }}
                    />
                  </div>
                </div>
              </ScrollArea.ScrollArea>
            )
          }
          case feedQuery.isLoading: {
            return (
              <div className="flex flex-1 items-center justify-center">
                <LoadingCircle size="large" />
              </div>
            )
          }
          case !isSelfHosted && isPaidRSSHubRouteError(feedQuery.error): {
            return <PaidRouteRequired error={feedQuery.error!} />
          }
          case !!feedQuery.error: {
            return (
              <div className="center grow flex-col gap-3">
                <i className="i-mgc-close-cute-re size-7 text-red" />
                <p>{t("feed_form.error_fetching_feed")}</p>
                {/* Why, such as an address that is not a feed */}
                <p className="cursor-text select-text break-all px-8 text-center text-sm text-text-secondary">
                  {getFetchErrorMessage(feedQuery.error)}
                </p>
              </div>
            )
          }
          default: {
            return (
              <div className="center h-full grow flex-col">
                <i className="i-mgc-question-cute-re mb-6 size-12 text-zinc-500" />
                <p>{t("feed_form.feed_not_found")}</p>
              </div>
            )
          }
        }
      }, [
        defaultValues,
        feed,
        feedQuery.data?.analytics,
        feedQuery.data?.entries,
        feedQuery.data?.subscription,
        feedQuery.error,
        feedQuery.isLoading,
        id,
        instanceId,
        providerChanged,
        isInModal,
        onSuccess,
        t,
        url,
      ])}
      <div ref={placeholderRef} />
    </div>
  )
}

// The All view lists every view, but a feed can't be followed into it
const getDefaultFollowView = () => {
  const { view } = getRouteParams()
  return view === FeedViewType.All ? FeedViewType.Articles : view
}

const FeedInnerForm = ({
  defaultValues,
  id,
  url,
  instanceId,

  onSuccess,
  subscriptionData,
  feed,
  entries,
  analytics,

  placeholderRef,
  isLoading,
}: {
  defaultValues?: z.infer<typeof formSchema>
  id?: string
  url?: string
  instanceId?: string | null

  onSuccess?: () => void
  subscriptionData?: {
    view?: number
    category?: string | null
    isPrivate?: boolean
    title?: string | null
    hideFromTimeline?: boolean | null
  }
  feed: FeedModel
  entries?: ParsedEntry[]
  analytics?: FeedAnalyticsModel

  placeholderRef: React.RefObject<HTMLDivElement | null>
  isLoading: boolean
}) => {
  const subscription = useSubscriptionByFeedId(id || "") || subscriptionData
  const isSubscribed = !!subscription

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: defaultValues || {
      view: getDefaultFollowView().toString(),
    },
  })

  const { setClickOutSideToDismiss, dismiss } = useCurrentModal()
  const queryClient = useQueryClient()

  const hasFormChanges = useFormHasChanges(form)
  const hasUnsavedChanges = hasFormChanges || instanceId !== undefined
  useEffect(() => {
    setClickOutSideToDismiss(!hasUnsavedChanges)
  }, [hasUnsavedChanges, setClickOutSideToDismiss])
  useModalUnsavedChanges(hasUnsavedChanges)

  useEffect(() => {
    if (!subscription) return
    // The form starts from the followed settings, so only real edits count as unsaved changes.
    // Fields the user already changed keep the user's value.
    form.reset(
      {
        ...form.formState.defaultValues,
        view: `${subscription.view}`,
        ...(subscription.category ? { category: subscription.category } : {}),
        ...(typeof subscription.isPrivate === "boolean"
          ? { isPrivate: subscription.isPrivate }
          : {}),
        ...(typeof subscription.hideFromTimeline === "boolean"
          ? { hideFromTimeline: subscription.hideFromTimeline }
          : {}),
        ...(subscription.title ? { title: subscription.title } : {}),
      },
      { keepDirtyValues: true },
    )
  }, [form, subscription])

  useEffect(() => {
    if (typeof analytics?.view === "number" && !subscription && !defaultValues?.view) {
      // The suggested view is a starting value, not a change of the user's
      form.reset(
        { ...form.formState.defaultValues, view: `${analytics.view}` },
        { keepDirtyValues: true },
      )
    }
  }, [analytics, defaultValues?.view, form, subscription])

  const followMutation = useMutation({
    // Whether the form edits the subscription is decided when it is sent: a follow stores the
    // subscription before the request settles, so by then the form reads as followed
    mutationFn: async ({ isEdit, ...values }: z.infer<typeof formSchema> & { isEdit: boolean }) => {
      const userId = whoami()?.id || ""
      const body = {
        url: feed.url,
        view: Number.parseInt(values.view),
        // A name of only spaces would make a folder without a name
        category: values.category?.trim() || null,
        isPrivate: values.isPrivate || false,
        hideFromTimeline: values.hideFromTimeline,
        title: values.title,
        feedId: feed.id,
        userId,
        type: "feed",
        listId: undefined,
      } as const

      if (isEdit) {
        return subscriptionSyncService.edit(body, isSelfHosted ? instanceId : undefined)
      } else {
        return subscriptionSyncService.subscribe({
          ...body,
          ...(isSelfHosted && instanceId ? { instanceId } : {}),
        })
      }
    },
    onSuccess: (_data, { isEdit }) => {
      const feedId = feed.id
      if (feedId) {
        feedQuery.byId({ id: feedId }).invalidate()
      }
      if (isSelfHosted && url) {
        void feedQuery.byId({ url }).invalidate({ keyExtractor: (key) => key.slice(0, 3) })
      }
      if (isSelfHosted) void queryClient.invalidateQueries({ queryKey: ["local-categories"] })
      toast(isEdit ? t("feed_form.updated") : t("feed_form.followed"), {
        duration: 1000,
      })

      onSuccess?.()
    },
    onError(err) {
      toastFetchError(err)
    },
  })
  // A form sent to follow keeps saying so until it closes
  const isEditing =
    (followMutation.isPending || followMutation.isSuccess) && followMutation.variables
      ? followMutation.variables.isEdit
      : isSubscribed

  function onSubmit(values: z.infer<typeof formSchema>) {
    followMutation.mutate({ ...values, isEdit: isSubscribed })
  }

  const t = useI18n()

  const isLoggedIn = useIsLoggedIn()

  const categories = useCategories()
  const localCategories = useQuery({
    queryKey: ["local-categories"],
    queryFn: async () => (await followApi.categories.get()).data,
    enabled: isSelfHosted && isLoggedIn,
    staleTime: 0,
  })

  const suggestions = useMemo(
    () =>
      [...new Set([...(categories ?? []), ...(localCategories.data ?? [])])]
        .map((name) => ({ name, value: name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [categories, localCategories.data],
  )

  const fillDefaultTitle = useCallback(() => {
    form.setValue("title", feed.title || "")
  }, [feed.title, form])

  const role = useUserRole()
  const isPaymentEnabled = useIsPaymentEnabled()
  const disabledForRole = role === UserRole.Free && isPaymentEnabled

  return (
    <div className="flex flex-1 flex-col gap-y-4">
      <FeedSummary
        isLoading={isLoading}
        feed={feed}
        analytics={analytics}
        showAnalytics={!isSelfHosted}
      />
      <Form {...form}>
        <form
          id="feed-form"
          data-testid="feed-form"
          onSubmit={form.handleSubmit(onSubmit)}
          className="flex flex-1 flex-col gap-y-4 px-1"
        >
          {isSelfHosted && !!entries?.length && (
            <section
              data-testid="feed-form-preview-entries"
              className="rounded-lg border border-fill-secondary p-3"
            >
              <h3 className="text-sm font-medium">{t("discover.local.latest_entries")}</h3>
              <ul className="mt-1 list-inside list-disc space-y-1 text-sm text-text-secondary">
                {entries.map((entry) => (
                  <li key={entry.id} className="truncate">
                    {entry.title || entry.url}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <FormField
            control={form.control}
            name="title"
            render={({ field }) => (
              <FormItem>
                <div>
                  <FormLabel>{t("feed_form.title")}</FormLabel>
                  <FormDescription>{t("feed_form.title_description")}</FormDescription>
                </div>
                <FormControl>
                  <div className="flex gap-2">
                    <Input
                      data-testid="feed-form-title-input"
                      placeholder={feed.title || undefined}
                      {...field}
                      value={field.value ?? ""}
                    />
                    <Button
                      buttonClassName="shrink-0"
                      type="button"
                      variant="outline"
                      onClick={fillDefaultTitle}
                      disabled={field.value === feed.title}
                    >
                      {t("feed_form.fill_default")}
                    </Button>
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="category"
            render={({ field }) => (
              <FormItem>
                <div>
                  <FormLabel>{t("feed_form.category")}</FormLabel>
                  <FormDescription>{t("feed_form.category_description")}</FormDescription>
                </div>
                <FormControl>
                  <div>
                    <Autocomplete
                      aria-label={t("feed_form.select_category")}
                      data-testid="feed-form-category-input"
                      maxHeight={window.innerHeight < 600 ? 120 : 240}
                      suggestions={suggestions}
                      {...(field as any)}
                      value={field.value ?? ""}
                      onSuggestionSelected={(suggestion) => {
                        if (suggestion) {
                          field.onChange(suggestion.value)
                        }
                      }}
                    />
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="isPrivate"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <div>
                    <FormLabel className="flex items-center gap-1">
                      <span>{t("feed_form.private_follow")}</span>
                      <PaidBadge />
                    </FormLabel>
                    <FormDescription>{t("feed_form.private_follow_description")}</FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      className="shrink-0"
                      // Off until the form knows the followed setting, so the switch stays controlled
                      checked={field.value ?? false}
                      onCheckedChange={field.onChange}
                      disabled={disabledForRole}
                    />
                  </FormControl>
                </div>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="hideFromTimeline"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <div>
                    <FormLabel className="flex items-center gap-1">
                      <span>{t("feed_form.hide_from_timeline")}</span>
                      <PaidBadge />
                    </FormLabel>
                    <FormDescription>
                      {t("feed_form.hide_from_timeline_description")}
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      className="shrink-0"
                      checked={field.value ?? false}
                      onCheckedChange={field.onChange}
                      disabled={disabledForRole}
                    />
                  </FormControl>
                </div>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="view"
            render={() => (
              <FormItem className="mb-4">
                <FormLabel>{t("feed_form.view")}</FormLabel>

                <ViewSelectorRadioGroup
                  {...form.register("view")}
                  entries={entries}
                  feed={feed}
                  view={Number(form.getValues("view"))}
                />
                <FormMessage />
              </FormItem>
            )}
          />
        </form>
      </Form>
      <RootPortal to={placeholderRef.current}>
        <div className="flex items-center justify-end gap-4 pt-2">
          {isEditing && (
            <Button
              disabled={!isLoggedIn}
              data-testid="feed-form-cancel"
              type="button"
              variant="ghost"
              onClick={() => {
                dismiss()
              }}
            >
              {t.common("words.cancel")}
            </Button>
          )}
          <Button
            disabled={!isLoggedIn}
            data-testid="feed-form-submit"
            form="feed-form"
            type="submit"
            isLoading={followMutation.isPending}
          >
            {isEditing ? t("feed_form.update") : t("feed_form.follow")}
          </Button>
        </div>
      </RootPortal>
    </div>
  )
}
