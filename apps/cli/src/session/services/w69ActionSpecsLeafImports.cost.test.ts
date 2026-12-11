import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLIC_ACTION_INPUT_SCHEMAS, getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ApprovalRequestDecideInputSchema } from '@happier-dev/protocol/actions/specs/approvals';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions/specs/session/transcript';
import { projectExternalSessionBackgroundFollowResult } from '@happier-dev/protocol/actions/specs/session/external';
import { buildSessionTranscriptRetrievalInvocation } from '@/agent/tools/happierTools/runtime/buildSessionTranscriptRetrievalInvocation';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';

const CLI_SRC = resolve(import.meta.dirname, '../..');

const CLEANED_FILES = [
  'session/services/getSessionTranscript.ts',
  'session/services/readSessionRecap.ts',
  'api/session/snapshotSync.ts',
  'session/actions/approvals/liveOrigin.ts',
  'agent/tools/happierTools/runtime/buildSessionTranscriptRetrievalInvocation.ts',
  'session/actions/externalSessions/backgroundFollowTransport.ts',
] as const;

describe('W69 actionSpecs leaf-import elimination cost contract', () => {
  it('removes monolithic @happier-dev/protocol/actions/actionSpecs value imports from all 6 clean files', () => {
    for (const rel of CLEANED_FILES) {
      const src = readFileSync(resolve(CLI_SRC, rel), 'utf8');
      expect(src, `${rel} must not statically import actionSpecs barrel`).not.toMatch(
        /^\s*import\s+(?!type\b)[^;\n]*from\s+['"]@happier-dev\/protocol\/actions\/actionSpecs['"]/m,
      );
    }
  });

  it('preserves exact schema/projector/spec identity with the canonical action catalog', () => {
    expect(ApprovalRequestDecideInputSchema).toBe(PUBLIC_ACTION_INPUT_SCHEMAS['approval.request.decide']);
    expect(SESSION_TRANSCRIPT_GET_MAX_LIMIT).toBe(100);
    expect(projectExternalSessionBackgroundFollowResult).toBe(
      getActionSpec('sessions.external.backgroundFollow.set').surfaceBindings?.plugin?.projectOutput,
    );
    const invoker = buildSessionTranscriptRetrievalInvocation({
      agentId: 'claude',
      agentCatalogEntry: readAgentCatalogSnapshot({ agentId: 'claude' }).catalogEntriesById.claude ?? null,
      sessionId: 'sess-1',
      directory: '/tmp/work',
    });
    expect(invoker).not.toBeNull();
    const cmd = invoker!(42);
    expect(cmd).toContain('"limit":100');
    expect(cmd).toContain('"direction":"before"');
  });
});
