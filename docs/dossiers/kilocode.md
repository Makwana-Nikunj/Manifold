# Provider Dossier: Kilo Code (`kilocode`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, Kilo Code API Gateway (`api.kilo.ai`)

---

### 1. Identity
- **Provider ID:** `kilocode`
- **Display Name:** Kilo Code
- **Official Docs:** `https://kilo.ai/docs`
- **Gateway Base URL:** `https://api.kilo.ai/api/gateway`

### 2. Allowed Use
- **Terms Review:** Kilo Code explicitly functions as an AI Gateway routing layer with BYOK and universal inference capabilities. Third-party gateway access and multiple account keys are permitted under commercial terms.

### 3. Connection Methods
- **Supported Methods:** `custom_device_code`, `api_key`
- **Selected Method for OAuth:** Custom Device Flow (`POST /api/device-auth/codes`, poll `GET /api/device-auth/codes/{code}`)
- **Alternative Method:** Direct API key via Bearer token (`KILO_API_KEY`)

### 4. Protocol
- **Device Code Initiation:** `POST https://api.kilo.ai/api/device-auth/codes`
- **Polling Endpoint:** `GET https://api.kilo.ai/api/device-auth/codes/{code}`
- **Scopes:** `api.read`
- **Allowed Hosts:** `api.kilo.ai`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** Bearer JWT / API Token
- **Refresh Support:** None observed in payload (`refreshToken = null`).
- **Lifecycle Type:** `manual_reauthorization`
- **Expiration Behavior:** When the access token expires, the account transitions to `needs_reauth`. Reconnect is supported via dashboard.

### 6. Account Identity
- **Subject:** User ID / email from token or `/api/user`
- **Masking:** Masked email display (`k***e@kilo.ai`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection (Rule R-65).

### 7. Inference
- **Base URL:** `https://api.kilo.ai/api/gateway/v1`
- **Protocol:** `openai_chat_completions`
- **Model Format:** `provider/model-name` (e.g., `anthropic/claude-3.7-sonnet`, `deepseek/deepseek-v3`)

### 8. Streaming
- **Framing:** Server-Sent Events (SSE), standard `data: { ... }` chunks and `data: [DONE]`.

### 9. Reliability
- **Error Handling:** Standard HTTP 401/403 (triggers cooldown/auth_failed), HTTP 429 (rate limit cooldown).

### 10. Security
- **Secret Isolation:** Device codes are kept strictly in memory. Credentials encrypted with AES-256-GCM. Refresh tokens never enter `ConfigSnapshot`.
