import { useUserRole } from "@follow/store/user/hooks"
import { useMemo } from "react"

import { useDebugFeatureValue } from "~/atoms/debug-feature"
import { isSelfHosted, useIsInMASReview, useServerConfigs } from "~/atoms/server-configs"

import { getMemoizedSettings } from "../settings-glob"
import type { SettingPageContext } from "../utils"

const officialSettings = new Set([
  "ai",
  "cli",
  "integration",
  "list",
  "notifications",
  "plan",
  "profile",
])

export const useSettingPageContext = (): SettingPageContext => {
  const role = useUserRole()
  const isInMASReview = useIsInMASReview()
  return useMemo(() => ({ role, isInMASReview }), [role, isInMASReview])
}

export const useAvailableSettings = () => {
  const ctx = useSettingPageContext()
  const serverConfigs = useServerConfigs()
  const debugFeatureValue = useDebugFeatureValue()
  return useMemo(
    () =>
      getMemoizedSettings().filter(
        (tab) =>
          !(isSelfHosted && officialSettings.has(tab.path)) &&
          !tab.loader.hideIf?.(ctx, serverConfigs),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ctx, serverConfigs, debugFeatureValue],
  )
}
