import { createElement, Fragment } from 'react';
import { renderScreen } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import {
    DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1,
    DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, deploymentVersionWriteHttpPathV1,
    DeploymentVersionSaveInputV1Schema, DeploymentVersionStartInputV1Schema,
    type DeploymentVersionDraftV1, type DeploymentVersionServingV1,
} from '@happier-dev/protocol';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import {
    DEPLOYMENT_VERSION_HISTORY_HTTP_PATH_V1, DeploymentVersionHistoryInputV1Schema, DeploymentVersionHistoryResultV1Schema,
    DeploymentVersionListInputV1Schema, DeploymentVersionListResultV1Schema, DeploymentVersionMoveStepInputV1Schema, DeploymentVersionSetAudienceInputV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { PROJECT_SOURCES_READ_BATCH_PATH_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { encodeBase64 } from '@/encryption/base64';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true, confirmResult: true,
}).module);
const navigation = vi.hoisted(() => ({ push: vi.fn(), external: vi.fn(), openSurface: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation', () => ({
    usePluginSurfaceDestinationNavigationBinding: () => ({ openSurface: navigation.openSurface }),
}));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({ useRouter: () => ({ push: navigation.push }) }));
vi.mock('@/utils/url/requestOpenExternalUrl', () => ({ requestOpenExternalUrlResult: navigation.external }));
import { prepareDeploymentTestStart, privateTestDraft } from './testStartComparison';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const { VersionDesignLink } = await import('./TestLinks');
const { useDeploymentTestLinks } = await import('./useDeploymentTestLinks');
const { createDeploymentReadTransport } = await import('../deploymentReadTransport');
const { useDeploymentChanges, useDeploymentVersionActions } = await import('./useDeploymentVersions');
const { usePageEditorRecordSource } = await import('@/components/browser/pageEditor/usePageEditorRecordSource');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

describe('the Deployment Changes Home read', () => {
    beforeEach(() => homes.reset());
    afterEach(() => standardCleanup());

    it.each(['counted', 'askable', 'legacy'] as const)('reads deployment changes on a %s Home', async generation => {
        const accountId = 'ask-reader';
        const serverId = await homes.addHome({ name: 'Versions', serverUrl: 'https://version-ask.test',
            serverIdentityId: `srv_${'9'.repeat(32)}`, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId, projectSourceId: 'site' };
        const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const closed = { environmentId: 'production', mayChange: false };
        homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { select: input => {
            if (!input || typeof input !== 'object' || !('includeAskable' in input)) return { body: { items: [closed] } };
            if (generation === 'legacy' || (generation === 'askable' && 'includeCountedDetails' in input)) {
                return { status: 400, body: { ok: false, error: 'deployment_invalid' } };
            }
            return { body: { items: [{ ...closed, askable: [{ key: 'offer%/new', asked: true }] }] } };
        } });
        const transport = createDeploymentReadTransport(lifetime);
        const loadRows = () => transport.listVersionRows!(scope, { signal: new AbortController().signal });
        expect(await loadRows()).toMatchObject({ ok: true, value: {
            closedEnvironmentIds: ['production'],
            askableVersionsByEnvironment: generation === 'legacy' ? undefined : { production: [{ key: 'offer%/new', asked: true }] },
        } });
    });

    it.each(['plain', 'e2ee'] as const)('keeps a refused %s Team draft private through Page Editor Save', async mode => {
        const accountId = 'team-deployer';
        const projectSourceId = 'team-project';
        const environmentId = 'team-preview';
        const owner = { kind: 'team' as const, teamId: 'team-a' };
        const serverIdentityId = `srv_${'4'.repeat(32)}`;
        const home = { name: 'Team Home', serverUrl: 'https://team-save.test', serverIdentityId, accountId, currentAccount: true };
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const serverId = mode === 'e2ee'
            ? (await addSealingAccountHomeForTests(homes, {
                ...home, credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') },
            })).serverId
            : await homes.addHome({ ...home, accountEncryptionMode: 'plain' });
        const environment = createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId, owner });
        homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, {
            body: { ok: true, environment, targetLinks: [] },
        });
        const lifetime: ServerAccountScopeLifetime = {
            scope: { serverId, accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
        };
        homes.answer(serverId, `/v1/projects/sources/${projectSourceId}`, { body: {
            ok: true, canManage: false, canManageOwner: false, canManageSessionDefaults: false,
            source: { id: projectSourceId, revision: 1, name: 'Team Project', createdByAccountId: 'other', owner, audience: [] },
        } });
        await homes.setActionPolicy(serverId, ['projects.sources.read', DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1], 'ui', 'allowed');
        const draft = { name: 'Only after Save', pageAddress: 'https://site.test/shop', where: 'thisPage' as const,
            versions: [{ id: 'a' as const, entries: [] }] };
        const savePath = deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1).replace(':environmentId', environmentId);
        homes.answer(serverId, savePath, {
            select: input => {
                expect(input).toMatchObject({ environmentId, key: 'offer', expectedRevision: null });
                const [staged] = homes.requestsFor('/v1/artifacts').filter(request => request.method === 'POST');
                expect(staged?.input).not.toHaveProperty('owner.kind', 'team');
                expect(input).toMatchObject({ content: { artifactId: expect.any(String), headerVersion: 1, bodyVersion: 1 } });
                expect(input).not.toHaveProperty('draft');
                expect(staged?.input).toMatchObject({ id: (input as { content: { artifactId: string } }).content.artifactId });
                return { status: 409, body: { ok: false, error: 'deployment_conflict' } };
            },
        });
        const page = await renderHook(() => usePageEditorRecordSource(lifetime, projectSourceId, environmentId));
        try {
            await act(async () => {
                const result = await page.getCurrent()!.recordForKey('offer').save(null, draft);
                expect(result, homes.requests.map(request => request.path).join(', ')).toMatchObject({
                    kind: 'changed', failure: { errorCode: 'deployment_conflict' },
                });
            });
            expect(homes.requestsFor('/v1/artifacts').filter(request => request.method === 'POST')).toHaveLength(1);
        } finally { await page.unmount(); }
    });

    it('retries the same explanation after a failed Home read', async () => {
        const { useDeploymentVersionExplanation } = await import('./useDeploymentVersionPrivateReads');
        const accountId = 'explanation-reader';
        const serverId = await homes.addHome({ name: 'Versions', serverUrl: 'https://explanation-retry.test',
            serverIdentityId: `srv_${'6'.repeat(32)}`, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const lifetime: ServerAccountScopeLifetime = {
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
        };
        const path = '/v1/deployments/environments/prod/versions/explanation';
        let available = false;
        homes.answer(serverId, path, { select: () => available
            ? { body: { versionId: 'new', reason: 'team', groupName: null, ruleRevision: 4, ranAtMs: 100 } }
            : { status: 404, body: { ok: false, error: 'deployment_unavailable', errorCode: 'deployment_unavailable' } } });
        const read = await renderHook(() => useDeploymentVersionExplanation(lifetime,
            { environmentId: 'prod', key: 'price', path: '/', team: true }));
        await vi.waitFor(() => expect(read.getCurrent()).toMatchObject({ status: 'unavailable', code: 'deployment_unavailable' }));
        available = true;
        await act(async () => read.getCurrent().retry());
        await vi.waitFor(() => expect(read.getCurrent()).toMatchObject({
            status: 'ready', data: { versionId: 'new', reason: 'team' },
        }));
    });

    it('retains the last history and group results across revision refresh and failure', async () => {
        const { useDeploymentAudienceChoices, useDeploymentVersionHistory } = await import('./useDeploymentVersionPrivateReads');
        const accountId = 'revision-reader';
        const serverId = await homes.addHome({ name: 'Versions', serverUrl: 'https://version-refresh.test',
            serverIdentityId: `srv_${'7'.repeat(32)}`, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const lifetime: ServerAccountScopeLifetime = {
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
        };
        const items = [{ id: 'h1', atMs: 1, byName: null, kind: 'created', audience: null }];
        const groups = [{ id: 'beta', name: 'Beta' }];
        const refresh = createDeferred<void>();
        let fail = false;
        homes.answer(serverId, '/v1/deployments/environments/prod/versions/history', { select: async () => {
            if (!fail) return { body: { items } };
            await refresh.promise;
            return { status: 404, body: { ok: false, error: 'deployment_unavailable', errorCode: 'deployment_unavailable' } };
        } });
        homes.answer(serverId, '/v1/deployments/environments/prod/versions/audience-choices', { select: async () => {
            if (!fail) return { body: { groups } };
            await refresh.promise;
            return { status: 403, body: { ok: false, error: 'deployment_access_denied', errorCode: 'deployment_access_denied' } };
        } });
        const read = await renderHook(({ revision }: { revision: number }) => ({
            history: useDeploymentVersionHistory(lifetime, { environmentId: 'prod', key: 'price', revision }),
            choices: useDeploymentAudienceChoices(lifetime, { environmentId: 'prod', revision }),
        }), { initialProps: { revision: 1 } });
        await vi.waitFor(() => expect(read.getCurrent()).toMatchObject({
            history: { status: 'ready', items }, choices: { status: 'ready', groups },
        }));
        fail = true;
        await read.rerender({ revision: 2 });
        expect(read.getCurrent()).toMatchObject({ history: { status: 'loading', items }, choices: { status: 'loading', groups } });
        await act(async () => refresh.resolve());
        await vi.waitFor(() => expect(read.getCurrent()).toMatchObject({
            history: { status: 'unavailable', items }, choices: { status: 'denied', groups },
        }));
    });

    it.each(['plain', 'e2ee'] as const)('opens published versions and private drafts through a single %s Artifact batch', async mode => {
        const accountId = 'account-owner';
        const home = { name: 'Versions', serverUrl: 'https://deployment-versions.test', serverIdentityId: 'srv_deployment_versions', accountId };
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const serverId = mode === 'e2ee'
            ? (await addSealingAccountHomeForTests(homes, {
                ...home, credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') },
            })).serverId
            : await homes.addHome({ ...home, accountEncryptionMode: 'plain' });
        const scope = { serverId, accountId, projectSourceId: 'project-source' };
        const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const writer = await captureLazyActionAccountContext(serverId);
        const versions = [{ id: 'old', value: { kind: 'text', text: 'unchanged' } },
            { id: 'new', value: { kind: 'text', text: 'improved' } },
            { id: 'other', value: { kind: 'text', text: 'alternate' } }];
        const links = {
            session: { id: 'build-session', title: 'Build the offer' },
            pullRequest: { url: 'https://code.example.test/shop/pull/17', providerId: 'git.example/forge' },
            designs: [
                { versionId: 'new', ref: { serverId, artifactId: 'design-offer' },
                    revision: { headerVersion: 2, bodyVersion: 3 }, buildNumber: 5 },
                { versionId: 'other', ref: { serverId, artifactId: 'design-offer' },
                    revision: { headerVersion: 2, bodyVersion: 3 }, buildNumber: 8 },
                { versionId: 'old', ref: { serverId, artifactId: 'design-offer' },
                    revision: { headerVersion: 2, bodyVersion: 3 } },
            ],
            release: { id: 'release-offer', title: 'Offer release' },
        };
        const items = [];
        try {
            for (const [environmentId, title] of [['preview', 'Preview draft'], ['production', 'Production draft'], ['draft-only', 'Private draft']]) {
                const { artifactId, revision } = await writer.createArtifactDocument({
                    header: { environmentId, kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title },
                    body: JSON.stringify({ title, sentence: 'Only in the Artifact', choices: [{ id: 'new', name: title, sentence: null }], ...(environmentId === 'preview' ? {} : { links }) }),
                });
                items.push({ environmentId, environmentName: environmentId, production: environmentId === 'production',
                    key: 'offers/été', revision: 1, serving: environmentId === 'draft-only' ? null : { allowedOrigins: [], originalVersionId: 'old',
                        versions, rules: [{ id: 'r', versionId: 'new', kind: 'share', off: false, percent: 40 }], test: null },
                    content: { artifactId, ...revision }, changedAtMs: 1, lastAskedOnDay: null, mayChange: true,
                    latestPublication: environmentId === 'draft-only' ? null : { revision: 1, accountId, publishedAtMs: 5 },
                });
            }
        } finally { writer.dispose(); }
        homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: { items } });

        const controller = createDeploymentReadControllerV1({ scope, transport: createDeploymentReadTransport(lifetime) });
        const lease = controller.acquireChanges({ mounted: true, visible: true, focused: true });
        try {
            await lease.refresh();
            expect(lease.getSnapshot()).toMatchObject({ status: 'ready', value: { coverage: 'complete',
                drafts: [{ key: 'offers/été', environmentId: 'draft-only', title: 'Private draft', choices: [{ id: 'new', name: 'Private draft' }], links }],
                items: [{
                key: 'offers/été', title: 'Preview draft', sentence: 'Only in the Artifact',
                environments: [
                    { environmentId: 'preview', choices: [{ name: null }, { name: 'Preview draft' }, { name: null }], audience: { share: 40 }, publishedAtMs: 5, serving: items[0].serving },
                    { environmentId: 'production', choices: [{ name: null }, { name: 'Production draft' }, { name: null }], audience: { share: 40 } },
                ],
            }] } });
            const snapshot = lease.getSnapshot();
            if (snapshot.status !== 'ready' || !snapshot.value) throw new Error('Expected the Home drafts to reopen');
            const production = snapshot.value.items[0]!.environments[1]!;
            const demand = { mounted: true, visible: true, focused: true };
            const hook = await renderHook((environmentId: string) => useDeploymentTestLinks(lifetime,
                { projectSourceId: scope.projectSourceId, environmentId }, production, demand),
                { initialProps: 'production' });
            const rows = hook.getCurrent();
            expect(rows.map(({ kind, id }) => ({ kind, id }))).toEqual([
                { kind: 'session', id: links.session.id }, { kind: 'pullRequest', id: links.pullRequest.url },
                { kind: 'design', id: 'new' }, { kind: 'design', id: 'other' },
                { kind: 'design', id: 'old' }, { kind: 'release', id: links.release.id },
            ]);
            const design = rows.find(row => row.kind === 'design');
            expect(design).toMatchObject({ versionId: 'new', built: true, title: 'Production draft' });
            navigation.openSurface.mockClear();
            const screen = await renderScreen(createElement(Fragment, null, ...['new', 'other', 'old'].map(versionId =>
                createElement(VersionDesignLink, { key: versionId, links: rows, versionId }))));
            try {
                await act(async () => { screen.pressByTestId('visitor-links.design.new'); });
                await act(async () => { screen.pressByTestId('visitor-links.design.other'); });
                await act(async () => { screen.pressByTestId('visitor-links.design.old'); });
            } finally { await screen.unmount(); }
            expect(navigation.openSurface.mock.calls).toEqual([5, 8].map(number => [
                { destination: { pluginId: 'happier.design', localId: 'design-studio' },
                    subPath: 'work/design-offer', input: { built: { number } } },
                scope,
            ]));
            expect(navigation.push).toHaveBeenLastCalledWith(expect.stringMatching(/^\/artifacts\/design-offer\?.*bodyVersion=3/));
            rows.find(row => row.kind === 'session')?.open();
            rows.find(row => row.kind === 'pullRequest')?.open();
            rows.find(row => row.kind === 'release')?.open();
            expect(navigation.push.mock.lastCall?.[0]).toContain('deployment=release-offer');
            expect(navigation.push.mock.calls.at(-2)?.[0]).toContain('/session/build-session?');
            expect(navigation.external).toHaveBeenCalledWith(links.pullRequest.url, { serverId, expectedAccountId: accountId });
            await hook.rerender('preview');
            expect(hook.getCurrent()).toEqual([]);
            expect(homes.requests.filter(request => request.path === DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toHaveLength(1);
            expect(homes.requests.filter(request => request.path === '/v1/artifacts/read')).toHaveLength(1);
        } finally {
            lease.release();
            controller.retire();
        }
    });

    it('uses private Environment titles for published changes and drafts once their names arrive', async () => {
        const accountId = 'names-reader';
        const homeId = `srv_${'8'.repeat(32)}`;
        const projectSourceId = 'project-source';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const { serverId } = await addSealingAccountHomeForTests(homes, {
            name: 'Versions', serverUrl: 'https://deployment-version-names.test', serverIdentityId: homeId, accountId,
            credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') },
        });
        const writer = await captureLazyActionAccountContext(serverId);
        const namesReady = createDeferred<void>();
        try {
            const environments = await Promise.all([['preview', 'Private Preview'], ['draft', 'Private Draft Environment']]
                .map(async ([id, title]) => {
                    const environment = createDeploymentEnvironmentHeaderV1({ id, serverId: homeId, projectSourceId,
                        owner: { kind: 'account', accountId }, contentArtifactId: `env-${id}` });
                    const { revision } = await writer.createArtifactDocument({ artifactId: environment.contentArtifactId,
                        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title }, body: '{}' });
                    return { ...environment, contentHeaderVersion: revision.headerVersion, contentBodyVersion: revision.bodyVersion };
                }));
            const pageAddress = 'https://draft-page.test/offer';
            const draft = await writer.createArtifactDocument({
                header: { environmentId: 'draft', kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: 'Private draft' },
                body: JSON.stringify({
                    title: 'Private draft', sentence: null, choices: [],
                    pageEditor: { pageAddress, where: 'thisPage', versions: [{ id: 'a', entries: [] }] },
                }),
            });
            const serving: DeploymentVersionServingV1 = { originalVersionId: 'original',
                versions: [{ id: 'original', value: { kind: 'text', text: 'Original' } }],
                rules: [{ id: 'all', kind: 'everyone', off: false, versionId: 'original' }], allowedOrigins: [], test: null };
            const published = { mayChange: true, revision: 1, changedAtMs: 1, production: false, lastAskedOnDay: null,
                key: 'preview-flag', environmentId: 'preview', environmentName: 'preview', serving, content: null };
            homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: { items: [published,
                { ...published, key: 'public-flag', environmentId: 'prod', environmentName: 'Public Production' },
                { ...published, key: 'draft-flag', environmentId: 'draft', environmentName: 'draft', serving: null,
                    content: { artifactId: draft.artifactId, ...draft.revision } },
            ] } });
            homes.answer(serverId, '/v1/deployments/environments', { select: async () => {
                await namesReady.promise;
                return { body: { ok: true, coverage: 'complete', nextCursor: null, items: environments } };
            } });
            const demand = { mounted: true, visible: true, focused: true };
            const read = await renderHook(() => useDeploymentChanges(writer.accountLifetime, { projectSourceId }, demand));
            try {
                await vi.waitFor(() => expect(read.getCurrent().status).toBe('ready'));
                const change = (key: string) => read.getCurrent().items.find(item => item.key === key);
                expect(change('preview-flag')?.environments[0]?.environmentName).toBe('preview');
                expect(read.getCurrent().drafts[0]).toMatchObject({ environmentName: 'draft', pageAddress });
                const publicChange = change('public-flag');
                expect(publicChange?.environments[0]?.environmentName).toBe('Public Production');

                await act(async () => namesReady.resolve());
                await vi.waitFor(() => {
                    expect(change('preview-flag')?.environments[0]?.environmentName).toBe('Private Preview');
                    expect(read.getCurrent().drafts[0]?.environmentName).toBe('Private Draft Environment');
                });
                expect(change('public-flag')).toBe(publicChange);
            } finally {
                namesReady.resolve();
                await read.unmount();
            }
        } finally { writer.dispose(); }
    });

    it.each([
        { operation: 'saveDraft', published: false, available: true },
        { operation: 'saveDraft', published: true, available: true },
        { operation: 'save', published: false, available: true },
        { operation: 'save', published: true, available: true },
        { operation: 'start', published: true, available: true },
        { operation: 'save', published: true, available: false },
        { operation: 'saveDraft', published: true, available: false },
        { operation: 'start', published: true, available: false },
    ] as const)('preserves the sealed page edits on $operation (published=$published, readable=$available)', async ({ operation, published, available }) => {
        const accountId = 'page-edit-writer';
        const projectSourceId = 'page-edit-project';
        const environmentId = 'page-edit-environment';
        const key = 'offers';
        const serverIdentityId = `srv_${'5'.repeat(32)}`;
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const { serverId } = await addSealingAccountHomeForTests(homes, {
            name: 'Page edits', serverUrl: 'https://deployment-page-edits.test', serverIdentityId, accountId,
            credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') },
        });
        const writer = await captureLazyActionAccountContext(serverId);
        const owner = { kind: 'account', accountId } as const;
        const source = { ok: true, canManage: true, source: { id: projectSourceId, revision: 1, name: 'Offers',
            owner, audience: [], createdByAccountId: accountId } };
        homes.answer(serverId, PROJECT_SOURCES_READ_BATCH_PATH_V1, { body: { results: [{ sourceId: projectSourceId, result: source }] } });
        homes.answer(serverId, `/v1/projects/sources/${projectSourceId}`, { body: source });
        homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, { body: { ok: true, targetLinks: [],
            environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId, owner }) } });

        const choices = [
            { id: 'today', name: 'Today', sentence: null },
            { id: 'a', name: 'Offer', sentence: null },
        ];
        const pageEditor: NonNullable<DeploymentVersionDraftV1['pageEditor']> = {
            pageAddress: 'https://page.test/offer', where: 'thisPage',
            versions: [{ id: 'a', entries: [{ id: 'edit', by: { kind: 'person' }, hidden: false, device: 'both',
                partKind: null, partName: null, payload: { kind: 'css', text: 'main { color: red }' } }] }],
        };
        const before = await writer.createArtifactDocument({
            header: { environmentId, kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: 'Private page' },
            body: JSON.stringify({ title: 'Private page', sentence: null, choices, pageEditor }),
        });
        const serving: DeploymentVersionServingV1 = { originalVersionId: 'today',
            versions: choices.map(({ id, name }) => ({ id, value: { kind: 'text', text: name } })), rules: [
                { id: 'rollout', versionId: 'today', kind: 'everyone', off: false },
            ], allowedOrigins: [], test: null };
        let rowRevision = 1;
        let content = { artifactId: before.artifactId, ...before.revision };
        if (!available) content = { ...content, bodyVersion: content.bodyVersion + 1 };
        homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, {
            select: () => ({ body: { items: [{ environmentId, environmentName: 'Preview', production: false, key,
                revision: rowRevision, changedAtMs: rowRevision, lastAskedOnDay: null, mayChange: true,
                serving: published || (operation === 'save' && rowRevision > 1) ? serving : null, content }] } }),
        });
        const action = operation === 'start' ? DEPLOYMENT_VERSION_START_ACTION_ID_V1 : DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1;
        const writePath = deploymentVersionWriteHttpPathV1(action).replace(':environmentId', environmentId);
        homes.answer(serverId, writePath, {
            select: input => {
                const replacement = operation === 'start'
                    ? DeploymentVersionStartInputV1Schema.parse(input).counted?.content
                    : DeploymentVersionSaveInputV1Schema.parse(input).content;
                if (!replacement) throw new Error('Expected the rewritten private draft');
                content = replacement;
                const write = { environmentId, key, revision: ++rowRevision };
                return { body: operation === 'start'
                    ? { ...write, testId: 'offer-test', round: 1, allocationRevision: write.revision }
                    : write };
            },
        });
        await homes.setActionPolicy(serverId, [action, 'projects.sources.read'], 'ui', 'allowed');
        const demand = { mounted: true, visible: true, focused: true };
        try {
            const open = await renderHook(() => ({
                read: useDeploymentChanges(writer.accountLifetime, { projectSourceId }, demand),
                actions: useDeploymentVersionActions(writer.accountLifetime, projectSourceId),
            }));
            try {
                await vi.waitFor(() => expect(open.getCurrent().read.status).toBe(available ? 'ready' : 'unavailable'));
                const { actions, read } = open.getCurrent();
                if (available) {
                    expect(published ? read.items[0]?.title : read.drafts[0]?.title).toBe('Private page');
                } else {
                    expect(read.items[0]?.environments[0]?.revision).toBe(1);
                    expect(read.failure?.code).toBe('deployment_content_unavailable');
                }
                await act(async () => {
                    const address = { environmentId, key, expectedRevision: 1 };
                    const expected = available ? { status: 'done' } : {
                        status: 'changedMeanwhile', code: 'deployment_conflict',
                        failure: { failureCause: { phase: 'deployment.artifact.revision' } },
                    };
                    if (operation === 'saveDraft') {
                        expect(await actions.saveDraft({ ...address, draft: { title: 'Renamed', sentence: null, choices } }))
                            .toMatchObject(expected);
                    } else if (operation === 'save') {
                        expect(await actions.save({ ...address, draft: { key, title: 'Renamed', sentence: null,
                            choices: choices.map((choice, index) => ({ ...choice, value: serving.versions[index]!.value })) } }))
                            .toMatchObject(expected);
                    } else {
                        const shares = choices.map(({ id }) => ({ versionId: id, percent: 50 }));
                        const prepared = prepareDeploymentTestStart({
                            goal: { title: 'Purchases', event: 'purchase', condition: null, count: 'often', withinDays: 2 },
                            also: [], limits: [], participation: 100, smallest: 0, startsAtMs: null, weeks: 2, decides: 'person',
                        }, shares, null, 1766831400000)!;
                        const change = read.items[0]!;
                        const version = change.environments[0]!;
                        expect(await actions.start({ ...address, shares, newVisitorsUntilMs: prepared.dates.newVisitorsUntilMs,
                            resultOnMs: prepared.dates.resultOnMs,
                            counted: { kind: 'hosted', plan: prepared, privateDraft: privateTestDraft(change, version, version.pageAddress) } }))
                            .toMatchObject(expected);
                    }
                });
                if (!available) {
                    expect(homes.requestsFor(writePath)).toHaveLength(0);
                    return;
                }
                const reopened = await writer.readArtifactContent(content.artifactId);
                expect(JSON.parse(String(reopened?.body))).toMatchObject({
                    title: operation === 'start' ? 'Private page' : 'Renamed', pageEditor,
                });
            } finally { await open.unmount(); }
        } finally { writer.dispose(); }
    });

    it('starts, reopens, stops, and retains Home refusals through the App Action front door', async () => {
        const accountId = 'effect-owner';
        const projectSourceId = 'effect-project';
        const serverIdentityId = `srv_${'5'.repeat(32)}`;
        const serverId = await homes.addHome({ name: 'Effect Home', serverUrl: 'https://deployment-effects.test',
            serverIdentityId, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const scope = { serverId, accountId };
        const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const environmentId = 'effect-environment';
        const key = 'offers/été';
        const environment = createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId,
            owner: { kind: 'account', accountId } });
        homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, {
            body: { ok: true, environment, targetLinks: [] },
        });
        await homes.setActionPolicy(serverId, [DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1], 'ui', 'allowed');
        const writer = await captureLazyActionAccountContext(serverId);
        let content;
        try {
            const { artifactId, revision } = await writer.createArtifactDocument({
                header: { environmentId, kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: 'Reopen this draft' },
                body: JSON.stringify({ title: 'Reopen this draft', sentence: null, choices: [{ id: 'new', name: 'Challenger', sentence: null }] }),
            });
            content = { artifactId, ...revision };
        } finally { writer.dispose(); }
        const shares = [{ versionId: 'old', percent: 50 }, { versionId: 'new', percent: 50 }];
        let revision = 1;
        const serving: DeploymentVersionServingV1 = { originalVersionId: 'old', versions: [
            { id: 'old', value: { kind: 'text', text: 'unchanged' } },
            { id: 'new', value: { kind: 'text', text: 'improved' } },
        ], rules: [{ id: 'rollout', versionId: 'old', kind: 'everyone', off: false }], allowedOrigins: [], test: null };
        let test: DeploymentVersionServingV1['test'] = null;
        let off = false;
        let denied = false;
        homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, {
            select: () => ({ body: { items: [{ environmentId, environmentName: 'Preview', production: false, key, revision,
                serving: { ...serving, rules: serving.rules.map(rule => ({ ...rule, off })), test }, content, changedAtMs: revision, lastAskedOnDay: null, mayChange: true }] } }),
        });
        const startPath = deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_START_ACTION_ID_V1).replace(':environmentId', environmentId);
        const stopPath = deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1).replace(':environmentId', environmentId);
        const success = () => ({ body: { environmentId, key, revision: ++revision } });
        homes.answer(serverId, startPath, {
            select: input => {
                if (denied) return { status: 403, body: { ok: false, error: 'deployment_access_denied' } };
                expect(input).toMatchObject({ environmentId, key, expectedRevision: 1, shares, ruleId: 'rollout' });
                expect(input).not.toHaveProperty('plan');
                expect(input).not.toHaveProperty('counted');
                test = { id: 'experiment', ruleId: 'rollout', shares, allocationRevision: 2, round: 1,
                    startedAtMs: 2, newVisitorsUntilMs: null, resultOnMs: null, state: 'running', endedAtMs: null, keptVersionId: null };
                const { body } = success();
                return { body: { ...body, testId: test.id, round: test.round, allocationRevision: test.allocationRevision } };
            },
        });
        homes.answer(serverId, stopPath, {
            select: input => {
                if (!test || input === null || typeof input !== 'object' || !('expectedRevision' in input)
                    || input.expectedRevision !== revision) return { status: 409, body: { ok: false, error: 'deployment_conflict' } };
                expect(input).toMatchObject({ environmentId, key, expectedRevision: 2 });
                test = { ...test, state: 'stopped', endedAtMs: 3 };
                off = true;
                return success();
            },
        });

        const demand = { mounted: true, visible: true, focused: true };
        const open = () => renderHook(() => ({
            read: useDeploymentChanges(lifetime, { projectSourceId }, demand),
            actions: useDeploymentVersionActions(lifetime, projectSourceId),
        }));
        const start = { environmentId, key, expectedRevision: 1, shares, newVisitorsUntilMs: null, resultOnMs: null, ruleId: 'rollout' };
        const page = await open();
        try {
            await vi.waitFor(() => expect(page.getCurrent().read.items[0]?.environments[0]?.revision).toBe(1));
            await act(async () => expect(await page.getCurrent().actions.start(start)).toMatchObject({ status: 'done' }));
            await vi.waitFor(() => expect(page.getCurrent().read.items[0]?.environments[0])
                .toMatchObject({ revision: 2, test: { state: 'running', shares } }));
        } finally { await page.unmount(); }

        const reopened = await open();
        try {
            await vi.waitFor(() => expect(reopened.getCurrent().read.items[0]).toMatchObject({
                title: 'Reopen this draft', environments: [{ revision: 2, test: { state: 'running', shares } }],
            }));
            await act(async () => expect(await reopened.getCurrent().actions.stop({ environmentId, key, expectedRevision: 2 }))
                .toMatchObject({ status: 'done' }));
            await vi.waitFor(() => expect(reopened.getCurrent().read.items[0]?.environments[0])
                .toMatchObject({ revision: 3, off: true, test: { state: 'stopped' } }));
            await act(async () => expect(await reopened.getCurrent().actions.stop({ environmentId, key, expectedRevision: 2 }))
                .toMatchObject({ status: 'changedMeanwhile', code: 'deployment_conflict', failure: { errorCode: 'deployment_conflict' } }));
            denied = true;
            await act(async () => expect(await reopened.getCurrent().actions.start({ ...start, expectedRevision: 3 }))
                .toMatchObject({ status: 'refused', reason: 'noRight', code: 'deployment_access_denied',
                    failure: { errorCode: 'deployment_access_denied' } }));
            expect(reopened.getCurrent().read.items[0]?.environments[0]).toMatchObject({ revision: 3, test: { state: 'stopped' } });
        } finally { await reopened.unmount(); }
    });

    it.each(['current', 'before-guards', 'steps-only', 'older'] as const)('reopens observations and moves the audience line through the %s Home', async generation => {
        const accountId = 'rollout-writer';
        const projectSourceId = 'rollout-project';
        const environmentId = 'rollout-environment';
        const key = 'offers';
        const serverIdentityId = `srv_${'7'.repeat(32)}`;
        const serverId = await homes.addHome({ name: 'Steps Home', serverUrl: 'https://deployment-steps.test',
            serverIdentityId, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const lifetime: ServerAccountScopeLifetime = {
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
        };
        const pathFor = (path: string) => path.replace(':environmentId', environmentId);
        const environment = createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId,
            owner: { kind: 'account', accountId } });
        homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, { body: { ok: true, environment, targetLinks: [] } });
        const rule = (percent: number) => ({ id: 'release:share', versionId: 'release', kind: 'share' as const, off: false, percent });
        const team = { id: 'release-team', versionId: 'release', kind: 'team' as const, off: false };
        const plan = { ruleId: rule(10).id, versionId: 'release', percents: [10, 50, 100] };
        const view = { ...plan, advance: 'manual' as const, hold: null };
        let row: { rules: DeploymentVersionServingV1['rules']; steps?: typeof view & {
            activeIndex: number; restore: { kind: 'off' } | { kind: 'share'; versionId: string; percent: number };
        } } = { rules: [team] };
        let revision = 1;
        const serving = {
            originalVersionId: 'original', versions: [
                { id: 'original', value: { kind: 'text', text: 'Original' } },
                { id: 'release', value: { kind: 'text', text: 'Release' } },
            ], allowedOrigins: [], test: null,
        } satisfies Omit<DeploymentVersionServingV1, 'rules'>;
        const refused = { status: 400, body: { ok: false, error: 'deployment_invalid' } };
        const readPath = DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1;
        const historyPath = pathFor(DEPLOYMENT_VERSION_HISTORY_HTTP_PATH_V1);
        const writePath = pathFor(deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1));
        const stepPath = pathFor(deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1));
        homes.answer(serverId, readPath, { select: input => {
            const parsed = DeploymentVersionListInputV1Schema.parse(input);
            if ((generation !== 'current' && parsed.includeStepGuards) || ((generation === 'steps-only' || generation === 'older') && parsed.includeAskedBy) || (generation === 'older' && parsed.includeSteps)) return refused;
            return { body: DeploymentVersionListResultV1Schema.parse({
                ...(parsed.includeSteps ? { supportsSteps: true } : {}),
                items: [{ environmentId, environmentName: 'Preview', production: false, key, revision,
                    serving: { ...serving, rules: row.rules }, content: null, changedAtMs: revision, lastAskedOnDay: null,
                    mayChange: true, ...(parsed.includeSteps && row.steps ? { steps: row.steps } : {}),
                    ...(parsed.includeAskedBy ? { askedBy: ['website', 'server'] } : {}) }],
            }) };
        } });
        homes.answer(serverId, historyPath, { select: input => {
            const parsed = DeploymentVersionHistoryInputV1Schema.parse(input);
            if ((generation !== 'current' && parsed.includeStepGuards) || (generation === 'older' && parsed.includeSteps)) return refused;
            return { body: DeploymentVersionHistoryResultV1Schema.parse({
                items: [{ id: 'history', atMs: 1, byName: null, kind: 'audience', audience: null,
                    ...(parsed.includeSteps ? { stepKind: 'stepRestored' } : {}) }],
            }) };
        } });
        let expected: { rules: typeof row.rules; steps?: typeof plan };
        let next: typeof row;
        homes.answer(serverId, writePath, { select: input => {
            const parsed = DeploymentVersionSetAudienceInputV1Schema.parse(input);
            expect(parsed.expectedRevision).toBe(revision);
            expect(parsed.rules).toEqual(expected.rules);
            expect(parsed.steps).toEqual(expected.steps);
            row = next;
            revision++;
            return { body: { environmentId, key, revision } };
        } });
        let direction: 'on' | 'back';
        homes.answer(serverId, stepPath, { select: input => {
            expect(DeploymentVersionMoveStepInputV1Schema.parse(input)).toMatchObject({ environmentId, key, expectedRevision: revision, direction });
            row = next;
            revision++;
            return { body: { environmentId, key, revision } };
        } });
        await homes.setActionPolicy(serverId, [DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1], 'ui', 'allowed');
        const { useDeploymentVersionHistory } = await import('./useDeploymentVersions');
        const demand = { mounted: true, visible: true, focused: true };
        const page = await renderHook(() => ({
            read: useDeploymentChanges(lifetime, { projectSourceId }, demand),
            history: useDeploymentVersionHistory(lifetime, { environmentId, key, revision }),
            actions: useDeploymentVersionActions(lifetime, projectSourceId),
        }));
        try {
            const version = () => page.getCurrent().read.items[0]?.environments[0];
            await vi.waitFor(() => {
                expect(version()?.revision).toBe(1);
                expect(page.getCurrent().history.status).not.toBe('loading');
            });
            expect({
                list: homes.requestsFor(readPath)[0]?.input,
                history: homes.requestsFor(historyPath)[0]?.input,
            }).toMatchObject({ list: { includeSteps: true, includeAskedBy: true, includeStepGuards: true }, history: { includeSteps: true, includeStepGuards: true } });
            expect(version()?.supportsStepGuards).toBe(generation === 'current' ? true : undefined);
            expect(version()?.askedBy).toEqual(generation === 'current' || generation === 'before-guards' ? ['website', 'server'] : []);
            expect(page.getCurrent().history).toMatchObject({ status: 'ready', code: null });
            const { planDeploymentVersionAudienceMove } = await import('./deploymentVersionAudienceRules');
            const address = () => ({ environmentId, key, expectedRevision: revision });
            const change = async (command: ReturnType<typeof planDeploymentVersionAudienceMove>, request: typeof expected, reopened: typeof row) => {
                expected = request;
                next = reopened;
                await act(async () => expect(await page.getCurrent().actions.setAudience({ ...address(), ...command })).toMatchObject({ status: 'done' }));
                expect(version()?.revision).toBe(revision);
            };
            const step = async (target: typeof direction, reopened: typeof row) => {
                direction = target;
                next = reopened;
                await act(async () => expect(await page.getCurrent().actions.moveStep({ ...address(), direction })).toMatchObject({ status: 'done' }));
                expect(version()?.revision).toBe(revision);
                expect(version()?.steps).toEqual(reopened.steps);
            };
            const move = (share: number) => planDeploymentVersionAudienceMove(version()!, { ...version()!.audience, us: true, share });
            if (generation === 'older') {
                expect(version()?.supportsSteps).toBeUndefined();
                expect(page.getCurrent().history.items[0]?.stepKind).toBeUndefined();
                expect(homes.requestsFor(readPath)[3]?.input).toMatchObject({ includeCountedDetails: true, includeAskable: true });
                expect(homes.requestsFor(readPath)[3]?.input).not.toHaveProperty('includeSteps');
                expect(homes.requestsFor(historyPath)[2]?.input).not.toHaveProperty('includeSteps');
                const rules = [team, rule(10)];
                await change(move(10), { rules }, { rules });
                return;
            }

            expect(version()?.supportsSteps).toBe(true);
            expect(page.getCurrent().history.items[0]?.stepKind).toBe('stepRestored');
            const ten = { rules: [team, rule(10)], steps: { ...view, activeIndex: 0, restore: { kind: 'off' as const } } };
            const fifty = { rules: [team, rule(50)], steps: { ...view, activeIndex: 1,
                restore: { kind: 'share' as const, versionId: 'release', percent: 10 } } };
            await change(move(10), { rules: ten.rules, steps: plan }, ten);
            expect(version()?.steps).toEqual(ten.steps);
            await step('on', fifty);
            await step('back', ten);
            await step('back', { rules: [team] });
            const between = { rules: [team, rule(30)] };
            await change(move(30), between, between);
            expect(version()?.steps).toBeUndefined();
            const all = { rules: [team, rule(100)], steps: { ...view, activeIndex: 2,
                restore: { kind: 'share' as const, versionId: 'release', percent: 30 } } };
            await change(move(100), { rules: all.rules, steps: plan }, all);
            expect(version()?.steps).toEqual(all.steps);
        } finally { await page.unmount(); }
    });

    it.each(['sent and lost', 'never sent'] as const)('settles an audience change when its answer was %s', async scenario => {
        const accountId = 'audience-writer';
        const projectSourceId = 'audience-project';
        const serverUrl = 'https://deployment-audience.test';
        const serverIdentityId = `srv_${'9'.repeat(32)}`;
        const serverId = await homes.addHome({ name: 'Audience Home', serverUrl,
            serverIdentityId, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
        const { storage } = await import('@/sync/domains/state/storage');
        const runtime = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const before = runtime.getAppliedActiveServerSnapshot();
        const wasAvailable = runtime.isAppliedActiveServerRuntimeAvailable();
        const { endpointStatus } = storage.getState();

        const lifetime: ServerAccountScopeLifetime = {
            scope: { serverId, accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
        };
        const environmentId = 'audience-environment';
        const key = 'offers';
        const environment = createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId,
            owner: { kind: 'account', accountId } });
        homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, {
            body: { ok: true, environment, targetLinks: [] },
        });
        const serving: DeploymentVersionServingV1 = { originalVersionId: 'original', versions: [
            { id: 'original', value: { kind: 'text', text: 'unchanged' } },
            { id: 'new', value: { kind: 'text', text: 'improved' } },
        ], rules: [{ id: 'rollout', versionId: 'new', kind: 'everyone', off: false }], allowedOrigins: [], test: null };
        let revision = 1;
        const readPath = DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1;
        const writePath = deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1)
            .replace(':environmentId', environmentId);
        homes.answer(serverId, readPath, {
            select: () => ({ body: { items: [{ environmentId, environmentName: 'Preview', production: false, key, revision,
                serving, content: null, changedAtMs: revision, lastAskedOnDay: null, mayChange: true }] } }),
        });
        homes.answer(serverId, writePath, {
            select: () => {
                revision++;
                return { dispatchThenFail: true };
            },
        });
        await homes.setActionPolicy(serverId, [DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1], 'ui', 'allowed');
        runtime.publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), wasAvailable);
        storage.setState({ endpointStatus: 'online' });
        const demand = { mounted: true, visible: true, focused: true };
        try {
            const page = await renderHook(() => ({
                read: useDeploymentChanges(lifetime, { projectSourceId }, demand),
                actions: useDeploymentVersionActions(lifetime, projectSourceId),
            }));
            try {
                await vi.waitFor(() => expect(page.getCurrent().read.items[0]?.environments[0]?.revision).toBe(1));
                const readsBefore = homes.requestsFor(readPath).length;
                await act(async () => {
                    if (scenario === 'never sent') storage.setState({ endpointStatus: 'offline' });
                    const result = await page.getCurrent().actions.setAudience({ environmentId, key, expectedRevision: 1,
                        audience: { us: false, people: [], groups: [], share: 10 } });
                    if (scenario === 'never sent') {
                        expect(homes.requestsFor(writePath)).toHaveLength(0);
                        expect(result).toMatchObject({ status: 'failed' });
                        expect(homes.requestsFor(readPath)).toHaveLength(readsBefore);
                    } else {
                        expect(result).toMatchObject({ status: 'answerLost', code: 'outcome_unknown',
                            failure: { errorCode: 'outcome_unknown' } });
                        expect(homes.requestsFor(writePath)).toHaveLength(1);
                        expect(homes.requestsFor(readPath)).toHaveLength(readsBefore + 1);
                    }
                });
                expect(page.getCurrent().read.items[0]?.environments[0]?.revision).toBe(scenario === 'never sent' ? 1 : 2);
            } finally { await page.unmount(); }
        } finally {
            storage.setState({ endpointStatus });
            runtime.publishAppliedActiveServerSnapshot(before, wasAvailable);
        }
    });
});
