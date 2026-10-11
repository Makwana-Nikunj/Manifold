# Dogfood Protocol & Operational Log

## 1. Dogfood Protocol (Task 6.8, §8 Phase 6)

The primary goal of the dogfood period is to validate the gateway under real daily personal use for 1–2 weeks using personal clients (Cursor, Open WebUI, personal CLI scripts) before tagging a general release.

### Rules of Engagement:

1. **Primary Gateway:** Route all personal AI coding and chat traffic through the gateway (`http://localhost:3000` or deployed Render URL).
2. **Observe Failure Modes:** Pay close attention to streaming jitter, client cancellations (hitting "Stop" in Cursor/UI), fallback behavior, and cold start latency.
3. **Evidence Gate (Rule R-21):** No backlog feature or optimization is built without concrete evidence recorded in this log or a failing acceptance test.

---

## 2. Daily Observation Log Template

Record every failure, abnormal latency, annoyance, or edge case:

| Date         | Request ID         | Client           | Provider / Model       | Issue Observed                                | Root Cause / Fix Required                          | Status            |
| ------------ | ------------------ | ---------------- | ---------------------- | --------------------------------------------- | -------------------------------------------------- | ----------------- |
| 2026-10-11   | `smoke-stream-01`  | Script Smoke     | `fake-upstream/gpt-4o` | Verified streaming chunks and [DONE] sentinel | Verified working                                   | Closed            |
| 2026-10-11   | `bench-d-limit-01` | Bench Profile D  | `combo/default`        | 64 concurrent requests hit rate limit         | Successfully returned fast 429 with Retry-After: 1 | Closed            |
| _YYYY-MM-DD_ | _uuid_             | _Cursor / WebUI_ | _provider/model_       | _Description of issue_                        | _Root cause analysis_                              | _Open / Resolved_ |

---

## 3. Evidence-Gated Backlog Ranking (Task 6.9, §8 Phase 7)

Per Rule R-21 and §8 Phase 7, backlog features are promoted to active development **only when the corresponding trigger is observed in this log**:

| Rank  | Backlog Item                            | Phase 7 Evidence Trigger                                                                 | Current Status                                                                       |
| ----- | --------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **1** | **Daily Rollups & Charts**              | Overview or Usage summary queries exceed 200 ms or retention volume grows significantly. | Backlog (Current SQL aggregates execute in < 10 ms).                                 |
| **2** | **Native Adapters (Anthropic, Gemini)** | A needed model is not reachable through an OpenAI-compatible proxy or preset.            | Backlog (All tested models reachable via OpenAI-compatible endpoints or OpenRouter). |
| **3** | **Embeddings (`/v1/embeddings`)**       | A concrete client explicitly requires `/v1/embeddings` for local RAG.                    | Backlog (Awaiting client trigger).                                                   |
| **4** | **Vision Support**                      | A real client sends `image_url` parts and provider supports vision.                      | Backlog (Awaiting client trigger).                                                   |
| **5** | **Custom Provider Endpoints**           | A target provider cannot be accommodated by preset configuration.                        | Backlog (Presets cover current providers).                                           |
| **6** | **TOTP Multi-Factor for Admin**         | Gateway is exposed to public internet with elevated risk profile.                        | Backlog (Progressive lockout and secret sessions currently active).                  |
| **7** | **Prometheus Metrics**                  | Structured log lines become inadequate for debugging multi-day trends.                   | Backlog (Pino structured logs and usage events currently sufficient).                |
| **8** | **Multi-Instance Support**              | Single Node.js 22 instance is demonstrably insufficient for throughput.                  | Backlog (Single instance handles > 2,000 req/min with < 150 MB RAM).                 |
