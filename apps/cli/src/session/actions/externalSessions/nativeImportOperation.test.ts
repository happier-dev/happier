import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { logger } from '@/ui/logger';
import * as atomicFile from '@/utils/fs/writeJsonAtomic';

import * as operations from './operationRecordStore';

const sourceSessionId = 'source-session';
const targetAgent = { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' };
const imported = {
  remoteSessionId: 'native-result',
  checkout: '/fixture/checkout',
  source: { kind: 'ohMyPiAgentDir', agentDir: '/fixture/target-store' },
  linkData: {},
};

async function withAccountStore(run: (activeServerDir: string) => Promise<void>) {
  const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-native-import-operation-'));
  try { await run(activeServerDir); }
  finally { await rm(activeServerDir, { recursive: true, force: true }); }
}

describe('External Sessions native import replay', () => {
  it('uses the returned native ID after the canonical Link service becomes available', async () => {
    await withAccountStore(async activeServerDir => {
      let writes = 0;
      const selector = {
        accountScope: { activeServerDir, accountSubject: 'requester' },
        idempotencyKey: 'admitted-import', sourceSessionId, targetAgent,
      };
      const importSession = async (beforeVendorWrite: () => Promise<void>) => {
        await beforeVendorWrite();
        writes += 1;
        return { ok: true, value: imported } as const;
      };
      // Substitute only the remote Link boundary, after the vendor has written its native ID.
      const firstLink = async () => { throw new Error('fixture Link service unavailable'); };
      await expect(operations.runExternalSessionNativeImportAttempt({ ...selector, importSession, ensureLink: firstLink }))
        .rejects.toThrow('fixture Link service unavailable');
      const ensureLink = async (value: typeof imported) => {
        expect(value).toEqual(imported);
        return { sessionId: 'converted-session', alreadyImported: false };
      };
      const result = await operations.runExternalSessionNativeImportAttempt({ ...selector, importSession, ensureLink });
      expect(result).toEqual({ ok: true, conversion: { sessionId: 'converted-session', alreadyImported: false } });
      expect(await operations.runExternalSessionNativeImportAttempt({ ...selector, importSession, ensureLink: firstLink })).toEqual(result);
      // The vendor writes a new journal on *every* invocation of Oh My Pi import.
      expect(writes).toBe(1);
    });
  });

  it('allows the same request to complete after a definitive prewrite refusal', async () => {
    await withAccountStore(async activeServerDir => {
      let writes = 0;
      const selector = {
        accountScope: { activeServerDir, accountSubject: 'requester' },
        idempotencyKey: 'same-local-key', sourceSessionId, targetAgent,
        async ensureLink(value: typeof imported) {
          expect(value).toEqual(imported);
          return { sessionId: 'converted-session', alreadyImported: false };
        },
      };
      await expect(operations.runExternalSessionNativeImportAttempt({
        ...selector,
        async importSession() {
          return { ok: false, error: { code: 'not_allowed', message: 'Fixture Agent unavailable' } };
        },
      })).resolves.toMatchObject({ ok: false, error: { code: 'not_allowed' } });
      await expect(operations.runExternalSessionNativeImportAttempt({
        ...selector,
        async importSession(beforeVendorWrite) {
          await beforeVendorWrite();
          writes += 1;
          return { ok: true, value: imported };
        },
      })).resolves.toMatchObject({ ok: true, conversion: { sessionId: 'converted-session' } });
      expect(writes).toBe(1);
    });
  });

  it.each(['thrown', 'typed'] as const)('reports and retains a %s vendor interruption', async kind => {
    await withAccountStore(async activeServerDir => {
      const selector = {
        accountScope: { activeServerDir, accountSubject: 'requester' },
        idempotencyKey: 'same-local-key', sourceSessionId, targetAgent,
        async ensureLink() { throw new Error('The vendor did not return an identity'); },
      };
      const vendorStore = join(activeServerDir, 'vendor');
      await mkdir(vendorStore);
      const journalId = 'c0baef4a-370a-486d-bab5-8088accae491';
      const journal = JSON.stringify({
        type: 'session', version: 3, id: journalId,
        timestamp: '2026-12-10T00:00:00.000Z', cwd: imported.checkout,
      }) + '\n';
      const journalPath = join(vendorStore, `${journalId}.jsonl`);
      const importSession: Parameters<typeof operations.runExternalSessionNativeImportAttempt>[0]['importSession'] =
        async beforeVendorWrite => {
          await beforeVendorWrite();
          await writeFile(journalPath, journal, { flag: 'wx' });
          if (kind === 'thrown') throw new Error('Fixture vendor process lost its reply');
          return {
            ok: false, vendorCode: 'agent_error', error: { code: 'read_failed', message: 'Fixture vendor could not report the native result' },
          };
        };
      const reportAbnormalWrite = vi.spyOn(logger, 'debug').mockImplementation(() => {});
      try {
        await expect(operations.runExternalSessionNativeImportAttempt({ ...selector, importSession }))
          .resolves.toMatchObject({ ok: false, error: { code: 'reconciliation_required' } });
        if (kind === 'typed') {
          expect(reportAbnormalWrite.mock.calls.filter(([, record]) =>
            (record as { context?: string } | undefined)?.context === 'native_import.vendor_write')).toEqual([
            ['[externalSessions][internal_error]', {
              context: 'native_import.vendor_write', errorCode: 'agent_error',
            }],
          ]);
        }
      } finally {
        reportAbnormalWrite.mockRestore();
      }
      await expect(operations.runExternalSessionNativeImportAttempt({
        ...selector,
        async importSession() { throw new Error('The vendor write must never run again'); },
      })).resolves.toMatchObject({ ok: false, error: { code: 'reconciliation_required' } });
      expect(await readdir(vendorStore)).toEqual([`${journalId}.jsonl`]);
      expect(await readFile(journalPath, 'utf8')).toBe(journal);
    });
  });

  it.each(['saved', 'save_failed'] as const)('preserves a definite no-write refusal with a %s receipt', async settlement => {
    await withAccountStore(async activeServerDir => {
      const saveReceipt = vi.spyOn(atomicFile, 'writeJsonAtomic');
      const reportReceiptFailure = vi.spyOn(logger, 'debug').mockImplementation(() => {});
      const selector = {
        accountScope: { activeServerDir, accountSubject: 'requester' },
        idempotencyKey: 'confirmed-noop', sourceSessionId, targetAgent,
        async importSession(beforeVendorWrite: () => Promise<void>) {
          await beforeVendorWrite();
          if (settlement === 'save_failed') {
            saveReceipt.mockRejectedValueOnce(Object.assign(new Error('Fixture disk is full'), { code: 'ENOSPC' }));
          }
          return { ok: false, error: { code: 'native_import_no_identity', message: 'Fixture vendor reported no native write' },
            writeEffect: 'none' } as const;
        },
        async ensureLink() { throw new Error('No native Session was written'); },
      };
      const expected = { ok: false, error: { code: 'native_import_no_identity' } };
      try {
        await expect(operations.runExternalSessionNativeImportAttempt(selector)).resolves.toMatchObject(expected);
        if (settlement === 'save_failed') {
          expect(reportReceiptFailure).toHaveBeenCalledWith('[externalSessions][internal_error]', expect.objectContaining({
            context: 'native_import.no_write_receipt_save', code: 'ENOSPC',
          }));
        }
        await expect(operations.runExternalSessionNativeImportAttempt({
          ...selector,
          async importSession() { throw new Error('The vendor must not run again on a replay'); },
        })).resolves.toMatchObject(settlement === 'saved' ? expected : {
          ok: false, error: { code: 'reconciliation_required' },
        });
      } finally {
        reportReceiptFailure.mockRestore();
        saveReceipt.mockRestore();
      }
    });
  });

  it('retains the submitted recovery when a known native ID cannot be saved', async () => {
    await withAccountStore(async activeServerDir => {
      const journalPath = join(activeServerDir, 'native-result.jsonl');
      const selector = {
        accountScope: { activeServerDir, accountSubject: 'requester' },
        idempotencyKey: 'admitted-import', sourceSessionId, targetAgent,
        async ensureLink() { throw new Error('Link cannot start without the durable native identity'); },
      };
      const saveReceipt = vi.spyOn(atomicFile, 'writeJsonAtomic');
      try {
        await expect(operations.runExternalSessionNativeImportAttempt({
          ...selector,
          async importSession(beforeVendorWrite) {
            await beforeVendorWrite();
            await writeFile(journalPath, JSON.stringify({
              type: 'session', version: 3, id: imported.remoteSessionId, cwd: imported.checkout,
            }) + '\n', { flag: 'wx' });
            saveReceipt.mockRejectedValueOnce(Object.assign(new Error('Fixture disk is full'), { code: 'ENOSPC' }));
            return { ok: true, value: imported };
          },
        })).resolves.toMatchObject({ ok: false, error: { code: 'reconciliation_required' } });
        await expect(operations.runExternalSessionNativeImportAttempt({
          ...selector,
          async importSession() { throw new Error('The saved Session would be duplicated'); },
        })).resolves.toMatchObject({ ok: false, error: { code: 'reconciliation_required' } });
        expect(JSON.parse(await readFile(journalPath, 'utf8'))).toMatchObject({ id: imported.remoteSessionId });
      } finally {
        saveReceipt.mockRestore();
      }
    });
  });

  it('returns the completed Link if saving its final receipt fails', async () => {
    await withAccountStore(async activeServerDir => {
      const selector = {
        accountScope: { activeServerDir, accountSubject: 'requester' },
        idempotencyKey: 'completed-link', sourceSessionId, targetAgent,
      };
      const saveReceipt = vi.spyOn(atomicFile, 'writeJsonAtomic');
      try {
        await expect(operations.runExternalSessionNativeImportAttempt({
          ...selector,
          async importSession(beforeVendorWrite) {
            await beforeVendorWrite();
            return { ok: true, value: imported };
          },
          async ensureLink() {
            saveReceipt.mockRejectedValueOnce(Object.assign(new Error('Fixture disk is full'), { code: 'ENOSPC' }));
            return { sessionId: 'converted-session', alreadyImported: false };
          },
        })).resolves.toMatchObject({ ok: true, conversion: { sessionId: 'converted-session' } });
        await expect(operations.runExternalSessionNativeImportAttempt({
          ...selector,
          async importSession() { throw new Error('The saved Session would be duplicated'); },
          async ensureLink(value) {
            expect(value).toEqual(imported);
            return { sessionId: 'converted-session', alreadyImported: true };
          },
        })).resolves.toMatchObject({ ok: true, conversion: { sessionId: 'converted-session', alreadyImported: true } });
      } finally {
        saveReceipt.mockRestore();
      }
    });
  });

  it('refuses changed intent while the first request is still opening its source', async () => {
    await withAccountStore(async activeServerDir => {
      const sourceOpened = Promise.withResolvers<void>();
      const sourceReady = Promise.withResolvers<void>();
      const selector = {
        accountScope: { activeServerDir, accountSubject: 'requester' },
        idempotencyKey: 'same-local-key', sourceSessionId, targetAgent,
        async importSession(beforeVendorWrite: () => Promise<void>) {
          sourceOpened.resolve();
          await sourceReady.promise;
          await beforeVendorWrite();
          return { ok: true, value: imported } as const;
        },
        async ensureLink() { return { sessionId: 'converted-session', alreadyImported: false }; },
      };
      const first = operations.runExternalSessionNativeImportAttempt(selector);
      await Promise.race([first, sourceOpened.promise]);
      try {
        await expect(operations.runExternalSessionNativeImportAttempt({ ...selector, sourceSessionId: 'different-source' }))
          .resolves.toMatchObject({ ok: false, error: { code: 'operation_conflict' } });
      } finally {
        sourceReady.resolve();
        await first;
      }
    });
  });

  it('keeps an identical request key and source Session ID scoped to the admitting Account', async () => {
    await withAccountStore(async activeServerDir => {
      const execute = async (accountSubject: string, sessionId: string) => operations.runExternalSessionNativeImportAttempt({
        accountScope: { activeServerDir, accountSubject }, idempotencyKey: 'same-local-key', sourceSessionId, targetAgent,
        importSession: async beforeVendorWrite => {
          await beforeVendorWrite();
          return { ok: true, value: imported };
        },
        ensureLink: async () => ({ sessionId, alreadyImported: false }),
      });
      expect(await execute('requester', 'requester-converted')).toMatchObject({ ok: true, conversion: { sessionId: 'requester-converted' } });
      expect(await execute('installed', 'installed-converted')).toMatchObject({ ok: true, conversion: { sessionId: 'installed-converted' } });
      expect(await execute('requester', 'unused')).toMatchObject({ ok: true, conversion: { sessionId: 'requester-converted' } });
    });
  });
});
