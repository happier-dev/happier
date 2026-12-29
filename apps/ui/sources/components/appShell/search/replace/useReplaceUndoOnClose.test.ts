import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFilesReplaceActionInputSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionOperationSnapshotV1Schema, ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';

import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  readPresentationNotice,
  readPresentationNotices,
  retirePresentationNotice,
} from '@/components/sessions/presentation/presentationNotices';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkspaceReplacePreviewFile } from '@/sync/domains/workspaces/files/workspaceFileReplace';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

import { t } from '@/text';

// Stop is the existing Action's UI confirmation boundary; admission and the operation remain real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
// Load the real Action graph during collection, outside the individual operation's test deadline.
await import('@/sync/ops/actions/defaultActionExecutor');
const { useWorkspaceReplace } = await import('@/sync/domains/workspaces/files/workspaceFileReplace');
const { buildReplaceReviewSections } = await import('./replaceReview');
const { useReplaceUndoOnClose } = await import('./useReplaceUndoOnClose');

const rpc = vi.hoisted(() => ({ call: vi.fn() }));
// Machine RPC and admitted Action HTTP are transport boundaries; the state and notice owners stay real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => ({
    machineRpcWithServerScope: (input: unknown) => rpc.call(input),
  }),
);

const hash = (c: string) => c.repeat(64);
const matcher = {
  query: 'retry',
  replacement: 'retryWithPolicy',
  matchCase: false,
  regex: false,
};
const file: WorkspaceReplacePreviewFile = {
  path: 'src/retry.ts',
  hash: hash('a'),
  matchCount: 1,
  matches: [
    {
      line: 3,
      column16: 17,
      length16: 5,
      text: 'export function retry() {}',
      replacedText: 'export function retryWithPolicy() {}',
      before: [],
      after: [],
    },
  ],
};
const edits = [
  {
    startUtf16: 16,
    deleteLength: 15,
    insertText: 'retry',
    originalText: 'retryWithPolicy',
  },
];
let scope = { serverId: 'home', machineId: 'mac', rootPath: '/repo' };
let account: ServerAccountScopeLifetime = {
  scope: { serverId: 'home', accountId: 'acct' },
  isCurrent: () => true,
  onRetire: () => ({ dispose: () => {} }),
};
const unsavedPaths: string[] = [];
const machineNameById = new Map([['mac', 'NLDW3']]);
let actionRequestId: string | undefined;

function useSurface() {
  const model = useWorkspaceReplace({
    scope,
    accountLifetime: account,
    matcher,
    unsavedPaths,
  });
  useReplaceUndoOnClose(model, machineNameById);
  return model;
}

const { ReplaceResultSummary } = await import('./replaceReview');

describe('useReplaceUndoOnClose', () => {
  beforeEach(async () => {
    await homes.reset(); rpc.call.mockReset();
    scope = { ...scope, serverId: await homes.addHome({ name: 'Replace Home', serverUrl: 'https://replace-notice.test',
      serverIdentityId: 'srv_replace_notice', accountId: 'acct', currentAccount: true, active: false }) };
    scope = { ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId) };
    account = { ...account, scope: { serverId: scope.serverId, accountId: 'acct' } };
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://replace-notice.test',
      serverIdentityId: 'srv_replace_notice', accountId: 'acct', machineId: 'mac', actionId: 'workspace.files.replace', tokenEpoch: 0,
      execute: async (request, context) => {
        actionRequestId = context.requestId;
        const { machineId, ...payload } = WorkspaceFilesReplaceActionInputSchema.parse(request);
        return rpc.call({ method: 'workspace.files.replace', machineId, payload, serverId: scope.serverId,
          accountId: 'acct', signal: context.signal });
      },
    });
    homes.answer(scope.serverId, '/v1/machines', { body: [boundary.machine] });
    for (const path of ['/v1/machines/read-batch', '/v1/actions/workspace.files.replace/execution-authorization', '/v1/actions/workspace.files.replace']) {
      homes.answer(scope.serverId, path, { select: async (_body, request) => {
        const response = await boundary.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Unhandled replacement Action request');
        return { status: response.status, body: await response.json() };
      } });
    }
    retirePresentationNotice();
  });
  afterEach(async () => { standardCleanup(); await homes.reset(); });

  it.each([
    { coverage: 'partial', notText: 0 },
    { coverage: 'partial', notText: 1 },
    { coverage: 'complete', notText: 0 },
  ] as const)('presents a zero-file $coverage preview with $notText non-text skips', async ({ coverage, notText }) => {
    // The Machine can omit a whole file when it cannot supply the reviewed text.
    rpc.call.mockResolvedValueOnce({ ok: true, files: [], skipped: { notText }, hasMore: false, coverage });
    const hook = await renderHook(() => useSurface());
    await waitForHomeGovernance(() => expect(hook.getCurrent().preview).toMatchObject({ coverage, notText }));
    const sections = buildReplaceReviewSections({
      model: hook.getCurrent(), matcher, scopeLabel: 'Example', machineLabel: 'Machine',
      available: true, reachable: true, compact: false, commitOpen: () => {},
    });
    const labels = sections.flatMap(section => section.kind === 'static' ? section.options.map(option => option.label) : []);
    if (coverage === 'complete') {
      expect(labels).toEqual([t('universalSearch.replace.noMatches', { query: matcher.query, scope: 'Example' })]);
    } else {
      expect(labels).toEqual([[notText ? t('universalSearch.replace.notText', { count: notText }) : null,
        t('universalSearch.replace.partial')].filter(Boolean).join(' ')]);
    }
    await hook.unmount();
  });

  it('retains the terminal partial receipt and original Undo when closed before Apply settles', async () => {
    let completeTerminal: (value: unknown) => void = () => {};
    let observingTerminal = false;
    rpc.call.mockImplementation(async (request: { method: string; payload: { operation?: { kind: string } } }) => {
      if (request.method === 'daemon.workspaceFiles.replace.preview.v1') return {
        ok: true, files: [file, { ...file, path: 'src/later.ts' }], skipped: { notText: 0 }, hasMore: false, coverage: 'complete',
      };
      if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get) {
        observingTerminal = true;
        return await new Promise(resolve => { completeTerminal = resolve; });
      }
      if (request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel) return { kind: 'requested' };
      if (request.payload.operation?.kind === 'restore') return {
        ok: true, results: [{ path: file.path, status: 'restored', hash: hash('a') }],
      };
      return { operation: { operationId: 'replace-closing' } };
    });
    const hook = await renderHook(() => useSurface());
    await waitForHomeGovernance(() => expect(hook.getCurrent().canApply).toBe(true));
    let applying: Promise<void> = Promise.resolve();
    await act(async () => { applying = hook.getCurrent().apply(); });
    await waitForHomeGovernance(() => expect(observingTerminal).toBe(true));
    await hook.unmount();
    await act(async () => {
      completeTerminal({ kind: 'found', operation: ActionOperationSnapshotV1Schema.parse({
        version: 1, operationId: 'replace-closing', revision: 3, actionId: 'workspace.files.replace', state: 'succeeded',
        scope: { accountId: 'acct', machineId: 'mac' }, title: 'Replace', requestId: actionRequestId,
        createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported',
        result: { ok: true, results: [{ path: file.path, status: 'replaced', hash: hash('d'), matchCount: 1, edits }], cancelled: ['src/later.ts'] },
      }) });
      await applying;
    });
    expect(rpc.call).toHaveBeenCalledWith(expect.objectContaining({ method: ACTION_OPERATION_RPC_METHODS_V1.cancel }));
    const notice = readPresentationNotice();
    expect(notice?.message).toContain(t('universalSearch.replace.summaryCancelled', { count: 1 }));
    expect(notice?.undo).toBeDefined();
    await act(async () => {
      notice!.undo!.run();
      await waitForHomeGovernance(() => expect(readPresentationNotice()?.message).toBe(t('universalSearch.replace.undoneTitle')));
    });
    expect(rpc.call.mock.lastCall?.[0]).toMatchObject({ machineId: 'mac',
      payload: { rootPath: '/repo', operation: { kind: 'restore', files: [{ path: file.path, expectedHash: hash('d'), edits }] } } });
  });

  it('keeps the originating Undo when a late reply arrives after selecting another folder and closing', async () => {
    let completeApply: (value: unknown) => void = () => {};
    rpc.call.mockResolvedValueOnce({ ok: true, files: [file], skipped: { notText: 0 }, hasMore: false, coverage: 'complete' })
      .mockImplementationOnce(() => new Promise(resolve => { completeApply = resolve; }))
      .mockResolvedValueOnce({ ok: true, files: [file], skipped: { notText: 0 }, hasMore: false, coverage: 'complete' })
      .mockResolvedValueOnce({ ok: true, results: [{ path: file.path, status: 'restored', hash: hash('a') }] });
    const hook = await renderHook((currentScope: typeof scope) => {
      const model = useWorkspaceReplace({ scope: currentScope, accountLifetime: account, matcher, unsavedPaths });
      useReplaceUndoOnClose(model, machineNameById);
      return model;
    }, { initialProps: scope });
    await waitForHomeGovernance(() => expect(hook.getCurrent().canApply).toBe(true));
    let applying: Promise<void> = Promise.resolve();
    await act(async () => { applying = hook.getCurrent().apply(); });
    await hook.rerender({ ...scope, rootPath: '/other' });
    await act(async () => {
      completeApply({ ok: true, results: [{ path: file.path, status: 'replaced', hash: hash('d'), matchCount: 1, edits }] });
      await applying;
    });
    expect(hook.getCurrent().results).toBeNull();
    await hook.unmount();
    const notice = readPresentationNotice();
    expect(notice?.undo).toBeDefined();
    await act(async () => {
      notice!.undo!.run();
      await waitForHomeGovernance(() => expect(readPresentationNotice()?.undo).toBeUndefined());
    });
    expect(rpc.call.mock.lastCall?.[0]).toMatchObject({ machineId: 'mac', serverId: scope.serverId, accountId: 'acct',
      payload: { rootPath: '/repo', operation: { kind: 'restore', files: [{ path: file.path, expectedHash: hash('d'), edits }] } } });
  });

  it('names the Machine that started Apply when the outcome is unknown after closing', async () => {
    const observeTerminal = createDeferred<void>();
    const terminal = createDeferred<unknown>();
    rpc.call.mockImplementation(async ({ method }) => {
      if (method === 'daemon.workspaceFiles.replace.preview.v1') return {
        ok: true, files: [file], skipped: { notText: 0 }, hasMore: false, coverage: 'complete',
      };
      if (method === ACTION_OPERATION_RPC_METHODS_V2.get) {
        observeTerminal.resolve();
        return await terminal.promise;
      }
      if (method === ACTION_OPERATION_RPC_METHODS_V1.cancel) return { kind: 'requested' };
      return { operation: { operationId: 'replace-closing' } };
    });
    const machineNames = new Map([[scope.machineId, 'Origin Machine'], ['other-machine', 'Other Machine']]);
    const hook = await renderHook((currentScope: typeof scope) => {
      const model = useWorkspaceReplace({ scope: currentScope, accountLifetime: account, matcher, unsavedPaths });
      useReplaceUndoOnClose(model, machineNames);
      return model;
    }, { initialProps: scope });
    await waitForHomeGovernance(() => expect(hook.getCurrent().canApply).toBe(true));
    let applying: Promise<void> = Promise.resolve();
    try {
      await act(async () => { applying = hook.getCurrent().apply(); });
      await observeTerminal.promise;
      await hook.rerender({ ...scope, machineId: 'other-machine' });
      await hook.unmount();
      await act(async () => {
        terminal.resolve({ kind: 'not_found' });
        await applying;
      });
      expect(readPresentationNotice()?.message).toBe(
        t('universalSearch.replace.outcomeUnknown', { machine: 'Origin Machine' }));
    } finally {
      terminal.resolve({ kind: 'not_found' });
    }
  });

  it('hands Undo to a sticky notice only when the surface closes while Undo is still possible', async () => {
    rpc.call
      .mockResolvedValueOnce({
        ok: true,
        files: [file],
        skipped: { notText: 0 },
        hasMore: false,
        coverage: 'complete',
      })
      .mockResolvedValueOnce({
        ok: true,
        results: [
          {
            path: file.path,
            status: 'replaced',
            hash: hash('d'),
            matchCount: 1,
            edits,
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        results: [{ path: file.path, status: 'restored', hash: hash('a') }],
      });
    const hook = await renderHook(() => useSurface());
    await waitForHomeGovernance(() => expect(hook.getCurrent().canApply).toBe(true));
    await act(async () => {
      await hook.getCurrent().apply();
    });
    // While the surface is open, its result row owns Undo: no second Undo elsewhere.
    expect(readPresentationNotice()).toBeNull();
    await hook.unmount();
    const notice = readPresentationNotice();
    expect(notice).toMatchObject({
      sticky: true,
      undo: { label: expect.any(String) },
    });
    await act(async () => {
      notice!.undo!.run();
      await waitForHomeGovernance(() => expect(readPresentationNotice()?.undo).toBeUndefined());
    });
    expect(rpc.call.mock.calls[2]![0]).toMatchObject({
      payload: {
        operation: {
          kind: 'restore',
          files: [{ path: file.path, expectedHash: hash('d'), edits }],
        },
      },
    });
    // The notice now reports the outcome and offers no Undo of its own.
    expect(readPresentationNotice()?.undo).toBeUndefined();
    expect(readPresentationNotice()?.severity).toBe('info');
  });

  it.each([true, false])('keeps the next closed Undo after the prior Undo settles (with result: %s)', async withResult => {
    let firstAccountCurrent = true;
    let finishFirstRestore: (response: unknown) => void = () => {};
    const secondFile = { ...file, path: 'src/next.ts' };
    const restorePaths: string[] = [];
    rpc.call.mockImplementation(async ({ method, payload }) => {
      const currentFile = payload.rootPath === '/repo' ? file : secondFile;
      if (method === 'daemon.workspaceFiles.replace.preview.v1') {
        return { ok: true, files: [currentFile], skipped: { notText: 0 }, hasMore: false, coverage: 'complete' };
      }
      if (payload.operation?.kind === 'restore') {
        restorePaths.push(payload.operation.files[0].path);
        if (currentFile === file) return await new Promise(resolve => { finishFirstRestore = resolve; });
        return { ok: true, results: [{ path: currentFile.path, status: 'restored', hash: hash('a') }] };
      }
      return { ok: true, results: [{ path: currentFile.path, status: 'replaced', hash: hash('d'), matchCount: 1, edits }] };
    });
    async function closeAfterReplace(rootPath: string, lifetime: ServerAccountScopeLifetime) {
      const hook = await renderHook(() => {
        const model = useWorkspaceReplace({ scope: { ...scope, rootPath }, accountLifetime: lifetime, matcher, unsavedPaths });
        useReplaceUndoOnClose(model, machineNameById);
        return model;
      });
      await waitForHomeGovernance(() => expect(hook.getCurrent().canApply).toBe(true));
      await act(async () => { await hook.getCurrent().apply(); });
      await hook.unmount();
      const notice = readPresentationNotice();
      expect(notice?.undo).toBeDefined();
      return notice!;
    }

    const first = await closeAfterReplace('/repo', { ...account, isCurrent: () => firstAccountCurrent });
    if (withResult) {
      await act(async () => {
        first.undo!.run();
        retirePresentationNotice(first.key);
      });
      await waitForHomeGovernance(() => expect(restorePaths).toEqual([file.path]));
    }
    const second = await closeAfterReplace('/next', account);
    expect(readPresentationNotices()).toEqual([second]);
    await act(async () => {
      if (withResult) {
        finishFirstRestore({ ok: true, results: [{ path: file.path, status: 'restored', hash: hash('a') }] });
        await waitForHomeGovernance(() => expect(readPresentationNotices().some(notice =>
          notice.message === t('universalSearch.replace.undoneTitle'))).toBe(true));
      } else {
        firstAccountCurrent = false;
        first.undo!.run();
      }
    });
    expect(readPresentationNotices()).toContain(second);
    await act(async () => {
      second.undo!.run();
      retirePresentationNotice(second.key);
      await waitForHomeGovernance(() => expect(restorePaths.at(-1)).toBe(secondFile.path));
    });
  });

  it.each([true, false])('reports Undo conflicts in the review and on close (some restored: %s)', async someRestored => {
    const other = { ...file, path: 'src/other.ts' };
    const drift = { ...file, path: 'src/drift.ts' };
    rpc.call
      .mockResolvedValueOnce({ ok: true, files: [file, other, drift], skipped: { notText: 0 }, hasMore: false, coverage: 'complete' })
      .mockResolvedValueOnce({ ok: true, results: [
        ...[file, other].map(({ path }) => ({ path, status: 'replaced', hash: hash('d'), matchCount: 1, edits })),
        { path: drift.path, status: 'changed' },
      ] })
      .mockResolvedValueOnce({ ok: true, results: [
        { path: file.path, status: 'changed' },
        someRestored ? { path: other.path, status: 'restored', hash: hash('a') } : { path: other.path, status: 'changed' },
      ] });
    const hook = await renderHook(() => useSurface());
    await waitForHomeGovernance(() => expect(hook.getCurrent().canApply).toBe(true));
    await act(async () => { await hook.getCurrent().apply(); });
    await act(async () => { await hook.getCurrent().undo(); });
    const screen = await renderScreen(createElement(ReplaceResultSummary, { model: hook.getCurrent(), machineLabel: 'Machine' }));
    const expected = t('universalSearch.replace.undoneExceptChanged', { count: someRestored ? 1 : 2 });
    const previewDrift = t('universalSearch.replace.summaryChanged', { count: 1 });
    expect(screen.getTextContent()).toContain(expected);
    expect(screen.getTextContent()).toContain(previewDrift);
    await screen.unmount();
    await hook.unmount();
    expect(readPresentationNotice()?.message).toContain(expected);
    expect(readPresentationNotice()?.message).toContain(previewDrift);
    expect(readPresentationNotice()?.undo).toBeUndefined();
  });

  it('leaves no notice when the surface closes with nothing left to undo', async () => {
    rpc.call
      .mockResolvedValueOnce({
        ok: true,
        files: [file],
        skipped: { notText: 0 },
        hasMore: false,
        coverage: 'complete',
      })
      .mockResolvedValueOnce({
        ok: true,
        results: [
          {
            path: file.path,
            status: 'replaced',
            hash: hash('d'),
            matchCount: 1,
            edits,
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        results: [{ path: file.path, status: 'restored', hash: hash('a') }],
      });
    const hook = await renderHook(() => useSurface());
    await waitForHomeGovernance(() => expect(hook.getCurrent().canApply).toBe(true));
    await act(async () => {
      await hook.getCurrent().apply();
    });
    await act(async () => {
      await hook.getCurrent().undo();
    });
    const screen = await renderScreen(createElement(ReplaceResultSummary, { model: hook.getCurrent(), machineLabel: 'Machine' }));
    expect(screen.getTextContent()).toContain(t('universalSearch.replace.undoneTitle'));
    await screen.unmount();
    await hook.unmount();
    expect(readPresentationNotice()).toBeNull();
  });
});
