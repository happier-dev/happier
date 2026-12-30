import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { MachineBackedDeploymentEnvironmentHeaderFixtureV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { getSavedSecretCatalogSnapshot, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { resetTeamActionClientForTests } from '@/sync/ops/teams/teamActionClient';
import { settingsParse } from '@/sync/domains/settings/settings';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { clearActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { createSecretSettingsTestHarness } from './secretSettingsTestHarness';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const alert = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
// Sync bootstrap can reload modules; the screen and shared alert presenter use one modal boundary.
const modalModule = vi.hoisted(() => {
    let module: Promise<unknown> | null = null;
    return () => module ??= import('@/dev/testkit/mocks/modal').then(({ createModalModuleMock }) =>
        createModalModuleMock({ confirmResult: true, renderCustomModals: true, spies: { alert, confirm } }).module);
});
vi.mock('@/modal', () => modalModule());
// One route for the test and the screen: the file's mock and the settings helper's must not each build their own.
const expoRouterModule = vi.hoisted(() => {
    let module: Promise<unknown> | null = null;
    return () => module ??= import('@/dev/testkit/mocks/router').then(({ createExpoRouterMock }) => createExpoRouterMock().module);
});
vi.mock('expo-router', () => expoRouterModule());
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
installSettingsViewCommonModuleMocks({ storage: 'real', router: expoRouterModule,
    modal: modalModule,
});
let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | null = null;

beforeEach(async () => {
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    resetTeamActionClientForTests();
    clearActiveUnsavedChangesGuard();
    alert.mockReset();
    confirm.mockReset();
    confirm.mockResolvedValue(true);
    // A secret's page is the route's `secret`; no test inherits the previous one's.
    const { router } = await import('expo-router');
    router.setParams({ secret: undefined, add: undefined });
    vi.mocked(router.push).mockClear();
});
afterEach(async () => {
    standardCleanup();
    (await import('@/modal')).Modal.hideAll();
    clearActiveUnsavedChangesGuard();
    resetSavedSecretCatalogEngineForTests();
    await home?.dispose();
    home = null;
});

it.each(['personal', 'shared'] as const)('saves a fresh %s secret through the editor and retires its draft', async (storage) => {
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [],
        actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'secrets.shared.create': ['ui'] },
        }),
    }) });
    const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
    const screen = await renderScreen(<SecretsSettingsScreen />);
    await screen.pressByTestIdAsync('saved-secret-add');
    await act(async () => {
        screen.changeTextByTestId('saved-secret-create-name', 'Deployment credential');
        screen.changeTextByTestId('saved-secret-create-value', 'synthetic-creation-fixture');
    });
    if (storage === 'shared') await screen.pressByTestIdAsync('saved-secret-create-storage:shared');
    await screen.pressByTestIdAsync('saved-secret-create-submit');
    await vi.waitFor(() => expect(home?.creations).toHaveLength(1));
    await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-editor')).toBeNull());
    const created = home.creations[0]!;
    expect(openSavedSecretResourceStoredContentV1({ resourceId: created.resourceId, mode: 'plain', storedContent: created.storedContent }))
        .toMatchObject({ name: 'Deployment credential', value: 'synthetic-creation-fixture' });
    expect(alert).not.toHaveBeenCalled();
});

it('explains a refused personal creation and keeps its draft available for retry', async () => {
    let refuse = true;
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async (path, init) => {
        if (path !== '/v1/account/saved-secrets/resources' || init?.method !== 'POST' || !refuse) return null;
        return Response.json({ error: 'conflict' }, { status: 409 });
    } });
    const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
    const screen = await renderScreen(<SecretsSettingsScreen />);
    await screen.pressByTestIdAsync('saved-secret-add');
    await act(async () => {
        screen.changeTextByTestId('saved-secret-create-name', 'Retry credential');
        screen.changeTextByTestId('saved-secret-create-value', 'synthetic-retry-fixture');
    });
    await screen.pressByTestIdAsync('saved-secret-create-submit');
    await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-failure')).not.toBeNull());
    expect(screen.findByTestId('saved-secret-create-value')?.props.value).toBe('synthetic-retry-fixture');
    expect(home.creations).toHaveLength(0);
    refuse = false;
    await screen.pressByTestIdAsync('saved-secret-create-submit');
    await vi.waitFor(() => expect(home?.creations).toHaveLength(1));
    await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-editor')).toBeNull());
});

it('renames and replaces a private resource directly, but confirms deletion once', async () => {
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
    const { ref } = (await home.addOwnerResource('plain', 'private-resource')).entry;
    const screen = await renderSecretPage(ref);
    await waitForSecretPage(ref, screen);
    const settingsWritesBeforeEdit = home.settingsWrites.length;
    confirm.mockClear();

    await screen.pressByTestIdAsync(`saved-secret:${ref}:rename`);
    await act(async () => screen.changeTextByTestId(`saved-secret:${ref}:edit-input`, '  Personal renamed  '));
    expect(home.updates).toEqual([]);
    await screen.pressByTestIdAsync(`saved-secret:${ref}:edit-save`);
    expect(confirm).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(home?.updates).toHaveLength(1));
    await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:edit-input`)).toBeNull());
    await screen.pressByTestIdAsync(`saved-secret:${ref}:rotate`);
    await act(async () => screen.changeTextByTestId(`saved-secret:${ref}:edit-input`, '  personal replacement\n'));
    await screen.pressByTestIdAsync(`saved-secret:${ref}:edit-save`);
    await vi.waitFor(() => expect(home?.updates).toHaveLength(2));
    const replacement = home.updates[1]!;
    const opened = openSavedSecretResourceStoredContentV1({ resourceId: replacement.resourceId, mode: 'plain', storedContent: replacement.storedContent });
    expect(opened).toMatchObject({ v: 1, name: 'Personal renamed', value: '  personal replacement\n' });
    expect(confirm).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(`saved-secret:${ref}:delete`);
    await vi.waitFor(() => expect(home?.deletes).toHaveLength(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    // The Action policy asks, and the question names the secret and says what deleting it does.
    expect(confirm.mock.calls[0]?.[0]).toContain('Personal renamed');
    expect(confirm.mock.calls[0]?.[1]).toContain('approvals.irreversibleNote');
    expect(confirm.mock.calls[0]?.[2]).toMatchObject({ destructive: true });
    expect(home.persistedSettings.secrets).toEqual([]);
    expect(home.settingsWrites).toHaveLength(settingsWritesBeforeEdit);
    expect(alert).not.toHaveBeenCalled();
});

it.each([
    ['server_sealed', 'secrets.catalog.convertToPlainBodyServerSealed'],
    ['none', 'secrets.catalog.convertToPlainBodyUnencrypted'],
    [undefined, 'secrets.catalog.convertToPlainBody'],
] as const)('uses the Home’s advertised custody copy when converting an encrypted secret (%s)', async (mode, body) => {
    const serverIdentityId = 'srv_secret_custody';
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    home = await createSecretSettingsTestHarness({ mode: 'e2ee', serverIdentityId, features, plaintextStorageEnabled: true,
        handleRequest: async path => path === '/v1/features' || path === '/v1/features/authenticated'
            ? Response.json({ ...features, capabilities: { ...features.capabilities, encryption: {
                ...features.capabilities.encryption, plainAccountCredentialsAtRest: mode,
            } } })
            : null,
    });
    const { entry } = await home.addOwnerResource('e2ee');
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    confirm.mockResolvedValue(false);
    await selectSecretConversion(screen, entry.ref);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith(
        'secrets.catalog.convertToPlainTitle', body, expect.objectContaining({ confirmText: 'secrets.catalog.convertToPlainConfirm' }),
    ));
    expect(home.updates).toHaveLength(0);
});

it.each([true, false])('advises replacement only after the Home accepts encryption of the old value (%s)', async accepted => {
    home = await createSecretSettingsTestHarness({ mode: 'e2ee', settings: settingsParse({
        actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'secrets.shared.update': ['ui'] } }),
    }), handleRequest: async (path, init) => !accepted && path === '/v1/account/saved-secrets/resources/update' && init?.method === 'POST'
        ? Response.json({ error: 'conflict' }, { status: 409 }) : null });
    const { entry } = await home.addOwnerResource('plain');
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    await selectSecretConversion(screen, entry.ref);
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    const advice = 'secrets.catalog.encryptedRotationAdvice';
    if (accepted) {
        expect(home.updates).toEqual([expect.objectContaining({ toMode: 'e2ee', storedContent: expect.objectContaining({ t: 'encrypted' }) })]);
        expect(alert.mock.calls[0]?.[1]).toBe(advice);
    } else {
        expect(home.updates).toHaveLength(0);
        expect(alert.mock.calls[0]?.[1]).not.toBe(advice);
    }
    expect(confirm).not.toHaveBeenCalled();
});

it.each([
    { accountMode: 'e2ee', edit: 'rename', choice: null, storedMode: 'plain' },
    { accountMode: 'e2ee', edit: 'rotate', choice: 'secretsSettings.encryptStorage', storedMode: 'e2ee' },
    { accountMode: 'e2ee', edit: 'rotate', choice: 'secretsSettings.keepHomeManaged', storedMode: 'plain' },
    { accountMode: 'e2ee', edit: 'rotate', choice: 'common.cancel', storedMode: null },
    { accountMode: 'plain', edit: 'rename', choice: null, storedMode: 'plain' },
] as const)('edits a Home-managed secret on a $accountMode Account: $edit, $choice', async ({ accountMode, edit, choice, storedMode }) => {
    home = await createSecretSettingsTestHarness({ mode: accountMode, plaintextStorageEnabled: true,
        settings: settingsParse({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'secrets.shared.update': ['ui'] },
        }) }),
    });
    const owner = home;
    const { entry } = await owner.addOwnerResource('plain');
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    const { Modal } = await import('@/modal');
    let offered: readonly (string | undefined)[] = [];
    const ask = vi.mocked(Modal.alertAsync).mockReset().mockImplementation(async (_title, _message, buttons) => {
        offered = buttons?.map(button => button.text) ?? [];
        buttons?.find(button => button.text === choice)?.onPress?.();
    });
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:${edit}`);
    await act(async () => screen.changeTextByTestId(`saved-secret:${entry.ref}:edit-input`, 'new content'));
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:edit-save`);

    if (choice) {
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
        expect(offered).toEqual(['secretsSettings.keepHomeManaged', 'secretsSettings.encryptStorage', 'common.cancel']);
    }
    if (storedMode === null) {
        await act(async () => {});
        expect(owner.updates).toHaveLength(0);
        expect(screen.findByTestId(`saved-secret:${entry.ref}:edit-input`)?.props.value).toBe('new content');
        return;
    }
    await vi.waitFor(() => expect(owner.updates.length || alert.mock.calls.length).toBeGreaterThan(0));
    expect(alert).not.toHaveBeenCalled();
    expect(owner.updates).toHaveLength(1);
    expect(ask).toHaveBeenCalledTimes(choice ? 1 : 0);
    expect(confirm).not.toHaveBeenCalled();
    const saved = owner.updates[0]!;
    expect(saved.expectedRevision).toBe(entry.revision);
    expect(saved.toMode).toBe(accountMode === 'e2ee' ? storedMode : undefined);
    const stored = owner.resources.find(row => 'resourceId' in row && row.resourceId === saved.resourceId);
    if (!stored || !('resourceId' in stored) || !stored.storedContent) throw new Error('Expected the rewritten resource');
    expect(stored.encryptionMode).toBe(storedMode);
    const encryptedDataKey = stored.recipientEnvelope?.encryptedDataKey;
    const resourceDataKey = encryptedDataKey && owner.encryption
        ? await owner.encryption.decryptEncryptionKey(encryptedDataKey, {
            ...owner.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive',
        })
        : null;
    const storedInput = { resourceId: stored.resourceId, storedContent: stored.storedContent };
    const content = openSavedSecretResourceStoredContentV1(storedMode === 'e2ee' && resourceDataKey
        ? { ...storedInput, mode: 'e2ee', resourceDataKey }
        : { ...storedInput, mode: 'plain' });
    expect(content).toMatchObject(edit === 'rename'
        ? { name: 'new content', value: 'shared-value' }
        : { name: 'Shared token', value: 'new content' });
});

it.each([true, false])('says that saving encrypts the secret where the Home keeps no readable ones (agreed: %s)', async (agreed) => {
    home = await createSecretSettingsTestHarness({ mode: 'e2ee', plaintextStorageEnabled: false,
        settings: settingsParse({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'secrets.shared.update': ['ui'] },
        }) }),
    });
    const owner = home;
    const { entry } = await owner.addOwnerResource('plain');
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    confirm.mockClear();
    confirm.mockResolvedValueOnce(agreed);
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:rotate`);
    await act(async () => screen.changeTextByTestId(`saved-secret:${entry.ref}:edit-input`, 'new content'));
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:edit-save`);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]?.[1]).toBe('secretsSettings.encryptOnSaveDescription');
    if (agreed) await vi.waitFor(() => expect(owner.updates).toMatchObject([{ toMode: 'e2ee' }]));
    else {
        await act(async () => {});
        expect(owner.updates).toHaveLength(0);
        expect(screen.findByTestId(`saved-secret:${entry.ref}:edit-input`)?.props.value).toBe('new content');
    }
});

it.each(['rotate', 'rename'] as const)('reveals a refused %s cause and saves the same draft on retry', async mode => {
    let refuseUpdate = true;
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
        if (path !== '/v1/account/saved-secrets/resources/update' || !refuseUpdate) return null;
        refuseUpdate = false;
        return Response.json({ error: 'forbidden' }, { status: 403 });
    } });
    const { entry } = await home.addOwnerResource();
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:${mode}`);
    await act(async () => screen.changeTextByTestId(`saved-secret:${entry.ref}:edit-input`, 'synthetic-replacement'));
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:edit-save`);
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(home.updates).toHaveLength(0);
    expect(screen.findByTestId(`saved-secret:${entry.ref}:edit-input`)?.props.value).toBe('synthetic-replacement');
    const details = alert.mock.calls[0]![2]?.find((button: { onPress?: () => void }) => typeof button.onPress === 'function');
    expect(details).toBeDefined();
    await act(async () => { details.onPress(); });
    expect(alert.mock.calls.at(-1)![1]).toContain('forbidden');
    alert.mockClear();
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:edit-save`);
    await vi.waitFor(() => expect(home?.updates).toHaveLength(1));
    await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${entry.ref}:edit-input`)).toBeNull());
    const written = home.updates[0]!;
    expect(openSavedSecretResourceStoredContentV1({ resourceId: written.resourceId, mode: 'plain', storedContent: written.storedContent }))
        .toMatchObject(mode === 'rotate' ? { value: 'synthetic-replacement' } : { name: 'synthetic-replacement' });
    expect(alert).not.toHaveBeenCalled();
});

it('keeps the entered replacement when a backup cannot be identified and explains recovery', async () => {
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
        if (path !== '/v1/account/saved-secrets/resources/update') return null;
        return Response.json({ error: 'backup_rekey_required', backups: [], hasOtherBackups: true }, { status: 409 });
    } });
    const { entry } = await home.addOwnerResource();
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:rotate`);
    await act(async () => screen.changeTextByTestId(`saved-secret:${entry.ref}:edit-input`, 'synthetic-replacement'));
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:edit-save`);
    const { Modal } = await import('@/modal');
    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled());
    expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props).toMatchObject({
        input: { value: 'synthetic-replacement', details: { backups: [], hasOtherBackups: true } },
    });
    expect(screen.findByTestId(`saved-secret:${entry.ref}:edit-input`)?.props.value).toBe('synthetic-replacement');
    expect(home.creations).toHaveLength(0);
    expect(home.updates).toHaveLength(0);
});

it('retries the missing backup Environment and moves each backup once before replacing', async () => {
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { DeploymentBackupConfigurationV1Schema } = await import('@happier-dev/deployments/contracts/v1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
    const { DeploymentBackupConfigureInputV1Schema } = await import('@happier-dev/protocol/deployments/deploymentBackupConfigureV1');
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { ModalProvider } = await import('@/modal');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const accountId = 'account-a';
    const backupConfiguration = (environmentId: string) => DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
        destinationRef: { pluginId: 'com.acme.backups', localId: 'archive' }, occurrenceId: 'archive', config: { path: '/backups' },
        credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
        ownership: { environmentId, prefix: '' }, retention: { kind: 'keep', daily: 14 },
        sources: [{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }] });
    const environmentIds = ['environment-backups', 'environment-archive'];
    const environments = new Map<string, MachineBackedDeploymentEnvironmentHeaderFixtureV1>();
    const events: string[] = [];
    let controller: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
    let archiveAvailable = false;
    let failedArchiveReads = 0;
    let recoveredArchiveReads = 0;
    const serverUrl = 'https://backup-retry.example.test';
    const serverIdentityId = `srv_${'7'.repeat(32)}`;
    home = await createSecretSettingsTestHarness({ serverUrl, serverIdentityId, accountId,
        token: createAccountTokenForTests(accountId, { currentAccount: true }), settings: settingsParse({ secrets: [] }), handleRequest: async (path, init) => {
        if (path === '/v1/account/saved-secrets/resources/update') {
            events.push('replace');
            if (!environmentIds.every(id => events.includes(id))) {
                return Response.json({ error: 'backup_rekey_required',
                    backups: environmentIds.map(environmentId => ({ environmentId, role: 'repositoryPassword' })),
                    hasOtherBackups: false }, { status: 409 });
            }
        }
        for (const [id, environment] of environments) {
            if (path.split('?')[0] !== `/v1/deployments/environments/${id}`) continue;
            if (id === 'environment-archive') {
                if (!archiveAvailable) {
                    failedArchiveReads++;
                    return Response.json({ error: 'deployment_read_failed' }, { status: 503 });
                }
                recoveredArchiveReads++;
            }
            const targetLink = createDeploymentTargetLinkHeaderV1({ id: environment.runtimeTargetLinkId,
                environmentId: id, machines: ['machine-a'],
                members: [{ machineId: 'machine-a', installationId: 'backup-installation', state: 'active' }] });
            return Response.json({ ok: true, environment, targetLinks: [targetLink] });
        }
        return controller ? await controller.handle(new URL(path, serverUrl), init) ?? null : null;
    } });
    const account = await captureLazyActionAccountContext(home.scope.serverId);
    try {
        for (const [index, id] of environmentIds.entries()) {
            const environment = createDeploymentEnvironmentHeaderV1({
                id, serverId: home.scope.serverId, owner: { kind: 'account', accountId: home.scope.accountId },
                createdByAccountId: home.scope.accountId, contentArtifactId: `artifact-${id}`, revision: index + 3,
            });
            environments.set(id, environment);
            const detail = createDeploymentEnvironmentDetailV1({ environment });
            await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: id },
                body: JSON.stringify({ ...detail.content, name: id, backup: backupConfiguration(id) }) });
        }
    } finally { account.dispose(); }

    controller = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: home.scope.accountId,
        machineId: 'machine-a', installationId: 'backup-installation', actionId: 'deployments.backups.configure', tokenEpoch: 0,
        execute: raw => {
            const input = DeploymentBackupConfigureInputV1Schema.parse(raw);
            const environment = environments.get(input.environmentId)!;
            expect(input.expectedRevision).toBe(environment.revision);
            if (input.intent !== 'rekeyAndSave') throw new Error('Expected re-key');
            expect(home!.creations).toHaveLength(1);
            expect(input.replacement).toEqual({ ref: `happier:shared-secret:v1:${home!.creations[0]!.resourceId}`, resourceRevision: 1 });
            events.push(environment.id);
            return { kind: 'configured', environmentId: environment.id, revision: environment.revision + 1, configuration: backupConfiguration(environment.id) };
        } });
    const { entry } = await home.addOwnerResource();
    const screen = await renderSecretPage(entry.ref, <ModalProvider />);
    await waitForSecretPage(entry.ref, screen);
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:rotate`);
    await act(async () => screen.changeTextByTestId(`saved-secret:${entry.ref}:edit-input`, 'synthetic-replacement'));
    // Replace stays pending until the person closes the review, so start it without awaiting its result.
    await act(async () => { void screen.pressByTestId(`saved-secret:${entry.ref}:edit-save`); });
    await vi.waitFor(() => {
        expect(screen.findByTestId('secrets.backup-rekey.start')).not.toBeNull();
        expect(screen.getTextContent()).toContain('environment-backups');
    });
    await screen.pressByTestIdAsync('secrets.backup-rekey.start');
    await vi.waitFor(() => expect(screen.findByTestId('secrets.backup-rekey.partial')).not.toBeNull());
    expect(events).toEqual(['replace', 'environment-backups']);
    expect(failedArchiveReads).toBeGreaterThan(0);
    expect(home.creations).toHaveLength(1);
    expect(home.updates).toHaveLength(0);

    const archive = environments.get('environment-archive')!;
    environments.set(archive.id, { ...archive, revision: archive.revision + 1 });
    archiveAvailable = true;
    await screen.pressByTestIdAsync('secrets.backup-rekey.retry');
    await vi.waitFor(() => expect(recoveredArchiveReads).toBeGreaterThan(0));
    await vi.waitFor(() => expect(events).toEqual(['replace', ...environmentIds, 'replace']));
    await vi.waitFor(() => expect(screen.findByTestId('secrets.backup-rekey.finished')).not.toBeNull());
    expect(home.creations).toHaveLength(1);
    expect(home.updates).toHaveLength(1);
    await screen.pressByTestIdAsync('secrets.backup-rekey.cancel');
    await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${entry.ref}:edit-input`)).toBeNull());
});

it.each([false, true])('confirms unreadable-reference consequences before deletion: %s', async accepted => {
    const { ManagedMachinePresetV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    let censusRead = false;
    const seenPaths = new Set<string>();
    home = await createSecretSettingsTestHarness({ mode: 'e2ee', serverIdentityId: 'srv_secret_delete_cause',
        settings: settingsParse({ secrets: [] }), handleRequest: async path => {
            seenPaths.add(path.split('?')[0]!);
            if (path !== machinePresetActionEndpointPathV1('machines.presets.list')) return null;
            censusRead = true;
            return Response.json({ kind: 'listed', presets: [ManagedMachinePresetV1Schema.parse({
                id: 'unreadable-team-preset', homeId: 'srv_secret_delete_cause', revision: 1,
                owner: { kind: 'team', teamId: 'team-a' }, contentEncryptionMode: 'e2ee',
                content: { t: 'encrypted', c: Buffer.alloc(64).toString('base64') }, recipients: [],
            })] });
        } });
    const { entry } = await home.addOwnerResource('e2ee');
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    expect(getStorage().getState().settingsScope).toEqual(home.scope);
    expect(getStorage().getState().settingsVersion).not.toBeNull();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime?.isCurrent()).toBe(true);
    expect(screen.findByTestId(`saved-secret:${entry.ref}:delete`)?.props.accessibilityState?.disabled).not.toBe(true);
    confirm.mockResolvedValueOnce(accepted);
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:delete`);
    await waitForHomeGovernance(() => expect(censusRead).toBe(true));
    await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0]![1]).toContain('1');
    await waitForHomeGovernance(() => expect(home?.deletes).toHaveLength(accepted ? 1 : 0));
    expect(alert).not.toHaveBeenCalled();
    expect(home.resources).toHaveLength(accepted ? 0 : 1);
});

it.each([
    { mode: 'plain', stale: 'revision' },
    { mode: 'e2ee', stale: 'settings' },
    { mode: 'e2ee', stale: 'references' },
] as const)('deletes a pushed $mode creation without reloading with stale $stale', async ({ mode, stale }) => {
    let conflict = stale === 'references';
    home = await createSecretSettingsTestHarness({ mode, settings: settingsParse({ secrets: [] }), handleRequest: async path => {
        if (path !== '/v1/account/saved-secrets/resources/delete' || !conflict) return null;
        conflict = false;
        home!.replaceSettings(home!.persistedSettings, { version: 2, publish: false });
        return Response.json({ error: 'references_conflict' }, { status: 409 });
    } });
    const ref = 'happier:shared-secret:v1:resource-a';
    const screen = await renderSecretPage(ref);
    await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(home!.scope)).toMatchObject({ status: 'ready', data: [] }));
    // The other client creates while this page is mounted. Its Home change must reach this subscriber.
    await act(async () => {
        await home!.addOwnerResource();
        publishHomeAccountChange(home!.scope.serverId, ['resource-a'], { changeKinds: ['savedSecretResource'] });
    });
    await waitForSecretPage(ref, screen);
    const resource = home.resources[0]!;
    if (!('resourceId' in resource)) throw new Error('Expected the created resource');
    expect(resource.entry.revision).toBe(3);
    if (stale === 'revision') {
        // A later receipt has not reached the page yet.
        home.resources[0] = { ...resource, entry: { ...resource.entry, revision: 4 } };
    } else if (stale === 'settings') {
        // Agent activity can advance Settings before this client receives that push.
        home.replaceSettings(home.persistedSettings, { version: 2, publish: false });
    }
    await screen.pressByTestIdAsync(`saved-secret:${ref}:delete`);
    await vi.waitFor(() => expect(home?.deletes).toHaveLength(1));
    expect(home.deletes[0]).toMatchObject({ expectedRevision: stale === 'revision' ? 4 : 3,
        expectedSettingsVersion: stale === 'revision' ? 1 : 2 });
    // The Action policy owns whether to ask; currentness recovery must never ask twice.
    expect(confirm.mock.calls.length).toBeLessThanOrEqual(1);
    expect(alert).not.toHaveBeenCalled();
    expect(home.resources).toHaveLength(0);
    expect(home.settingsWrites).toHaveLength(0);
});

it.each([
    { status: 409, error: 'resource_changed', attempts: 2 },
    { status: 409, error: 'references_conflict', attempts: 2 },
    { status: 403, error: 'forbidden', attempts: 1 },
])('settles a persistent $error refusal without looping or repeating confirmation', async ({ status, error, attempts }) => {
    let deletes = 0;
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
        if (path !== '/v1/account/saved-secrets/resources/delete') return null;
        deletes += 1;
        return Response.json({ error }, { status });
    } });
    const { entry } = await home.addOwnerResource();
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:delete`);
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(deletes).toBe(attempts);
    expect(confirm.mock.calls.length).toBeLessThanOrEqual(1);
    expect(home.resources).toHaveLength(1);
    expect(home.deletes).toHaveLength(0);
});

it('names the Provider connection in a deletion refusal without exposing its binding path', async () => {
    // fea9fbcfd45: on a Plain Account the Home decides whether a secret is in use.
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path =>
        path === '/v1/account/saved-secrets/resources/delete' ? Response.json({ error: 'resource_in_use' }, { status: 400 }) : null });
    const { entry } = await home.addOwnerResource();
    const { ProviderConnectionsCatalogV1Schema, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } = await import(
        '@happier-dev/protocol/providers/connections/connectionRowsV1');
    const { buildCustomProviderTemplate, createCustomProviderDraft } = await import('@/providers/authoring/state');
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{
        v: 1, id: 'pc_work', source: { kind: 'custom', template: buildCustomProviderTemplate({
            ...createCustomProviderDraft('openai-chat'), name: 'Studio models', baseUrl: 'https://models.example.test/v1',
        }) }, role: 'named', displayName: 'Studio models', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
    }], secretBindingsByConnectionId: { pc_work: { account: { apiKey: entry.ref } } } });
    home.catalogRows.set(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, {
        status: 'present', revision: 1, content: { t: 'plain', v: catalog },
    });
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    await screen.pressByTestIdAsync(`saved-secret:${entry.ref}:delete`);
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    const body: string = alert.mock.calls.at(-1)![1];
    expect(body).toContain('Studio models');
    expect(body).not.toContain('secretBindingsByConnectionId');
    expect(body).not.toContain('pc_work');
    expect(home.deletes).toHaveLength(0);
});

it('asks each catalog owner for what the Used by census needs when a secret page opens cold', async () => {
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
    const { entry } = await home.addOwnerResource();
    const census = ['/v1/account/entity-rows/mcp', '/v1/account/entity-rows/acp', '/v1/account/entity-rows/provider-connections',
        '/v1/account/entity-rows/connected-accounts/configurations', '/v1/account/entity-rows/connected-accounts/purposes'];
    const reads = (path: string) => home!.request.mock.calls.filter(([input]) => new URL(String(input), 'http://home.test').pathname === path).length;
    const screen = await renderSecretPage(entry.ref);
    await waitForSecretPage(entry.ref, screen);
    await vi.waitFor(() => expect(census.filter((path) => reads(path) === 0)).toEqual([]));
});

// Native filesystem classes are an OS boundary, not part of this source-driven UI journey.
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);

/** A secret's own page is the route's `secret`, as when the Credentials rail or the Secrets list opens it. */
async function renderSecretPage(ref: string, modalHost?: React.ReactElement<{ children?: React.ReactNode }>) {
    (await import('expo-router')).router.setParams({ secret: ref });
    const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
    const page = <SecretsSettingsScreen />;
    return renderScreen(modalHost ? React.cloneElement(modalHost, {}, page) : page);
}

async function waitForSecretPage(ref: string, screen: Awaited<ReturnType<typeof renderScreen>>) {
    await vi.waitFor(() => expect(screen.findAll(node => node.props.testID === `saved-secret:${ref}:page-header`).length).toBeGreaterThan(0));
}

async function selectSecretConversion(screen: Awaited<ReturnType<typeof renderScreen>>, ref: string) {
    const menu = await vi.waitFor(() => {
        const action = screen.findAllByType(PageHeaderMenu)
            .find(node => node.props.triggerTestID === `saved-secret:${ref}:more`)?.props.actions
            .find((item: React.ComponentProps<typeof PageHeaderMenu>['actions'][number]) => item.id === 'convert');
        expect(action).toBeDefined();
        return action!;
    });
    await act(async () => { await menu.onSelect(); });
}
