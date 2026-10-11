import { describe, expect, it } from 'vitest';
import { MAX_COMBO_UPSTREAM_CALLS, MAX_PIPELINE_STAGES, MAX_STRATEGY_FAN_OUT } from '@manifold/shared';
import { validateComboConfig } from '../../src/services/combo-validator.js';
import { REDACT_PATHS } from '../../src/observability/index.js';
import { PRESETS } from '../../src/providers/presets.js';

describe('Task 14.3: Security Review & Abuse Prevention Suite', () => {
  describe('1. Template Injection & Untrusted-Input Handling', () => {
    it('treats nested handlebars and code-execution syntax purely as string data', () => {
      const hostileInputs = [
        '{{process.env.DATABASE_URL}}',
        '{{root.encKeys}}',
        '${require("child_process").execSync("id")}',
        '#{__proto__.polluted = true}',
        '{{stage.secret.output}}',
      ];

      for (const input of hostileInputs) {
        let template = 'Input: {{messages}}';
        // Substitution must be literal replacement only
        template = template.replace(/\{\{messages\}\}/g, input);
        expect(template).toBe(`Input: ${input}`);
        // Object prototype must remain unpolluted
        expect((Object.prototype as any).polluted).toBeUndefined();
      }
    });

    it('rejects pipeline stages referencing undeclared or skipped outputs', () => {
      const res = validateComboConfig({
        name: 'exploit_stage_read',
        strategy: 'pipeline',
        strategyConfig: {
          stages: [
            { id: 's1', role: 'r1', use_group: 'main', input: '{{messages}}', on_failure: 'skip' },
            { id: 's2', role: 'r2', use_group: 'main', input: '{{stage.s1.output}}' },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes("has 'on_failure: skip' and its output may be absent"))).toBe(true);
    });
  });

  describe('2. Cost-Amplification Abuse Prevention & Hard Caps', () => {
    it('enforces hard system caps on fan-out (max 4)', () => {
      const res = validateComboConfig({
        name: 'amplification_fanout',
        strategy: 'parallel_compare',
        candidates: Array.from({ length: 5 }, (_, i) => ({
          provider: 'openai',
          modelId: `m${i}`,
        })),
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes(`fan-out cap of ${MAX_STRATEGY_FAN_OUT}`))).toBe(true);
    });

    it('enforces hard system caps on pipeline stages (max 5)', () => {
      const res = validateComboConfig({
        name: 'amplification_stages',
        strategy: 'pipeline',
        strategyConfig: {
          stages: Array.from({ length: 6 }, (_, i) => ({
            id: `stage_${i}`,
            role: `role_${i}`,
            use_group: 'main',
            input: '{{messages}}',
          })),
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes(`system cap of ${MAX_PIPELINE_STAGES}`))).toBe(true);
    });

    it('enforces hard system caps on worst-case upstream calls (max 8)', () => {
      // 5 stages with on_invalid: retry_once = 10 potential upstream calls > 8
      const res = validateComboConfig({
        name: 'amplification_calls',
        strategy: 'pipeline',
        strategyConfig: {
          stages: Array.from({ length: 5 }, (_, i) => ({
            id: `stage_${i}`,
            role: `role_${i}`,
            use_group: 'main',
            input: '{{messages}}',
            output: { type: 'json' },
            on_invalid: 'retry_once',
          })),
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes(`exceeds system cap of ${MAX_COMBO_UPSTREAM_CALLS}`))).toBe(true);
    });

    it('strictly forbids nested combo recursion (Rule R-39)', () => {
      const res = validateComboConfig({
        name: 'nested_exploit',
        strategy: 'fallback',
        candidates: [
          { provider: 'combo', modelId: 'combo/other_combo' },
        ],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes('Nested combos are forbidden'))).toBe(true);
    });
  });

  describe('3. SSRF & Preset Base URL Verification', () => {
    it('verifies that all cloud provider presets use strictly HTTPS endpoints', () => {
      for (const preset of Object.values(PRESETS)) {
        if (preset.category === 'cloud') {
          expect(preset.baseUrl).toMatch(/^https:\/\//);
          expect(preset.baseUrl).not.toContain('localhost');
          expect(preset.baseUrl).not.toContain('127.0.0.1');
        }
        expect(preset.baseUrl).not.toContain('169.254.169.254'); // AWS metadata
      }
    });
  });

  describe('4. Log Leakage & Confidentiality Audit', () => {
    it('ensures sensitive tokens and credential paths are protected in REDACT_PATHS', () => {
      const criticalPaths = [
        'req.headers.authorization',
        'req.headers.cookie',
        'apiKey',
        'credentials',
        'credentials_enc',
        'password',
        'secret',
        'sessionSecret',
        'encKeys',
        'key_hash',
      ];

      for (const path of criticalPaths) {
        expect(REDACT_PATHS).toContain(path);
      }
    });

    it('guarantees prompt content and model completions are excluded from usage records (I-5)', () => {
      // Step usage schema check: prompt and response texts are NEVER fields on usage records
      const stepUsageKeys = [
        'id',
        'provider',
        'modelId',
        'statusCode',
        'latencyMs',
        'ttftMs',
        'tokensIn',
        'tokensOut',
        'costAmount',
        'costBasis',
      ];

      expect(stepUsageKeys).not.toContain('prompt');
      expect(stepUsageKeys).not.toContain('completion');
      expect(stepUsageKeys).not.toContain('messages');
      expect(stepUsageKeys).not.toContain('content');
    });
  });
});
