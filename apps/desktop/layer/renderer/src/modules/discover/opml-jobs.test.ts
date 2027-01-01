import { beforeEach, describe, expect, it, vi } from "vitest"

import { opmlJobKey, opmlPercent, retryOpmlJob, startOpmlJob } from "./opml-jobs"

const fakeFetch = vi.hoisted(() => vi.fn<(request: Request) => Promise<Response>>())
vi.mock("~/lib/electron-auth-fetch", () => ({ fetchWithElectronAuth: fakeFetch }))
vi.mock("@follow/shared/env.desktop", () => ({
  env: { VITE_FOLOSCALE: "true", VITE_API_URL: "http://127.0.0.1:3210" },
}))
vi.mock("@follow/store/user/getters", () => ({ whoami: () => ({ id: "fixture-user" }) }))

beforeEach(() => fakeFetch.mockReset())

describe("local OPML job protocol", () => {
  it("scopes cache entries to server, account and job", () => {
    expect(opmlJobKey("job-a")).toEqual([
      "opml-import-job", "http://127.0.0.1:3210", "fixture-user", "job-a",
    ])
  })

  it("uses processed items, including failures, for progress", () => {
    expect([0, 13, 43, 44].map((processed) => opmlPercent({ processed, total: 44 }))).toEqual([
      0, 29, 97, 100,
    ])
    expect(opmlPercent({ processed: 0, total: 0 })).toBe(0)
  })

  it("keeps the request id and does not replay an ambiguous POST", async () => {
    fakeFetch.mockRejectedValueOnce(new Error("network unavailable"))
    const form = new FormData()
    form.set("file", new File(["<opml/>"], "fixture.opml"))
    await expect(startOpmlJob(form, "same-request-key")).rejects.toThrow("network unavailable")
    expect(fakeFetch).toHaveBeenCalledTimes(1)
    fakeFetch.mockResolvedValueOnce(new Response('{"code":0,"data":{"jobId":"same-job"}}'))
    expect(await startOpmlJob(form, "same-request-key")).toEqual({ jobId: "same-job" })
    for (const [request] of fakeFetch.mock.calls) {
      expect(new URL(request.url).pathname).toBe("/subscriptions/import/jobs")
      expect(await request.text()).toContain('name="requestId"\r\n\r\nsame-request-key\r\n')
    }
  })

  it("requests a separate retry job using the authenticated transport", async () => {
    fakeFetch.mockResolvedValueOnce(new Response('{"code":0,"data":{"jobId":"retry-job"}}'))
    expect(await retryOpmlJob("old", "retry-request")).toEqual({ jobId: "retry-job" })
    const request = fakeFetch.mock.calls[0]?.[0]
    expect(request?.url).toBe("http://127.0.0.1:3210/subscriptions/import/jobs/old/retry")
    expect(request?.credentials).toBe("include")
    expect(await request?.json()).toEqual({ requestId: "retry-request" })
  })
})
