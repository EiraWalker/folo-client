import { env } from "@follow/shared/env.desktop"
import { whoami } from "@follow/store/user/getters"
import { useQuery } from "@tanstack/react-query"

import { fetchWithElectronAuth } from "~/lib/electron-auth-fetch"

const path = "/subscriptions/import/jobs"
export const opmlJobsEnabled = env.VITE_FOLOSCALE === "true"

export interface OpmlJob {
  jobId: string
  finished: boolean
  canceled: boolean
  total: number
  processed: number
  counts: Record<
    "pending" | "fetching" | "retrying" | "succeeded" | "existing" | "failed" | "canceled",
    number
  >
  failures: {
    position: number
    title?: string
    url: string
    reason: string
    retryable: boolean
  }[]
}

export class OpmlJobRequestError extends Error {
  constructor(public status: number) {
    super(`OPML job request returned HTTP ${status}`)
  }
}

async function jobRequest<T>(suffix: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
  const response = await fetchWithElectronAuth(
    new Request(new URL(path + suffix, env.VITE_API_URL), {
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(12_000)])
        : AbortSignal.timeout(12_000),
      ...init,
    }),
  )
  if (!response.ok) throw new OpmlJobRequestError(response.status)
  const result: { code: number; data: T } = await response.json()
  if (result.code !== 0) throw new OpmlJobRequestError(response.status)
  return result.data
}

export const opmlJobKey = (id?: string) => ["opml-import-job", env.VITE_API_URL, whoami()?.id, id]

export function useLatestOpmlJob() {
  return useQuery({
    queryKey: opmlJobKey(),
    enabled: opmlJobsEnabled,
    queryFn: async ({ signal }) => {
      try {
        return await jobRequest<OpmlJob | null>("", undefined, signal)
      } catch (error) {
        // A previous server doesn't implement this endpoint. Never replay a
        // failed POST as a legacy import, since it may already have queued work.
        if (error instanceof OpmlJobRequestError && error.status === 404) return false as const
        throw error
      }
    },
  })
}

export function useOpmlJob(id: string) {
  return useQuery({
    queryKey: opmlJobKey(id),
    queryFn: ({ signal }) => jobRequest<OpmlJob>(`/${encodeURIComponent(id)}`, undefined, signal),
    refetchInterval: (q) => (q.state.data?.finished ? false : 750),
  })
}

export function startOpmlJob(form: FormData, requestId: string) {
  form.set("requestId", requestId)
  return jobRequest<{ jobId: string }>("", { method: "POST", body: form })
}

export const cancelOpmlJob = (id: string) =>
  jobRequest<void>(`/${encodeURIComponent(id)}/cancel`, { method: "POST" })

export const retryOpmlJob = (id: string, requestId: string) =>
  jobRequest<{ jobId: string }>(`/${encodeURIComponent(id)}/retry`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId }),
  })

export const opmlPercent = ({ processed, total }: Pick<OpmlJob, "processed" | "total">) =>
  total > 0 ? Math.min(100, Math.floor((100 * processed) / total)) : 0
