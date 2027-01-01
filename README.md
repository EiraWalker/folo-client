<div align="center">

# FoloScale Client

**Your feeds, your server, your choice of client.**

A modified Folo reader for connecting to a self-hosted FoloScale backend without giving up the familiar reading workflow.

[Run a server](https://github.com/EiraWalker/miniflux-folo) · [Builds & downloads](https://github.com/EiraWalker/folo-client/actions/workflows/foloscale-build.yml) · [Build from source](#build-from-source) · [Report an issue](https://github.com/EiraWalker/folo-client/issues)

![Web](https://img.shields.io/badge/client-Web-2563eb) ![Windows](https://img.shields.io/badge/client-Windows%20x64-2563eb) ![License](https://img.shields.io/badge/license-AGPL--3.0-64748b)

</div>

---

## What this client adds

FoloScale is a separate self-hosting project built on the open-source Folo client and Miniflux. This repository adapts Folo's user interface to work with a server you operate.

| Capability | What it means |
| --- | --- |
| Custom server | Configure an API and Web origin in the desktop client, test the connection, and switch profiles. |
| Web reading | The generated Web bundle uses the origin serving it at runtime; it is not tied to a particular public service. |
| Feed discovery | Read compatible RSS feeds and discover sources through a configured RSSHub instance. |
| Reading state | Subscriptions, articles, read status, and saved entries are backed by the compatible server. |
| Local build | Build a static Web bundle or an x64 Windows installer, with CI producing checksums and source revision information. |

FoloScale is not the official Folo hosted service. Server-dependent features from upstream (including hosted AI, inboxes, and other cloud capabilities) should not be assumed to work on a self-hosted backend.

## Get started

| I want to… | Start here |
| --- | --- |
| Read in a browser | Deploy [miniflux-folo](https://github.com/EiraWalker/miniflux-folo#quick-start) and open its configured Web address. The server image includes a locked Web build. |
| Install on Windows | Open a successful [FoloScale Web and Windows workflow run](https://github.com/EiraWalker/folo-client/actions/workflows/foloscale-build.yml), then download the `folo-windows-x64` artifact. |
| Package a Web bundle | Download `folo-web` from the same workflow, or build it locally below. |

Windows CI builds an **unsigned** x64 installer. Check the SHA-256 value against the supplied `SHA256SUMS` before installing; only run artifacts from a source you trust. GitHub Actions artifacts may expire and may require signing in to download.

### Connect to your own server

1. Start a [FoloScale server](https://github.com/EiraWalker/miniflux-folo) and create a local account.
2. In the desktop client, open the FoloScale server settings and enter the server's API and Web URLs (for example, `https://reader.example.net`).
3. Test the connection, save, and allow the client to restart with the chosen profile.
4. Sign in using the account on that server.

For the Web client, open the server's Web origin and select the server once. The browser remembers it for subsequent visits and redirects old `/folo/connect` links to the app. To change the server, use Settings -> General -> Server settings (direct link: `/folo/connect?settings=1`). Signing out or a temporary network failure does not remove your preference. Use HTTPS for deployments beyond local development.

## How it fits together

```mermaid
flowchart LR
    W[FoloScale Web] --> S[FoloScale API]
    D[Windows client] --> S
    S --> M[Miniflux reader]
    M --> P[(PostgreSQL)]
    M --> R[RSS / RSSHub]
```

The front end handles presentation and client-side state. The server handles authentication, subscriptions, feed fetching, and persisted reading state. PostgreSQL belongs to the server, not the client.

## Build from source

Use the CI toolchain (Node.js 24 and the pnpm version pinned in [package.json](package.json)). Git LFS is required for the source assets. The following uses a Bash-compatible shell.

```bash
git clone --branch main https://github.com/EiraWalker/folo-client.git
cd folo-client
git lfs pull
pnpm install --frozen-lockfile

# Build the Web renderer for a FoloScale host
VITE_API_URL=http://127.0.0.1:3210 VITE_WEB_URL=http://127.0.0.1:3210 pnpm --filter Folo build:web
node scripts/prepare-foloscale-web.mjs
```

The output is `apps/desktop/out/web/`. Serve it with a compatible FoloScale API on the same origin (the backend's Docker build can include these assets). A generic static server alone does not provide the API.

For a Windows x64 package, use PowerShell with the desktop build tooling installed:

```powershell
$env:FOLOSCALE_DESKTOP = "1"
pnpm run build:packages
Set-Location apps/desktop
pnpm update:main-hash
pnpm build:electron-vite
pnpm build:electron-forge --arch=x64 --platform=win32
```

See the [build workflow](.github/workflows/foloscale-build.yml) for the exact CI commands, dependency setup, artifact checks, and test environment.

## Repository map

| Path | Responsibility |
| --- | --- |
| [apps/desktop](apps/desktop) | Desktop application and Web renderer |
| [packages/internal](packages/internal) | Shared UI, SDK integration, state, and synchronization |
| [apps/cli](apps/cli) | CLI used by integration diagnostics |
| [scripts](scripts) | FoloScale bundling, fixtures, and Web/Windows acceptance tests |
| [packaging/web](packaging/web) | Container packaging for the static Web build |

The Web/Windows workflow runs renderer and synchronization tests, builds and verifies the Web archive, installs and launches the Windows artifact, and publishes a tested Web OCI image on `main`. Its optional full diagnostics exercises the client with a real Miniflux backend and PostgreSQL.

Other upstream application targets remain in the monorepo; they are not the same as validated FoloScale distributions.

## Contributing and attribution

Use `main` as the default target for FoloScale changes and review the relevant build and test paths before opening a PR. Include client platform, server revision, reproduction steps, and redacted logs in bug reports.

This is a modified version of [RSSNext/Folo](https://github.com/RSSNext/Folo). The existing [AGPL-3.0 license](LICENSE) remains in force, including the separate restriction on redistributing the MingCute assets in `icons/mgc`. The backend is independently maintained in [miniflux-folo](https://github.com/EiraWalker/miniflux-folo).

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [CI builds](https://github.com/EiraWalker/folo-client/actions)
