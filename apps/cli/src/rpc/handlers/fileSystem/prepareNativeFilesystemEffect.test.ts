import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { logger } from '@/ui/logger';
import type { FilesystemEffectConfiguration } from './filesystemEffectOperation';
import { prepareNativeFilesystemEffect } from './prepareNativeFilesystemEffect';

afterEach(() => { vi.restoreAllMocks(); });

describe('prepareNativeFilesystemEffect', () => {
  it('keeps the native preparation refusal when the requester release also fails', async () => {
    const warn = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const refusal = new PluginError({ code: 'agent_isolation_unavailable', message: 'Native preparation refused' });
    const effect = prepareNativeFilesystemEffect({
      // The native operation owner starts an OS process; here it refuses before any child exists.
      prepareNativeOperation: async () => { throw refusal; },
      identity: { kind: 'isolated', separationRequired: true, requester: { serverId: 'server', accountId: 'member',
        machineId: 'machine', installationId: 'installation' } },
      operationKey: 'native-refusal',
      // Never read: preparation refuses before the channel is configured.
      configuration: {} as FilesystemEffectConfiguration,
      signal: new AbortController().signal,
      ingress: { transportRequestId: 'request-native-refusal', signal: new AbortController().signal },
      releaseRequester: async () => {
        throw new PluginError({ code: 'requester_material_cleanup_failed', message: 'Requester material cleanup failed' });
      },
    });
    await expect(effect).rejects.toBe(refusal);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      code: 'requester_material_cleanup_failed', requestId: 'request-native-refusal' }));
  });
});
