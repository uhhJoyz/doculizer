# Doculizer

A **ChatGPT Desktop plugin**: save your document defaults, design with **Typst**, and deliver PDF, **Word using `wordcraft-cli`**, or both.

This uses the current **Plugins + MCP Apps** integration, not the retired `ai-plugin.json` protocol. The existing **Streamable HTTP MCP server is retained**; it has not been converted to stdio or a bundled Desktop-local runtime. The CLIs run on the operator's server, not inside ChatGPT. Desktop must be able to reach that server and its signed file URLs.

## What works

- Four built-in palettes (`ocean`, `forest`, `plum`, `monochrome`) or a custom seven-role hex palette.
- Post-install setup with a visual swatch form, persistent editable defaults, and a conversational fallback when the host has no UI.
- Saved brightness and black/white background become a complete contrast-checked palette when no explicit document palette is supplied. Per-document overrides never implicitly change saved defaults.
- A learned color vocabulary: whenever the user's meaning for a color word ("bright", "muted", "earthy"…) differs from ChatGPT's, the term, its meaning and matching hex examples are recorded and applied in later conversations.
- Configurable font, size, line spacing, page size/orientation, margins, headers, footers and page numbers.
- Rich-text paragraphs, three heading levels, lists, tables, callouts, quotes, dividers and page breaks.
- Typst PDF, downloadable `.typ` source and JSON specification; an inline MCP Apps page-preview card.
- Immutable designs, revisions by re-rendering a modified specification, and export of the **existing** design without rewriting its content.
- Signed download links, expiring documents, bounded rendering, and optional OAuth authentication for a private deployment.

### The fidelity tradeoff

| Export | Appearance | Editable text? |
| --- | --- | --- |
| **Visual** (default) | Full-page Typst PNGs anchored at the original page size; every page checked against WordCraft's rendering | **No** — this is an image-based facsimile |
| **Editable** | Same content, palette, page settings, typography, tables and lists, generated from the same specification | **Yes**, but line breaks, spacing and pagination can differ |

**There is no claim of lossless arbitrary Typst-to-editable-Word conversion.** Visual mode sacrifices text editing, searching, clickable links and text accessibility to preserve appearance. Images default to 144 DPI; the PDF remains the authoritative, selectable-text design. Verification uses WordCraft's renderer, **not Microsoft Word**. Review in the recipient's Word client before sharing.

In both modes the final `.docx` is written by `wordcraft-cli convert`, using WordCraft's native JSON document model. No Pandoc or substitute DOCX writer is used. Saved Word/Both output is standing permission to export, but **does not choose editability**: ChatGPT must explain/resolve that tradeoff before export. Word-only delivery returns DOCX only; the PDF still exists as an internal pipeline input. Both returns PDF and DOCX. An explicit one-document request wins without changing saved choices.

## Setup and saved defaults

The supported setup entrypoint is `extensions.com.openai.onboardingSkill: "./skills/setup/SKILL.md"` in [`plugin.json`](plugin.json). Installing the **package** makes its onboarding skill available through the host's **Run setup** flow; automatic launch after installation is not guaranteed by the protocol. Adding only a bare MCP connection does not install this entrypoint. You can also ask “Set up Doculizer” or “Change my saved Doculizer defaults” at any time. Setup reads existing values and opens `show_onboarding`; reopening does not reset or save them.

The form asks four questions:

| Question | Choices |
| --- | --- |
| How would you like to source images? | Bring your own / Internet stock photos (found by the agent) / Generated images |
| Which colors make you think "Bright"? | Vivid / Bright / Soft, shown as actual swatches |
| Would you like a black or white background on your documents? | Black / White / Custom: you tell me (conditional color/description field) |
| Do you want to save your results as... | PDF / Word / Both |

Brightness uses **three horizontally compared vertical stacks** of six color boxes: red, amber, green, cyan, blue and violet. Each horizontal row keeps the same hue, comparing high saturation/medium lightness (Vivid), high saturation/high lightness (Bright), and low saturation/high lightness (Soft). The form uses real colors, native radios and visible keyboard focus/selection, supports light/dark mode, and retains the comparison at narrow widths. If host UI is available, use these actual swatches rather than replacing them with prose or emoji. A host without UI can use `get_preferences` / `save_preferences` conversationally; it must collect all explicit choices and confirm the complete values before saving.

**Image sourcing is a stored preference only. Image search, generation and embedding are not implemented.** No source choice adds image APIs or places images in documents. Custom backgrounds are saved as trimmed, literal design data: the model resolves them to a concrete, legible seven-role palette or asks clarification. The server does not execute the description or silently turn an unresolved custom background white.

Only explicit **Save** (or confirmed `save_preferences`) changes `DATA_DIR/preferences.json`. The versioned file is atomically replaced with private permissions and is separate from expiring document jobs. Set `DATA_DIR` to a stable writable directory/volume outside disposable package/install caches; keep it unchanged across restarts. Values survive form close/reopen, new conversations, Desktop reopen, document cleanup and server restart **as long as that directory is retained**. No browser localStorage or conversation memory is the durable source.

Color words mean different things to different people: one user's "bright" is pastel, another's is middling saturation at about 75% lightness. Whenever ChatGPT's interpretation of a color word doesn't match the user's (a correction, or a clarification that differs from its assumption), the document workflow calls `record_color_term` without a confirmation step and tells the user what it recorded. Terms are case-insensitive and the newest meaning replaces the old one. They live in `DATA_DIR/color-terms.json` (at most 200 terms; same atomic private writes, shared-owner scope and never-overwrite-invalid-data rules), are returned as `color_terms` by `get_design_options`, and take precedence over ChatGPT's own reading of those words; explicit hex values and named palettes still win. Recording a term never creates or changes `preferences.json`. To remove terms, the operator edits that file.

Storage belongs to **one trusted owner/server, not each ChatGPT account**. All authorized operators sharing this server share preferences. Run one process per data directory. Missing file means unconfigured; invalid/unreadable/unsupported data reports `status: "error"` and is not overwritten. Back up and deliberately repair or move such a file as operator before reconfiguring; setup never blindly resets it. To reconfigure valid defaults, reopen setup, edit and Save. A new conversation reads the file again; if unconfigured, ChatGPT offers setup before continuing, and may retain original ocean/PDF behavior if you decline.

## Run locally

Requires Node.js 22.9+, macOS or Linux, Typst and WordCraft CLI. Tested here with **Typst 0.15.1** and **WordCraft CLI 0.13.2**.

```sh
npm ci
npm run install:tools
cp .env.example .env
```

The installer pins official release versions, checks their GitHub SHA-256 asset digests, and installs inside `.tools/` only. It does not change global binaries. Then set these values in `.env`:

```dotenv
TYPST_BIN=./.tools/typst
WORDCRAFT_BIN=./.tools/wordcraft-cli
```

Install **Noto Sans** (the default text font) and **DejaVu Sans Mono** (code spans) on the host. Linux: `apt-get install fonts-noto-core fonts-dejavu-core`. On macOS, install those families through Font Book, or choose an already installed font such as Arial in the document specification. `get_design_options` reports available fonts; a missing document font is rejected rather than silently substituted.

```sh
npm run dev
```

This starts `http://localhost:3000/mcp`. The example configuration explicitly permits anonymous **loopback-only** development. Anonymous public deployment is refused.

### Try the complete pipeline

```sh
npm run demo
```

Creates a two-page proposal, visual and editable Word exports, and verification results under [`output/`](output/):

```text
document.pdf
document.typ
document.json
document-visual.docx
document-editable.docx
verification.json
```

Use another specification with `npm run demo -- path/to/spec.json`. See [`examples/proposal.json`](examples/proposal.json).

## Install and connect in ChatGPT Desktop

Use the current ChatGPT **Desktop** plugin installation/distribution or local-marketplace flow available to your account/workspace. Install this package (`plugin.json`, `mcp.json`, and both `skills/setup` and `skills/document-design`); it still needs a running HTTP server. Run the host's setup action after installation. It invokes the onboarding skill in the installation conversation or a new thread, depending on the host. Verify this in Desktop rather than assuming that copying a folder installs a plugin.

The checked-in `http://localhost:3000/mcp` URLs are development placeholders, and the package's connection metadata declares OAuth. `.env.example` permits anonymous loopback **server testing only**; it does not provision a Desktop connection or guarantee that a particular Desktop host permits local HTTP/downloads. Match the connection authentication to your deployment. For a reachable authenticated HTTP deployment, follow the HTTPS/OAuth steps below. This is not a mandatory stdio migration, and Desktop support does not itself require a public deployment.

### 1. Deploy the server behind HTTPS

For a non-loopback connection, use a reachable HTTPS `/mcp` endpoint. A tunnel can work for development, but **also make the signed `/files/…` URLs reachable by Desktop**. Set `PUBLIC_BASE_URL` to the reachable origin, without `/mcp` or a trailing path. Restart after changing it. Do not use localhost URLs for a remote host that cannot reach them.

Use an HTTPS reverse proxy with a private backend:

```dotenv
HOST=0.0.0.0
PUBLIC_BASE_URL=https://documents.your-domain.example
DOWNLOAD_SECRET=<at least 32 random characters; keep stable across restarts>
ALLOW_ANONYMOUS_LOCAL=false
```

Only expose the backend through that proxy; TLS terminates there. Do not log query strings on `/files` routes, because they contain temporary download capabilities.

### 2. Configure OAuth with an established provider

For the authenticated ChatGPT HTTP connection, use OAuth, not `MCP_API_KEY`. Doculizer is an OAuth **resource server**, not an authorization server: login, consent, PKCE, client registration and refresh tokens belong to your provider (for example Auth0 or Keycloak). Do not ask the user to paste secrets into chat.

Provider requirements:

1. Publish OAuth/OIDC discovery metadata and support authorization code flow with **S256 PKCE**.
2. Configure an API resource/audience of **`https://documents.your-domain.example/mcp`**, matching `PUBLIC_BASE_URL/mcp` exactly. Honor MCP's OAuth `resource` parameter.
3. Expose a scope such as `documents:write`. Issue **RS256 or ES256 JWT access tokens**, with `iss`, `aud`, `sub`, `iat`, `exp` and the space-separated `scope` claim. Opaque access tokens are not supported in this version.
4. Support DCR, CIMD, or a pre-registered OAuth client. For a pre-registered client, supply its ID/secret in ChatGPT's connection form, not this repo. Allowlist the **exact redirect URI shown by ChatGPT**; don't guess it or use a wildcard.
5. Restrict your provider's login/application policy to the intended operator(s).

Set in your server environment:

```dotenv
OAUTH_ISSUER=https://your-provider.example/
OAUTH_JWKS_URL=https://your-provider.example/.well-known/jwks.json
OAUTH_REQUIRED_SCOPE=documents:write
OAUTH_ALLOWED_SUBJECTS=your-exact-provider-user-subject
MCP_API_KEY=
```

`OAUTH_ALLOWED_SUBJECTS` is a comma-separated allowlist and is required. The JWT issuer must match the provider's canonical issuer URL, including its trailing slash if present. Use your provider's actual JWKS endpoint (Keycloak, for example, uses a different path). Tokens are checked for signature, issuer, audience, expiry, scope and subject on every request. Discovery is served at `/.well-known/oauth-protected-resource/mcp` and advertised in authentication challenges.

This is a **private single-owner / trusted-operator deployment**, not a multi-tenant SaaS. Operators share storage quotas; document access additionally requires its unguessable `document_key`. Do not enable arbitrary public signups without adding account-scoped storage, quotas and authorization.

### 3. Register the HTTP connection for Desktop

1. Use the ChatGPT plugin/connection registration surface available to your Desktop account (the [Plugins page](https://chatgpt.com/plugins) may be part of that flow). Availability and labels depend on host version/workspace policy.
2. Enter `https://documents.your-domain.example/mcp`, choose OAuth, and complete the provider/client setup.
3. Authorize your account, then package/install the skills as below to enable install-time onboarding.
4. In Desktop, complete setup and Save, reopen setup to check restoration, then start a new chat: “Design a two-page community proposal using the forest palette.” The explicit forest palette overrides saved colors without saving it.
5. Check delivery follows saved PDF/Word/Both; for Word, answer the editability/appearance question. Follow with “For this document only, give me an editable Word version.”

The server's tool descriptions and initialization instructions carry the workflow even when only the custom MCP connection is installed. The server is ready for this connection, but this repo cannot provision your public host, identity provider or ChatGPT account connection for you.

### 4. Package setup and document workflows with the connection

The root [`plugin.json`](plugin.json), [`mcp.json`](mcp.json), [`skills/setup/SKILL.md`](skills/setup/SKILL.md), and [`skills/document-design/SKILL.md`](skills/document-design/SKILL.md) form a portable Agent Plugins package. The checked-in localhost URLs are **development defaults**, not a provisioned Desktop installation.

After deployment and connection registration:

```sh
npm run configure-plugin -- https://documents.your-domain.example/mcp plugin_asdk_app_YOUR_TECHNICAL_ID
```

This updates `mcp.json` and **both** skill dependencies, and writes the registered connection mapping to `.app.json`. Find the technical `plugin_asdk_app_…` ID in the ChatGPT connection URL. Credentials are never put in the package. Use OpenAI's supported plugin distribution/local-marketplace flow to install the connection plus skills in **Desktop**, then verify the setup hook actually runs. The HTTP transport and download routes are unchanged. Other HTTP MCP hosts may still connect, but Desktop is the onboarding acceptance target here.

## Tools

| Tool | Purpose |
| --- | --- |
| `get_preferences` | Read configured/missing/error state and all saved choices without writing |
| `show_onboarding` | Open the visual four-question form with existing values restored; no implicit save |
| `save_preferences` | Save all four versioned choices only after explicit user Save/confirmation |
| `record_color_term` | Record what a color word means to the user whenever it differed from the agent's interpretation |
| `get_design_options` | Saved defaults/output, recorded color terms, shared swatches, resolved default palette, fonts, blocks and export tradeoffs |
| `design_document` | Render a validated specification with Typst; return PDF/previews and `document_key` |
| `get_document` | Retrieve specification and refresh signed download links |
| `show_document` | Render an MCP Apps preview card with all pages and available downloads |
| `export_docx` | Use WordCraft to export an existing design as `visual` or `editable` |

Omit `palette` to use saved brightness/background defaults (ocean if unconfigured). Custom background descriptions must first be resolved to a full concrete palette. An explicit built-in name or all seven roles overrides saved colors, without changing the saved file:

```json
{
  "primary": "#163B50", "accent": "#087E8B", "text": "#172B36",
  "muted": "#506975", "surface": "#EAF4F5", "background": "#FFFFFF",
  "border": "#BCD4D9"
}
```

ChatGPT writes the content and chooses a structured layout. The server does not make additional LLM calls or need an OpenAI API key. It generates safe Typst code from the specification; arbitrary uploaded Typst programs, imported Word files, images, equations, columns and freeform page positioning are not exposed in this version.

## Deployment and operations

```sh
npm run build
npm start
```

Or build the included container (fonts and both pinned CLIs included):

```sh
docker build -t doculizer .
docker run --env-file .env -p 127.0.0.1:3000:3000 \
  -e HOST=0.0.0.0 -v doculizer-data:/app/data doculizer
```

Use deployment settings in `.env`, not the localhost defaults. When running the container, **remove local `TYPST_BIN` / `WORDCRAFT_BIN` values from `.env`** so the image's `/app/.tools/…` settings apply. `DATA_DIR` must point to the mounted writable directory. The container runs as the unprivileged `node` user. The Dockerfile is supplied but was not locally built (no running Docker daemon).

Defaults: 20 pages, 300 blocks, 180,000 serialized characters, 512 KiB request body, two concurrent render jobs, 60-second timeout **per CLI invocation**, 100 stored documents and 24-hour retention. Downloads expire within one hour; `get_document` refreshes links until document expiry. Retention cleanup runs at startup and every 15 minutes. Configure these limits in [`.env.example`](.env.example).

The data directory holds plaintext document content/generated artifacts inside owner-only job directories, plus durable owner-only `preferences.json` and `color-terms.json` at its root. Retention cleanup deletes document jobs, not saved defaults or color terms; protect the host/volume and backup policy accordingly. Documents are never uploaded to a third-party converter by this service. WordCraft's preferences/logging are disabled for rendering subprocesses. Limit network access and memory/CPU at the container/proxy level for public deployments. Run one server instance per data directory; locks and quotas are process-local, not a multi-process or per-account boundary.

For another MCP client that supports fixed bearer tokens, `MCP_API_KEY` can replace OAuth. This is not the packaged ChatGPT OAuth setup. Use a random value of at least 32 characters and never put it in tool arguments, download links, source control or plugin manifests.

## Verification

```sh
npm run check
npm test
TYPST_BIN=./.tools/typst WORDCRAFT_BIN=./.tools/wordcraft-cli npm run test:integration
npm run build
```

The regular suite tests schema validation, preference persistence/errors/private writes, swatch invariants, setup bridge/save behavior, legible default palettes, explicit overrides, text escaping, UTF-8 run lengths, capability URLs, expiry, auth, resource discovery, real MCP HTTP handshake/tool calls and the preview bridge. CLI integration tests additionally generate actual PDFs/DOCX, inspect OOXML, verify multipage/landscape and saved dark-palette exports, and exercise renderer failures. CLI tests are intentionally skipped in `npm test`; run the integration command explicitly. CI runs both on Ubuntu. `npm run build` writes `dist/`; it is not required for no-output type checking.

For visual exports, every page must have the same raster dimensions, ≤1% normalized mean RGB error overall and ≤6% on the union of foreground pixels. The foreground check avoids approving mostly-white pages with missing text. Those thresholds check WordCraft rendering only, not all Word implementations. The demo writes its actual measured error to `output/verification.json`.

See [`test/chatgpt-evaluation.md`](test/chatgpt-evaluation.md) for **Desktop** install/setup/persistence/accessibility and document acceptance prompts. Automated tests do **not** establish real Desktop installation/UI acceptance. Desktop setup, host file reachability, live OAuth and Microsoft Word rendering still require testing in your own accounts/apps; no such acceptance run is claimed here.

## References

- [OpenAI: build an MCP server](https://developers.openai.com/plugins/build/mcp-server)
- [Connect and test in ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [OpenAI: OAuth and client limitations](https://developers.openai.com/plugins/build/auth)
- [Package a plugin](https://developers.openai.com/plugins/build/plugins)
- [WordCraft CLI and native document model](https://github.com/storytold/wordcraft)
- [Typst](https://github.com/typst/typst)
