import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowSessionCaptureSourcesV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { encodeBase64 } from '@/encryption/base64';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';

const router = vi.hoisted(() => ({ value: null as { spies: { push: ReturnType<typeof vi.fn> } } | null }));
/** What the Session's own computer answers: the plan and helper records it keeps. */
const computer = vi.hoisted(() => ({ answer: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => {
    const mock = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock();
    router.value = mock;
    return mock.module;
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 800, maxWidth: 520, placement: 'bottom' }));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createSessionFixture, renderHook, renderScreen, standardCleanup } = await import('@/dev/testkit');
const { createPlainSessionByIdResponseFixture, createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
const accountTransport = await import('@/sync/api/externalActionAccountTransport');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { buildTrustedHostSessionInputAdmissionV1, settleSessionInputRequestV1, settleSessionMessageProvenanceV1 } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
const { SessionMessageV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionMessagesPageV1');
const { useSessionUseAgain } = await import('@/components/sessions/work/useSessionUseAgain');

const SESSION_ID = 'finished-session';
const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const work: WorkflowSessionCaptureSourcesV1['items'] = [
    { id: 'plan:notes', kind: 'plan_item', title: 'Write the release notes', requestText: 'Write the release notes', outcome: 'complete', order: 0, dependsOnIds: [] },
    { id: 'plan:publish', kind: 'plan_item', title: 'Publish the release', requestText: 'Publish the release', outcome: 'complete', order: 1, dependsOnIds: ['plan:notes'] },
    { id: 'run:review', kind: 'helper_run', title: 'Reviewer', requestText: 'Read the notes as a customer', actor: { kind: 'agent', agentTarget: claude },
        outcome: 'succeeded', order: 2, dependsOnIds: [] },
];
let serverId = '';
let credentials: React.ComponentProps<typeof InjectedAuthProvider>['credentials'] = null;

beforeEach(async () => {
    await home.reset();
    computer.answer.mockReset().mockImplementation(async () => ({ ok: true, result: { kind: 'session_sources', items: work } }));
    // The network to the Session's computer. The Action, the capture graph and the panel run for real around it.
    vi.spyOn(accountTransport, 'executeOriginalAccountMachineAction').mockImplementation(async params => {
        if (params.actionId !== 'workflow.definition.capture') throw new Error(`unexpected_machine_action:${params.actionId}`);
        return computer.answer(params);
    });
    router.value?.spies.push.mockClear();
    await connectCaptureHome();
});
afterEach(async () => { await standardCleanup(); await disconnectActiveServerConnection(); });

async function connectCaptureHome(secret?: Uint8Array) {
    serverId = await home.addHome({ serverUrl: 'https://capture.test', name: 'Capture', accountId: 'account-a',
        ...(secret ? { accountEncryptionMode: 'e2ee', credentials: {
            token: createAccountTokenForTests('account-a', { currentAccount: true }), secret: encodeBase64(secret, 'base64url'),
        } } : {}) });
    home.answer(serverId, '/v1/auth/ping', { body: { success: true } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: secret
        ? createLegacyAccountEncryptionCurrentnessFixture({ secret }) : createPlainAccountEncryptionCurrentnessFixture() });
    const { features } = createWorkflowActionHttpTransport({ fixtureResponse: async () => ({ ok: true, result: { definitions: [] } }), accountId: () => 'account-a' });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    credentials = await TokenStorage.getCredentialsForServerUrl('https://capture.test');
    if (!credentials) throw new Error('Test Home must be signed in');
    await restoreConnectionToActiveServer(credentials);
    getStorage().setState({ profileScope: { serverId, accountId: 'account-a' }, settings: settingsDefaults });
    getStorage().getState().applySettingsLocal({ experiments: true, featureToggles: { automations: true, workflows: true } });
    await getServerFeaturesSnapshot({ serverId, force: true });
}

/** The Session's ⋯ menu, as its header uses it: the row is pressed, then its panel stands beside it. */
async function openSaveAsWorkflow({ inDestination = false, fromResult = false, secret }: {
    inDestination?: boolean; fromResult?: boolean; secret?: Uint8Array;
} = {}) {
    if (secret) {
        await disconnectActiveServerConnection();
        await home.reset();
        await connectCaptureHome(secret);
    }
    const fixture = createSessionFixture({ id: SESSION_ID, serverId, active: false, archivedAt: 1, encryptionMode: 'plain', access: createSessionAccessFixture(),
        latestTurnStatus: 'completed',
        metadata: { path: '/work/app', host: 'devbox', machineId: 'devbox', summary: { text: 'Release 3.0', updatedAt: 1 } } });
    const { session: plain } = createPlainSessionByIdResponseFixture(fixture);
    const address = `/v2/sessions/${SESSION_ID}`;
    let session = fixture;
    if (secret) {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { sync } = await import('@/sync/sync');
        const encryption = await Encryption.create(secret);
        const key = crypto.getRandomValues(new Uint8Array(32));
        await encryption.initializeSessions(new Map([[SESSION_ID, key]]));
        const cipher = encryption.getSessionEncryption(SESSION_ID);
        if (!cipher) throw new Error('Expected the Session write key');
        const { ownerMetadata: _ownerMetadata, ...row } = plain;
        home.answer(serverId, address, { body: { session: { ...row, ownerAccountId: 'account-a',
            encryptionMode: 'e2ee', metadataLayoutVersion: 0,
            metadata: await cipher.encryptRaw(fixture.metadata),
            dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }), 'base64'),
        } } });
        await sync.ensureSessionVisibleForMessageRoute(SESSION_ID, { serverId, hydrateMessages: false, includeTurnsProjection: false });
        const opened = getStorage().getState().sessions[SESSION_ID];
        expect(opened?.encryptionMode).toBe('e2ee');
        expect(opened?.metadata?.summary?.text).toBe('Release 3.0');
        if (!opened) throw new Error('Expected the opened Session');
        session = opened;
    } else {
        home.answer(serverId, address, { body: { session: { ...plain, ownerAccountId: 'account-a' } } });
    }
    // The open Session is in the App's store; the pane beside it renders nothing before that.
    if (inDestination) getStorage().getState().applySessions([session]);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('missing_account_scope');
    let latest: ReturnType<typeof useSessionUseAgain> | undefined;
    function Header({ accessLevel, working }: Readonly<{ accessLevel?: 'view'; working?: boolean }>) {
        const shown = working ? { ...session, active: true, archivedAt: null, latestTurnStatus: 'in_progress' as const } : session;
        latest = useSessionUseAgain({ sessionId: SESSION_ID, serverId, session: accessLevel ? { ...shown, accessLevel, access: createSessionAccessFixture('view'), ownerMetadataView: null } : shown,
            accountScope: lifetime!.scope, accountLifetime: lifetime, iconColor: 'black', openWork: () => {} });
        return <>{latest.panel}</>;
    }
    const wrapper = ({ children }: React.PropsWithChildren) =>
        <InjectedAuthProvider credentials={credentials}><ModalProvider>{!inDestination ? children : <AppPaneProvider>
            <DestinationInstanceHost tabId="capture" ref={{ kind: 'session', params: { id: SESSION_ID, serverId } }} pathname={`/session/${SESSION_ID}`}
                focused visible phone={false} navigation={router.value!.spies as never}>{children}</DestinationInstanceHost>
        </AppPaneProvider>}</ModalProvider></InjectedAuthProvider>;
    const screen = await renderScreen(<Header />, { wrapper });
    const result = { serverId, returned: { v: 1, at: 1, by: { kind: 'session', id: SESSION_ID } } } as const;
    const runResult = { ...result, returned: { ...result.returned, by: { ...result.returned.by, kind: 'workflow_run' } } } as const;
    const offered = () => latest?.item?.submenu?.readChoices?.().some(row => row.id === 'header.useAgain.workflow') === true;
    const press = () => act(async () => {
        if (fromResult) {
            expect(latest?.readSetupKinds(result)).toEqual(['workflow', 'skill']);
            expect(latest?.readSetupKinds(runResult)).toEqual([]);
            expect(latest?.openSetup(result, 'workflow')).toBe(true);
        } else {
            latest!.select('header.useAgain.workflow');
        }
    });
    const skill = {
        row: () => latest?.item?.submenu?.readChoices?.().find(row => row.id === 'header.useAgain.skill'),
        press: () => act(async () => { latest!.select('header.useAgain.skill'); }),
        whileWorking: () => screen.update(<Header working />),
    };
    const template = {
        row: () => latest?.item?.submenu?.readChoices?.().find(row => row.id === 'header.useAgain.botTemplate'),
        press: () => act(async () => { latest!.select('header.useAgain.botTemplate'); }),
    };
    if (inDestination) await vi.waitFor(async () => { await act(async () => {}); expect(offered()).toBe(true); });
    expect(offered()).toBe(true);
    await press();
    const row = (id: string) => screen.findByTestId(`discussion-pattern-capture-message:${id}`);
    const editor = () => screen.findByTestId('discussion-pattern-capture-open-editor');
    const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); });
    return { screen, row, editor, settled, press, offered, skill, template,
        readSetupKinds: () => latest?.readSetupKinds(result), openSetup: (kind: 'workflow', name?: string) => latest?.openSetup(result, kind, undefined, name),
        asViewer: () => screen.update(<Header accessLevel="view" />) };
}

it('makes a workflow of what a Session did: choose, settle what is open, open the unsaved draft', async () => {
    const { screen, row, editor, settled } = await openSaveAsWorkflow();
    await settled(() => expect(row('plan:notes'), screen.getTextContent()).not.toBeNull());
    // The plan is chosen from the start. Without its first step the second one uses something that isn't there.
    expect(['plan:notes', 'plan:publish', 'run:review'].map(id => row(id)?.props.accessibilityState?.checked)).toEqual([true, true, false]);
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:plan:notes');
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:run:review');
    await screen.pressByTestIdAsync('discussion-pattern-capture-review');
    await settled(() => expect(screen.getTextContent()).toContain('workflows.start.capture.session.missingUse'));
    expect(editor()?.props.disabled).toBe(true);

    await screen.pressByTestIdAsync('discussion-pattern-capture-point:plan:publish:add');
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture-step:plan:notes')).not.toBeNull());
    // Which agent does it is asked at each run: that keeps nobody from the editor.
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));
    expect(screen.getTextContent()).not.toContain('workflows.start.capture.session.missingUse');

    await screen.pressByTestIdAsync('discussion-pattern-capture-step:run:review:header');
    await act(async () => { screen.changeTextByTestId('discussion-pattern-capture-instruction:run:review', 'Read the notes as a new customer'); });
    await act(async () => { screen.changeTextByTestId('discussion-pattern-capture-name', 'Release again'); });
    expect(router.value?.spies.push).not.toHaveBeenCalled();
    // The words just typed come along without leaving their field first.
    await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
    await settled(() => expect(router.value?.spies.push).toHaveBeenCalledTimes(1));

    const entry = router.value?.spies.push.mock.calls[0]?.[0] as { params: { id: string; definitionDraftSeedId: string } };
    expect(entry.params.id).toBe('new');
    const seed = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account-a' });
    expect(seed).toMatchObject({ name: 'Release again', sessionCaptureProvenance: { items: [{ id: 'plan:notes' }, { id: 'plan:publish' }, { id: 'run:review' }] } });
    // The two pieces of the plan have no Agent yet: each Run asks for them by their step.
    const numbers = listWorkflowBlockOrdinalsV1(seed!.definition!.blocks);
    const asked = walkWorkflowBlocks(seed!.definition!.blocks).flatMap(block => block.kind === 'step' && block.execution?.participant?.kind === 'input'
        ? [{ name: block.execution.participant.name, title: `workflows.start.capture.session.agentFor(number=${numbers.get(block.id)})` }] : []);
    expect(asked).toHaveLength(2);
    expect(seed?.definition?.inputs.map(input => ({ name: input.name, title: input.presentation?.title }))).toEqual(asked);
    const definition = JSON.stringify(seed?.definition);
    expect(definition).toContain('Read the notes as a new customer');
    expect(definition).not.toContain('Read the notes as a customer');
    expect(screen.findByTestId('discussion-pattern-capture')).toBeNull();
});

it.each(['plain', 'e2ee'] as const)('asks for a piece for a %s Session result and keeps the choice on reopen', async mode => {
    const secret = mode === 'e2ee' ? crypto.getRandomValues(new Uint8Array(32)) : undefined;
    const { screen, row, editor, settled, openSetup } = await openSaveAsWorkflow({ fromResult: true, secret });
    await settled(() => expect(row('plan:notes')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-pattern-capture-review');
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));
    await screen.pressByTestIdAsync('discussion-pattern-capture-step:plan:notes:header');
    await screen.pressByTestIdAsync('discussion-pattern-capture-role:plan:notes:input');
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture-step-input:plan:notes')).not.toBeNull());

    await screen.pressByTestIdAsync('discussion-pattern-capture-cancel');
    expect(screen.findByTestId('discussion-pattern-capture')).toBeNull();
    // Opened again under a name chosen for the setup: what was chosen stays, and it takes that name.
    await act(async () => { openSetup('workflow', 'Monthly release'); });
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture-step-input:plan:notes')).not.toBeNull());
    expect(screen.findByTestId('discussion-pattern-capture-name')?.props.value).toBe('Monthly release');

    // With nothing left to do there is no workflow, and the panel says what to change.
    await screen.pressByTestIdAsync('discussion-pattern-capture-step:plan:publish:header');
    await screen.pressByTestIdAsync('discussion-pattern-capture-role:plan:publish:exclude');
    await settled(() => expect(screen.getTextContent()).toContain('workflows.start.capture.session.reasons.no_steps'));
    expect(editor()?.props.disabled).toBe(true);
    expect(router.value?.spies.push).not.toHaveBeenCalled();
});

it('numbers its steps as the editor does when the first piece is asked at each run', async () => {
    const { screen, row, editor, settled } = await openSaveAsWorkflow();
    await settled(() => expect(row('plan:notes')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:run:review');
    await screen.pressByTestIdAsync('discussion-pattern-capture-review');
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));
    await screen.pressByTestIdAsync('discussion-pattern-capture-step:plan:notes:header');
    await screen.pressByTestIdAsync('discussion-pattern-capture-role:plan:notes:input');
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture-step-input:plan:notes')).not.toBeNull());
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));
    const shown = (id: string) => String(screen.findByTestId(`discussion-pattern-capture-step:${id}:header`)?.props.accessibilityLabel);
    const named = (id: string) => shown(id).split('.')[0]!.trim();
    const labels = { notes: named('plan:notes'), publish: named('plan:publish'), review: named('run:review'), uses: shown('plan:publish') };

    await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
    await settled(() => expect(router.value?.spies.push).toHaveBeenCalledTimes(1));
    const entry = router.value?.spies.push.mock.calls[0]?.[0] as { params: { definitionDraftSeedId: string } };
    const { blocks } = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account-a' })!.definition!;
    const ordinals = listWorkflowBlockOrdinalsV1(blocks);
    const inEditor = (text: string) => ordinals.get(walkWorkflowBlocks(blocks).find(block => block.kind === 'step' && block.document.text === text)!.id);
    expect(labels.publish).toBe(`${inEditor('Publish the release')} Publish the release`);
    expect(labels.review).toBe(`${inEditor('Read the notes as a customer')} Read the notes as a customer`);
    // What is asked at each run is no step: no number, and it is used by its name.
    expect(labels.notes).toBe('Write the release notes');
    expect(labels.uses).toContain('steps=Write the release notes');
});

it('names two helpers by their tasks, as the editor names their steps', async () => {
    const tasks = { 'run:a': 'Check the links\nThen report', 'run:b': 'Check the prices' };
    computer.answer.mockResolvedValue({ ok: true, result: { kind: 'session_sources', items: Object.entries(tasks)
        .map(([id, requestText], order) => ({ ...work[2]!, id, title: 'Helper run', requestText, order })) } });
    const { screen, row, editor, settled } = await openSaveAsWorkflow();
    await settled(() => expect(row('run:a')).not.toBeNull());
    expect(String(row('run:a')?.props.accessibilityLabel)).toContain('Check the links');
    expect(String(row('run:b')?.props.accessibilityLabel)).toContain('Check the prices');
    await screen.pressByTestIdAsync('discussion-pattern-capture-review');
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));
    const named = (id: string) => String(screen.findByTestId(`discussion-pattern-capture-step:${id}:header`)?.props.accessibilityLabel).split('.')[0]!.trim();
    const labels = Object.keys(tasks).map(named);

    // Left out, a helper is still told apart.
    await screen.pressByTestIdAsync('discussion-pattern-capture-step:run:b:header');
    await screen.pressByTestIdAsync('discussion-pattern-capture-role:run:b:exclude');
    await settled(() => expect(named('run:b')).toBe('Check the prices'));
    await screen.pressByTestIdAsync('discussion-pattern-capture-role:run:b:step');
    await settled(() => expect(named('run:b')).toBe(labels[1]));
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));

    await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
    await settled(() => expect(router.value?.spies.push).toHaveBeenCalledTimes(1));
    const entry = router.value?.spies.push.mock.calls[0]?.[0] as { params: { definitionDraftSeedId: string } };
    const { blocks } = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account-a' })!.definition!;
    const { workflowBlockCardName } = await import('@/sync/domains/workflows/workflowBlockLabel');
    const ordinals = listWorkflowBlockOrdinalsV1(blocks);
    expect(labels).toEqual(walkWorkflowBlocks(blocks).filter(block => block.kind === 'step').map(block => `${ordinals.get(block.id)} ${workflowBlockCardName(block)}`));
});

it('ticks the default Uses link and keeps it cleared when opening the editor', async () => {
    computer.answer.mockResolvedValue({ ok: true, result: { kind: 'session_sources',
        items: work.map(item => ({ ...item, dependsOnIds: [] })) } });
    const { screen, row, editor, settled } = await openSaveAsWorkflow();
    await settled(() => expect(row('plan:notes')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-pattern-capture-review');
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));
    await screen.pressByTestIdAsync('discussion-pattern-capture-step:plan:publish:header');
    const useId = 'discussion-pattern-capture-use:plan:publish:plan:notes';
    const checked = () => screen.findByTestId(useId)?.props.accessibilityState?.checked;
    expect(checked()).toBe(true);
    await screen.pressByTestIdAsync(useId);
    await settled(() => expect(checked()).toBe(false));

    await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
    await settled(() => expect(router.value?.spies.push).toHaveBeenCalledTimes(1));
    const entry = router.value?.spies.push.mock.calls[0]?.[0] as { params: { definitionDraftSeedId: string } };
    expect(readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account-a' }))
        .toMatchObject({ definition: { blocks: [{ kind: 'parallel' }] } });
});

it('lists what each run asks for in the order of the steps', async () => {
    // The first step uses the second one, so the workflow runs them the other way round.
    computer.answer.mockImplementation(async () => ({ ok: true, result: { kind: 'session_sources', items: [
        { ...work[1]!, dependsOnIds: ['plan:notes'] }, { ...work[0]!, kind: 'helper_run', order: 1 }] } }));
    const { screen, row, editor, settled } = await openSaveAsWorkflow();
    await settled(() => expect(row('plan:notes')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:plan:notes');
    await screen.pressByTestIdAsync('discussion-pattern-capture-review');
    await settled(() => expect(editor()?.props.disabled).not.toBe(true));
    const asked = screen.findByTestId('discussion-pattern-capture-asked')!.findAll(node => typeof node.type === 'string'
        && /^discussion-pattern-capture-ask:/.test(String(node.props.testID))).map(node => node.props.testID as string);
    // `participant_2` is the Agent of the step shown first, which runs second.
    expect([...new Set(asked)]).toEqual(['discussion-pattern-capture-ask:participant_2', 'discussion-pattern-capture-ask:participant_1']);
});

it('makes a skill of the pieces the person picks from finished work, also when they cannot be read', async () => {
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('skill-editor');
    const seeded = () => (show.mock.calls.at(-1)?.[0].props as { params: { modeKey: string; initialWriteDraft: { text: string } } }).params;
    const { screen, row, editor, settled, skill, template } = await openSaveAsWorkflow();
    await settled(() => expect(row('plan:notes')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-pattern-capture-cancel');
    expect(skill.row()?.disabled).toBe(false);
    // This Home has Bots turned off.
    expect(template.row()).toBeUndefined();
    computer.answer.mockResolvedValueOnce({ ok: false, errorCode: 'execution_run_state_unavailable', error: 'execution_run_state_unavailable' });
    await skill.press();
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture-sources-failed')).not.toBeNull());
    expect(editor()?.props.disabled).toBe(false);
    await screen.pressByTestIdAsync('discussion-pattern-capture-sources-retry');
    await settled(() => expect(row('plan:notes')).not.toBeNull());
    // Nothing is picked for the person: the name and goal are enough to start.
    expect(work.map(item => row(item.id)?.props.accessibilityState?.checked)).toEqual([false, false, false]);
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:run:review');
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:plan:notes');
    await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
    await settled(() => expect(show).toHaveBeenCalledTimes(1));
    expect(seeded().modeKey).toBe('write');
    expect(seeded().initialWriteDraft.text).toMatch(/Release 3\.0[^]*Write the release notes[^]*Read the notes as a customer/u);
    expect(seeded().initialWriteDraft.text).not.toContain('Publish the release');
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture')).toBeNull());

    await skill.whileWorking();
    expect(skill.row()).toBeUndefined();
    show.mockRestore();
});

/** The person's own requests, as their Home stores them; `gone` ones can't be read any more. */
function answerOwnRequests(texts: Readonly<Record<string, string>>, gone: ReadonlySet<string>) {
    const admission = buildTrustedHostSessionInputAdmissionV1('cli');
    const inputAdmissionReceipt = { v: 1 as const, issuer: 'authenticatedAccount' as const, actorAccountId: 'account-a', sessionRelationship: 'owner' as const };
    const rows = Object.entries(texts).map(([id, text], index) => SessionMessageV1Schema.parse({
        id, seq: index + 1, localId: null, sidechainId: null, messageRole: 'user', createdAt: index + 1, inputAdmissionReceipt,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text }, meta: {
            happierInputAuthorityV1: settleSessionInputRequestV1({ request: admission.request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt }),
            happierProvenanceV1: settleSessionMessageProvenanceV1({ request: admission.request, requestedProvenance: admission.provenance, inputAdmissionReceipt }),
        } } },
    }));
    home.answer(serverId, `/v1/sessions/${SESSION_ID}/messages`, { select: (_input, request) => {
        const id = new URL(request.url).searchParams.get('messageId');
        return { body: { messages: rows.filter(row => row.id === id && !gone.has(row.id)), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
    } });
    computer.answer.mockResolvedValue({ ok: true, result: { kind: 'session_sources', items: [...work, ...rows.map((row, index) => (
        { id: `request:${row.id}`, kind: 'request', title: 'Request', requestText: texts[row.id]!, outcome: 'submitted', order: 10 + index, dependsOnIds: [] }))] } });
}
const draftsMade = () => home.requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts');

it('makes one private Bot template of the messages the person picks, and keeps the choice when it is refused', async () => {
    const gone = new Set(['links']);
    answerOwnRequests({ tone: 'Write for customers, not for us', links: 'Check every link twice', once: 'Rename this file' }, gone);
    const { features } = createWorkflowActionHttpTransport({ fixtureResponse: async () => ({ ok: true, result: { definitions: [] } }), accountId: () => 'account-a' });
    const body = { ...features, features: { ...features.features, bots: { ...features.features.bots, enabled: true } } };
    home.answer(serverId, '/v1/features', { body });
    home.answer(serverId, '/v1/features/authenticated', { body });
    await getServerFeaturesSnapshot({ serverId, force: true });
    const { screen, row, editor, settled, template } = await openSaveAsWorkflow({ inDestination: true });
    await settled(() => expect(row('plan:notes')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-pattern-capture-cancel');
    expect(template.row()).toMatchObject({ title: 'botTemplates.saveAs', subtitle: 'botTemplates.saveAsHint', disabled: false });
    await template.press();
    await settled(() => expect(row('request:tone')).not.toBeNull());
    // Only what the person asked can become a rule, and nothing is picked for them.
    expect(row('plan:notes')).toBeNull();
    expect(screen.getTextContent()).toContain('botTemplates.saveAsStays');
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:request:tone');
    await screen.pressByTestIdAsync('discussion-pattern-capture-message:request:links');

    await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
    await settled(() => expect(screen.getTextContent(screen.findByTestId('discussion-pattern-capture-problem')!)).toContain('botTemplates.saveAsMessageGone'));
    expect(['tone', 'links', 'once'].map(id => row(`request:${id}`)?.props.accessibilityState?.checked)).toEqual([true, true, false]);
    expect(draftsMade()).toHaveLength(0);

    gone.clear();
    const press = editor()!.props.onPress as () => void;
    await act(async () => { press(); press(); });
    // The editor is loaded on demand and then reads the new draft from its Home.
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findByTestId('bot-template-editor'), screen.getTextContent()).not.toBeNull(); });
    expect(draftsMade()).toHaveLength(1);
    expect(screen.findByTestId('discussion-pattern-capture')).toBeNull();
    expect(['rule-1', 'rule-2'].map(key => screen.findByTestId(`bot-template-memory:${key}`)?.props.value)).toEqual([false, false]);
    expect(screen.getTextContent()).toContain('Check every link twice');
    expect(screen.getTextContent()).not.toContain('Rename this file');
    await screen.pressByTestIdAsync('bot-template-memory-source:rule-2');
    expect(router.value?.spies.push.mock.lastCall?.[0]).toBe(`/session/${SESSION_ID}/message/server%3Alinks?serverId=${serverId}`);
});

it('says when the work could not be read and reads it again, or that there is nothing yet', async () => {
    computer.answer.mockResolvedValueOnce({ ok: false, errorCode: 'execution_run_state_unavailable', error: 'execution_run_state_unavailable' })
        .mockResolvedValueOnce({ ok: true, result: { kind: 'session_sources', items: [] } });
    const { screen, settled, offered, asViewer, readSetupKinds, openSetup } = await openSaveAsWorkflow();
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture-sources-failed')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-pattern-capture-sources-retry');
    await settled(() => expect(screen.findByTestId('discussion-pattern-capture-empty')).not.toBeNull());
    expect(screen.findByTestId('discussion-pattern-capture-review')?.props.disabled).toBe(true);
    // Somebody who can only read the Session did none of its work.
    await asViewer();
    expect(offered()).toBe(false);
    expect(readSetupKinds()).toEqual([]);
    expect(openSetup('workflow')).toBe(false);
});

it.each([
    { status: 200, line: { text: 'workflows.start.capture.subtitle(title=Release 3.0)', link: true } },
    { status: 403, line: { text: 'workflows.run.origin.fromSession', link: false } },
    { status: 404, line: null },
])('says where a workflow came from, and leads there only for a person who can open that Session ($status)', async ({ status, line }) => {
    const { useWorkflowOriginFact } = await import('@/components/workflows/editor/useWorkflowOriginFact');
    const session = createSessionFixture({ id: SESSION_ID, serverId, active: false, archivedAt: 1, encryptionMode: 'plain', access: createSessionAccessFixture(),
        metadata: { path: '/work/app', host: 'devbox', machineId: 'devbox', summary: { text: 'Release 3.0', updatedAt: 1 } } });
    home.answer(serverId, `/v2/sessions/${SESSION_ID}`, status === 200 ? { body: createPlainSessionByIdResponseFixture(session) }
        : { status, body: { error: status === 404 ? 'Session not found' : 'forbidden' } });
    const draft = { blocks: [], sessionCaptureProvenance: { session: { serverId, sessionId: SESSION_ID }, items: [] } } as unknown as WorkflowEditorDraft;
    const store = { get: () => draft, subscribe: () => () => {} };
    const hook = await renderHook(() => useWorkflowOriginFact(store, serverId));
    // Until the Session is read, a bar keeps the line's place.
    await vi.waitFor(async () => {
        await act(async () => {});
        const fact = hook.getCurrent()?.[0];
        expect(fact ? { text: fact.text, link: fact.onPress !== undefined, pending: fact.pending === true } : null).toEqual(line && { ...line, pending: false });
    }, 10_000);
});
