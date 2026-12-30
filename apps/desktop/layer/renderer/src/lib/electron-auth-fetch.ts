import { IN_ELECTRON } from "@follow/shared/constants"
import { env } from "@follow/shared/env.desktop"

import { ipcServices } from "./client"

export const isElectronRuntime = () => {
  return IN_ELECTRON || (typeof window !== "undefined" && !!window.electron)
}

/**
 * The main process hands the body over as text, so a `204 No Content` arrives as an empty
 * string. `Response` refuses any body, even an empty one, for these statuses; passing one
 * threw, and a thrown fetch counts as "the server cannot be reached".
 */
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

export const fetchWithElectronAuth = async (request: Request) => {
  const requestURL = new URL(request.url)
  const apiURL = new URL(env.VITE_API_URL)
  const authService = ipcServices?.auth as
    | (NonNullable<typeof ipcServices>["auth"] & {
        fetchWithAuth?: (payload: {
          body?: string
          headers?: Record<string, string>
          method: string
          url: string
        }) => Promise<{
          body: string
          headers: [string, string][]
          status: number
          statusText: string
        }>
      })
    | undefined

  if (!isElectronRuntime() || requestURL.origin !== apiURL.origin || !authService?.fetchWithAuth) {
    return fetch(request)
  }

  const body =
    request.method !== "GET" && request.method !== "HEAD" ? await request.clone().text() : undefined
  const response = await authService.fetchWithAuth({
    body,
    headers: Object.fromEntries(request.headers.entries()),
    method: request.method,
    url: request.url,
  })

  return new Response(NULL_BODY_STATUSES.has(response.status) ? null : response.body, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  })
}

