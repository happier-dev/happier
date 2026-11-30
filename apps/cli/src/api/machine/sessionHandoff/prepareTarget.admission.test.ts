import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';

import { createSessionHandoffPrepareTargetActionHandler } from './prepareTarget';
import { createSessionHandoffPrepareTargetResultGetActionHandler } from './prepareTargetResultGet';
import { invalidRequest, isTerminalHandoffStatus, readPersistedPrepareJob } from './prepareTargetState';
import { handoffTransportUnavailable } from './prepareTransport';

describe('prepare-target carrier admission', () => {
  it('publishes the transport refusal through the durable result', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-handoff-admission-'));
    const handoffId = 'handoff_missing_endpoints';
    const jobId = `prepare_${handoffId}`;
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const activePrepareJobs = new Map<string, Promise<void>>();

    try {
      const handler = createSessionHandoffPrepareTargetActionHandler({
        prepareJobStore,
        sourceExportStore: createSessionHandoffSourceExportStore({ activeServerDir }),
        activePrepareJobs,
        prepareTargetJobLeaseOwnerId: 'test-target-runner',
        runtimeConfig: { activeServerDir },
        acquirePayloadTransport: async () => { throw handoffTransportUnavailable(); },
        importSessionBundle: async () => { throw new Error('A refused handoff must not import'); },
      });

      await expect(handler.handle({
        handoffId,
        sourceMachineId: 'machine_source',
        targetMachineId: 'machine_target',
        negotiatedTransportStrategy: 'direct_peer',
        sourceSessionStorageMode: 'persisted',
        targetPath: '/repo',
        handoffMetadataV2: {
          agentBundleTransferPublication: {
            transferId: `session-handoff:${handoffId}:provider-bundle-file`,
            sizeBytes: 0,
            manifestHash: `sha256:${'0'.repeat(64)}`,
          },
        },
      })).resolves.toMatchObject({ handoffId });
      await activePrepareJobs.get(jobId);
      const get = createSessionHandoffPrepareTargetResultGetActionHandler({ prepareJobStore, readPersistedPrepareJob,
        isTerminalHandoffStatus, invalidRequest });
      await expect(get({ handoffId })).resolves.toMatchObject({ ok: false, errorCode: 'transport_unavailable' });
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });
});
