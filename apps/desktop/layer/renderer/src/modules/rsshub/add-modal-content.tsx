import { Button } from "@follow/components/ui/button/index.js"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@follow/components/ui/form/index.jsx"
import { Input } from "@follow/components/ui/input/Input.js"
import { LoadingCircle } from "@follow/components/ui/loading/index.jsx"
import { whoami } from "@follow/store/user/getters"
import type { RSSHubListItem } from "@follow-app/client-sdk"
import { zodResolver } from "@hookform/resolvers/zod"
import { useEffect, useState } from "react"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { z } from "zod"

import { isSelfHosted } from "~/atoms/server-configs"
import { ShikiHighLighter } from "~/components/ui/code-highlighter"
import { useShikiDefaultTheme } from "~/components/ui/code-highlighter/shiki/hooks"
import { useAuthQuery } from "~/hooks/common"
import { Queries } from "~/queries"
import { useAddRSSHubMutation } from "~/queries/rsshub"

import { canSaveRSSHubInstanceBaseUrl } from "./instance-url"

export function AddModalContent({
  dismiss,
  instance,
}: {
  dismiss: () => void
  instance?: RSSHubListItem
}) {
  const { t } = useTranslation("settings")
  const addRSSHubMutation = useAddRSSHubMutation()
  const shikiTheme = useShikiDefaultTheme()
  const me = whoami()
  const [clearKey, setClearKey] = useState(false)
  const details = useAuthQuery(Queries.rsshub.get({ id: instance?.id || "" }), {
    enabled: !!instance?.id,
  })

  const formSchema = z.object({
    baseUrl: z
      .string()
      .url()
      // The server refuses any other address, unless an edit sends back the stored one
      .refine((baseUrl) => canSaveRSSHubInstanceBaseUrl(baseUrl, details.data?.instance.baseUrl), {
        error: () => t("rsshub.addModal.base_url_invalid"),
      }),
    accessKey: z.string().optional(),
  })

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { baseUrl: "", accessKey: "" },
  })

  const onSubmit = (data: z.infer<typeof formSchema>) => {
    const accessKey = isSelfHosted ? (clearKey ? "" : data.accessKey || undefined) : data.accessKey
    addRSSHubMutation.mutate({ ...data, accessKey, id: instance?.id })
  }

  useEffect(() => {
    if (addRSSHubMutation.isSuccess) {
      dismiss()
    }
  }, [addRSSHubMutation.isSuccess, dismiss])

  useEffect(() => {
    if (details.data?.instance.baseUrl) {
      form.reset({
        baseUrl: details.data.instance.baseUrl,
        accessKey: isSelfHosted ? "" : details.data.instance.accessKey || "",
      })
    }
  }, [details.data, form])

  const codes = [
    `FOLLOW_OWNER_USER_ID=${me?.handle || me?.id}      # User id or handle of your follow account`,
    `FOLLOW_DESCRIPTION=${instance?.description || `${me?.name}'s instance`} # The description of your instance`,
    `FOLLOW_USER_LIMIT=${instance?.userLimit || 1000}           # The user limit of your instance, set it to 0 or 1 can make your instance private, leaving it empty means no restriction`,
  ]

  return (
    <div className="max-w-[550px] space-y-4 lg:min-w-[550px]">
      <div className="text-sm">
        {t(isSelfHosted ? "rsshub.local.add_description" : "rsshub.addModal.description")}
      </div>

      {!isSelfHosted && (
        <ShikiHighLighter
          transparent
          theme={shikiTheme}
          className="group mt-3 cursor-auto select-text whitespace-pre break-words rounded-lg bg-zinc-100 text-sm dark:bg-neutral-800 [&_pre]:whitespace-pre [&_pre]:break-words"
          code={codes.join("\n")}
          language="dotenv"
        />
      )}
      {details.isLoading ? (
        <div className="center mt-12 flex w-full flex-col gap-8">
          <LoadingCircle size="large" />
        </div>
      ) : details.isError ? (
        <p role="alert" className="text-sm text-red">
          {t("rsshub.local.failed")}
        </p>
      ) : (
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="baseUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("rsshub.addModal.base_url_label")}</FormLabel>
                  <FormControl>
                    <Input placeholder="https://" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="accessKey"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("rsshub.addModal.access_key_label")}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type={isSelfHosted ? "password" : "text"}
                      autoComplete={isSelfHosted ? "new-password" : undefined}
                      disabled={clearKey}
                      placeholder={
                        isSelfHosted && details.data?.instance.hasAccessKey
                          ? t("rsshub.local.has_key")
                          : undefined
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {isSelfHosted && details.data?.instance.hasAccessKey && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={clearKey}
                  onChange={(event) => setClearKey(event.target.checked)}
                />
                {t("rsshub.local.clear_key")}
              </label>
            )}
            <div className="flex items-center justify-end">
              <Button type="submit" isLoading={addRSSHubMutation.isPending}>
                {instance && isSelfHosted
                  ? t("words.save", { ns: "common" })
                  : t("rsshub.addModal.add")}
              </Button>
            </div>
          </form>
        </Form>
      )}
    </div>
  )
}
