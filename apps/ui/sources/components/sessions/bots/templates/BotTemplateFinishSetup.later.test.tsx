import * as React from 'react';
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { listBundledBotTemplates, readBundledBotTemplate } from '@happier-dev/plugins-bot-templates/catalog';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { act } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { whenSyncRuntimeReady } from '@/sync/sync';
import { BotTemplateFinishSetup, type BotFinishSetupState } from './BotTemplateFinishSetup';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

describe('Bot setup for later', () => {
    it('reopens the same deferred setup card from the exact Bot’s saved state', async () => {
        const source = listBundledBotTemplates().find(entry => entry.identity.name === 'Docs keeper')!.source;
        const { release } = readBundledBotTemplate(source)!;
        const serverUrl = 'https://bot-setup-for-later.test';
        const sessions = new Map<string, ReturnType<typeof createSessionFixture>>();
        const metadata = createSessionMetadataHttpBoundary(() => Object.fromEntries(sessions));
        const transport = createSessionReadBatchFetchBoundary(async (input, init) => metadata.handle(input, init));
        const home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
            handleRequest: (path, init) => transport(new URL(path, serverUrl).href, init) });
        const before = storage.getState();
        try {
            const acceptedBase = { serverId: home.home.id, artifactId: 'bot-later-accepted' };
            const header = { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released',
                title: release.content.identity.name, description: '', version: release.version, changelog: '' };
            home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: acceptedBase.artifactId, isDecrypted: true,
                title: header.title, header, headerVersion: 1, bodyVersion: 1,
                body: JSON.stringify({ v: 1, state: 'released', release }), seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
            const bot = (id: string) => {
                const fixture = createSessionFixture({ id });
                return createSessionFixture({ ...fixture, metadata: { ...fixture.metadata!, bot: { kind: 'bot' },
                    work: { templateInstance: { v: 1, source, acceptedVersion: release.version, acceptedBase,
                        installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } },
                        installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true } } } });
            };
            const firstBot = bot('later-bot');
            const otherBot = bot('other-later-bot');
            for (const session of [firstBot, otherBot]) {
                sessions.set(session.id, session);
                metadata.replaceSession(session.id, createPlainSessionCurrentProjectionRecordFixture({
                    id: session.id, metadata: session.metadata, metadataVersion: session.metadataVersion,
                }));
            }
            const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
            let seen: BotFinishSetupState | undefined;
            const render = (session: typeof firstBot) => renderScreen(<InjectedAuthProvider credentials={credentials}>
                <BotTemplateFinishSetup session={session} serverId={home.home.id} renderSetup={state => { seen = state; return null; }} />
            </InjectedAuthProvider>);
            const accountStep = () => seen?.steps.find(step => step.kind === 'account' && step.key === 'github');
            const forLater = () => seen?.open.filter(step => step.kind === 'account' && step.deferred).map(step => step.key);
            const first = await render(firstBot);
            await vi.waitFor(() => expect(accountStep()?.status).toBe('open'));
            expect(forLater()).toEqual([]);
            const step = accountStep();
            expect(step?.later).toEqual(expect.any(Function));
            await act(async () => { await step?.later?.(); });
            await first.unmount();

            expect(metadata.writes).toContain(firstBot.id);
            const { sync } = await whenSyncRuntimeReady();
            const account = await captureLazyActionAccountContext(home.home.id);
            try {
                await act(async () => {
                    const reopened = await runWithServerRequestAuthorityForServerAccountScope({
                        scope: account.accountLifetime.scope, activeRequest: account.request,
                    }, authority => sync.ensureSessionVisibleForMessageRoute(firstBot.id, {
                        serverId: home.home.id, fresh: true, hydrateMessages: false, authority,
                        scopeCurrentness: account.accountLifetime.isCurrent,
                    }));
                    expect(reopened).toEqual({ kind: 'available', sessionId: firstBot.id, serverId: home.home.id });
                });
            } finally {
                account.dispose();
            }
            const reopened = await render(storage.getState().sessions[firstBot.id]!);
            await vi.waitFor(() => expect(forLater()).toEqual(['github']));
            expect(accountStep()).toMatchObject({ status: 'open', deferred: true, open: expect.any(Function) });
            await reopened.unmount();

            const second = await render(otherBot);
            await vi.waitFor(() => expect(accountStep()?.status).toBe('open'));
            expect(forLater()).toEqual([]);
            await second.unmount();
        } finally {
            storage.setState(before);
            await home.dispose();
        }
    });
});
