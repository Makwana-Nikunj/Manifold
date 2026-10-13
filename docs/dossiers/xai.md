# Provider Dossier: xAI Grok (`xai-oauth`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, xAI API Platform (`api.x.ai`)

---

### 1. Identity
- **Provider ID:** `xai-oauth`
- **Display Name:** xAI Grok
- **Official Docs:** `https://x.ai/api`
- **Base URL:** `https://api.x.ai/v1`

### 2. Allowed Use
- **Terms Review:** xAI OAuth authorization flow with PKCE browser authorization. Distinct from Grok CLI build sessions.

### 3. Connection Methods
- **Supported Methods:** `authorization_code_pkce`
- **Selected Method for OAuth:** Authorization Code with PKCE (RFC 7636).

### 4. Protocol
- **Authorization Endpoint:** `https://api.x.ai/oauth/authorize`
- **Token Endpoint:** `https://api.x.ai/oauth/token`
- **Scopes:** `openid`, `model.chat`
- **Allowed Hosts:** `api.x.ai`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** Bearer JWT + Refresh token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Tokens refreshed prior to expiration.

### 6. Account Identity
- **Subject:** xAI User / Org ID
- **Masking:** Masked email display (`x***i@x.ai`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://api.x.ai/v1`
- **Protocol:** `openai_chat_completions`
- **Suggested Models:** `grok-3`, `grok-3-mini`, `grok-2`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE).

### 9. Reliability
- **Error Handling:** Standard HTTP 401/403/429 handling with proactive refresh.

### 10. Security
- **Secret Isolation:** State tokens single-use, tokens encrypted with AES-256-GCM.
