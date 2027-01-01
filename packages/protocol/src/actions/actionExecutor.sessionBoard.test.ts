import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1 } from './actionSettings.js';
import { createSessionBoardOutcomeUnknownFailureV1, projectSessionBoardGetResultV1, SessionBoardGetInputV1Schema, SessionBoardLayoutUpdateInputV1Schema, SessionBoardItemUpsertInputV1Schema, type SessionBoardItemUpsertInputV1 } from '../sessions/board/actions.js';
import { SessionSurfaceItemV1Schema, type SessionSurfaceItemV1 } from '../sessions/board/item.js';
import { SessionBoardMutationV1Schema } from '../sessions/board/mutations.js';
import { createWidgetActionInputResolverV1 } from '../widgets/widgetActionInputResolverV1.js';
import { WidgetSurfaceRefV1Schema } from '../widgets/widgetInstanceV1.js';
import { applySessionBoardLayoutOperationV1 } from '../sessions/board/layoutOperations.js';
import type { SessionBoardLayoutV1 } from '../sessions/board/layout.js';

const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
const item = {
  v: 1,
  title: 'Note',
  frame: 'card',
  height: { mode: 'auto', fallback: 'regular' },
  source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: '# Note' } } },
} as const;

const upsertInput = {
  itemId: 'note',
  expectedItemRevision: null,
  item,
  placement: { tabId: 'overview', tabTitle: 'Overview', width: 'wide' },
} as const;

function mutationResult(operation: 'upsert_item' | 'remove_item' | 'update_layout') {
  const result = operation === 'upsert_item'
    ? { operation, itemId: 'note', outcome: 'created', itemRevision: revision, layoutRevision: revision }
    : operation === 'remove_item'
      ? { operation, itemId: 'note', outcome: 'removed', layoutRevision: revision }
      : { operation, outcome: 'created', layoutRevision: revision };
  return {
    v: 1,
    serverId: 'home-1',
    sessionId: 'session-1',
    result,
    destination: operation === 'remove_item' ? null : { tabId: 'overview', width: 'wide' },
    ...(operation === 'upsert_item' ? { preview: { title: 'Note', sourceKind: 'declarative' } } : {}),
  };
}

describe('createActionExecutor (Session Board family)', () => {
  it('admits counted groups and returns field-specific repairs for an invalid document', async () => {
    const save = vi.fn(async () => mutationResult('upsert_item'));
    const executor = createActionExecutor({ sessionBoardAction: save });
    const context = { surface: 'agent' as const, serverId: 'home-1', defaultSessionId: 'session-1', bypassApprovals: true };
    const group = { name: 'Billing', count: 40, state: 'known' };
    const root = { kind: 'countedGroups', label: 'Questions', rows: [], data: { kind: 'value', value: [group] },
      name: { path: ['name'], type: 'string' }, count: { path: ['count'], type: 'number' }, state: { path: ['state'], type: 'string' } };
    const execute = (root: unknown) => executor.execute('session.board.item.upsert', { ...upsertInput,
      item: { ...item, source: { kind: 'declarative', document: { version: 1, root } } },
    }, context);
    for (const [invalid, repair] of [
      [{ ...root, data: { ...root.data, value: [group, { ...group, state: 'later' }] } }, /group 2.*state.*known.*needsYou.*asks/i],
      ...[-1, 1.5, '40'].map(count => [{ ...root, data: { ...root.data, value: [{ ...group, count }] } }, /group 1.*count.*whole number.*0/i] as const),
      [{ ...root, total: 39 }, /total must cover all displayed groups/i],
      [{ ...root, unknownTotal: 40 }, /unrecognized input fields: unknownTotal/i],
    ] as const) {
      await expect(execute(invalid)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters',
        details: { issues: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(repair) })]) },
      });
    }
    expect(save).not.toHaveBeenCalled();
    await expect(execute({ ...root, total: 40 })).resolves.toMatchObject({ ok: true, result: { result: { itemRevision: revision } } });
  });
  it('publishes the canonical Home identity only after validating the exact transport target', async () => {
    let transportHome = 'daemon-profile';
    const executor = createActionExecutor({
      sessionBoardAction: async ({ actionId }) => actionId === 'session.board.get'
        ? projectSessionBoardGetResultV1({ serverId: 'daemon-profile', sessionId: 'session-1',
            capabilities: { readTranscript: true, editSessionRecords: true }, layout: null, ownsSession: true, entries: [],
            incomplete: false, page: { cursor: null, hasNext: false } })
        : ({ ...mutationResult('upsert_item'), serverId: transportHome }),
    });
    const context = { surface: 'cli' as const, serverId: 'daemon-profile', serverIdentityId: 'srv_home_a', defaultSessionId: 'session-1', bypassApprovals: true };
    expect(await executor.execute('session.board.item.upsert', upsertInput, context))
      .toEqual({ ok: true, result: { ...mutationResult('upsert_item'), serverId: 'srv_home_a' } });
    transportHome = 'foreign-profile';
    await expect(executor.execute('session.board.item.upsert', upsertInput, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });
  it('creates transcript widgets without a Board footprint or layout dependency', async () => {
    const executor = createActionExecutor({
      widgetAccountScope: () => ({ serverId: 'home-1', accountId: 'account' }),
      widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => ({ inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false } }),
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }),
      sessionBoardAction: async () => ({ v: 1, serverId: 'home-1', sessionId: 'session-1',
        itemDestination: 'transcript', destination: null, preview: { title: 'Note', sourceKind: 'widget' },
        result: { operation: 'upsert_item', itemId: 'note', outcome: 'created', itemRevision: revision } }),
    });
    await expect(executor.execute('session.board.item.upsert', { itemId: 'note', expectedItemRevision: null,
      item: { ...item, source: { kind: 'widget', instance: { v: 1, id: 'note',
        definition: { kind: 'builtin', id: 'session_summary' }, bindings: {} } } },
    }, { surface: 'mcp', serverId: 'home-1', defaultSessionId: 'session-1', bypassApprovals: true }))
      .resolves.toMatchObject({ ok: true, result: { itemDestination: 'transcript', destination: null } });
  });
  it('admits declared native widget Add footprints atomically without restricting existing custom native shapes', async () => {
    const saved: SessionBoardItemUpsertInputV1[] = [];
    let stored: { itemId: string; item: SessionSurfaceItemV1; revision: string } | null = null;
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: 'home-1', accountId: 'account',
      isSameServerId: serverId => serverId === 'home-1' }),
      widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async request => {
        // Model the host descriptor boundary's closed, serializable target address.
        WidgetSurfaceRefV1Schema.parse(request.ref.surface);
        return { sizeDeclaration: { sizes: ['medium', 'tall'], defaultSize: 'tall' },
        inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false } }; },
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }),
      // Sealed Session Record persistence is the boundary; Action admission remains real.
      sessionBoardAction: async ({ actionId, input }) => {
        if (actionId === 'session.board.get') {
          const request = SessionBoardGetInputV1Schema.parse(input);
          if ('projection' in request) throw new Error('This boundary fixture serves item reads');
          return projectSessionBoardGetResultV1({ serverId: 'home-1', sessionId: request.sessionId!,
            capabilities: { readTranscript: true, editSessionRecords: true }, layout: null, ownsSession: true,
            requestedItemIds: request.itemIds,
            entries: stored ? [{ status: 'ready', ...stored }] : [],
            incomplete: false, page: { cursor: null, hasNext: false } });
        }
        const request = SessionBoardItemUpsertInputV1Schema.parse(input); saved.push(request);
        stored = { itemId: request.itemId, item: SessionSurfaceItemV1Schema.parse(request.item), revision };
        return { v: 1, serverId: 'home-1', sessionId: 'session-1',
          result: { operation: 'upsert_item', itemId: request.itemId, outcome: request.expectedItemRevision ? 'updated' : 'created', itemRevision: revision, layoutRevision: revision },
          destination: { tabId: request.placement!.tabId ?? 'overview', width: request.placement!.width ?? 'medium' },
          preview: { title: request.item.title, sourceKind: 'widget' } };
      },
    });
    const configured = { ...item, source: { kind: 'widget' as const, instance: { v: 1 as const, id: 'copy',
      definition: { kind: 'installed' as const, surface: { pluginId: 'acme.sizes', localId: 'checks' } }, bindings: {} } } };
    const context = { surface: 'mcp' as const, serverId: 'home-1', defaultSessionId: 'session-1', bypassApprovals: true };
    const execute = (input: unknown) => executor.execute('session.board.item.upsert', input, context);
    const base = { itemId: 'copy', expectedItemRevision: null, item: configured };
    expect(await execute({ ...base, placement: { tabId: 'overview', width: 'full' } })).toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
    expect(await execute({ ...base, item: { ...configured, height: { mode: 'fixed', size: 'tall' } }, placement: { tabId: 'overview', width: 'compact' } }))
      .toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
    expect(saved).toEqual([]);
    expect(await execute({ ...base, placement: { tabId: 'overview' } })).toMatchObject({ ok: true });
    expect(saved[0]).toMatchObject({ placement: { width: 'medium' }, item: { height: { mode: 'fixed', size: 'tall' } } });
    expect(await execute({ ...base, placement: { tabId: 'overview', width: 'medium' } })).toMatchObject({ ok: true });
    expect(saved[1]).toMatchObject({ placement: { width: 'medium' }, item: { height: { mode: 'auto', fallback: 'regular' } } });
    const custom = { ...base, expectedItemRevision: revision, item: { ...configured, height: { mode: 'fixed', size: 'tall' } }, placement: { tabId: 'overview', width: 'compact' } };
    expect(await execute(custom)).toMatchObject({ ok: true });
    expect(saved[2]).toMatchObject({ ...custom, item: SessionSurfaceItemV1Schema.parse(custom.item) });
  });
  it.each(['agent', 'ui'] as const)('admits direct UI layout edits and preserves configurable approval through both %s fronts', async surface => {
    let document: SessionBoardLayoutV1 = { v: 1, tabs: [{ id: 'overview', title: 'Overview', items: [{ itemId: 'copy', width: 'wide' }] }] };
    // The sealed Board persistence transport is the boundary; layout application stays real.
    const executor = createActionExecutor({
      widgetAccountScope: () => ({ serverId: 'home-1', accountId: 'account' }),
      readActionsSettings: context => context.actionsSettings ?? normalizeActionsSettingsV1({ v: 1 }),
      sessionBoardAction: async ({ actionId, input }) => {
        if (actionId === 'session.board.get') return { v: 1, serverId: 'home-1', sessionId: 'session-1',
          capabilities: { readTranscript: true, editSessionRecords: true }, layout: { revision, document },
          items: [{ itemId: 'copy', revision, title: 'Copy', sourceKind: 'widget', item: { ...item, title: 'Copy',
            source: { kind: 'widget', instance: { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'session_summary' }, bindings: {} } } } }],
          incomplete: false, page: { cursor: null, hasNext: false } };
        const command = SessionBoardLayoutUpdateInputV1Schema.parse(input);
        const applied = applySessionBoardLayoutOperationV1(document, command.operation);
        if (!applied.ok) throw new Error(applied.error);
        document = applied.layout;
        return { v: 1, serverId: 'home-1', sessionId: 'session-1',
          result: { operation: 'update_layout', outcome: 'updated', layoutRevision: revision },
          destination: { tabId: 'overview', width: 'wide', frameStyle: document.tabs[0]?.items[0]?.frameStyle } };
      },
    });
    const context = { surface, authority: surface === 'ui' ? 'present_user' as const : 'account_automation' as const,
      serverId: 'home-1', defaultSessionId: 'session-1' };
    const domainInput = { sessionId: 'session-1', expectedLayoutRevision: revision,
      operation: { op: 'item.frameStyle' as const, tabId: 'overview', itemId: 'copy', frameStyle: 'plain' as const } };
    const widgetInput = { ref: { surface: { serverId: 'home-1', accountId: 'account',
      owner: { kind: 'sessionBoard' as const, sessionId: 'session-1' } }, instanceId: 'copy' }, frameStyle: 'plain' as const };
    if (surface === 'ui') {
      expect(await executor.execute('widgets.item.frame.set', widgetInput, context)).toMatchObject({ ok: true });
      expect(document.tabs[0]?.items[0]?.frameStyle).toBe('plain');
    }
    expect(await executor.execute('session.board.layout.update', { ...domainInput,
      operation: { ...domainInput.operation, frameStyle: 'card' } }, context)).toMatchObject({ ok: true });
    expect(document.tabs[0]?.items[0]?.frameStyle).toBe('card');
    const beforeAsk = document;
    const askedContext = { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
      'session.board.layout.update': { approvalRequiredSurfaces: [surface] },
      'widgets.item.frame.set': { approvalRequiredSurfaces: [surface] },
    } }) };
    const reviewError = surface === 'ui' ? 'action_interactive_review_required' : 'approvals_not_supported';
    expect(await executor.execute('widgets.item.frame.set', widgetInput, askedContext))
      .toMatchObject({ ok: false, errorCode: reviewError });
    expect(await executor.execute('session.board.layout.update', domainInput, askedContext))
      .toMatchObject({ ok: false, errorCode: reviewError });
    expect(document).toBe(beforeAsk);
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
      'session.board.layout.update': [surface], 'widgets.item.frame.set': [surface],
    } });
    expect(await executor.execute('session.board.layout.update', domainInput, { ...context, actionsSettings }))
      .toMatchObject({ ok: true });
    expect(document.tabs[0]?.items[0]?.frameStyle).toBe('plain');
    expect(await executor.execute('widgets.item.frame.set', { ...widgetInput, frameStyle: 'card' }, { ...context, actionsSettings }))
      .toMatchObject({ ok: true });
    expect(document.tabs[0]?.items[0]?.frameStyle).toBe('card');
  });

  it('dispatches every Board intent through the one family port with host-stamped context', async () => {
    // Transport/output checks start after host approval; this is not Session caller proof.
    const controller = new AbortController();
    const sessionBoardAction = vi.fn<NonNullable<ActionExecutorDeps['sessionBoardAction']>>(async () => mutationResult('upsert_item'));
    const executor = createActionExecutor({
      sessionBoardAction,
    });

    await expect(executor.execute('session.board.item.upsert', upsertInput, {
      surface: 'agent',
      serverId: 'home-1',
      defaultSessionId: 'session-1',
      bypassApprovals: true,
      signal: controller.signal,
    })).resolves.toEqual({ ok: true, result: mutationResult('upsert_item') });

    const call = sessionBoardAction.mock.calls[0]![0];
    expect(call.actionId).toBe('session.board.item.upsert');
    expect(call.input).toMatchObject({ ...upsertInput, destination: 'board' });
    expect(call.context.surface).toBe('agent');
    expect(call.context.defaultSessionId).toBe('session-1');
    expect(call.signal).toBe(controller.signal);
  });

  it.each(['agent', 'mcp'] as const)(
    'rejects an explicit different Session before dispatch when a %s caller is current-Session scoped',
    async (surface) => {
    const sessionBoardAction = vi.fn(async (args: Readonly<{
      input: Readonly<{ sessionId?: string }>;
      context: Readonly<{ defaultSessionId?: string | null }>;
    }>) => ({
      ...mutationResult('upsert_item'),
      sessionId: args.input.sessionId ?? args.context.defaultSessionId ?? 'missing-session',
    }));
    const executor = createActionExecutor({
      sessionBoardAction,
    } as unknown as ActionExecutorDeps);
    const context = {
      surface,
      authority: 'account_automation',
      serverId: 'home-1',
      defaultSessionId: 'session-1',
      sessionListAccess: 'current_session',
      bypassApprovals: true,
    } as const;

    await expect(executor.execute('session.board.item.upsert', {
      ...upsertInput,
      sessionId: 'session-2',
    }, context)).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:session.board.item.upsert',
      details: { cause: 'current_session_only' },
    });
    expect(sessionBoardAction).not.toHaveBeenCalled();

    await expect(executor.execute('session.board.item.upsert', upsertInput, context))
      .resolves.toMatchObject({ ok: true });
    await expect(executor.execute('session.board.item.upsert', {
      ...upsertInput,
      sessionId: 'session-1',
    }, context)).resolves.toMatchObject({ ok: true });
    },
  );

  it('passes an Account-backed Agent’s explicit Session to the Board owner', async () => {
    const sessionBoardAction = vi.fn<NonNullable<ActionExecutorDeps['sessionBoardAction']>>(async () => ({
      ...mutationResult('upsert_item'), sessionId: 'session-2',
    }));
    const executor = createActionExecutor({
      sessionBoardAction,
    });

    await expect(executor.execute('session.board.item.upsert', {
      ...upsertInput,
      sessionId: 'session-2',
    }, {
      surface: 'agent',
      authority: 'account_automation',
      serverId: 'home-1',
      defaultSessionId: 'session-1',
      bypassApprovals: true,
    })).resolves.toMatchObject({ ok: true });
    expect(sessionBoardAction).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ sessionId: 'session-2' }) }));
  });

  it.each([
    ['ui', 'present_user'],
    ['cli', 'present_user'],
    ['api', 'account_automation'],
  ] as const)('preserves explicit Session targeting for the %s surface', async (surface, authority) => {
    const sessionBoardAction = vi.fn(async (args: Readonly<{
      input: Readonly<{ sessionId?: string }>;
      context: Readonly<{ defaultSessionId?: string | null }>;
    }>) => ({
      ...mutationResult('upsert_item'),
      sessionId: args.input.sessionId ?? args.context.defaultSessionId ?? 'missing-session',
    }));
    const executor = createActionExecutor({
      sessionBoardAction,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.board.item.upsert', {
      ...upsertInput,
      sessionId: 'session-2',
    }, {
      surface,
      authority,
      serverId: 'home-1',
      defaultSessionId: 'session-1',
      sessionListAccess: 'current_session',
      bypassApprovals: true,
    })).resolves.toMatchObject({
      ok: true,
      result: { serverId: 'home-1', sessionId: 'session-2' },
    });
  });

  it('returns the shared typed unavailable result when the Board family producer is absent', async () => {
    const executor = createActionExecutor({});
    for (const [actionId, input] of [
      ['session.board.get', {}],
      ['session.board.item.upsert', upsertInput],
      ['session.board.item.remove', { itemId: 'note', expectedItemRevision: revision, expectedLayoutRevision: revision }],
      ['session.board.layout.update', { expectedLayoutRevision: null, operation: { op: 'tab.create', tabId: 'overview', title: 'Overview' } }],
    ] as const) {
      await expect(executor.execute(actionId, input, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
        ok: false,
        errorCode: 'unsupported_action',
        error: `unsupported_action:${actionId}`,
      });
    }
  });

  it('rejects malformed Board input before the family port observes it', async () => {
    const sessionBoardAction = vi.fn(async () => mutationResult('upsert_item'));
    const executor = createActionExecutor({
      sessionBoardAction,
    } as unknown as ActionExecutorDeps);

    for (const { input, issues } of [
      {
        input: { itemId: 'note', expectedItemRevision: null, item: { ...item, source: { kind: 'invalid' } } },
        issues: [
          { code: 'invalid_union', path: [] },
          { code: 'invalid_union', path: ['item'] },
          { code: 'invalid_union', path: ['item', 'source', 'kind'], acceptedValues: ['walkthrough', 'declarative', 'hostedHtml', 'widget'] },
          { code: 'invalid_value', path: ['item', 'source', 'kind'], acceptedValues: ['hostedHtml'] },
          { code: 'invalid_type', path: ['item', 'source', 'publicationSource'], expected: 'object' },
        ],
      },
      {
        input: { itemId: 'note', expectedItemRevision: revision, item, serverId: 'home-2' },
        issues: [{ code: 'unrecognized_keys', path: [] }],
      },
      {
        input: { itemId: 'note', expectedItemRevision: 'not-a-revision', item },
        issues: [
          { code: 'invalid_format', path: ['expectedItemRevision'] },
          { code: 'custom', path: ['expectedItemRevision'] },
        ],
      },
    ]) {
      await expect(executor.execute('session.board.item.upsert', input, { surface: 'agent' })).resolves.toEqual({
        ok: false,
        errorCode: 'invalid_parameters',
        error: 'invalid_parameters',
        details: { issues: issues.map(issue => ({ ...issue, message: expect.any(String) })) },
      });
    }
    expect(sessionBoardAction).not.toHaveBeenCalled();
  });

  it('refuses a family result that is not the canonical Board Action result', async () => {
    const executor = createActionExecutor({
      sessionBoardAction: vi.fn(async () => ({
        ...mutationResult('remove_item'),
        destination: { tabId: 'overview', width: 'wide' },
      })),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.board.item.remove', {
      itemId: 'note',
      expectedItemRevision: revision,
      expectedLayoutRevision: revision,
    }, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_action_output',
      error: 'invalid_action_output',
    });
  });

  it('refuses a well-shaped result for a different Board request', async () => {
    const executor = createActionExecutor({
      sessionBoardAction: vi.fn(async () => mutationResult('remove_item')),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.board.layout.update', {
      expectedLayoutRevision: null,
      operation: { op: 'tab.create', tabId: 'overview', title: 'Overview' },
    }, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_action_output',
      error: 'invalid_action_output',
    });
  });

  it('refuses a result attributed to a different Session than the host-bound request', async () => {
    const executor = createActionExecutor({
      sessionBoardAction: vi.fn(async () => ({ ...mutationResult('upsert_item'), sessionId: 'other-session' })),
    } as unknown as ActionExecutorDeps);
    await expect(executor.execute('session.board.item.upsert', upsertInput, {
      surface: 'agent', defaultSessionId: 'session-1', bypassApprovals: true,
    })).resolves.toEqual({
      ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output',
    });
  });

  it('refuses malformed or request-mismatched Board failure envelopes', async () => {
    for (const failure of [
      { ok: false, errorCode: 'unknown_board_error', error: 'unknown_board_error' },
      { ok: false, errorCode: 'feature_disabled', error: 'feature_disabled', details: { operation: 'session.board.get' } },
      { ok: false, errorCode: 'session_board_forbidden', error: 'session_board_forbidden', details: { currentLayoutRevision: revision } },
    ]) {
      const executor = createActionExecutor({
        sessionBoardAction: vi.fn(async () => failure),
      } as unknown as ActionExecutorDeps);
      await expect(executor.execute('session.board.layout.update', {
        expectedLayoutRevision: null,
        operation: { op: 'tab.create', tabId: 'overview', title: 'Overview' },
      }, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
        ok: false,
        errorCode: 'invalid_action_output',
        error: 'invalid_action_output',
      });
    }
  });

  it('propagates a typed Board failure envelope without wrapping it as a success', async () => {
    const executor = createActionExecutor({
      sessionBoardAction: vi.fn(async () => ({
        ok: false,
        errorCode: 'session_board_revision_conflict',
        error: 'session_board_revision_conflict',
        details: { currentLayoutRevision: revision },
      })),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.board.layout.update', {
      expectedLayoutRevision: null,
      operation: { op: 'tab.create', tabId: 'overview', title: 'Overview' },
    }, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
      ok: false,
      errorCode: 'session_board_revision_conflict',
      error: 'session_board_revision_conflict',
      details: { currentLayoutRevision: revision },
    });
  });

  it('preserves Board recovery evidence only through the canonical failure details', async () => {
    const requestBody = JSON.stringify({
      operation: 'upsert_item',
      itemId: 'note',
      expectedItemRevision: null,
      itemContent: { t: 'plain', v: item },
      placement: {
        expectedLayoutRevision: null,
        layoutContent: {
          t: 'plain',
          v: {
            v: 1,
            tabs: [{ id: 'overview', title: 'Overview', items: [{ itemId: 'note', width: 'wide' }] }],
          },
        },
      },
    });
    const mutationRequest = SessionBoardMutationV1Schema.parse(JSON.parse(requestBody));
    let failure: ReturnType<typeof createSessionBoardOutcomeUnknownFailureV1> | undefined;
    const executor = createActionExecutor({
      // The persistence boundary captures the actual host-admitted intent, not caller input.
      sessionBoardAction: async ({ input }) => {
        failure = createSessionBoardOutcomeUnknownFailureV1({ actionId: 'session.board.item.upsert',
          serverId: 'home-1', sessionId: 'session-1', requestBody, mutationRequest,
          intent: SessionBoardItemUpsertInputV1Schema.parse(input) });
        return { ...failure, requestBody: 'must-not-survive-at-top-level',
          intent: { itemId: 'must-not-survive-at-top-level' } };
      },
    });

    const result = await executor.execute('session.board.item.upsert', upsertInput, {
      surface: 'agent',
      serverId: 'home-1',
      defaultSessionId: 'session-1',
      bypassApprovals: true,
    });
    expect(result).toEqual(failure);
  });

  it('routes destructive Board removal through the shared approval owner before the family port runs', async () => {
    const sessionBoardAction = vi.fn(async (args: Readonly<{ actionId: string }>) => (
      mutationResult(args.actionId === 'session.board.item.remove' ? 'remove_item' : 'update_layout')
    ));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'approval-1' }));
    const executor = createActionExecutor({
      sessionBoardAction,
      approvalsCreate,
    } as unknown as ActionExecutorDeps);

    const removeInput = {
      itemId: 'note',
      expectedItemRevision: revision,
      expectedLayoutRevision: revision,
    } as const;

    // No wired approval policy still applies the shared danger floor on `agent`.
    await expect(executor.execute('session.board.item.remove', removeInput, {
      surface: 'agent',
      serverId: 'home-1',
      actionRequestId: 'board-remove-1',
      runtimeAccountId: 'account-1',
      defaultSessionId: 'session-1',
    })).resolves.toEqual({
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.board.item.remove' },
    });
    expect(sessionBoardAction).not.toHaveBeenCalled();

    // An explicit Ask for a reversible layout edit uses the same policy owner.
    await expect(executor.execute('session.board.layout.update', {
      expectedLayoutRevision: null,
      operation: { op: 'tab.create', tabId: 'overview', title: 'Overview' },
    }, { surface: 'agent', serverId: 'home-1', defaultSessionId: 'session-1',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
        'session.board.layout.update': { approvalRequiredSurfaces: ['agent'] },
      } }),
      actionRequestId: 'board-layout-1', runtimeAccountId: 'account-1' })).resolves.toMatchObject({ ok: true,
      result: { kind: 'approval_request_created', actionId: 'session.board.layout.update' } });
    expect(sessionBoardAction).not.toHaveBeenCalled();
  });

  it('keeps require and skip confirmation policy inside the shared Action executor', async () => {
    const removeInput = {
      itemId: 'note',
      expectedItemRevision: revision,
      expectedLayoutRevision: revision,
    } as const;
    const context = {
      surface: 'agent' as const,
      serverId: 'home-1',
      actionRequestId: 'board-remove-policy-1',
      runtimeAccountId: 'account-1',
      defaultSessionId: 'session-1',
    };

    const requiredBoardAction = vi.fn(async () => mutationResult('remove_item'));
    const requiredApprovalsCreate = vi.fn(async () => ({ artifactId: 'approval-required-1' }));
    const requiredExecutor = createActionExecutor({
      sessionBoardAction: requiredBoardAction,
      approvalsCreate: requiredApprovalsCreate,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.board.item.remove': { approvalRequiredSurfaces: [context.surface] } } }),
    } as unknown as ActionExecutorDeps);

    await expect(requiredExecutor.execute('session.board.item.remove', removeInput, context)).resolves.toEqual({
      ok: true,
      result: {
        kind: 'approval_request_created',
        artifactId: 'approval-required-1',
        actionId: 'session.board.item.remove',
      },
    });
    expect(requiredBoardAction).not.toHaveBeenCalled();

    const skippedBoardAction = vi.fn(async () => mutationResult('remove_item'));
    const skippedApprovalsCreate = vi.fn(async () => ({ artifactId: 'must-not-be-created' }));
    const skippedExecutor = createActionExecutor({
      sessionBoardAction: skippedBoardAction,
      approvalsCreate: skippedApprovalsCreate,
      readActionsSettings: context => normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: { 'session.board.item.remove': [context.surface] } }),
    } as unknown as ActionExecutorDeps);

    await expect(skippedExecutor.execute('session.board.item.remove', removeInput, {
      ...context,
      actionRequestId: 'board-remove-policy-2',
    })).resolves.toEqual({ ok: true, result: mutationResult('remove_item') });
    expect(skippedApprovalsCreate).not.toHaveBeenCalled();
  });

  it('keeps a disabled Board Action disabled on its surface', async () => {
    const sessionBoardAction = vi.fn(async () => mutationResult('upsert_item'));
    const executor = createActionExecutor({
      sessionBoardAction,
      isActionEnabled: (actionId) => actionId !== 'session.board.item.upsert',
    } as unknown as ActionExecutorDeps);

    const outcome = await executor.execute('session.board.item.upsert', upsertInput, { surface: 'agent' });
    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'action_disabled',
    });
    expect(sessionBoardAction).not.toHaveBeenCalled();
  });
});
