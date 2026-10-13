# Provider Dossier: Claude Code (`claude`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, Anthropic Claude Code CLI (`claude.ai`)

---

### 1. Identity
- **Provider ID:** `claude`
- **Display Name:** Claude Code (OAuth)
- **Official Docs:** `https://claude.ai/docs`
- **Base URL:** `https://api.anthropic.com/v1`

### 2. Allowed Use
- **Terms Review:** Anthropic Claude Code developer authorization via PKCE browser authorization flow. Enforces standard commercial terms and account tier limits.

### 3. Connection Methods
- **Supported Methods:** `authorization_code_pkce`
- **Selected Method for OAuth:** Authorization Code with PKCE (RFC 7636, S256).
- **Callback Security:** Enforces fixed `redirect_uri` (`config.redirectUri`), blocking runtime callback overrides to eliminate open redirect vulnerabilities.

### 4. Protocol
- **Authorization Endpoint:** `https://claude.ai/oauth/authorize`
- **Token Endpoint:** `https://console.anthropic.com/v1/oauth/token`
- **Bootstrap Endpoint:** `https://api.anthropic.com/api/claude_cli/bootstrap`
- **Headers:** Requires CLI headers `User-Agent: claude-code/1.0.0` and `anthropic-beta` for identity enrichment.
- **Scopes:** `openid`, `profile`, `email`
- **Allowed Hosts:** `claude.ai`, `console.anthropic.com`, `api.anthropic.com`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** Bearer JWT + Refresh token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Token refresh endpoint returns rotated access and refresh tokens. Single-flight mutex refresh prevents concurrent exchange races.

### 6. Account Identity
- **Subject:** Organization / Account UUID discovered via bootstrap endpoint.
- **Metadata:** Extracts `account_tier`, `plan`, and `subscription_type` for limits tracking.
- **Masking:** Masked email display (`c***e@anthropic.com`).
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://api.anthropic.com/v1`
- **Protocol:** `anthropic_messages`
- **Suggested Models:** `claude-3-7-sonnet`, `claude-3-5-sonnet`, `claude-3-5-haiku`, `claude-3-opus`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE) with Anthropic message deltas and `<think>` reasoning tag support.

### 9. Reliability
- **Error Handling:** HTTP 401 triggers proactive refresh and one retry; HTTP 429 sets account cooldown.

### 10. Security
- **Secret Isolation:** PKCE verifiers stored in memory/DB with TTL, never passed in URLs. AES-256-GCM encryption at rest.
