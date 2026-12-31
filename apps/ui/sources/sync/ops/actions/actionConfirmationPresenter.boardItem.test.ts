import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ACCOUNT_SIGN_OUT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/actionExecutor';
import { SessionSystemRecordStoredSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';

import { PROVIDER_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { DEFAULT_PROVIDER_SETTINGS_V1 } from '@happier-dev/protocol/providers/settings/v1';
import { ProviderConnectionsCatalogV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { useSessionBoardItemTabPresentations } = await import('@/components/sessions/board/useSessionBoardItemTitles');
const { createActionConfirmationPresenter } = await import('./actionConfirmationPresenter');
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');

const sessionId = 'board-delete';
const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';

describe('Action confirmations', () => {
    beforeEach(async () => { await homes.reset(); vi.mocked(Modal.confirm).mockClear(); vi.mocked(Modal.show).mockClear(); });
    afterEach(async () => { await homes.reset(); });

    it.each(['press', 'voice'] as const)('keeps German App-authored approval copy for %s', async (surface) => {
        const { prepareApprovalRequest } = await import('@happier-dev/protocol/actions/executor/approvalPreparation');
        const { ApprovalRequestSchema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
        const { PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { projectedActionToDefinition } = await import('@/components/appShell/currentUiContext/contributedActionDefinition');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const { readSpokenApprovalQuestion } = await import('@/voice/context/spokenApprovalQuestion');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const { getPreferredLanguage, setPreferredLanguageFromSettings, preloadTranslationsForSettings } = await import('@/text');
        const serverId = await homes.addHome({ name: 'Workbook', serverUrl: 'https://workbook-review.example.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const pluginId = 'acme.workbook';
        const question = 'Diese Änderung anwenden?';
        const german = { question, field: 'Modus', value: 'Wert setzen', verb: 'Anwenden' };
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, translationsByPluginId: { [pluginId]: {
            pluginId, id: 'translations', contributionKind: 'translations' as const, locales: ['de'], bundles: { de: german },
        } } };
        const action = PluginProjectedActionV2Schema.parse({ id: 'apply', pluginId, occurrenceId: 'workbook-1',
            title: 'Apply change', dangerLevel: 'writesLocal', scopes: ['global'], surfaces: ['ui', 'voice'], execution: { target: 'daemon' },
            secretInputPaths: ['credentials'],
            inputHints: { fields: [{ path: 'privateCount', title: 'Private count', widget: 'secret' }] },
            confirmation: { title: { key: 'question', fallback: 'Apply this change?' }, confirmLabel: { key: 'verb', fallback: 'Apply' },
                inputFields: [
                    { path: 'mode', title: { key: 'field', fallback: 'Mode' }, valueLabels: { set: { key: 'value', fallback: 'Set value' } } },
                    { path: 'credentials.token', title: 'Access token' },
                ] },
        });
        const input = { action: { pluginId, localId: action.id }, input: { mode: 'set', credentials: { token: 'private-token' }, privateCount: 87 } };
        const previous = getPreferredLanguage();
        const abort = new AbortController();
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        try {
            const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
                context: { surface: surface === 'voice' ? 'voice' : 'ui' },
                deps: { listContributedActionDefinitions: () => [projectedActionToDefinition(action, projection)] } });
            if (!prepared || !('preview' in prepared)) throw new Error('Expected the contributed approval preview');
            // Older Apps read these existing plain fields and ignore any keyed companions.
            expect(prepared.preview).toMatchObject({ contributedAction: { title: 'Apply change',
                confirmation: { title: question }, confirmVerb: german.verb,
                fields: [{ path: 'mode', title: german.field, valueLabels: { set: german.value } }],
            } });
            if (surface === 'press') {
                const deciding = createActionConfirmationPresenter(account)({ actionId: 'action.invoke', input,
                    preview: prepared.preview, context: { surface: 'ui', signal: abort.signal } });
                try {
                    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
                    expect(vi.mocked(Modal.show).mock.calls[0]?.[0]).toMatchObject({
                        chrome: { title: question }, props: { confirmLabel: german.verb },
                    });
                } finally {
                    abort.abort();
                    await deciding;
                }
            } else {
                const artifactId = '8743107f-75d2-47a3-847c-39959b805e29';
                const request = ApprovalRequestSchema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                    createdBy: { surface: 'voice' }, requestedSurface: 'voice', actionId: 'action.invoke',
                    actionArgs: prepared.actionArgs, summary: 'Apply change', preview: prepared.preview });
                await account.createArtifactDocument({ artifactId, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) });
                const spoken = await readSpokenApprovalQuestion({ artifactId, account, input: input.input,
                    prefs: { ...settingsDefaults.voice.privacy, shareSessionSummary: true, shareDeviceInventory: true } });
                for (const text of [question, german.field, german.value]) expect(spoken.full).toContain(text);
                expect(spoken.full).not.toMatch(/Private count|Access token|87|private-token/);
            }
        } finally { account.dispose(); setPreferredLanguageFromSettings(previous); }
    });

    it.each(['connected', 'reconnected'] as const)('names the item by its title on a %s Home', async (connection) => {
        const serverId = await homes.addHome({ name: 'Board', serverUrl: 'https://board-delete.example.test', accountId: 'alice' });
        const boardSessionId = connection === 'connected' ? sessionId : 'board-delete-reconnected';
        const sessionPath = `/v2/sessions/${boardSessionId}`;
        const sessionReads = () => homes.requests.filter(request =>
            request.serverId === serverId && new URL(request.path, request.serverUrl).pathname === sessionPath);
        const itemPath = `${sessionPath}/system-records/record?owner=host&namespace=surface&kind=item.v1&localId=note-1`;
        const sessionAnswer = { body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: boardSessionId, serverId })) };
        const otherHomeId = connection === 'reconnected'
            ? await homes.addHome({ name: 'Other', serverUrl: 'https://board-other.example.test', accountId: 'alice', active: false })
            : null;
        homes.answer(serverId, sessionPath, connection === 'connected' ? sessionAnswer : { dispatchThenFail: true });
        homes.answer(serverId, itemPath, { body: { record:
            SessionSystemRecordStoredSchema.parse({ id: 'note-1', revision, address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'note-1' },
                content: { t: 'plain', v: { v: 1, destination: 'board', title: 'Support answers', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
                    source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Say sorry.' } } } } },
                createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' }) } });
        const addresses = [{ serverId, sessionId: boardSessionId, itemId: 'note-1', demanded: true }];
        const board = await renderHook(() => useSessionBoardItemTabPresentations(addresses));
        try {
            if (otherHomeId) {
                await waitForHomeGovernance(() => expect(sessionReads().length).toBeGreaterThan(0));
                await flushHookEffects();
                expect(board.getCurrent()[0]).toBeNull();
                expect(homes.requestsFor(itemPath)).toHaveLength(0);

                const attempts = sessionReads().length;
                homes.answer(serverId, sessionPath, sessionAnswer);
                publishHomeAccountChange(otherHomeId, undefined, { source: 'connected', changesCatchUp: true });
                await flushHookEffects();
                expect(sessionReads()).toHaveLength(attempts);
                expect(board.getCurrent()[0]).toBeNull();
                publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true });
            }
            await waitForHomeGovernance(() => expect(board.getCurrent()[0]?.title).toBe('Support answers'));
            expect(homes.requestsFor(itemPath)).toHaveLength(1);
            const present = createActionConfirmationPresenter({ serverId, accountId: 'alice', assertCurrent: () => {} } as Parameters<typeof createActionConfirmationPresenter>[0]);
            const input = { sessionId: boardSessionId, itemId: 'note-1', expectedItemRevision: revision };
            const confirmed = await present({ actionId: 'session.board.item.remove', input, preview: { summary: 'Remove a Session visual.' },
                context: { surface: 'ui', serverId } } as Parameters<typeof present>[0]);
            expect(confirmed).toBe(true);
            expect(Modal.show).not.toHaveBeenCalled();
            expect(Modal.confirm).toHaveBeenCalledWith(t('artifacts.deleteConfirm', { name: 'Support answers' }), t('approvals.irreversibleNote'),
                expect.objectContaining({ confirmText: t('sessionBoard.item.actions.remove'), destructive: true }));
        } finally { await board.unmount(); }
    });

    it('names the gateway and the destination computer in confirmation and Inbox review', async () => {
        const actionId = 'providers.connections.update';
        const machine = createMachineFixture({ id: 'machine-provider', metadata: {
            ...createMachineFixture().metadata!, displayName: 'Studio computer',
        } });
        const actionArgs = PROVIDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse({
            action: 'update', connectionId: 'pc_gateway', expectedRevision: 1,
            gatewayPlacement: { kind: 'machine', machineId: machine.id },
        });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog,
            connections: [{ v: 1, id: actionArgs.connectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.cliproxyapi/cliproxyapi' },
                role: 'named', displayName: 'Harbour Gateway', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const accountFixture = createProviderSettingsAccountHarness();
        onTestFinished(async () => {
            await accountFixture.reset();
            installHomeGovernanceBoundaries(homes);
        });
        const { serverId: home } = await accountFixture.restore({ accountId: 'recipient',
            serverIdentityId: 'srv_approval', currentAccount: true, catalog });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ machineListByServerId: { [home]: [machine] },
            machineListStatusByServerId: { [home]: 'idle' } });
        const account = await captureLazyActionAccountContext(home);
        try {
            const present = createActionConfirmationPresenter(account);
            await present({ actionId, input: actionArgs, context: { surface: 'ui', serverId: home } });
            const sentence = 'Move Harbour Gateway to Studio computer?';
            expect(vi.mocked(Modal.confirm).mock.calls.at(-1)?.[1]).toContain(sentence);
            const { ApprovalPreviewSummary } = await import('@/components/approvals/ApprovalPreviewCard');
            const preview = { summary: buildApprovalPreviewSummary(getActionSpec(actionId), actionArgs) };
            const screen = await renderScreen(createElement(ApprovalPreviewSummary, { preview,
                request: { actionId, actionArgs, status: 'open' }, serverId: home }));
            try {
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(sentence));
            } finally { await screen.unmount(); }
        } finally { account.dispose(); }
    });

    const taskId = '92f550c4-15bb-4010-aedd-390c6072ba46';
    const expected = { children: 1, released: [], revision: 'reviewed', group: true,
        parent: { taskId: 'job-1', title: 'Release the contract' } } as const;

    async function taskOnHome(readable: boolean, ownerAccountId = 'reviewer') {
        await homes.addHome({ name: 'Other', serverUrl: 'https://other-task.test', accountId: 'other' });
        const serverId = await homes.addHome({ name: 'Tasks', serverUrl: 'https://task-review.test', accountId: 'reviewer', active: false });
        const path = `/v1/tasks/${ownerAccountId}/${taskId}`;
        // A Task read also projects its label colours from the Account's optional catalogue.
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        homes.answer(serverId, path, readable ? { body: { ownerAccountId, taskId, version: 1,
            access: ownerAccountId === 'reviewer' ? 'owner' : 'edit', encryptionMode: 'plain', encryptedDataKey: null,
            content: { t: 'plain', v: createTodoItemV1({ id: taskId, title: 'Legal check', group: true }, 1) },
        } } : { status: 404, body: { error: 'task_not_found' } });
        return { serverId, path };
    }

    it.each([true, false])('confirms phase deletion with the Task name when readable (%s)', async readable => {
        const { serverId, path } = await taskOnHome(readable);
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const present = createActionConfirmationPresenter(account);
            const actionId = 'tasks.internal.delete';
            const spec = getActionSpec(actionId);
            const input = spec.inputSchema.parse({ taskId, expected });
            const answered = present({ actionId, input, preview: { summary: buildApprovalPreviewSummary(spec, input) },
                context: { surface: 'ui', serverId } });
            await waitForHomeGovernance(() => expect(Modal.show).toHaveBeenCalled());
            const asked = vi.mocked(Modal.show).mock.calls.at(-1)![0] as unknown as Readonly<{
                chrome: Readonly<{ title: string; header: string }>;
                props: Readonly<{ description: string; confirmLabel: string; destructive: boolean; onConfirm(): void }>;
            }>;
            asked.props.onConfirm();
            await expect(answered).resolves.toBe(true);
            expect(Modal.confirm).not.toHaveBeenCalled();
            expect(asked.chrome.header).toBe('question');
            const { description: body, ...buttons } = asked.props;
            expect(asked.chrome.title).toBe(readable ? 'Delete Legal check?' : 'Delete this phase?');
            expect(body).toBe(readable ? 'Its Task stays in Release the contract, directly under the job. What waits for what stays the same.' : `Its Task stays in Release the contract, directly under the job. What waits for what stays the same.\n\nTask: ${t('approvals.referenceNameUnavailable')}`);
            if (!readable) expect(body).not.toContain(taskId);
            expect(buttons).toMatchObject({ confirmLabel: 'Delete the phase', destructive: false });
            expect(homes.requestsFor(path).map(request => request.serverId)).toEqual([serverId]);
        } finally { account.dispose(); }
    });

    it('names the Task in the mounted plugin delete question on its captured Home', async () => {
        const ownerAccountId = 'task-owner';
        const { serverId, path } = await taskOnHome(true, ownerAccountId);
        const [{ preparePluginActionConfirmation }, { PluginProjectedActionV2Schema }] = await Promise.all([
            import('@/components/plugins/surfaces/pluginSurfaceFeedback'), import('@happier-dev/protocol/daemon/contributionRegistryProjection'),
        ]);
        const action = PluginProjectedActionV2Schema.parse({ pluginId: 'happier.triage', id: TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1,
            occurrenceId: 'mounted-deletion', title: 'Delete a Happier task', dangerLevel: 'destructive', scopes: ['global'], surfaces: ['ui'],
            execution: { target: 'daemon' }, available: true,
            confirmation: { title: 'Delete this task?', body: 'This permanently deletes the Happier task.',
                inputFields: [{ path: 'taskId', title: 'Task' }] },
        });
        expect(await preparePluginActionConfirmation({ isCurrent: () => true, accountScope: { serverId, accountId: 'reviewer' } },
            { action, input: { v: 1, taskId, ownerAccountId, expected } })).toEqual({
            title: 'Delete Legal check?', message: 'Its Task stays in Release the contract, directly under the job. What waits for what stays the same.', confirmLabel: 'Delete the phase', destructive: false, question: true, skipQuestion: false,
        });
        expect(homes.requestsFor(path).map(request => request.serverId)).toEqual([serverId]);
    });

    it.each([
        ['tasks.internal.edit', { fields: { title: 'New title' } }],
        ['tasks.internal.delete', { expected }],
        ['tasks.internal.share', { principal: { kind: 'account', accountId: 'invitee' }, accessLevel: 'view' }],
        ['tasks.internal.transition', { state: 'completed' }],
        ['tasks.internal.edit', { fields: { title: 'New title' } }, false],
    ] as const)('shows the scoped Task in the retained %s approval', async (actionId, change, readable: boolean = true) => {
        const ownerAccountId = 'task-owner';
        const { serverId, path } = await taskOnHome(readable, ownerAccountId);
        const actionArgs = getActionSpec(actionId).inputSchema.parse({ taskId, ownerAccountId, ...change,
            ...(actionId === 'tasks.internal.share' ? { scope: { serverId, accountId: 'reviewer' } } : {}) });
        const request = { actionId, actionArgs, status: 'open' } as const;
        const { ActionApprovalFieldsCard } = await import('@/components/approvals/ActionApprovalFieldsCard');
        const { describeApprovalActionFields } = await import('@/components/approvals/approvalFieldValues');
        const screen = await renderScreen(createElement(ActionApprovalFieldsCard, { request, serverId, anatomy: 'page',
            presentation: describeApprovalActionFields(request),
        }));
        try {
            await waitForHomeGovernance(() => {
                const text = screen.getTextContent();
                expect(text).toContain(readable ? 'Legal check' : t('approvals.referenceNameUnavailable'));
                if (!readable) expect(text).not.toContain(taskId);
                expect(homes.requestsFor(path).map(request => request.serverId)).toEqual([serverId]);
            });
        } finally { await screen.unmount(); }
    });

    it('offers the saved key in the Account sign-out question', async () => {
        const accountId = 'alice';
        const serverId = await homes.addHome({
            name: 'Home', serverUrl: 'https://sign-out.example.test', accountId, accountEncryptionMode: 'e2ee',
            credentials: { token: createAccountTokenForTests(accountId), secret: Buffer.alloc(32, 7).toString('base64url') },
        });
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const present = createActionConfirmationPresenter(account);
            await present({ actionId: ACCOUNT_SIGN_OUT_ACTION_ID_V1, input: {}, context: { surface: 'ui', serverId } });
            const call = vi.mocked(Modal.confirm).mock.calls.at(-1);
            expect(call?.[1]).toContain(t('settingsAccount.deviceSignIns.logoutRemovesRecoveryKey'));
            expect(call?.[2]?.messageParagraphs?.[0]?.link?.label).toBe(t('settingsOverview.saveRecoveryKeyTitle'));
            expect(Modal.show).not.toHaveBeenCalled();
        } finally { account.dispose(); }
    });

    it('words a sharing confirmation from how the Machine runs other people\'s work', async () => {
        const serverId = await homes.addHome({ name: 'Sharing', serverUrl: 'https://share-press.example.test', accountId: 'alice' });
        homes.answer(serverId, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [] } });
        const base = createMachineFixture({ id: 'machine-shared' });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ machineListByServerId: { [serverId]: [{ ...base, metadata: { ...base.metadata!, displayName: 'Build runner', platform: 'linux',
            agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } }] }, machineListStatusByServerId: { [serverId]: 'idle' } });
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const present = createActionConfirmationPresenter(account);
            for (const [actionId, input] of [
                ['machines.access.grant.set', { serverId, machineId: base.id, principal: { kind: 'account', accountId: 'bob' }, level: 'view' }],
                ['machines.access.prepareKeys', { serverId, machineId: base.id }],
            ] as const) {
                await present({ actionId, input, context: { surface: 'ui', serverId } });
                const message = vi.mocked(Modal.confirm).mock.calls.at(-1)?.[1] ?? '';
                expect(message).toContain(t('machines.sharing.memberUsersLead', { machine: 'Build runner' }));
                expect(message).not.toContain(t('machines.sharing.trustedOsDetail', { machine: 'Build runner' }));
            }
        } finally { account.dispose(); }
    });

    it('says that the button comes from another person', async () => {
        const serverId = await homes.addHome({ name: 'Board', serverUrl: 'https://board-press.example.test', accountId: 'alice' });
        const present = createActionConfirmationPresenter({ serverId, accountId: 'alice', assertCurrent: () => {} } as Parameters<typeof createActionConfirmationPresenter>[0]);
        await present({ actionId: 'session.stop', input: { sessionId }, context: { surface: 'ui', serverId, contentFromAnotherPerson: true } } as Parameters<typeof present>[0]);
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[1]).toContain('This button comes from another person.');
    });
});
