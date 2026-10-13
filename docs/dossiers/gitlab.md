# Provider Dossier: GitLab Duo (`gitlab-duo`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, GitLab OAuth 2.0 / GitLab Duo AI

---

### 1. Identity
- **Provider ID:** `gitlab-duo`
- **Display Name:** GitLab Duo
- **Official Docs:** `https://docs.gitlab.com/user/gitlab_duo/`
- **Base URL:** `https://gitlab.com/api/v4/ai`

### 2. Allowed Use
- **Terms Review:** GitLab OAuth 2.0 authorization with PKCE, requiring developer app configuration (`ai_features`, `read_user`).

### 3. Connection Methods
- **Supported Methods:** `authorization_code_pkce`
- **Selected Method for OAuth:** Authorization Code with PKCE.

### 4. Protocol
- **Authorization Endpoint:** `https://gitlab.com/oauth/authorize`
- **Token Endpoint:** `https://gitlab.com/oauth/token`
- **Scopes:** `ai_features`, `read_user`
- **Allowed Hosts:** `gitlab.com`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** GitLab Bearer OAuth token + Refresh token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Tokens refreshed prior to expiration.

### 6. Account Identity
- **Subject:** GitLab User ID
- **Masking:** Masked email display (`g***b@gitlab.com`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://gitlab.com/api/v4/ai`
- **Protocol:** `openai_chat_completions`
- **Suggested Models:** `claude-3-5-sonnet`, `mistral-large`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE).

### 9. Reliability
- **Error Handling:** Standard HTTP 401/403/429 handling with single-flight proactive refresh ahead of expiry.

### 10. Security
- **Secret Isolation:** Secure storage of client secrets and refresh tokens encrypted with AES-256-GCM.
