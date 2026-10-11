# Providers Tab and Provider Detail Page: UI and Architecture Spec

Extends `personal_ai_gateway_extension_plan.md` (Phase 9 and the dashboard sections) and `personal_ai_gateway_master_plan.md`. It describes a categorized **Providers** page and a per-provider **detail page**, modeled on the four screenshots you shared, adapted to this gateway's architecture, security rules, and scope.

**Contents**

1. What the screenshots show and what we adopt
2. Provider categories: what we support and what we don't
3. Provider metadata (the source of every card and category)
4. Providers page spec
5. Provider detail page spec
6. Auth types and the connection lifecycle (API key, official OAuth, cloud credentials, local)
7. Data model changes
8. API additions
9. Security and implementation rules
10. Implementation phases (9A to 9G)
11. Test plan and acceptance criteria
12. Risks and open decisions

---

## 1. What the screenshots show and what we adopt

**Providers page**

- Header with title, breadcrumb, quick-nav (Ctrl+K), language, theme, and health indicator.
- Two search boxes: by provider name and by model name.
- View toggles (All, Configured, Compact) and actions: Onboarding Wizard, Import from file, Test All.
- Category chips with `configured/total` counts (Total, OAuth, IDE, Free Tier, No Auth, Upstream Proxy, API Key, Compatible, Web Cookie, Search, Web Fetch, Audio, Local, Cloud Agent) and a media row (Image, Video, Music, Text to Speech, Speech to Text, Embedding).
- One section per category with a description, a section-level Test All, and "Add compatible endpoint" buttons.
- Cards in a 4-column grid: icon, name, tags, an info icon with colored dots, connection status ("No connections", "1 Connected", "Disabled"), an enable toggle, and a Test button. Disabled cards are dimmed.

**Provider detail page**

- Back link, title, connection count, and a provider-specific toggle ("Anonymous fallback").
- **Connections** panel: add, bulk select, search, status filters (All, Active, Error, Banned, Credits Exhausted), per-row priority arrows, masked identity, status chip, retest, enable toggle, edit, delete.
- **Available Models** panel: import from `/models`, auto-fetch and auto-sync toggles, filters (visible or hidden, free or paid, free first, auto-hide failed), test all, hide all, "4/19 active" counter, and model cards with per-model test, visibility eye, and a Compatibility button.
- **Custom Models** form: model ID, display name, API format, target format, supported-endpoint checkboxes, vision flag, and a list of added models.
- **Playground**: model picker, key picker, and a chat area.

**Decisions**

| Screenshot element | Decision | Notes |
|---|---|---|
| Two search boxes (provider, model) | **Adopt** | Model search is server-side and debounced |
| All / Configured / Compact views | **Adopt** | Persisted per viewer, URL-addressable |
| Category chips with `configured/total` | **Adopt** | Categories derived from preset metadata (§3) |
| Media filter row | **Adapt** | Capability filters; only capabilities the gateway actually serves are enabled, the rest are shown disabled as "not supported yet" |
| Onboarding Wizard | **Adopt** | Guided add, test, import models, optional combo (§4.6) |
| Import from file | **Adapt, later** | Non-secret configuration only; credentials never imported from files by default (Phase 9G) |
| Test All | **Adopt, bounded** | Concurrency limit, cost-free tests by default (§4.7) |
| Section per category with description | **Adopt** | |
| Add OpenAI/Anthropic Compatible | **Adopt, gated** | Needs the SSRF defenses (§2.3) |
| Card: info icon and colored dots | **Adopt** | Info icon opens notices (data policy, terms, quirks); dots are tags with a legend |
| Enable toggle and Test on cards | **Adopt** | |
| Connections table with priority, filters, retest | **Adopt** | Priority drives the existing account ordering |
| Available Models with import, sync, filters, visibility | **Adopt** | Maps to the model catalog |
| Custom Models form | **Adopt** | Endpoint checkboxes limited to supported endpoints |
| Playground | **Adopt** | Server-side, through the real routing path (§5.5) |
| "Official supporter" badge | Skip | Marketing, not functional |
| Anonymous (keyless) fallback | **Defer** | Optional per-preset flag, default off |
| Provider Proxy / Distribute Proxies | **Skip** | Outbound proxy rotation adds SSRF and terms-of-service risk |
| IDE keychain import, Web Cookie, subscription-OAuth categories | **Not built** | See §2.2 |
| Search, Web Fetch, Cloud Agent categories | Skip | Not model-provider connections |

Build the look and behavior independently. Do not copy another project's code, icons, or provider logos. Use your own icon set and a monogram fallback for provider logos, and check trademark and license terms before using real logos.

---

## 2. Provider categories: what we support and what we don't

### 2.1 Categories we build

| Category | Auth type | What it is | Phase |
|---|---|---|---|
| **API Key** | `api_key` | Official provider APIs (OpenAI-compatible or native) using a secret key | 9B onward |
| **OAuth (official)** | `oauth2_pkce` | Providers that officially offer OAuth 2.0 authorization for API access. Sign in once; the gateway refreshes tokens | 9E |
| **Cloud credentials** | `cloud_credentials` | Cloud platforms with multi-field credentials (for example AWS access keys, a Google service-account JSON, or Azure endpoint plus key). Needs native adapters | On demand |
| **Compatible (custom endpoint)** | `api_key` or `none` | Your own OpenAI-compatible or Anthropic-compatible URL | 9F, gated |
| **Local / self-hosted** | `none` or `api_key` | Ollama, LM Studio, vLLM and similar. Only meaningful if the gateway can reach them (see §2.3) | 9F, gated |

**Cross-cutting filters (not categories):** *Free tier* (a preset tag; free tiers change, so the UI says "reported free tier, verify with the provider"), and capability filters (Chat, Embedding, and later Image, Audio, and so on).

The category set is **data-driven**: it comes from preset metadata, so adding a category later does not require rewriting the page.

### 2.2 Categories we do not build, and why

You asked for OAuth "and other" categories. The screenshots include three groups I recommend **not** implementing:

| Group | Why not |
|---|---|
| **Web Cookie providers** (consumer chat sites accessed with browser session cookies or web tokens) | They impersonate a logged-in browser to use a consumer product programmatically. That typically breaks the service's terms, risks account bans, depends on reverse-engineered and unstable protocols, and means storing session credentials with broad account access on a remote server. I won't design this one |
| **Subscription OAuth through coding-tool clients** (Claude Code, Codex, Copilot, Cursor, and similar) | Those tokens are issued for the vendor's own client. Reusing them through a third-party gateway usually falls outside the terms of the subscription, and the flows are not official API access. Check each vendor's terms; I would not build it by default |
| **IDE keychain import** | Reads credentials out of editors' local keychains. It only works when the gateway runs on the same machine as the IDE, and it moves subscription tokens into the gateway |

The architecture does not hard-code this: `authType` is an extensible enum, and the category list is metadata. If you later decide to add a category after reviewing its terms yourself, it is an additive change. But it is outside this plan, and I would not add it silently.

**What to do instead for more capacity:** add more official API-key providers with real free tiers (Phase 9 waves), use official OAuth where a provider offers it, and use combos for fallback across them.

### 2.3 Local and custom endpoints depend on where the gateway runs

The screenshots show a gateway running on `localhost`. Your master plan deploys to Render. That matters:

- A hosted gateway **cannot reach `localhost` services** on your machine (Ollama and similar) without a tunnel or VPN, and the SSRF rules deliberately block private and loopback addresses.
- Therefore the **Local** category and **custom endpoints** stay hidden by default on a hosted deployment. They can be enabled only with an explicit host allowlist setting (for example `CUSTOM_ENDPOINT_ALLOWLIST`) plus the full SSRF defenses from master plan §6.8 (HTTPS and port rules, DNS validation with IP pinning, no redirects).
- If you run the gateway locally, private addresses are allowed only for hosts you list explicitly.

Decide which deployment mode you want (see §12) before Phase 9F.

---

## 3. Provider metadata (the source of every card and category)

All presets live in code (`providers/presets.ts`), as in the master plan. Extend the preset schema:

```ts
interface ProviderPreset {
  id: string;                      // stable slug, used in URLs: /dashboard/providers/:id
  name: string;
  icon?: string;                   // optional asset key; UI falls back to a monogram
  category: 'api_key' | 'oauth' | 'cloud' | 'compatible' | 'local';
  authType: 'api_key' | 'oauth2_pkce' | 'cloud_credentials' | 'none';
  credentialFields: CredentialField[];   // drives the add-connection form
  oauth?: { authorizeUrl; tokenUrl; scopes; redirectPath; refreshStrategy };
  baseUrl: string;                 // fixed for non-compatible presets
  endpoints: ('chat' | 'embeddings')[]; // only endpoints the gateway serves
  tags: ('free_tier')[];
  notices: Notice[];               // data policy, terms, quirks; shown behind the info icon
  docsUrl?: string;
  rateLimitScope: 'model' | 'account';
  supports: { params; tools; vision; jsonMode };
  discovery: { modelsEndpoint: boolean };
  defaultModels: ModelSeed[];
}
```

**Derived values (no database needed)**

- Category chip count = `configured / total`, where *total* is the number of presets in that category and *configured* is the number with at least one enabled connection. The **Total** chip counts all presets.
- A card's status comes from the account summary (§8): `not configured`, `connected (N)`, `disabled`, `error`, `needs re-auth`, `rate limited`, or `quota exhausted`.
- The colored dots on a card are tags (category and free tier), and the page includes a small legend. The info icon appears only when the preset has notices.

---

## 4. Providers page spec

### 4.1 Layout

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Providers  · Manage your AI provider connections            [Ctrl+K] EN ◐ ✓ │
│ Dashboard > Providers                                                        │
├──────────────────────────────────────────────────────────────────────────────┤
│ [🔍 Search providers…        ] [🔍 Search by model…      ]                   │
│ View: (All) (Configured) (Compact)   [Onboarding Wizard] [Import] [Test All] │
│                                                                              │
│ (Total 9/60) (API Key 6/40) (OAuth 1/4) (Compatible 0/0) (Local 0/0)         │
│ (Free tier 4/25)                                                             │
│ CAPABILITY: (Chat) (Embedding) [Image ✕ not supported yet] …                 │
├──────────────────────────────────────────────────────────────────────────────┤
│ API Key Providers  6/40                    [Test All]                        │
│ Official provider APIs authenticated with your key.                          │
│ ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌────────────┐                  │
│ │ ◉ Name  ⓘ •│ │ ◉ Name   • │ │ ◉ Name  ⓘ •│ │ ◉ Name   • │                  │
│ │ [Chat]     │ │ [Chat]     │ │ [Chat][Emb]│ │ [Chat]     │                  │
│ │ 1 Connected│ │ No conn.   │ │ Disabled   │ │ ⚠ Error    │                  │
│ │ (toggle)▶Test│ │        ▶Test│ │ (toggle)▶  │ │ (toggle)▶  │                  │
│ └────────────┘ └────────────┘ └────────────┘ └────────────┘                  │
│ OAuth Providers  1/4  … (same grid)                                          │
│ Compatible Endpoints (only when enabled)  [Add OpenAI-compatible] [Add Anthropic-compatible]
└──────────────────────────────────────────────────────────────────────────────┘
```

- Sections render in a fixed order: API Key, OAuth, Cloud, Compatible, Local. Empty or disabled categories are hidden, not shown as empty.
- The grid is 4 columns on wide screens, 2 on tablets, 1 on phones. Compact mode shrinks cards to a single line (icon, name, status dot, toggle).
- Clicking a card (anywhere except the toggle, Test button, or info icon) opens `/dashboard/providers/:id`.

### 4.2 Search and filters

- **Provider search:** client-side, case-insensitive match on name, ID, and tags.
- **Model search:** server-side `GET /api/admin/models/search?q=` (debounced 250 ms, minimum 2 characters, capped at 50 results). Matching providers stay visible and show the matching model names on the card.
- **Category chip:** scrolls to that section or filters to it (filter mode); chips show `configured/total`.
- **Capability chips:** filter by supported endpoint. Chips for capabilities the gateway does not serve yet are visible but disabled, with a tooltip.
- **View:** All, Configured (only presets with at least one connection), Compact.
- **State is in the URL** (`?q=&model=&category=&cap=&view=`) so a view can be bookmarked or shared, and in per-viewer storage for defaults (wrapped in try/catch).

### 4.3 Card anatomy and states

| Element | Behavior |
|---|---|
| Icon | Provider asset or monogram fallback |
| Name | Truncates with a tooltip |
| Capability tags | `Chat`, `Embedding`, and others from `endpoints` |
| Info icon ⓘ | Appears when the preset has notices; opens a popover (data policy, terms note, quirks) |
| Colored dots | Category and free-tier tags; legend explains them |
| Status line | One of the states below |
| Toggle | Enables or disables **all** connections for the provider; disabled when there are no connections |
| Test | Runs a connection test for the provider's connections (§4.7) |

| State | Appearance |
|---|---|
| Not configured | "No connections", neutral |
| Connected | "N Connected", green indicator |
| Disabled | Dimmed card, "Disabled" |
| Error | Red outline, short error category (for example "Auth failed") |
| Needs re-auth | Amber badge with a Reconnect action (OAuth) |
| Rate limited | Amber badge with the cooldown countdown |
| Quota exhausted | Amber badge with reset time when known |
| Testing | Spinner on the Test button; card stays interactive |

### 4.4 Section header

Title, `configured/total`, a one-line description from category metadata, and a **Test All** for that category. The Compatible section also hosts the *Add OpenAI-compatible* and *Add Anthropic-compatible* buttons (shown only when custom endpoints are enabled).

### 4.5 Loading, empty, and error states

- Loading: skeleton grid. Empty search: "No providers match" with a clear-filters action. API error: inline error with Retry.
- A single `GET /api/admin/providers/summary` call feeds all cards; presets come from a cached `GET /api/admin/provider-presets`. No per-card requests.
- Performance with hundreds of presets: lightweight cards, `content-visibility: auto` on sections, lazy-loaded icons, and collapsed sections by default when more than about 60 cards would render.

### 4.6 Onboarding wizard

1. **Goal:** free models, pay-as-you-go, or self-hosted (self-hosted shown only if enabled).
2. **Provider:** a filtered list with notices and data policy visible.
3. **Connect:** the credential form for the preset's auth type (API key fields, or a Connect button for OAuth).
4. **Test:** a connection test with a clear result.
5. **Models:** import the model list and choose which to make visible.
6. **Use it:** optionally add the provider to a combo, and show the base URL and a copyable example call (with a placeholder, not a real key).

### 4.7 Test and Test All

- A provider test defaults to a **cost-free check** (model listing or an authentication check). If a provider offers neither, the UI offers an explicit one-token completion test and labels it as a billable call.
- **Test All** runs with a concurrency limit (default 3), a per-provider timeout (10 s), a hard cap on providers per run, and is cancelable. Results appear incrementally and are stored as `last_test_status` and `last_test_at`, never as logs of prompts.
- Section-level Test All tests only that category's connected providers.

### 4.8 Import from file (Phase 9G)

Imports **non-secret** configuration (visible models, custom models, priorities, combo definitions). Credentials are never read from files by default; connections arrive disabled with "needs credential". Validation shows a preview and conflicts before anything is applied.

---

## 5. Provider detail page spec

Route: `/dashboard/providers/:presetId`. Unknown IDs show a not-found state with a link back.

### 5.1 Layout

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ← Back to Providers                                                          │
│ Provider name          1 connection                         [docs ↗] [notices]│
│ (optional preset-specific panel, for example keyless tier toggle)            │
├──────────────────────────────────────────────────────────────────────────────┤
│ Connections                                         [Retest all]   [+ Add]   │
│ [☐ 1 account] [🔍 Search accounts…] (All)(Active)(Error)(Quota)(Disabled)    │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ ☐ ▲▼ #1  vid****@***.com  [connected]   Retest  (toggle) ✎ 🗑            │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
├──────────────────────────────────────────────────────────────────────────────┤
│ Available Models   [Import from /models] [Auto-fetch ◯] [Auto-sync ◯]        │
│ [Filter models…] (Visible)(Hidden)(All) (Free)(Paid)(All) [Free first]       │
│ [☐ Auto-hide failed] [Test all models] [Hide all]            4/19 active     │
│ ┌────────────────────┐ ┌────────────────────┐                                │
│ │ provider/model-id  │ │ provider/model-id  │   ▶ test  👁 visibility        │
│ │ [CUSTOM] [Free]    │ │ [Chat] [Vision?]   │   [Compatibility] ⧉ copy       │
│ └────────────────────┘ └────────────────────┘                                │
├──────────────────────────────────────────────────────────────────────────────┤
│ Custom Models                                                                │
│ Model ID [__________] Display name [______] [+ Add]                          │
│ API format [Chat Completions ▾]  Endpoints: ☑ Chat ☐ Embeddings   ☐ Vision   │
│ (list of custom models: ✎ Compatibility 👁 🗑)                               │
├──────────────────────────────────────────────────────────────────────────────┤
│ Playground   Model [▾]   Key [▾]                                             │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ Send a message to start the conversation                                 │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 Connections panel

- **Add** opens a dialog whose form is generated from the preset's `credentialFields` (API key), or a **Connect** button (OAuth), or a multi-field form (cloud credentials). Secrets are write-only: after saving, only a masked identity or label is shown.
- **Columns per row:** select checkbox, reorder handles, priority number, label or masked identity, status chip, last test time, Retest, enable toggle, Edit, Delete. The priority shown is the account `priority` that the router already uses; reordering saves atomically.
- **Filters:** All, Active, Error, Quota exhausted, Disabled, plus an account search. (There is no "Banned" filter; account-level provider suspensions appear as `Auth failed` with the provider's error category.)
- **Bulk actions:** enable, disable, retest, delete (with confirmation).
- **Status chip values:** `connected`, `error`, `auth_failed`, `needs_reauth`, `rate_limited` (with countdown), `quota_exhausted` (with reset time when known), `disabled`, `unknown`.
- OAuth rows also show token expiry state ("expires in 2 h", "refreshing", "needs reconnect").
- Editing never reveals the stored secret; it offers "Replace credential".

### 5.3 Available Models panel

- **Import from /models** (admin action): fetches the provider's model list (bounded time and size), shows a diff (new, removed, changed) and lets you apply it. Only enabled for presets with `discovery.modelsEndpoint`.
- **Auto-fetch / Auto-sync:** per-provider toggles stored in `provider_settings`. Auto-sync runs on a schedule while the instance is warm (at most once per interval, jittered, never on the request path) and only applies **additive** changes automatically; removals are flagged for review.
- **Filters:** visible, hidden, all; free, paid, all; "Free first" sort; "Auto-hide failed models". *Free* means known price `0`; models with unknown price show **Unknown price**, never "Free".
- **Model card:** ID, source tag (`DEFAULT`, `DISCOVERED`, `CUSTOM`), capability tags (tri-state: yes, no, unknown), per-model **Test** (play icon), **visibility** (eye), **Compatibility** (dialog), copy ID. The counter "N/M active" counts visible and enabled models.
- **Compatibility dialog:** per-model overrides for capabilities (chat, stream, tools, vision, JSON), unsupported parameters, and context and max output limits. It writes the same fields the router and API contract already use (`capabilities`, `supports`, `context_limit`, `max_output_tokens`).
- **Test all models:** bounded concurrency, minimal cost-labeled completion tests, results stored as `last_test_*`, with optional auto-hide on failure (never auto-delete).
- Hidden models are excluded from `/v1/models` and from combo pickers.

### 5.4 Custom Models panel

Fields: Model ID (required, validated), Display name (optional), API format (Chat Completions now), supported endpoints (only endpoints the gateway serves are selectable; others are shown disabled), and a **Vision capable** checkbox that sets the `vision` capability. Saved models appear in the list and in the model grid with the `CUSTOM` tag. Validation rejects IDs that collide with an existing model of the same provider, and IDs containing characters the resolver cannot represent.

### 5.5 Playground

- Choose a model from this provider and (optionally) a gateway key scope; send messages and see the response, with streaming.
- It runs **server-side through the real routing path** using an internal playground identity, not a gateway key delivered to the browser. The browser never receives a gateway key or provider credential.
- It shows the `x-gateway-*` response headers (provider, model, attempts) and token usage when reported.
- Limits: capped message size and `max_tokens`, one in-flight request at a time, and an explicit cost notice before the first billable call in a session. Prompts and responses are kept only in the browser tab's memory; usage events record metadata with `source = playground`.

---

## 6. Auth types and the connection lifecycle

### 6.1 Auth strategy abstraction

```ts
interface AuthStrategy {
  type: 'api_key' | 'oauth2_pkce' | 'cloud_credentials' | 'none';
  validate(input: unknown): ParsedCredential;        // Zod, per preset credentialFields
  applyToRequest(cred: Credential, req: OutboundRequest): void; // inside the adapter call
  describe(cred: Credential): { maskedIdentity: string };       // safe to show
}
```

- Adapters still own provider-specific authentication and protocol (invariant I-4). Strategies only supply credential parsing, masking, and, for OAuth and cloud credentials, token and signing helpers.
- All credentials are stored with the existing AES-256-GCM scheme (AAD binds account ID and key version). OAuth stores access and refresh tokens as one encrypted blob; non-secret metadata (scopes, expiry time, masked identity) goes in `oauth_meta`.

### 6.2 Official OAuth flow (Authorization Code with PKCE)

1. **Start:** `POST /api/admin/oauth/:preset/start` (admin session). The server creates a random `state` (128 bit) and a PKCE verifier, stores them with a 10-minute TTL bound to the admin session, and returns the authorization URL (S256 challenge, minimal scopes, redirect URI `PUBLIC_ORIGIN/dashboard/oauth/callback`).
2. **Redirect and return:** the provider redirects the browser back to a **static SPA route**. Because the admin cookie is `SameSite=Strict`, it is not sent on that cross-site navigation, so the route itself requires no session.
3. **Complete:** the SPA page reads `code` and `state`, then calls `POST /api/admin/oauth/complete` with the session cookie (a same-site request, so the cookie is sent). The server validates `state` and the session binding, exchanges the code with the verifier, encrypts and stores the tokens, and creates the connection.
4. **Failure handling:** unknown or expired `state`, mismatched session, or provider error leaves nothing stored and shows a clear message.

### 6.3 Token refresh without breaking the hot path

- **R-1 holds:** the request path never touches the database. A **background refresher** (not the request path) refreshes tokens ahead of expiry (for example five minutes before) and **persists the new tokens first**, then swaps them into the in-memory snapshot. This order matters because providers may rotate refresh tokens: losing a rotated token after a crash would lock the account out.
- Refresh calls are single-flight per account (a lock) with bounded retries and backoff.
- If a token is expired at request time, that attempt fails as an auth error (eligible for fallback), and a refresh is triggered. Repeated refresh failure sets `needs_reauth`, shows a Reconnect action, and the account is skipped by routing.
- Refresh and tokens are never logged.

### 6.4 Connection status model

Existing statuses (`unknown`, `healthy`, `rate_limited`, `auth_failed`, `unavailable`, `disabled`) gain `needs_reauth` and `quota_exhausted`.

| Status | Set by | Cleared by |
|---|---|---|
| `healthy` | Successful test or request | n/a |
| `rate_limited` | `429` classification (cooldown) | Cooldown expiry |
| `quota_exhausted` | Provider error codes that indicate exhausted credits or quota | Reset time if known, or a manual retest |
| `auth_failed` | `401` or `403` on an API key | Credential edit or a successful retest |
| `needs_reauth` | OAuth refresh failure | Successful reconnect |
| `unavailable` | Repeated 5xx or timeouts | Successful probe or request |
| `disabled` | The admin | The admin |

### 6.5 Other auth types

- **Cloud credentials:** per-field forms (secrets write-only), validated by the preset's schema; requests are signed inside a native adapter. Not part of the first waves.
- **None:** used for keyless or local endpoints; still bound by the SSRF and allowlist rules (§2.3).

---

## 7. Data model changes (expand-only)

| Table | Change |
|---|---|
| `provider_accounts` | Add `auth_type`, `oauth_meta` (jsonb, non-secret), `masked_identity` (text), `last_test_at`, `last_test_status`, `last_error_category`; extend `status` with `needs_reauth` and `quota_exhausted`; `priority` already exists |
| `models` | Add `visible` (bool, default true), `api_format` (text, default `chat_completions`), `supported_endpoints` (jsonb), `last_test_at`, `last_test_status`; `source` gains `default` |
| `provider_settings` (new) | `provider` (preset ID), `auto_fetch_models`, `auto_sync_models`, `auto_hide_failed_models`, `notice_ack` (jsonb), `updated_at` |
| `oauth_flows` (new, short-lived) | `state`, `preset`, `pkce_verifier_enc`, `session_id`, `expires_at`; rows deleted on completion or expiry |

All changes are additive, with defaults that preserve current behavior, and ship through the controlled migration step.

---

## 8. API additions

All admin routes keep session authentication, the `Origin` check, Zod validation, and the audit log.

| Route | Purpose |
|---|---|
| `GET /api/admin/provider-presets` | Presets with category, tags, endpoints, notices, credential fields (no secrets); cacheable |
| `GET /api/admin/providers/summary` | Per preset: connection counts, aggregate status, enabled flag, last test; one call for the whole page |
| `GET /api/admin/models/search?q=` | Bounded model search across all providers |
| `POST /api/admin/providers/test-all` | Starts a bounded test run (optional `category` or `ids`); returns a run ID |
| `GET /api/admin/providers/test-runs/:id` | Incremental results; `DELETE` cancels |
| `POST /api/admin/providers/:preset/accounts` | Create a connection (API key or cloud credentials) |
| `PATCH /api/admin/accounts/:id` | Edit label, enabled, replace credential |
| `PUT /api/admin/providers/:preset/accounts/order` | Atomic reorder (priority) |
| `POST /api/admin/accounts/bulk` | Enable, disable, retest, delete a selection |
| `POST /api/admin/accounts/:id/test` | Retest one connection |
| `POST /api/admin/oauth/:preset/start`, `POST /api/admin/oauth/complete` | OAuth flow (§6.2) |
| `POST /api/admin/providers/:preset/models/import` | Preview and apply a discovered model diff |
| `PATCH /api/admin/models/:id` | Visibility, capabilities, limits, pricing |
| `POST /api/admin/models/:id/test`, `POST /api/admin/providers/:preset/models/test-all` | Model tests (bounded) |
| `POST /api/admin/models/custom` | Add a custom model |
| `PATCH /api/admin/providers/:preset/settings` | Auto-fetch, auto-sync, auto-hide |
| `POST /api/admin/playground` | Server-side chat through the routing path (streaming supported) |

---

## 9. Security and implementation rules

These extend rules R-1 to R-44.

| ID | Rule |
|---|---|
| R-45 | Credentials are write-only in the UI and API. Only masked identity or a label is ever returned or displayed. |
| R-46 | OAuth uses PKCE with S256, a server-stored `state` bound to the admin session, minimal scopes, and an exact redirect URI. Tokens are encrypted like other credentials and never logged. |
| R-47 | Token refresh runs off the request path and persists rotated tokens before swapping them into memory. |
| R-48 | Tests default to cost-free checks. Any billable test is labeled and confirmed. |
| R-49 | Bulk and "test all" operations have concurrency limits, per-item timeouts, an overall cap, and are cancelable. |
| R-50 | The Playground runs server-side through the real routing path and never delivers a gateway key or provider credential to the browser. |
| R-51 | Categories and cards are generated from preset metadata. Adding a provider never requires editing the page components. |
| R-52 | The page only offers what the gateway serves: unsupported capabilities are visibly disabled, never silently listed as working. |
| R-53 | Import and export exclude secrets by default. Imported connections arrive disabled. |
| R-54 | A new auth category requires an ADR that records its terms-of-service and security review. |
| R-55 | Custom and local endpoints stay behind the SSRF defenses and an explicit host allowlist. |

Existing UI rules still apply: every list paginated or bounded, four states per page (loading, empty, success, error), no polling faster than 30 seconds, no secrets in the browser.

---

## 10. Implementation phases (sub-phases of Phase 9)

Effort is in days of focused solo work. Each sub-phase ships behind the existing feature flag until its exit checklist passes.

### Phase 9A: Metadata and summary APIs (2 days)

| # | Task | Details |
|---|---|---|
| 9A.1 | Preset schema extension | Fields from §3 with Zod validation at startup (a bad preset fails the build, not production) |
| 9A.2 | Category and notice metadata | Category descriptions, notice types, tags |
| 9A.3 | Presets and summary endpoints | `provider-presets` (cacheable) and `providers/summary` |
| 9A.4 | Migrations | Expand-only changes from §7 |
| 9A.5 | Status model | Add `needs_reauth` and `quota_exhausted`, with error classification for quota-exhausted responses per preset |

**Exit:** endpoints return correct counts for a seeded dataset; migrations apply and the previous code still runs; golden fixtures unchanged.

### Phase 9B: Providers page (4 days)

| # | Task | Details |
|---|---|---|
| 9B.1 | Page shell and routing | Header, breadcrumb, URL-addressable filters |
| 9B.2 | Toolbar | Provider search, model search (server-side), view toggle, capability chips (unsupported disabled) |
| 9B.3 | Category chips | `configured/total`, scroll or filter behavior |
| 9B.4 | Sections and cards | All card states, tags, legend, notices popover, toggle, Test |
| 9B.5 | Test and Test All | Bounded run, incremental results, cancel; per-section Test All |
| 9B.6 | States and performance | Skeletons, empty and error states, sections collapsed above the size threshold, no per-card requests |

**Exit:** page renders hundreds of presets smoothly; filters and counts are correct; unsupported capabilities disabled; keyboard and screen-reader basics pass.

### Phase 9C: Provider detail page, connections (4 days)

| # | Task | Details |
|---|---|---|
| 9C.1 | Route and header | Not-found state, notices, docs link |
| 9C.2 | Connections list | Status chips, filters, search, bulk select, retest, toggle |
| 9C.3 | Add and edit dialogs | Generated from `credentialFields`; write-only secrets; replace-credential flow |
| 9C.4 | Priority reordering | Atomic reorder endpoint and drag or arrow controls |
| 9C.5 | Bulk actions | Enable, disable, retest, delete with confirmation |

**Exit:** connections can be added, edited, ordered, retested, and removed; no secret is ever returned; routing honors the new order (verified with a router test).

### Phase 9D: Models, custom models, and playground (5 days)

| # | Task | Details |
|---|---|---|
| 9D.1 | Models panel | Filters, counter, visibility, free versus unknown price, free-first sort |
| 9D.2 | Import and sync | Diff preview, apply, auto-fetch and auto-sync (additive only), removals flagged |
| 9D.3 | Compatibility dialog | Capabilities, parameter support, limits writing to the existing fields |
| 9D.4 | Model tests | Per-model and test-all, bounded, cost-labeled, auto-hide-on-failure option |
| 9D.5 | Custom models | Form, validation, collision checks, supported endpoints only |
| 9D.6 | Playground | Server-side route, streaming, header display, limits and cost notice |

**Exit:** hidden models disappear from `/v1/models` and pickers; custom models route correctly; the playground works without exposing keys; imports never delete without review.

### Phase 9E: Official OAuth (first provider) (4 days)

Start only when you have chosen a provider that officially offers OAuth for API access.

| # | Task | Details |
|---|---|---|
| 9E.1 | OAuth flow | Start, static callback route, complete; `oauth_flows` with TTL; PKCE S256; exact redirect URI |
| 9E.2 | Token storage | Encrypted blob plus non-secret `oauth_meta` |
| 9E.3 | Background refresher | Single-flight, refresh-ahead, persist before swap, bounded backoff |
| 9E.4 | Status and UI | Expiry display, Reconnect, `needs_reauth` handling |
| 9E.5 | Docs and ADR | Record the provider's terms review and scopes |

**Exit:** a full connect, refresh, and reconnect cycle works against the real provider; refresh never runs on the request path; token rotation survives a restart; no tokens in logs.

### Phase 9F: Compatible endpoints and local providers (gated; 4 days)

Only after the SSRF defenses (master plan §6.8) are implemented and tested.

| # | Task | Details |
|---|---|---|
| 9F.1 | Defenses | HTTPS and port rules, DNS validation with IP pinning, no redirects, response caps, host allowlist |
| 9F.2 | Add-compatible dialogs | OpenAI-compatible and Anthropic-compatible, with a test-connection step that shows the resolved address |
| 9F.3 | Local category | Visible only when enabled and allowlisted |

**Exit:** blocked ranges (loopback, private, link-local, metadata, IPv6, IPv4-mapped) are rejected by tests; rebinding test passes; nothing is reachable that is not allowlisted.

### Phase 9G: Onboarding wizard and import/export (3 days)

| # | Task | Details |
|---|---|---|
| 9G.1 | Wizard | The six steps in §4.6 |
| 9G.2 | Export | Non-secret configuration |
| 9G.3 | Import | Preview, conflict handling, connections arrive disabled and credential-less |

**Exit:** a new user can add a provider, test it, import models, and add it to a combo from the wizard; export contains no secrets (verified by a test).

---

## 11. Test plan and acceptance criteria

| Area | Tests |
|---|---|
| Metadata | Preset schema validation; category counts for a seeded dataset; notices present only where defined |
| Providers page | Provider and model search; chip filters; view modes; URL state round-trip; unsupported capability chips disabled; all card states; Test All concurrency cap, cancel, and incremental results |
| Detail page | Add, edit, reorder, bulk actions; secrets never present in any response; status filters; priority change affects routing (router test) |
| Models | Import diff and apply; additive-only auto-sync; free versus unknown price display; hidden models absent from `/v1/models`; custom model collisions; compatibility overrides honored by the planner |
| Playground | Streams through the real path; no key or credential reaches the browser; limits enforced; usage recorded as `source = playground` without content |
| OAuth | State and PKCE validation; callback with expired or foreign state rejected; refresh-ahead; rotated token persisted before swap (crash-injection test); `needs_reauth` after repeated failure |
| Security | Credential write-only behavior; redaction in logs; Origin checks on all new routes; bulk limits |
| Accessibility | Keyboard navigation for cards, dialogs, and reordering; focus management; labels on icon buttons; contrast in both themes |
| Performance | Render time with several hundred presets; no per-card network calls; model search latency under load |
| E2E (Playwright) | Add a provider through the wizard, test it, import models, hide one, reorder two connections, send a playground message |
| Regression | Existing golden fixtures and test suite unchanged and passing; record real results for the suite, lint, typecheck, and build |

**Acceptance:** the page matches the behavior in §4 and §5, every control either works or is visibly disabled with a reason, and no secret appears in any response, log, or screenshot.

---

## 12. Risks and open decisions

| Risk | Mitigation |
|---|---|
| Pressure to add web-cookie, IDE, or subscription categories | Documented non-goals (§2.2), R-54 requires an ADR with a terms and security review |
| OAuth refresh-token rotation causing lockouts | Persist-before-swap ordering and a crash-injection test |
| `SameSite=Strict` breaking the OAuth return | Static callback route plus a same-site completion call (§6.2) |
| Hundreds of cards slowing the page | One summary call, lightweight cards, collapsed sections, `content-visibility` |
| Test All causing cost or rate-limit trouble | Cost-free default tests, concurrency cap, per-item timeouts, cancel |
| Playground leaking keys or prompts | Server-side execution, no key delivery, metadata-only usage records |
| Local and custom endpoints creating SSRF holes on a hosted deployment | Hidden by default, explicit allowlist, defenses implemented and tested first |
| Free-tier labels going stale | Wording "reported free tier, verify", dated metadata, conformance re-checks |
| Trademark or license issues with logos and copied designs | Original icon set and monograms; independent implementation |

**Decisions I need from you**

1. **Where does the gateway run?** The screenshots show `localhost`. If you will self-host locally, Local providers become useful. If it stays on Render, Local and custom endpoints stay off by default.
2. **Which provider do you want first for official OAuth?** I'd only start Phase 9E once a provider with official OAuth API access is chosen.
3. **Do you accept the exclusions in §2.2?** If you disagree on any of them, treat it as a separate decision with its own terms review; I haven't designed those categories.
4. **Is the playground a billable-call risk you accept?** If not, restrict it to free-tier models only.
