import { env } from "@follow/shared/env.desktop"
import { getStorageNS } from "@follow/utils/ns"
import type { ExtractResponseData, GetStatusConfigsResponse } from "@follow-app/client-sdk"
import PKG from "@pkg"
import { atomWithStorage } from "jotai/utils"

import { createAtomHooks } from "~/lib/jotai"
import { isLocalMASVersionInReview } from "~/lib/mas-review"

export interface LocalServerConfigs {
  mode: "self-hosted"
  capabilities: {
    localPassword: boolean
    apiKeyAuthentication?: boolean
    rss: boolean
    rsshub: boolean
    rsshubCatalog: boolean
    rsshubInstances: boolean
    opml: boolean
  }
  subscriptionLimit: number
}

export type ServerConfigs = ExtractResponseData<GetStatusConfigsResponse> &
  Partial<LocalServerConfigs>

export const isSelfHosted = env.VITE_FOLOSCALE === "true"

export const [, , useServerConfigs, , getServerConfigs, setServerConfigs] = createAtomHooks(
  atomWithStorage<Nullable<ServerConfigs>>(getStorageNS("server-configs"), null, undefined, {
    getOnInit: true,
  }),
)

export const [, , useMASStoreVersion, , getMASStoreVersion, setMASStoreVersion] = createAtomHooks(
  atomWithStorage<null | string>(getStorageNS("mas-store-version"), null, undefined, {
    getOnInit: true,
  }),
)

export type PaymentPlan = ServerConfigs["PAYMENT_PLAN_LIST"][number]
export type PaymentFeature = PaymentPlan["limit"]

export const useLocalCapabilities = () => {
  const config = useServerConfigs()
  return isSelfHosted && config?.mode === "self-hosted" ? config.capabilities : undefined
}

export const useIsInMASReview = () => {
  const masStoreVersion = useMASStoreVersion()
  return isLocalMASVersionInReview({
    isMASBuild: typeof process !== "undefined" && !!process.mas,
    localVersion: PKG.version,
    storeVersion: masStoreVersion,
  })
}

export const getIsInMASReview = () => {
  const masStoreVersion = getMASStoreVersion()
  return isLocalMASVersionInReview({
    isMASBuild: typeof process !== "undefined" && !!process.mas,
    localVersion: PKG.version,
    storeVersion: masStoreVersion,
  })
}

export const useIsPaymentEnabled = () => {
  const serverConfigs = useServerConfigs()
  const isInMASReview = useIsInMASReview()
  return !isSelfHosted && !isInMASReview && serverConfigs?.PAYMENT_ENABLED
}

export const getIsPaymentEnabled = () => {
  const serverConfigs = getServerConfigs()
  const isInMASReview = getIsInMASReview()
  return !isSelfHosted && !isInMASReview && serverConfigs?.PAYMENT_ENABLED
}
