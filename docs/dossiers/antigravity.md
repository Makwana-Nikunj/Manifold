# Provider Dossier: Google Antigravity (`antigravity`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, Google Cloud OAuth 2.0 / Antigravity CLI

---

### 1. Identity
- **Provider ID:** `antigravity` (and `agy`)
- **Display Name:** Google Antigravity
- **Official Docs:** `https://cloud.google.com`
- **Base URL:** `https://generativelanguage.googleapis.com/v1beta`

### 2. Allowed Use
- **Terms Review:** Google OAuth 2.0 authorization with PKCE for Google Cloud / Generative Language APIs.

### 3. Connection Methods
- **Supported Methods:** `authorization_code_pkce`, `api_key`
- **Selected Method for OAuth:** Google OAuth 2.0 PKCE flow.

### 4. Protocol
- **Authorization Endpoint:** `https://accounts.google.com/o/oauth2/v2/auth`
- **Token Endpoint:** `https://oauth2.googleapis.com/token`
- **Scopes:** `openid`, `email`, `profile`
- **Allowed Hosts:** `accounts.google.com`, `oauth2.googleapis.com`, `generativelanguage.googleapis.com`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** Google OAuth Bearer token + Refresh token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Auto-refresh prior to 3600-second token expiration.

### 6. Account Identity
- **Subject:** Google User Account ID
- **Masking:** Masked email display (`g***e@gmail.com`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://generativelanguage.googleapis.com/v1beta`
- **Protocol:** `provider_native` (Google Cloud Generative Language)
- **Suggested Models:** `gemini-2.5-pro`, `gemini-2.5-flash`, `claude-3-7-sonnet`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE).

### 9. Reliability
- **Error Handling:** HTTP 401 triggers token refresh.

### 10. Security
- **Secret Isolation:** Cryptographic PKCE challenge/verifier pairs, encrypted tokens at rest.
