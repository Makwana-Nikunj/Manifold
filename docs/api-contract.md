# OpenAI-Compatible API Contract

This document is the **frozen source of truth** for the gateway's OpenAI-compatible API surface (`/v1/*`), defining endpoints, field classification, validation rules, token caps, streaming commit semantics, response headers, and normalized error responses.

---

## 1. Supported Endpoints

| Endpoint               | Method | Status                                   | Description                                     |
| ---------------------- | ------ | ---------------------------------------- | ----------------------------------------------- |
| `/v1/chat/completions` | `POST` | **Supported (MVP)**                      | Streaming and non-streaming chat completions    |
| `/v1/models`           | `GET`  | **Supported (MVP)**                      | Lists available canonical model and combo names |
| `/v1/models/{model}`   | `GET`  | **Supported (MVP)**                      | Retrieves specific canonical model details      |
| `/v1/embeddings`       | `POST` | Unsupported (`404 unsupported_endpoint`) | Post-MVP                                        |
| `/v1/completions`      | `POST` | Unsupported (`404 unsupported_endpoint`) | Legacy completions                              |
| `/v1/responses`        | `POST` | Unsupported (`404 unsupported_endpoint`) | Post-MVP                                        |
| `/v1/images/*`         | `*`    | Unsupported (`404 unsupported_endpoint`) | Post-MVP                                        |
| `/v1/audio/*`          | `*`    | Unsupported (`404 unsupported_endpoint`) | Post-MVP                                        |
| `/v1/files/*`          | `*`    | Unsupported (`404 unsupported_endpoint`) | Post-MVP                                        |
| `/v1/assistants/*`     | `*`    | Unsupported (`404 unsupported_endpoint`) | Post-MVP                                        |
| `/v1/threads/*`        | `*`    | Unsupported (`404 unsupported_endpoint`) | Post-MVP                                        |

Every unsupported endpoint explicitly returns HTTP 404 with error code `unsupported_endpoint`.

---

## 2. Authentication

Requests to `/v1/*` require an HTTP `Authorization` header containing a valid Gateway API Key:

```http
Authorization: Bearer gw_<env>_<id>_<secret>
```

- `<env>`: Must match the gateway's `APP_ENV` (`dev` or `prod`).
- `<id>`: 16-character lowercase base32 identifier (`[a-z2-7]+`).
- `<secret>`: 32-byte base64url high-entropy secret.

**Error responses:**

- Missing or malformed header: `401 invalid_api_key`
- Key environment mismatch: `401 invalid_api_key`
- Key secret hash mismatch: `401 invalid_api_key`
- Key revoked (`revoked_at != null`): `401 key_revoked`
- Key expired (`expires_at <= now`): `401 key_expired`

---

## 3. Field Classification (`POST /v1/chat/completions`)

Every request field falls into exactly one class:

1. **Forwarded**: Validated and sent to the selected provider.
2. **Ignored and reported**: Accepted so standard clients do not break, but stripped and listed in the `x-gateway-ignored-fields` response header.
3. **Rejected**: Rejected with `400 invalid_request` (or `unsupported_parameter` / `unsupported_capability`) naming the offending field in `param`.

Nothing is dropped silently (Rule R-5).

### 3.1 Field Specification Table

| Field                   | Class          | Type & Constraints                                             | Notes                                                                                                                                   |
| ----------------------- | -------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                 | **Required**   | `string`                                                       | Resolved per §6.4 (`combo/<name>`, `<provider>/<model>`, unique bare ID)                                                                |
| `messages`              | **Required**   | `array` (1 to 200 items)                                       | Valid roles: `system`, `developer`, `user`, `assistant`, `tool`. `developer` mapped to `system` for presets lacking `developer` support |
| `stream`                | **Forwarded**  | `boolean` (default: `false`)                                   | Determines streaming vs non-streaming mode                                                                                              |
| `stream_options`        | **Partial**    | `object`                                                       | Only `include_usage: boolean` is accepted; other keys in `stream_options` rejected with `400`                                           |
| `max_tokens`            | **Forwarded**  | `integer` (1 to 16,384)                                        | Reject > 16384 (never clamped). If set alongside `max_completion_tokens` and values differ → `400`                                      |
| `max_completion_tokens` | **Forwarded**  | `integer` (1 to 16,384)                                        | Mapped to provider's parameter name via preset                                                                                          |
| `temperature`           | **Forwarded**  | `number` (0.0 to 2.0)                                          | Defaults apply only if omitted                                                                                                          |
| `top_p`                 | **Forwarded**  | `number` (0.0 to 1.0)                                          | Optional nucleus sampling                                                                                                               |
| `stop`                  | **Forwarded**  | `string` or `array` of 1 to 4 `string`s                        | Stop sequences                                                                                                                          |
| `presence_penalty`      | **Forwarded**  | `number` (-2.0 to 2.0)                                         | Penalize new tokens based on presence                                                                                                   |
| `frequency_penalty`     | **Forwarded**  | `number` (-2.0 to 2.0)                                         | Penalize new tokens based on frequency                                                                                                  |
| `seed`                  | **Forwarded**  | `integer`                                                      | Deterministic sampling seed                                                                                                             |
| `reasoning_effort`      | **Forwarded**  | `string` (`low` \| `medium` \| `high`)                         | Allowed only on presets that declare reasoning support                                                                                  |
| `tools`                 | **Forwarded**  | `array` of function tools (max 128)                            | Requires `tools` capability on target model                                                                                             |
| `tool_choice`           | **Forwarded**  | `string` (`none` \| `auto` \| `required`) or named tool        | Requires `tools` capability                                                                                                             |
| `parallel_tool_calls`   | **Forwarded**  | `boolean`                                                      | Requires `tools` capability                                                                                                             |
| `response_format`       | **Partial**    | `object` with `type: 'text' \| 'json_object' \| 'json_schema'` | `text` always allowed; JSON modes only if preset supports                                                                               |
| `n`                     | **Restricted** | `integer` (`1` only)                                           | Omitted or `1`. Values > 1 rejected with `400 invalid_request`                                                                          |
| `user`                  | **Ignored**    | `string`                                                       | Stripped and reported in `x-gateway-ignored-fields`                                                                                     |
| `store`                 | **Ignored**    | `boolean`                                                      | Stripped and reported in `x-gateway-ignored-fields`                                                                                     |
| `metadata`              | **Ignored**    | `object`                                                       | Stripped and reported in `x-gateway-ignored-fields`                                                                                     |
| `service_tier`          | **Ignored**    | `string`                                                       | Stripped and reported in `x-gateway-ignored-fields`                                                                                     |
| `logprobs`              | **Rejected**   | `boolean`                                                      | HTTP 400 (`param: "logprobs"`)                                                                                                          |
| `top_logprobs`          | **Rejected**   | `integer`                                                      | HTTP 400 (`param: "top_logprobs"`)                                                                                                      |
| `logit_bias`            | **Rejected**   | `object`                                                       | HTTP 400 (`param: "logit_bias"`)                                                                                                        |
| `modalities`            | **Rejected**   | `array`                                                        | HTTP 400 (`param: "modalities"`)                                                                                                        |
| `audio`                 | **Rejected**   | `object`                                                       | HTTP 400 (`param: "audio"`)                                                                                                             |
| `prediction`            | **Rejected**   | `object`                                                       | HTTP 400 (`param: "prediction"`)                                                                                                        |
| `web_search_options`    | **Rejected**   | `object`                                                       | HTTP 400 (`param: "web_search_options"`)                                                                                                |
| `functions`             | **Rejected**   | `array`                                                        | HTTP 400 with message to use `tools`                                                                                                    |
| `function_call`         | **Rejected**   | `any`                                                          | HTTP 400 with message to use `tool_choice`                                                                                              |
| _Unknown fields_        | **Rejected**   | `any`                                                          | Rejected with `400 invalid_request` (`param` set to unknown field name)                                                                 |

---

## 4. Response Contract

### 4.1 Non-Streaming Response

Returns a standard OpenAI `chat.completion` JSON object:

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1712000000,
  "model": "openai/gpt-4o",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Hello! How can I assist you today?"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 12,
    "completion_tokens": 9,
    "total_tokens": 21
  }
}
```

### 4.2 Streaming Response

Returns `Content-Type: text/event-stream` chunks followed by `data: [DONE]`:

```text
data: {"id":"chatcmpl-...","object":"chat.completion.chunk","created":1712000000,"model":"openai/gpt-4o","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}

data: {"id":"chatcmpl-...","object":"chat.completion.chunk","created":1712000000,"model":"openai/gpt-4o","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}

data: [DONE]
```

- **Usage in Streaming:** A final usage chunk is forwarded **only** if the client requested `stream_options: { include_usage: true }`.
- **Stream Commit Semantics:**
  - Headers are held until the **first meaningful event** (content, reasoning, tool-call delta, or `finish_reason`).
  - Pre-commit buffer overflow: If 8 non-meaningful `data:` events or 16 KB of buffer accumulate without a meaningful event, the attempt fails with `upstream_malformed_stream` and falls back before commit.
  - Failures after commit: Stream emits `data: {"error":{"message":"...","type":"upstream_error","code":"upstream_stream_error"}}` followed by `data: [DONE]`.

### 4.3 Response Headers

Every completion response includes:

- `x-request-id`: UUID of the gateway request
- `x-gateway-provider`: Selected provider preset ID
- `x-gateway-model`: Canonical model name served
- `x-gateway-attempts`: Number of provider attempts made
- `x-gateway-combo`: Virtual model name (when request targeted `combo/<name>`)
- `x-gateway-steps`: Total upstream calls made
- `x-gateway-ignored-fields`: Comma-separated list of ignored fields (e.g. `user, metadata`) if present in the client request

### 4.4 Request Headers for Routing

- `x-gateway-task`: Optional string task hint (e.g. `coding`, `summarize`, `chat`) evaluated by `smart` routing strategy rules against the combo's `allowed_tasks`.
- `x-gateway-no-retry`: If set to `1`, disables candidate fallback attempts (forces maxAttempts = 1).

---

## 5. Normalized Error Shape

All gateway errors follow the OpenAI error format with HTTP status code and request ID:

```json
{
  "error": {
    "message": "Detailed description of error",
    "type": "invalid_request_error | authentication_error | permission_error | not_found_error | rate_limit_error | server_error",
    "code": "stable_error_code",
    "param": "field_name_or_null"
  },
  "request_id": "req_..."
}
```

---

## 6. Virtual Models (Combos) & Tier 1 Ordering Strategies

Virtual models are requested via `model: combo/<name>`. They resolve to candidate targets and execute transparently with 100% OpenAI-compatible responses through `/v1/chat/completions`.

### Tier 1 Strategies
1. **`fallback` / `priority`**: Sequential fallback ordered by candidate position and account priority.
2. **`round_robin`**: Smooth rotation advancing per request across currently eligible candidates.
3. **`weighted`**: Smooth Weighted Round-Robin (SWRR) based on candidate integer weights (1–1000).
4. **`least_in_flight`**: Routes to the account with the lowest active concurrent in-flight requests.
5. **`p2c`**: Power of Two Choices — samples two candidates and routes to the one with lower active in-flight count.
6. **`last_known_good`**: Routes to the last successful target while eligible, with configurable TTL decay.
7. **`context_optimized`**: Best-fit ordering matching input token estimates to the smallest accommodating `context_limit`.
8. **`cost_optimized`**: Orders ascending by known expected cost; models with unknown pricing placed last or excluded.
9. **`smart`**: Pure first-match rules engine over capabilities, input token estimates, and declared `x-gateway-task` hints.

---

## 7. Pricing, Budgets, and Cost Tracking (§6.5, §6.6)

### Pre-Spend Budget Enforcement
Budgets are enforced **before** upstream work begins via the in-memory `BudgetLedger`:
1. **Per-Request Limits**: Evaluated against pre-flight upper-bound token and cost estimates. If the estimated cost exceeds `max_cost_per_request` or estimated tokens exceed `max_tokens_per_request`, the request is immediately rejected with HTTP `400` (`request_exceeds_budget`).
2. **Windowed Limits**: Tracks active spend and reserved in-flight work across a sliding/fixed window of `window_seconds` (default 3,600s / 1 hour). If `spent + reserved + estimate` exceeds `max_cost_per_window` or `max_tokens_per_window`, the gateway responds with HTTP `429` (`budget_exceeded`) and includes a `Retry-After: <seconds>` header indicating the remaining time until window reset.
3. **Atomic Reservation**: Concurrent fan-outs and parallel orchestrator steps reserve their budget atomically up front, preventing parallel work from collectively overshooting limits.
4. **Commit & Release**:
   - On completion: Actual provider-reported tokens and known prices replace the reservation. If actual cost is unknown, the reservation remains as the charge and is labeled an `estimate`.
   - On abort/failure: Reservations are cleanly released back to the ledger with zero currency spend charged.

### Unknown Pricing Policy (`on_unknown_price`)
- **`block`** (Default): If a combo defines currency budgets and a target model lacks pricing information, requests are blocked with HTTP `400` (`unknown_price_blocked`).
- **`allow_and_flag`**: Explicit opt-in. Requests to unpriced models proceed, are flagged in the trace, and are excluded from currency spend totals.
- **Token Budgets**: `max_tokens_per_request` and window token caps work unconditionally without pricing data.

### Boot Hydration & Approximation Notes
- On server boot, the gateway executes a single SQL aggregate over persisted `usage_events` (last 24 hours) to hydrate in-memory window counters.
- **Approximation Note**: Hydration restores window baselines to prevent spend from zeroing out on restart. If events were dropped by the in-memory ring buffer under high load, persisted records represent a safe lower-bound approximation.

### Rate-Limit Units
- API keys are protected by unit-based rate limiting. Single-model requests consume 1 unit. Virtual model combos charge their planned upstream call capacity (up to the system cap of 8 calls) to defend against fan-out cost-amplification attacks.

---

## 8. Multi-Call Orchestrators & Run Endpoint (§6.2, §12.2)

### 8.1 Discovery (`GET /gateway/v1/combos`)
Returns all declared virtual model combos with their strategy, result type, candidates count, policy, and budget constraints:
```json
{
  "combos": [
    {
      "name": "compare-three",
      "canonical_name": "combo/compare-three",
      "strategy": "parallel_compare",
      "result_type": "combo_run",
      "enabled": true,
      "candidates_count": 3
    }
  ]
}
```

### 8.2 Run Endpoint (`POST /gateway/v1/combos/:name/run`)
For combos returning multiple results (`parallel_compare`), clients call the dedicated run endpoint:
- **Authorization:** `Bearer <gateway_key>` (Key scope must allow the target combo).
- **Body:** Standard chat completion parameters (`messages`, `temperature`, `max_tokens`) plus strategy options (`options: { "wait": "all" | "quorum", "quorum": 2 }`).
- **Response Schema (`gateway.combo.run`):**
```json
{
  "id": "run_1791740384769",
  "object": "gateway.combo.run",
  "created": 1791740384,
  "combo": "combo/compare-three",
  "strategy": "parallel_compare",
  "status": "completed",
  "results": [
    {
      "step_index": 1,
      "provider": "openai",
      "model": "gpt-4o",
      "status": 200,
      "latency_ms": 1120,
      "tokens_in": 120,
      "tokens_out": 85,
      "cost_amount": 0.00115,
      "cost_basis": "actual",
      "content": "Model A response text...",
      "finish_reason": "stop"
    }
  ],
  "totals": {
    "upstream_calls": 3,
    "cost": {
      "amount": 0.00345,
      "currency": "USD",
      "unknown_cost_calls": 0
    }
  }
}
```
*Note: Run status is `completed`, `partial_failure`, or `failed`. Results strictly report performance and output without subjective confidence or agreement scoring.*

### 8.3 Strategy Streaming Matrix (§6.7)
| Strategy | Route | Streaming Behavior |
|---|---|---|
| Single Model (`priority`, `weighted`, `round_robin`, `smart`, etc.) | `/v1/chat/completions` | Full token streaming directly from upstream. Failover to next candidate if aborted before TTFT. |
| `parallel_compare` | `/gateway/v1/combos/:name/run` | Non-streaming JSON response. Requesting on `/v1/chat/completions` returns `400 combo_requires_run_endpoint`. |
| `synthesis` | `/v1/chat/completions` | Candidates execute concurrently in the background; the final synthesizer step streams tokens to client once started. |
| `pipeline` | `/v1/chat/completions` | Preceding stages execute sequentially in the background; the final stage streams tokens directly to client once started. |

---

## 9. Gateway Error Code Reference

| Code | HTTP | Meaning |
|---|---|---|
| `combo_requires_run_endpoint` | 400 | Multi-result strategy requested on `/v1/chat/completions`; use `/gateway/v1/combos/{name}/run` |
| `tools_not_supported_by_strategy` | 400 | Strategy or pipeline stage does not permit tool definitions |
| `request_exceeds_budget` | 400 | Pre-flight upper bound exceeds the configured `max_cost_per_request` or `max_tokens_per_request` |
| `unknown_price_blocked` | 400 | Budget is active, model pricing is unknown, and `on_unknown_price` is set to `block` |
| `invalid_combo` | 400 | Save-time validation failed (caps exceeded, cycle/nesting detected, invalid graph) |
| `budget_exceeded` | 429 | Windowed budget limit reached; response includes `Retry-After: <seconds>` |
| `rate_limited` | 429 | Rate limit unit bucket saturated; includes `Retry-After` header |
| `all_candidates_rate_limited` | 429 | All provider accounts in combo are currently in backoff/cooldown |
| `invalid_stage_output` | 502 | Pipeline stage output failed schema validation after allowed repair attempt |
| `pipeline_stage_failed` | 502 | Pipeline stage failed under `on_failure: fail` policy |
| `insufficient_successes` | 502 | Synthesis candidate fan-out produced fewer than `min_successes` completions |
| `all_candidates_failed` | 502 | All eligible upstream attempts in fallback chain failed |



