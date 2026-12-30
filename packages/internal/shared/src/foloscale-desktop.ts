export interface FoloScaleServer {
  api: string
  web: string
}

export interface FoloScaleDesktop {
  server: FoloScaleServer
  custom: boolean
}

export const FOLOSCALE_PROTOCOL = "foloscale"

export function getFoloScaleDesktop(): FoloScaleDesktop | undefined {
  return (globalThis as typeof globalThis & { __foloscaleDesktop?: FoloScaleDesktop })
    .__foloscaleDesktop
}
