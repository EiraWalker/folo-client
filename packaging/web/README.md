# FoloScale Web release

Pushes to `main` run the FoloScale Web and Windows checks. The publishing job
packages the checked Web ZIP, smoke-tests the Linux AMD64 container, and
publishes it to `ghcr.io/eirawalker/foloscale-web` with a
`run-<workflow-id>-<attempt>` tag. The GHCR manifest digest identifies the
release. Other branches retain their existing build checks.

When `FOLOSCALE_DISPATCH_ENABLED` is enabled, a separate job on a successful
`main` push sends the public run ID, attempt, commit SHA and digest through
GitHub's workflow-dispatch API. The job uses a `main`-restricted
`release-dispatch` environment and does not check out source code. Delivery
verifies that the complete workflow succeeds before accepting the image.
Rerun all upstream jobs to retry a failed notification with a new attempt.
When `FOLOSCALE_TRAVIS_MODE` is set, the notification calls Travis API v3
directly for private `main`. Travis verifies the checkout against the
reviewed revision in `FOLOSCALE_TRAVIS_DEPLOY_SHA`. `observe` verifies the
release, `probe` also verifies isolated connectivity, and `deploy` is the
production mode. An unset mode preserves the existing GitHub delivery route
during the platform migration. Each notification selects one backend.
