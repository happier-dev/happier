import { describe, expect, it } from 'vitest';

import { fetchDirectTransferPayloadViaCarrier } from './directTransferSeedClient';
import { assertWorkspaceSyncSeedExportSucceeded } from './workspaceSyncSeedTransfer';

const thrownBy = async (run: () => unknown): Promise<unknown> => {
  try { await run(); } catch (error) { return error; }
  throw new Error('Expected a failure');
};

const fetchPayload = (transferId: string) => fetchDirectTransferPayloadViaCarrier({
  prepared: { transferId: 'seed', sizeBytes: 3, manifestHash: 'sha256:seed',
    sourceCandidate: { kind: 'http', url: 'http://127.0.0.1:9/transfers/seed', expiresAt: 1, authorizationToken: 'token' } },
  transferId, destinationPath: '/unused', localMachineId: 'machine', sourceMachineId: 'machine',
  fetchPayloadFile: async () => { throw new TypeError('fetch failed', { cause: new Error('other side closed') }); },
});

// A copy that failed before the target wrote anything is a plain failure, not
// an outcome nobody could confirm: the person must be told what went wrong.
describe('a file copy that fails before the target writes', () => {
  it('names a source that could not read its files', async () => {
    expect(await thrownBy(() => assertWorkspaceSyncSeedExportSucceeded({
      success: false, error: 'Source workspace cannot be read', errorCode: 'git_selection_unavailable',
    }))).toMatchObject({ rpcErrorCode: 'git_selection_unavailable', effectAttempted: false });
  });

  it('names a seed that never arrived', async () => {
    expect(await thrownBy(() => fetchPayload('seed'))).toMatchObject({
      code: 'target_bootstrap_offline', effectAttempted: false, cause: { message: 'fetch failed' },
    });
  });

  it('makes no such promise for a file fetched while the target is being written', async () => {
    const failure = await thrownBy(() => fetchPayload('blob'));
    expect(failure).toMatchObject({ message: 'fetch failed' });
    expect(failure).not.toHaveProperty('effectAttempted');
  });
});
