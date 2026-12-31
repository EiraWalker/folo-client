import { feedSyncServices } from "@follow/store/feed/store"
import { tracker } from "@follow/tracker"
import { formatXml } from "@follow/utils/utils"
import { useMutation } from "@tanstack/react-query"
import { useRef } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { isSelfHosted } from "~/atoms/server-configs"
import { ROUTE_FEED_IN_FOLDER, ROUTE_FEED_PENDING } from "~/constants"
import { useAuthQuery } from "~/hooks/common"
import { followClient } from "~/lib/api-client"
import { defineQuery } from "~/lib/defineQuery"
import { toastFetchError } from "~/lib/error-parser"

type FeedQueryParams = { id?: string; url?: string; instanceId?: string }

export const feed = {
  byId: ({ id, url, instanceId }: FeedQueryParams) =>
    defineQuery(
      ["feed", id, url, instanceId],
      async () =>
        feedSyncServices.fetchFeedById({
          id,
          url,
          instanceId,
        }),
      {
        rootKey: ["feed"],
      },
    ),
  claimMessage: ({ feedId }: { feedId: string }) =>
    defineQuery(["feed", "claimMessage", feedId], async () =>
      followClient.api.feeds.claim.message({ feedId }).then((res) => {
        res.data.json = JSON.stringify(JSON.parse(res.data.json), null, 2)
        const $document = new DOMParser().parseFromString(res.data.xml, "text/xml")
        res.data.xml = formatXml(new XMLSerializer().serializeToString($document))
        return res
      }),
    ),
  claimedList: () =>
    defineQuery(["feed", "claimedList"], async () => {
      const res = await followClient.api.feeds.claim.list()
      return res.data
    }),
}

export const useFeedQuery = ({ id, url, instanceId }: FeedQueryParams) =>
  useAuthQuery(
    feed.byId({
      id,
      url,
      instanceId,
    }),
    {
      enabled:
        (!!id || !!url) && id !== ROUTE_FEED_PENDING && !id?.startsWith(ROUTE_FEED_IN_FOLDER),
      ...(isSelfHosted && !id && { staleTime: 0, retry: false }),
    },
  )

export const useClaimFeedMutation = (feedId: string) =>
  useMutation({
    mutationKey: ["claimFeed", feedId],
    mutationFn: () => feedSyncServices.claimFeed(feedId),

    async onError(err) {
      toastFetchError(err)
    },
    onSuccess() {
      tracker.feedClaimed({
        feedId,
      })
      // Settings > Feeds lists the claimed feeds
      feed.claimedList().invalidate()
    },
  })

export const useRefreshFeedMutation = (feedId?: string) =>
  useMutation({
    mutationKey: ["refreshFeed", feedId],
    mutationFn: () => followClient.api.feeds.refresh({ id: feedId! }),
    onSettled() {
      if (isSelfHosted && feedId) void feed.byId({ id: feedId }).refetch()
    },
    async onError(err) {
      toastFetchError(err)
    },
  })

export const useResetFeed = () => {
  const { t } = useTranslation()
  const toastIDRef = useRef<string | number | null>(null)

  return useMutation({
    mutationFn: async (feedId: string) => {
      toastIDRef.current = toast.loading(t("sidebar.feed_actions.resetting_feed"))
      await followClient.api.feeds.reset({ id: feedId })
    },
    onSuccess: (_data, feedId) => {
      if (isSelfHosted) void feed.byId({ id: feedId }).refetch()
      toast.success(
        t("sidebar.feed_actions.reset_feed_success"),
        toastIDRef.current ? { id: toastIDRef.current } : undefined,
      )
    },
    onError: (error) => {
      if (isSelfHosted) {
        if (toastIDRef.current) toast.dismiss(toastIDRef.current)
        toastFetchError(error)
        return
      }
      toast.error(
        t("sidebar.feed_actions.reset_feed_error"),
        toastIDRef.current ? { id: toastIDRef.current } : undefined,
      )
    },
  })
}
