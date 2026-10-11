# Personal AI Gateway — Threat Model

## System Overview

Manifold is a self-hosted single-tenant AI Gateway exposing OpenAI-compatible endpoints to trusted personal clients (Cursor, Open WebUI, personal scripts, SDKs) while proxying to upstream LLM providers (OpenAI, Anthropic, Gemini, Groq, OpenRouter).

## Assets

1. **Provider API Keys & Credentials**: High value. Must never be exposed to clients, logs, error dumps, or frontend JS.
2. **Gateway API Keys**: Used by personal clients. Hashed at rest using SHA-256; only raw keys shown once upon creation.
3. **Admin Dashboard Session**: Protects management APIs (credentials, models, routing rules).
4. **Prompt & Completion Data**: Sensitive privacy data. The gateway does NOT persist prompt/response text by default. Only usage token counts and request metadata are logged.

## Threat Actors & Vectors

1. **Compromised Gateway Client Key:**
   - _Threat:_ An exposed client key (e.g. leaked from a local config file or repo).
   - _Mitigation:_ Immediate key revocation in memory + DB; scope restrictions (restricting key to specific models/combos); rate limits; environment prefixes (`gw_dev_`, `gw_prod_`).
2. **SSRF via Provider Endpoints:**
   - _Threat:_ Malicious or arbitrary base URLs targeting internal cloud metadata endpoints (e.g., 169.254.169.254).
   - _Mitigation:_ Preset-only provider registry in MVP (arbitrary base URLs disallowed).
3. **Data Leakage in Logs / Error Responses:**
   - _Threat:_ Upstream errors or debug logs printing `Authorization` headers or credential payloads.
   - _Mitigation:_ Pino automatic redaction paths (`req.headers.authorization`, `*.apiKey`, `*.secret`); global error handler wraps upstream errors in standard OpenAI shape, stripping raw upstream headers and bodies.
4. **Cross-Site Request Forgery (CSRF) / Session Hijacking:**
   - _Threat:_ Malicious web pages triggering actions on the local or hosted gateway admin.
   - _Mitigation:_ `HttpOnly; Secure; SameSite=Strict` cookies; strict `Origin` header checking on state-changing requests.
5. **Denial of Service / Upstream Cost Spikes:**
   - _Threat:_ Runaway client loops exhausting provider credits or gateway resources.
   - _Mitigation:_ Global concurrency limits (max 32 concurrent upstream requests); layered timeouts (per-attempt, global deadline, first-token timeout); per-key rate limiting.
