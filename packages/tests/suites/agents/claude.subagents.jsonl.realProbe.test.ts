// Claude integration release QA runs test:agents for this file with a disposable signed-in Claude CLI, HAPPIER_TEST_REAL_CLAUDE=1 and HAPPIER_TEST_REAL_CLAUDE_FULL=1 for the full probe.
/**
 * Real Claude Code probe (opt-in):
 * - Runs the locally installed "claude" CLI (must already be authenticated on the host).
 * - Forces a Task/subagent spawn.
 * - Validates that Claude Code writes per-subagent JSONL output files under ".claude/projects/<project>/<session_id>/subagents/".
 *
 * Enable locally:
 *   HAPPIER_TEST_REAL_CLAUDE=1 HAPPIER_TEST_REAL_CLAUDE_FULL=1 yarn -s workspace @happier-dev/tests test:agents claude.subagents.jsonl.realProbe.test.ts
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  findClaudeSubagentJsonlPath,
  runRealClaudeCliStreamJsonProbe,
} from '../../src/testkit/providers/claude/realClaudeCliProbe';

const ENABLED = process.env.HAPPIER_TEST_REAL_CLAUDE === '1';
const FULL_PROBE = process.env.HAPPIER_TEST_REAL_CLAUDE_FULL === '1';

describe('real Claude subagent JSONL probe', () => {
  if (!ENABLED || !FULL_PROBE) {
    it.skip('requires HAPPIER_TEST_REAL_CLAUDE=1 and HAPPIER_TEST_REAL_CLAUDE_FULL=1 (opt-in)', () => {});
    return;
  }

  it(
    'writes per-subagent JSONL files under .claude/projects/**/<session_id>/subagents/agent-<agent_id>.jsonl after Task spawn',
    { timeout: 120_000 },
    async () => {
      if (process.platform === 'win32') {
        throw new Error('Real Claude CLI probe is not supported on Windows in this repo.');
      }

      const prompt = [
        'This is a test harness for validating Claude Code subagent JSONL output.',
        'You MUST spawn a single subagent (Claude may use Task or Agent depending on build).',
        'Do not use Bash. Do not access files. Do not use any other tools.',
        'Ask the subagent to reply with EXACT text: SUBAGENT_OK.',
        'After spawning the subagent, reply yourself with EXACT text: OK.',
      ].join('\n');

      const result = await runRealClaudeCliStreamJsonProbe({
        prompt,
        timeoutMs: 90_000,
        maxTurns: 4,
        stopWhen: ({ toolUseNames, toolResults }) => {
          const hasSubagentTool = toolUseNames.some((t) => t === 'Task' || t === 'Agent');
          const hasAgentId = toolResults.some((r) => {
            if (!r.result || typeof r.result !== 'object' || Array.isArray(r.result)) return false;
            const tur = (r.result as any)?.tool_use_result;
            if (!tur || typeof tur !== 'object' || Array.isArray(tur)) return false;
            const agentId = typeof tur.agent_id === 'string'
              ? tur.agent_id.trim()
              : typeof tur.agentId === 'string'
                ? tur.agentId.trim()
                : '';
            return Boolean(agentId);
          });
          return hasSubagentTool && hasAgentId;
        },
      });

      expect(result.toolUseNames.some((t) => t === 'Task' || t === 'Agent')).toBe(true);
      expect(typeof result.sessionId === 'string' && result.sessionId.trim().length > 0).toBe(true);
      expect(result.agentIds.length).toBeGreaterThan(0);

      const sessionId = String(result.sessionId);
      const agentId = String(result.agentIds[0] ?? '').trim();
      expect(agentId.length).toBeGreaterThan(0);

      const jsonlPath = findClaudeSubagentJsonlPath({ sessionId, agentId });
      expect(jsonlPath).toBeTruthy();
      if (!jsonlPath) return;

      const content = readFileSync(jsonlPath, 'utf8');
      expect(content.trim().length).toBeGreaterThan(0);
      expect(content).toContain(agentId);
    },
  );
});
