// @vitest-environment jsdom
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sealPrivateLabelV1, projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';

// Use the browser renderer for native styles and keep the credential and label owners real.
installTokenStorageWebPlatformMocks({
    reactNative: () => vi.importActual<typeof import('react-native-web')>('react-native-web'),
});
const { createPluginUiTestkit, createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
const { PluginUiHostPresentationScope } = await import('@happier-dev/plugin-ui/advanced');
const { projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
const { createPluginUiRnwSemanticSurfaceAdapter } = await import('@happier-dev/plugin-ui/testing');
const { act, flushHookEffects } = await import('@/dev/testkit');
const { teamGroupNameBinding } = await import('@/sync/ops/teams/teamGroupLabels');
const { DESIGN_ACTION_IDS } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
const { renderSurface: renderProject } = await import('../../../../../../packages/plugins/design/src/ui/native/ProjectDesignSurface');
const { createPluginUiPrivatePresentationHost } = await import('./pluginUiPrivatePresentationHost');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');

let page: PluginUiTestkit | undefined;
let restoreLocks: (() => void) | undefined;
beforeEach(() => { restoreLocks = installWebLockManagerMock().restore; });
afterEach(async () => {
    try { if (page) await act(async () => page!.dispose()); }
    finally { page = undefined; restoreLocks?.(); document.body.replaceChildren(); }
});

it('opens native Project Group audience names through the admitted Account and withdraws them when it retires', async () => {
    const home = await upsertServerProfile({ serverUrl: 'https://project-group-viewer.test', name: 'Project viewer Home' });
    const otherHome = await upsertServerProfile({ serverUrl: 'https://project-group-custodian.test', name: 'Other Home' });
    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: createAccountTokenForTests('project-viewer') });
    await TokenStorage.setCredentialsForServerUrl(otherHome.serverUrl, { serverId: otherHome.id }, { token: createAccountTokenForTests('custodian') });
    const admitted = await resolveServerCredentialAccountScope(home.id);
    if (admitted.kind !== 'bound') throw new Error('Expected the Project viewer Account to bind');
    const lifetime = captureServerCredentialAccountScopeLifetime(admitted);
    expect(lifetime.scope.accountId).toBe('project-viewer');
    const groupId = 'launch-reviewers';
    // The canonical codec produces the keyless plain projection; native never reads or formats this envelope.
    const stored = sealPrivateLabelV1({ mode: 'plain', binding: teamGroupNameBinding(groupId), value: 'Launch reviewers' });
    const label = projectPrivateLabelForRecipientV1({ stored, recipientAccountId: lifetime.scope.accountId });
    const target = { kind: 'project', projectKey: 'landing' } satisfies SurfaceContext['target'];
    const host = createPluginUiPrivatePresentationHost(undefined, { automations: {
        accountLifetime: lifetime, target, isCurrent: lifetime.isCurrent,
    } });
    const calls: string[] = [];
    await act(async () => {
        page = await createPluginUiTestkit({
            identity: { instanceId: 'project-group-names', mountNonce: 'project-group-mount' },
            authorPlugin: { id: 'happier.design', version: '0.0.0' },
            surface: context => {
                const project = renderProject(context);
                if (project !== null && !React.isValidElement(project)) throw new Error('Expected a React project surface');
                return <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)} presentationHost={host}>
                    {project}
                </PluginUiHostPresentationScope>;
            },
            surfaceContext: createSurfaceContextFixture({ target, accountScope: lifetime.scope, colorScheme: 'light' }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: {
                // The external mounted Host Action transport supplies the server's already-authorized summary.
                executeAction: ({ action }): JsonValue => {
                    const id = typeof action === 'string' ? action : action.localId;
                    calls.push(id);
                    if (id === SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.list) return { folders: [{
                        id: 'release-assets', name: 'Release assets', parentId: null, projectKey: 'landing',
                        ownerAccountId: 'project-viewer', access: 'owner', summary: { itemCount: 2, audience: [
                            { principal: { kind: 'team', teamId: 'design' }, display: { name: 'Design team' } },
                            { principal: { kind: 'group', teamId: 'design', groupId }, display: { name: null },
                                groupName: { kind: 'available', label } },
                        ] },
                    }] };
                    if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                    if (id === 'artifact.list') return { items: [] };
                    throw new Error(`Unexpected Project Action: ${id}`);
                },
            },
        });
    });
    // Wait only for genuine transport/list hydration; the missing opened label below is a direct assertion.
    await vi.waitFor(() => expect(document.body.textContent).toContain('Release assets'));
    await flushHookEffects();
    expect(calls).toContain(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.list);
    expect(document.body.textContent).toContain('Release assets');
    expect(document.body.textContent).toContain('2 items');
    expect(document.body.textContent).toContain('Design team');
    // RED on the unfixed native candidate: the projection object is rendered as [object Object].
    expect(document.body.textContent).toContain('Launch reviewers');

    await act(async () => {
        await TokenStorage.setCredentialsForServerUrl(otherHome.serverUrl, { serverId: otherHome.id },
            { token: createAccountTokenForTests('other-replacement') });
    });
    await flushHookEffects();
    expect(document.body.textContent).toContain('Launch reviewers');
    expect(document.body.textContent).toContain('Design team');

    await act(async () => {
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id },
            { token: createAccountTokenForTests('viewer-replacement') });
    });
    await flushHookEffects();
    expect(lifetime.isCurrent()).toBe(false);
    expect(document.body.textContent).not.toContain('Launch reviewers');
    expect(document.body.textContent).toContain('Design team');
});
