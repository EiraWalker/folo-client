import { atom } from "jotai"

import { createAtomHooks } from "~/lib/jotai"

import { isSelfHosted } from "./server-configs"
import { useGeneralSettingKey } from "./settings/general"

export const [, , useShowAISummaryOnce, , getShowAISummaryOnce, setShowAISummaryOnce] =
  createAtomHooks(atom<boolean>(false))

export const toggleShowAISummaryOnce = () => setShowAISummaryOnce((prev) => !prev)
export const enableShowAISummaryOnce = () => setShowAISummaryOnce(true)
export const disableShowAISummaryOnce = () => setShowAISummaryOnce(false)

export const useShowAISummaryAuto = (settings?: boolean | null) => {
  const automatic = useGeneralSettingKey("summary")
  return !isSelfHosted && (automatic || !!settings)
}

export const useShowAISummary = (settings?: boolean | null) => {
  const showAISummaryAuto = useShowAISummaryAuto(settings)
  const showAISummaryOnce = useShowAISummaryOnce()
  return !isSelfHosted && (showAISummaryAuto || showAISummaryOnce || !!settings)
}
