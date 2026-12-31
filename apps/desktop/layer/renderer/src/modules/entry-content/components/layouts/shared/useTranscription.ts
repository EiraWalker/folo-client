import { useEntry } from "@follow/store/entry/hooks"
import { useQuery } from "@tanstack/react-query"

import { isSelfHosted } from "~/atoms/server-configs"
import { followClient } from "~/lib/api-client"

export const useTranscription = (entryId: string) => {
  const entry = useEntry(entryId, (state) => {
    return {
      audioUrl: state.attachments?.find((att) => att.mime_type?.startsWith("audio/"))?.url,
      subtitleUrl: state.attachments?.find((att) => att.mime_type === "text/srt")?.url,
    }
  })

  return useQuery({
    queryKey: ["transcription", entryId],
    enabled: !isSelfHosted || !!entry?.subtitleUrl,
    queryFn: async ({ signal }) => {
      if (entry?.subtitleUrl) {
        const response = await fetch(
          entry.subtitleUrl,
          isSelfHosted ? { credentials: "omit", referrerPolicy: "no-referrer", signal } : undefined,
        )
        return response.text()
      }

      if (!isSelfHosted && entry?.audioUrl) {
        const res = await followClient.api.entries.transcription({ url: entry.audioUrl })
        return res.data?.srt || ""
      }
      return ""
    },
  })
}
