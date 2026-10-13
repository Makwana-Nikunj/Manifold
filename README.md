# Manifold

> **Personal AI Gateway** — High-performance, self-hosted, OpenAI-compatible proxy and orchestration engine across multiple AI providers.

[![Node.js Version](https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen.svg)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-blue.svg)](https://www.typescriptlang.org/)
[![Fastify](https://img.shields.io/badge/Fastify-5.x-black.svg)](https://fastify.dev/)
[![React](https://img.shields.io/badge/React-18.x-61dafb.svg)](https://react.dev/)

---

## Overview

**Manifold** sits transparently between your LLM applications (IDE assistants, CLI tools, custom agents) and multiple upstream AI providers (OpenAI, Anthropic, Groq, DeepSeek, Ollama, vLLM, and OAuth-backed providers). 

It presents a unified, spec-compliant **OpenAI `/v1/chat/completions`** API while providing:
- **Zero-DB Hot Path Latency**: Inference never blocks on database I/O. Configurations are served from an in-memory snapshot, and token analytics are written asynchronously via bounded buffers.
- **Virtual Combos & Smart Routing**: Seamless weighted load balancing, zero-token failover, parallel racing with straggler cancellation, and response synthesis.
- **Provider Multi-Tenancy & OAuth**: Multi-account rotation with AES-256-GCM encryption at rest, plus PKCE and RFC 8628 Device Code OAuth integration (KiloCode, GitHub, etc.) with automatic background token refresh.
- **Full Observability & Analytics**: Admin dashboard with real-time token tracking, TTFT (time-to-first-token), request cost attribution, and model test playgrounds.

---

## Key Features

### ⚡ OpenAI-Compatible API (`/v1/*`)
- Drop-in replacement for OpenAI endpoints (`/v1/chat/completions`, `/v1/models`, `/v1/models/:model`).
- Full SSE streaming support with zero buffering delay.
- Token caps, budget controls, and normalized error responses across all providers.

### 🔀 Virtual Model Combos
Create virtual aliases (e.g. `combo/coding-assistant`) with advanced routing strategies:
- **Priority / Failover**: Automatically cascade to fallback models on rate limits (429) or upstream outages (5xx).
- **Weighted Distribution**: Split traffic proportionately across accounts or providers.
- **Parallel Compare / Racing**: Run requests concurrently and return the fastest valid response.
- **Synthesis / Ensembles**: Synthesize multi-model outputs through an orchestrator.

### 🔐 Enterprise-Grade Security
- **At-Rest Encryption**: Provider credentials and OAuth refresh tokens are encrypted using AES-256-GCM with versioned keyrings (`ENC_KEYS`).
- **Gateway Keys**: Scoped, hashed (`SHA-256`), environment-guarded API keys (`gw_prod_...` / `gw_dev_...`).
- **Hardened Admin Auth**: Progressive IP lockouts, Argon2id password hashing, and stateless signed session cookies.

### 📊 Real-Time Admin Dashboard
- **Web UI**: Modern single-page application built with React and Vite.
- **Provider & Model Catalog**: Auto-sync model lists, test connections, toggle model visibility, and manage credentials.
- **Usage & Audit Logs**: Inspect request volume, error breakdown, latency distributions, and cost estimations.

---

## Monorepo Architecture

```
Manifold/
├── apps/
│   ├── api/             # Fastify 5 + TypeScript backend server
│   │   ├── src/
│   │   │   ├── crypto/         # AES-256-GCM credential encryption
│   │   │   ├── db/             # Drizzle ORM schema & client
│   │   │   ├── observability/  # Pino logging, metrics & health tracker
│   │   │   ├── providers/      # Adapters & presets (OpenAI, Anthropic, Groq, etc.)
│   │   │   ├── routes/         # /v1/* inference & /api/admin/* control plane
│   │   │   ├── services/       # OAuth coordinator, planner, budget & attempt runner
│   │   │   └── snapshot/       # In-memory ConfigSnapshot manager
│   │   └── drizzle/            # SQL migration scripts
│   └── web/             # React + Vite admin dashboard
│       └── src/
│           ├── components/     # UI components, modals, and navigation
│           └── pages/          # Overview, Providers, Combos, Keys, Usage
├── packages/
│   └── shared/          # Shared TypeScript types, Zod schemas, constants
├── tools/
│   ├── bench/           # Concurrency & latency load-testing tools
│   └── fake-upstream/   # Mock upstream provider for testing
└── docs/                # Architecture Decision Records (ADRs) & operational runbooks
```

---

## Getting Started

### Prerequisites

- **Node.js**: `v22.0.0` or higher
- **PostgreSQL**: Neon Serverless PostgreSQL or local PostgreSQL instance (v16+)

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/Makwana-Nikunj/Manifold.git
cd Manifold
npm install
```

### 2. Environment Configuration

Copy the example environment file:

```bash
cp .env.development.example .env.development
```

Edit `.env.development` with your settings:

```ini
NODE_ENV=development
APP_ENV=dev
PORT=3000
PUBLIC_ORIGIN=http://localhost:5173

# Database Connection (Neon or local PostgreSQL)
DATABASE_URL=postgres://postgres:postgres@localhost:5432/manifold_dev
DATABASE_URL_DIRECT=postgres://postgres:postgres@localhost:5432/manifold_dev

# Cryptography & Security
ENC_KEYS={"v1":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
ENC_CURRENT_VERSION=v1
SESSION_SECRET=a_very_long_random_session_secret_at_least_32_characters_long
ADMIN_PASSWORD_HASH=$argon2id$v=19$m=65536,t=3,p=4$your_argon2_hash_here

# Feature Flags
ENABLE_OAUTH_PROVIDERS=true
ENABLE_NEW_STRATEGIES=true
```

### 3. Run Database Migrations

Apply the database schema:

```bash
npm run migrate
```

### 4. Bootstrap Initial Admin & Keys

Run the interactive bootstrap script to create your first provider account and initial Gateway API key:

```bash
npm run bootstrap
```

### 5. Start Development Servers

Run both the API and Web dashboard concurrently:

```bash
# Terminal 1: Start API server (port 3000)
npm run dev:api

# Terminal 2: Start Web dashboard (port 5173)
npm run dev:web
```

Access the dashboard at `http://localhost:5173`.

---

## Using the Gateway API

Point any OpenAI-compatible client (Cursor, Continue, Cline, OpenWebUI, LangChain, or the official OpenAI SDK) to Manifold:

### cURL Example

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer gw_dev_yourkeyid_yoursecret" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o",
    "messages": [
      { "role": "system", "content": "You are a helpful coding assistant." },
      { "role": "user", "content": "Hello, Manifold!" }
    ],
    "stream": true
  }'
```

### Python OpenAI SDK Example

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:3000/v1",
    api_key="gw_dev_yourkeyid_yoursecret",
)

response = client.chat.completions.create(
    model="combo/my-balanced-combo",  # Or direct model name like "gpt-4o"
    messages=[{"role": "user", "content": "Explain quantum computing in one sentence."}],
)

print(response.choices[0].message.content)
```

---

## Production Deployment

### Quick Setup on Render

1. **Create Web Service** on Render connected to this repository.
2. **Environment & Runtime**: Node 22 (`engines.node: ">=22.0.0"`).
3. **Build Command**: `npm ci && npm run build`
4. **Start Command**: `node apps/api/dist/index.js`
5. **Health Check Path**: `/health/live` *(Notice: do NOT point platform liveness to `/health/ready` to avoid restart loops during Neon cold starts)*.
6. **Pre-Deploy Command** (or run before start): `npm run migrate -w apps/api`

### Production Secrets Generation

```bash
# 1. Generate 32-byte AES-256 encryption key for ENC_KEYS
openssl rand -base64 32

# 2. Generate 48-byte session secret for SESSION_SECRET
openssl rand -base64 48

# 3. Generate Argon2id hash for ADMIN_PASSWORD_HASH
node -e "import('argon2').then(a => a.hash('YourStrongPasswordHere', { type: a.argon2id }).then(console.log))"
```

For complete deployment checklists, failure runbooks, and key rotation procedures, see [`docs/runbook.md`](file:///c:/Users/mniku/Desktop/Manifold/docs/runbook.md).

---

## Testing & Quality

```bash
# Run unit & integration test suites
npm test

# Run end-to-end smoke tests against a live endpoint
npm run smoke -- http://localhost:3000 <gateway_key>

# Type check all packages & apps
npm run typecheck

# Lint codebase
npm run lint

# Check circular dependencies
npm run cycle-check
```

---

## Documentation

- [`docs/api-contract.md`](file:///c:/Users/mniku/Desktop/Manifold/docs/api-contract.md) — API specifications, header rules, and streaming commit semantics.
- [`docs/providers.md`](file:///c:/Users/mniku/Desktop/Manifold/docs/providers.md) — Supported provider capability matrix and onboarding checklist.
- [`docs/combo-cookbook.md`](file:///c:/Users/mniku/Desktop/Manifold/docs/combo-cookbook.md) — Recipes for failover, weighted routing, and synthesis combos.
- [`docs/runbook.md`](file:///c:/Users/mniku/Desktop/Manifold/docs/runbook.md) — Deployment, health probe wiring, recovery, and key rotation runbooks.
- [`docs/threat-model.md`](file:///c:/Users/mniku/Desktop/Manifold/docs/threat-model.md) — Gateway security architecture and threat mitigations.

---

## License

This project is licensed under the [MIT License](LICENSE).
