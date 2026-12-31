// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { invokeSourcePanelFixtureAction } from '../sourcePanelActions.test-support.js';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 } from '../../actions/mountedUiProtocol.js';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit, PluginUiTestkitOpenSurfaceInput } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageSourceInstanceDraftV1Schema,
    type TriageSourceInstanceDraftV1,
} from '@happier-dev/triage-protocol/v1';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import {
    TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListEntriesResultV1Schema,
    type TriageListEntriesResultV1,
} from '../../actions/listEntriesProtocol.js';
import { TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1 } from '../../actions/savedViewsProtocol.js';
import { TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1 } from '../../actions/userMarksProtocol.js';
import { renderSurface as renderShellSurface } from '../surface.js';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import type { PluginUiDataClient, PluginUiAccountCollectionForDefinition } from '@happier-dev/plugin-ui/data';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1 } from '../../actions/tasksProtocol.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../internalTasks/configuration.js';
import { TriageListShell } from './root.js';
import { TriageResourceSurface } from '../resourceSurface.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 } from '../../actions/resolveResourceProtocol.js';
import { disconnectedSource } from '../../sourceResourceFailure.js';
import { administerConfiguredSourceInstance } from '../../corpus/configuration/administerConfiguredSourceInstance.js';
import { readStoredActiveConfiguredSourceRows } from '../../corpus/configuration/readConfiguredSourceRows.js';
import { refreshTriageListWindow } from '../window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { createTriageListEntriesActionHandler } from '../../actions/listEntries.js';
import type { TriageListEntriesInputV1 } from '../../actions/listEntriesProtocol.js';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { GITHUB_PLUGIN } from '../../../../scm-github/src/manifest.js';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../scm-github/src/triage/contribution.js';
import { GITHUB_REPOSITORY_RESPONSE, GITHUB_SEARCH_PULL_REQUEST_ITEM, githubSearchResponse } from '../../../../scm-github/src/triage/__fixtures__/githubResponses.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT, githubChecksBatchResponse } from '../../../../scm-github/src/triage/testkit/githubTriage.test-support.js';
import { readTriageSourceDiscovery } from '../../../../../triage-sources/src/settings/model.js';
import organizationsCloudPage from '../../../../sentry/src/fixtures/organizationsCloudPage.json' with { type: 'json' };
import { listSentryInstances } from '../../../../sentry/src/source/operations.js';
import {
    SENTRY_ACTION_IDS, SENTRY_CONNECTED_ACCOUNT_ID, SENTRY_CONNECTED_ACCOUNT_PURPOSE,
    SENTRY_CONTRIBUTION_ID, SENTRY_PLUGIN_ID, SENTRY_TRIAGE_SETTINGS_PAGE_ID,
} from '../../../../sentry/src/sentryContracts.js';
import { filterMenuItem, pressToolbarMenuItem, toolbarMenuItem } from './toolbarMenus.test-support.js';

/**
 * A reader who has nothing configured, and whether this page can do anything
 * about it.
 *
 * The screen always SAID "connect a source in Settings". It could not take
 * anyone there, so a reader who had installed a source was told to go and find
 * its page themselves — while the source was shipping exactly that page all
 * along. What was missing was the descriptor field that names it.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE_PLUGIN_ID = 'happier.example-forge';

function descriptor(settingsPageId: string | undefined): JsonValue {
    return {
        v: 1,
        purpose: 'example-forge',
        displayName: 'Example Forge',
        kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }],
        ...(settingsPageId === undefined ? {} : { settingsPageId }),
    } as unknown as JsonValue;
}

const SECOND_SOURCE_PLUGIN_ID = 'happier.example-tracker';

function contribution(
    pluginId: string,
    contributionId: string,
    displayName: string,
    settingsPageId: string | undefined,
) {
    return {
        contributor: {
            pluginId,
            contributionId,
            occurrenceId: `${contributionId}-occurrence`,
            sourceCustody: { kind: 'development', registeredRootId: `${contributionId}-root` },
        },
        protocol: {
            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
            version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
        },
        descriptor: { ...(descriptor(settingsPageId) as Record<string, JsonValue>), displayName,
            kinds: [{ id: 'issue', workflowSubject: 'issue', displayName: 'Issue', pluralDisplayName: 'Issues', task: true }] },
        operations: [],
        surfaces: [],
    };
}

const PULL_REQUEST = { kind: 'pullRequest', url: 'https://forge.example/acme/repo/pull/42' } as const;
const LIST_INSTANCES = { pluginId: SOURCE_PLUGIN_ID, localId: 'triage-list-instances-v1' };
const CONNECTED_ACCOUNT = { service: { pluginId: SOURCE_PLUGIN_ID, localId: 'forge-account' }, accountId: 'account-1' };

/** One place an account reaches, as the source's own discovery returns it. */
function forgeDraft(accountId = CONNECTED_ACCOUNT.accountId, token = 'everything'): TriageSourceInstanceDraftV1 {
    return TriageSourceInstanceDraftV1Schema.parse({
        v: 1,
        binding: { purpose: 'example-forge', account: { ...CONNECTED_ACCOUNT, accountId } },
        localInstanceKey: 'forge',
        keyStability: 'stable',
        configuration: { v: 1, token },
        locator: { v: 1, displayLabel: accountId },
    });
}

function targetedContributions(settingsPageId: string | undefined, secondSource = false, discovers = false) {
    return {
        target: {
            pluginId: 'happier.triage',
            occurrenceId: 'target-occurrence-a',
            sourceCustody: { kind: 'development', registeredRootId: 'target-root' },
        },
        points: [{
            pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
            protocols: [{
                protocol: {
                    id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
                    version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
                },
                contributions: [{
                    contributor: {
                        pluginId: SOURCE_PLUGIN_ID,
                        contributionId: 'example-forge',
                        occurrenceId: 'contributor-occurrence-a',
                        sourceCustody: { kind: 'development', registeredRootId: 'contributor-root' },
                    },
                    protocol: {
                        id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
                        version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
                    },
                    descriptor: descriptor(settingsPageId),
                    operations: discovers ? [{
                        point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: {
                            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } },
                        contributor: { pluginId: SOURCE_PLUGIN_ID, contributionId: 'example-forge', occurrenceId: 'contributor-occurrence-a',
                            sourceCustody: { kind: 'development', registeredRootId: 'contributor-root' } },
                        role: 'listInstances', action: LIST_INSTANCES,
                    }] : [],
                    surfaces: [],
                }, ...(secondSource
                    ? [contribution(SECOND_SOURCE_PLUGIN_ID, 'example-tracker', 'Example Tracker', 'tracker-settings')]
                    : [])],
            }],
        }],
    };
}

/** A settled pass over an account with no configured connection at all. */
function emptyListResult(): TriageListEntriesResultV1 {
    return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: [],
        configuredSourcesStatus: 'complete',
        window: {
            v: 1,
            rows: [],
            lanes: [],
            coverage: 'complete',
            assembledAtMs: 1_760_000_100_000,
        },
    });
}

/**
 * The ordinary state this page spends its life in: a pass answered, and a
 * connection is configured. It is the state in which **Configure sources** is
 * gone and **Manage sources** is the only source-administration entry point
 * left (`core/SURFACE.md` §1.4).
 */
function configuredListResult(): TriageListEntriesResultV1 {
    return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: [{
            sourceInstanceId: '00000000-0000-4000-8000-000000000002', configurationRowId: '00000000-0000-4000-8000-000000000002',
            source: { pluginId: SOURCE_PLUGIN_ID, localId: 'example-forge' },
            displayLabel: 'Example account',
            available: true,
        }],
        configuredSourcesStatus: 'complete',
        window: {
            v: 1,
            rows: [],
            lanes: [{
                sourceInstanceId: '00000000-0000-4000-8000-000000000002',
                source: { pluginId: SOURCE_PLUGIN_ID, localId: 'example-forge' },
                health: { kind: 'walkFinished' },
                exhausted: true,
            }],
            coverage: 'complete',
            assembledAtMs: 1_760_000_100_000,
        },
    });
}

/** Tasks with only the built-in personal list (and, optionally, a connected tracker), and no task at all. */
function emptyTasksResult(trackerConnected: boolean): TriageListEntriesResultV1 {
    const personal = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance;
    const tracker = { sourceInstanceId: '00000000-0000-4000-8000-000000000003',
        source: { pluginId: SECOND_SOURCE_PLUGIN_ID, localId: 'example-tracker' } };
    const sources = [{ ...personal, displayLabel: 'Happier tasks' }, ...(trackerConnected ? [{ ...tracker, displayLabel: 'Example Tracker' }] : [])];
    return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: sources.map(source => ({ ...source, configurationRowId: source.sourceInstanceId, available: true })),
        configuredSourcesStatus: 'complete',
        window: {
            v: 1,
            rows: [],
            lanes: sources.map(({ sourceInstanceId, source }) => ({ sourceInstanceId, source, health: { kind: 'walkFinished' }, exhausted: true })),
            coverage: 'complete',
            assembledAtMs: 1_760_000_100_000,
        },
    });
}

const durableReads = { pins: 0, views: 0 };

async function executeAction(
    action: string,
    exposeDurableState: boolean,
    configured: boolean,
    durableUnreachable = false,
    tasks?: 'personalOnly' | 'trackerConnected',
): Promise<JsonValue> {
    if (durableUnreachable && action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
        durableReads.pins += 1;
        throw new Error('account unreachable');
    }
    if (durableUnreachable && action === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) {
        durableReads.views += 1;
        throw new Error('account unreachable');
    }
    if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1 || action === TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1) {
        if (tasks !== undefined) return emptyTasksResult(tasks === 'trackerConnected') as unknown as JsonValue;
        return (configured ? configuredListResult() : emptyListResult()) as unknown as JsonValue;
    }
    if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) return {
        v: 1,
        pins: exposeDurableState ? [{
            entryRef: {
                source: { pluginId: SOURCE_PLUGIN_ID, localId: 'example-forge' },
                kindId: 'pull-request',
                collisionScope: 'example/repository',
                entryId: '17',
            },
            markedAtMs: 2_000,
            displayAtMark: {
                title: 'Pinned after the final source was removed',
                scopeLabel: 'example/repository',
            },
        }] : [],
    };
    if (action === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) {
        return { v: 1, availability: 'absent', views: [], revision: 'revision-1' };
    }
    throw new Error(`unexpected action ${action}`);
}

/** Real Account Collections with no stored rows: a completed configured-sources read that finds none. */
function testAccountDataClient({ collections } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' })): PluginUiDataClient {
    return {
        collection<TDefinition extends PluginAccountCollectionDefinition>(definition: TDefinition) {
            const collection = definition.id === 'source-instances' ? collections.sourceInstances
                : definition.id === 'session-links' ? collections.sessionLinks
                : definition.id === 'user-marks' ? collections.userMarks : null;
            if (collection === null) throw new Error(`Undeclared test Collection: ${definition.id}`);
            return collection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
        },
        async watchAccountData() { return { dispose() {} }; },
        accountKv: createTestkitAccountKv().kv,
        openCollectionQuery: async () => { throw new Error('This mount opens no UI query'); },
    };
}

const mounted: PluginUiTestkit[] = [];
let opened: PluginUiTestkitOpenSurfaceInput[] = [];

async function mountShell(options: Readonly<{
    settingsPageId?: string;
    /** Omitted entirely to model a mount the host did not negotiate it for. */
    canOpenSurface?: boolean;
    openRefuses?: boolean;
    exposeDurableState?: boolean;
    /** Answer the pass with a configured connection: the ordinary list state. */
    configured?: boolean;
    /** Admit a second source that names its own Settings page. */
    secondSource?: boolean;
    /** The reader's pins and saved views cannot be read: the Account is unreachable. */
    durableUnreachable?: boolean;
    /** Mount the Tasks page over no tasks, with only the personal list or with a tracker connected too. */
    tasks?: 'personalOnly' | 'trackerConnected';
    /** The Account's Collections are readable, so configured sources settle (here: none are stored). */
    accountData?: boolean;
    /** Mount one pull request opened by its address instead of the list: how the page reads it. */
    readPullRequest?: () => JsonValue;
    /** The connect flow around the page: the Account's saved accounts, the sheet, and the source's discovery. */
    connect?: Readonly<{
        accounts?: readonly Readonly<{ service: Readonly<{ pluginId: string; localId: string }>; accountId: string }>[];
        sheet: (request: unknown) => Promise<JsonValue>;
        discover?: () => JsonValue;
        /** A real source in place of the example one: what it contributes, and its Actions. */
        source?: Readonly<{
            contribution: ReturnType<typeof contribution>;
            execute: (action: unknown, input: JsonValue) => Promise<JsonValue | undefined>;
        }>;
        corpus: ReturnType<typeof createTestkitCorpusCollections>;
    }>;
}> = {}): Promise<PluginUiTestkit> {
    opened = [];
    const { connect } = options;
    const accountDataClient = connect ? testAccountDataClient(connect.corpus)
        : options.accountData === true ? testAccountDataClient() : null;
    const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
    const targeted = targetedContributions(options.settingsPageId, options.secondSource === true, connect !== undefined);
    if (connect?.source) targeted.points[0]!.protocols[0]!.contributions = [connect.source.contribution] as never;
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-182', mountNonce: 'fixture-mount-182' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: accountDataClient !== null
                // The host binds Account data on the public entry's existing provider. A second
                // defineUiSurface would create a nested mount without this host's shared scope.
                ? (context) => React.cloneElement(
                    (options.readPullRequest === undefined ? renderShellSurface
                        : defineUiSurface(() => <TriageResourceSurface resource={PULL_REQUEST} />))(context) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
                    { dataClient: accountDataClient })
                : options.tasks === undefined ? renderShellSurface
                : defineUiSurface(() => <TriageListShell tasksPage subPath="tasks,mine" />),
            surfaceContext: createSurfaceContextFixture({
                mount: {
                    kind: 'destination',
                    destination: { pluginId: 'happier.triage', localId: 'triage' },
                    container: 'appPage',
                },
                targetedContributions: targeted as unknown as ReturnType<typeof createSurfaceContextFixture>['targetedContributions'],
            }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true }),
            handlers: {
                publishCurrentUiContext: () => undefined,
                ...(connect === undefined ? {} : {
                    openConnectedAccounts: async ({ request }) => await connect.sheet(request),
                    // The person's own press in this page: the host asks nothing.
                    admitAction: async () => true,
                }),
                executeAction: async ({ action, input }) => action === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 && options.readPullRequest
                    ? options.readPullRequest() : await connect?.source?.execute(action, input as JsonValue) ?? (connect && action === 'connectedServices.accounts.list'
                    ? { accounts: (connect.accounts ?? []).map(ref => ({ account: { ref } })) } as unknown as JsonValue
                    : connect && pluginJsonValuesEqual(action as unknown as JsonValue, LIST_INSTANCES)
                    ? connect.discover?.() ?? { kind: 'complete', candidates: [forgeDraft()], failures: [] } as unknown as JsonValue
                    : action === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1
                    ? await invokeSourcePanelFixtureAction(ephemeralSharedScope, action, input, fixture.context, new AbortController().signal)
                    : await executeAction(
                    action,
                    options.exposeDurableState === true,
                    options.configured === true,
                    options.durableUnreachable === true,
                    options.tasks,
                )),
                replacePageLocation: ({ subPath }) => subPath,
                ...(options.canOpenSurface === false ? {} : {
                    openSurface: (input: PluginUiTestkitOpenSurfaceInput) => {
                        opened.push(input);
                        if (options.openRefuses === true) throw new Error('destination unavailable');
                    },
                }),
            },
        });
    });
    mounted.push(fixture);
    if (options.readPullRequest !== undefined) return fixture;
    await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
    });
    return fixture;
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('the unconfigured PRs & Issues screen', () => {
    it('keeps pins, saved views and setup reachable after the final source is removed', async () => {
        const shell = await mountShell({
            settingsPageId: 'triage-sources',
            exposeDurableState: true,
        });

        await expect(shell.getByText('Pinned after the final source was removed'))
            .resolves.toBeDefined();
        await expect(filterMenuItem(shell, 'menuitem', { name: 'Save current filters as a view…' }))
            .resolves.toBeDefined();
        await expect(shell.getByRole('button', { name: 'Connect Example Forge' }))
            .resolves.toBeDefined();
        await expect(toolbarMenuItem(shell, 'View', 'menuitem', { name: 'Manage sources' }))
            .resolves.toBeDefined();
    });

    it('takes the reader to the page the source named', async () => {
        const shell = await mountShell({ settingsPageId: 'triage-sources' });

        await expect(shell.getByText('Connect a source')).resolves.toBeDefined();
        const configure = await shell.getByRole('button', { name: 'Connect Example Forge' });

        await act(async () => { await shell.press(configure); });
        await act(async () => { await Promise.resolve(); });

        // The source's OWN page, qualified with the contributor the host
        // admitted. A Settings destination carries no launch input and no
        // sub-path, and the host's resolver refuses both.
        expect(opened).toHaveLength(1);
        expect(opened[0]?.view).toEqual({ pluginId: SOURCE_PLUGIN_ID, localId: 'triage-sources' });
        expect(opened[0]?.input).toBeUndefined();
        expect(opened[0]?.subPath).toBeUndefined();
    });

    async function storedSources(corpus: ReturnType<typeof createTestkitCorpusCollections>) {
        return (await readStoredActiveConfiguredSourceRows(corpus.collections.sourceInstances)).map(({ value }) => ({
            source: value.configured.instance.source, binding: value.configured.binding,
            token: value.configured.configuration.token, sourceInstanceId: value.configured.instance.sourceInstanceId,
        }));
    }

    it('connects an account and adds the source with everything included, without leaving the list', async () => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        let settle!: (value: JsonValue) => void;
        const sheet = vi.fn((_request: unknown) => new Promise<JsonValue>(resolve => { settle = resolve; }));
        const shell = await mountShell({ settingsPageId: 'triage-sources', connect: { corpus, sheet,
            // Somebody else's account, or one of another service, is not this source's.
            accounts: [{ service: { pluginId: 'happier.other', localId: 'account' }, accountId: 'other' }],
            discover: () => ({ kind: 'complete', candidates: [forgeDraft(), forgeDraft('native-or-other')], failures: [] }) as unknown as JsonValue } });

        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Connect Example Forge' })); });
        await act(async () => { await vi.waitFor(() => expect(sheet).toHaveBeenCalledOnce()); });
        // The purpose names the services; the page needs none of its own.
        expect(sheet).toHaveBeenCalledWith({ purpose: { consumer: LIST_INSTANCES, purpose: 'example-forge' } });
        expect(await storedSources(corpus)).toEqual([]);

        await act(async () => { settle({ kind: 'connected', account: CONNECTED_ACCOUNT }); });
        await act(async () => { await vi.waitFor(async () => { expect(await storedSources(corpus)).toHaveLength(1); }); });
        expect(await storedSources(corpus)).toMatchObject([{ source: { pluginId: SOURCE_PLUGIN_ID, localId: 'example-forge' },
            binding: { account: CONNECTED_ACCOUNT }, token: 'everything' }]);
        expect(opened).toEqual([]);
    });

    it('connects the source a pull request needs from its own page and reads it again', async () => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        const readPullRequest = vi.fn(() => disconnectedSource() as unknown as JsonValue);
        // The tracker reads issues only, so it is no answer to a pull request.
        const page = await mountShell({ settingsPageId: 'triage-sources', secondSource: true, readPullRequest,
            connect: { corpus, sheet: async () => ({ kind: 'connected', account: CONNECTED_ACCOUNT }) as unknown as JsonValue } });
        const connect = await page.getByRole('button', { name: 'Connect Example Forge' });
        await expect(page.queryByRole('button', { name: 'Connect a source' })).resolves.toBeUndefined();
        expect(readPullRequest).toHaveBeenCalledTimes(1);

        await act(async () => { await page.press(connect); });
        await act(async () => { await vi.waitFor(() => expect(readPullRequest).toHaveBeenCalledTimes(2)); });
        expect(await storedSources(corpus)).toHaveLength(1);
        expect(opened).toEqual([]);
    });

    it('lists the pull requests of a GitHub account right after it was connected here', async () => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        // GitHub itself is the only stand-in: discovery, scan and the list pass are the real ones.
        const transport = createStubGithubTransport({
            listing: { status: 'complete', accounts: [{ account: GITHUB_TEST_ACCOUNT, displayName: 'Fixture', state: 'connected',
                connectedAccountOrigins: ['https://api.github.com'], connectedAccountBases: [] }] },
            respond: (request) => {
                const url = new URL(request.url);
                if (url.pathname === '/user') return { status: 200, body: { login: 'octocat' } };
                if (url.pathname === '/search/issues') return { status: 200, body: githubSearchResponse({
                    items: url.searchParams.get('q')?.includes('review-requested:@me') ? [GITHUB_SEARCH_PULL_REQUEST_ITEM] : [] }) };
                if (url.pathname === '/graphql') return githubChecksBatchResponse(request);
                if (url.pathname.startsWith('/repositories/')) return { status: 200, body: GITHUB_REPOSITORY_RESPONSE };
                return undefined;
            },
        });
        const github = await createPluginTestkit({ manifest: GITHUB_PLUGIN.manifest, module: GITHUB_PLUGIN,
            resolveCurrentPluginMaterializationRef: () => null,
            services: { http: transport.context.services.http, connectedAccounts: transport.context.services.connectedAccounts } });
        const pluginId = GITHUB_PLUGIN.manifest.id;
        const listInstances = { pluginId, localId: GITHUB_TRIAGE_ACTION_IDS_V1.listInstances };
        const base = contribution(pluginId, 'github-forge', 'GitHub', undefined);
        const invoke = async (localId: string, input: unknown) => (
            await github.invokeAction(localId, input as JsonValue, { surface: 'plugin' }) as JsonValue);
        const listContext = { signal: new AbortController().signal, services: {
            storage: { account: { collection: (definition: PluginAccountCollectionDefinition) => (
                testAccountDataClient(corpus).collection(definition)), kv: createTestkitAccountKv().kv } },
            targetedContributions: { observeForSelf: () => ({ dispose: () => undefined, readCurrent: async () => ({ contributions: [{
                contributor: base.contributor, protocol: base.protocol, descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, surfaces: {},
                operations: { scan: GITHUB_TRIAGE_ACTION_IDS_V1.scan, listScopeUnits: GITHUB_TRIAGE_ACTION_IDS_V1.listScopeUnits },
            }] }) }) },
            actions: { executeAdmittedTargetedOperation: invoke },
        } } as unknown as Parameters<ReturnType<typeof createTriageListEntriesActionHandler>>[1];
        try {
            const shell = await mountShell({ connect: { corpus,
                sheet: async () => ({ kind: 'connected', account: GITHUB_TEST_ACCOUNT }) as unknown as JsonValue,
                source: {
                    contribution: { ...base, descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 as never, operations: [{
                        point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: base.protocol },
                        contributor: base.contributor, role: 'listInstances', action: listInstances,
                    }] as never },
                    execute: async (action, input) => pluginJsonValuesEqual(action as JsonValue, listInstances)
                        ? await invoke(GITHUB_TRIAGE_ACTION_IDS_V1.listInstances, input)
                        : action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1
                        ? await createTriageListEntriesActionHandler()(input as unknown as TriageListEntriesInputV1, listContext) as unknown as JsonValue
                        : undefined,
                } } });
            await expect(shell.getByText('Connect a source')).resolves.toBeDefined();
            expect(transport.requests).toEqual([]);

            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Connect GitHub' })); });
            await act(async () => { await vi.waitFor(async () => {
                await expect(shell.getByText(String(GITHUB_SEARCH_PULL_REQUEST_ITEM.title))).resolves.toBeDefined();
            }, { timeout: 10_000 }); });

            expect(await storedSources(corpus)).toMatchObject([{ source: { pluginId, localId: 'github-forge' },
                binding: { account: GITHUB_TEST_ACCOUNT } }]);
            // Everything the account reaches: no repository narrows the search.
            expect(transport.requests.filter(({ url }) => url.includes('/search/issues')).every(({ url }) => (
                !new URL(url).searchParams.get('q')!.includes('repo:')))).toBe(true);
            expect(opened).toEqual([]);
        } finally { await github.dispose(); }
    });

    it('brings a source the person removed back under its own id, with everything included', async () => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        const writer = { collections: corpus.collections, source: { pluginId: SOURCE_PLUGIN_ID, localId: 'example-forge' },
            declaredPurpose: 'example-forge', nowMs: 1, mintSourceInstanceId: () => '11111111-1111-4111-8111-111111111111' };
        await administerConfiguredSourceInstance({ ...writer, request: { kind: 'create', draft: forgeDraft(undefined, 'two repositories') } });
        await administerConfiguredSourceInstance({ ...writer, request: { kind: 'remove', sourceInstanceId: writer.mintSourceInstanceId() } });
        const shell = await mountShell({ settingsPageId: 'triage-sources',
            connect: { corpus, sheet: async () => ({ kind: 'connected', account: CONNECTED_ACCOUNT }) } });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Connect Example Forge' })); });
        await act(async () => { await vi.waitFor(async () => { expect(await storedSources(corpus)).toMatchObject([
            { sourceInstanceId: writer.mintSourceInstanceId(), token: 'everything' }]); }); });
        expect(opened).toEqual([]);
    });

    it('opens Settings with a discovery warning when the next organization page fails', async () => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        const account = { service: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONNECTED_ACCOUNT_ID }, accountId: 'account-1' };
        const origin = 'https://us.sentry.io';
        const listInstances = { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ACTION_IDS.listInstances };
        const base = contribution(SENTRY_PLUGIN_ID, SENTRY_CONTRIBUTION_ID, 'Sentry', SENTRY_TRIAGE_SETTINGS_PAGE_ID);
        const request = vi.fn(async ({ url }: { url: string }) => {
            const laterPage = new URL(url).searchParams.has('cursor');
            return {
                status: laterPage ? 503 : 200,
                finalUrl: url,
                headers: laterPage ? {} : {
                    link: '<https://us.sentry.io/api/0/organizations/?cursor=0:1:0>; rel="next"; results="true"; cursor="0:1:0"',
                },
                body: new TextEncoder().encode(JSON.stringify(laterPage ? { detail: 'Unavailable' } : organizationsCloudPage.body)),
            };
        });
        const discover = async (input: unknown) => listSentryInstances(input, {
            signal: new AbortController().signal,
            services: {
                connectedAccounts: {
                    listAccounts: async () => ({ status: 'complete', accounts: [{ account, displayName: 'Sentry',
                        state: 'connected', connectedAccountOrigins: [origin], connectedAccountBases: [origin] }] }),
                    materializeListedAccount: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' } }),
                },
                http: { request },
            },
        } as unknown as Parameters<typeof listSentryInstances>[1]);
        const shell = await mountShell({ connect: { corpus,
            sheet: async () => ({ kind: 'connected', account }) as unknown as JsonValue,
            source: {
                contribution: { ...base,
                    descriptor: { ...(base.descriptor as Record<string, JsonValue>), purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE },
                    operations: [{
                        point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: base.protocol },
                        contributor: base.contributor, role: 'listInstances', action: listInstances,
                    }] as never,
                },
                execute: async (action, input) => pluginJsonValuesEqual(action as JsonValue, listInstances)
                    ? await discover(input) as unknown as JsonValue : undefined,
            },
        } });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Connect Sentry' })); });
        await act(async () => { await vi.waitFor(() => expect(opened[0]?.view)
            .toEqual({ pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_TRIAGE_SETTINGS_PAGE_ID })); });
        expect(await storedSources(corpus)).toEqual([]);
        expect(request).toHaveBeenCalledTimes(2);
        const discovery = readTriageSourceDiscovery({ status: 'success', result: await discover({ v: 1 }) });
        expect(discovery).toMatchObject({ kind: 'listed', complete: false, listingFailure: { code: expect.any(String) } });
        if (discovery.kind !== 'listed') throw new Error('expected retained discovery results');
        expect(discovery.candidates).toHaveLength(1);
    });

    it.each([
        { name: 'an account of the service is already connected', accounts: [{ ...CONNECTED_ACCOUNT, accountId: 'earlier' }], sheets: 0 },
        { name: 'the new account reaches nothing', sheets: 1,
            discover: () => ({ kind: 'complete', candidates: [], failures: [] }) as unknown as JsonValue },
        { name: 'the source cannot read the new account', sheets: 1,
            discover: (): JsonValue => { throw new Error('unreachable'); } },
    ])('opens the source\'s own page when $name', async ({ sheets, ...connect }) => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        const sheet = vi.fn(async () => ({ kind: 'connected', account: CONNECTED_ACCOUNT }) as unknown as JsonValue);
        const shell = await mountShell({ settingsPageId: 'triage-sources', connect: { corpus, sheet, ...connect } });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Connect Example Forge' })); });
        await act(async () => { await vi.waitFor(() => expect(opened).toHaveLength(1)); });
        expect(opened[0]?.view).toEqual({ pluginId: SOURCE_PLUGIN_ID, localId: 'triage-sources' });
        expect(sheet).toHaveBeenCalledTimes(sheets);
        expect(await storedSources(corpus)).toEqual([]);
    });

    it('stays on the list and offers Connect again when the person closes the sheet', async () => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        const sheet = vi.fn(async () => ({ kind: 'dismissed' }) as unknown as JsonValue);
        const shell = await mountShell({ settingsPageId: 'triage-sources', connect: { corpus, sheet } });
        for (const presses of [1, 2]) {
            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Connect Example Forge' })); });
            await act(async () => { await vi.waitFor(() => expect(sheet).toHaveBeenCalledTimes(presses)); });
        }
        expect(opened).toEqual([]);
        expect(await storedSources(corpus)).toEqual([]);
    });

    it('offers every source as its own Connect tile, each opening that source\'s page', async () => {
        // The lab's first run: a reader picks where their work lives from the sources themselves, each a
        // destination one press away, rather than hunting for them behind a menu.
        const shell = await mountShell({ settingsPageId: 'triage-sources', secondSource: true });

        await expect(shell.getByText('Connect a source')).resolves.toBeDefined();
        await expect(shell.getByRole('button', { name: 'Connect Example Forge' })).resolves.toBeDefined();
        const tracker = await shell.getByRole('button', { name: 'Connect Example Tracker' });
        await act(async () => { await shell.press(tracker); });
        await act(async () => { await Promise.resolve(); });

        expect(opened).toHaveLength(1);
        expect(opened[0]?.view).toEqual({ pluginId: SECOND_SOURCE_PLUGIN_ID, localId: 'tracker-settings' });
    });

    it('says an unreachable Account once, calmly, with one Retry for everything it blocks', async () => {
        // Pins and saved views are both Account state. Two notices saying the
        // same cause twice — one of them a heavy card — became one sentence.
        durableReads.pins = 0;
        durableReads.views = 0;
        const shell = await mountShell({ settingsPageId: 'triage-sources', durableUnreachable: true });

        await expect(shell.getByText(
            'Happier cannot reach your account right now, so pins and saved views cannot be changed.',
        )).resolves.toBeDefined();
        await expect(shell.queryByText('Pins are unavailable')).resolves.toBeUndefined();
        const retries = (await shell.getAllByRole('button')).filter((button) => button.name === 'Retry');
        expect(retries).toHaveLength(1);

        const pinsBefore = durableReads.pins;
        const viewsBefore = durableReads.views;
        await act(async () => { await shell.press(retries[0]!); });
        await act(async () => { await Promise.resolve(); });
        expect(durableReads.pins).toBeGreaterThan(pinsBefore);
        expect(durableReads.views).toBeGreaterThan(viewsBefore);
    });

    it('says unavailable, not empty, in Manage sources while the Account cannot be read, with one Retry', async () => {
        // Live READY156: "No configured sources" and Add a source sat under "Account data is unavailable".
        const shell = await mountShell({ settingsPageId: 'triage-sources', configured: true, durableUnreachable: true });
        const manage = await toolbarMenuItem(shell, 'View', 'menuitem', { name: 'Manage sources' });
        await act(async () => { await shell.press(manage); });
        await expect(shell.getByText('Account data is unavailable')).resolves.toBeDefined();
        await expect(shell.queryByText('No configured sources')).resolves.toBeUndefined();
        await expect(shell.queryByRole('button', { name: 'Add a source' })).resolves.toBeUndefined();
        await expect(shell.queryAllByRole('button', { name: 'Retry' })).resolves.toHaveLength(1);
    });

    it('lists what the Account holds and keeps adding a source once the configured sources were read', async () => {
        const shell = await mountShell({ settingsPageId: 'triage-sources', configured: true, accountData: true });
        const manage = await toolbarMenuItem(shell, 'View', 'menuitem', { name: 'Manage sources' });
        await act(async () => { await shell.press(manage); });
        await act(async () => { await vi.waitFor(() => { expect(document.body.textContent).toContain('Happier tasks'); }); });
        await expect(shell.queryByText('Account data is unavailable')).resolves.toBeUndefined();
        await expect(shell.getByRole('button', { name: 'Configure Example Forge' })).resolves.toBeDefined();
    });

    it('shows no search box while there is nothing to search', async () => {
        const shell = await mountShell({ settingsPageId: 'triage-sources' });
        await expect(shell.getByText('Connect a source')).resolves.toBeDefined();
        await expect(shell.queryByRole('textbox', { name: 'Search PRs & Issues' })).resolves.toBeUndefined();

        const configured = await mountShell({ settingsPageId: 'triage-sources', configured: true });
        await expect(configured.getByRole('textbox', { name: 'Search PRs & Issues' })).resolves.toBeDefined();
    });

    it('draws no filter, order or list/board controls over a first run with nothing to act on', async () => {
        // Lab `merged-connect`: the first run is the page's whole answer. Filters, an order and a List | Board
        // choice over zero rows are controls that cannot change anything.
        const shell = await mountShell({ settingsPageId: 'triage-sources' });
        await expect(shell.getByText('Connect a source')).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Filter' })).resolves.toBeUndefined();
        await expect(shell.queryByRole('radio', { name: 'Board' })).resolves.toBeUndefined();

        const configured = await mountShell({ settingsPageId: 'triage-sources', configured: true });
        await expect(configured.getByRole('button', { name: 'Filter' })).resolves.toBeDefined();
        await expect(toolbarMenuItem(configured, 'View', 'menuitemradio', { name: 'Board' })).resolves.toBeDefined();
    });

    it('scrolls the first run with the page, so every source stays reachable on a short screen', async () => {
        // R3-02: the first run once sat in the Collection's fixed header, so on a phone the lower sources and
        // the "What happens next" steps were clipped with no way to reach them. It scrolls with the page now; a
        // populated list keeps its one scroller under a fixed toolbar.
        const scroller = (element: Element | null): Element | null => {
            for (let node = element?.parentElement ?? null; node !== null; node = node.parentElement) {
                const overflow = getComputedStyle(node).overflowY;
                if (overflow === 'auto' || overflow === 'scroll') return node;
            }
            return null;
        };
        const shell = await mountShell({ settingsPageId: 'triage-sources', secondSource: true });
        await expect(shell.getByText('Connect a source')).resolves.toBeDefined();
        expect(scroller(document.querySelector('[data-testid="triage-first-run"]'))).not.toBeNull();
        await shell.dispose();
        mounted.splice(mounted.indexOf(shell), 1);

        const configured = await mountShell({ settingsPageId: 'triage-sources', configured: true });
        await expect(configured.getByRole('textbox', { name: 'Search PRs & Issues' })).resolves.toBeDefined();
        expect(scroller(document.querySelector('[aria-label="Search PRs & Issues"]'))).toBeNull();
    });

    it('renders no control for a source that named no page', async () => {
        // Rendering one anyway is the failure this replaced, not a smaller
        // version of it: the press would reach no destination at all.
        const shell = await mountShell({});

        await expect(shell.getByText('No sources are configured')).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Connect Example Forge' }))
            .resolves.toBeUndefined();
    });

    it('renders no control on a mount that cannot navigate', async () => {
        const shell = await mountShell({ settingsPageId: 'triage-sources', canOpenSurface: false });

        await expect(shell.getByText('No sources are configured')).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Connect Example Forge' }))
            .resolves.toBeUndefined();
    });

    it('says so when the host refuses the destination', async () => {
        const shell = await mountShell({ settingsPageId: 'triage-sources', openRefuses: true });

        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Connect Example Forge' }));
        });
        await act(async () => { await Promise.resolve(); });

        // A press that silently does nothing is the same failure the Refresh
        // control refuses to be.
        await expect(shell.getByText('Example Forge settings could not be opened'))
            .resolves.toBeDefined();
    });
});

/**
 * The other half of `core/SURFACE.md` §1.4.
 *
 * **Configure sources** is the compact action of the screen with nothing usable
 * configured; it disappears the moment a connection exists. From then on
 * **Manage sources** is the ONLY source-administration entry point this page
 * has, and §1.4 routes it through the same generic Plugin Settings destination —
 * so a reader who has configured one connection must be able to add a second,
 * or repair the first, without removing what they already have and returning to
 * the unconfigured screen to get the offer back.
 */
describe('the first run of Tasks', () => {
    it('starts the personal list and offers the trackers that bring tasks when nothing is connected yet', async () => {
        // Lab `tasks-firstrun`: the personal list is already there, so its one action is New task; each tracker
        // that brings tasks is one press from its own page. A source that only lists pull requests is not offered.
        const shell = await mountShell({ settingsPageId: 'triage-sources', secondSource: true, tasks: 'personalOnly' });
        await expect(shell.getByText('Start with your own list')).resolves.toBeDefined();
        await expect(shell.getByText('Bring tasks from a tracker')).resolves.toBeDefined();
        expect((await shell.getAllByRole('button')).filter(button => button.name === 'New task')).toHaveLength(1);
        await expect(shell.queryByRole('button', { name: 'Connect Example Forge' })).resolves.toBeUndefined();
        const tracker = await shell.getByRole('button', { name: 'Connect Example Tracker' });
        await expect(shell.queryByText('No tasks yet')).resolves.toBeUndefined();
        await expect(shell.queryByRole('button', { name: 'Filter' })).resolves.toBeUndefined();
        await expect(shell.queryByRole('textbox', { name: 'Search tasks' })).resolves.toBeUndefined();
        await act(async () => { await shell.press(tracker); });
        await act(async () => { await Promise.resolve(); });
        expect(opened[0]?.view).toEqual({ pluginId: SECOND_SOURCE_PLUGIN_ID, localId: 'tracker-settings' });
    });

    it('keeps the ordinary empty answer once a tracker is connected', async () => {
        const shell = await mountShell({ settingsPageId: 'triage-sources', secondSource: true, tasks: 'trackerConnected' });
        await expect(shell.getByText('No tasks yet')).resolves.toBeDefined();
        await expect(shell.queryByText('Bring tasks from a tracker')).resolves.toBeUndefined();
    });
});

describe('Manage sources on the ordinary list screen', () => {
    it('reaches the source-owned settings page beside the sources it lists', async () => {
        const shell = await mountShell({ settingsPageId: 'triage-sources', configured: true, accountData: true });

        // The unconfigured screen — and its own Configure offer — is gone.
        await expect(shell.queryByText('No sources are configured')).resolves.toBeUndefined();
        await expect(shell.queryByRole('button', { name: 'Configure Example Forge' }))
            .resolves.toBeUndefined();

        await act(async () => {
            await pressToolbarMenuItem(shell, 'View', 'menuitem', 'Manage sources');
        });

        const configure = await shell.getByRole('button', { name: 'Configure Example Forge' });
        await act(async () => { await shell.press(configure); });
        await act(async () => { await Promise.resolve(); });

        // The same admitted destination the unconfigured screen opens, from the
        // one offer owner: no second navigation path and no Triage-owned form.
        expect(opened).toHaveLength(1);
        expect(opened[0]?.view).toEqual({ pluginId: SOURCE_PLUGIN_ID, localId: 'triage-sources' });
        expect(opened[0]?.input).toBeUndefined();
        expect(opened[0]?.subPath).toBeUndefined();
    });

    it('changes what a listed source includes from its own row', async () => {
        const corpus = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        await administerConfiguredSourceInstance({ collections: corpus.collections, declaredPurpose: 'example-forge', nowMs: 1,
            source: { pluginId: SOURCE_PLUGIN_ID, localId: 'example-forge' },
            mintSourceInstanceId: () => '11111111-1111-4111-8111-111111111111', request: { kind: 'create', draft: forgeDraft() } });
        const sheet = vi.fn(async () => ({ kind: 'dismissed' }) as unknown as JsonValue);
        const shell = await mountShell({ settingsPageId: 'triage-sources', configured: true, connect: { corpus, sheet } });
        await act(async () => { await pressToolbarMenuItem(shell, 'View', 'menuitem', 'Manage sources'); });
        await act(async () => { await pressToolbarMenuItem(shell, `More actions for ${CONNECTED_ACCOUNT.accountId}`, 'menuitem', 'Change what’s included'); });
        await act(async () => { await vi.waitFor(() => expect(opened).toHaveLength(1)); });
        expect(opened[0]?.view).toEqual({ pluginId: SOURCE_PLUGIN_ID, localId: 'triage-sources' });
        // Its account may be signed out: this is about the source already here, never a new one.
        expect(sheet).not.toHaveBeenCalled();
    });

    it('says so when the host refuses the destination it offered', async () => {
        const shell = await mountShell({
            settingsPageId: 'triage-sources',
            configured: true,
            openRefuses: true,
            accountData: true,
        });

        await act(async () => {
            await pressToolbarMenuItem(shell, 'View', 'menuitem', 'Manage sources');
        });
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Configure Example Forge' }));
        });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.getByText('Example Forge settings could not be opened'))
            .resolves.toBeDefined();
    });

    it('offers no destination for a source that named no page', async () => {
        const shell = await mountShell({ configured: true });

        await act(async () => {
            await pressToolbarMenuItem(shell, 'View', 'menuitem', 'Manage sources');
        });

        await expect(shell.queryByRole('button', { name: 'Configure Example Forge' }))
            .resolves.toBeUndefined();
    });
});
