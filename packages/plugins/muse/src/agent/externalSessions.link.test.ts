import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { museExternalSessionsContribution } from './externalSessions.js';
import { readMuseRecord } from './events.js';
import { createMuseMspProcessFixture, readMuseMspProcessAudit } from './testkit/mspProcess.js';

it('pages the recorded isolated Muse store only on an owner-admitted retained source', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'happier-muse-recorded-home-'));
  try {
    const bytes = await readFile(new URL('./testkit/fixtures/history.json', import.meta.url));
    const recording = readMuseRecord(JSON.parse(bytes.toString('utf8').replaceAll('[TEMP]/history', scratch)));
    if (!Array.isArray(recording.rows)) throw new Error('Missing native history capture');
    const sessionId = readMuseRecord(readMuseRecord(readMuseRecord(recording.rows[3]).message).params).sessionId;
    if (typeof sessionId !== 'string') throw new Error('Captured native identity is missing');
    const auditPath = join(scratch, 'native-audit.json');
    const signal = new AbortController().signal;
    const { launch: _launch, ...boundary } = await createMuseMspProcessFixture({ recording, auditPath,
      expectedDataDirectory: join(scratch, 'data'), playbackSteps: [{ requestRow: 5, receiveUntilRow: 7 }] });
    const exec = createStablePluginExecService({ signal, isOccurrenceCurrent: () => true, ...boundary });
    const request = { exec, signal, source: { kind: 'museNative', museHome: join(scratch, 'data', 'muse') },
      remoteSessionId: sessionId, direction: 'older' as const, maxItems: 100, maxSerializedBytes: 524_288,
      managedEndpointRead: async () => { throw new Error('No managed endpoint needed'); },
      ripgrep: { run: async () => { throw new Error('No ripgrep needed'); } },
    };
    const recorded = { ...request, recordedNativeSource: true as const };
    const page = await museExternalSessionsContribution.pageTranscript(recorded);
    expect(page).toMatchObject({ ok: true });
    if (!page.ok) return;
    expect(page.value.items.map(item => item.messageRole)).toEqual(expect.arrayContaining(['user', 'agent']));
    const audit = await readMuseMspProcessAudit(auditPath);
    expect(audit.commandCount).toBe(0);
    expect(await museExternalSessionsContribution.pageTranscript(request)).toMatchObject({ ok: false });
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

it.each(['exact filter', 'unconfirmed filter', 'foreign session'] as const)(
  'checks the detached lookup response for a retained Muse session with %s',
  async (variant) => {
    const bytes = await readFile(new URL('./testkit/fixtures/isolated-auto-review-link.json', import.meta.url));
    const recording = readMuseRecord(JSON.parse(bytes.toString('utf8')));
    if (!Array.isArray(recording.rows)) throw new Error('Missing native recording');
    const responseRow = readMuseRecord(recording.rows[6]);
    const listed = readMuseRecord(responseRow.message);
    const summary = readMuseRecord(listed.result);
    if (!Array.isArray(summary.sessions)) throw new Error('Missing native session list');
    const session = readMuseRecord(summary.sessions[0]);
    if (typeof session.sessionId !== 'string' || typeof session.path !== 'string') throw new Error('Incomplete native session');
    const remoteSessionId = session.sessionId;
    const path = session.path;
    const resultBody = variant === 'unconfirmed filter' ? { ...summary, appliedFilter: null }
      : variant === 'foreign session' ? { ...summary, sessions: [{ ...session, sessionId: 'different-session' }] }
        : summary;
    const rows = [...recording.rows.slice(0, 6), { ...responseRow, message: { ...listed, result: resultBody } }];
    const { launch: _launch, ...boundary } = await createMuseMspProcessFixture({ recording: { rows },
      playbackSteps: [{ requestRow: 3, receiveUntilRow: 5 }, { requestRow: 5, receiveUntilRow: 7 }] });
    const signal = new AbortController().signal;
    const exec = createStablePluginExecService({ signal, isOccurrenceCurrent: () => true, ...boundary });
    const result = await museExternalSessionsContribution.resolveLinkIdentity({ exec, signal,
      managedEndpointRead: async () => { throw new Error('No managed endpoint needed'); },
      ripgrep: { run: async () => { throw new Error('No ripgrep needed'); } },
      source: { kind: 'museNative' }, remoteSessionId, maxSerializedBytes: 64 * 1024 });

    if (variant === 'exact filter') {
      expect(result).toEqual({ ok: true, value: { source: { kind: 'museNative', museHome: '/fixture/muse' },
        remoteSessionId, linkData: { museHome: '/fixture/muse', sessionId: remoteSessionId, path } } });
    } else {
      expect(result).toMatchObject({ ok: false, code: 'source_unreachable' });
    }
  },
);
