import { userActions } from "@follow/store/user/store"
import type {
  RSSHubInstanceData,
  RSSHubListItem,
  RSSHubStatusData,
  RSSHubUseRequest,
} from "@follow-app/client-sdk"
import { useMutation, useQueryClient } from "@tanstack/react-query"

import { isSelfHosted } from "~/atoms/server-configs"
import { followClient } from "~/lib/api-client"
import { defineQuery } from "~/lib/defineQuery"
import { toastFetchError } from "~/lib/error-parser"

import type { MutationBaseProps } from "./types"

export const useSetRSSHubMutation = ({ onError }: MutationBaseProps = {}) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: RSSHubUseRequest) => followClient.api.rsshub.use({ ...data }),

    onSuccess: (_, variables) => {
      rsshub.list().invalidate()
      rsshub.status().invalidate()
      if (isSelfHosted)
        void queryClient.invalidateQueries({ queryKey: ["discover", "local-catalog"] })

      if (variables.id) {
        rsshub.get({ id: variables.id }).invalidate()
      }
    },

    onError: (error) => {
      onError?.(error)
      toastFetchError(error)
    },
  })
}

export const useAddRSSHubMutation = ({ onError }: MutationBaseProps = {}) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      baseUrl,
      accessKey,
      id,
    }: {
      baseUrl: string
      accessKey?: string
      id?: string
    }) =>
      followClient.api.rsshub.create({
        baseUrl,
        accessKey,
        id,
      }),

    onSuccess: (_, variables) => {
      rsshub.list().invalidate()
      rsshub.status().invalidate()
      if (variables.id) rsshub.get({ id: variables.id }).invalidate()
      if (isSelfHosted)
        void queryClient.invalidateQueries({ queryKey: ["discover", "local-catalog"] })
    },

    onError: (error) => {
      onError?.(error)
      toastFetchError(error)
    },
  })
}

export const useDeleteRSSHubMutation = ({ onError }: MutationBaseProps = {}) =>
  useMutation({
    mutationFn: (id: string) => followClient.api.rsshub.delete({ id }),

    onError: (error) => {
      onError?.(error)
      toastFetchError(error)
    },
  })

export const rsshub = {
  get: ({ id }: { id: string }) =>
    defineQuery(["rsshub", "get", id], async () => {
      const res = await followClient.api.rsshub.get({ id })
      return res.data as RSSHubInstanceData & {
        instance: { hasAccessKey?: boolean }
      }
    }),

  list: () =>
    defineQuery(["rsshub", "list"], async () => {
      const res = await followClient.api.rsshub.list()
      userActions.upsertMany(res.data.map((item) => item.owner).filter((item) => item !== null))

      return res.data as Array<
        RSSHubListItem & {
          baseUrl?: string
          hasAccessKey?: boolean
          managed?: boolean
        }
      >
    }),

  status: () =>
    defineQuery(["rsshub", "status"], async () => {
      const res = await followClient.api.rsshub.status()
      return res.data as RSSHubStatusData & { configured?: boolean; defaultBaseUrl?: string }
    }),
}
