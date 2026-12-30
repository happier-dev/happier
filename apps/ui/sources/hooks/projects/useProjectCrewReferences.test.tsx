import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { prepareSessionStartActionInvocationV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { buildCrewArtifactHeaderV1 } from '@happier-dev/protocol/sessions';

import { createElement } from 'react';
import { StartAsDetailsBody } from '@/components/sessions/new/startAs/StartAsDetails';
import { useStartAsCrewSource } from '@/components/sessions/new/startAs/useStartAsCrewSource';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderHook, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiPrepareSessionSpawnNewInput } from '@/sync/ops/actions/prepareSessionSpawnNewInput';
import { createUiArtifactAction } from '@/sync/ops/actions/artifactActionDeps';
import { resolveSessionSpawnNewActionFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';

import { useLockedPresetReference, useProjectCrewReferences } from './useProjectCrewReferences';

afterEach(standardCleanup);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

describe('useProjectCrewReferences', () => {
    it('keeps one read and one answer while its caller passes an equal new scope object on each render', async () => {
        const account = await createSecretSettingsTestHarness();
        onTestFinished(() => account.dispose());
        const crew = { name: 'Web crew', members: [] };
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: 'crew-web', title: crew.name,
            sourceServerId: account.scope.serverId, ownerAccountId: account.scope.accountId, access: 'owner', isDecrypted: true,
            rawHeader: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 0, updatedAt: 0 }, account.scope.accountId));
        let renders = 0;
        const ids = ['crew-web'];
        const hook = await renderHook((scope: ServerAccountScope) => {
            renders += 1;
            return useProjectCrewReferences(scope, ids);
        }, { initialProps: { ...account.scope } });
        await vi.waitFor(() => expect(hook.getCurrent().get('crew-web')).toMatchObject({ kind: 'ready', title: 'Web crew' }));
        const settled = hook.getCurrent();
        renders = 0;
        for (let pass = 0; pass < 3; pass += 1) await hook.rerender({ ...account.scope });
        await new Promise(resolve => setTimeout(resolve, 50));
        // Before: each equal scope object made a new loader, a new header read and a second render with a new Map.
        expect([renders, hook.getCurrent() === settled]).toEqual([3, true]);
    });

    it.each([true, false])('keeps an attached Crew without a lead unavailable (on the loaded page: %s)', async listed => {
        const account = await createSecretSettingsTestHarness();
        onTestFinished(account.dispose);
        const crew = { name: 'Research team', members: [] };
        const id = 'research-team';
        const stored = createPlainArtifactHttpFixture({ id, title: crew.name,
            sourceServerId: account.scope.serverId, ownerAccountId: account.scope.accountId, access: 'owner', isDecrypted: true,
            rawHeader: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 0, updatedAt: 0 }, account.scope.accountId);
        account.artifacts.replaceStoredRow(stored);
        const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
            const url = new URL(String(input));
            return url.pathname === '/v1/artifacts' && url.searchParams.get('kinds')?.includes('crew.v1')
                ? createArtifactListHttpResponse(url, listed ? [stored] : []) : await next(input, init);
        });
        onTestFinished(restoreFetch);
        const hook = await renderHook(() => useStartAsCrewSource({
            value: null, onChange: () => {}, keepRunningAsBot: false, onKeepRunningAsBotChange: () => {},
            selectedCrew: null, selectedCrewMark: null, selectedCrewFailed: false, retrySelectedCrew: () => {},
            project: { name: null, presetId: null, crewIds: [id] },
        }, () => {}, account.scope.serverId));
        await vi.waitFor(() => expect(hook.getCurrent().projectRows[0]).toMatchObject({ title: crew.name }));
        expect(hook.getCurrent().projectRows[0]?.unavailable?.reason).toBe(t('projects.sessionDefaults.referenceUnavailable'));
    });

    it('refuses a private Project Crew with the same recovery in Start as and at admission', async () => {
        const account = await createSecretSettingsTestHarness();
        onTestFinished(account.dispose);
        const id = 'private-crew';
        const privateName = 'Unshared strategy crew';
        const crew = { name: privateName, members: [] };
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: privateName,
            sourceServerId: account.scope.serverId, ownerAccountId: 'owner', access: 'owner', isDecrypted: true,
            rawHeader: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 0, updatedAt: 0 }, 'owner'));

        const settingsHref = '/projects/release/defaults';
        const picker = await renderHook((canEdit: boolean) => useStartAsCrewSource({
            value: null, onChange: () => {}, keepRunningAsBot: false, onKeepRunningAsBotChange: () => {},
            selectedCrew: null, selectedCrewMark: null, selectedCrewFailed: false, retrySelectedCrew: () => {},
            project: { name: 'Release project', presetId: null, crewIds: [id], settingsHref: canEdit ? settingsHref : undefined },
        }, () => {}, account.scope.serverId), { initialProps: false });
        const row = await vi.waitFor(() => {
            const row = picker.getCurrent().projectRows[0]!;
            expect(row.unavailable?.pending).not.toBe(true);
            return row;
        });
        expect(row.unavailable).toBeDefined();

        const opened = await captureLazyActionAccountContext(account.scope.serverId, undefined, undefined, account.scope);
        onTestFinished(() => opened.dispose());
        const executionTarget = { serverId: account.scope.serverId, machineId: 'project-machine' };
        const authored = { executionTarget, directory: { kind: 'path', path: '/release' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            projectContext: { sourceRef: { serverId: account.scope.serverId, sourceId: 'release' } },
        } as const;
        const unexpectedRead = async (): Promise<never> => { throw new Error('Project defaults are already captured'); };
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: unexpectedRead, createLoader: () => ({ readSource: unexpectedRead }),
        });
        const context = buildManagedSessionDefaultsContext({
            projectSourceDefaults: { sourceId: 'release', owner: { kind: 'team', teamId: 'release-team' },
                defaults: { subagentsCrewId: id } },
        });
        const refusal = await prepareSessionStartActionInvocationV1(prepare, authored, {
            surface: 'ui',
            sessionCreationDefaults: { context, authoredChoices: { executionTarget, agentTarget: authored.agentTarget } },
        }, { artifactAction: createUiArtifactAction(opened) })
            .catch(error => parseActionExecuteFailure(error));
        expect(refusal).toMatchObject({ ok: false, errorCode: 'crew_not_found', effectAttempted: false });
        if (!refusal || !('ok' in refusal) || refusal.ok) throw new Error('Expected the Crew read to refuse session admission');
        const message = resolveSessionSpawnNewActionFailureMessage(refusal, 'details');
        expect.soft(row.title).toBe('The Crew chosen for this Project');
        expect.soft(row.unavailable?.reason).toMatch(/ask the owner to share it with the team.*choose another crew in project settings/i);
        expect.soft(message).toContain(row.title);
        expect.soft(message).toContain(row.unavailable?.reason);
        expect(JSON.stringify({ row: row.title, message, refusal })).not.toContain(privateName);
        const viewer = await renderScreen(createElement(StartAsDetailsBody, { row, composerFacts: [] }));
        expect(viewer.getTextContent()).not.toContain(t('projects.pages.defaults'));

        await picker.rerender(true);
        const editor = await renderScreen(createElement(StartAsDetailsBody, { row: picker.getCurrent().projectRows[0]!, composerFacts: [] }));
        expect(editor.findByTestId('start-as-project-crew-settings')?.props.href).toBe(settingsHref);
    });

    it('says a Crew whose key is on its way is waiting for access, not unavailable', async () => {
        const account = await createSecretSettingsTestHarness({ mode: 'e2ee' });
        onTestFinished(() => account.dispose());
        const stored = createPlainArtifactHttpFixture({ id: 'crew-locked', title: 'Hidden crew',
            sourceServerId: account.scope.serverId, ownerAccountId: 'manager', access: 'view', isDecrypted: true,
            rawHeader: { kind: 'crew.v1' }, body: '{}', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 }, 'manager');
        const { header: _header, body: _body, dataEncryptionKey: _key, provenance: _provenance, ...facts } = stored;
        const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/artifacts/read') return await next(input, init);
            return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => ({ artifactId, ok: true, recipientCensus: null,
                artifact: { ...facts, encryptionMode: 'e2ee', availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } }));
        });
        onTestFinished(restoreFetch);
        const ids = ['crew-locked'];
        const hook = await renderHook(() => useProjectCrewReferences(account.scope, ids));
        await vi.waitFor(() => expect(hook.getCurrent().get('crew-locked')).toMatchObject({ kind: 'locked',
            title: t('artifacts.browser.locked.title'), hint: t('artifacts.browser.locked.hint') }));
        expect(JSON.stringify([...hook.getCurrent().values()])).not.toContain('Hidden crew');
    });

    it('says a Preset missing by its own name may be the locked one, whose name nobody can read yet', async () => {
        const account = await createSecretSettingsTestHarness({ mode: 'e2ee' });
        onTestFinished(() => account.dispose());
        const locked = { id: 'artifact-of-the-preset', kind: 'other', kindHint: 'launch-profile.v1', ownerAccountId: 'manager', access: 'view',
            encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0,
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } };
        let shared = true;
        const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === '/v1/artifacts') return Response.json({ items: shared ? [locked] : [], hasUnclassified: false,
                coverage: { status: 'complete', unclassifiedCount: 0 } });
            if (pathname !== '/v1/artifacts/read') return await next(input, init);
            return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => ({ artifactId, ok: true, recipientCensus: null, artifact: locked }));
        });
        onTestFinished(restoreFetch);
        const hook = await renderHook(() => useLockedPresetReference(account.scope, true));
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ title: t('artifacts.browser.locked.title'), hint: t('artifacts.browser.locked.hint') }));
        // No locked Preset at all: the missing one isn't shared, and nothing says to wait for it.
        shared = false;
        const other = await renderHook(() => useProjectCrewReferences(account.scope, ['launch-profile.v1']));
        await vi.waitFor(() => expect(other.getCurrent().get('launch-profile.v1')).toMatchObject({ kind: 'unavailable' }));
    });
});
