# Manifold Combo Cookbook

Practical recipes for virtual model combos, traffic distribution, and multi-call orchestration.

---

## 1. Weighted Load Balancing with Fallback (`weighted`)

Distribute chat traffic across multiple accounts or models according to integer weights (e.g. 75% to Primary, 25% to Secondary) while maintaining seamless zero-token fallback if the primary is rate-limited or unavailable.

### Configuration (`POST /api/admin/combos`)
```json
{
  "name": "balanced-chat",
  "enabled": true,
  "strategy": "weighted",
  "candidates": [
    {
      "provider": "openai",
      "modelId": "gpt-4o",
      "group": "main",
      "weight": 3
    },
    {
      "provider": "anthropic",
      "modelId": "claude-3-5-sonnet",
      "group": "main",
      "weight": 1
    }
  ],
  "policy": {
    "deadlineMs": 60000,
    "maxAttempts": 2,
    "ttftTimeoutMs": 15000,
    "allowFallback": true
  },
  "budget": {
    "max_cost_per_request": 0.10,
    "on_unknown_price": "block"
  }
}
```

### Usage
Send requests to `POST /v1/chat/completions` with `"model": "combo/balanced-chat"`. Responses stream normally.

---

## 2. 3-Way Parallel Comparison (`parallel_compare`)

Execute requests concurrently across multiple models to compare responses side-by-side. Supports straggler cancellation via quorum.

### Configuration
```json
{
  "name": "compare-three",
  "enabled": true,
  "strategy": "parallel_compare",
  "strategyConfig": {
    "wait": "all",
    "quorum": null
  },
  "candidates": [
    { "provider": "openai", "modelId": "gpt-4o", "group": "main" },
    { "provider": "anthropic", "modelId": "claude-3-5-sonnet", "group": "main" },
    { "provider": "groq", "modelId": "llama-3.3-70b-versatile", "group": "main" }
  ],
  "policy": {
    "deadlineMs": 45000,
    "maxAttempts": 3
  }
}
```

### Usage
Multi-result combos cannot be called via `/v1/chat/completions` (returns `400 combo_requires_run_endpoint`). Execute via the run endpoint:
```bash
curl -X POST "http://localhost:3000/gateway/v1/combos/compare-three/run" \
  -H "Authorization: Bearer gw_prod_key" \
  -H "Content-Type: application/json" \
  -d '{
    "messages": [{"role": "user", "content": "Explain quantum computing in one paragraph."}]
  }'
```

Returns `gateway.combo.run` JSON payload with latency, token counts, cost, and outputs per candidate.

---

## 3. Multi-Model Consensus Synthesis (`synthesis`)

Collect responses from candidate models, anonymize and randomize their labels (`Response A`, `Response B`), and feed them to an independent synthesizer model to produce a consolidated answer.

### Configuration
```json
{
  "name": "synth-answer",
  "enabled": true,
  "strategy": "synthesis",
  "strategyConfig": {
    "min_successes": 2,
    "max_candidate_chars": 6000,
    "template_version": 1,
    "on_synthesis_failure": "return_best_effort"
  },
  "candidates": [
    { "provider": "openai", "modelId": "gpt-4o", "group": "candidates" },
    { "provider": "anthropic", "modelId": "claude-3-5-sonnet", "group": "candidates" },
    { "provider": "groq", "modelId": "llama-3.3-70b-versatile", "group": "synthesizer" }
  ],
  "policy": {
    "deadlineMs": 60000,
    "maxAttempts": 3
  }
}
```

### Usage
Call `POST /v1/chat/completions` with `"model": "combo/synth-answer"`. The synthesizer step streams tokens directly to the client once generation begins.

---

## 4. Multi-Stage Code Review Pipeline (`pipeline`)

Generate code with a builder model, pass the output to an independent reviewer model on a different provider, and enforce structured JSON feedback with automatic 1-shot repair.

### Configuration
```json
{
  "name": "coding-review",
  "enabled": true,
  "strategy": "pipeline",
  "strategyConfig": {
    "stages": [
      {
        "id": "builder",
        "role": "code_generator",
        "use_group": "coders",
        "input": "{{messages}}"
      },
      {
        "id": "reviewer",
        "role": "security_reviewer",
        "use_group": "reviewers",
        "require_distinct_provider_from": ["builder"],
        "input": "Review the following implementation for security vulnerabilities and bugs. Output JSON with fields 'verdict' ('approve'|'revise') and 'notes':\n\n{{stage.builder.output}}",
        "output": { "type": "json" },
        "on_invalid": "retry_once"
      }
    ],
    "revision": {
      "max_revisions": 1,
      "when": "stages.reviewer.output.verdict == 'revise'",
      "target_stage": "builder"
    }
  },
  "candidates": [
    { "provider": "openai", "modelId": "gpt-4o", "group": "coders" },
    { "provider": "anthropic", "modelId": "claude-3-5-sonnet", "group": "reviewers" }
  ],
  "policy": {
    "deadlineMs": 90000,
    "maxAttempts": 4
  }
}
```

### Invariants Enforced:
1. **Distinct Provider Constraint:** The reviewer model is strictly guaranteed to be from a different provider than the generator (`anthropic` vs `openai`).
2. **Bounded Revision Loop:** Revisions are capped at maximum 1 to prevent infinite recursion and cost amplification.
3. **Worst-Case Call Limit:** 2 stages + 1 repair + 2 revision stages = 5 calls (within the system cap of 8 calls).
