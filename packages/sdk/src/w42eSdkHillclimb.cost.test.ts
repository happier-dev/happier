import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import type { ExternalActionMachineBootstrapV1 } from '@happier-dev/protocol/actions';
import { loadSdkActionSpec } from './actions/loadPublicActionSpec.js';
import { resolveMachineProtectedActionMaterial } from './machines.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('W42-E External SDK hill-climb cost contracts', () => {
  it('caches resolved ActionSpecs in loadSdkActionSpec and avoids repeated async loader bounces', async () => {
    const spec1 = await loadSdkActionSpec('session.message.send');
    expect(spec1).toBeDefined();
    const spec2 = await loadSdkActionSpec('session.message.send');
    expect(spec2).toBe(spec1);

    const src = readFileSync(resolve(here, 'actions/loadPublicActionSpec.ts'), 'utf8');
    expect(src).toMatch(/new Map<string,\s*ActionSpec/);
  });

  it('indexes machine bootstrap rows in O(1) via WeakMap while preserving runner ambiguity refusal', async () => {
    const rawRows: ExternalActionMachineBootstrapV1[] = Array.from({ length: 300 }, (_, i) => ({
      id: `m_${i}`,
      kind: 'persistent',
      active: true,
      revokedAt: null,
      replacedByMachineId: null,
      installationId: `inst_${i}`,
      dataEncryptionKey: null,
      access: {
        custodian: { accountId: 'acct_1' },
        resourceMode: 'e2ee',
        accessState: 'ready',
      },
    })) as unknown as ExternalActionMachineBootstrapV1[];

    let indexReads = 0;
    const instrumentedRows = new Proxy(rawRows, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          indexReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    for (let i = 0; i < 100; i += 1) {
      const resolved = await resolveMachineProtectedActionMaterial({
        rows: instrumentedRows,
        target: { kind: 'machine', machineId: 'm_299' },
        homeServerIdentityId: 'home_1',
        accountId: 'acct_1',
        accountE2eeCustody: 'active',
      });
      expect(resolved).toEqual({ kind: 'account', cacheable: true });
    }
    // Single O(N) index build (300 reads) instead of 100 * 300 = 30,000 linear scan reads.
    expect(indexReads).toBeLessThanOrEqual(rawRows.length + 5);

    // Ambiguous runner claims for the same sessionId must still fail closed.
    const runnerRows = [
      {
        id: 'r_1',
        kind: 'ephemeral_session_runner',
        active: true,
        revokedAt: null,
        replacedByMachineId: null,
        runnerClaim: { payload: { binding: { sessionId: 'sess_dup' } } },
      },
      {
        id: 'r_2',
        kind: 'ephemeral_session_runner',
        active: true,
        revokedAt: null,
        replacedByMachineId: null,
        runnerClaim: { payload: { binding: { sessionId: 'sess_dup' } } },
      },
    ] as unknown as ExternalActionMachineBootstrapV1[];
    expect(await resolveMachineProtectedActionMaterial({
      rows: runnerRows,
      target: { kind: 'session', sessionId: 'sess_dup' },
      homeServerIdentityId: 'home_1',
      accountId: 'acct_1',
      accountE2eeCustody: 'active',
    })).toEqual({ kind: 'unavailable' });
  });

  it('keeps action-only transcript imports lazy and avoids spurious publish notifications in sessionController', () => {
    const src = readFileSync(resolve(here, 'live/sessionController.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s+.*from\s+['"]@happier-dev\/protocol\/actions\/specs\/session\/persistedTranscript['"]/m);
    expect(src).not.toMatch(/^\s*import\s+.*from\s+['"]@happier-dev\/agents\/runtime\/facets\/transcriptSource['"]/m);
    expect(src).toMatch(/pendingRequests\.length === 0/);
  });
});
