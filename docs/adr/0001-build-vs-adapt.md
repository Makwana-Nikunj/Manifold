# ADR 0001: Build Custom Single-Process Gateway vs Adapt Existing OSS

## Status

Accepted

## Context

We need a personal AI gateway that exposes an OpenAI-compatible API in front of multiple upstream AI providers (OpenAI, Anthropic, Gemini, OpenRouter, etc.), with reliable fallback chains (combos), credential encryption, instant key revocation, and a minimal dashboard.
Existing multi-model proxies (e.g., LiteLLM, One API / New API) exist, but evaluated alternatives carry heavy baggage:

1. Heavy deployment footprints (multi-container, Python runtime dependencies, Redis requirement, Postgres ORM mismatches).
2. Complex multi-tenant models with features unneeded for single-admin personal use.
3. Hidden failure modes (silent model fallback without notice, leaky secrets in crash dumps or debug endpoints, unhandled SSE preamble buffering bugs).
4. Difficulty tailoring specific resilience behaviors: bounded queues, first-token deadlines, atomic snapshot swapping, and zero DB touch on request hot-path.

## Decision

Build a small, robust, single-process Node.js 22 + TypeScript service ("Manifold") using Fastify, Drizzle ORM + Neon PostgreSQL, and React + Vite.
Key architectural invariants:

- **One process, one database, one service** (no Redis, no background worker containers).
- **Hot path never touches DB**: all routing and key lookups query an in-memory `ConfigSnapshot`.
- **Bounded everything**: concurrency caps, request timeouts, streaming buffers.
- **Fail loudly and explicitly**: reject unsupported features instead of silent coercion.
- **Client secrets never leave server**: AES-256-GCM encryption with versioned keyring.

## Consequences

- Requires writing and maintaining the proxy and streaming adapter logic.
- Complete control over streaming nuances (SSE comment stripping, first-token timing, preamble overflow detection).
- Low resource usage suitable for cheap/free cloud hosting (Render + Neon free/hobby tiers).
- Minimal operational surface area for a single user.
