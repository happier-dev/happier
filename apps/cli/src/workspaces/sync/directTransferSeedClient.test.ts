import { describe, expect, it, vi } from 'vitest';

import { createDirectTransferCopy, fetchDirectTransferPayloadViaCarrier } from './directTransferSeedClient';
import { assertWorkspaceSyncSeedExportSucceeded } from './workspaceSyncSeedTransfer';

const thrownBy = async (run: () => unknown): Promise<unknown> => {
  try { await run(); } catch (error) { return error; }
  throw new Error('Expected a failure');
};

const sourceCandidate = { kind: 'http' as const, url: 'http://127.0.0.1:9/transfers/seed', expiresAt: 1, authorizationToken: 'token' };
const sameMachine = createDirectTransferCopy({ sourceCandidate, localMachineId: 'machine', sourceMachineId: 'machine' });

const fetchPayload = (transferId: string, copy = sameMachine) => fetchDirectTransferPayloadViaCarrier({
  copy, prepared: { transferId: 'seed', sizeBytes: 3, manifestHash: 'sha256:seed', sourceCandidate },
  transferId, destinationPath: '/unused',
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
    expect(failure).toMatchObject({ cause: { message: 'fetch failed' },
      message: 'The connection to the computer with the files was lost before all of them were copied' });
    expect(failure).not.toHaveProperty('effectAttempted');
  });

  it('asks for one new connection and no more when the other computer stays away', async () => {
    const closed: number[] = [];
    let port = 40_000;
    const openCarrier = vi.fn(async () => {
      const localPort = port += 1;
      return { localPort, observedPath: 'direct' as const, finiteAdmission: { homeId: 'home', accountId: 'me', grantId: `grant-${localPort}` },
        close: async () => { closed.push(localPort); } };
    });
    const copy = createDirectTransferCopy({ sourceCandidate, localMachineId: 'machine', sourceMachineId: 'other', openCarrier });
    expect(await thrownBy(() => fetchPayload('blob', copy))).toMatchObject({
      message: 'The connection to the computer with the files was lost before all of them were copied' });
    expect(openCarrier).toHaveBeenCalledTimes(2);
    await copy.close();
    expect(closed.sort()).toEqual([40_001, 40_002]);
  });
});
