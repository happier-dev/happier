import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listBundledBotTemplates, readBundledBotTemplate } from '@happier-dev/plugins-bot-templates/catalog';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1, type BotTemplateInstance } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { act, createSessionAccessFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { ChatListFooterWithKeyboardInset } from '@/components/sessions/transcript/ChatListFrameSlots';
import { storage } from '@/sync/domains/state/storage';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { resolveSessionViewHeaderProps } from '@/components/sessions/shell/view/resolveSessionViewHeaderProps';
import { BotForLaterInHead } from './BotForLaterInHead';
import { BotForLaterSection } from './BotForLaterSection';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const sessionId = 'morning-summary-bot';
const automationId = 'morning-summary-starter';
const triggerId = '00000000-0000-4000-8000-000000000001';
const account = (key: string, name: string, serviceId: string) =>
    ({ key, name, requirement: 'optional' as const, purpose: `Read ${name}`, skipConsequence: `Without ${name}`, serviceId });
const starterCard = (key: string) => `bot-setup-card:starterAutomation:${key}`;

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

/** The bundled Morning summary, which also asks for two accounts, on a Home of its owner. */
async function openBot() {
    const { source } = listBundledBotTemplates().find(entry => entry.identity.name === 'Morning summary')!;
    const { release: bundled } = readBundledBotTemplate(source)!;
    const starter = bundled.content.pausedWorkflows?.find(step => step.kind === 'inline');
    if (!starter || starter.trigger.kind !== 'schedule') throw new Error('Expected the bundled scheduled starter');
    const release = { ...bundled, content: { ...bundled.content, pausedWorkflows: [starter], needs: { software: [], mcpServers: [],
        connectedAccounts: [account('github', 'GitHub', 'github'), account('codex', 'Codex', 'openai-codex')] } } };
    const automations = createWorkflowAutomationHttpBoundary();
    const initial = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, definition: starter.definition, triggerId });
    automations.rows.set(automationId, AutomationDefinitionDetailSchema.parse({ ...initial, scopeSessionId: sessionId,
        triggers: [{ ...initial.triggers[0], schedule: starter.trigger.schedule, enabled: false }] }));
    const restoreLoader = await installRealActionExecutorModuleLoader();
    const home = await createPlainArtifactHomeFixture('https://bot-setup-cards.test', {
        currentAccount: true, serverFeatures: createRootLayoutFeaturesResponse(),
        handleRequest: async (path, init) => {
            const url = new URL(path, 'https://bot-setup-cards.test');
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => id === 'machine-1'
                    ? createPlainMachineRowFixture({ id, accountId: 'artifact-account', machine: createMachineFixture({ id, accessClass: 'full', activeAt: Date.now() }) }) : null);
            }
            return await automations.handle(url, init) ?? null;
        },
    });
    const acceptedBase = { serverId: home.home.id, artifactId: 'accepted-morning-summary' };
    home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: acceptedBase.artifactId, isDecrypted: true,
        title: release.content.identity.name, header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released',
            title: release.content.identity.name, description: '', version: release.version, changelog: '' }, headerVersion: 1, bodyVersion: 1,
        body: JSON.stringify({ v: 1, state: 'released', release }), seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
    const original = createSessionFixture({ id: sessionId, serverId: home.home.id, access: createSessionAccessFixture('owner') });
    let seq = 1;
    const put = (deferred: BotTemplateInstance['deferredSetupSteps'], change: Partial<Session> = {}) => {
        const { connectedServices, ...rest } = (change.metadata ?? {}) as NonNullable<Session['metadata']>;
        seq += 1;
        storage.getState().applySessions([createSessionFixture({ ...original, ...change, seq, metadataVersion: seq, metadata: {
            ...original.metadata!, path: '/repo', bot: { kind: 'bot' }, ...rest, ...(connectedServices ? { connectedServices } : {}),
            work: { templateInstance: { v: 1, source, acceptedVersion: release.version, acceptedBase,
                installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } },
                installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true,
                ...(deferred?.length ? { deferredSetupSteps: deferred } : {}) } } } })]);
    };
    put([]);
    dispose = async () => { try { await home.dispose(); } finally { restoreLoader(); } };
    return { put, automations, starterKey: starter.key, serverId: home.home.id,
        conversation: () => renderScreen(<AppPaneProvider>
            <AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={home.home.id}>
                <ChatListFooterWithKeyboardInset sessionId={sessionId} serverId={home.home.id} />
            </AppSessionTranscriptSourceProvider>
        </AppPaneProvider>) };
}

describe('a new Bot asks for what it needs', () => {
    it('asks one thing at a time, folds what was connected and keeps the rest for later', async () => {
        const bot = await openBot();
        const screen = await bot.conversation();
        await vi.waitFor(() => expect(screen.findByTestId('bot-setup-card:account:github')).not.toBeNull());
        expect(screen.findByTestId('bot-setup-card:account:codex')).toBeNull();
        expect(screen.findByTestId(starterCard(bot.starterKey))).toBeNull();
        expect(screen.getTextContent()).toContain('Without GitHub');

        const { readBuiltInLegacyConnectedAccountServiceKeyIngress } = await import('@happier-dev/protocol/connect/connected-service-bindings');
        const connected = { metadata: { connectedServices: { v: 2 as const, bindingsByServiceId: {
            [readBuiltInLegacyConnectedAccountServiceKeyIngress('github')!]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
        } } } } as Partial<Session>;
        await act(async () => bot.put([], connected));
        expect(screen.findByTestId('bot-setup-done:account:github')).not.toBeNull();
        expect(screen.findByTestId('bot-setup-card:account:codex')).not.toBeNull();

        // Later, for the account and then for the morning work: two things become one line that leads to the list.
        await act(async () => bot.put([['account', 'codex']], connected));
        expect(screen.findByTestId('bot-setup-later:account:codex')).not.toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId(starterCard(bot.starterKey))).not.toBeNull());
        await screen.pressByTestIdAsync('bot-setup-take-up:account:codex');
        expect(screen.findByTestId('bot-setup-card:account:codex')).not.toBeNull();
        expect(screen.findByTestId(starterCard(bot.starterKey))).toBeNull();
        await screen.pressByTestIdAsync('bot-setup-later');
        expect(screen.findByTestId('bot-setup-card:account:codex')).toBeNull();
        await act(async () => bot.put([['account', 'codex'], ['starterAutomation', bot.starterKey]], connected));
        expect(screen.findByTestId('bot-setup-later:account:codex')).toBeNull();
        expect(screen.findByTestId('bot-setup-later-all')).not.toBeNull();
        await screen.unmount();

        const page = await renderScreen(<BotForLaterSection session={storage.getState().sessions[sessionId]!} serverId={bot.serverId} />);
        await vi.waitFor(() => expect(page.findByTestId('bot-for-later:account:codex')).not.toBeNull());
        expect(page.findByTestId(`bot-for-later:starterAutomation:${bot.starterKey}`)).not.toBeNull();
        expect(page.findByTestId('bot-for-later:account:github')).toBeNull();
        await page.unmount();

        // The window's head leads to the same list, and says nothing once nothing waits there.
        const navigate = vi.fn();
        const head = resolveSessionViewHeaderProps({ isDataReady: true, session: storage.getState().sessions[sessionId]!, sessionId,
            sessionInfoHref: '/bot-info', sessionRunsHref: '', sessionAutomationsHref: '', paneScopeId: sessionId,
            sessionExecutionRunsSupported: false, showAutomations: false, shouldShowSubagentsButton: false, browserMenuEntryAvailable: false,
            navigateWithBlurOnWeb: action => action(), handleHeaderExtraItemSelect: () => false, router: { push: vi.fn(), navigate },
            actionIconColor: '#000', headerTintColor: '#000', statusErrorColor: '#f00', externalSessionRuntime: null });
        const actions = React.Children.toArray((head.rightElement as React.ReactElement<{ children?: React.ReactNode }>).props.children);
        const inHead = await renderScreen(<>{actions.filter(child => React.isValidElement(child) && child.type === BotForLaterInHead)}</>);
        await vi.waitFor(() => expect(inHead.findByTestId('bot-for-later-in-head')).not.toBeNull());
        await inHead.pressByTestIdAsync('bot-for-later-in-head');
        expect(navigate).toHaveBeenCalledWith('/bot-info', expect.anything());
        await act(async () => bot.put([], connected));
        expect(inHead.findByTestId('bot-for-later-in-head')).toBeNull();
        await inHead.unmount();
    });

    it('says it is partly on and why when the morning work is refused, retries only that, and folds once it is on', async () => {
        const bot = await openBot();
        bot.put([['account', 'github'], ['account', 'codex']]);
        let screen = await bot.conversation();
        await vi.waitFor(() => expect(screen.findByTestId(starterCard(bot.starterKey))).not.toBeNull());
        // It says which computer has to be on; a cloud computer is woken for the work, so nobody has to.
        const runOn = (managedMachineRef: Machine['managedMachineRef']) => act(async () => {
            storage.setState({ machineListByServerId: { [bot.serverId]: [createMachineFixture({ id: 'machine-1', managedMachineRef })] } });
            bot.put([['account', 'github'], ['account', 'codex']], { metadata: { machineId: 'machine-1' } as NonNullable<Session['metadata']> });
        });
        await runOn(null);
        expect(screen.findByTestId('bot-setup-only-while')).not.toBeNull();
        await runOn({ homeId: bot.serverId, managedId: 'cloud' });
        expect(screen.findByTestId('bot-setup-only-while')).toBeNull();

        const writes: string[] = [];
        let refuse = true;
        bot.automations.respondWith(method => {
            writes.push(method);
            return method === 'PUT' && refuse ? Response.json({ error: 'automation_stored_content_unavailable' }, { status: 409 }) : undefined;
        });
        const failure = () => { const row = screen.findByTestId('bot-setup-failure'); return row ? screen.getTextContent(row) : ''; };
        expect(screen.getTextContent()).not.toContain('botTemplates.setupPartlyOn');
        await screen.pressByTestIdAsync('bot-setup-do');
        await vi.waitFor(() => expect(failure()).toMatch(/^botTemplates\.setupPartlyOn\s*\S+/));
        expect(failure()).not.toContain('automation_stored_content_unavailable');
        expect(bot.automations.rows.get(automationId)?.triggers[0]?.enabled).toBe(false);

        // Opened again, the refusal is gone, but the card still says what the trigger says: it's off.
        await screen.unmount();
        screen = await bot.conversation();
        await vi.waitFor(() => expect(screen.findByTestId(starterCard(bot.starterKey))).not.toBeNull());
        expect(screen.getTextContent()).toContain('botTemplates.setupOffUntilOn');
        await screen.pressByTestIdAsync('bot-setup-do');
        await vi.waitFor(() => expect(failure()).toContain('botTemplates.setupPartlyOn'));

        refuse = false;
        writes.length = 0;
        await screen.pressByTestIdAsync('bot-setup-do');
        await vi.waitFor(() => expect(screen.findByTestId(`bot-setup-done:starterAutomation:${bot.starterKey}`)).not.toBeNull());
        expect(writes).toEqual(['PUT']);
        expect(screen.getTextContent()).not.toContain('botTemplates.setupPartlyOn');
        expect(bot.automations.rows.get(automationId)?.triggers[0]?.enabled).toBe(true);

        await screen.unmount();
    });

    it('waits while the Bot works or asks its own question, and asks only its owner', async () => {
        const bot = await openBot();
        bot.put([], { latestTurnStatus: 'in_progress' });
        const screen = await bot.conversation();
        await act(async () => { await vi.dynamicImportSettled(); });
        expect(screen.findByTestId('bot-setup')).toBeNull();

        const requests = { broken: { tool: 'AskUserQuestion', kind: 'user_action' as const, createdAt: 1,
            arguments: { questions: [{ question: 'What do we do?', header: 'Broken', multiSelect: false, options: [{ label: 'New one', description: '' }] }] } } };
        await act(async () => bot.put([], { agentState: { requests }, agentStateVersion: 1, pendingUserActionRequestCount: 1, pendingRequestObservedAt: 2 }));
        await act(async () => { await vi.dynamicImportSettled(); });
        expect(screen.findByTestId('bot-setup')).toBeNull();

        await act(async () => bot.put([], { agentState: { requests: {} }, agentStateVersion: 2, pendingUserActionRequestCount: 0 }));
        await vi.waitFor(() => expect(screen.findByTestId('bot-setup-card:account:github')).not.toBeNull());
        await act(async () => bot.put([], { access: createSessionAccessFixture('edit'), agentState: { requests: {} }, agentStateVersion: 3 }));
        expect(screen.findByTestId('bot-setup')).toBeNull();
        await screen.unmount();
    });
});
