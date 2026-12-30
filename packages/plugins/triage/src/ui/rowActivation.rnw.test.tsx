// @vitest-environment jsdom
import { act } from 'react';
import { invokeSourcePanelFixtureAction } from './sourcePanelActions.test-support.js';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 } from '../actions/mountedUiProtocol.js';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createHash } from 'node:crypto';
import type { PluginUiResourceReference } from '@happier-dev/plugin-sdk/ui';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import { TriageListEntriesInputV1Schema } from '../actions/listEntriesProtocol.js';
import { listTriagePinnedEntries } from '../actions/userMarks.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
} from '../actions/userMarksProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { refreshTriageListWindow } from './window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';
import { renderSurface as renderShellSurface } from './surface.js';
import { triageListRowTestId } from './list/rows.js';
import { buildTriageRouteSubPathV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } from './navigation/location.js';
import { pressToolbarMenuItem } from './shell/toolbarMenus.test-support.js';

/**
 * Opening a row, driven through the real mounted vertical.
 *
 * Every row used to render as inert text: the shell never gave the shared
 * `List` a selection owner, so pointer, touch and keyboard activation had
 * nowhere to go, the selection reducer had no production caller, and the route
 * owner never wrote a location. These cases fail if any link in that chain is
 * missing again — including the one that is easiest to lose, the qualified
 * source instance the activated row must carry.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: SOURCE, sourceInstanceId: INSTANCE },
        binding: {
            purpose: 'triage-source',
            account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'account-1' },
        },
        localInstanceKey: 'example/repository',
        configuration: { v: 1, token: 'routing-token' },
        locator: { v: 1, displayLabel: 'example/repository' },
    });
}

function instanceRow(): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: `a${'0'.repeat(42)}`,
        sourceQualifiedId: `${SOURCE.pluginId}/${SOURCE.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1,
        configured: configuredInstance(),
    };
}

const HEAD = 'a'.repeat(40);
const repository = (name: string) => ({ kind: 'github' as const, deployment: 'https://github.com', repository: `example/${name}` });

function createHarness(options: Readonly<{ scanFails?: boolean; previewRepos?: number; homeDenied?: boolean; receiptSha?: string; nativePreviews?: boolean }> = {}) {
    const homeReads: unknown[] = [];
    const homeWatches: unknown[] = [];
    let secondHead = HEAD;
    let secondUpdatedAtMs = 3_000;
    const previewRows = options.previewRepos === undefined ? [] : [
        { id: '18', repo: 'repository', title: 'A PR without a preview' },
        ...(options.previewRepos === 2 ? [{ id: '17', repo: 'another', title: 'Same PR number in another repository' }] : []),
    ];
    const previewSnapshot = (title: string, id: string) => ({
        ...testkitSnapshot({ title, reviewRevision: { baseSha: 'b'.repeat(40), headSha: id === '18' ? secondHead : HEAD, nativeRevision: id === '18' ? secondHead : HEAD } }),
        previewKey: id,
        ...(options.nativePreviews ? { previewHead: { pullRequestNumber: Number(id), headBranch: `feature/${id}` } } : {}),
    });
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow()));

    const admitted = [{
        contributor: {
            pluginId: SOURCE.pluginId,
            contributionId: SOURCE.localId,
            occurrenceId: 'generation-1',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
        },
        protocol: {
            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
            version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
        },
        descriptor: {
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }],
        },
        operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1];

    const executeScan: TriageAdmittedOperationExecutorV1 = async () => (options.scanFails === true
        ? ({
            kind: 'failed',
            // A REAL source failure, admitted by the published failure schema.
            // The predecessor fixture carried `{ class, message }`, which the
            // closed schema rejects — so the list result never parsed, the lane
            // never reported `failed`, and this case proved a transport
            // rejection while claiming to prove a failing source.
            failure: {
                class: 'transient',
                code: 'example/unreachable',
                detail: 'Example forge is not answering.',
            },
        } satisfies TriageScanResultV1)
        : ({
            kind: 'complete',
            observations: [{
                kind: 'present',
                localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
                locator: testkitLocator(),
                snapshot: options.previewRepos === undefined ? testkitSnapshot({ title: 'Replace the duplicated normalizer' })
                    : previewSnapshot('Replace the duplicated normalizer', '17'),
                ...(options.previewRepos === undefined ? {} : { repository: repository('repository') }),
                viewer: testkitViewer(),
                sourceUpdatedAtMs: 3_000,
            }, ...previewRows.map(({ id, repo, title }) => ({
                kind: 'present' as const,
                localRef: { kindId: 'pull-request', collisionScope: `example/${repo}`, entryId: id },
                locator: testkitLocator(),
                snapshot: previewSnapshot(title, id),
                repository: repository(repo),
                viewer: testkitViewer(),
                sourceUpdatedAtMs: id === '18' ? secondUpdatedAtMs : 3_000,
            }))],
            evidence: { kind: 'walkFinished' },
        } satisfies TriageScanResultV1));

    async function executeAction(request: Readonly<{ action: unknown; input: unknown }>) {
        if (String(request.action) === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
            return await listTriagePinnedEntries(
                TriageListPinnedEntriesInputV1Schema.parse(request.input),
                { collections, nowMs: () => 2_000 },
            );
        }
        return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
            sourceInstances: collections.sourceInstances,
            readSourceSnapshot: async () => ({ contributions: admitted }),
            executeScan,
            nowMs: () => Date.now(),
        });
    }

    return { collections, executeAction, homeReads, homeWatches,
        changeSecondHead(head: string) { secondHead = head; secondUpdatedAtMs += 1; },
        receiptSha: options.receiptSha ?? HEAD,
        homeDenied: options.homeDenied, nativePreviews: options.nativePreviews };
}

type Harness = ReturnType<typeof createHarness>;

const mounted: PluginUiTestkit[] = [];

async function mountShell(harness: Harness): Promise<Readonly<{
    shell: PluginUiTestkit;
    locations: readonly string[];
    refresh: () => Promise<void>;
}>> {
    const locations: string[] = [];
    function homeResource(resource: PluginUiResourceReference, recordRead: boolean) {
        if (typeof resource === 'string' || !('hostRead' in resource) || resource.hostRead !== 'deployments.environments.list')
            throw new Error('Unexpected Resource');
        (recordRead ? harness.homeReads : harness.homeWatches).push(resource.input);
        const items = !harness.homeDenied && resource.input.previewRepository?.repository === 'example/repository' ? [{
            environment: createDeploymentEnvironmentHeaderV1({ purpose: 'preview', previewTemplateEnvironmentId: 'template',
                previewTargetLinkId: 'template-link', previewRepositoryId: 'repository', previewPullRequestId: '17' }),
            runtimeTargetLink: createDeploymentTargetLinkHeaderV1(),
            currentDeployment: { ...createDeploymentReceiptHeaderV1(), source: { kind: 'repository', sha: harness.receiptSha } },
            liveAddress: 'https://preview.example.test',
        }] : [];
        const refs = resource.input.findPreview?.pullRequests;
        const nativePreviews = harness.nativePreviews && refs ? [{ environmentId: 'native-env', targetLinkId: 'native-link',
            result: { v: 1, kind: 'batch', results: refs.map(({ key }) => ({ key, result: key === '18'
                ? { v: 1, kind: 'matched', providerDeploymentId: 'provider-18', url: 'https://native.example.test' }
                : { v: 1, kind: 'unmatched' } })) } }] : undefined;
        const bytes = new TextEncoder().encode(JSON.stringify({ items, nativePreviews }));
        return { contentType: 'application/json', bytes, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
    }
    const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-188', mountNonce: 'fixture-mount-188' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: renderShellSurface,
            surfaceContext: createSurfaceContextFixture({ accountScope: { accountId: 'account-1', serverId: 'home' } }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true }),
            handlers: {
                publishCurrentUiContext: () => undefined,
                readResource: ({ resource }) => homeResource(resource, true),
                watchResource: async ({ resource }) => ({ digest: homeResource(resource, false).digest }),
                executeAction: async ({ action, input }) => action === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1
                    ? await invokeSourcePanelFixtureAction(ephemeralSharedScope, action, input, fixture.context, new AbortController().signal)
                    : await harness.executeAction({ action, input }),
                // The host owns history and settlement; the surface only writes
                // the lens and consumes what settles.
                replacePageLocation: ({ subPath }) => {
                    locations.push(subPath);
                    return subPath;
                },
            },
        });
    });
    mounted.push(fixture);
    await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
    });
    return { shell: fixture, locations,
        refresh: async () => { await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope); } };
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('PR preview list badges', () => {
    it('sends one native lookup for two visible PRs and retains the receipt badge', async () => {
        const harness = createHarness({ previewRepos: 1, nativePreviews: true });
        const { shell } = await mountShell(harness);
        await expect(shell.getByText('Hosted preview')).resolves.toBeDefined();
        await expect(shell.getByText('Preview ready')).resolves.toBeDefined();
        expect(harness.homeReads).toEqual([expect.objectContaining({
            projection: 'findPreview',
            findPreview: { pullRequests: [
                { key: '17', pullRequestNumber: 17, headBranch: 'feature/17', headSha: HEAD },
                { key: '18', pullRequestNumber: 18, headBranch: 'feature/18', headSha: HEAD },
            ] },
        })]);
    });
    it('keeps the native preview lookup while searching and updates it when a PR head moves', async () => {
        const harness = createHarness({ previewRepos: 1, nativePreviews: true });
        const { shell, refresh } = await mountShell(harness);
        await expect(shell.getByText('Hosted preview')).resolves.toBeDefined();
        const watches = harness.homeWatches.length;
        expect(watches).toBeGreaterThan(0);

        const input = document.querySelector<HTMLInputElement>('input[placeholder="Search PRs & Issues"]');
        if (input === null) throw new Error('expected the list search input');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'A PR without a preview');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await vi.waitFor(async () => {
            await expect(shell.queryByText('Replace the duplicated normalizer')).resolves.toBeUndefined();
        });
        await expect(shell.getByText('Hosted preview')).resolves.toBeDefined();
        expect(harness.homeReads).toHaveLength(1);
        expect(harness.homeWatches).toHaveLength(watches);

        const updatedHead = 'c'.repeat(40);
        harness.changeSecondHead(updatedHead);
        await act(refresh);
        expect(harness.homeReads).toHaveLength(2);
        expect(harness.homeReads[1]).toMatchObject({
            findPreview: { pullRequests: [{ key: '17', headSha: HEAD }, { key: '18', headSha: updatedHead }] },
        });
        await expect(shell.getByText('Hosted preview')).resolves.toBeDefined();
    });

    it.each([1, 2])('batches the mounted list by repository (%i)', async (previewRepos) => {
        const harness = createHarness({ previewRepos });
        await harness.executeAction({ action: 'entries/list-v1', input: { v: 1, sources: { kind: 'allConfigured' }, limit: 3, order: 'smart' } });
        expect(harness.homeReads).toEqual([]);

        const { shell } = await mountShell(harness);
        await expect(shell.getByText('A PR without a preview')).resolves.toBeDefined();
        await expect(shell.getByText('Preview ready')).resolves.toBeDefined();
        expect(harness.homeReads).toHaveLength(previewRepos);
        expect(harness.homeReads).toContainEqual(expect.objectContaining({
            previewRepository: repository('repository'), previewPullRequestIds: ['17', '18'],
        }));
        if (previewRepos === 2) expect(harness.homeReads).toContainEqual(expect.objectContaining({
            previewRepository: repository('another'), previewPullRequestIds: ['17'],
        }));
        expect(document.body.textContent?.split('Preview ready')).toHaveLength(2);
    });

    it('shows the same outdated state as PR detail when the serving receipt has an older head', async () => {
        const { shell } = await mountShell(createHarness({ previewRepos: 1, receiptSha: 'c'.repeat(40) }));
        await expect(shell.getByText('Preview behind')).resolves.toBeDefined();
        await expect(shell.queryByText('Preview ready')).resolves.toBeUndefined();
    });

    it('leaves an admitted GitHub row visible without a badge when Home returns no Environment', async () => {
        const harness = createHarness({ previewRepos: 1, homeDenied: true });
        const { shell } = await mountShell(harness);
        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        expect(harness.homeReads).toHaveLength(1);
        await expect(shell.queryByText('Preview ready')).resolves.toBeUndefined();
    });
});

describe('opening a PRs & Issues row', () => {
    it('enters and exits transient Organize list mode without changing the lens or normal row activation', async () => {
        const { shell, locations } = await mountShell(createHarness());
        const before = locations.length;
        await pressToolbarMenuItem(shell, 'View', 'menuitem', 'Organize list');
        expect(locations).toHaveLength(before);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Done' })); });
        expect((await shell.getAllByRole('button')).some((button) => button.name === 'Done')).toBe(false);
        expect(locations).toHaveLength(before);
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Replace the duplicated normalizer' }));
        });
        expect(locations.length).toBeGreaterThan(before);
    });

    it('makes each row an activatable option rather than inert text', async () => {
        const { shell } = await mountShell(createHarness());

        // `option` is the semantic the shared List gives a row only once the
        // shell supplies a selection owner. Without it the row is unreachable
        // by pointer, touch, keyboard and assistive technology alike.
        expect(await shell.getAllByRole('button', {
            name: 'Replace the duplicated normalizer',
        })).toHaveLength(1);
    });

    it('exposes the canonical collision-safe entry key as a stable native automation id', async () => {
        await mountShell(createHarness());

        const rowKey = JSON.stringify([
            SOURCE.pluginId,
            SOURCE.localId,
            'pull-request',
            'example/repository',
            '17',
        ]);
        expect([...document.querySelectorAll('[data-testid]')].some(
            (element) => element.getAttribute('data-testid') === triageListRowTestId(rowKey),
        )).toBe(true);
    });

    it('writes the activated entry into the shareable location', async () => {
        const { shell, locations } = await mountShell(createHarness());
        const before = locations.length;

        await act(async () => {
            await shell.press(await shell.getByRole('button', {
                name: 'Replace the duplicated normalizer',
            }));
        });

        const written = locations.slice(before);
        expect(written.length).toBeGreaterThan(0);
        // A copied location preserves both the selected entry and its connection.
        expect(written[written.length - 1]).toBe(
            buildTriageRouteSubPathV1({
                ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
                selectionSourceInstanceId: INSTANCE,
            }),
        );
    });

    it('does not claim every source answered when a source failed', async () => {
        const { shell } = await mountShell(createHarness({ scanFails: true }));

        await expect(shell.getByRole('button', { name: '2 sources need attention' })).resolves.toBeDefined();
        // The old shell said this under a failure banner, which told a reader
        // that nothing needed them while a source was down.
        await expect(shell.queryByText(
            'Every configured source answered, and none of them has an entry for you right now.',
        )).resolves.toBeUndefined();
    });
});
