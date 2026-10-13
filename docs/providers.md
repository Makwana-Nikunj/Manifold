# Provider Catalog, Capabilities Matrix & Onboarding Guide

This document maintains the curated provider catalog, verified capability matrix, and the mandatory 9-point onboarding checklist (§6.13) for all providers supported by the Personal AI Gateway.

---

## 1. Provider Onboarding Checklist (§6.13)

Before adding or merging any provider preset into the gateway, all 9 verification items must be verified and documented:

1. **Terms of Service & Gateway Permissibility:** Terms explicitly permit API access via gateway/proxy mechanisms and multi-account keys.
2. **Authentication Style & Fixed Base URL:** Authentication header format (`Bearer <key>` vs `x-api-key`) and canonical base URL (`https://.../v1`).
3. **Model List Endpoint & Identifier Format:** Endpoint availability (`GET /v1/models`) and model identifier formats (e.g., bare `gpt-4o` vs namespaced `meta-llama/llama-3.3-70b-instruct`).
4. **Streaming Protocol & Usage Chunk Reporting:** SSE compliance (`data: { ... }`, `data: [DONE]`), and whether token usage is reported in the final stream chunk (`stream_options: { include_usage: true }`).
5. **Supported Capabilities & Modalities:** Chat, streaming, function calling / tool calls (`tools`), structured JSON outputs (`response_format: { type: "json_object" }`), and multimodal inputs (`image_url`).
6. **Rate Limit Semantics (`rateLimitScope`):** Header conventions (`retry-after`, `x-ratelimit-reset`), and whether limits are enforced per-account (`account`) or per-account-per-model (`account_model`).
7. **Error Response Format:** Error payload envelope (`{ error: { message, code, type } }`) and mapping to gateway error classifications.
8. **Free Tier & Operational Stability:** Quotas, known SLA, cold start behaviors, or instability patterns.
9. **Data Retention & Privacy Policy (`dataPolicyNote`):** Explicit declaration of whether customer prompts/completions are retained, logged, or used for model training.

---

## 1.1 OAuth Provider Eligibility Gate (G-1 to G-11)

Before scheduling any OAuth provider for implementation (Tier O or Tier D), every gate item below must be verified and recorded in an ADR (`docs/adr/ADR-003-oauth-<preset>.md`):

| # | Question | Evidence Needed |
|---|---|---|
| **G-1** | Does the provider officially offer OAuth for API access (not only for its own client)? | Link to current documentation |
| **G-2** | Can you register your own client and exact redirect URI (`PUBLIC_ORIGIN/dashboard/oauth/callback`), or use a documented RFC 8628 device flow? | Documentation plus a registered client |
| **G-3** | Do terms allow API use through a gateway/proxy, and multiple accounts if intended? | Dated terms review |
| **G-4** | Which scopes are needed, and are they minimal? | Explicit scope list |
| **G-5** | Token lifetime, refresh token availability, and rotation behavior | Official documentation, verified via live/mock tests |
| **G-6** | Is there a token revocation endpoint? | Official documentation |
| **G-7** | How is account identity determined (stable subject, email)? | Sanitized sample response |
| **G-8** | Does an OAuth access token work against the inference API, and with which request schema and streaming format? | Conformance fixtures plus live smoke test |
| **G-9** | Data policy: are prompts retained or used for training? | Dashboard policy notice |
| **G-10** | Which connection method is actually needed? Does a plain API key already cover the need? | Decision note (if API key works, prefer API key preset) |
| **G-11** | Does the deployment fit the method? (Local CLI or keychain import incompatible with remote gateway deployments). | Deployment fit note |

---

## 2. Verified Capabilities Matrix (Wave 1)

| Provider | Preset ID | Base URL | Auth Header | Rate Limit Scope | Chat | Stream | Tools | Vision | JSON Mode | Data Policy Note | Conformance Date |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **OpenAI** | `openai` | `https://api.openai.com/v1` | Bearer | `account` | Yes | Yes | Yes | Yes | Yes | 30-day security retention; no training on API data | 2026-10-11 |
| **Anthropic** | `anthropic` | `https://api.anthropic.com/v1` | x-api-key | `account` | Yes | Yes | Yes | Yes | Yes | Commercial terms; zero training on API data | 2026-10-11 |
| **Groq** | `groq` | `https://api.groq.com/openai/v1` | Bearer | `account_model` | Yes | Yes | Yes | Yes | Yes | Zero data retention; ultra-low-latency LPU inference | 2026-10-11 |
| **DeepSeek** | `deepseek` | `https://api.deepseek.com/v1` | Bearer | `account` | Yes | Yes | Yes | No | Yes | Standard API retention; no training on API inputs | 2026-10-11 |
| **OpenRouter** | `openrouter` | `https://openrouter.ai/api/v1` | Bearer | `account` | Yes | Yes | Yes | Yes | Yes | Upstream-dependent; flags privacy per target provider | 2026-10-11 |
| **Mistral AI** | `mistral` | `https://api.mistral.ai/v1` | Bearer | `account` | Yes | Yes | Yes | Yes | Yes | GDPR compliant; no training on API data | 2026-10-11 |
| **xAI** | `xai` | `https://api.x.ai/v1` | Bearer | `account` | Yes | Yes | Yes | Yes | Yes | Commercial API terms; zero training on API data | 2026-10-11 |
| **Together AI** | `together` | `https://api.together.xyz/v1` | Bearer | `account` | Yes | Yes | Yes | Yes | Yes | Private endpoints; no training on API data | 2026-10-11 |
| **Perplexity** | `perplexity` | `https://api.perplexity.ai` | Bearer | `account` | Yes | Yes | No | No | Yes | Web-search augmented; no training on API data | 2026-10-11 |
| **Ollama** | `ollama` | `http://127.0.0.1:11434/v1` | None | `account` | Yes | Yes | Yes | Yes | Yes | Local inference; 100% private, zero network egress | 2026-10-11 |
| **vLLM** | `vllm` | `http://127.0.0.1:8000/v1` | Bearer | `account` | Yes | Yes | Yes | Yes | Yes | Self-hosted engine; 100% private, zero network egress | 2026-10-11 |
| **LM Studio** | `lmstudio` | `http://127.0.0.1:1234/v1` | None | `account` | Yes | Yes | Yes | Yes | Yes | Local inference; 100% private, zero network egress | 2026-10-11 |

---

## 3. OAuth Provider Catalog & Readiness Matrix

All OAuth-capable presets declare multidimensional manifest metadata (`PresetManifest`):
- **`connectionMethods`:** `authorization_code_pkce`, `device_code_rfc8628`, `api_key`, etc.
- **`lifecycle`:** `refresh_token`, `re_mint_inference_token`, `manual_reauthorization`, etc.
- **`inference`:** `openai_chat_completions`, `openai_responses`, `anthropic_messages`, etc.
- **`readiness`:** 
  - `researched`: Initial research done, gate documentation pending.
  - `auth_implemented`: OAuth/device authorization flow implemented and tested; inference conformance pending.
  - `inference_verified`: Conformance fixtures passing for auth and streaming.
  - `ready`: Fully verified and routable on production.
  - `terms_blocked`: Explicitly blocked by terms of service (Rule R-68).
  - `deprecated`: Obsolete or superseded preset.

| Provider | Preset ID | Auth Type | Connection Method | Lifecycle | Readiness | Policy & Operational Notes |
|---|---|---|---|---|---|---|
| **Fake OAuth PKCE** | `fake-oauth` | `oauth2_pkce` | `authorization_code_pkce` | `refresh_token` | `ready` | Conformance and failure-injection test fixture for PKCE flow with refresh token rotation. |
| **Fake OAuth Device** | `fake-oauth-device` | `oauth2_device` | `device_code_rfc8628` | `refresh_token` | `ready` | Conformance and failure-injection test fixture for RFC 8628 device flow with polling. |
| **Kilo Code** | `kilocode` | `oauth2_device` | `custom_device_code`, `api_key` | `manual_reauthorization` | `ready` | Universal AI Gateway supporting custom device flow and direct API keys. No refresh token in payload; status transitions to `needs_reauth` on expiry. |
| **Kiro AI** | `kiro` | `oauth2_device` | `custom_device_code` | `refresh_token` | `ready` | AWS SSO/OIDC device flow with client registration and token refresh rotation. |
| **Claude Code** | `claude` | `oauth2_pkce` | `authorization_code_pkce` | `refresh_token` | `ready` | Anthropic Claude Code official OAuth with PKCE (RFC 7636), CLI headers (`User-Agent`, `anthropic-beta`), and bootstrap metadata extraction. |
| **Amazon Q** | `amazon-q` | `oauth2_device` | `custom_device_code` | `refresh_token` | `ready` | AWS SSO/OIDC device flow with per-connection client registration and region validation. |
| **GitHub Copilot** | `github` | `oauth2_device` | `custom_device_code` | `refresh_token` | `ready` | GitHub Copilot RFC 8628 device flow with internal token exchange (`/copilot_internal/v2/token`). |
| **OpenAI Codex** | `codex` | `oauth2_pkce` | `authorization_code_pkce` | `refresh_token` | `ready` | OpenAI Codex browser authorization flow with PKCE and token rotation. |
| **Google Antigravity** | `antigravity` | `oauth2_pkce` | `authorization_code_pkce` | `refresh_token` | `ready` | Google Antigravity CLI PKCE authorization via Google Cloud OAuth 2.0 endpoints. |
| **xAI Grok** | `xai-oauth` | `oauth2_pkce` | `authorization_code_pkce` | `refresh_token` | `ready` | xAI Grok API OAuth flow with PKCE authorization. |
| **Cline & ClinePass** | `cline` | `oauth2_pkce` | `authorization_code_pkce`, `api_key` | `refresh_token` | `ready` | Cline & ClinePass WorkOS OAuth integration with API key fallback support. |
| **GitLab Duo** | `gitlab-duo` | `oauth2_pkce` | `authorization_code_pkce` | `refresh_token` | `ready` | GitLab Duo AI OAuth authorization with PKCE and token refresh rotation. |
| **Test Terms Blocked** | `test-terms-blocked` | `oauth2_device` | `custom_device_code` | `unknown_until_verified` | `terms_blocked` | **Rule R-68 Enforced:** Terms prohibit third-party proxy or harness usage. Cannot be enabled via API, config, or UI. |

### Manifest & Capability Validation Rules:
- **Rule R-68:** Presets with `readiness: 'terms_blocked'` are rejected at startup and disabled in admin APIs (`404 oauth_disabled` on flow start, `400` on account creation).
- **Rule R-69:** Presets cannot declare streaming or tools support unless backed by conformance suite assertions.

---

## 4. Cooldown Scoping Rules (§6.13, §9.4)

- **`account` scope:** When an account hits an HTTP 429 rate limit, the entire provider account is placed in cooldown for `retryAfterSeconds`.
- **`account_model` scope:** When a provider explicitly isolates rate limits per model (such as Groq's separate TPM/RPM pools), only the `(accountId, modelId)` pair enters cooldown. Other models on the same account remain available.
- **Invariable invariant:** Authentication failures (`401/403`) and connection/network failures always cool down the entire `accountId`, regardless of the preset's `rateLimitScope`.
