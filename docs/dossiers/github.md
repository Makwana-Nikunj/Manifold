# Provider Dossier: GitHub Copilot (`github`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, GitHub Device Flow & Copilot Internal Token Service

---

### 1. Identity
- **Provider ID:** `github` (and `ghe-copilot`)
- **Display Name:** GitHub Copilot
- **Official Docs:** `https://github.com/features/copilot`
- **Base URL:** `https://api.githubcopilot.com`

### 2. Allowed Use
- **Terms Review:** GitHub developer authorization via RFC 8628 device code followed by internal Copilot token issuance (`/copilot_internal/v2/token`).

### 3. Connection Methods
- **Supported Methods:** `custom_device_code`, `device_code_rfc8628`
- **Selected Method for OAuth:** GitHub RFC 8628 Device Flow with downstream Copilot token exchange.

### 4. Protocol
- **Device Code Initiation:** `POST https://github.com/login/device/code`
- **Device Polling:** `POST https://github.com/login/oauth/access_token`
- **Internal Token Exchange:** `GET https://api.github.com/copilot_internal/v2/token`
- **Scopes:** `copilot`, `read:user`
- **Allowed Hosts:** `github.com`, `api.github.com`, `api.githubcopilot.com`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** Copilot Session Token + OAuth Access Token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Internal token refreshed via OAuth access token prior to 30-minute expiry window.

### 6. Account Identity
- **Subject:** GitHub Login / User ID
- **Masking:** Masked email / username display (`g***b@github.com`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://api.githubcopilot.com`
- **Protocol:** `openai_chat_completions`
- **Suggested Models:** `gpt-4o`, `claude-3.5-sonnet`, `o1-preview`, `o1-mini`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE).

### 9. Reliability
- **Error Handling:** HTTP 401 triggers copilot internal token refresh.

### 10. Security
- **Secret Isolation:** OAuth tokens and Copilot internal session tokens encrypted at rest with AES-256-GCM.
