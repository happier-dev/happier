import * as React from 'react';
import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createPlainSessionByIdResponseFixture,
  createSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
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

  it('exports the selected messages through the session.export Action and names the saved file', async () => {
    const accountId = 'export-owner';
    const serverId = await homes.addHome({
      name: 'Exports',
      serverUrl: 'https://export.test',
      accountId,
      currentAccount: true,
      accountEncryptionMode: 'plain',
    });
    const sessionId = 'export-session';
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, {
      body: createPlainSessionByIdResponseFixture(
        createSessionFixture({
          id: sessionId,
          encryptionMode: 'plain',
          currentStorageState: 'hosted',
        }),
      ),
    });
    const message = (seq: number, text: string) => ({
      id: `message-${seq}`,
      seq,
      localId: null,
      sidechainId: null,
      createdAt: seq,
      updatedAt: seq,
      content: {
        t: 'plain',
        v: { role: 'user', content: { type: 'text', text } },
      },
    });
    homes.answer(
      serverId,
      `GET ${buildSessionMessagesPath({ sessionId, scope: 'all' })}`,
      {
        body: {
          messages: [
            message(2, 'Keep this message'),
            message(1, 'Leave this out'),
          ],
          nextBeforeSeq: null,
          hasMore: false,
        },
      },
    );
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
        sessionId={sessionId}
        selectedSeqs={[2]}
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
    await vi.waitFor(() => {
        // A refused run shows its reason in the sheet; surface it rather than a bare timeout.
        expect(screen.getTextContent().match(/The export stopped[^|]*/)?.[0] ?? null).toBeNull();
        expect(savedText).not.toBe('');
    });
    // The transcript is read; the file is with the platform's save sheet.
    expect(stepStates(screen)).toEqual({ read: 'done', save: 'current' });
    expect(savedText).toContain('Keep this message');
    expect(savedText).not.toContain('Leave this out');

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
      <ExportSheet onClose={() => {}} initialScope="selection" sessionId="ink-session" selectedSeqs={[1]} />,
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

  it('saves the named sessions, then only the one that failed when asked again', async () => {
    const serverId = await homes.addHome({ name: 'Exports', serverUrl: 'https://export-sheet.test',
      accountId: 'export-owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const answerSession = (id: string) => homes.answer(serverId, `GET /v2/sessions/${id}`, {
      body: createPlainSessionByIdResponseFixture(createSessionFixture({ id, encryptionMode: 'plain', currentStorageState: 'hosted' })),
    });
    for (const id of ['leaving-a', 'leaving-b']) {
      homes.answer(serverId, `GET ${buildSessionMessagesPath({ sessionId: id, scope: 'all' })}`, {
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
    await vi.waitFor(() => expect(screen.findByTestId('export-sheet-done')).not.toBeNull());
    expect(screen.getTextContent()).toMatch(/happier-export-\d{4}-\d{2}-\d{2}-2-sessions\.zip/);
    expect(screen.findByTestId('export-sheet-failed')).not.toBeNull();

    answerSession('leaving-b');
    await screen.pressByTestIdAsync('export-sheet-retry-failed');
    await vi.waitFor(() => expect(saved).toHaveLength(2));
    await vi.waitFor(() => expect(screen.findByTestId('export-sheet-done')).not.toBeNull());
    expect(screen.findByTestId('export-sheet-failed')).toBeNull();
    expect(saved).toEqual([['leaving-a.md', 'README.txt'], ['leaving-b.md', 'README.txt']]);
  });
});
