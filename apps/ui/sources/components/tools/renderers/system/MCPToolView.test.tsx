import React from 'react';
import { act } from 'react-test-renderer';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { buildToolCallMessageRouteId } from '@happier-dev/session-core/messages';
import { projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { describe, expect, it, vi } from 'vitest';
import type { ToolCall } from "@happier-dev/session-core/messages";
import { createSessionFixture, flattenTestStyle, invokeTestInstanceHandler, makeToolCall, makeToolViewProps, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { TranscriptFindProvider } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { createTranscriptFindRowStore } from '@/components/sessions/transcript/find/transcriptFindRowStore';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: ({ code }: any) => React.createElement('Text', null, code),
}));

// Load the real renderer during collection; cold module transforms are setup, not an interaction timeout.
// The app entry initializes Sync before any theme result reads its Account-scoped Redo owner.
await initializeRealAppRuntimeForTests();
const { ToolView } = await import('../../shell/views/ToolView');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
const { storage } = await import('@/sync/domains/state/storage');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { ThemeActionResult } = await import('./ThemeActionResult');
const { ThemeActionResultView } = await import('./ThemeActionResultView');
const { t } = await import('@/text');
const { resolveToolInlineErrorDisplay } = await import('../../shell/presentation/resolveToolInlineErrorDisplay');

describe('MCPToolView', () => {
    it.each(['single', 'first option', 'last option'])('shows a CSS approval receipt in the theme card (%s)', async placement => {
        const grouped = placement !== 'single';
        const cssFirst = placement === 'first option';
        const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
        const { createActionAutomationHttpPortV1 } = await import('@happier-dev/protocol/actions/executor/actionAutomationAdmission');
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { buildProtectedSessionInputTextRecordV1, SESSION_MESSAGE_PROVENANCE_META_KEY, settleSessionInputRequestV1,
            settleSessionMessageProvenanceV1, withSessionInputAuthorityV1 } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
        const { normalizeRawMessage } = await import('@happier-dev/session-core/raw');
        const { THEME_ACTION_IDS } = await import('@happier-dev/protocol/actions/themeActionFamily');
        const { parseThemeProfileDocument } = await import('@happier-dev/protocol/account/settings/themeProfiles');
        const { createThemeActionHarness, themeActionDocument } = await import('@/dev/testkit/harness/themeActionHarness');
        const { createThemeActionExecute } = await import('@/sync/ops/actions/themeActionDeps');
        const { prepareThemeProfileCss } = await import('@/theme/css/prepareThemeCss');
        const { getThemeTryOnOwner } = await import('@/theme/profiles/themeTryOnRuntime');
        const serverId = 'theme-approval-home';
        const accountId = 'theme-approval-account';
        const session = createSessionFixture({ id: 'theme-approval-session', serverId });
        const artifactId = 'theme-css-approval';
        const owner = getThemeTryOnOwner();
        const priorState = storage.getState();
        const actionId = THEME_ACTION_IDS.tryOn;
        const parsed = parseThemeProfileDocument({ ...themeActionDocument('Approved').raw,
            css: '.dark [data-surface="composer"][data-part="root"] { border-radius: 23px; }' });
        if (!parsed.ok) throw new Error(parsed.error);
        const fixtures = createThemeActionHarness();
        let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
        let receipt: NormalizedMessage | null = null;
        const executor = createActionExecutor({
            actionAutomations: createActionAutomationHttpPortV1({ accountId, request: async () => ({ v: 1, rows: [] }) }),
            approvalsCreate: async ({ request }) => {
                approval = ApprovalRequestV2Schema.parse(request);
                return { artifactId };
            },
            approvalsGet: async () => approval ?? null,
            approvalsUpdate: async ({ request }) => {
                approval = ApprovalRequestV2Schema.parse(request);
                return { ok: true };
            },
            isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverId === serverId && origin.accountId === accountId,
            themeAction: createThemeActionExecute({
                withLibrary: operation => operation(fixtures.library), readSelection: () => fixtures.selection, clientId: () => '',
                runtime: { preview: owner, coverage: document => prepareThemeProfileCss(document.profile).coverage,
                    detailedCoverage: document => prepareThemeProfileCss(document.profile).detailedCoverage },
            }),
            sessionSendMessage: async ({ sessionId, localId, message, inputAdmission }) => {
                expect(sessionId).toBe(session.id);
                if (!localId || !inputAdmission) throw new Error('Missing host publication identity');
                const pending = buildProtectedSessionInputTextRecordV1({ text: message, admission: inputAdmission });
                const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' };
                const authority = settleSessionInputRequestV1({ request: inputAdmission.request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
                const provenance = settleSessionMessageProvenanceV1({ request: inputAdmission.request,
                    requestedProvenance: inputAdmission.provenance, inputAdmissionReceipt });
                receipt = normalizeRawMessage('settled-receipt', localId, 10, { ...pending,
                    meta: { ...withSessionInputAuthorityV1(pending.meta, authority), [SESSION_MESSAGE_PROVENANCE_META_KEY]: provenance },
                }, { seq: 10 });
                return { status: 'accepted', localId };
            },
        });
        const home = { serverId, serverIdentityId: serverId, runtimeAccountId: accountId };
        const agent = { ...home, surface: 'agent', authority: 'account_automation',
            actionCaller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
            defaultSessionId: session.id, defaultSessionMachineId: 'machine',
            sessionInputSource: { sourceSessionId: session.id, sourceTurnId: 'turn', via: 'action' },
            callerPermissionMode: 'default',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        } as const;
        const input = { document: parsed.document, mode: 'dark', origin: { kind: 'agent' },
            ...(grouped ? { group: 'choices' } : {}) } as const;
        const toolMessages = (id: string, seq: number, args: unknown, result: unknown): NormalizedMessage[] => [
            { id: `call-${id}`, seq, createdAt: seq, isSidechain: false, localId: null, role: 'agent', content: [{
                type: 'tool-call', id, name: 'mcp__happier__action_execute',
                input: { _happier: { canonicalToolName: 'mcp__happier__action_execute' }, actionId, input: args },
                description: null, uuid: `call-${id}`, parentUUID: null,
            }] },
            { id: `result-${id}`, seq: seq + 1, createdAt: seq + 1, isSidechain: false, localId: null, role: 'agent', content: [{
                type: 'tool-result', tool_use_id: id, content: result, is_error: false, uuid: `result-${id}`, parentUUID: null,
            }] },
        ];
        const displaySettings = { ...settingsDefaults, toolViewExpandedDetailLevelDefault: 'summary', toolViewTapAction: 'expand' } as const;
        function Rows() {
            const source = useSessionTranscriptSource();
            const ids = source.useMessageIdsOldestFirst();
            const messages = source.useMessagesById();
            return ids.map(id => {
                const message = messages[id];
                return message?.kind === 'tool-call' ? <ToolView key={id} tool={message.tool} metadata={null} messages={message.children}
                    sessionId={session.id} serverId={serverId}
                    messageId={buildToolCallMessageRouteId({ toolId: message.tool.id, fallbackMessageId: id }) ?? undefined}
                    displaySettings={displaySettings} /> : null;
            });
        }
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        try {
            storage.setState({ settingsScope: { serverId, accountId } });
            const pending = await executor.execute(actionId, input, { ...agent, actionRequestId: 'css-tool' });
            expect(pending).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId, actionId } });
            expect(owner.read()).toBeNull();
            const sibling = { ...input, document: themeActionDocument('Other') };
            const direct = grouped ? await executor.execute(actionId, sibling, { ...agent, actionRequestId: 'direct-tool' }) : null;
            if (direct) expect(direct).toMatchObject({ ok: true, result: { previewRef: expect.any(String) } });
            storage.getState().applySessions([session]);
            storage.getState().applyMessages(session.id, [
                ...(direct ? toolMessages('direct-tool', cssFirst ? 3 : 1, sibling, direct) : []),
                ...toolMessages('css-tool', cssFirst ? 1 : 3, input, pending),
            ]);
            storage.getState().applyMessagesLoaded(session.id);
            screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
                <React.Profiler id="settled-theme-card" onRender={() => {
                    if (readRoot) counter.onCommitRoot(readRoot());
                }}><Rows /></React.Profiler>
            </AppSessionTranscriptSourceProvider>);
            readRoot = readTestRendererRoot(screen.tree.root);
            const rows = screen.findAllByType(ToolView);
            expect(rows).toHaveLength(grouped ? 2 : 1);
            for (const row of rows) await pressTestInstanceAsync(row.findAll(node =>
                node.props.testID === 'tool-view-header-primary' && typeof node.props.onPress === 'function')[0]);
            expect(screen.findAllHostsByTestId('theme-action-result')).toHaveLength(grouped ? 1 : 0);
            await act(async () => {
                const approved = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
                    { ...home, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
                expect(approved).toMatchObject({ ok: true, result: { status: 'executed' } });
                if (!receipt) throw new Error('Publisher did not deliver a transcript receipt');
                storage.getState().applyMessages(session.id, [receipt]);
            });
            const cardCount = (row: typeof rows[number]) => row.findAll(node => typeof node.type === 'string'
                && node.props.testID === 'theme-action-result').length;
            expect(rows.map(cardCount)).toEqual(grouped ? [0, 1] : [1]);
            await vi.waitFor(() => {
                expect(screen!.findByTestId('theme-action-result:keep')).not.toBeNull();
                const comparison = screen!.findByTestId('theme-action-result:comparison');
                expect(comparison?.findAll(node => typeof node.type === 'string'
                    && flattenTestStyle(node.props.style).borderTopLeftRadius === 23)).toHaveLength(1);
            });
            expect(owner.read()?.document?.profile.name).toBe('Approved');
            counter.start();
            await act(async () => {
                storage.getState().applyMessages(session.id, [{
                    id: 'unrelated', seq: 12, createdAt: 12, isSidechain: false, localId: null, role: 'user',
                    content: { type: 'text', text: 'Unrelated arrival' },
                }]);
            });
            const unrelated = counter.read();
            expect(unrelated.rendersFor(ThemeActionResult)).toBe(0);
            expect(unrelated.rendersFor(ThemeActionResultView)).toBe(0);
            if (grouped) {
                await act(async () => {
                    for (const group of screen!.tree.findAll(node => typeof node.type === 'string'
                        && node.props.role === 'radiogroup' && typeof node.props.onLayout === 'function')) {
                        group.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 960, height: 600 } } });
                    }
                });
                expect(screen.findByTestId('theme-action-result:option:css-tool')).not.toBeNull();
                expect(screen.findByTestId('theme-action-result:option:direct-tool:try')).not.toBeNull();
            } else {
                await act(async () => { owner.revert(owner.read()!.previewRef); });
                expect(screen.findByTestId('theme-action-result:retry')).not.toBeNull();
            }
        } finally {
            counter.stop();
            await screen?.unmount();
            const preview = owner.read();
            if (preview) owner.revert(preview.previewRef);
            storage.setState(priorState, true);
        }
    });

    it('keeps picker results on the dispatched theme when the card keeps another proposal', async () => {
        const { THEME_ACTION_IDS, ThemeActionOutputSchemas } = await import('@happier-dev/protocol/actions/themeActionFamily');
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { ThemeDevicePickerPopover } = await import('@/components/settings/appearance/themeProfiles/ThemeDevicePickerPopover');
        const { ThemeDevicePickerView } = await import('@/components/settings/appearance/themeProfiles/ThemeDevicePickerView');
        const { MCPToolView } = await import('./MCPToolView');
        const { createToolCallMessageFixture } = await import('@/dev/testkit/fixtures/transcriptFixtures');
        const frontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createFrontDoorActionExecute } = frontDoor;
        // An assertion function needs a written type at its call.
        const requireActionSuccess: typeof frontDoor.requireActionSuccess = frontDoor.requireActionSuccess;
        const { themeActionDocument } = await import('@/dev/testkit/harness/themeActionHarness');
        const { getThemeTryOnOwner } = await import('@/theme/profiles/themeTryOnRuntime');
        const homes = createHomeGovernanceHarness();
        const serverUrl = 'https://theme-device-retry.test';
        const accountId = 'theme-device-retry';
        const serverIdentityId = 'srv_theme-device-retry';
        const previous = storage.getState();
        const serverId = await homes.addHome({ name: 'Theme Home', serverUrl, serverIdentityId, accountId, currentAccount: true });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId,
            credentials: { token: homes.findByServerUrl(serverUrl)!.token! },
            request: (input, init) => homes.request(input, init) });
        installHomeGovernanceBoundaries(homes);
        const scope = { serverId, accountId };
        storage.getState().applySettingsForScope(scope, storage.getState().settings, 1);
        storage.getState().activateProfileScope(scope);
        await publishMachineInventoryForTest(scope, [createMachineFixture({
            id: 'theme-carrier', active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
            access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        })]);

        const targets: { id: string; input: unknown }[] = [];
        let phoneConnected = false;
        const socketId = vi.spyOn(apiSocket, 'getSocketId').mockReturnValue('here');
        const dispatch = vi.spyOn(apiSocket, 'callClientAction').mockImplementation(async ({ request, answeringClient }) => {
            if (request.actionId === THEME_ACTION_IDS.list) return {
                result: { v: 1, execution: { ok: true, result: { themes: [] } } },
                answeringClients: [{ id: 'laptop', deviceLabel: 'Laptop' }, { id: 'phone', deviceLabel: 'Phone' }],
            };
            const id = answeringClient?.clientId;
            if (request.actionId !== THEME_ACTION_IDS.apply || !id) throw new Error('Expected a targeted theme apply');
            targets.push({ id, input: request.input });
            if (id === 'phone' && !phoneConnected) return { result: { v: 1, execution: {
                ok: false, errorCode: 'client_not_connected', error: 'client_not_connected',
            } } };
            return { result: { v: 1, execution: { ok: true, result: ThemeActionOutputSchemas[THEME_ACTION_IDS.apply].parse({
                applied: { clientId: id, mode: 'dark' }, undoHandle: 'remote',
            }) } } };
        });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const execute = createFrontDoorActionExecute();
            const propose = async (id: string) => {
                const input = { document: themeActionDocument(id), mode: 'dark', origin: { kind: 'agent' }, group: 'choices', clientId: 'here' };
                const result = await execute(THEME_ACTION_IDS.tryOn, input, { surface: 'ui', authority: 'present_user',
                    actionCaller: { kind: 'host' }, ...scope });
                requireActionSuccess(result);
                return createToolCallMessageFixture({ id, tool: makeToolCall({ id, name: 'mcp__happier__action_execute',
                    state: 'completed', input: { actionId: THEME_ACTION_IDS.tryOn, input }, result }) });
            };
            const first = await propose('Ink');
            const second = await propose('Pine');
            const find = createTranscriptFindRowStore();
            screen = await renderScreen(<TranscriptFindProvider store={find}>
                <MCPToolView {...makeToolViewProps(second.tool, {
                    detailLevel: 'summary', messageId: second.id, messages: [first, second],
                })} />
            </TranscriptFindProvider>);
            const picker = () => screen!.findAllByType(ThemeDevicePickerView)[0];
            const card = () => screen!.findAllByType(ThemeActionResultView)[0]?.props;
            const summary = () => card()?.distribution;
            const selection = () => storage.getState().localSettings.themeProfileSelection?.dark;
            const keep = async (name: string) => {
                await act(async () => card()!.onTryOption(name));
                await vi.waitFor(() => expect(card()).toMatchObject({ theme: { name }, phase: { kind: 'trying' }, busy: null }));
                await screen!.pressByTestIdAsync('theme-action-result:keep');
                await vi.waitFor(() => expect(card()).toMatchObject({ theme: { name }, phase: { kind: 'kept' }, busy: null }));
            };
            await keep('Ink');
            const reopenFromFind = async () => {
                await act(async () => find.publish(new Map([[second.id, {
                    blocks: [{ id: 'tool-output', sourceRanges: [{ start: 0, end: 4, current: true }] }],
                }]])));
                expect(screen!.findByTestId('theme-action-result')).toBeNull();
                await act(async () => find.clear());
            };
            await reopenFromFind();
            expect(card()).toMatchObject({ phase: { kind: 'kept' }, theme: { name: 'Ink' } });
            await screen.pressByTestIdAsync('theme-action-result:undo');
            await vi.waitFor(() => expect(card()).toMatchObject({ phase: { kind: 'undone' }, busy: null }));
            expect(selection()).toBeNull();
            await reopenFromFind();
            expect(card()).toMatchObject({ phase: { kind: 'undone' }, theme: { name: 'Ink' } });
            await screen.pressByTestIdAsync('theme-action-result:redo');
            await vi.waitFor(() => expect(card()).toMatchObject({ phase: { kind: 'kept' }, theme: { name: 'Ink' }, busy: null }));
            expect(selection()).toMatchObject({ kind: 'artifact' });
            await reopenFromFind();
            expect(card()).toMatchObject({ phase: { kind: 'kept' }, theme: { name: 'Ink' } });

            const ink = selection();
            expect(ink).toMatchObject({ kind: 'artifact' });
            expect(dispatch).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('theme-action-result:devices');
            await vi.waitFor(() => expect(picker()?.props.state).toBe('ready'));
            await act(async () => invokeTestInstanceHandler(picker(), 'onUse'));
            await vi.waitFor(() => expect(summary()).toEqual({
                applied: ['Laptop'], failed: [{ label: 'Phone', reason: 'disconnected' }],
            }));
            await act(async () => screen!.findAllByType(ThemeDevicePickerPopover)[0].props.onDismiss());
            expect(picker()).toBeUndefined();

            phoneConnected = true;
            await screen.pressByTestIdAsync('theme-action-result:devices');
            await vi.waitFor(() => expect(picker()?.props.state).toBe('ready'));
            const rows: React.ComponentProps<typeof ThemeDevicePickerView>['rows'] = picker()!.props.rows;
            const laptopOnReopen = rows.find(row => row.id === 'laptop');
            // Retry only the phone even if the picker lets the laptop be selected again.
            if (laptopOnReopen?.checked && laptopOnReopen.outcome !== 'applied') {
                await act(async () => invokeTestInstanceHandler(picker(), 'onToggle', 'laptop'));
            }
            await act(async () => invokeTestInstanceHandler(picker(), 'onUse'));
            await vi.waitFor(() => expect(summary()).toEqual({ applied: ['Laptop', 'Phone'], failed: [] }));
            expect(targets).toMatchObject(['laptop', 'phone', 'phone'].map(id => ({
                id, input: { ref: ink, mode: 'dark' },
            })));
            expect(laptopOnReopen?.outcome).toBe('applied');
            await act(async () => screen!.findAllByType(ThemeDevicePickerPopover)[0].props.onDismiss());
            expect(screen.findByTestId('theme-action-result:failed-devices')).toBeNull();
            expect(screen.getTextContent()).toContain('Laptop');
            expect(screen.getTextContent()).toContain('Phone');

            await keep('Pine');
            const pine = selection();
            expect(pine).toMatchObject({ kind: 'artifact' });
            expect(pine).not.toEqual(ink);
            expect(screen.findByTestId('theme-action-result:distribution')).toBeNull();

            await screen.pressByTestIdAsync('theme-action-result:devices');
            await vi.waitFor(() => expect(picker()?.props.state).toBe('ready'));
            const laptop = picker()!.props.rows.find((row: React.ComponentProps<typeof ThemeDevicePickerView>['rows'][number]) => row.id === 'laptop');
            if (laptop?.checked) await act(async () => invokeTestInstanceHandler(picker(), 'onToggle', 'laptop'));
            await act(async () => invokeTestInstanceHandler(picker(), 'onUse'));
            await vi.waitFor(() => expect(summary()).toEqual({ applied: ['Phone'], failed: [] }));
            expect(targets.slice(3)).toMatchObject([{ id: 'phone', input: { ref: pine, mode: 'dark' } }]);
        } finally {
            await screen?.unmount();
            const owner = getThemeTryOnOwner();
            const preview = owner.read();
            if (preview) owner.revert(preview.previewRef);
            socketId.mockRestore();
            dispatch.mockRestore();
            await connection.dispose();
            await homes.reset();
            storage.setState(previous, true);
        }
    });

    it('hosts four streamed theme proposals on the final tool and skips unrelated arrivals', async () => {
        const { THEME_ACTION_IDS } = await import('@happier-dev/protocol/actions/themeActionFamily');
        const { themeActionDocument } = await import('@/dev/testkit/harness/themeActionHarness');
        const { prepareThemeProfileCss } = await import('@/theme/css/prepareThemeCss');
        const serverId = 'theme-transcript-home';
        const session = createSessionFixture({ id: 'theme-transcript-group', serverId });
        const previous = storage.getState();
        const common = (id: string, seq: number) => ({ id, seq, createdAt: seq, isSidechain: false, localId: null });
        const candidate = (id: string, seq: number): NormalizedMessage[] => {
            const document = themeActionDocument(id);
            const input = { document, mode: 'dark', origin: { kind: 'agent' }, group: 'choices' };
            const output = { previewRef: id, coverage: prepareThemeProfileCss(document.profile).coverage, compatibility: document.compatibility };
            return [
                { ...common(`call-${id}`, seq), role: 'agent', content: [{
                    type: 'tool-call', id, name: 'mcp__happier__action_execute',
                    input: { _happier: { canonicalToolName: 'mcp__happier__action_execute' }, actionId: THEME_ACTION_IDS.tryOn, input },
                    description: null, uuid: `call-${id}`, parentUUID: null,
                }] },
                { ...common(`result-${id}`, seq + 1), role: 'agent', content: [{
                    type: 'tool-result', tool_use_id: id, content: { ok: true, result: output }, is_error: false,
                    uuid: `result-${id}`, parentUUID: null,
                }] },
            ];
        };
        // Mirrors the captured call/result pairs and the thinking row between the first two calls.
        const thinking: NormalizedMessage = { ...common('thinking', 80), role: 'agent', content: [
            { type: 'thinking', thinking: 'Considering a second option', uuid: 'thinking', parentUUID: null },
        ] };
        storage.getState().applySessions([session]);
        storage.getState().applyMessages(session.id, [
            ...candidate('Ink', 60), thinking, ...candidate('Pine', 90), ...candidate('Plum', 110), ...candidate('Geometry', 130),
        ]);
        storage.getState().applyMessagesLoaded(session.id);

        const displaySettings = { ...settingsDefaults, toolViewExpandedDetailLevelDefault: 'summary', toolViewTapAction: 'expand' } as const;
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        function TranscriptRows() {
            const source = useSessionTranscriptSource();
            const ids = source.useMessageIdsOldestFirst();
            const byId = source.useMessagesById();
            return ids.map(id => {
                const message = byId[id];
                if (message?.kind === 'user-text') return <React.Fragment key={id}>{message.text}</React.Fragment>;
                if (message?.kind !== 'tool-call') return null;
                return <ToolView key={id} tool={message.tool} metadata={null} messages={message.children}
                    sessionId={session.id} serverId={serverId} messageId={buildToolCallMessageRouteId({ toolId: message.tool.id, fallbackMessageId: id }) ?? undefined}
                    displaySettings={displaySettings} />;
            });
        }
        const screen = await renderScreen(
            <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
                <React.Profiler id="theme-card-arrival" onRender={() => {
                    if (readRoot) counter.onCommitRoot(readRoot());
                }}><TranscriptRows /></React.Profiler>
            </AppSessionTranscriptSourceProvider>,
        );
        readRoot = readTestRendererRoot(screen.tree.root);
        const cardHosts = () => screen.findAllHostsByTestId('theme-action-result');
        const optionCount = () => screen.tree.findAll(node => typeof node.type === 'string'
            && typeof node.props.testID === 'string'
            && /^theme-action-result:option:[^:]+$/.test(node.props.testID)).length;
        const countRenders = () => {
            const result = counter.read();
            return { view: result.rendersFor(ThemeActionResultView), model: result.rendersFor(ThemeActionResult),
                mounts: result.mounts.get('ThemeActionResultView') ?? 0 };
        };
        try {
            const rows = screen.findAllByType(ToolView);
            expect(rows).toHaveLength(4);
            for (const row of rows) {
                await pressTestInstanceAsync(row.findAll(node => node.props.testID === 'tool-view-header-primary'
                    && typeof node.props.onPress === 'function')[0]);
            }
            expect(cardHosts()).toHaveLength(1);
            await act(async () => {
                for (const group of screen.tree.findAll(node => typeof node.type === 'string'
                    && node.props.role === 'radiogroup' && typeof node.props.onLayout === 'function')) {
                    group.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 960, height: 600 } } });
                }
            });
            expect(optionCount()).toBe(4);
            expect(rows.map(row => row.findAll(node => typeof node.type === 'string'
                && node.props.testID === 'theme-action-result').length)).toEqual([0, 0, 0, 1]);

            counter.start();
            await act(async () => {
                storage.getState().applyMessages(session.id, [{
                    ...common('unrelated', 150), role: 'user', content: { type: 'text', text: 'Unrelated arrival' },
                }]);
            });
            expect(screen.getTextContent()).toContain('Unrelated arrival');
            const unrelatedRenders = countRenders();

            counter.start();
            await act(async () => {
                storage.getState().applyMessages(session.id, candidate('Linen', 120));
            });
            expect(cardHosts()).toHaveLength(1);
            expect(optionCount()).toBe(5);
            const candidateRenders = countRenders();
            console.info('theme-transcript-card-renders', { unrelatedRenders, candidateRenders });
            expect(unrelatedRenders).toEqual({ view: 0, model: 0, mounts: 0 });
            expect(candidateRenders).toEqual({ view: 1, model: 1, mounts: 0 });
        } finally {
            counter.stop();
            await screen.unmount();
            storage.setState(previous, true);
        }
    });
    it('previews canonical MCP content and historical text aliases equally', async () => {
        for (const result of [
            { content: [{ type: 'text', text: 'Kept result body' }] },
            { content: 'Kept result body' },
            { stdout: 'Kept result body' },
            { text: 'Kept result body' },
        ]) {
            const tool = makeToolCall({ name: 'mcp__example__read', state: 'completed', result });
            expect((await renderView(tool, 'summary')).getTextContent()).toContain('Kept result body');
        }
    });
    it('indexes its decoded preview and exact full JSON, and reveals a preview match beyond the summary clamp', async () => {
        const { MCPToolView, projectMCPDisplayText } = await import('./MCPToolView');
        const text = 'x'.repeat(850) + 'needle\nnext line';
        const tool = makeMcpTool({ result: { text, nested: { value: 'visible in full JSON' } } });
        const blocks = projectMCPDisplayText(tool);
        expect(blocks.find((block) => block.id === 'tool-output-preview')?.text).toBe(text);
        expect(blocks.find((block) => block.id === 'tool-output')?.text).toBe(JSON.stringify(tool.result, null, 2));
        const store = createTranscriptFindRowStore();
        store.publish(new Map([['find-mcp', { blocks: [{ id: 'tool-output-preview', sourceRanges: [{ start: 850, end: 856, current: true }] }], reveal: { blockId: 'tool-output-preview', requestId: 1 } }]]));
        const screen = await renderScreen(<TranscriptFindProvider store={store}><MCPToolView {...makeToolViewProps(tool, { detailLevel: 'summary', messageId: 'find-mcp' })} /></TranscriptFindProvider>);
        expect(screen.getTextContent()).toContain(text);
    });
    function makeMcpTool(overrides: Partial<ToolCall> = {}): ToolCall {
        return makeToolCall({
            name: 'mcp__linear__create_issue',
            state: 'completed',
            input: { title: 'Bug: MCP tool rendering summary' },
            result: { text: 'Created issue LIN-42' },
            ...overrides,
        });
    }

    async function renderView(tool: ToolCall, detailLevel?: 'title' | 'summary' | 'full', extra: Parameters<typeof makeToolViewProps>[1] = {}) {
        const { MCPToolView } = await import('./MCPToolView');
        return renderScreen(React.createElement(
            MCPToolView,
            makeToolViewProps(tool, { ...(detailLevel ? { detailLevel } : {}), ...extra }),
        ));
    }

    it('renders only the call outcome in summary mode: the row header owns the title and line', async () => {
        const tool = makeMcpTool({
            input: {
                title: 'Bug: MCP tool rendering summary',
                _mcp: { display: { subtitle: 'Bug: MCP tool rendering summary' } },
            },
        });
        const screen = await renderView(tool, 'summary');
        const rendered = screen.getTextContent();

        expect(rendered).not.toContain('Bug: MCP tool rendering summary');
        expect(rendered).toContain('Created issue LIN-42');
    });

    it('omits non-string output previews in summary mode and renders nothing when there is no outcome', async () => {
        const tool = makeMcpTool({
            input: { path: '/repo/src/file.ts' },
            result: { output: { status: 'ok' } },
        });
        const screen = await renderView(tool, 'summary');
        expect(screen.getTextContent().replace(/\s+/g, ' ')).not.toContain('ok');
        expect(screen.findAllByType('Text' as any)).toHaveLength(0);
    });

    it('keeps a refused Action call\'s typed code in the summary body without repeating the row line', async () => {
        const text = JSON.stringify({ errorCode: 'unsupported_action', error: 'unsupported_action:session.stop', details: { cause: 'target_outside_led_subtree' } });
        const tool = makeToolCall({
            name: 'mcp__happier__action_execute',
            state: 'completed',
            input: { actionId: 'session.stop', input: {} },
            result: { content: [{ type: 'text', text }], structuredContent: null, text, _mcp: { serverId: 'happier', toolId: 'action_execute' } },
        });
        const rendered = (await renderView(tool, 'summary')).getTextContent();

        // The header already says the cause in words; the body keeps the typed code under Technical details.
        expect(rendered).not.toContain(t('toolView.actionOutcome.refusedReason'));
        expect(rendered).toContain(t('approvals.technicalDetails'));
        expect(rendered).not.toContain('Stop a running session');
    });

    it('says a failed Action call in one sentence, with its code under Technical details and no raw payload', async () => {
        const text = JSON.stringify({ ok: false, errorCode: 'workspace_destination_unavailable', error: 'workspace_destination_unavailable' });
        const tool = makeToolCall({
            name: 'mcp__happier__action_execute',
            state: 'error',
            input: { actionId: 'workspace.tabs.open', input: {} },
            result: { content: [{ type: 'text', text }], structuredContent: null, text, isError: true, _mcp: { serverId: 'happier', toolId: 'action_execute' } },
        });
        const screen = await renderView(tool, 'summary');
        const rendered = screen.getTextContent();

        expect(rendered).toContain(t('toolView.actionOutcome.failedReason'));
        expect(rendered).toContain(t('approvals.technicalDetails'));
        expect(rendered).not.toContain('{');
        expect(resolveToolInlineErrorDisplay({ tool, normalizedToolName: tool.name, metadata: null }).append).toBeNull();
    });

    it('shows a Session scope refusal without saying the Action failed', async () => {
        const text = JSON.stringify({ ok: false, errorCode: 'action_scope_restricted', error: 'action_scope_restricted' });
        const tool = makeToolCall({
            name: 'mcp__happier__action_execute',
            state: 'error',
            input: { actionId: 'action.invoke', input: {} },
            result: { content: [{ type: 'text', text }], structuredContent: null, text, isError: true, _mcp: { serverId: 'happier', toolId: 'action_execute' } },
        });
        const rendered = (await renderView(tool, 'summary')).getTextContent();
        expect(rendered).toContain(t('toolView.actionOutcome.refusedReason'));
        expect(rendered).not.toContain(t('toolView.actionOutcome.failedReason'));
        expect(rendered).toContain(t('approvals.technicalDetails'));
    });

    it('says why a Session could not start when the failure names the cause', async () => {
        const message = 'This Agent can’t be limited to reading files. Choose another Agent.';
        const text = JSON.stringify(projectSessionSpawnNewRefusalFailureV1({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: 'role_policy_unenforceable', message, failureCause: { retryable: false, phase: 'client_start',
                failureReason: 'unclassified_provider_error', actionCause: { phase: 'session.launch.client_start', errorClass: 'Error', errorCode: null, httpStatus: null } } } }));
        const tool = makeToolCall({
            name: 'mcp__happier__action_execute',
            state: 'error',
            input: { actionId: 'session.spawn_new', input: {} },
            result: { content: [{ type: 'text', text }], structuredContent: null, text, isError: true, _mcp: { serverId: 'happier', toolId: 'action_execute' } },
        });
        const rendered = (await renderView(tool, 'summary')).getTextContent();
        const { resolveToolActionFailure } = await import('../../shell/presentation/resolveToolActionFailure');
        expect(resolveToolActionFailure(tool)?.summary).toBe(t('errors.rolePolicyUnenforceable'));
        expect(rendered).not.toContain(t('errors.rolePolicyUnenforceable'));
        expect(rendered).toContain(t('approvals.technicalDetails'));
        expect(rendered).not.toContain(t('toolView.actionOutcome.failedReason'));
    });

    function makeSectionMoveTool(folderId: string | null) {
        const result = { ok: true, result: { results: [{ ok: true, sessionId: 'session_1', folderId, previousFolderId: 'launch' }] } };
        const text = JSON.stringify(result);
        return makeToolCall({
            name: 'mcp__happier__action_execute',
            state: 'completed',
            input: { actionId: 'session.folder.set', input: { sessionIds: ['session_1'], folderId } },
            result: { content: [{ type: 'text', text }], structuredContent: null, text, _mcp: { serverId: 'happier', toolId: 'action_execute' } },
        });
    }

    it('says an acknowledged section move in words instead of its JSON (lab clsections:agent)', async () => {
        const rendered = (await renderView(makeSectionMoveTool(null), 'summary', { sessionId: 'session_1' })).getTextContent();
        expect(rendered).toContain('Moved this session back to its project');
        expect(rendered).not.toContain('previousFolderId');
    });

    it('names the moved Session when the transcript belongs to another one, and hides that name while sharing', async () => {
        const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        const prior = storage.getState();
        const serverId = 'home-a';
        const moved = createSessionFixture({ id: 'session_1', serverId,
            metadata: { ...createSessionFixture().metadata!, name: 'Release week' } });
        storage.setState({ sessions: { [moved.id]: moved },
            settings: { ...prior.settings, sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } },
            sessionOrganizationTagAssignmentsBySessionKey: {
                [buildSessionOrganizationSessionKey(serverId, moved.id)]: { sessionId: moved.id, tagIds: ['private'] },
            } });
        try {
            const other = { sessionId: 'session_2', serverId };
            const back = await renderView(makeSectionMoveTool(null), 'summary', other);
            expect(back.getTextContent()).toContain('Moved “Release week” back to its project');
            const into = await renderView(makeSectionMoveTool('gone'), 'summary', other);
            expect(into.getTextContent()).toContain(`Moved “Release week” to ${t('common.unavailable')}`);
            await act(async () => setScreenSharingPrivacyActive(true));
            expect(back.getTextContent()).toContain(`Moved “${t('message.provenanceSession')}” back to its project`);
            expect(back.getTextContent()).not.toContain('Release week');
        } finally {
            setScreenSharingPrivacyActive(false);
            storage.setState(prior, true);
        }
    });

    it('exports subtitle precedence for subtitle, title, path, and query', async () => {
        const { formatMCPSubtitle } = await import('./MCPToolView');

        expect(formatMCPSubtitle({ _mcp: { display: { subtitle: '  subtitle  ' } }, title: 'Title' })).toBe('subtitle');
        expect(formatMCPSubtitle({ title: '  Hello title  ' })).toBe('Hello title');
        expect(formatMCPSubtitle({ path: '/tmp/a.ts', query: 'x' })).toBe('/tmp/a.ts');
        expect(formatMCPSubtitle({ query: 'find me' })).toBe('find me');
    });

    it('renders input + output blocks in full mode', async () => {
        const screen = await renderView(makeMcpTool(), 'full');
        const rendered = screen.getTextContent();

        expect(rendered).toContain('MCP: Linear Create Issue');
        expect(rendered).toContain('Input');
        expect(rendered).toContain('Output');
        expect(rendered).toContain('Created issue LIN-42');
    });

    it('titles a Happier Action call by the Action it runs, through action_execute or its own binding', async () => {
        const { formatMCPTitle } = await import('./MCPToolView');
        const input = { actionId: 'workspace.sync.relationship.terminate', input: { relationshipId: 'relationship_1' } };
        expect(formatMCPTitle('mcp__happier__action_execute', undefined, input)).toBe('Stop workspace sync');
        expect(formatMCPTitle('mcp__happier__workspace_sync_relationship_terminate', undefined, { relationshipId: 'r' }))
            .toBe('Stop workspace sync');
        expect(formatMCPTitle('mcp__happier__action_execute', undefined, { actionId: 'not.an.action' }))
            .toBe('MCP: Happier Action Execute');
        expect(formatMCPTitle('mcp__linear__create_issue', undefined, input)).toBe('MCP: Linear Create Issue');
    });

    it('says what a Happier Action call does, never its raw actionId and input', async () => {
        const { formatMCPToolSubtitle } = await import('./MCPToolView');
        const unarchive = { actionId: 'session.unarchive', input: { sessionId: 'cmvfqvl9c00qomc8of6kuw4lz' } };
        // The CLI's MCP normalizer stores its generic key=value line as every call's display subtitle.
        const recorded = { ...unarchive, _mcp: { serverId: 'happier', toolId: 'action_execute', display: {
            title: 'MCP: happier action execute', subtitle: 'actionId=session.unarchive input={"sessionId":"cmvfqvl9c00qomc8of6kuw4lz"}',
        } } };
        // This Action's summary only repeats its title, so the row has no second line.
        for (const subtitle of [
            formatMCPToolSubtitle('mcp__happier__action_execute', unarchive),
            formatMCPToolSubtitle('mcp__happier__action_execute', recorded),
            formatMCPToolSubtitle('mcp__happier__session_unarchive', unarchive.input),
        ]) expect(subtitle).toBe('');
        const terminate = formatMCPToolSubtitle('mcp__happier__action_execute', {
            actionId: 'workspace.sync.relationship.terminate', input: { relationshipId: 'relationship_1' },
        });
        expect(terminate).not.toBe('');
        expect(terminate).not.toMatch(/actionId|input=|relationship_1|[{}]/);
        // Other MCP servers keep their key=value fallback.
        expect(formatMCPToolSubtitle('mcp__linear__create_issue', unarchive)).toContain('actionId=session.unarchive');
    });

    it('renders nothing in title mode', async () => {
        const screen = await renderView(makeMcpTool(), 'title');
        expect(screen.findAllByType('Text' as any)).toHaveLength(0);
    });
});
