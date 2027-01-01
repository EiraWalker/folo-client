# FoloScale Web release

Pushes to `main` run the FoloScale Web and Windows checks. The publishing job
packages the checked Web ZIP, smoke-tests the Linux AMD64 container, and
publishes it to `ghcr.io/eirawalker/foloscale-web` with a
`run-<workflow-id>-<attempt>` tag. The GHCR manifest digest identifies the
release. Other branches retain their existing build checks.

When `FOLOSCALE_DISPATCH_ENABLED` is enabled, a separate job on a successful
`main` push sends the public run ID, attempt, commit SHA and digest directly
to Travis API v3 for the private delivery branch. The job uses a `main`-restricted
`release-dispatch` environment and does not check out source code. Delivery
verifies that the complete workflow succeeds before accepting the image.
Rerun all upstream jobs to retry a failed notification with a new attempt.
Travis verifies the private `main` checkout against the reviewed revision
in `FOLOSCALE_TRAVIS_DEPLOY_SHA`. Set `FOLOSCALE_TRAVIS_MODE` to
`observe` to verify the release, `probe` to also verify isolated connectivity,
or `deploy` for production.
