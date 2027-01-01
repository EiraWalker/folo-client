import { Button } from "@follow/components/ui/button/index.js"
import { subscriptionSyncService } from "@follow/store/subscription/store"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { useCurrentModal } from "~/components/ui/modal/stacked/hooks"

import { cancelOpmlJob, opmlJobKey, opmlPercent, retryOpmlJob, useOpmlJob } from "./opml-jobs"

export function OpmlJobPanel({ jobId }: { jobId: string }) {
  const [id, setId] = useState(jobId)
  const query = useOpmlJob(id)
  const client = useQueryClient()
  const { dismiss } = useCurrentModal()
  const { t } = useTranslation("app")
  const lastSuccessfulCountRef = useRef(-1)
  const retryRequestIdRef = useRef("")
  const job = query.data
  useEffect(() => {
    if (!job || job.counts.succeeded === lastSuccessfulCountRef.current) return
    lastSuccessfulCountRef.current = job.counts.succeeded
    if (job.counts.succeeded > 0) {
      void subscriptionSyncService.refresh(undefined, { afterServerChange: true })
    }
  }, [job])
  useEffect(() => {
    if (job?.finished) void client.invalidateQueries({ queryKey: opmlJobKey() })
  }, [job?.finished, client])
  const retry = useMutation({
    mutationFn: () => {
      if (!retryRequestIdRef.current) retryRequestIdRef.current = crypto.randomUUID()
      return retryOpmlJob(id, retryRequestIdRef.current)
    },
    onSuccess: (data) => {
      retryRequestIdRef.current = ""
      lastSuccessfulCountRef.current = -1
      setId(data.jobId)
      void client.invalidateQueries({ queryKey: opmlJobKey() })
    },
  })
  const cancel = useMutation({
    mutationFn: () => cancelOpmlJob(id),
    onSuccess: () => void query.refetch(),
  })
  const seenError = query.isError || retry.isError || cancel.isError
  const reasonLabels: Record<string, string> = {
    timeout: t("discover.import.job_error_timeout"),
    connection: t("discover.import.job_error_connection"),
    upstream: t("discover.import.job_error_upstream"),
    rate_limited: t("discover.import.job_error_rate"),
    destination_blocked: t("discover.import.job_error_blocked"),
    authentication: t("discover.import.job_error_auth"),
    invalid_feed: t("discover.import.job_error_invalid"),
    quota: t("discover.import.job_error_quota"),
    category: t("discover.import.job_error_invalid"),
    interrupted: t("discover.import.job_error_connection"),
    storage: t("discover.import.job_error_storage"),
    tls: t("discover.import.job_error_tls"),
  }
  return (
    <div className="flex h-full min-w-0 flex-col gap-4" data-testid="opml-job">
      <h3 className="text-lg font-semibold">{t("discover.import.job_title")}</h3>
      {seenError && (
        <p className="text-sm text-red" role="status">
          {t("discover.import.job_connection_error")}
        </p>
      )}
      {job && (
        <>
          <p className="text-sm" role="status" data-testid="opml-job-progress-text">
            {t("discover.import.job_progress", {
              processed: job.processed,
              total: job.total,
              percent: opmlPercent(job),
            })}
          </p>
          <progress
            aria-label={t("discover.import.job_title")}
            className="h-2 w-full accent-accent"
            value={job.processed}
            max={job.total}
          />
          <p className="text-sm text-text-secondary">
            {t("discover.import.job_counts", job.counts)}
          </p>
          {job.canceled && <p>{t("discover.import.job_canceled")}</p>}
          {job.failures.length > 0 && (
            <ul className="max-h-64 space-y-2 overflow-y-auto text-sm">
              {job.failures.map((failure) => (
                <li key={failure.position} className="break-all rounded-md bg-fill-secondary p-2">
                  <div className="font-medium">
                    {failure.title || failure.url || t("discover.import.untitled_feed")}
                  </div>
                  {failure.title && <div className="text-text-secondary">{failure.url}</div>}
                  <div className="text-red">
                    {reasonLabels[failure.reason] ??
                      (/^http_\d{3}$/.test(failure.reason)
                        ? t("discover.import.job_error_http", { status: failure.reason.slice(5) })
                        : t("discover.import.job_error_invalid"))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="mt-auto flex justify-end gap-2">
        {job && !job.finished && (
          <Button variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {t("discover.import.job_cancel")}
          </Button>
        )}
        {job?.finished && job.failures.some((failure) => failure.retryable) && (
          <Button disabled={retry.isPending} onClick={() => retry.mutate()}>
            {t("discover.import.job_retry")}
          </Button>
        )}
        <Button variant="outline" onClick={dismiss}>
          {t("discover.import.job_close")}
        </Button>
      </div>
    </div>
  )
}
