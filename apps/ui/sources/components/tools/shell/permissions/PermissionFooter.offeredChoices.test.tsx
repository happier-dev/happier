import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMcpCatalogPermissionChoiceV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import type { NativePermissionChoicesV1, NativePermissionChoiceAvailabilityV1 } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';
import { PermissionComposerPlacementContext } from '@/components/sessions/composer/sessionPermissionComposer';
import { createComposerTextStore } from '@/components/sessions/agentInput/composerTextStore';
import { resolveSessionPermissionChoices } from '@/sync/ops/sessionPermissionChoices';

import {
  createSessionAccessFixture,
  createSessionFixture,
  createTestSessionTranscriptSource,
  renderWithSessionTranscriptSource,
  standardCleanup,
} from '@/dev/testkit';
import { installPermissionShellCommonModuleMocks } from './permissionShellTestHelpers';

installPermissionShellCommonModuleMocks({
  storage: importOriginal => importOriginal(),
  text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => key === 'capabilities.session.toolAsk.ownerRequired' && params?.owner
      ? `${key}(${params.owner})` : key,
  }),
});

const { PermissionFooter } = await import('./PermissionFooter');
const { PermissionAnswerOutcomeStatus } =
  await import('@/components/tools/shell/presentation/ToolOutcomeStatus');
const { resolveNativePermissionAnswer } =
  await import('@/components/approvals/approvalStatusLabel');
const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');

// The Always… menu is an anchored popover: it mounts in the overlay portal once its trigger is measured (a native
// layout boundary the host renderer does not have).
const withOverlay = (element: React.ReactElement) => <OverlayPortalProvider>{element}<OverlayPortalHost /></OverlayPortalProvider>;
const measuredNodes = { createNodeMock: (element: { type: unknown }) => element.type === 'View' ? {
  measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(10, 10, 96, 32),
} : {} };

afterEach(standardCleanup);

// Four offered choices in the agent's own order and words (lab mb B `mbAppr:four`).
const nativeChoices = {
  requirementId: 'occurrence-7',
  source: 'native-test',
  choices: [
    {
      id: 'opaque:once',
      label: 'Allow once',
      decision: 'approved' as const,
      scope: 'once' as const,
      response: { approved: true as const },
    },
    {
      id: 'opaque:session',
      label: 'Allow edits this session',
      decision: 'approved_for_session' as const,
      scope: 'session' as const,
      response: { approved: true as const },
    },
    {
      id: 'opaque:always',
      label: 'Always allow edits',
      decision: 'approved' as const,
      scope: 'localPersistent' as const,
      response: { approved: true as const },
    },
    {
      id: 'opaque:reject',
      label: 'Reject',
      decision: 'denied' as const,
      scope: 'once' as const,
      response: { approved: false as const },
    },
  ],
};

function createSource(respondToPermission = vi.fn(async () => {})) {
  return createTestSessionTranscriptSource({
    sessionId: 's1',
    agentState: null,
    interaction: { canApprovePermissions: true, canSendMessages: true },
    actions: {
      respondToPermission,
      answerUserAction: vi.fn(),
      abort: vi.fn(),
      submitMessage: vi.fn(),
    },
  });
}

async function renderFooter(
  input: Readonly<{
    availability?: readonly NativePermissionChoiceAvailabilityV1[];
    respondToPermission?: ReturnType<typeof vi.fn>;
    onRender?: () => void;
    serverId?: string;
    nativeChoices?: NativePermissionChoicesV1;
    executionRun?: React.ComponentProps<typeof PermissionFooter>['executionRun'];
  }> = {},
) {
  const source = createSource(input.respondToPermission as never);
  const element = (
    <PermissionFooter
      {...(input.executionRun ? { executionRun: input.executionRun } : { sessionId: 's1' })}
      serverId={input.serverId}
      toolName="Edit"
      metadata={{ flavor: 'native-test' }}
      canApprovePermissions
      permission={{
        id: 'edit-1',
        turnId: 'turn-3',
        status: 'pending',
        nativeChoices: input.nativeChoices ?? nativeChoices,
        ...(input.availability
          ? { nativeChoiceAvailability: input.availability }
          : {}),
      }}
    />
  );
  const screen = await renderWithSessionTranscriptSource(
    withOverlay(input.onRender ? (
      <React.Profiler id="footer" onRender={input.onRender}>
        {element}
      </React.Profiler>
    ) : (
      element
    )),
    source,
    measuredNodes,
  );
  return { screen, source };
}

function choiceButtons(
  screen: Awaited<ReturnType<typeof renderFooter>>['screen'],
) {
  return screen.findAll(
    (node) =>
      typeof node.type === 'string' &&
      typeof node.props.testID === 'string' &&
      node.props.testID.startsWith('permission-footer.choice.'),
  );
}

async function layOut(
  screen: Awaited<ReturnType<typeof renderFooter>>['screen'],
  width: number,
  rowNaturalWidth = width,
) {
  // The footer and its choices each measure their own column; a phone column is narrow for both.
  const columns = screen.findAll(
    (node) => {
      // Host components carry their RN name as a string type at runtime; React's ElementType omits it.
      const hostType: unknown = node.type;
      return hostType === 'View' && typeof node.props.onLayout === 'function';
    },
  );
  await act(async () => {
    for (const column of columns) column.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, height: 40,
      width: column.props['aria-hidden'] ? rowNaturalWidth : width } } });
  });
}

function rowOrder(screen: Awaited<ReturnType<typeof renderFooter>>['screen']) {
  return screen.findAll((node) => typeof node.type === 'string' && typeof node.props.testID === 'string'
    && (node.props.testID.startsWith('permission-footer.choice.') || node.props.testID === 'permission-footer.standing'))
    .map((node) => node.props.testID.replace('permission-footer.choice.', '').replace('permission-footer.', ''));
}

async function openAlways(screen: Awaited<ReturnType<typeof renderFooter>>['screen']) {
  await screen.pressByTestIdAsync('permission-footer.standing');
  return (choiceId: string) => screen.findByTestId(`permission-footer.standing-menu.${choiceId}`);
}

describe('PermissionFooter offered native choices', () => {
  it('withholds native decisions while the Workflow answer is awaiting settlement', async () => {
    const respond = vi.fn(async () => {});
    const { screen } = await renderFooter({
      executionRun: { executionRunId: 'run-1', respond, pendingRequestIds: new Set(['edit-1']) },
    });
    await screen.pressByTestIdAsync('permission-footer.choice.opaque:reject');
    expect(respond).not.toHaveBeenCalled();
  });

  it('folds the lasting grants behind one Always… on a single row: refusal, Always…, then the primary on the end edge', async () => {
    const { screen } = await renderFooter();
    expect(rowOrder(screen)).toEqual(['opaque:reject', 'standing', 'opaque:once']);
    const text = screen.getTextContent();
    expect(text).toContain('capabilities.session.toolAsk.alwaysMenu');
    expect(text).toContain('Allow once');
    expect(text).toContain('Reject');
    // The lasting grants are one press away, not on the row.
    expect(text).not.toContain('Allow edits this session');
    expect(text).not.toContain('Always allow edits');
  });

  it('keeps the one row on a phone, the lasting grants and what their scope means in the Always… menu', async () => {
    const { screen } = await renderFooter();
    await layOut(screen, 360);
    expect(rowOrder(screen)).toEqual(['opaque:reject', 'standing', 'opaque:once']);
    const menuItem = await openAlways(screen);
    expect(menuItem('opaque:session')).not.toBeNull();
    expect(menuItem('opaque:always')).not.toBeNull();
    expect(screen.getTextContent()).toContain('capabilities.session.toolAsk.untilSessionEnds');
    expect(screen.getTextContent()).toContain('capabilities.session.toolAsk.savedForLater');
  });

  it('stays a row when its words are longer than one line of the phone (lab t3: German, 130 % text)', async () => {
    const { screen } = await renderFooter();
    await layOut(screen, 334, 420);
    // Listed, every lasting grant would stand open and the request would lose its room.
    expect(rowOrder(screen)).toEqual(['opaque:reject', 'standing', 'opaque:once']);
    expect(screen.getTextContent()).not.toContain('Always allow edits');
  });

  it('keeps the Always… button pressed while its menu is open', async () => {
    const { screen } = await renderFooter();
    const trigger = () => screen.findByTestId('permission-footer.standing')!;
    const closed = StyleSheet.flatten(trigger().props.style);
    expect(trigger().props.accessibilityState).toMatchObject({ expanded: false });
    await openAlways(screen);
    expect(trigger().props.accessibilityState).toMatchObject({ expanded: true });
    expect(StyleSheet.flatten(trigger().props.style).backgroundColor).not.toBe(closed.backgroundColor);
    await screen.pressByTestIdAsync('permission-footer.standing');
    expect(StyleSheet.flatten(trigger().props.style)).toEqual(closed);
  });

  it('answers a lasting grant chosen from the Always… menu through the same offered-choice path', async () => {
    const respondToPermission = vi.fn(async () => {});
    const { screen } = await renderFooter({ respondToPermission });
    await openAlways(screen);
    await screen.pressByTestIdAsync('permission-footer.standing-menu.opaque:session');
    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith({
      id: 'edit-1',
      turnId: 'turn-3',
      nativeChoice: { requirementId: 'occurrence-7', choiceId: 'opaque:session' },
    });
  });

  it('keeps a lasting grant on the row when it is the primary (no once approval offered)', async () => {
    const lastingOnly = { ...nativeChoices, choices: nativeChoices.choices.filter(choice => choice.id !== 'opaque:once') };
    const { screen } = await renderFooter({ nativeChoices: lastingOnly });
    expect(rowOrder(screen)).toEqual(['opaque:reject', 'standing', 'opaque:session']);
  });

  it('stands Stop alone on the start edge, away from No · Always… · Yes', async () => {
    const withStop = { ...nativeChoices, choices: [...nativeChoices.choices,
      { id: 'opaque:stop', label: 'Stop', decision: 'abort' as const, scope: 'once' as const, response: { approved: false as const } }] };
    const { screen } = await renderFooter({ nativeChoices: withStop });
    expect(rowOrder(screen)).toEqual(['opaque:stop', 'opaque:reject', 'standing', 'opaque:once']);
  });

  it('keeps a few plain answers on one row on a phone, so the request keeps its room', async () => {
    const plain = { ...nativeChoices, choices: [...nativeChoices.choices.filter(choice => ['opaque:once', 'opaque:reject'].includes(choice.id)),
      { id: 'opaque:stop', label: 'Stop', decision: 'abort' as const, scope: 'once' as const, response: { approved: false as const } }] };
    const { screen } = await renderFooter({ nativeChoices: plain });
    await layOut(screen, 304);
    // Listed, the answers keep the agent's order, the primary first; the row ends on it.
    expect(rowOrder(screen)).toEqual(['opaque:reject', 'opaque:stop', 'opaque:once']);
  });

  it('says the refusal in its short word on a phone tray, where the composer takes the feedback', async () => {
    const feedbackChoices = { ...nativeChoices, choices: nativeChoices.choices.map(choice =>
      choice.id === 'opaque:reject' ? { ...choice, label: 'No, and provide feedback', allowsFeedback: true } : choice) };
    const screen = await renderWithSessionTranscriptSource(
      <PermissionComposerPlacementContext.Provider value={{
        kind: 'mounted', sessionId: 's1', targets: [],
        textSource: createComposerTextStore(''),
        readRedirectDraftPresent: () => false, attachmentState: 'ready', uploadingAttachmentCount: 0,
        recoveringDelivery: false, redirect: vi.fn(),
      }}>
        <PermissionFooter sessionId="s1" toolName="Edit" canApprovePermissions
          permission={{ id: 'edit-1', turnId: 'turn-3', status: 'pending', nativeChoices: feedbackChoices }} />
      </PermissionComposerPlacementContext.Provider>,
      { ...createSource(), kind: 'app' },
    );
    expect(screen.getTextContent()).toContain('No, and provide feedback');
    await layOut(screen, 360);
    expect(rowOrder(screen)).toEqual(['opaque:reject', 'standing', 'opaque:once']);
    expect(screen.getTextContent()).not.toContain('No, and provide feedback');
    expect(screen.getTextContent()).toContain('common.no');
  });

  it('describes lasting grants from their declared scope and rule preview', async () => {
    const [once, session, always, reject] = nativeChoices.choices;
    const account = createMcpCatalogPermissionChoiceV1({
      mcpTool: { server: 'docs', tool: 'edit', serverTitle: 'Docs', item: { serverId: 'docs-id' },
        decision: { exposed: true, approval: 'ask', effectClass: 'write', source: 'server_default' } },
      grant: once!, existingChoices: nativeChoices.choices,
    });
    if (!account) throw new Error('Expected an Account catalog grant');
    const preview = 'Saved by the native tool policy';
    const { screen } = await renderFooter({ nativeChoices: {
      ...nativeChoices, source: 'muse', choices: [once!, session!, always!,
        { ...always!, id: 'opaque:custom', rulePreview: preview }, account, reject!],
    } });
    await layOut(screen, 390);
    await openAlways(screen);

    const rowHasText = (choiceId: string, text: string) => screen
      .findByTestId(`permission-footer.standing-menu.${choiceId}`)?.findAll(node => node.children.includes(text)).length;
    expect(rowHasText(session!.id, 'capabilities.session.toolAsk.untilSessionEnds')).toBeGreaterThan(0);
    expect(rowHasText(account.id, 'capabilities.session.toolAsk.savedForLater')).toBeGreaterThan(0);
    expect(rowHasText(always!.id, 'capabilities.session.toolAsk.savedForLater')).toBeGreaterThan(0);
    expect(rowHasText('opaque:custom', preview)).toBeGreaterThan(0);
  });

  it('names the Home-published Session owner when a choice requires them', async () => {
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const home = await serveAccountHomes({ homes: [
      { key: 'captured', serverUrl: 'https://permission-owner.test', accountId: 'viewer' },
      { key: 'focused', serverUrl: 'https://permission-other.test', accountId: 'other-viewer' },
    ], route: request => request.path === '/v1/user/profiles' ? Response.json({ users: [{
      id: 'owner-ada', name: 'Ada Lovelace', firstName: '', lastName: null, username: '', avatar: null,
      bio: null, status: 'none', publicKey: null,
    }] }) : undefined });
    const serverId = home.homes.captured!.id;
    const previous = storage.getState();
    try {
      storage.setState({ sessions: { s1: createSessionFixture({
        id: 's1', serverId, ownerAccountId: 'owner-ada', access: createSessionAccessFixture('edit', { approveRuntimePermissions: true }),
      }) } });
      const { screen } = await renderFooter({ serverId, availability: [
        { choiceId: 'opaque:always', allowed: false, reason: 'owner_required' },
      ] });
      try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('capabilities.session.toolAsk.ownerRequired(Ada Lovelace)'));
        expect(home.requests.filter(request => request.path === '/v1/user/profiles')).toMatchObject([
          { home: 'captured', accountId: 'viewer', body: { ids: ['owner-ada'] } },
        ]);
      } finally { await screen.unmount(); }
    } finally { storage.setState(previous); await home.dispose(); }
  });

  it('omits the grouped Claude edit choice when the Machine ceiling denies it', async () => {
    const [once, session, , reject] = nativeChoices.choices;
    const { screen } = await renderFooter({
      nativeChoices: { ...nativeChoices, source: 'claude', choices: [
        once!, { ...session!, id: 'allow_all_edits', label: 'Allow all edits for this session' }, reject!,
      ] },
      availability: [{ choiceId: 'allow_all_edits', allowed: false, reason: 'permission_exceeds_ceiling' }],
    });
    expect(rowOrder(screen)).toEqual(['opaque:reject', 'opaque:once']);
  });

  it('withholds a lasting choice from a shared approver with its reason, while once and session still answer', async () => {
    const respondToPermission = vi.fn(async () => {});
    const { screen } = await renderFooter({
      respondToPermission,
      availability: [
        { choiceId: 'opaque:always', allowed: false, reason: 'owner_required' },
      ],
    });
    expect(screen.getTextContent()).toContain(
      'capabilities.session.toolAsk.ownerRequired',
    );
    const menuItem = await openAlways(screen);
    expect(menuItem('opaque:always')).not.toBeNull();
    await screen.pressByTestIdAsync('permission-footer.standing-menu.opaque:always');
    expect(respondToPermission).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('permission-footer.choice.opaque:once');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(respondToPermission).toHaveBeenCalledWith({
      id: 'edit-1',
      turnId: 'turn-3',
      nativeChoice: { requirementId: 'occurrence-7', choiceId: 'opaque:once' },
    });
  });

  it('opens the feedback field for a choice that accepts feedback and sends the words with that choice', async () => {
    const respondToPermission = vi.fn(async () => {});
    const feedbackChoices = {
      ...nativeChoices,
      choices: nativeChoices.choices.map((choice) =>
        choice.id === 'opaque:reject' ? { ...choice, label: 'Reject, and say why', allowsFeedback: true } : choice),
    };
    const source = createSource(respondToPermission as never);
    const screen = await renderWithSessionTranscriptSource(
      <PermissionFooter
        sessionId="s1"
        toolName="Edit"
        metadata={{ flavor: 'native-test' }}
        canApprovePermissions
        permission={{ id: 'edit-1', turnId: 'turn-3', status: 'pending', nativeChoices: feedbackChoices }}
      />,
      source,
    );
    await screen.pressByTestIdAsync('permission-footer.choice.opaque:reject');
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(choiceButtons(screen)).toHaveLength(0);
    await act(async () => {
      screen.changeTextByTestId('permission-footer.feedback', '  Use the staging schema instead  ');
    });
    await screen.pressByTestIdAsync('permission-footer.feedback.send');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(respondToPermission).toHaveBeenCalledWith({
      id: 'edit-1',
      turnId: 'turn-3',
      nativeChoice: { requirementId: 'occurrence-7', choiceId: 'opaque:reject', feedback: 'Use the staging schema instead' },
    });
  });

  it('discards feedback when the standalone decision is cancelled', async () => {
    const respondToPermission = vi.fn(async () => {});
    const feedbackChoices = {
      ...nativeChoices,
      choices: nativeChoices.choices.map((choice) =>
        choice.id === 'opaque:reject' ? { ...choice, label: 'Reject, and say why', allowsFeedback: true } : choice),
    };
    const source = createSource(respondToPermission as never);
    const screen = await renderWithSessionTranscriptSource(
      <PermissionFooter
        sessionId="s1"
        toolName="Edit"
        metadata={{ flavor: 'native-test' }}
        canApprovePermissions
        permission={{ id: 'edit-1', turnId: 'turn-3', status: 'pending', nativeChoices: feedbackChoices }}
      />,
      source,
    );
    await screen.pressByTestIdAsync('permission-footer.choice.opaque:reject');
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(choiceButtons(screen)).toHaveLength(0);
    await act(async () => {
      screen.changeTextByTestId('permission-footer.feedback', '  Use the staging schema instead  ');
    });
    await screen.pressByTestIdAsync('permission-footer.feedback.cancel');
    expect(respondToPermission).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('permission-footer.choice.opaque:reject');
    await screen.pressByTestIdAsync('permission-footer.feedback.send');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(respondToPermission).toHaveBeenCalledWith({
      id: 'edit-1',
      turnId: 'turn-3',
      nativeChoice: { requirementId: 'occurrence-7', choiceId: 'opaque:reject' },
    });
  });

  it.each(['ready', 'uploading'] as const)('uses the mounted draft for the named occurrence when attachment state is %s', async (attachmentState) => {
    const respondToPermission = vi.fn(async () => {});
    const redirect = vi.fn();
    const feedbackChoices = { ...nativeChoices, choices: nativeChoices.choices.map(choice =>
      choice.id === 'opaque:reject' ? { ...choice, allowsFeedback: true } : choice) };
    const refusal = resolveSessionPermissionChoices({ toolName: 'Edit', nativeChoices: feedbackChoices })
      .find(choice => choice.id === 'opaque:reject');
    if (!refusal) throw new Error('Expected the offered denial');
    const clicked = { requestId: 'edit-1', turnId: 'turn-3', label: 'Edit', choice: refusal };
    const unrelated = { ...clicked, requestId: 'edit-2', turnId: 'turn-4' };
    const textSource = createComposerTextStore('Use the other file');
    const screen = await renderWithSessionTranscriptSource(
      <PermissionComposerPlacementContext.Provider value={{
        kind: 'mounted', sessionId: 's1', targets: [clicked, unrelated],
        textSource,
        readRedirectDraftPresent: textSource.getHasText, attachmentState, uploadingAttachmentCount: attachmentState === 'uploading' ? 1 : 0,
        recoveringDelivery: false, redirect,
      }}>
        <PermissionFooter sessionId="s1" toolName="Edit" messageId="message-1" canApprovePermissions
          permission={{ id: clicked.requestId, turnId: clicked.turnId, status: 'pending', nativeChoices: feedbackChoices }} />
      </PermissionComposerPlacementContext.Provider>,
      { ...createSource(respondToPermission), kind: 'app' },
    );

    await screen.pressByTestIdAsync('permission-footer.choice.opaque:reject');
    expect(screen.findByTestId('permission-footer.feedback')).toBeNull();
    if (attachmentState === 'ready') {
      expect(redirect).toHaveBeenCalledExactlyOnceWith([clicked]);
      expect(respondToPermission).not.toHaveBeenCalled();
    } else {
      expect(redirect).not.toHaveBeenCalled();
      expect(respondToPermission).toHaveBeenCalledExactlyOnceWith({ id: clicked.requestId, turnId: clicked.turnId,
        nativeChoice: { requirementId: 'occurrence-7', choiceId: 'opaque:reject' } });
    }
  });

  it('does not re-render the decisions for an unrelated transcript update', async () => {
    let commits = 0;
    const { source } = await renderFooter({
      onRender: () => {
        commits++;
      },
    });
    commits = 0;
    await act(async () =>
      source.update({
        messages: [
          {
            kind: 'agent-text',
            id: 'm1',
            localId: null,
            createdAt: 1,
            text: 'Unrelated progress',
          } as never,
        ],
        agentState: null,
        metadata: null,
        reducerState: null,
      }),
    );
    expect(commits).toBe(0);
  });
});

describe('present but malformed native offer', () => {
  it('never falls back to the generic allow and deny controls', async () => {
    const screen = await renderWithSessionTranscriptSource(
      <PermissionFooter sessionId="s1" toolName="Edit" metadata={{ flavor: 'claude' }} canApprovePermissions
        permission={{ id: 'edit-2', status: 'pending', nativeChoices: null as never }} />, createSource());
    const buttons = screen.findAll(node => typeof node.type === 'string' && typeof node.props.onPress === 'function'
      && typeof node.props.testID === 'string' && node.props.testID.startsWith('permission-footer.'));
    expect(buttons).toHaveLength(0);
  });
});

describe('answered native decision', () => {
  const answered = {
    id: 'edit-1',
    status: 'approved' as const,
    nativeChoices,
    date: Date.UTC(2026, 10, 9, 13, 32),
    nativeChoice: { requirementId: 'occurrence-7', choiceId: 'opaque:session' },
  };

  it('collapses to the exact chosen label, and refusals read as refusals', () => {
    expect(resolveNativePermissionAnswer(answered)).toEqual({
      label: 'Allow edits this session',
      refused: false,
    });
    expect(
      resolveNativePermissionAnswer({
        ...answered,
        status: 'denied',
        nativeChoice: {
          requirementId: 'occurrence-7',
          choiceId: 'opaque:reject',
        },
      }),
    ).toEqual({ label: 'Reject', refused: true });
    expect(
      resolveNativePermissionAnswer({ ...answered, nativeChoice: undefined }),
    ).toBeNull();
    expect(
      resolveNativePermissionAnswer({ ...answered, status: 'canceled' }),
    ).toBeNull();
  });

  it('renders one line with the label first and the time after it', async () => {
    const screen = await renderWithSessionTranscriptSource(
      <PermissionAnswerOutcomeStatus permission={answered} />,
      createSource(),
    );
    const line = screen.findByTestId('tool-timeline-row-native-answer');
    expect(line?.props.accessibilityLabel).toMatch(
      /^Allow edits this session · /,
    );
  });
});
