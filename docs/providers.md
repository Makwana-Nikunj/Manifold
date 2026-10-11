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

## 3. Cooldown Scoping Rules (§6.13, §9.4)

- **`account` scope:** When an account hits an HTTP 429 rate limit, the entire provider account is placed in cooldown for `retryAfterSeconds`.
- **`account_model` scope:** When a provider explicitly isolates rate limits per model (such as Groq's separate TPM/RPM pools), only the `(accountId, modelId)` pair enters cooldown. Other models on the same account remain available.
- **Invariable invariant:** Authentication failures (`401/403`) and connection/network failures always cool down the entire `accountId`, regardless of the preset's `rateLimitScope`.
