import * as React from 'react';
import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RETENTION_SUMMARY_PATH_V1 } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createPlainSessionByIdResponseFixture,
  createSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createExpoFileSystemFileMock } from '@/dev/testkit/mocks/expoFileSystem';

// The Home's HTTP and the platform's file chooser are the boundaries; the sheet runs the real
// `session.export` Action, its admission, the transcript read and the file custody beneath it.
const native = vi.hoisted(() => ({
  fileSystem: null as ReturnType<typeof createExpoFileSystemFileMock> | null,
  handoff:
    vi.fn<(input: { fileUri: string }) => Promise<{ canceled: boolean }>>(),
}));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
    { platformOS: 'android' },
  ),
);
vi.mock('expo-file-system', async () => {
  native.fileSystem = (
    await import('@/dev/testkit/mocks/expoFileSystem')
  ).createExpoFileSystemFileMock();
  return native.fileSystem.module;
});
vi.mock('@/sync/runtime/files/nativeFileActions', () => ({
  performAndroidFileAction: native.handoff,
}));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const initialState = storage.getState();

function SelectionPress(props: { testID: string; onPress: () => void }) {
  return React.createElement('SelectionPress', props);
}

type StepNode = Readonly<{
  props: {
    testID?: unknown;
    accessibilityState?: { checked?: boolean; selected?: boolean };
  };
}>;

/** Each export step's state as the timeline presents it: done, current, or still to come. */
function stepStates(
  screen: Readonly<{
    root: { findAll: (predicate: (node: StepNode) => boolean) => StepNode[] };
  }>,
): Record<string, string> {
  const states: Record<string, string> = {};
  for (const node of screen.root.findAll(
    (candidate) =>
      String(candidate.props.testID ?? '').startsWith('export-step-') &&
      candidate.props.accessibilityState !== undefined,
  )) {
    const state = node.props.accessibilityState!;
    states[String(node.props.testID).slice('export-step-'.length)] =
      state.checked ? 'done' : state.selected ? 'current' : 'pending';
  }
  return states;
}

async function zipEntryNames(bytes: Uint8Array<ArrayBuffer>): Promise<string[]> {
  const reader = new ZipReader(new BlobReader(new Blob([bytes])), { useWebWorkers: false, useCompressionStream: false });
  const names = (await reader.getEntries()).map((entry) => entry.filename);
  await reader.close();
  return names;
}

describe('ExportSheet', () => {
  beforeEach(async () => {
    await homes.reset();
    storage.setState(initialState, true);
    await import('expo-file-system');
    native.fileSystem!.files.clear();
    native.handoff.mockReset().mockResolvedValue({ canceled: false });
  });
  afterEach(() => standardCleanup());

  it('writes the selected messages as they are loaded, an External Session’s too, with no transcript read', async () => {
    // The selection is already on screen: an External Session has no Cloud transcript to read, and a hosted one needs none.
    await homes.addHome({
      name: 'Exports',
      serverUrl: 'https://export.test',
      accountId: 'export-owner',
      currentAccount: true,
      accountEncryptionMode: 'plain',
    });
    const requestsBefore = homes.requests.length;
    let release!: () => void;
    const handedOff = new Promise<void>((resolve) => {
      release = resolve;
    });
    let savedText = '';
    native.handoff.mockImplementation(async ({ fileUri }) => {
      savedText = new TextDecoder().decode(
        Uint8Array.from(native.fileSystem!.files.get(fileUri)!),
      );
      await handedOff;
      return { canceled: false };
    });

    const { ExportSheet } = await import('./ExportSheet');
    const screen = await renderScreen(
      <ExportSheet
        onClose={() => {}}
        initialScope="selection"
        sessionId="export-session"
        selectedMessages={[
          { id: 'external-2', kind: 'user-text', localId: null, createdAt: 2, seq: 2, text: 'Keep this message' },
          // A machine-only message carries no Cloud seq; it is exported all the same.
          { id: 'external-local', kind: 'user-text', localId: null, createdAt: 3, text: 'And this one' },
        ]}
      />,
    );
    const start = screen.root.find(
      (node) =>
        node.props.testID === 'export-sheet-start' &&
        typeof node.props.onPress === 'function',
    );
    await act(async () => {
      start.props.onPress();
    });
    await vi.waitFor(() => expect(
        savedText !== '' || screen.findAllByTestId('export-sheet-error').length > 0,
    ).toBe(true));
    expect(screen.findAllByTestId('export-sheet-error'), screen.getTextContent()).toHaveLength(0);
    // Nothing was read; the file is with the platform's save sheet.
    expect(homes.requests.slice(requestsBefore).filter((request) => request.path.includes('/messages'))).toEqual([]);
    expect(stepStates(screen)).toEqual({ read: 'done', save: 'current' });
    expect(savedText.indexOf('Keep this message')).toBeGreaterThanOrEqual(0);
    expect(savedText.indexOf('And this one')).toBeGreaterThan(savedText.indexOf('Keep this message'));

    await act(async () => {
      release();
    });
    await vi.waitFor(() =>
      expect(
        screen.root.findAllByProps({ testID: 'export-sheet-done' }).length,
      ).toBeGreaterThan(0),
    );
    expect(screen.getTextContent()).toContain(
      'happier-export-session-selection.md',
    );
  });

  it.each(['original', 'signed out', 'replacement'] as const)('exports the toolbar selection for its original Account (%s)', async (account) => {
    // The selection is already on screen: an External Session has no Cloud transcript to read, and a hosted one needs none.
    const serverId = await homes.addHome({
      name: 'Exports',
      serverUrl: 'https://export.test',
      accountId: 'export-owner',
      currentAccount: true,
      accountEncryptionMode: 'plain',
    });
    const requestsBefore = homes.requests.length;
    let release!: () => void;
    const handedOff = new Promise<void>((resolve) => {
      release = resolve;
    });
    let savedText = '';
    native.handoff.mockImplementation(async ({ fileUri }) => {
      savedText = new TextDecoder().decode(
        Uint8Array.from(native.fileSystem!.files.get(fileUri)!),
      );
      await handedOff;
      return { canceled: false };
    });

    const { AppSessionTranscriptSourceProvider } = await import('../transcript/source/appSessionTranscriptSource');
    const { TranscriptMessageSelectionProvider, useTranscriptSelectionActions } =
      await import('../transcript/messageSelection/TranscriptMessageSelectionContext');
    const { TranscriptSelectionToolbarController } = await import('../transcript/messageSelection/TranscriptSelectionToolbarController');
    const sessionId = 'export-session';
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId })]);
    storage.getState().applyMessages(sessionId, [
      { id: 'keep', role: 'user', seq: 2, localId: null, createdAt: 2, isSidechain: false, content: { type: 'text', text: 'Keep this message' } },
      { id: 'discard', role: 'user', seq: 3, localId: null, createdAt: 3, isSidechain: false, content: { type: 'text', text: 'And exclude this one' } },
    ]);
    const transcript = storage.getState().sessionMessages[sessionId]!;
    const selected = Object.values(transcript.messagesById).find(message => message.seq === 2)!;
    function ToolbarSelection() {
      const selection = useTranscriptSelectionActions();
      return <>
        <SelectionPress testID="select-export-message" onPress={() => selection.enter(selected.id)} />
        <TranscriptSelectionToolbarController bulkCopyFormat="markdown_labeled"
          roleLabels={{ user: 'You', assistant: 'Assistant' }} sendToSessionEnabled={false} />
      </>;
    }
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(
      <AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId}>
        <TranscriptMessageSelectionProvider sessionId={sessionId} eligibleMessageIdsInOrder={transcript.messageIdsOldestFirst}>
          <ToolbarSelection />
        </TranscriptMessageSelectionProvider>
      </AppSessionTranscriptSourceProvider>,
      { wrapper: ModalProvider },
    );
    await act(async () => { screen.pressByTestId('select-export-message'); });
    await vi.waitFor(() => expect(screen.findByTestId('transcript-selection-export')).toBeTruthy());
    await act(async () => { screen.pressByTestId('transcript-selection-export'); });
    if (account === 'signed out') {
      const { TokenStorage } = await import('@/auth/storage/tokenStorage');
      expect(await TokenStorage.removeCredentialsForServerUrl('https://export.test', { serverId })).toBe(true);
    } else if (account === 'replacement') {
      // The app shell's modal host survives a same-Home credential change.
      await act(async () => { await homes.switchAccount(serverId, 'export-other', { currentAccount: true }); });
    }
    const start = screen.root.find(
      (node) =>
        node.props.testID === 'export-sheet-start' &&
        typeof node.props.onPress === 'function',
    );
    await act(async () => {
      start.props.onPress();
    });
    if (account !== 'original') {
      release();
      await vi.waitFor(() => expect(
        screen.findAllByTestId('export-sheet-error').length > 0 || native.handoff.mock.calls.length > 0,
      ).toBe(true));
      expect(native.handoff).not.toHaveBeenCalled();
      expect(screen.findByTestId('export-sheet-error')).toBeTruthy();
      return;
    }
    await vi.waitFor(() => expect(
        savedText !== '' || screen.findAllByTestId('export-sheet-error').length > 0,
    ).toBe(true));
    expect(screen.findAllByTestId('export-sheet-error'), screen.getTextContent()).toHaveLength(0);
    // Nothing was read; the file is with the platform's save sheet.
    expect(homes.requests.slice(requestsBefore).filter((request) => request.path.includes('/messages'))).toEqual([]);
    expect(stepStates(screen)).toEqual({ read: 'done', save: 'current' });
    expect(savedText.indexOf('Keep this message')).toBeGreaterThanOrEqual(0);
    expect(savedText).not.toContain('And exclude this one');

    await act(async () => {
      release();
    });
    await vi.waitFor(() =>
      expect(
        screen.root.findAllByProps({ testID: 'export-sheet-done' }).length,
      ).toBeGreaterThan(0),
    );
    expect(screen.getTextContent()).toContain(
      'happier-export-session-selection.md',
    );
  });

  it('names the subagent switch in the sheet’s own primary ink, so it reads on a dark sheet', async () => {
    // Owned audit 13 Dec: with no ink of its own the label fell back to black on the dark sheet (about 1.57:1).
    const { ExportSheet } = await import('./ExportSheet');
    const screen = await renderScreen(
      <ExportSheet onClose={() => {}} initialScope="selection" sessionId="ink-session"
        selectedMessages={[{ id: 'ink-1', kind: 'user-text', localId: null, createdAt: 1, text: 'Ink' }]} />,
    );
    const row = screen.root.find((node) => node.props.testID === 'export-subagents');
    type StyledText = { props: { style?: unknown; children?: unknown } };
    const texts = (row.findAll((node: StyledText) =>
      typeof node.props.children === 'string' && node.props.style !== undefined) as StyledText[]);
    const inkOf = (node: StyledText) =>
      [node.props.style].flat(Infinity).reduce<unknown>(
        (ink, entry) => (entry && typeof entry === 'object' && 'color' in entry ? (entry as { color: unknown }).color : ink),
        undefined,
      );
    // Host and adapter nodes both carry the text; the label comes first and the hint last.
    const label = texts[0];
    const hint = texts[texts.length - 1];
    expect(typeof inkOf(label!)).toBe('string');
    expect(inkOf(label!)).not.toBe(inkOf(hint!));
  });

  it.each(['e2ee', 'plain'] as const)('describes the local file before and after exporting from another Home (active Account: %s)', async (mode) => {
    const { ExportSheet } = await import('./ExportSheet');
    const { t } = await import('@/text');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const secret = new Uint8Array(32).fill(17);
    const encryptedCredentials = { token: createAccountTokenForTests('encrypted-owner', { currentAccount: true }),
      secret: encodeBase64(secret, 'base64url') };
    const encryptedUrl = 'https://encrypted-export.test';
    const plainUrl = 'https://plain-export.test';
    const encryptedHome = await homes.addHome({ name: 'Encrypted', serverUrl: encryptedUrl, accountId: 'encrypted-owner',
      credentials: encryptedCredentials, accountEncryptionMode: 'e2ee', active: mode === 'e2ee' });
    homes.answer(encryptedHome, '/v1/account/encryption/currentness',
      { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
    const plainHome = await homes.addHome({ name: 'Plain', serverUrl: plainUrl, accountId: 'plain-owner',
      currentAccount: true, accountEncryptionMode: 'plain', active: mode === 'plain' });

    const serverId = mode === 'e2ee' ? plainHome : encryptedHome;
    const sessionId = 'exported-session';
    const fixture = createSessionFixture({ id: sessionId, encryptionMode: 'plain', currentStorageState: 'hosted' });
    const { session } = createPlainSessionByIdResponseFixture(fixture);
    const message = { role: 'user', content: { type: 'text', text: 'A transcript from the selected Home' } };
    let content: { t: 'plain'; v: typeof message } | { t: 'encrypted'; c: string } = { t: 'plain', v: message };
    if (serverId === encryptedHome) {
      const encryption = await Encryption.create(secret);
      const key = new Uint8Array(32).fill(19);
      await encryption.initializeSessions(new Map([[sessionId, key]]));
      const cipher = encryption.getSessionEncryption(sessionId)!;
      content = { t: 'encrypted', c: await cipher.encryptRaw(message) };
      homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session: {
        ...session, encryptionMode: 'e2ee', metadataLayoutVersion: 0,
        metadata: await cipher.encryptRaw(fixture.metadata),
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
      } } });
    } else {
      homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session } });
    }
    homes.answer(serverId, `GET ${buildSessionMessagesPath({ sessionId, scope: 'all' })}`, {
      body: { messages: [{ id: 'exported-message', seq: 1, localId: null, createdAt: 1, content }], nextBeforeSeq: null, hasMore: false },
    });

    const credentials = mode === 'e2ee' ? encryptedCredentials
      : await TokenStorage.getCredentialsForServerUrl(plainUrl, { serverId: plainHome });
    expect(credentials).not.toBeNull();
    let subtitle: unknown;
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
      <ExportSheet onClose={() => {}} initialScope="sessions" serverId={serverId} sessionIds={[sessionId]}
        setChrome={(chrome) => { if (chrome && 'subtitle' in chrome) subtitle = chrome.subtitle; }} />
    </InjectedAuthProvider>);
    const before = subtitle;
    await screen.pressByTestIdAsync('export-sheet-start');
    await vi.waitFor(() => expect(
      screen.findByTestId('export-sheet-done') ?? screen.findByTestId('export-sheet-error'),
    ).toBeTruthy());
    expect(screen.findByTestId('export-sheet-error'), screen.getTextContent()).toBeNull();
    expect(native.handoff).toHaveBeenCalledOnce();
    expect([before, subtitle]).toEqual(Array(2).fill(t('transcriptExport.privacyLinePlain')));
  });

  it.each(['known on this device', 'only known to the Home'])('never offers or silently drops the whole transcript of an External Session (%s)', async (known) => {
    const serverId = await homes.addHome({ name: 'Exports', serverUrl: 'https://export-external.test',
      accountId: 'export-owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const external = createSessionFixture({ id: 'external', serverId, encryptionMode: 'plain', currentStorageState: 'machine_only' });
    homes.answer(serverId, 'GET /v2/sessions/external', { body: { session: {
      ...createPlainSessionByIdResponseFixture(external).session, currentStorageState: 'machine_only' } } });
    if (known === 'known on this device') storage.getState().applySessions([external]);
    const { t } = await import('@/text');
    const { ExportSheet } = await import('./ExportSheet');
    const screen = await renderScreen(<ExportSheet onClose={() => {}} initialScope="selection" serverId={serverId} sessionId="external"
      selectedMessages={[{ id: 'one', kind: 'user-text', localId: null, createdAt: 2, seq: 2, text: 'Keep this message' }]} />);
    if (known === 'known on this device') {
      expect(screen.findByTestId('export-scope:selection')).not.toBeNull();
      expect(screen.findByTestId('export-scope:session')).toBeNull();
      return;
    }
    await screen.pressByTestIdAsync('export-scope:session');
    await screen.pressByTestIdAsync('export-sheet-start');
    await vi.waitFor(() => expect(screen.findByTestId('export-sheet-error')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('transcriptExport.externalLeftOut', { count: 1 }));
  });

  it('retries only the failed session after saving its archive fails', async () => {
    const serverId = await homes.addHome({ name: 'Exports', serverUrl: 'https://export-sheet.test',
      accountId: 'export-owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const answerSession = (id: string) => homes.answer(serverId, `GET /v2/sessions/${id}`, {
      body: createPlainSessionByIdResponseFixture(createSessionFixture({ id, encryptionMode: 'plain', currentStorageState: 'hosted' })),
    });
    for (const id of ['leaving-a', 'leaving-b']) {
      homes.answer(serverId, `GET ${buildSessionMessagesPath({ sessionId: id, scope: 'all', includeToolOutput: true })}`, {
        body: { messages: [], nextBeforeSeq: null, hasMore: false },
      });
    }
    answerSession('leaving-a');
    homes.answer(serverId, 'GET /v2/sessions/leaving-b', { status: 503, body: { error: 'unavailable' } });
    const saved: string[][] = [];
    native.handoff.mockImplementation(async ({ fileUri }) => {
      saved.push(await zipEntryNames(Uint8Array.from(native.fileSystem!.files.get(fileUri)!)));
      return { canceled: false };
    });

    const { ExportSheet } = await import('./ExportSheet');
    const screen = await renderScreen(
      <ExportSheet onClose={() => {}} initialScope="sessions" serverId={serverId} sessionIds={['leaving-a', 'leaving-b']} />,
    );
    await screen.pressByTestIdAsync('export-sheet-start');
    await vi.waitFor(() => expect(
      screen.findAllByTestId('export-sheet-done').length + screen.findAllByTestId('export-sheet-error').length,
    ).toBeGreaterThan(0));
    expect(screen.findAllByTestId('export-sheet-error'), screen.getTextContent()).toHaveLength(0);
    expect(screen.getTextContent()).toMatch(/happier-export-\d{4}-\d{2}-\d{2}-2-sessions\.zip/);
    expect(screen.findByTestId('export-sheet-failed')).not.toBeNull();
    expect(saved).toEqual([['leaving-a.md', 'README.txt']]);

    answerSession('leaving-b');
    native.handoff.mockRejectedValueOnce(new Error('File handoff unavailable'));
    await screen.pressByTestIdAsync('export-sheet-retry-failed');
    await vi.waitFor(() => expect(screen.findByTestId('export-sheet-error')).not.toBeNull());
    const requestsBeforeRetry = homes.requests.length;
    await screen.pressByTestIdAsync('export-sheet-start');
    await vi.waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]).toEqual(['leaving-b.md', 'README.txt']);
    expect(homes.requests.slice(requestsBeforeRetry).map(request => request.path)).not.toContain('/v2/sessions/leaving-a');
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toMatch(/happier-export-\d{4}-\d{2}-\d{2}-1-sessions\.zip/);
    });
    expect(screen.findByTestId('export-sheet-done')).not.toBeNull();
    expect(screen.findByTestId('export-sheet-failed')).toBeNull();
  });

  it('counts completed Sessions when Storage exports both recent and older archived history', async () => {
    const serverId = await homes.addHome({
      name: 'Exports', serverUrl: 'https://history-export.test', accountId: 'export-owner',
      currentAccount: true, accountEncryptionMode: 'plain', plansEnabled: true,
    });
    homes.answer(serverId, 'GET /v1/account/plan', { body: {
      plan: null,
      limits: { sessionRetentionDays: 365, subagentRetentionDays: null, toolOutputRetentionDays: null,
        pinnedSessions: null, artifactStorageBytes: null },
      usage: { pinnedSessions: 0, artifactStorageBytes: null },
      supporter: { active: false, since: null, number: null, recurringSince: null },
      supporterRing: false,
    } });
    const now = Date.now();
    const old = now - 120 * 86_400_000;
    const recent = createSessionFixture({ id: 'recent', encryptionMode: 'plain', currentStorageState: 'hosted',
      createdAt: now, updatedAt: now, activeAt: now });
    const archived = createSessionFixture({ id: 'old-archived', encryptionMode: 'plain', currentStorageState: 'hosted',
      createdAt: old, updatedAt: old, activeAt: old, archivedAt: old });
    homes.answer(serverId, SESSION_RETENTION_SUMMARY_PATH_V1, { body: {
      rule: null, windowDays: 90, sessions: 1, pinnedOlderThanCutoff: 0,
      ticks: [{ atMs: now, messages: 1, pinned: false, leaving: false }],
    } });
    for (const [path, row] of [['/v2/sessions', recent], ['/v2/sessions/archived', archived]] as const) {
      const detail = createPlainSessionByIdResponseFixture(row);
      homes.answer(serverId, `GET ${path}`, { body: createSessionListSourceFixture({
        sessions: [detail.session], nextCursor: null, hasNext: false,
      }) });
      homes.answer(serverId, `GET /v2/sessions/${row.id}`, { body: detail });
    }
    const finishArchivedRead = createDeferred<void>();
    for (const row of [recent, archived]) {
      homes.answer(serverId, `GET ${buildSessionMessagesPath({ sessionId: row.id, scope: 'all', includeToolOutput: true })}`, {
        body: { messages: [], nextBeforeSeq: null, hasMore: false },
        ...(row === archived && { respondAfter: finishArchivedRead.promise }),
      });
    }
    const saved: string[][] = [];
    native.handoff.mockImplementation(async ({ fileUri }) => {
      saved.push(await zipEntryNames(Uint8Array.from(native.fileSystem!.files.get(fileUri)!)));
      return { canceled: false };
    });

    const { PlanHistorySection } = await import('@/components/settings/plans/PlanHistorySection');
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { t } = await import('@/text');
    const screen = await renderScreen(<ModalProvider><PlanHistorySection /></ModalProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('tick-ribbon')).not.toBeNull());
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(1);
    expect(homes.requestsFor(SESSION_RETENTION_SUMMARY_PATH_V1)).toHaveLength(1);
    await screen.pressByTestIdAsync('plan-export-everything');
    const requestsBeforeExport = homes.requests.length;
    await screen.pressByTestIdAsync('export-sheet-start');

    try {
      const archivedMessagesPath = buildSessionMessagesPath({ sessionId: archived.id, scope: 'all', includeToolOutput: true });
      await vi.waitFor(() => expect(
        homes.requestsFor(archivedMessagesPath),
        `${screen.getTextContent()} ${homes.requests.slice(requestsBeforeExport).map(({ path }) => path).join(', ')}`,
      ).toHaveLength(1));
      const progress = screen.getTextContent(screen.findByTestId('export-step-read')!);
      expect.soft(progress).toContain(t('transcriptExport.progressCount', { count: 1 }));
      expect.soft(progress).not.toContain(t('transcriptExport.progressOf', { done: 1, total: 1 }));
      expect.soft(screen.findAllByTestId('export-sheet-progress-bar')).toHaveLength(0);
    } finally {
      await act(async () => finishArchivedRead.resolve(undefined));
    }
    await vi.waitFor(() => expect(screen.findByTestId('export-sheet-done')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('transcriptExport.progressCount', { count: 2 }));
    expect(saved).toEqual([['recent.md', 'old-archived.md', 'README.txt']]);
  });

  it('says why the Home refused in plain words and offers Retry, never the address it asked', async () => {
    const serverId = await homes.addHome({ name: 'Exports', serverUrl: 'https://export-refused.test',
      accountId: 'export-owner', currentAccount: true, accountEncryptionMode: 'plain' });
    homes.answer(serverId, 'GET /v2/sessions', { status: 503, body: { error: 'unavailable' } });
    const { ExportSheet } = await import('./ExportSheet');
    const { t } = await import('@/text');
    const screen = await renderScreen(<ExportSheet onClose={() => {}} initialScope="everything" serverId={serverId} totalSessions={2} />);
    await screen.pressByTestIdAsync('export-sheet-start');
    await vi.waitFor(() => expect(screen.findByTestId('export-sheet-error')).not.toBeNull(), { timeout: 5_000 });
    expect(screen.findByTestId('export-sheet-error')?.props.children)
      .toBe(t('transcriptExport.errorLine', { message: t('server.homes.unavailableDescription') }));
    expect(screen.getTextContent()).toContain(t('common.retry'));
  });
});
