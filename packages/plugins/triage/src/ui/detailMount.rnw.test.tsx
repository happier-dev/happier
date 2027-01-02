// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { executeSentryScanPage } from '../../../sentry/src/scan/scanIssuesPage.js';
import { matchWorkspaceRoutePatterns } from '../../../../../apps/ui/sources/components/appShell/workspace/workspaceRouteMatch.js';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { makeTodoGiveBackTakeKeyV1 } from '@happier-dev/plugin-sdk/protocol';
import { createPluginClientTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createTaskActionControlTestkit as createPluginUiTestkit } from './detail/taskActionControl.test-support.js';
import { invokeSourcePanelFixtureAction } from './sourcePanelActions.test-support.js';
import type { PluginUiTestkit, PluginUiTestkitExecuteActionInput, PluginUiTestkitHostHandlers, PluginUiTestkitOpenNewSessionInput, PluginUiTestkitOpenSurfaceInput } from '@happier-dev/plugin-sdk/testing';
import type { PluginClientActionUi } from '@happier-dev/plugin-sdk/actions';
import { SessionIdSchema } from '@happier-dev/plugin-sdk/sessions';
import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { bindTodoClaimV1, createTodoItemV1, digestTodoWorkerSessionIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { derivePluginSessionInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { Button, Text, defineUiSurface, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { PluginUiDataClient, PluginUiAccountCollectionForDefinition } from '@happier-dev/plugin-ui/data';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';
import type { AccountKvService } from '@happier-dev/plugin-sdk/storage';
import { useTriageEntryDetail, type TriageEntryDetailInputSourceV1 } from './detail/useTriageEntryDetail.js';
import { filterMenuItem, pressToolbarMenuItem, toolbarMenuItem } from './shell/toolbarMenus.test-support.js';
import { useTriageFixPullRequests } from './detail/useTriageFixPullRequests.js';
import { useTriageActions } from './actions/useTriageActions.js';
import { useTriageSavedViews } from './views/useTriageSavedViews.js';
import { useTriagePinnedEntries } from './marks/useTriagePinnedEntries.js';
import { useTriageConfiguredSources } from './configuration/useTriageConfiguredSources.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import {
    TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, TRIAGE_SEEDED_ACTIONS_V1, TriageActionsCatalogValueV1Schema,
} from '../settings/actions.js';
import { TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1 } from '../settings/savedViews.js';
import { readTriageActionsForSurface } from '../actions/actionsCatalog.js';
import { readTriageSavedViewsForSurface } from '../actions/savedViews.js';
import { TriageReadActionsInputV1Schema } from '../actions/actionsCatalogProtocol.js';
import { TriageReadSavedViewsInputV1Schema } from '../actions/savedViewsProtocol.js';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { MenuSubmenu, TaskPersonTopProps } from '@happier-dev/plugin-ui/components';
import type { HostTaskOwnWork } from '@happier-dev/plugin-ui/hostApi';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost, type PluginUiPresentationHost } from '../../../../plugin-ui/src/presentationHost/context.js';
import { HappierPageChromeProvider } from '../../../../plugin-ui/src/presentation/layout/pageChrome.js';
import { TriageDetailInstance, TriageSourceCommentComposer, useTriagePostMutationCompletion, useTriageEvidenceDisclosure, type TriageDetailPrimaryWriteV1 } from '@happier-dev/triage-sources/ui';
import { triageSourcePanelIntentKeyV1 } from '@happier-dev/triage-sources/runtime';
import * as triageProtocol from '@happier-dev/triage-protocol/v1';
import { PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1 } from '@happier-dev/plugin-sdk/ui';
import {
    buildTriageEntryRouteSegmentV1,
    TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1,
    formatTriageTimestampV1,
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
    TRIAGE_DEFAULT_FIX_ACTION_ID_V1,
    TriageConfiguredSourceInstanceV1Schema,
    TriageDetailSurfaceInputV1JsonSchema,
    TriageDetailSurfaceInputV1Schema,
    TriageEntryRefV1Schema,
    admitTriageSourceDescriptorV1,
    type TriageConfiguredSourceInstanceV1,
    type TriageScanResultV1,
    type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginUiContextEnrichmentV1, PluginUiPageNavigationV1 } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1 } from '../actions/configuredActionRunProtocol.js';
import { TriageMountedUiInputV1Schema } from '../actions/mountedUiProtocol.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 } from '../actions/resolveResourceProtocol.js';
import { TriageEditTaskActionInputV1Schema, TriageTaskDraftV1Schema } from '../actions/tasksProtocol.js';
import { TRIAGE_TASK_ORIGIN_RESOURCE_LOCAL_ID_V1, type TriageTaskOriginErrorV1Schema } from '../actions/taskOriginProtocol.js';
import { unlinkEntryFromSession } from '../sessions/entrySessionLinks.js';
import {
    TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, TriageStartEntrySessionActionResultV1Schema,
    TriageStartEntrySessionInputV1Schema, TriageUnlinkEntryFromSessionActionInputV1Schema,
    TriageUnlinkEntryFromSessionActionResultV1Schema,
    TriageStartEntrySessionResultV1Schema,
} from '../actions/entrySessionProtocol.js';
import { invokeTriageMountedUiAction } from './mountedActions.js';
import { activate as activateMountedUi } from '../actions/mountedUi.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { createTriageStartEntrySessionActionHandler } from '../actions/entrySession.js';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { graphFixture, makeTaskStartRefuse, taskTakeRefusalCases } from '../internalTasks/taskGraph.test-support.js';
import { readPassInternalTaskList } from '../internalTasks/source.js';
import { InternalTaskActionIdSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1,
    TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, TriageTransitionTaskActionInputV1Schema } from '../actions/tasksProtocol.js';
import { TriageGetResultV1Schema, TriageScanResultV1Schema, type TriageGetResultV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_MY_TASKS_ROUTE_LENS_V1 } from './navigation/openLinkedEntry.js';

type TaskGraphFixture = Awaited<ReturnType<typeof graphFixture>>;

import type { JsonValue } from '@happier-dev/plugin-sdk';

import { TriageReadEntryDetailInputV1Schema } from '../actions/entryDetailProtocol.js';
import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import { TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, TriageListEntriesInputV1Schema } from '../actions/listEntriesProtocol.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../actions/entryDetailProtocol.js';
import {
    TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1,
    TriageReobserveEntryInputV1Schema,
    TriageReobserveEntryResultV1Schema,
} from '../actions/reobserveEntryProtocol.js';
import { readTriageEntryDetail } from '../actions/readEntryDetail.js';
import { createTestkitActionInvoker, createTestkitSourceSessionRelations, readTestkitSourceSessionLinks, testkitTriageActionId } from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { listTriagePinnedEntries, setTriageEntryPinned } from '../actions/userMarks.js';
import { reobserveTriageEntry } from '../actions/reobserveEntry.js';
import { findConfiguredSourceInstanceRow, readExactConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../internalTasks/configuration.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../internalTasks/contribution.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../internalTasks/identity.js';
import { toTriageWireObservation } from '../projection/listWindowWire.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
    TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
    TriageSetEntryPinnedInputV1Schema,
} from '../actions/userMarksProtocol.js';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SESSION_LINKS_INDEX_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { fromCorpusStoredRow, toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSessionLinkRowV1, CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { deriveSessionLinkEntryTag, deriveSessionLinkTag } from '../corpus/identity/tags.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { buildTriageEntryDetailLaunchInput } from '../composer/entryDetailLaunchInput.js';
import { TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../composer/openEntryDetails.js';
import {
    TRIAGE_ROUTE_DEFAULT_LENS_V1,
    buildTriageRouteSubPathV1,
    parseTriageRouteSubPathV1,
} from './navigation/location.js';
import { TRIAGE_SHELL_FILL_TEST_ID_V1, TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1 } from './shell/root.js';
import { TRIAGE_DETAIL_TASK_SCROLL_TEST_ID_V1 } from './detail/region.js';
import { TRIAGE_TASK_PROPERTIES_TEST_ID_V1, TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1 } from './detail/taskFields.js';
import { TRIAGE_TASK_STORY_TEST_ID_V1 } from './detail/taskStory.js';
import { readTriageListWindowSnapshot, refreshTriageListWindow } from './window/mountedWindow.js';
import { renderSurface as renderShellSurface } from './surface.js';
import { TriageResourceSurface } from './resourceSurface.js';
import { renderSurface as renderEntrySessionCompanion } from './detail/sessionCompanion.js';
import { MAX_TRIAGE_LIST_WINDOW_ROWS_V1, triageEntryRowKey } from '../projection/listWindow.js';
import { createTriageEphemeralSharedScopeFixture, createTriageEphemeralSharedScopeOriginFixture } from './window/ephemeralSharedScope.test-support.js';
import { useTriageListWindow } from './window/useTriageListWindow.js';
import { useTriageListWindowViewDemand } from './window/useTriageListWindowViewDemand.js';
import { usePersonalTaskOrder } from './list/usePersonalTaskOrder.js';
import { getLinearEntry } from '../../../linear/src/source.js';
import { LINEAR_PLUGIN } from '../../../linear/src/manifest.js';
import { hostGraphql as linearHost, inaccessibleIssueError, instance as linearInstance, localRef as linearLocalRef } from '../../../linear/src/fixtures.test-support.js';
import { useGithubOverview } from '../../../scm-github/src/ui/detail/panelReaders.js';
import { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1, GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1, GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1, GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../scm-github/src/triage/contribution.js';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../scm-github/src/observations/githubProviderContracts.js';
import { encodeGithubTriageConfiguration } from '../../../scm-github/src/triage/configuration.js';
import { buildGithubCollisionScope } from '../../../scm-github/src/triage/identity.js';
import { getGithubTriageEntry } from '../../../scm-github/src/triage/operations.js';
import { GITHUB_ISSUE_RESPONSE, GITHUB_OTHER_REPOSITORY_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../scm-github/src/triage/__fixtures__/githubResponses.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from '../../../scm-github/src/triage/testkit/githubTriage.test-support.js';
import type { TriageAdmittedGetExecutorV1 } from '../composer/resolveForDispatch.js';
import { GithubOverviewResultV1Schema } from '../../../scm-github/src/triage/detail/contracts.js';
import { GithubSecurityAlertBody } from '../../../scm-github/src/ui/securityAlerts/detail.js';
import { GITHUB_SECURITY_ALERT_ACTION_IDS_V1, GithubSecurityAlertReadResultV1Schema } from '../../../scm-github/src/triage/securityAlerts/actionContracts.js';

/**
 * Opening a row all the way into the source's own detail body.
 *
 * `TargetedSurface` had exactly one appearance in the whole aggregate — a
 * comment saying it was not mounted — so every packaged source detail renderer
 * was unreachable and a reader could see rows and open none of them. This case
 * drives the real vertical: the real shell, the real selection reducer, the real
 * `entries/read-detail-v1` handler over real Collections, the real strict input
 * builder, the real `TargetedSurface`, and the host's own admission projection,
 * which validates the launch input against the PUBLISHED detail role schema
 * before any child is rendered.
 *
 * The contributor is a fixture source rather than a first-party one on purpose:
 * what is being proved is the aggregate's half of the seam, and a fixture keeps
 * the case from passing because one particular forge happens to be packaged.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';

/**
 * A SECOND configured connection to the same source, sorted after the first.
 *
 * One entry observed by two of the reader's own accounts is ordinary — a public
 * pull request both of them can see — and the corpus's instance selector breaks
 * that tie deterministically by the smaller id. So the window's own answer for
 * this entry is always `INSTANCE`, which is what makes "the launch's connection
 * won" falsifiable: with one configured connection, honouring the launch and
 * ignoring it are the same code.
 */
const SECOND_INSTANCE = '22222222-2222-4222-8222-222222222222';
const OTHER_INSTANCE = '33333333-3333-4333-8333-333333333333';
const CONTRIBUTOR_GENERATION = 'contributor-generation-a';
const TARGET_GENERATION = 'target-generation-a';
const DETAIL_RENDERER_ID = 'example-detail';
const DETAIL_BODY_TEXT = 'The example forge detail body';
const DETAIL_READ_FAILURE_DETAIL = 'The configured source account could not be reached.';
/**
 * One entry whose canonical reference is as large as the contract allows.
 *
 * `MAX_TRIAGE_COLLISION_SCOPE_UTF8_BYTES_V1` is 192 bytes and
 * `MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1` is 128, and percent-encoding triples a
 * non-Latin byte — so a perfectly ordinary entry from a non-Latin repository
 * produces a selection segment of ~750 route bytes on its own. That is what
 * makes §3.2's refusal reachable by a reader rather than only by a hand-edited
 * URL, and it is why the fixture carries a real one instead of padding a short
 * reference out with filler.
 */
const LONG_SCOPE = '設'.repeat(64);
const LONG_ENTRY_ID = '9'.repeat(128);
const LONG_REF_ROW_TITLE = 'An entry with a very long canonical reference';
/** Long enough to pad a location to the bound; bounded by the wire's 512 bytes. */
const SUMMARY_PADDING = 'x'.repeat(512);
/** A page location close to the bound whose filters and query still match the long-reference row. */
function nearlyFullLocation(): string {
    const at = (others: number) => buildTriageRouteSubPathV1({
        ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query: SUMMARY_PADDING, selection: null,
        filters: { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, scopes: [LONG_SCOPE,
            ...Array.from({ length: others }, (_value, index) => `other-scope-${index}`),
        ].map(collisionScope => ({ source: SOURCE, collisionScope })) },
    });
    let others = 0;
    while (new TextEncoder().encode(at(others + 1)).byteLength <= PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1) others += 1;
    return at(others);
}
const PROTOCOL = Object.freeze({
    id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
});
const DESCRIPTOR = Object.freeze({
    v: 1,
    purpose: 'triage-source',
    displayName: 'Example forge',
    kinds: [{
        id: 'pull-request',
        workflowSubject: 'pullRequest',
        displayName: 'Pull request',
        pluralDisplayName: 'Pull requests',
    }, {
        id: 'issue',
        workflowSubject: 'issue',
        displayName: 'Issue',
        pluralDisplayName: 'Issues',
    }],
});
const TASK_DESCRIPTOR = { ...DESCRIPTOR, kinds: DESCRIPTOR.kinds.map(kind => ({ ...kind, task: true,
    taskCapabilities: { editFields: ['title', 'body', 'dueDate'] } })) };

/** The contributor's real public manifest, as the host reads it at admission. */
const CONTRIBUTOR_MANIFEST = definePlugin({
    id: SOURCE.pluginId,
    version: '1.0.0',
    ui: {
        renderers: [{
            id: DETAIL_RENDERER_ID,
            kind: 'declarative',
            root: { kind: 'text', text: DETAIL_BODY_TEXT },
        }],
    },
}).manifest;

const CONTRIBUTOR = Object.freeze({
    pluginId: SOURCE.pluginId,
    contributionId: SOURCE.localId,
    occurrenceId: CONTRIBUTOR_GENERATION,
    sourceCustody: { kind: 'development' as const, registeredRootId: 'example-source-root' },
});

/**
 * A second admitted source at the same point, sorted ahead of the one that owns
 * the entry.
 *
 * It is what makes "the right contributor" a falsifiable claim: with one
 * contribution in the snapshot, mounting the first one and mounting the exact
 * one are the same code. Its own detail body says so, so a lookup that took the
 * first admitted contributor would render a tracker's view of a forge's pull
 * request — the exact wrong-provider mount the aggregate must not make.
 */
const OTHER_SOURCE = Object.freeze({
    pluginId: 'happier.example.another-source',
    localId: 'example-tracker',
});
const INTERNAL_TASK_CONTRIBUTOR = {
    ...CONTRIBUTOR, pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, contributionId: INTERNAL_TASK_SOURCE_V1.localId,
};
const OTHER_CONTRIBUTOR = Object.freeze({
    pluginId: OTHER_SOURCE.pluginId,
    contributionId: OTHER_SOURCE.localId,
    occurrenceId: 'other-generation-a',
    sourceCustody: { kind: 'development' as const, registeredRootId: 'other-source-root' },
});
const OTHER_DETAIL_BODY_TEXT = 'The other source detail body';
const OTHER_DETAIL_SURFACE = Object.freeze({
    point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: PROTOCOL },
    contributor: OTHER_CONTRIBUTOR,
    role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    presentation: 'content' as const,
});
const OTHER_CONTRIBUTOR_MANIFEST = definePlugin({
    id: OTHER_SOURCE.pluginId,
    version: '1.0.0',
    ui: {
        renderers: [{
            id: DETAIL_RENDERER_ID,
            kind: 'declarative',
            root: { kind: 'text', text: OTHER_DETAIL_BODY_TEXT },
        }],
    },
}).manifest;

const DETAIL_SURFACE = Object.freeze({
    point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: PROTOCOL },
    contributor: CONTRIBUTOR,
    role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    presentation: 'content' as const,
});

/**
 * The complete final declarative projection carried by a current daemon mount.
 *
 * This fixture used to provide only `{ visible: true }` because the mount wire
 * treated `model` as an opaque record. The wire now composes the strict
 * Protocol-owned projected-model schema, so retaining that partial predecessor
 * makes the host refuse the whole mount before Triage's input is considered.
 * Keep this at the real boundary rather than omitting `model`: current producers
 * publish this shape and the mounted vertical is meant to exercise it.
 */
function projectedDetailModel(input: Readonly<{
    pluginId: string;
    generation: string;
    text: string;
}>) {
    return Object.freeze({
        identity: Object.freeze({
            pluginId: input.pluginId,
            localId: DETAIL_RENDERER_ID,
            qualifiedId: `${input.pluginId}/${DETAIL_RENDERER_ID}`,
            occurrenceId: input.generation,
        }),
        visible: true,
        requiredHostMethods: Object.freeze([]),
        declarativeInventory: Object.freeze({
            actions: Object.freeze([]),
            destinations: Object.freeze([]),
            settings: Object.freeze([]),
            uiQueries: Object.freeze([]),
        }),
        root: Object.freeze({
            kind: 'text' as const,
            path: 'root',
            order: 0,
            text: input.text,
        }),
    });
}

/**
 * The exact cold admission the physical host would hold. Its `inputSchema` is
 * the PUBLISHED detail role schema, so a launch input the contract would reject
 * renders the fallback instead of the child — which is what makes this a proof
 * of the strict boundary rather than of a prop being passed along.
 */
const ADMITTED_MOUNT = Object.freeze({
    kind: 'targetedSurface',
    target: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, occurrenceId: TARGET_GENERATION,
        sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' } },
    point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: PROTOCOL },
    contributor: CONTRIBUTOR,
    role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    presentation: 'content',
    inputSchema: TriageDetailSurfaceInputV1JsonSchema,
    rendererChain: [{ pluginId: SOURCE.pluginId, localId: DETAIL_RENDERER_ID }],
    selectedRenderer: {
        identity: { pluginId: SOURCE.pluginId, localId: DETAIL_RENDERER_ID },
        renderer: {
            kind: 'declarative',
            contributionId: DETAIL_RENDERER_ID,
            model: projectedDetailModel({
                pluginId: SOURCE.pluginId,
                generation: CONTRIBUTOR_GENERATION,
                text: DETAIL_BODY_TEXT,
            }),
        },
        availability: { state: 'available', reason: 'available', diagnostics: [] },
    },
    executionOrigin: {
        serverIdentityId: 'srv_example',
        materializationRef: {
            machineId: 'machine-example',
            materializationId: `materialization-${CONTRIBUTOR_GENERATION}`,
            pluginId: SOURCE.pluginId,
        },
    },
    resourceCapability: { readable: true, dynamic: true },
    contributorTargetedContributions: {
        target: { pluginId: SOURCE.pluginId, occurrenceId: CONTRIBUTOR.occurrenceId, sourceCustody: CONTRIBUTOR.sourceCustody },
        points: [],
    },
});

const OTHER_ADMITTED_MOUNT = Object.freeze({
    ...ADMITTED_MOUNT,
    contributor: OTHER_CONTRIBUTOR,
    rendererChain: [{ pluginId: OTHER_SOURCE.pluginId, localId: DETAIL_RENDERER_ID }],
    selectedRenderer: {
        identity: { pluginId: OTHER_SOURCE.pluginId, localId: DETAIL_RENDERER_ID },
        renderer: {
            kind: 'declarative',
            contributionId: DETAIL_RENDERER_ID,
            model: projectedDetailModel({
                pluginId: OTHER_SOURCE.pluginId,
                generation: OTHER_CONTRIBUTOR.occurrenceId,
                text: OTHER_DETAIL_BODY_TEXT,
            }),
        },
        availability: { state: 'available', reason: 'available', diagnostics: [] },
    },
    executionOrigin: {
        serverIdentityId: 'srv_other',
        materializationRef: {
            machineId: 'machine-other',
            materializationId: 'materialization-other',
            pluginId: OTHER_SOURCE.pluginId,
        },
    },
    contributorTargetedContributions: {
        target: { pluginId: OTHER_SOURCE.pluginId, occurrenceId: OTHER_CONTRIBUTOR.occurrenceId, sourceCustody: OTHER_CONTRIBUTOR.sourceCustody },
        points: [],
    },
});

/** A tracker the reader's Account knows by name, without a connection to it. */
type NamedSourceFixture = Readonly<{ source: Readonly<{ pluginId: string; localId: string }>; displayName: string }>;

function surfaceContext(options: Readonly<{ contributesDetail?: boolean; tabbedDetail?: boolean; sourceSessionTab?: boolean; securityAlert?: boolean; localNavigation?: boolean; discussionTaskDetail?: boolean;
    sharedTaskEdit?: boolean;
    fixPullRequestState?: 'unprojected' | 'unreachable'; exactPullRequestState?: () => 'open' | 'merged' | 'closed';
    taskEdit?: boolean; sharedTask?: boolean; responsible?: boolean; taskGraph?: TaskGraphFixture; exactSource?: ExactSourceFixture; namedSource?: NamedSourceFixture }> = {}) {
    const contributesDetail = options.contributesDetail !== false;
    const exactSource = options.exactSource;
    return createSurfaceContextFixture({
        ...(options.responsible === undefined ? {} : { accountScope: { serverId: 'task-home', accountId: 'task-viewer' } }),
        ...(options.taskGraph === undefined ? {} : { accountScope: options.taskGraph.viewer }),
        mount: {
            kind: 'destination',
            destination: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: options.discussionTaskDetail ? TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1 : (options.taskEdit || (options.taskGraph && !options.exactPullRequestState)) ? 'tasks' : 'triage' },
            container: options.localNavigation ? 'detailsTab' : 'appPage',
            ...(options.discussionTaskDetail && options.taskGraph ? { instanceKey: buildTriageEntryRouteSegmentV1(options.taskGraph.ref('old')) } : {}),
        },
        targetedContributions: {
            target: {
                pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
                occurrenceId: TARGET_GENERATION,
                sourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
            },
            points: [{
                pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
                protocols: [{
                    protocol: PROTOCOL,
                    contributions: [{
                        // Sorted first, exactly as the admitted snapshot orders
                        // contributors, and deliberately not the entry's source.
                        contributor: OTHER_CONTRIBUTOR,
                        protocol: PROTOCOL,
                        descriptor: {
                            ...DESCRIPTOR,
                            displayName: 'Another source',
                        },
                        operations: [],
                        surfaces: [OTHER_DETAIL_SURFACE],
                    }, {
                        contributor: CONTRIBUTOR,
                        protocol: PROTOCOL,
                        descriptor: options.securityAlert ? {
                            ...DESCRIPTOR, kinds: [{ id: 'dependabot-alert', workflowSubject: 'errorIssue', displayName: 'Dependabot alert', pluralDisplayName: 'Dependabot alerts',
                                detailActions: true, detailTabs: [{ kind: 'shared', id: 'overview' }] }],
                        } : options.taskEdit ? { ...TASK_DESCRIPTOR, kinds: TASK_DESCRIPTOR.kinds.map(kind => ({ ...kind,
                            ...(options.tabbedDetail ? { detailTabs: [{ kind: 'shared', id: 'overview' }] } : {}),
                        })) } : options.sourceSessionTab ? (() => {
                            const admitted = admitTriageSourceDescriptorV1({ ...DESCRIPTOR, kinds: [{ ...DESCRIPTOR.kinds[0], detailTabs: [
                                { kind: 'shared', id: 'overview' }, { kind: 'shared', id: 'files' },
                                { kind: 'source', id: 'session', title: 'Session history' },
                            ] }] });
                            if (!admitted.ok) throw new Error(`Public descriptor refused: ${admitted.reason}`);
                            return PluginJsonValueV2Schema.parse(admitted.descriptor);
                        })() : options.fixPullRequestState !== undefined ? {
                            ...DESCRIPTOR, settingsPageId: 'settings', kinds: [{ ...DESCRIPTOR.kinds[0], workflowSubject: 'issue', detailTabs: [
                                { kind: 'shared', id: 'overview' }, { kind: 'shared', id: 'activity' },
                            ] }, { id: 'fix-pr', workflowSubject: 'pullRequest', displayName: 'Pull request',
                                pluralDisplayName: 'Pull requests', detailTabs: [
                                    { kind: 'shared', id: 'files' }, { kind: 'shared', id: 'checks' },
                                ] }],
                        } : options.tabbedDetail ? {
                            ...DESCRIPTOR, kinds: DESCRIPTOR.kinds.map((kind) => ({ ...kind, detailTabs: [
                                { kind: 'shared', id: 'overview' }, { kind: 'shared', id: 'activity' },
                                { kind: 'shared', id: 'files' }, { kind: 'shared', id: 'checks' },
                            ] })),
                        } : DESCRIPTOR,
                        operations: options.taskEdit ? ['get', 'edit'].map(role => ({
                            point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: PROTOCOL },
                            contributor: CONTRIBUTOR, role, action: { pluginId: SOURCE.pluginId, localId: role },
                        })) : [],
                        surfaces: contributesDetail ? [DETAIL_SURFACE] : [],
                    }, ...(options.namedSource === undefined ? [] : [{
                        contributor: { ...OTHER_CONTRIBUTOR, pluginId: options.namedSource.source.pluginId, contributionId: options.namedSource.source.localId },
                        protocol: PROTOCOL,
                        descriptor: { ...DESCRIPTOR, displayName: options.namedSource.displayName },
                        operations: [],
                        surfaces: [],
                    }]), ...(exactSource === undefined ? [] : [{
                        contributor: { ...CONTRIBUTOR, pluginId: exactSource.instance.instance.source.pluginId,
                            contributionId: exactSource.instance.instance.source.localId },
                        protocol: PROTOCOL,
                        descriptor: PluginJsonValueV2Schema.parse(exactSource.descriptor),
                        operations: [],
                        surfaces: exactSource.renderDetail === undefined ? [] : [{
                            ...DETAIL_SURFACE, contributor: { ...CONTRIBUTOR, pluginId: exactSource.instance.instance.source.pluginId,
                                contributionId: exactSource.instance.instance.source.localId },
                        }],
                    }]), ...(options.sharedTask ? [{
                        contributor: INTERNAL_TASK_CONTRIBUTOR, protocol: PROTOCOL,
                        descriptor: INTERNAL_TASK_DESCRIPTOR_V1,
                        surfaces: options.taskGraph ? [{ ...DETAIL_SURFACE, contributor: INTERNAL_TASK_CONTRIBUTOR }] : [],
                        operations: options.taskGraph === undefined ? [] : ['get', 'scan', 'edit', 'transition'].map(role => ({
                            point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: PROTOCOL },
                            contributor: INTERNAL_TASK_CONTRIBUTOR, role,
                            action: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: `internal/tasks/${role}-v1` },
                        })),
                        ...(options.sharedTaskEdit === undefined ? {} : {
                            surfaces: [{ ...DETAIL_SURFACE, contributor: INTERNAL_TASK_CONTRIBUTOR }],
                            operations: options.sharedTaskEdit ? [{
                                point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: PROTOCOL },
                                contributor: INTERNAL_TASK_CONTRIBUTOR, role: 'edit',
                                action: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: 'internal/tasks/edit-v1' },
                            }] : [],
                        }),
                    }] : [])],
                }],
            }],
        },
    });
}

function configuredInstance(
    sourceInstanceId: string = INSTANCE,
): TriageConfiguredSourceInstanceV1 {
    const second = sourceInstanceId === SECOND_INSTANCE;
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: SOURCE, sourceInstanceId },
        binding: {
            purpose: 'triage-source',
            account: {
                service: { pluginId: SOURCE.pluginId, localId: 'accounts' },
                accountId: second ? 'account-2' : 'account-1',
            },
        },
        localInstanceKey: 'example/repository',
        configuration: { v: 1, token: 'routing-token' },
        // Deliberately not the entry's scope label: the header renders both,
        // and a fixture where they read the same would let one stand in for the
        // other.
        locator: { v: 1, displayLabel: second ? 'Second account' : 'Example account' },
    });
}

function configuredOtherSourceInstance(): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: OTHER_SOURCE, sourceInstanceId: OTHER_INSTANCE },
        binding: {
            purpose: 'triage-source',
            account: {
                service: { pluginId: OTHER_SOURCE.pluginId, localId: 'accounts' },
                accountId: 'account-other',
            },
        },
        localInstanceKey: 'example/repository',
        configuration: { v: 1, token: 'other-routing-token' },
        locator: { v: 1, displayLabel: 'Other source account' },
    });
}

function instanceRow(sourceInstanceId: string = INSTANCE): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: `${sourceInstanceId === SECOND_INSTANCE ? 'b' : 'a'}${'0'.repeat(42)}`,
        sourceQualifiedId: `${SOURCE.pluginId}/${SOURCE.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1,
        configured: configuredInstance(sourceInstanceId),
    };
}

function otherSourceInstanceRow(): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: `c${'0'.repeat(42)}`,
        sourceQualifiedId: `${OTHER_SOURCE.pluginId}/${OTHER_SOURCE.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1,
        configured: configuredOtherSourceInstance(),
    };
}

function PostMutationProbe(): React.ReactElement {
    const complete = useTriagePostMutationCompletion();
    return (
        <Button
            title="Complete source mutation"
            onPress={() => {
                currentHarness?.mutateSourceEntry();
                void complete();
            }}
        />
    );
}

const FIXTURE_FIX_REPOSITORY = { kind: 'github', deployment: 'https://example.test', repository: 'example/repository' } as const;
const FIXTURE_CONFIGURED_AGENT = { kind: 'agent', identity: { pluginId: 'happier.test-backend', localId: 'configured' } } as const;
const FIXTURE_MAKER_AGENT = { kind: 'agent', identity: { pluginId: 'happier.test-backend', localId: 'maker' } } as const;

type ExactSourceFixture = Readonly<{
    instance: TriageConfiguredSourceInstanceV1;
    descriptor: TriageAdmittedSourceV1['descriptor'];
    executeGet: TriageAdmittedGetExecutorV1;
    renderDetail?: (input: unknown) => React.ReactNode;
}>;

function createHarness(options: Readonly<{
    exactSource?: ExactSourceFixture;
    exactPullRequestState?: () => 'open' | 'merged' | 'closed';
    securityAlert?: boolean;
    nativeRoutingToken?: string;
    authorPullRequest?: boolean;
    unassigned?: boolean;
    secondInstance?: boolean;
    secondInstanceObservesEntry?: boolean;
    firstInstanceObservesEntry?: boolean;
    secondInitialScan?: Promise<void>;
    firstInitialScan?: Promise<void>;
    /** The second connection's reads fail (a transient provider error), so it is the one Manage sources flags. */
    firstInstanceFails?: boolean;
    firstScanFailure?: () => Promise<TriageSourceFailureV1>;
    secondInstanceFails?: boolean;
    otherSourceEntry?: boolean;
    deferLinkedEntry?: boolean;
    taskEdit?: boolean;
    sharedTask?: boolean; taskGraph?: TaskGraphFixture; taskInventory?: boolean;
    sharedTaskAccess?: 'edit' | 'owner';
    uninstalledSource?: boolean;
    noActiveSource?: boolean;
    unavailableSourceCode?: string;
    /** The viewer is Responsible for the shared Task. */
    responsible?: boolean;
    absentEntryIds?: readonly string[];
    exactReadFailure?: TriageSourceFailureV1 | (() => TriageSourceFailureV1 | undefined);
    partialScan?: boolean;
    revokedEntryIds?: readonly string[];
    revokedEntryCode?: string;
}> = {}) {
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    const accountKv = createTestkitAccountKv();
    const source = options.exactSource?.instance.instance.source ?? SOURCE;
    control.sourceInstances.seed(toCorpusStoredValue({ ...instanceRow(),
        ...(options.exactSource === undefined ? {} : {
            sourceQualifiedId: `${source.pluginId}/${source.localId}`,
            configured: options.exactSource.instance,
        }),
        ...(options.noActiveSource ? { lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.retired, retiredReason: 'userRemoved' as const } : {}),
    }));
    if (options.secondInstance === true) {
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow(SECOND_INSTANCE)));
    }
    if (options.otherSourceEntry === true || options.uninstalledSource === true) {
        control.sourceInstances.seed(toCorpusStoredValue(otherSourceInstanceRow()));
    }
    /** Every connection the mounted detail actually ran a read under. */
    const readDetailInstanceIds: string[] = [];
    const readDetailInputs: Array<ReturnType<typeof TriageReadEntryDetailInputV1Schema.parse>> = [];
    const exactReads: Array<ReturnType<typeof TriageReobserveEntryInputV1Schema.parse>> = [];
    const getEntryIds: string[] = [];
    const continuedScanPages: string[] = [];
    const initialScanInstanceIds: string[] = [];
    /** Flipped to make the next pass observe nothing, so the row leaves. */
    const observes = { current: true };
    const deferLinkedEntry = { current: options.deferLinkedEntry === true };
    /** Makes one same-entry pass publish a genuinely newer observation. */
    const observationRevision = { current: 3_000 };
    let blockedDetailRead: Readonly<{
        promise: Promise<void>;
        release: () => void;
        entryId?: string;
    }> | null = null;
    let blockedReobservation: Readonly<{
        promise: Promise<void>;
        release: () => void;
        entryId?: string;
    }> | null = null;
    let failNextLinkedSessionPage = false;
    let detailReadsUnavailable = false;
    let sourceEntryMutated = false;
    let repeatNextLinkedSessionCursor = false;
    let finalLinkedSessionId: string | null = null;

    const admitted = [{
        contributor: { ...CONTRIBUTOR, pluginId: source.pluginId, contributionId: source.localId },
        protocol: PROTOCOL,
        descriptor: options.exactSource?.descriptor ?? (options.securityAlert ? { ...DESCRIPTOR, kinds: [{ id: 'dependabot-alert', workflowSubject: 'errorIssue', displayName: 'Dependabot alert', pluralDisplayName: 'Dependabot alerts' }] } : options.taskEdit ? TASK_DESCRIPTOR : DESCRIPTOR),
        operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1, ...(options.otherSourceEntry === true ? [{
        contributor: OTHER_CONTRIBUTOR,
        protocol: PROTOCOL,
        descriptor: { ...DESCRIPTOR, displayName: 'Another source' },
        operations: { listInstances: {}, scan: { source: 'other' }, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1] : []), ...(options.sharedTask ? [{
        contributor: INTERNAL_TASK_CONTRIBUTOR,
        protocol: PROTOCOL,
        descriptor: INTERNAL_TASK_DESCRIPTOR_V1,
        operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
        surfaces: {},
    } as unknown as TriageAdmittedSourceV1] : [])];

    const executeScan: TriageAdmittedOperationExecutorV1 = async (operation, input) => {
        if (input.page.kind === 'initial') initialScanInstanceIds.push(input.instance.instance.sourceInstanceId);
        if (options.taskGraph && input.instance.instance.sourceInstanceId
            === INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId) {
            return TriageScanResultV1Schema.parse(await options.taskGraph.kit.invokeAction('internal/tasks/scan-v1', input));
        }
        if (input.instance.instance.sourceInstanceId === INSTANCE && input.page.kind === 'initial') {
            await options.firstInitialScan;
            if (options.firstScanFailure !== undefined) return { kind: 'failed', failure: await options.firstScanFailure() };
        }
        if (input.instance.instance.sourceInstanceId === SECOND_INSTANCE && input.page.kind === 'initial'
            && options.secondInitialScan !== undefined) {
            await options.secondInitialScan;
        }
        if ((options.firstInstanceFails === true && input.instance.instance.sourceInstanceId === INSTANCE)
            || (options.secondInstanceFails === true && input.instance.instance.sourceInstanceId === SECOND_INSTANCE)) {
            return { kind: 'failed', failure: { class: 'transient', code: 'provider-busy' } } satisfies TriageScanResultV1;
        }
        if (input.page.kind !== 'initial') continuedScanPages.push(input.page.kind);
        if (deferLinkedEntry.current && input.page.kind === 'initial') {
            return {
                kind: 'page',
                observations: Array.from({ length: MAX_TRIAGE_LIST_WINDOW_ROWS_V1 }, (_, index) => ({
                    kind: 'present' as const,
                    localRef: { kindId: options.securityAlert ? 'dependabot-alert' : 'pull-request',
                        collisionScope: 'example/repository', entryId: `preceding-${index}` },
                    locator: testkitLocator(),
                    snapshot: testkitSnapshot({ title: `Earlier change ${index}` }),
                    viewer: testkitViewer(),
                    sourceUpdatedAtMs: observationRevision.current + 1,
                })),
                evidence: { kind: 'partial', reason: 'more-pages' },
                continuation: { v: 1, token: 'linked-entry' },
            } satisfies TriageScanResultV1;
        }
        return {
        kind: 'complete',
        observations: observes.current
            && (options.firstInstanceObservesEntry !== false
                || input.instance.instance.sourceInstanceId !== INSTANCE)
            && (options.secondInstanceObservesEntry !== false
                || input.instance.instance.sourceInstanceId !== SECOND_INSTANCE) ? [{
            kind: 'present',
            localRef: { kindId: options.securityAlert ? 'dependabot-alert' : 'pull-request', collisionScope: 'example/repository', entryId: '17' },
            locator: testkitLocator(options.nativeRoutingToken === undefined ? {} : { routingToken: options.nativeRoutingToken }),
            snapshot: testkitSnapshot({
                ...(options.unassigned === true ? { assigneeLabel: null } : {}),
                ...(options.exactPullRequestState?.() === 'merged' ? { state: { presentation: 'resolved', nativeLabel: 'Merged' } } : {}),
                title: Reflect.get(operation as object, 'source') === 'other'
                    ? 'Another source matching entry'
                    : 'Replace the duplicated normalizer',
            }),
            viewer: testkitViewer({ involvement: options.authorPullRequest ? ['author'] : options.taskEdit || options.responsible ? ['assignee'] : [] }),
            ...(options.authorPullRequest ? { repository: FIXTURE_FIX_REPOSITORY } : {}),
            sourceUpdatedAtMs: observationRevision.current,
        }, {
            kind: 'present',
            localRef: {
                kindId: options.securityAlert ? 'dependabot-alert' : 'pull-request',
                collisionScope: LONG_SCOPE,
                entryId: LONG_ENTRY_ID,
            },
            locator: testkitLocator(),
            snapshot: testkitSnapshot({
                title: LONG_REF_ROW_TITLE,
                // The one field long enough to hold the padding a near-full
                // page location needs while still MATCHING this row, now that
                // the query the location carries actually reaches the window.
                summary: SUMMARY_PADDING,
            }),
            viewer: testkitViewer(),
            sourceUpdatedAtMs: 2_000,
        }] : [],
        evidence: options.uninstalledSource === true || options.partialScan === true
            ? { kind: 'partial', reason: 'projection-budget' } : { kind: 'walkFinished' },
        } satisfies TriageScanResultV1;
    };

    async function executeAction(request: PluginUiTestkitExecuteActionInput): Promise<JsonValue> {
        const action = String(request.action);
        if (action === 'actions/read-v1') return await readTriageActionsForSurface(TriageReadActionsInputV1Schema.parse(request.input), {
            catalog: accountKv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), signal: request.signal,
        });
        if (action === 'views/read-v1') return await readTriageSavedViewsForSurface(TriageReadSavedViewsInputV1Schema.parse(request.input), {
            catalog: accountKv.catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1), mintViewId: () => 'unused', signal: request.signal,
        });
        if (action === TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1) {
            return await setTriageEntryPinned(TriageSetEntryPinnedInputV1Schema.parse(request.input), {
                collections, nowMs: () => 2_000,
            });
        }
        if (action === 'sessions/read-source-links-v1') {
            return await readTestkitSourceSessionLinks(request.input, { collections, contributions: admitted });
        }
        if (action === 'sessions/unlink-entry-v1') {
            const input = TriageUnlinkEntryFromSessionActionInputV1Schema.parse(request.input);
            const unlinked = await unlinkEntryFromSession({
                ...input, sessionId: SessionIdSchema.parse(input.sessionId), collections,
            });
            return TriageUnlinkEntryFromSessionActionResultV1Schema.parse({ v: 1, status: unlinked.status });
        }
        if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
            return await listTriagePinnedEntries(
                TriageListPinnedEntriesInputV1Schema.parse(request.input),
                { collections, nowMs: () => 2_000 },
            );
        }
        if (action === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
            // The real handler over the real Collections; only the invocation
            // context's caller stamp is the host's to supply.
            const detailInput = TriageReadEntryDetailInputV1Schema.parse(request.input);
            // Selection re-observation can replace an in-flight detail read. An
            // Account outage affects that replacement too, until the test restores it.
            if (detailInput.linkedSessionsCursor === undefined && detailReadsUnavailable) {
                throw new PluginError({ code: 'unavailable', message: DETAIL_READ_FAILURE_DETAIL, retryable: true });
            }
            if (detailInput.linkedSessionsCursor !== undefined && failNextLinkedSessionPage) {
                failNextLinkedSessionPage = false;
                throw new Error('linked Session page unavailable');
            }
            readDetailInstanceIds.push(detailInput.sourceInstanceId);
            readDetailInputs.push(detailInput);
            const blocked = blockedDetailRead;
            if (blocked !== null
                && (blocked.entryId === undefined || blocked.entryId === detailInput.entryRef.entryId)) {
                await blocked.promise;
            }
            const result = await readTriageEntryDetail(
                detailInput,
                {
                    sourceRelations: createTestkitSourceSessionRelations({ collections, contributions: admitted,
                        executeAction: options.taskGraph?.invoke }),
                },
            );
            if (detailInput.linkedSessionsCursor !== undefined && repeatNextLinkedSessionCursor) {
                repeatNextLinkedSessionCursor = false;
                return result.kind === 'read'
                    ? { ...result, linkedSessionsNextCursor: detailInput.linkedSessionsCursor }
                    : result;
            }
            return result;
        }
        if (action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
            const input = TriageReobserveEntryInputV1Schema.parse(request.input);
            exactReads.push(input);
            // A selection now performs an authoritative get before any mutation.
            // Capture provider state when the request starts, including for late replies.
            const mutated = sourceEntryMutated;
            const blocked = blockedReobservation;
            if (blocked !== null
                && (blocked.entryId === undefined || blocked.entryId === input.entryRef.entryId)) {
                blockedReobservation = null;
                await blocked.promise;
            }
            const isLongEntry = input.entryRef.entryId === LONG_ENTRY_ID;
            const isOtherSource = input.entryRef.source.pluginId === OTHER_SOURCE.pluginId;
            const result = await reobserveTriageEntry(input, {
                readConfiguredInstance: async (id, cancellation) => {
                    if (options.taskGraph && id === INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId) {
                        return INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
                    }
                    const row = input.sourceInstanceRowId === undefined
                        ? await findConfiguredSourceInstanceRow(collections.sourceInstances, id, cancellation)
                        : await readExactConfiguredSourceInstanceRow(collections.sourceInstances, {
                            sourceInstanceId: id, configurationRowId: input.sourceInstanceRowId,
                        }, cancellation);
                    return row?.value.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.active ? row.value.configured : null;
                },
                readSourceSnapshot: async () => ({ contributions: admitted }),
                nowMs: () => observationRevision.current,
                // The fixture source is the external provider boundary; admission and qualification stay real.
                executeGet: async (operation, request, cancellation) => {
                    getEntryIds.push(request.localRef.entryId);
                    if (options.exactSource !== undefined) return options.exactSource.executeGet(operation, request, cancellation);
                    if (options.taskGraph && request.instance.instance.sourceInstanceId
                        === INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId) {
                        return TriageGetResultV1Schema.parse(await options.taskGraph.kit.invokeAction('internal/tasks/get-v1', request));
                    }
                    const failure = typeof options.exactReadFailure === 'function' ? options.exactReadFailure() : options.exactReadFailure;
                    if (failure !== undefined) {
                        return { kind: 'unresolved', localRef: request.localRef, failure };
                    }
                    if (options.revokedEntryIds?.includes(request.localRef.entryId)) {
                        return { kind: 'unresolved', localRef: request.localRef, failure: { class: 'permission', code: options.revokedEntryCode ?? 'task_not_found' } };
                    }
                    if (options.absentEntryIds?.includes(request.localRef.entryId)) {
                        return { kind: 'absent', localRef: request.localRef };
                    }
                    const pullRequestState = options.exactPullRequestState?.();
                    return {
                        kind: 'present',
                        localRef: request.localRef,
                        locator: testkitLocator(options.nativeRoutingToken === undefined ? {} : { routingToken: options.nativeRoutingToken }),
                        snapshot: testkitSnapshot({
                            ...(options.unassigned === true ? { assigneeLabel: null } : {}),
                            ...(options.taskEdit ? { projectionTruncated: true } : {}),
                            ...(pullRequestState === 'merged' ? { state: { presentation: 'resolved', nativeLabel: 'Merged' } }
                                : pullRequestState === 'closed' ? { state: { presentation: 'closed', nativeLabel: 'Closed' } } : {}),
                            title: options.sharedTask
                                ? 'Review onboarding checklist'
                                : isLongEntry
                                ? LONG_REF_ROW_TITLE
                                : isOtherSource
                                    ? 'Another source matching entry'
                                    : mutated
                                        ? 'Replace the duplicated normalizer after mutation'
                                        : 'Replace the duplicated normalizer',
                        }),
                        viewer: testkitViewer({ involvement: options.authorPullRequest ? ['author'] : options.taskEdit || options.responsible ? ['assignee'] : [] }),
                        ...(options.authorPullRequest ? { repository: FIXTURE_FIX_REPOSITORY } : {}),
                        sourceUpdatedAtMs: observationRevision.current,
                        ...(options.sharedTaskAccess === undefined ? {} : { detailData: { state: 'unstarted', access: options.sharedTaskAccess } }),
                        ...(options.responsible ? { taskFields: { title: 'Review onboarding checklist', body: 'Read it before Friday.' } } : options.taskEdit ? { taskFields: {
                            title: mutated ? 'Replace the duplicated normalizer after mutation' : 'Replace the duplicated normalizer',
                            body: 'Complete source notes\n\nPreserve Markdown.  \n', dueDate: '2026-11-20',
                        } } : {}),
                    };
                },
            });
            if (result.kind !== 'observed') return result;
            const { entryRef, ...observation } = result.observation;
            return { ...result, entryRef, observation: toTriageWireObservation(observation) };
        }
        return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
            requestId: 'disabled-source-invocation',
            sourceInstances: collections.sourceInstances,
            readSourceSnapshot: async () => options.unavailableSourceCode === undefined
                ? { contributions: admitted }
                : { contributions: [], unavailablePlugins: [{ pluginId: SOURCE.pluginId, code: options.unavailableSourceCode }] },
            executeScan,
            nowMs: () => Date.now(),
            ...(options.taskGraph === undefined || !options.taskInventory ? {} : { readInternalTasks: () => readPassInternalTaskList({
                signal: new AbortController().signal,
                services: { actions: { execute: options.taskGraph!.invoke } },
            } as unknown as Parameters<typeof readPassInternalTaskList>[0]) }),
        });
    }

    return {
        accountKv,
        collections,
        executeAction,
        observes,
        deferLinkedEntry,
        readDetailInstanceIds,
        readDetailInputs,
        exactReads,
        getEntryIds,
        continuedScanPages,
        initialScanInstanceIds,
        async seedPins(ids: readonly string[]) {
            for (const entryId of ids) await setTriageEntryPinned({ v: 1, pinned: true,
                entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId },
                displayAtMark: { title: `Pinned change ${entryId}`, scopeLabel: 'example/repository' },
            }, { collections, nowMs: () => 2_000 });
        },
        ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
        readSessionTitle(sessionId: string): string {
            return sessionId === finalLinkedSessionId ? 'Linked Session 201' : `Linked ${sessionId}`;
        },
        async seedLinkedSessions(count: number): Promise<void> {
            const entryRef = TriageEntryRefV1Schema.parse({
                source: SOURCE,
                kindId: options.securityAlert ? 'dependabot-alert' : 'pull-request',
                collisionScope: 'example/repository',
                entryId: '17',
            });
            const entryTag = await deriveSessionLinkEntryTag(collections.sessionLinks, entryRef);
            const links = await Promise.all(Array.from({ length: count }, async (_unused, index) => {
                const sessionId = `session-linked-${String(index + 1).padStart(3, '0')}`;
                const linkTag = await deriveSessionLinkTag(collections.sessionLinks, entryRef, sessionId);
                return {
                    linkTag,
                    entryTag,
                    sessionId,
                    linkedAtMs: 4_000 + index,
                    entryRef,
                    identityEntryRef: entryRef,
                    displayPathAtLink: 'example/repository#17',
                } satisfies CorpusSessionLinkRowV1;
            }));
            for (const link of links) control.sessionLinks.seed(toCorpusStoredValue(link));
            const first = await collections.sessionLinks.query({
                index: 'by-entry',
                prefix: [entryTag],
                order: 'asc',
                limit: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
            });
            if (first.nextCursor === undefined) return;
            const second = await collections.sessionLinks.query({
                index: 'by-entry',
                prefix: [entryTag],
                order: 'asc',
                cursor: first.nextCursor,
                limit: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
            });
            const finalRow = second.rows[0];
            if (finalRow === undefined) throw new Error('Expected the final linked Session row.');
            finalLinkedSessionId = fromCorpusStoredRow<CorpusSessionLinkRowV1>(finalRow).value.sessionId;
        },
        failNextLinkedSessionPage(): void {
            failNextLinkedSessionPage = true;
        },
        setDetailReadsUnavailable(unavailable: boolean): void {
            detailReadsUnavailable = unavailable;
        },
        mutateSourceEntry(): void {
            sourceEntryMutated = true;
        },
        restoreSourceEntry(): void {
            sourceEntryMutated = false;
        },
        repeatNextLinkedSessionCursor(): void {
            repeatNextLinkedSessionCursor = true;
        },
        publishNewerObservation(): void {
            observationRevision.current += 1;
        },

        blockNextDetailRead(entryId?: string): () => void {
            let release!: () => void;
            const promise = new Promise<void>((resolve) => { release = resolve; });
            blockedDetailRead = { promise, release, ...(entryId === undefined ? {} : { entryId }) };
            const blocked = blockedDetailRead;
            return () => {
                if (blockedDetailRead === blocked) blockedDetailRead = null;
                release();
            };
        },
        blockNextReobservation(entryId?: string): () => void {
            let release!: () => void;
            const promise = new Promise<void>((resolve) => { release = resolve; });
            blockedReobservation = { promise, release, ...(entryId === undefined ? {} : { entryId }) };
            return release;
        },
    };
}

const mounted: PluginUiTestkit[] = [];
const securityAlertActivity = { active: true, activeSignal: new AbortController().signal };
const securityAlertRenderers = { renderMarkdown: () => null, renderOutcome: () => null };
const FIXTURE_PRIMARY_WRITE: TriageDetailPrimaryWriteV1 = {
    title: 'Fixture primary write', pending: false, disabledReason: null, execute: async () => {},
};
function PrimaryWriteProbe(): React.ReactElement {
    const host = useTriageEvidenceDisclosure().primaryWrite;
    const offer = host?.offer;
    React.useLayoutEffect(() => {
        offer?.(FIXTURE_PRIMARY_WRITE);
        return () => { offer?.(null); };
    }, [offer]);
    return <Text value={host?.value?.title ?? 'No primary write host'} />;
}
let currentHarness: ReturnType<typeof createHarness> | null = null;
/**
 * The last same-page replacement this mount asked the host for.
 *
 * The Back case below settles the page's OWN declared step rather than a
 * hand-written location, so it cannot pass against a shell that declares no
 * step, declares one that still names the selected entry, or spells the route
 * differently than it parses it.
 */
let lastPageLocation: Readonly<{ subPath: string; backLocation: string | undefined }> | null = null;
let lastPageNavigation: PluginUiPageNavigationV1 | null = null;

type OwnHost = Partial<Pick<PluginUiPresentationHost, 'taskOwnWork' | 'taskShareSheet' | 'renderTaskPersonTop' | 'renderSessionQuestion' | 'renderSessionPart' | 'renderWorkflowRunsForSubject'>>;
function OwnPresentationHost({ children, parentMenu, ...own }: React.PropsWithChildren<OwnHost & Readonly<{ parentMenu?: boolean }>>) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host, ...own, ...(parentMenu !== true ? {} : { renderPopover: popover => {
        const { menu } = popover;
        const parent = popover.open ? menu?.items?.find(item => item.id === 'parent')?.submenu : undefined;
        return parent === undefined ? host.renderPopover(popover)
            : <ParentChoices submenu={parent} onSelect={id => menu?.onSelect?.(id, { anchorRef: popover.anchorRef })} />;
    } }) }}>
        {children}
    </PluginUiPresentationHostProviderInternal>;
}
/** The app's menu draws submenus, the test host's does not: the Parent choices as the app opens and reads them. */
function ParentChoices(props: Readonly<{ submenu: MenuSubmenu; onSelect: (id: string) => void }>) {
    const { submenu } = props;
    const open = React.useRef(submenu.onOpen);
    React.useEffect(() => { open.current?.(); }, []);
    return <>{submenu.readChoices?.().map(choice => <Button key={choice.id} testID="parent-choice" title={choice.label} onPress={() => props.onSelect(choice.id)} />)}</>;
}

async function mountShell(
    options: Readonly<{
        exactSource?: ExactSourceFixture;
        exactPullRequestState?: () => 'open' | 'merged' | 'closed';
        unassigned?: boolean;
        contributesDetail?: boolean;
        resource?: boolean;
        localNavigation?: boolean;
        discussionTaskDetail?: boolean;
        onDiscussionPaneMenuSelect?: (id: string) => void;
        coversDiscussion?: boolean;
        sourcePanelProbe?: boolean;
        subPath?: string;
        discussionTask?: ReturnType<TaskGraphFixture['ref']>;
        taskPageChrome?: boolean;
        launchInput?: JsonValue;
        deliveredLaunch?: { current: JsonValue | undefined };
        explicitOpen?: boolean | (() => boolean);
        peopleDirectory?: PluginUiPresentationHost['usePeopleDirectory'];
        deferSourceDescriptor?: boolean;
        absentEntryIds?: readonly string[];
        /** The host's private-work door, as the app binds it. */
        taskOwnWork?: HostTaskOwnWork;
        taskShareSheet?: OwnHost['taskShareSheet'];
        renderTaskPersonTop?: OwnHost['renderTaskPersonTop'];
        renderWorkflowRunsForSubject?: OwnHost['renderWorkflowRunsForSubject'];
        parentMenu?: boolean;
        renderSessionQuestion?: PluginUiPresentationHost['renderSessionQuestion'];
        renderSessionPart?: PluginUiPresentationHost['renderSessionPart'];
        responsible?: boolean;
        exactReadFailure?: TriageSourceFailureV1 | (() => TriageSourceFailureV1 | undefined);
        partialScan?: boolean;
    revokedEntryIds?: readonly string[];
    revokedEntryCode?: string;
        secondInstance?: boolean;
        secondInstanceObservesEntry?: boolean;
        firstInstanceObservesEntry?: boolean;
        secondInitialScan?: Promise<void>;
        firstInitialScan?: Promise<void>;
        firstInstanceFails?: boolean;
        firstScanFailure?: () => Promise<TriageSourceFailureV1>;
        secondInstanceFails?: boolean;
        /** Read configured sources from the harness's Account Collections, as a live Account-backed mount does. */
        accountData?: boolean;
        beforeSourceRosterQuery?: () => Promise<void>;
        wrapAccountKv?: (kv: AccountKvService) => AccountKvService;
        watchAccountData?: PluginUiDataClient['watchAccountData'];
        detailHost?: Pick<PluginUiTestkitHostHandlers, 'openSurface' | 'openNewSession' | 'presentActionFailure' | 'selectActionInput' | 'watchSession'> & {
            executeAction?: (request: PluginUiTestkitExecuteActionInput) => Promise<JsonValue | undefined>;
        };
        pinnedEntryIds?: readonly string[];
        namedSource?: NamedSourceFixture;
        noScannedEntries?: boolean;
        noActiveSource?: boolean;
    unavailableSourceCode?: string;
        otherSourceEntry?: boolean;
        deferLinkedEntry?: boolean;
        linkedSessionCount?: number;
        linkedSessionsAttention?: true;
        sessionTitle?: string;
        archivedSessionId?: string;
        hostedDetail?: boolean;
        graphPageScope?: ReturnType<typeof createTriageEphemeralSharedScopeFixture>;
        pluginVersion?: string;
        detailTab?: ReturnType<typeof createSurfaceContextFixture>['mount'];
        holdGraphDelete?: () => boolean | void;
        offerPrimaryWrite?: boolean;
        pullRequestFixWrite?: React.ReactElement;
        tabbedDetail?: boolean;
        sourceOverviewProbe?: boolean;
        securityAlert?: boolean;
        onSecurityAlertWrite?: (request: PluginUiTestkitExecuteActionInput) => void;
        onOverviewRead?: () => void;
        sourceSessionTab?: boolean;
        activeSurface?: boolean;
        hostTarget?: { ready: boolean; pending?: boolean; executionReady?: boolean };
        automaticDemandOnly?: boolean;
        onAggregateRead?: () => void;
        rosterFailure?: () => PluginError | undefined;
        refusedHostReads?: Set<string>;
        detailFailure?: PluginError;
        mountedActionFailure?: 'reject' | 'unavailable';
        onMountedOperation?: (operation: ReturnType<typeof TriageMountedUiInputV1Schema.parse>['operation']) => void;
        onNotification?: (notification: Readonly<{ message: string; severity?: string }>) => void;
        onDiagnostic?: (data: Readonly<{ code: string }>) => void;
        fixPullRequestState?: 'unprojected' | 'unreachable';
        taskEdit?: boolean;
        sharedTask?: boolean; taskGraph?: TaskGraphFixture; taskInventory?: boolean;
        sharedTaskAccess?: 'edit' | 'owner';
        taskPin?: Readonly<{ entryRef: ReturnType<TaskGraphFixture['ref']>; title: string }>;
        readSession?: PluginUiTestkitHostHandlers['readSession'];
        sharedTaskEdit?: boolean;
        uninstalledSource?: boolean;
        onTaskEdit?: (input: unknown) => void;
        onTaskDraft?: (input: unknown) => void;
        taskOrigin?: ReturnType<typeof TriageTaskOriginErrorV1Schema.parse>;
        publishCurrentUiContext?: (context: PluginUiContextEnrichmentV1 | null) => void;
        onPageNavigation?: (navigation: PluginUiPageNavigationV1 | null) => void;
        onPageLocationRequest?: (subPath: string) => void;
        replacePageLocation?: (request: Readonly<{
            subPath: string;
            backLocation: string | undefined;
            signal: AbortSignal;
        }>) => string | Promise<string>;
        onHarness?: (harness: ReturnType<typeof createHarness>) => void;
    }> = {},
): Promise<PluginUiTestkit> {
    const harness = createHarness({
        ...(options.exactSource === undefined ? {} : { exactSource: options.exactSource }),
        exactPullRequestState: options.exactPullRequestState,
        unassigned: options.unassigned,
        ...(options.pullRequestFixWrite === undefined ? {} : { authorPullRequest: true }),
        ...(options.securityAlert ? { securityAlert: true, nativeRoutingToken: 'example/repository' } : {}),
        ...(options.sourceOverviewProbe ? { nativeRoutingToken: 'example/repository' } : {}),
        ...(options.secondInstance === undefined ? {} : { secondInstance: options.secondInstance }),
        ...(options.firstInstanceFails === undefined ? {} : { firstInstanceFails: options.firstInstanceFails }),
        ...(options.firstScanFailure === undefined ? {} : { firstScanFailure: options.firstScanFailure }),
        ...(options.secondInstanceFails === undefined ? {} : { secondInstanceFails: options.secondInstanceFails }),
        ...(options.secondInstanceObservesEntry === undefined
            ? {}
            : { secondInstanceObservesEntry: options.secondInstanceObservesEntry }),
        ...(options.firstInstanceObservesEntry === undefined
            ? {}
            : { firstInstanceObservesEntry: options.firstInstanceObservesEntry }),
        ...(options.firstInitialScan === undefined ? {} : { firstInitialScan: options.firstInitialScan }),
        ...(options.secondInitialScan === undefined ? {} : { secondInitialScan: options.secondInitialScan }),
        ...(options.otherSourceEntry === undefined ? {} : { otherSourceEntry: options.otherSourceEntry }),
        ...(options.deferLinkedEntry === undefined ? {} : { deferLinkedEntry: options.deferLinkedEntry }),
        ...(options.taskEdit === undefined ? {} : { taskEdit: options.taskEdit }),
        ...(options.sharedTask === undefined ? {} : { sharedTask: options.sharedTask }),
        ...(options.sharedTaskAccess === undefined ? {} : { sharedTaskAccess: options.sharedTaskAccess }),
        ...(options.responsible === undefined ? {} : { responsible: options.responsible }),
        ...(options.taskGraph === undefined ? {} : { taskGraph: options.taskGraph, taskInventory: options.taskInventory }),
        ...(options.uninstalledSource === undefined ? {} : { uninstalledSource: options.uninstalledSource }),
        ...(options.noActiveSource === undefined ? {} : { noActiveSource: options.noActiveSource }),
        ...(options.unavailableSourceCode === undefined ? {} : { unavailableSourceCode: options.unavailableSourceCode }),
        ...(options.absentEntryIds === undefined ? {} : { absentEntryIds: options.absentEntryIds }),
        ...(options.exactReadFailure === undefined ? {} : { exactReadFailure: options.exactReadFailure }),
        ...(options.partialScan === undefined ? {} : { partialScan: options.partialScan }),
        ...(options.revokedEntryIds === undefined ? {} : { revokedEntryIds: options.revokedEntryIds }),
        ...(options.revokedEntryCode === undefined ? {} : { revokedEntryCode: options.revokedEntryCode }),
    });
    currentHarness = harness;
    options.onHarness?.(harness);
    let hostSubPath = options.subPath ?? '';
    if (options.pinnedEntryIds) await harness.seedPins(options.pinnedEntryIds);
    if (options.taskPin !== undefined) {
        await setTriageEntryPinned({ v: 1, pinned: true, entryRef: options.taskPin.entryRef,
            displayAtMark: { title: options.taskPin.title, scopeLabel: 'Tasks' },
        }, { collections: harness.collections, nowMs: () => 2_000 });
    }
    if (options.noScannedEntries) harness.observes.current = false;
    if (options.linkedSessionCount !== undefined) {
        await harness.seedLinkedSessions(options.linkedSessionCount);
    }
    lastPageLocation = null;
    lastPageNavigation = null;
    let fixture!: PluginUiTestkit;
    let failFixRead = options.fixPullRequestState === 'unreachable';
    // The real host records the declaration before publishing its async context
    // projection. A press can arrive before that projection finishes rendering.
    let pageNavigation: PluginUiPageNavigationV1 | null = null;
    const projectPage = (request?: string) => ({ columnVisible: true,
        ...(pageNavigation === null ? {} : { navigation: {
            pageKind: pageNavigation.pageKind, items: pageNavigation.items,
            tabIds: pageNavigation.items.map(item => item.value), presentation: 'local' as const,
            ...(request === undefined ? {} : { request }),
        } }),
    });
    const admittedSurface = {
        ...surfaceContext(options),
        ...(options.discussionTask === undefined ? {} : { mount: {
            kind: 'destination' as const, container: 'detailsTab' as const,
            destination: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1 },
            instanceKey: buildTriageEntryRouteSegmentV1(options.discussionTask),
        } }),
        ...(options.pullRequestFixWrite === undefined ? {} : {
            accountScope: { serverId: 'server-a', accountId: 'fixture-account' },
            preferredAgent: { targetKey: buildAgentTargetKeyV2(FIXTURE_CONFIGURED_AGENT), label: 'Configured Agent' },
        }),
    };
    // The host retains one delivered launch object until navigation retires it.
    const pageLaunch = { kind: 'explicit' as const };
    const { explicitOpen } = options;
    const isExplicitOpen = typeof explicitOpen === 'function' ? explicitOpen : () => explicitOpen === true;
    const resource = { kind: 'pullRequest' as const, url: 'https://example.test/pull/17' };
    const resourceSurface = defineUiSurface(() => <TriageResourceSurface resource={resource} />);
    const exactFixture = options.exactSource;
    const exactIdentity = exactFixture?.instance.instance.source;
    const exactRenderer = exactFixture?.renderDetail;
    const exactMount = exactIdentity === undefined || exactRenderer === undefined ? null : (() => {
        const { pluginId, localId: contributionId } = exactIdentity;
        const identity = { pluginId, localId: DETAIL_RENDERER_ID };
        const contributor = { ...CONTRIBUTOR, pluginId, contributionId };
        return { ...ADMITTED_MOUNT, contributor, rendererChain: [identity],
            executionOrigin: { ...ADMITTED_MOUNT.executionOrigin,
                materializationRef: { ...ADMITTED_MOUNT.executionOrigin.materializationRef, pluginId },
            },
            contributorTargetedContributions: { ...ADMITTED_MOUNT.contributorTargetedContributions,
                target: { ...ADMITTED_MOUNT.contributorTargetedContributions.target, pluginId },
            },
            selectedRenderer: { ...ADMITTED_MOUNT.selectedRenderer, identity, renderer: {
                ...ADMITTED_MOUNT.selectedRenderer.renderer,
                model: projectedDetailModel({ pluginId, generation: CONTRIBUTOR_GENERATION, text: DETAIL_BODY_TEXT }),
            } },
        };
    })();
    const { targetedContributions: _targetedContributions, ...accountSurface } = admittedSurface;
    const dataClient = options.accountData === true
        ? harnessDataClient(harness, options.watchAccountData, options.beforeSourceRosterQuery, options.wrapAccountKv) : undefined;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-186', mountNonce: 'fixture-mount-186' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: options.pluginVersion ?? '0.0.0' },
            ...(options.subPath === undefined ? {} : { subPath: options.subPath }),
            ...(options.launchInput === undefined ? {} : { launchInput: options.launchInput }),
            // The semantic host omits activity. This page is presented unless
            // a test explicitly marks its surface hidden.
            surface: (context) => {
                const entry = (options.resource ? resourceSurface : renderShellSurface)(
                    { ...context,
                        ...(options.holdGraphDelete && options.taskGraph ? {
                            hostApi: heldGraphDeleteHost(context.hostApi, options.taskGraph.host, options.holdGraphDelete),
                        } : {}),
                        ...(options.deliveredLaunch === undefined ? {} : { launchInput: options.deliveredLaunch.current }),
                        ...(isExplicitOpen() ? { launch: pageLaunch } : {}),
                        activity: { active: options.activeSurface ?? true } });
                const shown = dataClient === undefined ? entry
                    : React.cloneElement(entry as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>, { dataClient });
                const own: OwnHost = {
                    ...(options.taskOwnWork === undefined ? {} : { taskOwnWork: options.taskOwnWork }),
                    ...(options.taskShareSheet === undefined ? {} : { taskShareSheet: options.taskShareSheet }),
                    ...(options.renderTaskPersonTop === undefined ? {} : { renderTaskPersonTop: options.renderTaskPersonTop }),
                    ...(options.renderWorkflowRunsForSubject === undefined ? {} : { renderWorkflowRunsForSubject: options.renderWorkflowRunsForSubject }),
                    ...(options.renderSessionQuestion === undefined ? {} : { renderSessionQuestion: options.renderSessionQuestion }),
                    ...(options.renderSessionPart === undefined ? {} : { renderSessionPart: options.renderSessionPart }),
                };
                if (options.discussionTaskDetail && options.hostedDetail) {
                    const root = shown as unknown as React.ReactElement<React.PropsWithChildren>;
                    const chrome = {
                        showsTitle: false,
                        renderPaneTabHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
                            <header aria-label="Task pane"><h2 role="heading" aria-level={2}>{title}</h2>{actions}</header>
                        ),
                        ...(options.onDiscussionPaneMenuSelect === undefined ? {} : { paneTabMenu: {
                            items: [{ id: 'keep', label: 'Keep tab' }],
                            onSelect: options.onDiscussionPaneMenuSelect,
                        } }),
                    };
                    const content = Object.keys(own).length === 0 && options.parentMenu === undefined ? root.props.children : (
                        <OwnPresentationHost {...own} {...(options.parentMenu === undefined ? {} : { parentMenu: options.parentMenu })}>{root.props.children}</OwnPresentationHost>
                    );
                    return React.cloneElement(root, undefined, <HappierPageChromeProvider chrome={chrome}>{content}</HappierPageChromeProvider>);
                }
                if (options.coversDiscussion) {
                    const root = shown as unknown as React.ReactElement<React.PropsWithChildren>;
                    return React.cloneElement(root, undefined, <HappierPageChromeProvider chrome={{ showsTitle: false,
                        renderPageMenu: menu => <nav aria-label="Task pages">{menu}</nav> }}>{root.props.children}</HappierPageChromeProvider>);
                }
                if (options.taskPageChrome) {
                    const root = shown as unknown as React.ReactElement<React.PropsWithChildren>;
                    return React.cloneElement(root, undefined, <HappierPageChromeProvider chrome={{ showsTitle: false, columnMaxWidthPx: 1100 }}>
                        {root.props.children}
                    </HappierPageChromeProvider>);
                }
                if (Object.keys(own).length === 0 && options.parentMenu === undefined) return shown;
                // Inside the surface's own provider, which the test host's Action buttons need too.
                const root = shown as unknown as React.ReactElement<React.PropsWithChildren>;
                return React.cloneElement(root, undefined, <OwnPresentationHost {...own} {...(options.parentMenu === undefined ? {} : { parentMenu: options.parentMenu })}>{root.props.children}</OwnPresentationHost>);
            },
            surfaceContext: options.hostTarget?.ready === false
                ? { ...accountSurface, machineConnectionPending: options.hostTarget.pending ?? true,
                    ...(options.hostTarget.executionReady === undefined ? {} : { machineExecutionReady: options.hostTarget.executionReady }) }
                : options.deferSourceDescriptor ? { ...admittedSurface, targetedContributions: {
                    ...admittedSurface.targetedContributions!, points: [],
                } } : options.detailTab === undefined ? admittedSurface : { ...admittedSurface, mount: options.detailTab },
            adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({
                ...(options.taskGraph ? { actionBindings: { commit: controls.commit } } : {}),
                ephemeralSharedScope: options.graphPageScope ?? harness.ephemeralSharedScope,
                sessions: true,
                overlays: true,
                ...(options.peopleDirectory === undefined ? {} : { peopleDirectory: options.peopleDirectory }),
                ...(options.hostedDetail ? { detailsPane: { available: true } } : {}),
                targetedSurfaces: {
                    readCurrentMounts: () => exactMount === null ? [ADMITTED_MOUNT, OTHER_ADMITTED_MOUNT] : [exactMount],
                    readContributorManifest: (pluginId: string) => (
                        pluginId === exactMount?.contributor.pluginId ? { ...CONTRIBUTOR_MANIFEST, id: pluginId }
                            : pluginId === OTHER_SOURCE.pluginId ? OTHER_CONTRIBUTOR_MANIFEST
                            : CONTRIBUTOR_MANIFEST
                    ),
                    renderAdmittedContent: ({ content, launchInput }) => options.securityAlert ? (
                        <TriageDetailInstance><GithubSecurityAlertBody input={TriageDetailSurfaceInputV1Schema.parse(launchInput)}
                            detailActivity={securityAlertActivity}
                            renderers={securityAlertRenderers} /></TriageDetailInstance>
                    ) : exactRenderer !== undefined ? exactRenderer(launchInput) : (
                        <>{content}<PostMutationProbe />{options.pullRequestFixWrite ?? (options.offerPrimaryWrite ? <PrimaryWriteProbe /> : null)}
                          {options.sourcePanelProbe ? <ResourceSourcePanelProbe /> : null}
                          {options.sourceOverviewProbe ? <MountedOverviewProbe input={launchInput} /> : null}</>
                    ),
                },
            }),
            handlers: {
                ...(options.detailHost?.openSurface === undefined ? {} : { openSurface: options.detailHost.openSurface }),
                ...(options.detailHost?.openNewSession === undefined ? {} : { openNewSession: options.detailHost.openNewSession }),
                ...(options.localNavigation ? {} : { setPageNavigation: async ({ navigation }: { navigation: PluginUiPageNavigationV1 | null }) => {
                    pageNavigation = navigation;
                    lastPageNavigation = navigation;
                    options.onPageNavigation?.(navigation);
                    if (!fixture) return;
                    const current = await fixture.context.hostApi.context();
                    await fixture.updateSurface({ ...current, page: projectPage() });
                } }),
                readSession: options.readSession ?? (({ sessionId }) => ({
                    sessionId, title: options.sessionTitle ?? harness.readSessionTitle(sessionId),
                    lifecycle: sessionId === options.archivedSessionId ? 'archived' : 'active',
                    runtime: 'waiting', operational: 'ready',
                    workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' }, pendingPermissions: [],
                })),
                watchSession: options.detailHost?.watchSession,
                selectActionInput: options.detailHost?.selectActionInput,
                presentActionFailure: options.detailHost?.presentActionFailure,
                notify: async (notification) => { options.onNotification?.(notification); },
                diagnostic: ({ data }) => { options.onDiagnostic?.(data); },
                publishCurrentUiContext: ({ enrichment }) => options.publishCurrentUiContext?.(enrichment),
                readResource: async ({ resource }) => {
                    if (resource !== TRIAGE_TASK_ORIGIN_RESOURCE_LOCAL_ID_V1) throw new Error(`Unexpected Resource ${resource}`);
                    // The host Resource transport is the boundary; corpus-backed origin coverage lives in taskOrigin.rnw.
                    return { contentType: 'application/json', digest: `sha256:${'1'.repeat(64)}`,
                        bytes: new TextEncoder().encode(JSON.stringify({ v: 1, originError: options.taskOrigin ?? null, originReview: null })) };
                },
                executeAction: async (request): Promise<JsonValue> => {
                    const handled = await options.detailHost?.executeAction?.(request);
                    if (handled !== undefined) return handled;
                    const { action, input } = request;
                    if (options.taskGraph && typeof action === 'string') {
                        const graph = options.taskGraph;
                        if (action === TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 || InternalTaskActionIdSchema.safeParse(action).success) {
                            return PluginJsonValueV2Schema.parse(await graph.host.executeAction(action, input));
                        }
                        if (action === TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1 || action === TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1) {
                            const request = action === TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1
                                ? TriageEditTaskActionInputV1Schema.parse(input) : TriageTransitionTaskActionInputV1Schema.parse(input);
                            const { entryRef: { source: _source, ...localRef }, sourceInstanceId: _instance, ...fields } = request;
                            const target = action === TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1 ? 'internal/tasks/edit-v1' : 'internal/tasks/transition-v1';
                            return PluginJsonValueV2Schema.parse(await graph.kit.invokeAction(target, {
                                ...fields, instance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured, localRef,
                            }));
                        }
                    }
                    if (action === 'tasks/open-create-v1' && options.onTaskDraft !== undefined) {
                        options.onTaskDraft(input);
                        return { status: 'applied' };
                    }
                    if (options.sourceOverviewProbe && typeof action !== 'string' && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview) {
                        options.onOverviewRead?.();
                        // The host Action transport is the genuine boundary here;
                        // registered GitHub producer coverage lives in readDispatch.
                        return GithubOverviewResultV1Schema.parse({ kind: 'overview', kindId: 'pull-request',
                            observedAtMs: 3_000, body: 'Settled source body', branchUpdateEligibility: 'unknown' });
                    }
                    if (typeof action === 'object' && action !== null && action.pluginId === 'happier.scm.forge.github') {
                        if (action.localId === GITHUB_SECURITY_ALERT_ACTION_IDS_V1.read) return GithubSecurityAlertReadResultV1Schema.parse({
                            kind: 'alert', kindId: 'dependabot-alert', detail: {
                                nativeState: 'open', severity: 'high', projectionTruncated: false,
                                url: 'https://github.com/example/repository/security/dependabot/17',
                                dismissedReason: null, dismissedComment: null, dismissedBy: null, dismissedAt: null,
                                summary: 'Prototype pollution in lodash', advisory: '', advisoryId: 'GHSA-xxxx-yyyy-zzzz',
                                packageName: 'lodash', ecosystem: 'npm', manifestPath: 'package.json', dependencyScope: 'runtime',
                                relationship: 'direct', affectedRange: '< 4.17.21', patchedVersion: '4.17.21',
                            },
                            observation: { kind: 'present',
                                localRef: { kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId: '17' },
                                locator: testkitLocator({ routingToken: 'example/repository' }),
                                snapshot: testkitSnapshot(), viewer: testkitViewer(),
                            },
                        });
                        options.onSecurityAlertWrite?.(request);
                        throw new Error('No GitHub writes in the mounted dismissal test');
                    }
                    if (action === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1) return { kind: 'resolved',
                        sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
                        entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
                        locator: testkitLocator() };
                    if (action === 'shell.column.set' && typeof input === 'object' && input !== null && 'tab' in input && typeof input.tab === 'string') {
                        const current = await fixture.context.hostApi.context();
                        if (pageNavigation !== null) await fixture.updateSurface({ ...current, page: projectPage(input.tab) });
                        return { ok: true };
                    }
                    if (action === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 && options.detailFailure !== undefined) {
                        throw options.detailFailure;
                    }
                    if (options.taskEdit && action === 'tasks/edit-v1') {
                        options.onTaskEdit?.(input);
                        return { kind: 'applied', observation: {
                            kind: 'present', localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
                            locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
                        } };
                    }
                    if (typeof action === 'string' && options.refusedHostReads?.has(action)) throw new PluginError({
                        code: 'unavailable', retryable: true,
                        diagnostics: [{ code: 'plugin_mounted_caller_unavailable', severity: 'error' }],
                    });
                    if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                        options.onAggregateRead?.();
                        if (TriageListEntriesInputV1Schema.parse(input).limit === 0) {
                            const failure = options.rosterFailure?.();
                            if (failure !== undefined) throw failure;
                        }
                        if (options.hostTarget?.ready === false) throw new PluginError({
                            code: 'unavailable', retryable: true,
                            diagnostics: [{ code: 'plugin_mounted_caller_unavailable', severity: 'error' }],
                        });
                    }
                    if (action === 'ui/mounted-v1') {
                        const parsed = TriageMountedUiInputV1Schema.parse(input);
                        options.onMountedOperation?.(parsed.operation);
                        if (parsed.operation.kind === 'selectLinkedSession' && options.mountedActionFailure === 'reject') throw new PluginError({
                            code: 'unavailable', diagnostics: [{ code: 'plugin_surface_client_action_unavailable', severity: 'error' }],
                        });
                        if (parsed.operation.kind === 'selectLinkedSession' && options.mountedActionFailure === 'unavailable') return { status: 'unavailable' };
                        return await invokeSourcePanelFixtureAction(harness.ephemeralSharedScope, action,
                            input, fixture.context, request.signal);
                    }
                    if (action === 'marks/read-fix-pull-requests-v1' && options.fixPullRequestState !== undefined) {
                        if (failFixRead) { failFixRead = false; throw new Error('Account transport unavailable'); }
                        const primary = { entryRef: { source: SOURCE, kindId: 'fix-pr', collisionScope: 'example/repository', entryId: '999' },
                            origins: ['user'], status: 'unknown', display: { title: 'Unprojected fix' } };
                        return { v: 1, candidates: [primary], primary, incomplete: false };
                    }
                    const result = await harness.executeAction(request);
                    if (action === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 && options.linkedSessionsAttention
                        && result !== null && typeof result === 'object' && 'kind' in result && result.kind === 'read') {
                        return { ...result, linkedSessionsAttention: true };
                    }
                    return result;
                },
                replacePageLocation: async ({ subPath, backLocation, signal }) => {
                    options.onPageLocationRequest?.(subPath);
                    // The real host settles view/Back metadata at the same
                    // location without invoking its navigation adapter.
                    if (subPath === hostSubPath) return subPath;
                    hostSubPath = subPath;
                    lastPageLocation = { subPath, backLocation };
                    const settled = options.replacePageLocation === undefined
                        ? subPath
                        : await options.replacePageLocation({ subPath, backLocation, signal });
                    hostSubPath = settled;
                    return settled;
                },
            },
        });
    });
    mounted.push(fixture);
    if (!options.automaticDemandOnly) await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, harness.ephemeralSharedScope);
    });
    return fixture;
}

function clientActionUi(shell: PluginUiTestkit): PluginClientActionUi {
    const host = shell.context.hostApi;
    return {
        ...host,
        context: async (options) => {
            const context = await host.context(options);
            return { accountScope: context.accountScope, targetedContributions: context.targetedContributions ?? null };
        },
    };
}

async function refreshMountedShell(shell: PluginUiTestkit, context: PluginUiContextEnrichmentV1 | null): Promise<void> {
    const command = context?.commands?.find(entry => {
        if (entry.command.kind !== 'executeAction') return false;
        const parsed = TriageMountedUiInputV1Schema.safeParse(entry.command.input);
        return parsed.success && parsed.data.operation.kind === 'refresh';
    });
    if (command?.command.kind !== 'executeAction') throw new Error('Missing mounted Refresh command');
    await shell.context.hostApi.executeAction(command.command.action, command.command.input);
}

async function openTheRow(shell: PluginUiTestkit): Promise<void> {
    await act(async () => {
        await shell.press(await shell.getByRole('button', {
            name: 'Replace the duplicated normalizer',
        }));
    });
    // Let the detail read settle through the real Action seam.
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
}

/**
 * The detail Session item's companion, mounted the way the host opens it: an App side view beside the
 * page, joining the same Account-shared window and Action seam, told only what the opening page holds.
 */
/** The Account Collections a host-cloned surface entry reads its configured sources and links through. */
function harnessDataClient(harness: NonNullable<typeof currentHarness>,
    watchAccountData: PluginUiDataClient['watchAccountData'] = async () => ({ dispose() {} }),
    beforeSourceRosterQuery?: () => Promise<void>,
    wrapAccountKv?: (kv: AccountKvService) => AccountKvService): PluginUiDataClient {
    const sourceInstances = beforeSourceRosterQuery === undefined ? harness.collections.sourceInstances : {
        ...harness.collections.sourceInstances,
        async query(...args: Parameters<typeof harness.collections.sourceInstances.query>) {
            await beforeSourceRosterQuery();
            return harness.collections.sourceInstances.query(...args);
        },
    };
    return {
        collection<TDefinition extends PluginAccountCollectionDefinition>(definition: TDefinition) {
            const collection = definition.id === 'source-instances' ? sourceInstances
                : definition.id === 'session-links' ? harness.collections.sessionLinks
                : definition.id === 'user-marks' ? harness.collections.userMarks : null;
            if (collection === null) throw new Error(`Undeclared test Collection: ${definition.id}`);
            return collection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
        },
        watchAccountData,
        accountKv: wrapAccountKv?.(harness.accountKv.kv) ?? harness.accountKv.kv,
        openCollectionQuery: async () => { throw new Error('This mount opens no UI query'); },
    };
}

function readMountedCompanionOpener() {
    const subPath = lastPageLocation?.subPath;
    const launchInput = lastPageNavigation?.companionInput;
    if (subPath === undefined || launchInput === undefined) throw new Error('The mounted detail did not publish a companion opener');
    return { subPath, launchInput };
}

async function mountEntrySessionCompanion(openedFrom: Readonly<{ subPath: string | null; launchInput?: JsonValue }> | undefined,
    options: Readonly<{ ownScope?: boolean; paneHeader?: boolean; openingError?: () => PluginError | undefined }> = {}): Promise<PluginUiTestkit> {
    const harness = currentHarness;
    if (harness === null) throw new Error('Mount the shell first');
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-companion', mountNonce: 'fixture-mount-companion' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            // The side pane is an Account-backed plugin mount, as live: its configured sources come from the
            // Account Collection through the host-cloned surface entry's Data client.
            surface: renderContext => {
                const entry = renderEntrySessionCompanion(renderContext);
                return React.cloneElement(entry as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
                    { dataClient: harnessDataClient(harness) });
            },
            surfaceContext: createSurfaceContextFixture({
                mount: { kind: 'destination', destination: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: 'entry-linked-session' },
                    container: 'rightSidebarTab' },
                ...(openedFrom === undefined ? {} : { openedFrom: {
                    pageKind: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: 'entry' }, ...openedFrom,
                } }),
            }),
            // `ownScope`: the side pane's own mount, which shares nothing with the page (the live host case).
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: options.ownScope
                ? createTriageEphemeralSharedScopeFixture() : harness.ephemeralSharedScope, sessions: true, overlays: true,
                ...(options.paneHeader === true ? { paneHeader: true } : {}) }),
            handlers: {
                readSession: ({ sessionId }) => ({
                    sessionId, title: harness.readSessionTitle(sessionId),
                    lifecycle: 'active', runtime: 'waiting', operational: 'ready',
                    workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' }, pendingPermissions: [],
                }),
                executeAction: async (request): Promise<JsonValue> => {
                    if (request.action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                        const failure = options.openingError?.();
                        if (failure !== undefined) throw failure;
                    }
                    return await harness.executeAction(request);
                },
            },
        });
    });
    mounted.push(fixture);
    return fixture;
}

function MountedOverviewProbe({ input }: Readonly<{ input: unknown }>) {
    const overview = useGithubOverview(TriageDetailSurfaceInputV1Schema.parse(input), { readWhenActive: true });
    return <Text testID="mounted-source-overview" value={overview.value?.body ?? 'Reading source body'} />;
}

/** A fixture source publishes through its public panel API, just as packaged contributors do. */
function ResourceSourcePanelProbe() {
    const { panelActions } = useTriageEvidenceDisclosure();
    const [loaded, setLoaded] = React.useState(false);
    React.useLayoutEffect(() => panelActions?.bind(triageSourcePanelIntentKeyV1({ kind: 'loadMoreSourceItems', list: 'resource-fixture' }), async (operation) => {
        if (operation.kind !== 'loadMoreSourceItems' || operation.list !== 'resource-fixture') return { status: 'unavailable' };
        setLoaded(true);
        return { status: 'applied' };
    }, [{ title: 'Load resource source page', operation: { kind: 'loadMoreSourceItems', list: 'resource-fixture' } }]), [panelActions]);
    return <Text value={loaded ? 'Resource source page loaded' : 'Resource source first page'} />;
}

it.each([false, true])('publishes and dispatches real detail controls from a resource preview (local navigation: %s)', async localNavigation => {
    const published: (PluginUiContextEnrichmentV1 | null)[] = [];
    let aggregateReads = 0;
    const page = await mountShell({ resource: true, localNavigation, automaticDemandOnly: true, tabbedDetail: true,
        sourcePanelProbe: true, linkedSessionCount: 2, activeSurface: true,
        onHarness: ({ collections: { sessionLinks } }) => {
            // The Collection boundary supplies two short pages with its real cursor.
            // Separate cases exercise the full linked-Session page size.
            const query = sessionLinks.query;
            vi.spyOn(sessionLinks, 'query').mockImplementation(request =>
                query(request.index === 'by-entry' ? { ...request, limit: 1 } : request));
        },
        onAggregateRead: () => { aggregateReads += 1; },
        publishCurrentUiContext: context => { published.push(context); } });
    // The kind's tab row stands while the entry reads (F10); the source body mounts once its read lands.
    await vi.waitFor(async () => { await expect(page.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined(); });
    const commands = published.at(-1)?.commands;
    expect(commands?.length).toBeGreaterThan(0);
    const find = (kind: string) => commands?.find(command => {
        if (command.command.kind !== 'executeAction') return false;
        const parsed = TriageMountedUiInputV1Schema.safeParse(command.command.input);
        return parsed.success && parsed.data.operation.kind === kind;
    });
    const tab = find('selectDetailTab');
    const session = find('selectLinkedSession');
    const source = find('loadMoreSourceItems');
    const moreSessions = find('loadMore');
    expect(tab).toBeDefined();
    expect(session).toBeDefined();
    expect(source).toBeDefined();
    expect(moreSessions).toBeDefined();
    const invoke = async (command: typeof tab) => {
        if (command?.command.kind !== 'executeAction') throw new Error('Missing resource command');
        const action = command.command;
        await act(async () => { expect(await page.context.hostApi.executeAction(action.action, action.input)).toEqual({ status: 'applied' }); });
    };
    await invoke(source);
    await expect(page.getByText('Resource source page loaded')).resolves.toBeDefined();
    const files = commands?.find(command => {
        if (command.command.kind !== 'executeAction') return false;
        const parsed = TriageMountedUiInputV1Schema.safeParse(command.command.input);
        return parsed.success && parsed.data.operation.kind === 'selectDetailTab' && parsed.data.operation.tab === 'files';
    });
    await invoke(files);
    await expect(page.getByRole('tab', { name: 'Files', state: { selected: true } })).resolves.toBeDefined();
    await invoke(session);
    await expect(page.getByRole('tab', { name: 'Session', state: { selected: true } })).resolves.toBeDefined();
    const bothLinks = { linkedSessionIds: expect.arrayContaining(['session-linked-001', 'session-linked-002']) };
    expect(published.at(-1)?.detail).not.toMatchObject(bothLinks);
    await invoke(moreSessions);
    expect(published.at(-1)?.detail).toMatchObject(bothLinks);
    expect(aggregateReads).toBe(0);
});

it.each([false, true])('switches rendered resource tabs without an app-page navigation host (source tabs: %s)', async tabbedDetail => {
    const page = await mountShell({ resource: true, localNavigation: true, automaticDemandOnly: true, tabbedDetail,
        linkedSessionCount: 1, activeSurface: true });
    await expect(page.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
    const nextTab = tabbedDetail ? 'Files' : 'Session';
    await page.press(await page.getByRole('tab', { name: nextTab }));
    await expect(page.getByRole('tab', { name: nextTab, state: { selected: true } })).resolves.toBeDefined();
    await page.press(await page.getByRole('tab', { name: 'Overview' }));
    await expect(page.getByRole('tab', { name: 'Overview', state: { selected: true } })).resolves.toBeDefined();
});

it.each([
    { step: 'resolve', recovery: 'readiness' },
    { step: 'exact', recovery: 'readiness' },
    { step: 'exact', recovery: 'Retry' },
    { step: 'detail', recovery: 'readiness' },
    { step: 'exact', recovery: 'refusal' },
] as const)('handles the $step resource read through $recovery', async ({ step, recovery }) => {
    const actionId = step === 'resolve' ? TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1
        : step === 'exact' ? TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 : TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1;
    let reads = 0;
    let resolutionReads = 0;
    let canRead = false;
    const hostTarget = { ready: false, pending: false, executionReady: false };
    const page = await mountShell({ resource: true, activeSurface: true, hostTarget,
        detailHost: { executeAction: async ({ action }) => {
            if (action === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1) resolutionReads += 1;
            if (action !== actionId) return undefined;
            reads += 1;
            if (canRead) return undefined;
            throw new PluginError({ code: recovery === 'refusal' ? 'denied' : 'plugin_action_machine_required', retryable: false });
        } },
    });
    if (recovery === 'refusal') {
        await expect(page.getByText("The source refused this entry's details. Details below say why.")).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined();
    } else if (recovery === 'Retry') {
        await expect(page.getByText('Your sources could not be reached')).resolves.toBeDefined();
        canRead = true;
        hostTarget.ready = true;
        await act(async () => { await page.press(await page.getByRole('button', { name: 'Retry' })); });
    } else {
        await vi.waitFor(() => expect(reads).toBe(1));
        await act(async () => {});
    }
    if (recovery !== 'Retry') {
        const context = await page.context.hostApi.context();
        canRead = true;
        hostTarget.ready = true;
        await act(async () => { await page.updateSurface({ ...context, machineConnectionPending: false, machineExecutionReady: true }); });
        // An unrelated context publication must not spend that admission twice.
        await act(async () => { await page.updateSurface({ ...context, translations: { 'fixture.unrelated': 'Updated' },
            machineConnectionPending: false, machineExecutionReady: true }); });
    }
    if (recovery === 'refusal') {
        await expect(page.getByText("The source refused this entry's details. Details below say why.")).resolves.toBeDefined();
        expect(reads).toBe(1);
    } else {
        await vi.waitFor(() => expect(reads).toBe(2));
        await expect(page.queryByText('Your sources could not be reached')).resolves.toBeUndefined();
    }
    // A pressed Retry resolves again, because the connection may have changed; readiness repeats only the failed step.
    expect(resolutionReads).toBe(step === 'resolve' || recovery === 'Retry' ? 2 : 1);
});

it('recovers failed fix PR links in a resource preview through its mounted Retry', async () => {
    const published: (PluginUiContextEnrichmentV1 | null)[] = [];
    const page = await mountShell({ resource: true, automaticDemandOnly: true, activeSurface: true,
        fixPullRequestState: 'unreachable', publishCurrentUiContext: context => { published.push(context); } });
    // A host context publication renders the context; the source's read settles separately.
    await vi.waitFor(async () => {
        await expect(page.getByText('Fix pull request links could not be read.')).resolves.toBeDefined();
    });
    const retry = published.at(-1)?.commands?.find(command => {
        if (command.command.kind !== 'executeAction') return false;
        const parsed = TriageMountedUiInputV1Schema.safeParse(command.command.input);
        return parsed.success && parsed.data.operation.kind === 'retryFixPullRequests';
    });
    expect(retry).toBeDefined();
    if (retry?.command.kind !== 'executeAction') throw new Error('Missing resource fix PR Retry');
    const action = retry.command;
    await act(async () => {
        expect(await page.context.hostApi.executeAction(action.action, action.input)).toEqual({ status: 'applied' });
    });
    await expect(page.queryByText('Fix pull request links could not be read.')).resolves.toBeUndefined();
});

it('re-enters the same settled entry through the real shell without another Overview read', async () => {
    let overviewReads = 0;
    const shell = await mountShell({ activeSurface: true, tabbedDetail: true, sourceOverviewProbe: true,
        onOverviewRead: () => { overviewReads += 1; } });
    await openTheRow(shell);
    await vi.waitFor(async () => { expect(await shell.getByText('Settled source body')).toBeDefined(); });
    expect(overviewReads).toBe(1);
    await act(async () => { await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' })); });
    expect(await shell.queryByText('Settled source body')).toBeUndefined();
    await openTheRow(shell);
    await vi.waitFor(async () => { expect(await shell.getByText('Settled source body')).toBeDefined(); });
    expect(overviewReads).toBe(1);
    await act(async () => { await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' })); });
    currentHarness!.publishNewerObservation();
    await openTheRow(shell);
    await vi.waitFor(() => { expect(overviewReads).toBe(2); });
    await act(async () => { await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' })); });
    await openTheRow(shell);
    await vi.waitFor(async () => { expect(await shell.getByText('Settled source body')).toBeDefined(); });
    expect(overviewReads).toBe(2);
});

it.each(['current', 'uninstalled', 'aged'] as const)('edits the selected task despite truncated row facts and list freshness: %s', async (state) => {
    const edits: ReturnType<typeof TriageEditTaskActionInputV1Schema.parse>[] = [];
    const shell = await mountShell({ taskEdit: true, uninstalledSource: state === 'uninstalled',
        onTaskEdit: input => edits.push(TriageEditTaskActionInputV1Schema.parse(input)) });
    if (state === 'aged') {
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1);
        await act(async () => { await shell.updateSurface(surfaceContext({ taskEdit: true })); });
        expect(readTriageListWindowSnapshot(shell.context.hostApi, currentHarness!.ephemeralSharedScope).freshness).toBe('fresh');
    }
    if (state === 'uninstalled') {
        const snapshot = readTriageListWindowSnapshot(shell.context.hostApi, currentHarness!.ephemeralSharedScope);
        // The available lane completed a current read. An unavailable contributor
        // keeps its own health/coverage without aging that successful answer.
        expect(snapshot).toMatchObject({ pending: 'idle', freshness: 'fresh' });
        // TASK-NOSRC's catalog always includes the built-in Account task source beside these two external sources.
        expect(snapshot.configuredSources.map(source => source.sourceInstanceId).sort()).toEqual([
            INSTANCE, OTHER_INSTANCE, INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId,
        ].sort());
        expect(snapshot.window?.lanes).toEqual(expect.arrayContaining([
            expect.objectContaining({ sourceInstanceId: OTHER_INSTANCE, health: { kind: 'unavailable' } }),
        ]));
    }
    await openTheRow(shell);
    // A whole-body task opens its title-and-notes editor from its Notes chapter, in that chapter's place (lab t1).
    const edit = await shell.findByRole('button', { name: 'Edit title and notes' });
    await act(async () => { await shell.press(edit); });
    const notes = document.querySelector<HTMLTextAreaElement>(`[data-testid="${TRIAGE_TASK_STORY_TEST_ID_V1}"] [data-testid="${TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1}"] textarea[aria-label="Notes"]`);
    expect(notes?.value).toBe('Complete source notes\n\nPreserve Markdown.  \n');
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'Updated source notes\n');
        notes!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save changes' })); });
    expect(edits).toMatchObject([{ entryRef: { source: SOURCE, entryId: '17' }, sourceInstanceId: INSTANCE,
        fields: { body: 'Updated source notes\n' } }]);
    expect(edits[0]?.fields).not.toHaveProperty('title');
});

type LayoutHandler = (event: Readonly<{
    nativeEvent: Readonly<{ layout: Readonly<{ x: number; y: number; width: number; height: number }> }>;
}>) => void;

async function measureFillRegion(width: number): Promise<void> {
    const node = document.querySelector(`[data-testid="${TRIAGE_SHELL_FILL_TEST_ID_V1}:stage"]`);
    if (node === null) throw new Error('The Triage shell rendered no measured fill region.');
    const handler = (node as unknown as Record<string, unknown>).__reactLayoutHandler;
    if (typeof handler !== 'function') throw new Error('The Triage shell installed no layout observer.');
    await act(async () => {
        (handler as LayoutHandler)({
            nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } },
        });
    });
}

function queryDetailBodyNode(): Element | null {
    return Array.from(document.querySelectorAll('*')).find(
        (candidate) => candidate.children.length === 0 && candidate.textContent === DETAIL_BODY_TEXT,
    ) ?? null;
}

/** Controls belong to the selected detail, not the Collection's own pager. */
function queryDetailButton(name: string): HTMLElement | undefined {
    const region = document.querySelector(`[data-testid="${TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1}"]`);
    if (region === null) throw new Error('The selected detail region is not mounted.');
    return Array.from(region.querySelectorAll<HTMLElement>('[role="button"], button')).find(
        (button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
    );
}

function pressDetailButton(name: string): void {
    const button = queryDetailButton(name);
    if (button === undefined) throw new Error(`The detail has no ${name} button.`);
    button.click();
}

function detailBodyNode(): Element {
    const node = queryDetailBodyNode();
    if (node === null) throw new Error('The admitted source detail body is not mounted.');
    return node;
}

function focusButton(name: string): void {
    const button = Array.from(document.querySelectorAll<HTMLElement>('[role="button"]')).find(
        (candidate) => candidate.getAttribute('aria-label') === name || candidate.textContent === name,
    );
    if (button === undefined) throw new Error(`The ${name} button is not mounted.`);
    button.focus();
}

function activeElementName(): string | null {
    return document.activeElement?.getAttribute('aria-label')
        ?? document.activeElement?.textContent
        ?? null;
}

afterEach(async () => {
    currentHarness = null;
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

/** The fixture entry's "Opened …" phrase, in the same relative words the header computes from its clock. */
function openedFixtureEntry(): string {
    return `Opened ${formatTriageTimestampV1('en', testkitSnapshot().createdAtMs ?? 0, 'relative', Date.now())}`;
}

const failedChecks = {
    repository: FIXTURE_FIX_REPOSITORY.repository,
    pullRequestNumber: 17,
    head: 'failed-head',
    checks: [
        { id: 'check-2', name: 'Browser tests', link: 'https://example.test/run/2', excerpt: 'Expected one item' },
        { id: 'check-1', name: 'Compile', link: 'https://example.test/run/1' },
    ],
};
const failedCheckEvidence = expect.stringMatching(
    /Pull request #17[\s\S]*failed-head[\s\S]*Compile[\s\S]*run\/1[\s\S]*Browser tests[\s\S]*run\/2[\s\S]*Expected one item/,
);

async function mountPullRequestFix(options: Readonly<{
    red?: boolean;
    linkedSessionCount?: number;
    beforeStart?: Promise<void>;
    beforeSend?: Promise<void>;
    makerStatus?: 'archived' | 'readOnly';
    catalogFailureAfterSend?: PluginError;
    beforeChooserDismissal?: Promise<void>;
}> = {}) {
    let setRed!: React.Dispatch<React.SetStateAction<boolean>>;
    const merge: TriageDetailPrimaryWriteV1 = { id: 'merge', title: 'Merge', disabledReason: null, pending: false, execute: async () => {} };
    const blockedMerge: TriageDetailPrimaryWriteV1 = { ...merge, disabledReason: 'Required checks failed', failedChecks };
    function ForgeWrite(): null {
        const [red, showRed] = React.useState(options.red ?? false);
        const offer = useTriageEvidenceDisclosure().primaryWrite?.offer;
        React.useLayoutEffect(() => { setRed = showRed; }, []);
        React.useLayoutEffect(() => {
            offer?.(red ? blockedMerge : merge);
            return () => { offer?.(null); };
        }, [offer, red]);
        return null;
    }
    const start = vi.fn(async (input: JsonValue) => {
        TriageStartEntrySessionInputV1Schema.parse(input);
        await options.beforeStart;
        return TriageStartEntrySessionResultV1Schema.parse({
            v: 1, type: 'opened', sessionId: 'new-fix-session', disposition: 'created', delivery: 'notRequested',
        });
    });
    const send = vi.fn(async (_input: JsonValue) => {
        await options.beforeSend;
        if (options.catalogFailureAfterSend !== undefined) {
            throw new PluginError({ code: 'session_machine_not_shared', message: 'Not shared' });
        }
        return { status: 'accepted', localId: 'check-fix-message' };
    });
    const openNewSession = vi.fn(async (_input: PluginUiTestkitOpenNewSessionInput) => {
        await options.beforeChooserDismissal;
    });
    const profileId = 'repository-fix-profile';
    const shell = await mountShell({
        activeSurface: true, pullRequestFixWrite: <ForgeWrite />, linkedSessionCount: options.linkedSessionCount ?? 1,
        onHarness({ accountKv }) {
            accountKv.seed(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, TriageActionsCatalogValueV1Schema.parse({
                ...TRIAGE_SEEDED_ACTIONS_V1,
                actions: TRIAGE_SEEDED_ACTIONS_V1.actions.flatMap(action =>
                    action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1 && action.target.kind === 'agent'
                        ? [{ ...action, profileId, target: { ...action.target, delivery: 'send' } }]
                        : []),
            }));
        },
        detailHost: { openNewSession, async executeAction({ action, input }) {
            switch (testkitTriageActionId(action)) {
                case 'actions/read-v1':
                    if (options.catalogFailureAfterSend !== undefined && send.mock.calls.length > 0) {
                        throw options.catalogFailureAfterSend;
                    }
                    return undefined;
                case 'tasks.internal.list': return { status: 'ok', scope: { serverId: 'server-a', accountId: 'fixture-account' },
                    todos: [], undoneOrder: [], completedOrder: [] };
                case 'sessions.spawn.profiles.list': return { items: [{
                    id: profileId, name: 'Repository Fix', preferredAgentTargetKey: buildAgentTargetKeyV2(FIXTURE_CONFIGURED_AGENT),
                    checkout: 'reuse_workspace',
                }], coverage: 'complete' };
                case 'agents.backends.list': return { items: [
                    { targetKey: buildAgentTargetKeyV2(FIXTURE_CONFIGURED_AGENT), enabled: true, label: 'Configured Agent', agentTarget: FIXTURE_CONFIGURED_AGENT },
                    { targetKey: buildAgentTargetKeyV2(FIXTURE_MAKER_AGENT), enabled: true, label: 'Maker Agent', agentTarget: FIXTURE_MAKER_AGENT },
                ] };
                case 'projects.list': return { items: [{
                    projectKey: { id: 'fixture-project' }, serverId: 'server-a', machineId: 'machine-a',
                    rootPath: '/checkouts/repository', label: 'repository', reachable: true, forge: FIXTURE_FIX_REPOSITORY, worktrees: [],
                }], truncated: false };
                case 'session.status.get': return { ok: true, session: {
                    id: 'session-linked-001', createdAt: 1, updatedAt: 2, active: true, activeAt: 2, encryption: null,
                    ...(options.makerStatus === 'archived' ? { archivedAt: 3 } : {}),
                    ...(options.makerStatus === 'readOnly' ? { effectiveAccess: {
                        v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'share-maker' }],
                        capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }),
                    } } : {}),
                }, agentTarget: FIXTURE_MAKER_AGENT };
                case TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1: return await start(input);
                case 'session.message.send': return await send(input);
                default: return undefined;
            }
        } },
    });
    await openTheRow(shell);
    const press = async (label: string, count = 1) => {
        await shell.findByRole('button', { name: label });
        const button = [...document.querySelectorAll<HTMLElement>('[role="button"], button')]
            .find(node => (node.getAttribute('aria-label') ?? node.textContent) === label);
        if (button === undefined) throw new Error(`Missing rendered Fix button named ${label}`);
        // Both clicks go through the rendered RNW control in the same commit.
        await act(async () => {
            for (let i = 0; i < count; i++) button.click();
        });
    };
    return { shell, press, start, send, openNewSession, showRed: (red: boolean) => act(async () => { setRed(red); }) };
}

describe('mounted pull-request Fix routing', () => {
    it('starts the ordinary Fix with the named configured Agent in the matching checkout', async () => {
        const { press, start, send, openNewSession } = await mountPullRequestFix();
        await press('Fix with Configured Agent', 2);
        expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            destination: expect.objectContaining({
                kind: 'new',
                spawn: expect.objectContaining({ agentTarget: FIXTURE_CONFIGURED_AGENT }),
                materialization: { kind: 'selectedProject', directory: '/checkouts/repository' },
            }),
        }));
        expect(send).not.toHaveBeenCalled();
        expect(openNewSession).not.toHaveBeenCalled();
    });

    it('sends one grouped failed-check message to the maker when Fix is pressed twice', async () => {
        const { press, start, send, openNewSession } = await mountPullRequestFix({ red: true });
        await press('Fix with Maker Agent', 2);
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            sessionId: 'session-linked-001', message: 'Fix these failed pull request checks.',
            forgeEvidence: { v: 1, items: [expect.objectContaining({ text: failedCheckEvidence })] },
        }));
        expect(start).not.toHaveBeenCalled();
        expect(openNewSession).not.toHaveBeenCalled();
    });

    it('sends the primary Fix to the maker after dismissing the alternate Agent chooser', async () => {
        const dismissed = Promise.withResolvers<void>();
        const { shell, start, send, openNewSession } = await mountPullRequestFix({
            red: true, beforeChooserDismissal: dismissed.promise,
        });
        await shell.findByRole('button', { name: 'Fix with Maker Agent' });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'More actions' })); });
        try {
            await act(async () => { await shell.press(await shell.getByRole('menuitem', { name: 'Fix with another Agent…' })); });
            expect(openNewSession).toHaveBeenCalledOnce();
            expect(send).not.toHaveBeenCalled();
        } finally {
            await act(async () => { dismissed.resolve(); });
        }

        const primary = await shell.queryByRole('button', { name: 'Fix with Maker Agent' })
            ?? await shell.getByRole('button', { name: 'Fix with Configured Agent' });
        await act(async () => { await shell.press(primary); });
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            sessionId: 'session-linked-001', message: 'Fix these failed pull request checks.',
        }));
        expect(openNewSession).toHaveBeenCalledOnce();
        expect(start).not.toHaveBeenCalled();
    });

    it.each(['ordinary', 'failed checks'] as const)('admits only the first Fix while %s is pending', async (first) => {
        const settled = Promise.withResolvers<void>();
        const beginsRed = first === 'failed checks';
        const { press, showRed, start, send, openNewSession } = await mountPullRequestFix(beginsRed
            ? { red: true, beforeSend: settled.promise } : { beforeStart: settled.promise });
        const firstEffect = beginsRed ? send : start;
        const secondEffect = beginsRed ? start : send;
        const firstLabel = beginsRed ? 'Fix with Maker Agent' : 'Fix with Configured Agent';
        const secondLabel = beginsRed ? 'Fix with Configured Agent' : 'Fix with Maker Agent';
        try {
            await press(firstLabel);
            await vi.waitFor(() => expect(firstEffect).toHaveBeenCalledOnce());
            await showRed(!beginsRed);
            await press(secondLabel);
            expect(secondEffect).not.toHaveBeenCalled();
            expect(openNewSession).not.toHaveBeenCalled();
        } finally {
            await act(async () => { settled.resolve(); });
        }
        await press(secondLabel);
        expect(secondEffect).toHaveBeenCalledOnce();
        expect(firstEffect).toHaveBeenCalledOnce();
    });

    it.each([
        ['archived', 'The Session behind this is archived.'],
        ['readOnly', 'You can’t write in the Session behind this.'],
    ] as const)('explains an already %s maker before opening the existing chooser', async (makerStatus, reason) => {
        const { shell, press, start, send, openNewSession } = await mountPullRequestFix({ red: true, makerStatus });
        await press('Fix with Configured Agent');
        expect(openNewSession).toHaveBeenCalledOnce();
        expect(send).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        await vi.waitFor(() => shell.getByText(`${reason} Choose who fixes it.`));
    });

    it('keeps both explanations visible when the maker and the Fix catalog refuse', async () => {
        const message = 'Your account refused access to the saved Fix actions.';
        const { shell, press, start, send, openNewSession } = await mountPullRequestFix({
            red: true,
            catalogFailureAfterSend: new PluginError({ code: 'fixture_catalog_refused', message, details: { requestId: 'fix-catalog-refusal' } }),
        });
        await press('Fix with Maker Agent');
        expect(send).toHaveBeenCalledOnce();
        expect(start).not.toHaveBeenCalled();
        expect(openNewSession).not.toHaveBeenCalled();
        await vi.waitFor(async () => {
            await shell.getByText('The computer behind this isn’t shared with you.');
            await shell.getByText(message);
        });
    });

    it('opens the existing chooser with failed checks when two linked Sessions leave the maker unknown', async () => {
        const { shell, press, start, send, openNewSession } = await mountPullRequestFix({ red: true, linkedSessionCount: 2 });
        await press('Fix with Configured Agent');
        await vi.waitFor(() => shell.getByText('Couldn’t find out who made this change. Choose who fixes it.'));
        expect(openNewSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            request: expect.objectContaining({
                attachments: expect.arrayContaining([expect.objectContaining({
                    value: expect.objectContaining({ value: { v: 1, forgeEvidence: { v: 1, items: [expect.objectContaining({ text: failedCheckEvidence })] } } }),
                })]),
            }),
        }));
        expect(start).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });
});

describe('opening a row into the source detail', () => {
    it.each(['click', 'Enter', 'Peek', 'agent'] as const)('opens an unsynchronized pin through one exact read: %s', async (gesture) => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const shell = await mountShell({ pinnedEntryIds: ['657'], noScannedEntries: true, secondInstance: true,
            activeSurface: true, publishCurrentUiContext: context => { published = context; } });
        await measureFillRegion(1440);
        const harness = currentHarness!;
        const pin = await shell.getByRole('button', { name: 'Pinned change 657' });
        expect(harness.exactReads).toHaveLength(0);
        if (gesture === 'Peek' || gesture === 'agent') {
            // Use the public Collection's row disclosure, then its existing Open action.
            const command = (published as PluginUiContextEnrichmentV1 | null)?.commands?.find(entry => entry.title === 'Switch to Board');
            if (command?.command.kind !== 'executeAction') throw new Error('Expected the mounted Action');
            const address = TriageMountedUiInputV1Schema.parse(command.command.input);
            await act(async () => { expect(await invokeTriageMountedUiAction(harness.ephemeralSharedScope,
                address.mountId, { kind: gesture === 'Peek' ? 'peekRow' : 'openDetail', entryRef: { source: SOURCE, kindId: 'pull-request',
                    collisionScope: 'example/repository', entryId: '657' } }, new AbortController().signal))
                .toEqual({ status: 'applied' }); });
            if (gesture === 'Peek') {
                const open = await shell.queryByRole('button', { name: 'Open' });
                expect(open, 'An unsynchronized pin must expose the ordinary Peek Open action').toBeDefined();
                await act(async () => { await shell.press(open!); });
            }
        } else if (gesture === 'Enter') {
            const row = document.querySelector<HTMLElement>('[aria-label="Pinned change 657"]');
            expect(row).not.toBeNull();
            await act(async () => { row!.focus(); });
            await act(async () => {
                row!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                row!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
                // jsdom does not synthesize the native button's browser-default keyboard click.
                if (row!.tagName === 'BUTTON') row!.click();
            });
        } else {
            await act(async () => { await shell.press(pin); });
        }
        await vi.waitFor(() => { expect(harness.exactReads).toHaveLength(1); });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(harness.exactReads).toEqual([{ v: 1, entryRef: { source: SOURCE, kindId: 'pull-request',
            collisionScope: 'example/repository', entryId: '657' }, sourceInstanceId: INSTANCE, sourceInstanceRowId: instanceRow().instanceTag, includeTaskFields: true }]);
        expect(harness.readDetailInstanceIds).toEqual([INSTANCE]);
        expect(harness.getEntryIds).toEqual(['657']);
    });

    it('opens a cold location for an unsynchronized pin through the configured connection', async () => {
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '657' };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        let releaseScan!: () => void;
        const secondInitialScan = new Promise<void>(resolve => { releaseScan = resolve; });
        const shell = await mountShell({ subPath, pinnedEntryIds: ['657'], noScannedEntries: true,
            activeSurface: true, automaticDemandOnly: true, secondInstance: true, secondInitialScan });
        const findDetailRegion = () => document.querySelector(`[data-testid="${TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1}"]`);
        let pendingDetail: Element | null = null;
        try {
            // The route opens its detail before the first pass qualifies a connection (acceptance 252 N1).
            await measureFillRegion(1440);
            pendingDetail = findDetailRegion();
            expect(pendingDetail).not.toBeNull();
            expect(currentHarness?.exactReads).toEqual([]);
        } finally {
            await act(async () => { releaseScan(); });
        }

        await vi.waitFor(() => { expect(currentHarness?.exactReads).toHaveLength(1); });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(findDetailRegion()).toBe(pendingDetail);
        const binding = { entryRef, sourceInstanceId: INSTANCE, sourceInstanceRowId: instanceRow().instanceTag };
        expect(currentHarness?.exactReads).toEqual([{ v: 1, ...binding, includeTaskFields: true }]);
        expect(currentHarness?.readDetailInputs).toEqual([{ v: 1, ...binding }]);
    });

    it.each([false, true])('opens Manage sources on a cold scope refusal, one message whatever the roster holds (retired connection=%s)', async retired => {
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'historical/repository', entryId: '657' };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        const requestId = 'scope-outside-binding-request';
        const shell = await mountShell({ subPath, noScannedEntries: true, activeSurface: true, automaticDemandOnly: true,
            accountData: true, noActiveSource: retired, secondInstance: retired,
            exactReadFailure: { class: 'unsupportedContract', code: 'scope-outside-binding', requestId } });

        await vi.waitFor(() => expect(currentHarness?.exactReads).toMatchObject(
            [{ entryRef, sourceInstanceId: retired ? SECOND_INSTANCE : INSTANCE }]));
        await expect(shell.getByText('No configured connection currently observes this entry, so there is nothing to read it with.')).resolves.toBeDefined();
        const state = document.querySelector('[data-testid="triage-detail-read-failure"]');
        expect(state?.textContent).toContain('Details');
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        expect(state?.textContent).toContain('scope-outside-binding');
        expect(document.body.textContent).toContain(requestId);
        // One failure code, one message (N29): a retired connection in the roster never rewords it later.
        await vi.waitFor(async () => expect(await shell.getByText('This entry’s source is no longer connected')).toBeDefined());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(document.body.textContent).not.toContain('This connection is no longer configured');
        await expect(shell.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Manage sources' })); });
        await expect(shell.getByText('Configured sources')).resolves.toBeDefined();
    });

    it('keeps a cold pin in its routed detail when no connection can qualify it', async () => {
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '657' };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        const requestedLocations: string[] = [];
        const shell = await mountShell({ subPath, pinnedEntryIds: ['657'], activeSurface: true, hostedDetail: true,
            noActiveSource: true, otherSourceEntry: true,
            onPageLocationRequest: location => { requestedLocations.push(location); } });
        await expect(shell.getByText('These details are not loaded')).resolves.toBeDefined();
        await act(async () => { await shell.updateSurface(surfaceContext()); });
        await expect(shell.getByRole('heading', { name: 'Pinned change 657' })).resolves.toBeDefined();
        expect(currentHarness?.exactReads).toEqual([]);
        expect(currentHarness?.readDetailInstanceIds).toEqual([]);
        expect(requestedLocations).toEqual([subPath]);
    });

    it('keeps an unsynchronized pin open when the host publishes its location before acknowledging the write', async () => {
        const routes: string[] = [];
        let acknowledge!: (subPath: string) => void;
        const routeWritten = new Promise<string>(resolve => {
            acknowledge = resolve;
        });
        const shell = await mountShell({ pinnedEntryIds: ['657'], noScannedEntries: true,
            replacePageLocation: ({ subPath }) => { routes.push(subPath); return routeWritten; } });
        const harness = currentHarness!;
        const releaseRead = harness.blockNextReobservation('657');
        try {
            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pinned change 657' })); });
            await vi.waitFor(() => { expect(harness.exactReads).toHaveLength(1); expect(routes).toHaveLength(1); });
            const openedPath = routes[0]!;
            // Host location publication and the async write result are independent deliveries.
            await act(async () => { await shell.updatePageLocation(openedPath); });
            await act(async () => { acknowledge(openedPath); releaseRead(); });
            await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            expect(routes).toEqual([openedPath]);
            expect(harness.exactReads).toHaveLength(1);
            expect(harness.getEntryIds).toEqual(['657']);

            // A genuine host Back still retires the detail rather than retaining the pin.
            await act(async () => { await shell.updatePageLocation(''); });
            await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
            expect(harness.exactReads).toHaveLength(1);
        } finally { acknowledge(routes[0] ?? ''); releaseRead(); }
    });

    it('renders many unsynchronized pins without exact per-row reads', async () => {
        const ids = Array.from({ length: 30 }, (_, index) => String(600 + index));
        const shell = await mountShell({ pinnedEntryIds: ids, noScannedEntries: true });
        await expect(shell.getByRole('button', { name: 'Pinned change 600' })).resolves.toBeDefined();
        await act(async () => { await shell.updateSurface(surfaceContext()); });
        expect(currentHarness!.exactReads).toEqual([]);
        expect(currentHarness!.getEntryIds).toEqual([]);
        expect(currentHarness!.readDetailInstanceIds).toEqual([]);
    });

    it('retires a pending unsynchronized pin open when another pin is opened', async () => {
        const shell = await mountShell({ pinnedEntryIds: ['657', '658'], noScannedEntries: true });
        await measureFillRegion(1440);
        const harness = currentHarness!;
        const releaseFirst = harness.blockNextReobservation('657');
        try {
            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pinned change 657' })); });
            await vi.waitFor(() => { expect(harness.exactReads).toHaveLength(1); });
            // Direct open overlaps entries/read-detail-v1 with the in-flight exact read (82d82a59090).
            expect(harness.readDetailInstanceIds).toEqual([INSTANCE]);
            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pinned change 658' })); });
            await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            expect(harness.exactReads.map(read => read.entryRef.entryId)).toEqual(['657', '658']);
            await act(async () => { releaseFirst(); });
            await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            expect(harness.readDetailInstanceIds).toEqual([INSTANCE, INSTANCE]);
            expect(harness.exactReads).toHaveLength(2);
        } finally { releaseFirst(); }
    });

    it('titles a refused unsynchronized pin with its pinned title, not the failure', async () => {
        // Live READY142: the hosted header said "These details could not be read" above the same failure body.
        const shell = await mountShell({ pinnedEntryIds: ['657'], noScannedEntries: true, hostedDetail: true,
            refusedHostReads: new Set([TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1]) });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pinned change 657' })); });
        await vi.waitFor(() => { expect(document.body.textContent).toContain('These details could not be read'); });
        await expect(shell.getByRole('heading', { name: 'Pinned change 657' })).resolves.toBeDefined();
        await expect(shell.queryByRole('heading', { name: 'These details could not be read' })).resolves.toBeUndefined();
    });

    it.each(['plugin_manifest_invalid', 'plugin_disabled'])(
        'discloses %s when an unavailable source cannot open a pin', async (code) => {
            const shell = await mountShell({ pinnedEntryIds: ['657'], noScannedEntries: true, unavailableSourceCode: code });
            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pinned change 657' })); });
            await expect(shell.getByText('No connection to open this through')).resolves.toBeDefined();
            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
            await expect(shell.getByText(code)).resolves.toBeDefined();
            await expect(shell.getByText(SOURCE.pluginId)).resolves.toBeDefined();
            await expect(shell.getByText('Request ID')).resolves.toBeDefined();
            await expect(shell.getByText('disabled-source-invocation')).resolves.toBeDefined();
            expect(currentHarness!.exactReads).toEqual([]);
        },
    );

    it('explains unavailable source admission without reading an unsynchronized pin', async () => {
        const shell = await mountShell({ pinnedEntryIds: ['657'], noScannedEntries: true, noActiveSource: true });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pinned change 657' })); });
        await expect(shell.getByText('No connection to open this through')).resolves.toBeDefined();
        expect(currentHarness!.exactReads).toEqual([]);
        expect(currentHarness!.readDetailInstanceIds).toEqual([]);
    });

    it('keeps the opened pin detail authoritative after unpinning it', async () => {
        const shell = await mountShell({ pinnedEntryIds: ['657'], noScannedEntries: true });
        const harness = currentHarness!;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pinned change 657' })); });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Unpin Replace the duplicated normalizer' })); });
        await vi.waitFor(async () => {
            await expect(shell.getByRole('button', { name: 'Pin Replace the duplicated normalizer' })).resolves.toBeDefined();
        });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        harness.mutateSourceEntry();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Complete source mutation' })); });
        await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer after mutation' })).resolves.toBeDefined();
        expect(harness.exactReads).toHaveLength(2);
    });

    it('makes an error task draft with the real detail title and complete error origin', async () => {
        const drafts: unknown[] = [];
        const entryRef = { source: SOURCE, kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId: '17' };
        const shell = await mountShell({ activeSurface: true, securityAlert: true,
            onTaskDraft: draft => drafts.push(draft),
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef }),
        });
        await act(async () => { await shell.press(await vi.waitFor(() => shell.getByRole('button', { name: 'More actions' }))); });
        await act(async () => { await shell.press(await vi.waitFor(() => shell.getByRole('menuitem', { name: 'Make task' }))); });
        expect(drafts).toHaveLength(1);
        expect(TriageTaskDraftV1Schema.parse(drafts[0])).toMatchObject({
            title: testkitSnapshot().title,
            originError: { entryRef, display: { title: testkitSnapshot().title, scopeLabel: testkitSnapshot().scopeLabel } },
        });
    });

    it.each([false, true])('shows the saved error origin on task detail (tabbed source: %s)', async tabbedDetail => {
        const originError = { entryRef: { source: SOURCE, kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId: '17' },
            display: { title: 'Original production error', scopeLabel: 'Production' } };
        const shell = await mountShell({ activeSurface: true, taskEdit: true, tabbedDetail, taskOrigin: originError,
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: {
                source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '657',
            } }),
        });
        await vi.waitFor(async () => {
            await expect(shell.getByRole('button', { name: 'From error: Original production error' })).resolves.toBeDefined();
        });
    });

    it.each([false, true])('opens and cancels dismissal inline in the mounted Triage detail and writes only on Submit (hosted: %s)', async (hostedDetail) => {
        const writes: PluginUiTestkitExecuteActionInput[] = [];
        const shell = await mountShell({ activeSurface: true, securityAlert: true, hostedDetail,
            onSecurityAlertWrite: request => { writes.push(request); },
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: {
                source: SOURCE, kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId: '17',
            } }),
        });
        await measureFillRegion(1440);
        await act(async () => { await vi.waitFor(async () => {
            expect(document.body.textContent).toContain('What’s exposed');
            expect((await shell.getByRole('button', { name: 'Dismiss…' })).state?.disabled).not.toBe(true);
        }); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Dismiss…' })); });
        await act(async () => { await shell.press(await vi.waitFor(() => shell.getByRole('radio', { name: 'The alert is inaccurate' }))); });
        expect(writes).toEqual([]);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Cancel' })); });
        expect(writes).toEqual([]);
        await expect(shell.queryByRole('radio', { name: 'The alert is inaccurate' })).resolves.toBeUndefined();
        // The generic source-actions entry reaches the same inline form and cancellation owner.
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'More actions' })); });
        await act(async () => { await shell.press(await shell.getByRole('menuitem', { name: 'Change on Example forge' })); });
        await act(async () => { await shell.press(await vi.waitFor(() => shell.getByRole('radio', { name: 'Risk is tolerable for this project' }))); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Cancel' })); });
        expect(writes).toEqual([]);
        await expect(shell.queryByRole('radio', { name: 'Risk is tolerable for this project' })).resolves.toBeUndefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Dismiss…' })); });
        expect((await vi.waitFor(() => shell.getByRole('button', { name: 'Dismiss alert' }))).state?.disabled).toBe(true);
        await act(async () => { await shell.press(await shell.getByRole('radio', { name: 'The alert is inaccurate' })); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Dismiss alert' })); });
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({ action: { localId: GITHUB_SECURITY_ALERT_ACTION_IDS_V1.dismissDependabot },
            input: { reason: 'inaccurate' } });
    });

    it('gives an open source-changes section the story’s place and returns the same story on Cancel', async () => {
        const shell = await mountShell({ activeSurface: true, securityAlert: true, linkedSessionCount: 1, linkedSessionsAttention: true,
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: {
                source: SOURCE, kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId: '17',
            } }),
        });
        await measureFillRegion(1440);
        await act(async () => { await vi.waitFor(() => { expect(document.body.textContent).toContain('What’s exposed'); }); });
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let storyText: Node | null = null;
        while (storyText === null && walker.nextNode() !== null) {
            if (walker.currentNode.textContent?.includes('What’s exposed') === true) storyText = walker.currentNode;
        }
        const story = storyText?.parentElement ?? null;
        expect(story).not.toBeNull();
        const shown = (node: Element) => {
            for (let at: Element | null = node; at !== null; at = at.parentElement) {
                if (getComputedStyle(at).display === 'none') return false;
            }
            return true;
        };
        await expect(shell.getByText('Some linked Sessions are unavailable.')).resolves.toBeDefined();
        const notice = [...document.querySelectorAll('[role="status"]')].find(node => node.textContent === 'Some linked Sessions are unavailable.');
        expect(notice).toBeDefined();
        expect(shown(story!)).toBe(true);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'More actions' })); });
        await act(async () => { await shell.press(await shell.getByRole('menuitem', { name: 'Change on Example forge' })); });
        await vi.waitFor(() => shell.getByRole('radio', { name: 'Risk is tolerable for this project' }));
        // The open section is the page's body: the story steps aside, kept mounted with its tab and scroll.
        expect(shown(story!)).toBe(false);
        expect(notice!.isConnected && shown(notice!)).toBe(false);
        expect(story!.isConnected).toBe(true);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Cancel' })); });
        await expect(shell.queryByRole('radio', { name: 'Risk is tolerable for this project' })).resolves.toBeUndefined();
        expect(story!.isConnected).toBe(true);
        expect(shown(story!)).toBe(true);
    });

    it('shows the open source-changes section its own way out, whatever the source draws (CONFIRM-274-A)', async () => {
        const shell = await mountShell({ activeSurface: true, securityAlert: true,
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: {
                source: SOURCE, kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId: '17',
            } }),
        });
        await measureFillRegion(1440);
        await act(async () => { await vi.waitFor(() => { expect(document.body.textContent).toContain('What’s exposed'); }); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'More actions' })); });
        await act(async () => { await shell.press(await shell.getByRole('menuitem', { name: 'Change on Example forge' })); });
        await vi.waitFor(() => shell.getByRole('radio', { name: 'Risk is tolerable for this project' }));
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Done' })); });
        await expect(shell.queryByRole('radio', { name: 'Risk is tolerable for this project' })).resolves.toBeUndefined();
        expect(document.body.textContent).toContain('What’s exposed');
    });

    it('round-trips an external source primary write through the real detail bridge without another detail read', async () => {
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: {
            source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17',
        } });
        const shell = await mountShell({ subPath, tabbedDetail: true, offerPrimaryWrite: true, activeSurface: true });
        await measureFillRegion(1440);
        await act(async () => { await vi.waitFor(async () => {
            await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            // The header places the source's offer as its own control; the probe still reads the same offer back.
            await expect(shell.getByRole('button', { name: 'Fixture primary write' })).resolves.toBeDefined();
        }); });
        const reads = currentHarness?.readDetailInstanceIds.length;
        await act(async () => { await shell.updateSurface(surfaceContext({ tabbedDetail: true })); });
        await expect(shell.getByRole('button', { name: 'Fixture primary write' })).resolves.toBeDefined();
        expect(currentHarness?.readDetailInstanceIds.length).toBe(reads);
    });
    it('defers Account detail and fix links until requester admission without a second task inventory read', async () => {
        const harness = createHarness();
        const calls: string[] = [];
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const input = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        const fixInput = { entryRef, display: { title: 'Example', scopeLabel: 'example/repository' },
            workflowSubjectOf: () => 'issue' as const, observationOf: () => null };
        const surface = defineUiSurface(() => {
            const detail = useTriageEntryDetail(input);
            const fix = useTriageFixPullRequests(fixInput);
            // Personal order consumes the list owner's projection (TRIAGE-TASKS-READS,
            // ORCH16:14 consolidation); it must not acquire another TaskList here.
            usePersonalTaskOrder(true, undefined, () => {});
            return <Text value={`${detail?.kind}:${fix?.kind}`} />;
        });
        const context = { ...surfaceContext(), requesterExecutionReady: false,
            machineConnectionPending: false, machineExecutionReady: true };
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'detail-admission', mountNonce: 'detail-admission' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' }, surface, surfaceContext: context,
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: harness.ephemeralSharedScope }),
            handlers: { executeAction: (request): JsonValue | Promise<JsonValue> => {
                calls.push(String(request.action));
                if (request.action === 'marks/read-fix-pull-requests-v1') return { v: 1, candidates: [], primary: null, incomplete: false };
                if (request.action === 'tasks.internal.list') return { status: 'unavailable' };
                return harness.executeAction(request);
            } },
        });
        mounted.push(shell);
        expect(calls).toEqual([]);
        await expect(shell.getByText('unreachable:unreachable')).resolves.toBeDefined();
        await act(async () => { await shell.updateSurface({ ...context, requesterExecutionReady: true }); });
        await vi.waitFor(() => expect(document.body.textContent).toContain('ready:ready'));
        expect([...calls].sort()).toEqual([TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, 'marks/read-fix-pull-requests-v1'].sort());
        await act(async () => { await shell.updateSurface(context); });
        expect(calls).toHaveLength(2);
    });

    it('settles an execution-origin change with refused requester admission and recovers without a loading loop', async () => {
        const harness = createHarness();
        const shared = createTriageEphemeralSharedScopeOriginFixture();
        let scope = shared.forExecutionOrigin('machine-first');
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const source = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        const calls: string[] = [];
        const surface = defineUiSurface(() => {
            const detail = useTriageEntryDetail(source);
            return <Text value={detail?.kind ?? 'none'} />;
        });
        const initial = surfaceContext();
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'detail-origin', mountNonce: 'detail-origin' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' }, surface, surfaceContext: initial,
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ get ephemeralSharedScope() { return scope; } }),
            handlers: { executeAction: request => { calls.push(String(request.action)); return harness.executeAction(request); } },
        });
        mounted.push(shell);
        await vi.waitFor(() => expect(document.body.textContent).toBe('ready'));
        scope = shared.forExecutionOrigin('machine-second');
        const refused = { ...initial, requesterExecutionReady: false };
        await act(async () => { await shell.updateSurface(refused); });
        await expect(shell.getByText('unreachable')).resolves.toBeDefined();
        for (const machineConnectionPending of [true, false, true]) {
            await act(async () => { await shell.updateSurface({ ...refused, machineConnectionPending }); });
            await expect(shell.getByText('unreachable')).resolves.toBeDefined();
        }
        expect(calls).toHaveLength(1);
        await act(async () => { await shell.updateSurface(initial); });
        await vi.waitFor(() => expect(document.body.textContent).toBe('ready'));
        expect(calls).toHaveLength(2);
    });

    it('lets an admitted Account detail read settle across requester refusal and keeps the populated entry on readmission', async () => {
        const harness = createHarness();
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const source = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        let releaseRead!: () => void;
        const gate = new Promise<void>(resolve => { releaseRead = resolve; });
        const calls: AbortSignal[] = [];
        const surface = defineUiSurface(() => {
            const detail = useTriageEntryDetail(source);
            return <Text value={detail?.kind ?? 'none'} />;
        });
        const context = { ...surfaceContext(), requesterExecutionReady: true };
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'detail-refusal', mountNonce: 'detail-refusal' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' }, surface, surfaceContext: context,
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: harness.ephemeralSharedScope }),
            handlers: { executeAction: async request => {
                if (!request.signal) throw new Error('Detail reads must carry cancellation');
                calls.push(request.signal);
                await gate;
                return harness.executeAction(request);
            } },
        });
        mounted.push(shell);
        try {
            await vi.waitFor(() => expect(calls).toHaveLength(1));
            await act(async () => { await shell.updateSurface({ ...context, requesterExecutionReady: false }); });
            expect(calls[0]!.aborted).toBe(false);
            await act(async () => { await shell.updateSurface(context); });
            expect(calls[0]!.aborted).toBe(false);
            expect(calls).toHaveLength(1);
            await act(async () => { await shell.updateSurface({ ...context, requesterExecutionReady: false }); });
            await act(async () => { releaseRead(); });
            await expect(shell.getByText('ready')).resolves.toBeDefined();
            expect(calls).toHaveLength(1);
            await act(async () => { await shell.updateSurface(context); });
            await expect(shell.getByText('ready')).resolves.toBeDefined();
            expect(calls).toHaveLength(2);
            await act(async () => { await shell.updateSurface({ ...context, requesterExecutionReady: false }); });
            await expect(shell.getByText('ready')).resolves.toBeDefined();
            expect(calls).toHaveLength(2);
        } finally { releaseRead(); }
    });

    it('replaces an open detail with the retired binding refusal on refresh', async () => {
        const harness = createHarness();
        let retired = false;
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const source = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        const surface = defineUiSurface(() => {
            const detail = useTriageEntryDetail(source);
            if (detail?.kind === 'ready') return <Button title="Refresh detail" onPress={detail.refreshLinkedSessions} />;
            if (detail?.kind === 'unreachable') return <Text value={detail.failure?.code ?? 'unreachable'} />;
            return null;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'detail-retirement', mountNonce: 'detail-retirement' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' }, surface, surfaceContext: surfaceContext(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: harness.ephemeralSharedScope }),
            handlers: { executeAction: request => {
                if (retired) throw new PluginError({ code: 'triage_source_retired', retryable: false });
                return harness.executeAction(request);
            } },
        });
        mounted.push(shell);
        await vi.waitFor(() => expect(document.body.textContent).toContain('Refresh detail'));
        retired = true;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Refresh detail' })); });
        await expect(shell.getByText('triage_source_retired')).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Refresh detail' })).resolves.toBeUndefined();
    });

    it('settles a non-admissible Account list and preserves pending reads, retained rows and manual recovery', async () => {
        const harness = createHarness();
        const calls: string[] = [];
        let releaseRead!: () => void;
        const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
        const surface = defineUiSurface(() => {
            const window = useTriageListWindow();
            useTriageListWindowViewDemand(true, window.refresh, window.readiness, window.readOwner);
            return <><Text value={window.snapshot.window?.rows[0]?.content?.outcome.snapshot.title
                ?? (window.snapshot.error === undefined ? 'reading' : 'unavailable')} />
                <Button title="manual-window-refresh" onPress={() => window.refresh('manual')} /></>;
        });
        const context = { ...surfaceContext(), requesterExecutionReady: false,
            machineConnectionPending: true, machineExecutionReady: false };
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'account-list-admission', mountNonce: 'account-list-admission' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' }, surface,
            surfaceContext: context, adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: harness.ephemeralSharedScope }),
            handlers: { executeAction: async request => {
                calls.push(String(request.action));
                await readGate;
                return harness.executeAction(request);
            } },
        });
        mounted.push(shell);
        await expect(shell.getByText('unavailable')).resolves.toBeDefined();
        expect(calls).toEqual([]);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'manual-window-refresh' })); });
        expect(calls).toEqual([]);
        await act(async () => { await shell.updateSurface({ ...context, requesterExecutionReady: true }); });
        await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
        await expect(shell.getByText('reading')).resolves.toBeDefined();
        await act(async () => { await shell.updateSurface(context); });
        await expect(shell.getByText('reading')).resolves.toBeDefined();
        await act(async () => { releaseRead(); });
        await vi.waitFor(() => expect(document.body.textContent).toContain('Replace the duplicated normalizer'));
        const reads = calls.length;
        await act(async () => { await shell.updateSurface(context); });
        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'manual-window-refresh' })); });
        expect(calls).toHaveLength(reads);
        await act(async () => { await shell.updateSurface({ ...context, requesterExecutionReady: true }); });
        const readmitted = calls.length;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'manual-window-refresh' })); });
        expect(calls.length).toBeGreaterThan(readmitted);
    });

    it('demands the Account aggregate list while no Machine is reachable', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
        try {
            const harness = createHarness();
            const dispatches: number[] = [];
            let rowRenders = 0;
            const Row = React.memo(({ row }: { row: NonNullable<ReturnType<typeof useTriageListWindow>['snapshot']['window']>['rows'][number] }) => {
                rowRenders += 1;
                return <Text value={row.content?.outcome.snapshot.title ?? 'reading'} />;
            });
            const surface = defineUiSurface(() => {
                const window = useTriageListWindow();
                useTriageListWindowViewDemand(true, window.refresh, window.readiness, window.readOwner);
                const row = window.snapshot.window?.rows[0];
                return row ? <Row row={row} /> : <Text value="reading" />;
            });
            const shell = await createPluginUiTestkit({ identity: { instanceId: 'account-list-read', mountNonce: 'account-list-read' },
                authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' }, surface,
                surfaceContext: { ...surfaceContext(), machineConnectionPending: true, machineExecutionReady: false },
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: harness.ephemeralSharedScope }),
                handlers: { executeAction: request => {
                    if (String(request.action) === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1
                        && TriageListEntriesInputV1Schema.parse(request.input).limit === 0) {
                        // One configured-source enumeration per refresh; subsequent reads scale with sources.
                        dispatches.push(Date.now());
                    }
                    return harness.executeAction(request);
                } },
            });
            mounted.push(shell);
            await vi.waitFor(() => { expect(document.body.textContent).toBe('Replace the duplicated normalizer'); });
            expect(dispatches[0]).toBe(0);
            expect(dispatches.every(elapsed => elapsed === 0)).toBe(true);
            const readsBeforeMachine = dispatches.length;
            const renderedBeforeMachine = rowRenders;
            await act(async () => { await shell.updateSurface({ ...surfaceContext(),
                machineConnectionPending: false, machineExecutionReady: true }); });
            await vi.waitFor(() => { expect(document.body.textContent).toBe('Replace the duplicated normalizer'); });
            expect(dispatches).toHaveLength(readsBeforeMachine);
            expect(rowRenders - renderedBeforeMachine).toBe(0);
        } finally { clock.mockRestore(); }
    });

    it('keeps a same-entry detail acquisition while re-observation updates its current input', async () => {
        const harness = createHarness();
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const initial = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000, sourceUpdatedAtMs: 3_000,
            locator: testkitLocator(), snapshot: testkitSnapshot({ title: 'Initial observation' }), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        let updateSource: ((source: TriageEntryDetailInputSourceV1 | null) => void) | undefined;
        let currentObservation: TriageEntryDetailInputSourceV1['observation'] | undefined;
        let currentInstance: TriageConfiguredSourceInstanceV1 | undefined;
        let firstReadCaptured = false;
        let releaseRead!: () => void;
        const pendingRead = new Promise<void>((resolve) => { releaseRead = resolve; });
        let releaseWithdrawnRead!: () => void;
        const withdrawnRead = new Promise<void>((resolve) => { releaseWithdrawnRead = resolve; });
        const readSignals: AbortSignal[] = [];
        const surface = defineUiSurface(() => {
            const [source, setSource] = React.useState<TriageEntryDetailInputSourceV1 | null>(initial);
            updateSource = setSource;
            const detail = useTriageEntryDetail(source);
            currentObservation = detail?.kind === 'ready' ? detail.input.observation : undefined;
            currentInstance = detail?.kind === 'ready' ? detail.input.instance : undefined;
            return <Text value={detail?.kind === 'ready' ? detail.input.observation.snapshot.title : detail?.kind ?? 'none'} />;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'stable-detail-read', mountNonce: 'stable-detail-read' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface, surfaceContext: surfaceContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: { executeAction: async ({ action, input, signal }) => {
                if (action !== TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) throw new Error('Unexpected detail Action');
                readSignals.push(signal);
                const result = await harness.executeAction({ action, input, signal });
                if (readSignals.length === 1) {
                    firstReadCaptured = true;
                    await pendingRead;
                }
                if (readSignals.length === 4) await withdrawnRead;
                return result;
            } },
        });
        mounted.push(shell);
        try {
            await vi.waitFor(() => expect(firstReadCaptured).toBe(true));
            const row = instanceRow();
            const stored = await harness.collections.sourceInstances.get(row.instanceTag);
            if (!stored) throw new Error('Expected the configured source row');
            await harness.collections.sourceInstances.batch([{ kind: 'put', expectedRevision: stored.revision,
                value: toCorpusStoredValue({ ...row,
                    configured: { ...row.configured, configuration: { v: 1, token: 'replacement-routing-token' } },
                }),
            }]);
            const reobserved = { ...initial, selection: { ...initial.selection, entryRef: { ...entryRef, source: { ...SOURCE } } },
                observation: { ...initial.observation, observedAtMs: 5_000, snapshot: testkitSnapshot({ title: 'Current observation', version: 2 }) } };
            await act(async () => {
                if (!updateSource) throw new Error('Detail source setter was not mounted');
                updateSource(reobserved);
            });
            expect(readSignals[0]?.aborted).toBe(false);
            expect(readSignals).toHaveLength(1);
            await act(async () => {
                if (!updateSource) throw new Error('Detail source setter was not mounted');
                updateSource({ ...reobserved, observation: { ...reobserved.observation, sourceUpdatedAtMs: 3_500 } });
            });
            expect(readSignals[0]?.aborted).toBe(false);
            expect(readSignals).toHaveLength(1);

            await act(async () => { releaseRead(); await pendingRead; });
            await vi.waitFor(() => expect(document.body.textContent).toBe('Current observation'));
            expect(currentObservation?.observedAtMs).toBe(5_000);
            expect(currentObservation?.sourceUpdatedAtMs).toBe(3_500);
            await vi.waitFor(() => expect(currentInstance?.configuration).toEqual({ v: 1, token: 'replacement-routing-token' }));
            expect(readSignals).toHaveLength(2);
            await act(async () => {
                if (!updateSource) throw new Error('Detail source setter was not mounted');
                updateSource({ ...reobserved, observation: { ...reobserved.observation, sourceUpdatedAtMs: 3_500 } });
            });
            expect(readSignals).toHaveLength(2);

            await act(async () => {
                if (!updateSource) throw new Error('Detail source setter was not mounted');
                updateSource({ ...reobserved, observation: { ...reobserved.observation, observedAtMs: 6_000, sourceUpdatedAtMs: 3_500 } });
            });
            expect(currentObservation?.observedAtMs).toBe(6_000);
            // Pattern 21: observedAtMs-only tick with unchanged sourceUpdatedAtMs/version triggers 0 redundant reads.
            expect(readSignals).toHaveLength(2);

            await act(async () => {
                if (!updateSource) throw new Error('Detail source setter was not mounted');
                updateSource({ ...reobserved, observation: { ...reobserved.observation, sourceUpdatedAtMs: 7_000,
                    snapshot: { ...reobserved.observation.snapshot, version: 3 } } });
            });
            await vi.waitFor(() => expect(readSignals).toHaveLength(3));
            await vi.waitFor(() => expect(currentObservation?.sourceUpdatedAtMs).toBe(7_000));
            await act(async () => {
                if (!updateSource) throw new Error('Detail source setter was not mounted');
                updateSource({ ...reobserved, observation: { ...reobserved.observation, sourceUpdatedAtMs: 8_000,
                    snapshot: { ...reobserved.observation.snapshot, version: 4 } } });
            });
            await vi.waitFor(() => expect(readSignals).toHaveLength(4));
            await act(async () => {
                if (!updateSource) throw new Error('Detail source setter was not mounted');
                updateSource(null);
            });
            expect(readSignals[3]?.aborted).toBe(true);
            expect(document.body.textContent).toBe('none');
            await act(async () => { releaseWithdrawnRead(); await withdrawnRead; });
            expect(document.body.textContent).toBe('none');
            expect(readSignals).toHaveLength(4);
        } finally {
            releaseRead();
            releaseWithdrawnRead();
        }
    });

    it('refreshes in-place connection configuration when the same entry is re-observed', async () => {
        const harness = createHarness();
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const initial = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000, sourceUpdatedAtMs: 3_000,
            locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        let reobserve: (() => void) | undefined;
        let currentInstance: TriageConfiguredSourceInstanceV1 | undefined;
        const surface = defineUiSurface(() => {
            const [source, setSource] = React.useState<TriageEntryDetailInputSourceV1>(initial);
            reobserve = () => setSource({ ...initial, observation: { ...initial.observation, observedAtMs: 5_000, sourceUpdatedAtMs: 4_000,
                snapshot: { ...initial.observation.snapshot, version: 2 } } });
            const detail = useTriageEntryDetail(source);
            currentInstance = detail?.kind === 'ready' ? detail.input.instance : undefined;
            return <Text value={detail?.kind ?? 'none'} />;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'reconfigured-detail-read', mountNonce: 'reconfigured-detail-read' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface, surfaceContext: surfaceContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: { executeAction: request => harness.executeAction(request) },
        });
        mounted.push(shell);
        await vi.waitFor(() => expect(currentInstance?.configuration).toEqual({ v: 1, token: 'routing-token' }));
        const row = instanceRow();
        const stored = await harness.collections.sourceInstances.get(row.instanceTag);
        if (!stored) throw new Error('Expected the configured source row');
        await harness.collections.sourceInstances.batch([{ kind: 'put', expectedRevision: stored.revision,
            value: toCorpusStoredValue({ ...row,
                configured: { ...row.configured, configuration: { v: 1, token: 'replacement-routing-token' } },
            }),
        }]);
        await act(async () => {
            if (!reobserve) throw new Error('Detail source was not mounted');
            reobserve();
        });
        await vi.waitFor(() => expect(currentInstance?.configuration).toEqual({ v: 1, token: 'replacement-routing-token' }));
    });

    it('replaces loaded relationship pages after a failed explicit reread and a subsequent observation refresh', async () => {
        const harness = createHarness();
        await harness.seedLinkedSessions(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1);
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const initial = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000, sourceUpdatedAtMs: 3_000,
            locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        const detail: { current: ReturnType<typeof useTriageEntryDetail> } = { current: null };
        let reobserve: (() => void) | undefined;
        const ready = () => {
            const current = detail.current;
            if (current?.kind !== 'ready') throw new Error('Expected ready detail');
            return current;
        };
        const surface = defineUiSurface(() => {
            const [source, setSource] = React.useState<TriageEntryDetailInputSourceV1>(initial);
            reobserve = () => setSource({ ...initial, observation: { ...initial.observation, observedAtMs: 5_000, sourceUpdatedAtMs: 4_000,
                snapshot: { ...initial.observation.snapshot, version: 2 } } });
            detail.current = useTriageEntryDetail(source);
            return <Text value={detail.current?.kind ?? 'none'} />;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'relationship-detail-read', mountNonce: 'relationship-detail-read' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface, surfaceContext: surfaceContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: { executeAction: request => harness.executeAction(request) },
        });
        mounted.push(shell);
        await vi.waitFor(() => expect(ready().linkedSessions).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1));
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: false }); });
        const beforeWithdrawalRead = harness.readDetailInstanceIds.length;
        await act(async () => { ready().loadMoreLinkedSessions(); ready().refreshLinkedSessions(); });
        expect(harness.readDetailInstanceIds).toHaveLength(beforeWithdrawalRead);
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: true }); });
        await vi.waitFor(() => expect(ready().linkedSessions).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1));
        await act(async () => { ready().loadMoreLinkedSessions(); });
        await vi.waitFor(() => expect(ready().linkedSessions).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1));
        const removed = ready().linkedSessions.at(-1);
        if (!removed) throw new Error('Expected the additional linked Session');
        await harness.executeAction({ action: 'sessions/unlink-entry-v1', input: { v: 1, entryRef, sessionId: removed.sessionId },
            signal: new AbortController().signal });
        harness.setDetailReadsUnavailable(true);
        await act(async () => { ready().refreshLinkedSessions(); });
        await vi.waitFor(() => expect(ready().linkedSessionsPageState).toBe('failed'));
        expect(ready().linkedSessions).toContainEqual(removed);

        harness.setDetailReadsUnavailable(false);
        await act(async () => {
            if (!reobserve) throw new Error('Detail source was not mounted');
            reobserve();
        });
        await vi.waitFor(() => expect(ready().linkedSessions).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1));
        expect(ready().linkedSessions).not.toContainEqual(removed);
        expect(ready().linkedSessionsPageState).toBe('idle');
    });

    it.each([false, true])('follows the declared detail transport readiness without gating direct Account reads (source-owned links: %s)', async (sourceOwned) => {
        const harness = createHarness();
        const protocol = PROTOCOL;
        const initial = surfaceContext();
        const targetedContributions = initial.targetedContributions!;
        const context = { ...initial, machineConnectionPending: true, machineExecutionReady: false,
            targetedContributions: { ...targetedContributions, points: targetedContributions.points.map(point => ({ ...point,
                protocols: point.protocols.map(candidate => ({ ...candidate,
                    contributions: candidate.contributions.map(contribution => contribution.contributor.pluginId !== SOURCE.pluginId
                        ? contribution : { ...contribution, operations: sourceOwned ? [{
                            point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol },
                            contributor: CONTRIBUTOR, role: 'readSessionLinks',
                            action: { pluginId: SOURCE.pluginId, localId: 'read-links' },
                        }] : [] }),
                })),
            })) } };
        const entryRef = TriageEntryRefV1Schema.parse({ source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' });
        const input = { selection: { entryRef, sourceInstanceId: INSTANCE }, observation: {
            entryRef, observedAtMs: 4_000,
            locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } } satisfies TriageEntryDetailInputSourceV1;
        const dataClient: PluginUiDataClient = {
            collection<TDefinition extends PluginAccountCollectionDefinition>(definition: TDefinition) {
                const collection = definition.id === 'source-instances' ? harness.collections.sourceInstances
                    : definition.id === 'session-links' ? harness.collections.sessionLinks
                    : definition.id === 'user-marks' ? harness.collections.userMarks : null;
                if (collection === null) throw new Error(`Undeclared test Collection: ${definition.id}`);
                // Real Collection boundary fixtures share one codec; the generic definition selects its handle.
                return collection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
            },
            async watchAccountData() { return { dispose() {} }; },
            accountKv: createTestkitAccountKv().kv,
            openCollectionQuery: async () => { throw new Error('This detail does not open a UI query'); },
        };
        const surface = defineUiSurface(() => {
            const read = useTriageEntryDetail(input);
            return <Text value={read?.kind ?? 'none'} />;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'source-detail-read', mountNonce: 'source-detail-read' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface: renderContext => {
                const entry = surface(renderContext);
                if (!entry || (typeof entry.type !== 'function' && typeof entry.type !== 'object') || entry.type === null
                    || !Reflect.get(entry.type, Symbol.for('happier.pluginUi.privateSurfaceEntryProvider.v1'))) {
                    throw new Error('Expected the host-cloned surface entry provider');
                }
                return React.cloneElement(entry as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>, { dataClient });
            },
            surfaceContext: context, adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: { executeAction: request => harness.executeAction(request) },
        });
        mounted.push(shell);
        await vi.waitFor(() => { expect(document.body.textContent).toBe('ready'); });
        await act(async () => { await shell.updateSurface({ ...context, machineConnectionPending: false, machineExecutionReady: true }); });
        await vi.waitFor(() => { expect(document.body.textContent).toBe('ready'); });
    });

    it('defers Account catalog acquisition and manual retry until requester admission', async () => {
        const calls: string[] = [];
        const initial = { ...surfaceContext(), requesterExecutionReady: false,
            machineConnectionPending: false, machineExecutionReady: true };
        const surface = defineUiSurface(() => {
            const actions = useTriageActions();
            const views = useTriageSavedViews();
            const pins = useTriagePinnedEntries();
            return <><Text value={actions.loaded && views.saved !== null && pins.loadMore.kind !== 'loading' ? 'ready' : 'reading'} />
                <Button title="retry-catalogs" onPress={() => { actions.retry(); views.retry(); pins.retry(); }} />
                <Button title="resolve-action" onPress={() => { void actions.resolveForExecution('missing', []); }} /></>;
        });
        const kv = createTestkitAccountKv();
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'catalog-admission', mountNonce: 'catalog-admission' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface, surfaceContext: initial, adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: { executeAction: async ({ action, input }) => {
                calls.push(String(action));
                if (action === 'actions/read-v1') return await readTriageActionsForSurface(TriageReadActionsInputV1Schema.parse(input), {
                    catalog: kv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1),
                });
                if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) return { v: 1, pins: [] };
                return await readTriageSavedViewsForSurface(TriageReadSavedViewsInputV1Schema.parse(input), {
                    catalog: kv.catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1), mintViewId: () => 'unused',
                });
            } },
        });
        mounted.push(shell);
        expect(calls).toEqual([]);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'retry-catalogs' })); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'resolve-action' })); });
        expect(calls).toEqual([]);
        await act(async () => { await shell.updateSurface({ ...initial, requesterExecutionReady: true }); });
        await vi.waitFor(() => expect(document.body.textContent).toContain('ready'));
        expect(calls).toHaveLength(3);
        await act(async () => { await shell.updateSurface(initial); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'retry-catalogs' })); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'resolve-action' })); });
        expect(calls).toHaveLength(3);
    });

    it('keeps mounted Account reads stable across presentation changes and reacts to a real Account change', async () => {
        const harness = createHarness();
        const initial = { ...surfaceContext(), translations: { 'fixture.caption': 'Before' } };
        const sourceQuery = vi.spyOn(harness.collections.sourceInstances, 'query');
        const marksQuery = vi.spyOn(harness.collections.userMarks, 'query');
        const kvKeys: string[] = [];
        const data = harnessDataClient(harness);
        const observers = new Map<string, Parameters<PluginUiDataClient['watchAccountData']>[1]>();
        const dataClient: PluginUiDataClient = {
            ...data,
            async watchAccountData(selection, listener) {
                const key = selection.kind === 'collection' ? selection.collectionId : selection.kind === 'kv' ? selection.key : selection.kind;
                observers.set(key, listener);
                return { dispose() { if (observers.get(key) === listener) observers.delete(key); } };
            },
            accountKv: { ...data.accountKv, get: <TValue extends JsonValue = JsonValue>(key: string, options?: { signal?: AbortSignal }) => {
                kvKeys.push(key);
                return data.accountKv.get<TValue>(key, options);
            } },
        };
        const readCounts = () => ({
            sources: sourceQuery.mock.calls.length,
            marks: marksQuery.mock.calls.length,
            actions: kvKeys.filter(key => key === TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1).length,
            views: kvKeys.filter(key => key === TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1).length,
        });
        const surface = defineUiSurface(() => {
            const text = usePluginTranslation();
            const sources = useTriageConfiguredSources();
            const marks = useTriagePinnedEntries();
            const actions = useTriageActions();
            const views = useTriageSavedViews();
            return <Text value={sources.loaded && marks.loadMore.kind !== 'loading' && actions.loaded && views.saved !== null
                ? text('fixture.caption') : 'reading'} />;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'stable-account-reads', mountNonce: 'stable-account-reads' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface: renderContext => React.cloneElement(surface(renderContext) as React.ReactElement<{ dataClient?: PluginUiDataClient }>, { dataClient }),
            surfaceContext: initial, adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });
        mounted.push(shell);
        await shell.getByText('Before');
        const acquired = { sources: 1, marks: 1, actions: 1, views: 1 };
        expect(readCounts()).toEqual(acquired);
        await act(async () => { await shell.updateSurface({ ...initial, translations: { 'fixture.caption': 'After' } }); });
        await shell.getByText('After');
        expect(readCounts()).toEqual(acquired);

        await act(async () => {
            for (const key of ['source-instances', 'user-marks', TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1]) {
                const notify = observers.get(key);
                if (notify === undefined) throw new Error('Expected Account watch for ' + key);
                notify();
            }
        });
        expect(readCounts()).toEqual({ sources: 2, marks: 2, actions: 1, views: 2 });
    });

    it.each([false, true])('reads Account catalogs without a Machine and recovers an actual host refusal (withdrawn: %s)', async (initiallyWithdrawn) => {
        let withdrawn = initiallyWithdrawn;
        const kv = createTestkitAccountKv();
        const initial = { ...surfaceContext(), machineConnectionPending: true, machineExecutionReady: false };
        const surface = defineUiSurface(() => {
            const actions = useTriageActions();
            const views = useTriageSavedViews();
            const pins = useTriagePinnedEntries();
            return <Text value={actions.unavailableReason || views.unavailableReason || pins.unavailableReason ? 'error'
                : actions.loaded && views.saved !== null && pins.loadMore.kind !== 'loading' ? 'ready' : 'reading'} />;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'catalog-read', mountNonce: 'catalog-read-nonce' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface, surfaceContext: initial, adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: { executeAction: async ({ action, input }) => {
                if (withdrawn) throw new PluginError({ code: 'unavailable', retryable: true,
                    diagnostics: [{ code: 'plugin_mounted_caller_unavailable', severity: 'error' }] });
                if (action === 'actions/read-v1') return await readTriageActionsForSurface(TriageReadActionsInputV1Schema.parse(input), {
                    catalog: kv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1),
                });
                if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) return { v: 1, pins: [] };
                return await readTriageSavedViewsForSurface(TriageReadSavedViewsInputV1Schema.parse(input), {
                    catalog: kv.catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1), mintViewId: () => 'unused',
                });
            } },
        });
        mounted.push(shell);
        await vi.waitFor(() => { expect(document.body.textContent).toBe(initiallyWithdrawn ? 'error' : 'ready'); });
        withdrawn = false;
        await act(async () => { await shell.updateSurface({ ...initial, requesterExecutionReady: false }); });
        await act(async () => { await shell.updateSurface({ ...initial, requesterExecutionReady: true }); });
        await vi.waitFor(async () => { await expect(shell.getByText('ready')).resolves.toBeDefined(); });
    });

    it('surfaces an actual Account detail refusal and reacquires it on host re-admission', async () => {
        const refusedHostReads = new Set([TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1]);
        const shell = await mountShell({ refusedHostReads, activeSurface: true });
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), machineConnectionPending: true, machineExecutionReady: false }); });
        await openTheRow(shell);
        await expect(shell.getByText('These details could not be read')).resolves.toBeDefined();
        refusedHostReads.clear();
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: false }); });
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: true }); });
        await vi.waitFor(async () => { await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined(); });
    });

    it.each([false, true])('reads Account fix-PR links without a Machine and recovers an actual host refusal (withdrawn: %s)', async (initiallyWithdrawn) => {
        let withdrawn = initiallyWithdrawn;
        const input = { entryRef: {
            source: SOURCE, kindId: 'issue', collisionScope: 'example/repository', entryId: '17',
        }, display: { title: 'Example issue', scopeLabel: 'example/repository' },
            workflowSubjectOf: () => 'issue' as const, observationOf: () => null };
        const initial = { ...surfaceContext(), machineConnectionPending: true, machineExecutionReady: false };
        // Fixed input identities isolate the shared read lifecycle from list
        // refreshes or descriptor replacement that could independently reread.
        const surface = defineUiSurface(() => {
            const read = useTriageFixPullRequests(input);
            return <Text value={read?.kind ?? 'none'} />;
        });
        const shell = await createPluginUiTestkit({ identity: { instanceId: 'fix-read', mountNonce: 'fix-read-nonce' },
            authorPlugin: { id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '0.0.0' },
            surface, surfaceContext: initial, adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: { executeAction: async () => {
                if (withdrawn) throw new PluginError({ code: 'unavailable', retryable: true,
                    diagnostics: [{ code: 'plugin_mounted_caller_unavailable', severity: 'error' }] });
                return { v: 1, candidates: [], primary: null, incomplete: false };
            } },
        });
        mounted.push(shell);
        await vi.waitFor(() => { expect(document.body.textContent).toBe(initiallyWithdrawn ? 'unreachable' : 'ready'); });
        withdrawn = false;
        await act(async () => { await shell.updateSurface({ ...initial, requesterExecutionReady: false }); });
        await act(async () => { await shell.updateSurface({ ...initial, requesterExecutionReady: true }); });
        await vi.waitFor(async () => { await expect(shell.getByText('ready')).resolves.toBeDefined(); });
    });

    it('reacquires a refused cold read when exact requester execution is re-admitted after loading settled', async () => {
        const hostTarget = { ready: false, pending: false, executionReady: false };
        const shell = await mountShell({ hostTarget, activeSurface: true, automaticDemandOnly: true });
        await expect(shell.getByText('The list could not be read')).resolves.toBeDefined();
        hostTarget.ready = true;
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: false }); });
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: true }); });
        await vi.waitFor(async () => {
            await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        });
        await expect(shell.queryByText('The list could not be read')).resolves.toBeUndefined();
    });

    it('shows the source outage over retained rows when the mounted Machine goes offline', async () => {
        const hostTarget = { ready: true, pending: false, executionReady: true };
        const shell = await mountShell({ hostTarget, activeSurface: true });
        const row = { name: 'Replace the duplicated normalizer' };
        await expect(shell.getByRole('button', row)).resolves.toBeDefined();
        await act(async () => { await shell.updateSurface({
            ...surfaceContext(), machineExecutionReady: true, machineConnectionPending: false,
        }); });
        await expect(shell.queryByText('Your sources could not be reached')).resolves.toBeUndefined();

        hostTarget.ready = false;
        await act(async () => { await shell.updateSurface({
            ...surfaceContext(), machineExecutionReady: false, machineConnectionPending: false,
        }); });
        await expect(shell.getByRole('button', row)).resolves.toBeDefined();
        // The mounted host owns the outage band. The plugin keeps its retained rows
        // and their age while the host reports that the Machine is unreachable.
        await expect(shell.queryByText('Your sources could not be reached')).resolves.toBeUndefined();
        await expect(shell.queryByText('Showing the last known list')).resolves.toBeUndefined();
        expect(document.body.textContent).toMatch(/Updated (just now|.+ ago)/);

        hostTarget.ready = true;
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), machineExecutionReady: true }); });
        await vi.waitFor(async () => {
            await expect(shell.queryByText('Your sources could not be reached')).resolves.toBeUndefined();
        });
        await expect(shell.getByRole('button', row)).resolves.toBeDefined();
    });

    it('offers Retry beside an Account aggregate refusal and reacquires through the mounted window', async () => {
        const hostTarget = { ready: false, pending: false };
        const shell = await mountShell({ hostTarget, accountData: true });
        await expect(shell.getByText('The list could not be read')).resolves.toBeDefined();
        await expect(shell.getByRole('button', { name: 'Retry' })).resolves.toBeDefined();
        hostTarget.ready = true;
        await act(async () => { await shell.updateSurface(surfaceContext()); });
        await expect(shell.getByText('The list could not be read')).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Retry' })); });
        await vi.waitFor(async () => {
            await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        });
        await expect(shell.queryByText('The list could not be read')).resolves.toBeUndefined();
    });
    it('keeps settled source attention with retained results and reports a refused Retry from Review', async () => {
        let release!: () => void;
        const secondInitialScan = new Promise<void>(resolve => { release = resolve; });
        const refusedHostReads = new Set<string>();
        const onNotification = vi.fn();
        const shell = await mountShell({ activeSurface: true, automaticDemandOnly: true, otherSourceEntry: true,
            accountData: true, firstInstanceFails: true, secondInstance: true, secondInstanceFails: true, secondInitialScan,
            refusedHostReads, onNotification });
        try {
            await vi.waitFor(() => expect(document.body.textContent).toContain('Reading your sources'));
            await expect(shell.getByRole('button', { name: 'Another source matching entry' })).resolves.toBeDefined();
            expect(document.body.textContent).not.toMatch(/could not be (read|reached)/);
            await expect(shell.queryByRole('button', { name: '3 sources need attention' })).resolves.toBeUndefined();
        } finally {
            await act(async () => { release(); });
        }
        const review = await shell.findByRole('button', { name: '3 sources need attention' });
        await expect(shell.getByRole('button', { name: 'Another source matching entry' })).resolves.toBeDefined();
        expect(document.querySelector('[data-testid="triage-toolbar"] [aria-label="3 sources need attention"]')).not.toBeNull();
        expect(document.body.textContent).not.toMatch(/could not be (read|reached)|Reading your sources/);

        await act(async () => { await shell.press(review); });
        const retry = await shell.findByRole('button', { name: 'Retry Example account' });
        // A host refusal of the mounted Action must reach the person retrying a connection.
        refusedHostReads.add('ui/mounted-v1');
        await act(async () => { await shell.press(retry); });
        await vi.waitFor(() => expect(onNotification).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' })));
    });

    it('shows a provider 429 reset while a sibling source is still reading', async () => {
        const delayed = Promise.withResolvers<void>();
        const nowMs = Date.now();
        const resetSeconds = Math.ceil(nowMs / 1_000) + 120;
        const shell = await mountShell({ activeSurface: true, automaticDemandOnly: true, otherSourceEntry: true,
            accountData: true, secondInstance: true, secondInitialScan: delayed.promise, firstScanFailure: async () => {
                const result = await executeSentryScanPage({ nowMs, organizationSlug: 'example-org',
                    configured: { deploymentOrigin: 'https://us.sentry.io', organizationId: '7701' },
                    page: { kind: 'initial', scanLimit: 10 },
                    client: {
                        request: async () => ({ kind: 'response', response: {
                            status: 429, headers: { 'x-sentry-rate-limit-reset': String(resetSeconds) }, bodyText: '{}',
                        } }),
                        updateIssue: async () => { throw new Error('unexpected Sentry write'); },
                    },
                });
                if (result.kind !== 'failed') throw new Error('Expected Sentry to stop on HTTP 429');
                return result.failure;
            } });
        try {
            await expect(shell.findByRole('button', { name: 'Another source matching entry' })).resolves.toBeDefined();
            const review = await shell.findByRole('button', { name: '1 source needs attention' });
            expect(document.body.textContent).toContain('Reading your sources');
            await expect(shell.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined();
            await act(async () => { await shell.press(review); });
            await vi.waitFor(() => expect(document.body.textContent).toContain('Try again at'));
            await expect(shell.queryByRole('button', { name: 'Retry Example account' })).resolves.toBeUndefined();
        } finally {
            await act(async () => { delayed.resolve(); });
        }
    });

    it('says each connection’s own health on its Manage sources row, with its fix at the row’s end', async () => {
        // UI4 D16: a failing connection must not look healthy beside a detached failure line, and no bare Details
        // control leads the panel; the healthy connection stays quiet.
        const shell = await mountShell({ secondInstance: true, secondInstanceFails: true, accountData: true, activeSurface: true });
        const review = await shell.findByRole('button', { name: '2 sources need attention' });
        await act(async () => { await shell.press(review); });
        await vi.waitFor(async () => expect(await shell.getByRole('button', { name: 'Retry Second account' })).toBeDefined());
        await expect(shell.queryByRole('button', { name: 'Retry Example account' })).resolves.toBeUndefined();
        await expect(shell.queryByRole('button', { name: 'Details' })).resolves.toBeUndefined();
        expect(document.body.textContent).toContain('Not read');
    });

    it('shows the detail refusal code and request ID without offering Retry for a permanent refusal', async () => {
        const shell = await mountShell({ detailFailure: new PluginError({ code: 'machine_not_found', retryable: false,
            details: { requestId: 'detail-request-51' }, diagnostics: [{ code: 'target_machine_required', severity: 'error' }] }) });
        await openTheRow(shell);
        await expect(shell.getByText('These details could not be read')).resolves.toBeDefined();
        await expect(shell.queryByText('This connection is no longer configured')).resolves.toBeUndefined();
        await expect(shell.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined();
        // No retry control, so no invitation to try again either (UI4 D8): the words and the controls agree.
        expect(document.body.textContent).not.toMatch(/try again|Reading…/i);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        expect(document.body.textContent).toContain('machine_not_found');
        expect(document.body.textContent).toContain('target_machine_required');
        expect(document.body.textContent).toContain('detail-request-51');
    });

    it('presents a failed plugin start on newly opened detail and keeps Retry', async () => {
        const code = 'plugin_activation_failed';
        const words = 'This plugin could not start on this machine.';
        const shell = await mountShell({
            detailFailure: new PluginError({ code, message: code, retryable: true }),
            detailHost: { presentActionFailure: ({ failure }) => ({
                reason: failure.errorCode === code ? words : null, nextStep: null, technicalDetails: [],
            }) },
        });
        await openTheRow(shell);
        const failure = () => document.querySelector('[data-testid="triage-detail-read-failure"]');
        await vi.waitFor(() => expect(failure()?.textContent).toContain(words));
        await expect(shell.getByRole('button', { name: 'Retry' })).resolves.toBeDefined();
        expect(document.body.textContent).not.toContain('Try again when the connection is available');
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        expect(failure()?.textContent?.match(/plugin_activation_failed/g)).toHaveLength(1);
    });

    it('opens Manage sources from a retired entry binding', async () => {
        const shell = await mountShell({ detailFailure: new PluginError({ code: 'triage_source_retired', retryable: false }) });
        await openTheRow(shell);
        await expect(shell.getByText('This connection is no longer configured')).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Manage sources' })); });
        await expect(shell.getByText('Configured sources')).resolves.toBeDefined();
    });

    it('publishes linked Session selection commands with current public titles', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const shell = await mountShell({ linkedSessionCount: 1, activeSurface: true,
            sessionTitle: 'Current investigation', publishCurrentUiContext: (value) => { published = value; } });
        await openTheRow(shell);
        await vi.waitFor(() => expect(published?.commands?.some((command) => command.title === 'Select session Current investigation')).toBe(true));
    });
    it('retains an Account read failure through Machine loading and re-admission', async () => {
        const hostTarget = { ready: false, pending: false };
        let reads = 0;
        const shell = await mountShell({ activeSurface: true, hostTarget, automaticDemandOnly: true,
            onAggregateRead: () => { reads += 1; } });
        await expect(shell.getByText('The list could not be read')).resolves.toBeDefined();
        const previousReads = reads;
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), machineConnectionPending: true }); });
        await expect(shell.getByText('The list could not be read')).resolves.toBeDefined();
        expect(reads).toBe(previousReads);
        hostTarget.ready = true;
        await act(async () => { await shell.updateSurface(surfaceContext()); });
        await expect(shell.getByText('The list could not be read')).resolves.toBeDefined();
        expect(reads).toBe(previousReads);
    });

    it('attempts the Account aggregate during Machine loading and keeps Account controls available after refusal', async () => {
        const hostTarget = { ready: false };
        let reads = 0;
        const shell = await mountShell({ activeSurface: true, hostTarget, automaticDemandOnly: true,
            onAggregateRead: () => { reads += 1; } });
        await act(async () => { await Promise.resolve(); });
        expect(reads).toBeGreaterThan(0);
        // The saved views stay reachable as the filter menu's last section.
        await expect(filterMenuItem(shell, 'menuitemradio', { name: 'No saved view' })).resolves.toBeDefined();
        await expect(shell.getByText('The list could not be read')).resolves.toBeDefined();

        hostTarget.ready = true;
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: false }); });
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: true }); });
        await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
    });

    it('keeps the declared Files and Checks tabs when the fix PR is outside the projection', async () => {
        const shell = await mountShell({ fixPullRequestState: 'unprojected' });
        await openTheRow(shell);
        await act(async () => { await shell.press(await shell.findByRole('tab', { name: 'Files' })); });
        await expect(shell.getByText("This source's detail view is unavailable")).resolves.toBeDefined();
        await expect(shell.getByRole('tab', { name: 'Checks' })).resolves.toBeDefined();
    });

    it('shows a fix-PR relationship read failure and retries within the selected detail', async () => {
        const shell = await mountShell({ fixPullRequestState: 'unreachable', activeSurface: true });
        await openTheRow(shell);
        await expect(shell.getByText('Fix pull request links could not be read.')).resolves.toBeDefined();
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.findByRole('button', { name: 'Retry: Fix pull request' })); });
        // The retried read lands as the fix step, named after the pull request.
        await vi.waitFor(() => expect(document.querySelector('[data-testid="triage-story-fix-pr"]')?.textContent).toContain('Unprojected fix'));
    });

    it('retries the fix step after the source Action handler becomes available', async () => {
        const code = 'plugin_action_handler_missing';
        const words = "This isn't available right now. Try again in a moment.";
        let handlerAvailable = false;
        let reads = 0;
        const shell = await mountShell({
            fixPullRequestState: 'unprojected',
            activeSurface: true,
            detailHost: {
                executeAction: async ({ action }) => {
                    if (testkitTriageActionId(action) !== 'marks/read-fix-pull-requests-v1') return undefined;
                    reads += 1;
                    if (handlerAvailable) return undefined;
                    return { v: 1, candidates: [], primary: null, incomplete: true,
                        nativeFailure: { class: 'unknown', code } };
                },
                presentActionFailure: ({ failure }) => ({
                    reason: failure.errorCode === code ? words : null, nextStep: null, technicalDetails: [],
                }),
            },
        });
        await openTheRow(shell);
        await expect(shell.getByText(words)).resolves.toBeDefined();
        expect(reads).toBe(1);

        const fixStep = () => document.querySelector('[data-testid="triage-story-fix-pr"]');
        expect(fixStep()?.textContent).toContain('Retry');
        handlerAvailable = true;
        // The source can register its handler while the App's host readiness stays the same.
        await act(async () => {});
        expect(reads).toBe(1);
        await act(async () => { await shell.press(await shell.findByRole('button', { name: 'Retry: Fix pull request' })); });
        await vi.waitFor(() => expect(document.querySelector('[data-testid="triage-story-fix-pr"]')?.textContent).toContain('Unprojected fix'));
        expect(reads).toBe(2);
    });

    it('keeps the PR story open without a linked Sessions notice when the list is empty', async () => {
        const shell = await mountShell({ activeSurface: true });
        const links = currentHarness!.collections.sessionLinks;
        const query = links.query.bind(links);
        vi.spyOn(links, 'query').mockImplementation(async (input, options) => {
            if (input.index === CORPUS_SESSION_LINKS_INDEX_ID.byEntry && input.prefix !== undefined) {
                throw new PluginError({ code: 'account_storage_unavailable' });
            }
            return await query(input, options);
        });

        await openTheRow(shell);

        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        const detailRegion = document.querySelector(`[data-testid="${TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1}"]`);
        expect(detailRegion?.textContent).not.toContain('Some linked Sessions are unavailable.');
    });

    it.each([false, true])('puts one notice inside the linked Sessions list (tabbed: %s)', async tabbedDetail => {
        const shell = await mountShell({ activeSurface: true, tabbedDetail, linkedSessionCount: 1, linkedSessionsAttention: true });
        await openTheRow(shell);
        await expect(shell.getByRole('button', { name: 'Linked session-linked-001' })).resolves.toBeDefined();
        const card = document.querySelector('[data-testid="triage-session-card-session-linked-001"]');
        const list = card?.parentElement?.parentElement?.parentElement;
        expect(list?.textContent).toContain('Some linked Sessions are unavailable.');
        const detailRegion = document.querySelector(`[data-testid="${TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1}"]`);
        expect(detailRegion?.textContent?.split('Some linked Sessions are unavailable.')).toHaveLength(2);
    });

    it('lets an agent switch the mounted Collection to Board through the UI owner', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const shell = await mountShell({ activeSurface: true, publishCurrentUiContext: (context) => { published = context; } });
        const command = (published as PluginUiContextEnrichmentV1 | null)?.commands?.find((entry) => entry.title === 'Switch to Board');
        expect(command).toBeDefined();
        if (command?.command.kind !== 'executeAction') throw new Error('Expected the mounted action');
        const input = TriageMountedUiInputV1Schema.parse(command.command.input);
        const { createTriageMountedUiActionHandler } = await import('../actions/mountedUi.js');
        const invoke = () => createTriageMountedUiActionHandler()(input, {
            plugin: { id: 'happier.triage', version: '0.0.0' },
            contribution: { id: 'ui/mounted-v1', qualifiedId: 'happier.triage/actions/ui/mounted-v1' },
            invocationSurface: 'agent', signal: new AbortController().signal,
            ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
        });
        await act(async () => {
            expect(await invoke()).toEqual({ status: 'applied' });
        });
        expect((await toolbarMenuItem(shell, 'View', 'menuitemradio', { name: 'Board' })).state?.checked).toBe(true);
        await pressToolbarMenuItem(shell, 'View', 'menuitemradio', 'List');
        expect((await toolbarMenuItem(shell, 'View', 'menuitemradio', { name: 'List' })).state?.checked).toBe(true);
        await act(async () => { await shell.dispose(); });
        await expect(invoke()).resolves.toEqual({ status: 'unavailable' });
    });

    // Start on the selected detail. The row-opening suite covers the full list route;
    // these cases exercise the mounted detail's Session controls.
    const linkedSessionDetailSubPath = buildTriageRouteSubPathV1({
        ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
        selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
    });

    it('gives the Session tab the pushed page: the task properties step aside while it is open', async () => {
        const shell = await mountShell({
            subPath: linkedSessionDetailSubPath, noScannedEntries: true,
            linkedSessionCount: 1, activeSurface: true, taskEdit: true,
        });
        const properties = () => document.querySelector(`[data-testid="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}"]`);
        await vi.waitFor(() => expect(properties()).not.toBeNull());
        await act(async () => { await shell.press(await shell.getByRole('tab', { name: 'Session' })); });
        expect(properties()).toBeNull();
        await act(async () => { await shell.press(await shell.getByRole('tab', { name: 'Overview' })); });
        await vi.waitFor(() => expect(properties()).not.toBeNull());
    });

    it('selects an archived linked Session from its card with a query in the selected detail route', async () => {
        const sessionId = 'session-linked-002';
        const shell = await mountShell({ subPath: buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query: '56',
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
        }), noScannedEntries: true, linkedSessionCount: 2, activeSurface: true, archivedSessionId: sessionId });
        const card = await shell.findByRole('button', { name: `Linked ${sessionId}` });
        await act(async () => { await shell.press(card); });
        await expect(shell.getByRole('group', { name: `Session ${sessionId}` })).resolves.toBeDefined();
    });

    it('rereads the relationship after unlink and stops presenting the removed Session', async () => {
        const shell = await mountShell({
            subPath: linkedSessionDetailSubPath, noScannedEntries: true,
            linkedSessionCount: 2, activeSurface: true,
        });
        const sessionTab = await shell.findByRole('tab', { name: 'Session' });
        await act(async () => { await shell.press(sessionTab); });
        const picker = (await shell.getAllByRole('button')).find(button => button.name?.startsWith('Linked session:'));
        if (!picker) throw new Error('Missing linked Session picker');
        await act(async () => { await shell.press(picker); });
        await act(async () => { await shell.press(await shell.getByRole('menuitemradio', { name: 'Linked session-linked-002' })); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Unlink' })); });
        const harness = currentHarness;
        if (!harness) throw new Error('Missing mounted harness');
        const links = await harness.collections.sessionLinks.query({ index: 'by-session', prefix: ['session-linked-002'], order: 'asc' });
        expect(links.rows).toHaveLength(0);
        await expect(shell.queryByRole('group', { name: 'Session session-linked-002' })).resolves.toBeUndefined();
        await expect(shell.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
    });

    it.each(['reject', 'unavailable'] as const)('reports a typed failure when the linked Session picker cannot apply: %s', async (mountedActionFailure) => {
        const notices: Readonly<{ message: string; severity?: string }>[] = [];
        const diagnostics: Readonly<{ code: string }>[] = [];
        const operations: ReturnType<typeof TriageMountedUiInputV1Schema.parse>['operation'][] = [];
        const shell = await mountShell({ linkedSessionCount: 2, activeSurface: true, mountedActionFailure,
            onMountedOperation: operation => { operations.push(operation); },
            onNotification: (notice) => { notices.push(notice); }, onDiagnostic: (data) => { diagnostics.push(data); } });
        await openTheRow(shell);
        await act(async () => { await shell.press(await shell.getByRole('tab', { name: 'Session' })); });
        expect(notices).toEqual([]);
        const picker = (await shell.getAllByRole('button')).find(button => button.name?.startsWith('Linked session:'));
        if (!picker) throw new Error('Missing linked Session picker');
        await act(async () => { await shell.press(picker); });
        const choices = await shell.getAllByRole('menuitemradio');
        expect(choices).toHaveLength(2);
        await act(async () => { await shell.press(await shell.getByRole('menuitemradio', { name: 'Linked session-linked-002' })); });
        expect(operations).toEqual([{ kind: 'selectLinkedSession', sessionId: 'session-linked-002' }]);
        await vi.waitFor(() => expect(notices).toEqual([expect.objectContaining({ severity: 'error' })]));
        expect(diagnostics).toContainEqual(expect.objectContaining({ code: mountedActionFailure === 'reject'
            ? 'plugin_surface_client_action_unavailable' : 'triage_mounted_ui_unavailable' }));
    });

    it('lets an agent select a linked Session in the same inline detail as the UI picker', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const shell = await mountShell({ linkedSessionCount: 2, activeSurface: true,
            publishCurrentUiContext: (context) => { published = context; } });
        await openTheRow(shell);
        const context = () => published as PluginUiContextEnrichmentV1 | null;
        const command = context()?.commands?.find((entry) => entry.command.kind === 'executeAction'
            && typeof entry.command.input === 'object' && entry.command.input !== null
            && JSON.stringify(entry.command.input).includes('selectLinkedSession'));
        if (command?.command.kind !== 'executeAction') throw new Error('Missing linked-session command');
        const address = TriageMountedUiInputV1Schema.parse(command.command.input);
        const { createTriageMountedUiActionHandler } = await import('../actions/mountedUi.js');
        const invoke = async (sessionId: string) => createTriageMountedUiActionHandler()(
            { mountId: address.mountId, operation: { kind: 'selectLinkedSession', sessionId } }, {
                plugin: { id: 'happier.triage', version: '0.0.0' },
                contribution: { id: 'ui/mounted-v1', qualifiedId: 'happier.triage/actions/ui/mounted-v1' },
                invocationSurface: 'agent', signal: new AbortController().signal,
                ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
            });
        await act(async () => { expect(await invoke('session-linked-002')).toEqual({ status: 'applied' }); });
        await expect(shell.getByRole('group', { name: 'Session session-linked-002' })).resolves.toBeDefined();
        expect(context()?.detail).toMatchObject({ linkedSessionIds: expect.arrayContaining(['session-linked-001', 'session-linked-002']),
            selectedLinkedSessionId: 'session-linked-002' });
        await act(async () => { expect(await invoke('unlinked')).toEqual({ status: 'unavailable' }); });
        await expect(shell.getByRole('group', { name: 'Session session-linked-002' })).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Linked session: Linked session-linked-002' })); });
        await act(async () => { await shell.press(await shell.getByRole('menuitemradio', { name: 'Linked session-linked-001' })); });
        await expect(shell.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        expect(context()?.detail).toMatchObject({ selectedLinkedSessionId: 'session-linked-001' });
        await act(async () => { await shell.dispose(); });
        expect(await invoke('session-linked-002')).toEqual({ status: 'unavailable' });
    });

    it('publishes the detail Items through the installed page navigation host operation', async () => {
        const descriptors: (PluginUiPageNavigationV1 | null)[] = [];
        const shell = await mountShell({ activeSurface: true, tabbedDetail: true,
            onPageNavigation: navigation => { descriptors.push(navigation); } });
        await openTheRow(shell);
        expect(descriptors.at(-1)).toMatchObject({ pageKind: { pluginId: 'happier.triage', localId: 'entry' },
            value: 'overview', items: expect.arrayContaining([{ value: 'overview', title: 'Overview', kind: 'page', glyph: 'info', phonePlacement: 'bar' }]) });
        await act(async () => { await shell.press(await shell.getByRole('tab', { name: 'Files' })); });
        expect(descriptors.at(-1)).toMatchObject({ value: 'files' });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' })); });
        await vi.waitFor(() => expect(descriptors.at(-1)).toBeNull());
    });

    it.each([['tabbed', true], ['whole', false]] as const)('publishes the %s detail Session item as a page tab and its companion', async (_body, tabbedDetail) => {
        const descriptors: (PluginUiPageNavigationV1 | null)[] = [];
        const shell = await mountShell({ activeSurface: true, tabbedDetail, linkedSessionCount: 1,
            onPageNavigation: navigation => { descriptors.push(navigation); } });
        await openTheRow(shell);
        await vi.waitFor(() => expect(descriptors.at(-1)?.items).toContainEqual(expect.objectContaining({
            value: 'session', kind: 'both', companion: { pluginId: 'happier.triage', localId: 'entry-linked-session' },
        })));
        expect(descriptors.at(-1)?.companionInput).toMatchObject({ sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE } });
    });

    it('keeps the opening detail connection private and follows a same-entry connection change', async () => {
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const launch = (sourceInstanceId: string) =>
            buildTriageEntryDetailLaunchInput({ entryRef, sourceInstance: { source: SOURCE, sourceInstanceId } }) as unknown as JsonValue;
        const deliveredLaunch = { current: launch(SECOND_INSTANCE) };
        const pageLocationRequests: string[] = [];
        const shell = await mountShell({ activeSurface: true, secondInstance: true, linkedSessionCount: 1, deliveredLaunch,
            onPageLocationRequest: subPath => pageLocationRequests.push(subPath) });
        await vi.waitFor(() => expect(currentHarness?.readDetailInstanceIds).toContain(SECOND_INSTANCE));
        await vi.waitFor(() => expect(lastPageNavigation?.companionInput).toEqual(deliveredLaunch.current));
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        expect(lastPageLocation?.subPath).toBe(subPath);
        const before = currentHarness!.readDetailInstanceIds.length;
        const companion = await mountEntrySessionCompanion(readMountedCompanionOpener(), { ownScope: true });
        await vi.waitFor(async () => {
            await expect(companion.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        });
        expect(currentHarness!.readDetailInstanceIds.slice(before)).toEqual([SECOND_INSTANCE]);

        const companionContext = await companion.context.hostApi.context();
        const openedFrom = companionContext.openedFrom!;
        const exactReadsBeforeMismatch = currentHarness!.exactReads.length;
        const otherSubPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: { ...entryRef, entryId: '18' } });
        await act(async () => { await companion.updateSurface({ ...companionContext, openedFrom: { ...openedFrom, subPath: otherSubPath } }); });
        expect(currentHarness!.exactReads).toHaveLength(exactReadsBeforeMismatch);
        await expect(companion.queryByRole('group', { name: 'Session session-linked-001' })).resolves.toBeUndefined();

        await act(async () => { await shell.updatePageLocation(subPath); });
        const priorRequests = pageLocationRequests.slice();
        deliveredLaunch.current = launch(INSTANCE);
        await act(async () => { await shell.updateSurface(surfaceContext()); });
        await vi.waitFor(() => expect(lastPageNavigation?.companionInput).toEqual(deliveredLaunch.current));
        expect(pageLocationRequests).toEqual(priorRequests);
        const afterPageRead = currentHarness!.readDetailInstanceIds.length;
        await act(async () => { await companion.updateSurface({ ...companionContext,
            openedFrom: { ...openedFrom, ...readMountedCompanionOpener() } }); });
        await vi.waitFor(async () => {
            await expect(companion.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        });
        expect(currentHarness!.readDetailInstanceIds.slice(afterPageRead)).toEqual([INSTANCE]);
    });

    it('opens the linked Session on the resolved resource connection', async () => {
        const resource = { kind: 'pullRequest', url: 'https://example.test/pull/17' };
        const subPath = `resource/${encodeURIComponent(JSON.stringify(resource))}`;
        await mountShell({ resource: true, subPath, activeSurface: true,
            tabbedDetail: true, secondInstance: true, linkedSessionCount: 1 });
        await vi.waitFor(() => expect(lastPageNavigation?.companionInput).toMatchObject({
            sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
        }));
        const before = currentHarness!.readDetailInstanceIds.length;
        const companion = await mountEntrySessionCompanion({
            subPath, launchInput: lastPageNavigation!.companionInput!,
        }, { ownScope: true });
        await vi.waitFor(async () => {
            await expect(companion.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        });
        expect(currentHarness!.readDetailInstanceIds.slice(before)).toEqual([INSTANCE]);
    });

    it.each(['transient', 'permanent', 'absent'] as const)('settles a %s companion opening read', async status => {
        const absentEntryIds: string[] = [];
        const shell = await mountShell({ activeSurface: true, linkedSessionCount: 1, absentEntryIds });
        await openTheRow(shell);
        const opener = readMountedCompanionOpener();
        if (status === 'absent') absentEntryIds.push('17');
        let openingReads = 0;
        const companion = await mountEntrySessionCompanion(opener, {
            ownScope: true,
            openingError: () => {
                openingReads += 1;
                if (status === 'absent' || openingReads > 1) return undefined;
                return new PluginError({ code: status === 'transient' ? 'unavailable' : 'denied',
                    retryable: status === 'transient',
                    diagnostics: [{ code: 'fixture_entry_read_refused', severity: 'error' }] });
            },
        });
        if (status === 'absent') {
            await expect(companion.getByText('This entry is no longer at the source.')).resolves.toBeDefined();
            await expect(companion.queryByText('Reading this entry')).resolves.toBeUndefined();
        } else if (status === 'permanent') {
            await expect(companion.getByText("The source refused this entry's details. Details below say why.")).resolves.toBeDefined();
            await expect(companion.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined();
            await act(async () => { await companion.press(await companion.getByRole('button', { name: 'Details' })); });
            await expect(companion.getByText('Code')).resolves.toBeDefined();
        } else {
            await act(async () => { await companion.press(await companion.getByRole('button', { name: 'Retry' })); });
            await expect(companion.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        }
        expect(openingReads).toBe(status === 'transient' ? 2 : 1);
    });

    it('continues linked Sessions in the companion and selects one beyond the first page', async () => {
        const shell = await mountShell({ activeSurface: true, linkedSessionCount: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1 });
        await openTheRow(shell);
        const companion = await mountEntrySessionCompanion(readMountedCompanionOpener(), { ownScope: true, paneHeader: true });
        await vi.waitFor(async () => {
            await expect(companion.getByRole('button', { name: 'Load more' })).resolves.toBeDefined();
        });
        currentHarness!.failNextLinkedSessionPage();
        await act(async () => { await companion.press(await companion.getByRole('button', { name: 'Load more' })); });
        await expect(companion.getByText('More linked Sessions could not be loaded.')).resolves.toBeDefined();
        await act(async () => { await companion.press(await companion.getByRole('button', { name: 'Retry' })); });
        await vi.waitFor(async () => expect((await companion.getAllByRole('button'))
            .some(button => button.name?.startsWith('Linked session:'))).toBe(true));
        const picker = (await companion.getAllByRole('button')).find(button => button.name?.startsWith('Linked session:'));
        if (picker === undefined) throw new Error('Missing linked Session picker');
        await act(async () => { await companion.press(picker); });
        await act(async () => { await companion.press(await companion.getByRole('menuitemradio', { name: 'Linked Session 201' })); });
        await expect(companion.getByRole('button', { name: 'Linked session: Linked Session 201' })).resolves.toBeDefined();
        await expect(companion.queryByRole('button', { name: 'Load more' })).resolves.toBeUndefined();
    });

    it('shows the opening page’s selected entry’s linked Session in the companion', async () => {
        const shell = await mountShell({ activeSurface: true, linkedSessionCount: 1 });
        await openTheRow(shell);
        const subPath = lastPageLocation?.subPath ?? null;
        expect(subPath).not.toBeNull();
        await expect(shell.queryByRole('group', { name: 'Session session-linked-001' })).resolves.toBeUndefined();
        const companion = await mountEntrySessionCompanion(readMountedCompanionOpener());
        await vi.waitFor(async () => {
            await expect(companion.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        });
    });

    it('names the companion’s Session in its pane header, with Open session and Unlink beside it', async () => {
        const shell = await mountShell({ activeSurface: true, linkedSessionCount: 1 });
        await openTheRow(shell);
        const companion = await mountEntrySessionCompanion(readMountedCompanionOpener(), { paneHeader: true });
        await vi.waitFor(async () => {
            await expect(companion.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        });
        // The header the host draws carries the Session's name and its two quiet actions; the body is the Session.
        await expect(companion.getByRole('group', { name: 'Pane header' })).resolves.toBeDefined();
        await expect(companion.getByText('Linked session-linked-001')).resolves.toBeDefined();
        await expect(companion.getByRole('button', { name: 'Open session' })).resolves.toBeDefined();
        await expect(companion.getByRole('button', { name: 'Unlink' })).resolves.toBeDefined();
    });

    it('finds the opening page’s entry by itself, without the page’s list window', async () => {
        const shell = await mountShell({ activeSurface: true, linkedSessionCount: 1 });
        await openTheRow(shell);
        const subPath = lastPageLocation?.subPath ?? null;
        expect(subPath).not.toBeNull();
        const companion = await mountEntrySessionCompanion(readMountedCompanionOpener(), { ownScope: true });
        await vi.waitFor(async () => {
            await expect(companion.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
        });
    });

    it('shows an empty companion after unlinking the entry’s last Session', async () => {
        const shell = await mountShell({ activeSurface: true, linkedSessionCount: 1 });
        await openTheRow(shell);
        const companion = await mountEntrySessionCompanion(readMountedCompanionOpener(), { paneHeader: true });
        await vi.waitFor(async () => expect(await companion.getByRole('button', { name: 'Unlink' })).toBeDefined());
        await act(async () => { await companion.press(await companion.getByRole('button', { name: 'Unlink' })); });
        await vi.waitFor(async () => {
            await expect(companion.getByText('No Session is linked to this entry.')).resolves.toBeDefined();
        });
    });

    it.each([['no opener', undefined], ['no selection', { subPath: null }]] as const)('keeps the companion quiet with %s', async (_case, openedFrom) => {
        await mountShell({ activeSurface: true, linkedSessionCount: 1 });
        const companion = await mountEntrySessionCompanion(openedFrom);
        await expect(companion.getByText('Open an entry to follow its Session here.')).resolves.toBeDefined();
        await expect(companion.queryByRole('group', { name: 'Session session-linked-001' })).resolves.toBeUndefined();
    });

    it('lets an agent focus and peek a row without selecting its detail', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const publications: (PluginUiContextEnrichmentV1 | null)[] = [];
        const shell = await mountShell({ activeSurface: true, publishCurrentUiContext: (context) => {
            published = context;
            publications.push(context);
        } });
        await measureFillRegion(1440);
        const command = (published as PluginUiContextEnrichmentV1 | null)?.commands?.find((entry) => entry.title === 'Switch to Board');
        if (command?.command.kind !== 'executeAction') throw new Error('Expected the mounted action');
        const address = TriageMountedUiInputV1Schema.parse(command.command.input);
        const { createTriageMountedUiActionHandler } = await import('../actions/mountedUi.js');
        const invoke = async (kind: 'focusRow' | 'peekRow', options: { entryId?: string; expanded?: boolean } = {}) => await createTriageMountedUiActionHandler()(
            TriageMountedUiInputV1Schema.parse({ mountId: address.mountId, operation: { kind, entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: options.entryId ?? '17' },
                ...(options.expanded === undefined ? {} : { expanded: options.expanded }) } }),
            {
                plugin: { id: 'happier.triage', version: '0.0.0' },
                contribution: { id: 'ui/mounted-v1', qualifiedId: 'happier.triage/actions/ui/mounted-v1' },
                invocationSurface: 'agent', signal: new AbortController().signal,
                ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
            },
        );
        const beforeFocus = published;
        const publicationsBeforeFocus = publications.length;
        await act(async () => { expect(await invoke('focusRow')).toEqual({ status: 'applied' }); });
        expect(activeElementName()).toContain('Replace the duplicated normalizer');
        expect(queryDetailBodyNode()).toBeNull();
        // Focus is not an Action target or a route change. Publishing the same
        // context again retires/recreates the host's opaque command addresses.
        expect(published).toEqual(beforeFocus);
        expect(publications).toHaveLength(publicationsBeforeFocus);
        expect(published).toBe(beforeFocus);
        await act(async () => { expect(await invoke('focusRow', { entryId: 'missing' })).toEqual({ status: 'unavailable' }); });
        expect(activeElementName()).toContain('Replace the duplicated normalizer');
        await act(async () => { expect(await invoke('peekRow')).toEqual({ status: 'applied' }); });
        await act(async () => { expect(await invoke('peekRow')).toEqual({ status: 'applied' }); });
        await expect(shell.getByRole('button', { name: 'Open' })).resolves.toBeDefined();
        // The peek reaches the entry where it lives, as the detail header does, without opening the detail.
        await expect(shell.getByRole('button', { name: 'Open at the source' })).resolves.toBeDefined();
        expect(queryDetailBodyNode()).toBeNull();
        await act(async () => { expect(await invoke('peekRow', { expanded: false })).toEqual({ status: 'applied' }); });
        await expect(shell.queryByRole('button', { name: 'Open' })).resolves.toBeUndefined();
        await act(async () => { expect(await invoke('peekRow')).toEqual({ status: 'applied' }); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Open' })); });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(publications.length).toBeGreaterThan(publicationsBeforeFocus);
        expect(published).not.toBe(beforeFocus);
    });

    it.each([0, 1])('keeps source session and host Session destinations distinct through mounted Actions (%s linked)', async (linkedSessionCount) => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const shell = await mountShell({ activeSurface: true, sourceSessionTab: true, linkedSessionCount,
            publishCurrentUiContext: (context) => { published = context; } });
        await openTheRow(shell);
        const sourceCommand = (published as PluginUiContextEnrichmentV1 | null)?.commands?.find(
            (entry) => entry.title === 'Select Session history tab');
        if (sourceCommand?.command.kind !== 'executeAction') throw new Error('Missing source panel selection command');
        const address = TriageMountedUiInputV1Schema.parse(sourceCommand.command.input);
        const { createTriageMountedUiActionHandler } = await import('../actions/mountedUi.js');
        const invoke = async (operation: typeof address.operation) => await createTriageMountedUiActionHandler()(
            { mountId: address.mountId, operation }, {
                plugin: { id: 'happier.triage', version: '0.0.0' },
                contribution: { id: 'ui/mounted-v1', qualifiedId: 'happier.triage/actions/ui/mounted-v1' },
                invocationSurface: 'agent', signal: new AbortController().signal,
                ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
            });
        await act(async () => { expect(await invoke(address.operation)).toEqual({ status: 'applied' }); });
        await expect(shell.getByRole('tab', { name: 'Session history', state: { selected: true } })).resolves.toBeDefined();
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('tab', { name: 'Files' })); });
        await expect(shell.getByRole('tab', { name: 'Files', state: { selected: true } })).resolves.toBeDefined();
        if (linkedSessionCount > 0) {
            await act(async () => { expect(await invoke({ kind: 'selectDetailTab', tab: 'session' })).toEqual({ status: 'applied' }); });
            await expect(shell.getByRole('group', { name: 'Session session-linked-001' })).resolves.toBeDefined();
            await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        } else {
            expect(await invoke({ kind: 'selectDetailTab', tab: 'session' })).toEqual({ status: 'unavailable' });
        }
        await act(async () => { expect(await invoke({ kind: 'closeDetail' })).toEqual({ status: 'applied' }); });
        if (address.operation.kind !== 'selectDetailTab') throw new Error('Expected a source tab selection');
        const tab = address.operation.tab;
        await act(async () => { expect(await invoke({ kind: 'openDetail', entryRef: {
            source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17',
        }, tab })).toEqual({ status: 'applied' }); });
        await expect(shell.getByRole('tab', { name: 'Session history', state: { selected: true } })).resolves.toBeDefined();
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
    });

    it('lets an agent open an entry on Checks and keeps UI tab presses on the same owner', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const shell = await mountShell({ activeSurface: true, tabbedDetail: true, publishCurrentUiContext: (context) => { published = context; } });
        const command = (published as PluginUiContextEnrichmentV1 | null)?.commands?.find((entry) => entry.title === 'Switch to Board');
        expect(command).toBeDefined();
        if (command?.command.kind !== 'executeAction') throw new Error('Expected the mounted action');
        const { createTriageMountedUiActionHandler } = await import('../actions/mountedUi.js');
        const address = TriageMountedUiInputV1Schema.parse(command.command.input);
        await act(async () => {
            expect(await createTriageMountedUiActionHandler()({ mountId: address.mountId, operation: {
                kind: 'openDetail', entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' }, tab: 'checks',
            } }, {
                plugin: { id: 'happier.triage', version: '0.0.0' },
                contribution: { id: 'ui/mounted-v1', qualifiedId: 'happier.triage/actions/ui/mounted-v1' },
                invocationSurface: 'agent', signal: new AbortController().signal,
                ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
            })).toEqual({ status: 'applied' });
        });
        expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Checks');
        await act(async () => { await shell.press(await shell.getByRole('tab', { name: 'Activity' })); });
        expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Activity');
        await expect(shell.getByRole('tab', { name: 'Activity', state: { selected: true } })).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('tab', { name: 'Checks' })); });
        await expect(shell.getByRole('tab', { name: 'Checks', state: { selected: true } })).resolves.toBeDefined();
    });

    it('retries a detail-read failure without closing the selected entry', async () => {
        const shell = await mountShell();
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        harness.setDetailReadsUnavailable(true);

        await openTheRow(shell);

        await expect(shell.getByText('These details could not be read')).resolves.toBeDefined();
        await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' }))
            .resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        await expect(shell.getByText(DETAIL_READ_FAILURE_DETAIL)).resolves.toBeDefined();
        harness.setDetailReadsUnavailable(false);
        await act(async () => {
            pressDetailButton('Retry');
        });
        for (let settle = 0; settle < 4; settle += 1) {
            await act(async () => { await Promise.resolve(); });
        }

        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        await expect(shell.queryByText('These details could not be read')).resolves.toBeUndefined();
    });

    it('restores the settled list and announces a host-rejected selection', async () => {
        const shell = await mountShell({
            replacePageLocation: async () => { throw new Error('host rejected replacement'); },
        });

        await openTheRow(shell);

        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer' }))
            .resolves.toBeDefined();
        await expect(shell.getByText('This page could not be updated')).resolves.toBeDefined();
    });

    it.each([false, true])('adopts only the newest host-canonical location when an earlier acknowledgement is delayed (successor refused: %s)', async (refuseSuccessor) => {
        let settleFirst!: (subPath: string) => void;
        const first = new Promise<string>((resolve) => { settleFirst = resolve; });
        let calls = 0;
        const canonicalQuery = 'x';
        const longEntryRef = TriageEntryRefV1Schema.parse({
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: LONG_SCOPE,
            entryId: LONG_ENTRY_ID,
        });
        const canonicalSecond = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            query: canonicalQuery,
            selection: longEntryRef,
        });
        const shell = await mountShell({
            replacePageLocation: async () => {
                calls += 1;
                if (calls === 1) return await first;
                if (refuseSuccessor) throw new Error('host rejected successor');
                return canonicalSecond;
            },
        });
        await measureFillRegion(900);

        await openTheRow(shell);
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
        });
        await act(async () => { await Promise.resolve(); });
        await expect(shell.getByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();

        // The host publishes A before acknowledging its in-flight replacement.
        // That is this queue's own older write, not an external Back step.
        await act(async () => {
            await shell.updatePageLocation(buildTriageRouteSubPathV1({
                ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                selection: {
                    source: SOURCE,
                    kindId: 'pull-request',
                    collisionScope: 'example/repository',
                    entryId: '17',
                },
            }));
        });
        await expect(shell.getByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();

        // A's returned location is deliberately stale and canonicalized. It is
        // now the host's temporary base for B, but it must never repaint A over
        // the newer optimistic B selection.
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), textScale: 1.25 }); });
        await expect(shell.getByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();
        await act(async () => {
            settleFirst(buildTriageRouteSubPathV1({
                ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                query: 'stale',
                selection: {
                    source: SOURCE,
                    kindId: 'pull-request',
                    collisionScope: 'example/repository',
                    entryId: '17',
                },
            }));
            for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
        });
        expect(calls).toBe(2);

        if (refuseSuccessor) {
            // A became the rollback base without repainting over B. Only B's
            // later refusal makes that base visible, including its host lens.
            await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
            expect((await shell.getByRole('textbox')).value).toBe('stale');
            await expect(shell.getByText('This page could not be updated')).resolves.toBeDefined();
            return;
        }
        await expect(shell.getByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();
        expect((await shell.getByRole('textbox')).value).toBe(canonicalQuery);
        await expect(shell.queryByText('This page could not be updated')).resolves.toBeUndefined();
    });

    it('adopts a genuine external Back while an older route write and its successor are outstanding', async () => {
        let settleFirst!: (subPath: string) => void;
        const first = new Promise<string>((resolve) => { settleFirst = resolve; });
        let firstPath = '';
        let calls = 0;
        let rejectNext = false;
        const shell = await mountShell({
            replacePageLocation: async ({ subPath }) => {
                calls += 1;
                if (calls !== 1) {
                    if (rejectNext) throw new Error('host rejected new selection');
                    await shell.updatePageLocation(subPath);
                    return subPath;
                }
                firstPath = subPath;
                return await first;
            },
        });
        await measureFillRegion(900);
        await openTheRow(shell);
        await act(async () => { await shell.updatePageLocation(firstPath); });
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
        });
        await expect(shell.getByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();

        // Back from the published A to the original list is neither the issued
        // A nor the pending B, even though both writes are still outstanding.
        await act(async () => { await shell.updatePageLocation(''); });
        await expect(shell.queryByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeUndefined();
        await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        expect((await shell.getByRole('textbox')).value).toBe('');
        await act(async () => {
            settleFirst(firstPath);
            for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
        });
        await expect(shell.queryByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeUndefined();
        expect((await shell.getByRole('textbox')).value).toBe('');
        expect(calls).toBe(1);
        rejectNext = true;
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
        });
        // The old acknowledgement cannot replace Back's rollback base either.
        await expect(shell.getByText('This page could not be updated')).resolves.toBeDefined();
        await expect(shell.queryByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeUndefined();
        await expect(shell.queryByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeUndefined();
        await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
    });

    it('pages linked Sessions through the same mounted detail controller as the UI and retries its failed page', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const shell = await mountShell({ linkedSessionCount: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1, activeSurface: true,
            publishCurrentUiContext: (context) => { published = context; } });
        await openTheRow(shell);
        const command = (published as PluginUiContextEnrichmentV1 | null)?.commands?.find((entry) => entry.command.kind === 'executeAction'
            && JSON.stringify(entry.command.input).includes('linkedSessions') && JSON.stringify(entry.command.input).includes('loadMore'));
        expect(command).toBeDefined();
        if (command?.command.kind !== 'executeAction') throw new Error('Missing linked-session paging command');
        const input = TriageMountedUiInputV1Schema.parse(command.command.input);
        const { createTriageMountedUiActionHandler } = await import('../actions/mountedUi.js');
        const invoke = () => createTriageMountedUiActionHandler()(input, {
            plugin: { id: 'happier.triage', version: '0.0.0' },
            contribution: { id: 'ui/mounted-v1', qualifiedId: 'happier.triage/actions/ui/mounted-v1' },
            invocationSurface: 'agent', signal: new AbortController().signal,
            ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
        });
        currentHarness!.failNextLinkedSessionPage();
        await act(async () => { expect(await invoke()).toEqual({ status: 'applied' }); });
        await expect(shell.getByText('More linked Sessions could not be loaded.')).resolves.toBeDefined();
        await act(async () => { expect(await invoke()).toEqual({ status: 'applied' }); });
        await expect(shell.getByRole('button', { name: 'Linked Session 201' })).resolves.toBeDefined();
        const linkedNames = async (page: PluginUiTestkit) => (await page.getAllByRole('button'))
            .map((button) => button.name).filter((name) => name === 'Linked Session 201' || name?.startsWith('Linked session-linked-'));
        const agentRows = await linkedNames(shell);
        expect(agentRows).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1);
        expect(await invoke()).toEqual({ status: 'unavailable' });
        await act(async () => { await shell.dispose(); });
        expect(await invoke()).toEqual({ status: 'unavailable' });
        const ui = await mountShell({ linkedSessionCount: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1, activeSurface: true });
        await openTheRow(ui);
        await act(async () => { pressDetailButton('Load more'); });
        await expect(ui.getByRole('button', { name: 'Linked Session 201' })).resolves.toBeDefined();
        expect(await linkedNames(ui)).toEqual(agentRows);
        // Two full 201-row mounts plus the failed-page retry exceed the single-mount default.
    }, 15_000);

    it('loads another linked-Session page without dropping or duplicating earlier rows, and retries a failed page', async () => {
        // UI paging uses the mounted Action owner, which is bound only while the host page is active.
        const shell = await mountShell({ linkedSessionCount: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1, activeSurface: true });
        await openTheRow(shell);

        const initialLinkedSessionNames = (await shell.getAllByRole('button'))
            .map((button) => button.name)
            .filter((name) => name?.startsWith('Linked session-linked-'));
        expect(initialLinkedSessionNames).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1);
        const firstLinkedSessionName = initialLinkedSessionNames[0];
        if (firstLinkedSessionName === undefined) throw new Error('The first linked Session page was empty.');
        const firstLinkedSessionNode = Array.from(document.querySelectorAll('*')).find(
            (candidate) => candidate.textContent === firstLinkedSessionName
                && !Array.from(candidate.children).some((child) => child.textContent === firstLinkedSessionName),
        );
        if (firstLinkedSessionNode === undefined) throw new Error('The first linked Session row was not mounted.');
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        harness.failNextLinkedSessionPage();

        await act(async () => {
            pressDetailButton('Load more');
        });
        await expect(shell.getByText('More linked Sessions could not be loaded.')).resolves.toBeDefined();
        await expect(shell.queryByText('Linked Session 201')).resolves.toBeUndefined();

        await act(async () => {
            pressDetailButton('Retry');
        });

        await expect(shell.getByRole('button', { name: 'Linked Session 201' })).resolves.toBeDefined();
        await expect(shell.getByRole('button', { name: firstLinkedSessionName })).resolves.toBeDefined();
        const retainedFirstLinkedSessionNode = Array.from(document.querySelectorAll('*')).find(
            (candidate) => candidate.textContent === firstLinkedSessionName
                && !Array.from(candidate.children).some((child) => child.textContent === firstLinkedSessionName),
        );
        expect(retainedFirstLinkedSessionNode).toBe(firstLinkedSessionNode);
        const loadedLinkedSessionNames = (await shell.getAllByRole('button'))
            .map((button) => button.name)
            .filter((name) => name === 'Linked Session 201' || name?.startsWith('Linked session-linked-'));
        expect(loadedLinkedSessionNames).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1);
        expect(new Set(loadedLinkedSessionNames).size)
            .toBe(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1);
        expect(queryDetailButton('Load more')).toBeUndefined();
        expect(queryDetailButton('Retry')).toBeUndefined();
    });

    it('settles a non-advancing linked-Session cursor while retaining the admitted page', async () => {
        const shell = await mountShell({ linkedSessionCount: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1, activeSurface: true });
        await openTheRow(shell);
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        harness.repeatNextLinkedSessionCursor();

        await act(async () => {
            pressDetailButton('Load more');
        });

        // The page itself was admitted; only its non-advancing continuation is
        // refused. Rows from both pages remain while Retry can ask the same
        // Account boundary again after it recovers.
        await expect(shell.getByRole('button', { name: 'Linked Session 201' })).resolves.toBeDefined();
        await expect(shell.getByText('More linked Sessions could not be loaded.')).resolves.toBeDefined();

        await act(async () => {
            pressDetailButton('Retry');
        });
        await expect(shell.queryByText('More linked Sessions could not be loaded.')).resolves.toBeUndefined();
        expect(queryDetailButton('Load more')).toBeUndefined();
    });

    it('mounts the admitted source detail contribution', async () => {
        const shell = await mountShell();

        await openTheRow(shell);

        // The child rendered. Reaching it required the admitted handle from the
        // mount's own contribution snapshot AND a launch input the published
        // detail schema accepts; the host's projection refuses either way.
        await expect(shell.getByText(DETAIL_BODY_TEXT))
            .resolves.toEqual({ content: DETAIL_BODY_TEXT });
        // And not the other admitted source's, which is sorted ahead of it.
        await expect(shell.queryByText(OTHER_DETAIL_BODY_TEXT)).resolves.toBeUndefined();
    });

    it('keeps the linked-Session pages the reader loaded when the same entry rereads after a real refresh', async () => {
        const shell = await mountShell({ linkedSessionCount: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1, activeSurface: true });
        await openTheRow(shell);
        await act(async () => {
            pressDetailButton('Load more');
        });
        await expect(shell.getByRole('button', { name: 'Linked Session 201' })).resolves.toBeDefined();
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');

        harness.publishNewerObservation();
        await act(async () => {
            await refreshTriageListWindow('manual', shell.context.hostApi, harness.ephemeralSharedScope);
        });
        for (let turn = 0; turn < 4; turn += 1) await act(async () => { await Promise.resolve(); });

        // The entry was re-read, so its first page is current again; the page the reader loaded after it is
        // still theirs, and still continues where it left off.
        await expect(shell.getByRole('button', { name: 'Linked Session 201' })).resolves.toBeDefined();
        expect(queryDetailButton('Load more')).toBeUndefined();
    });

    it('keeps the ready source detail mounted while the same entry rereads', async () => {
        const shell = await mountShell();
        await openTheRow(shell);
        const mountedBody = detailBodyNode();
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        const releaseDetailRead = harness.blockNextDetailRead();
        harness.publishNewerObservation();

        await act(async () => {
            await refreshTriageListWindow('manual', shell.context.hostApi, harness.ephemeralSharedScope);
        });
        await act(async () => { await Promise.resolve(); });

        // A background reread may update the mounted input when it settles, but
        // it must not replace useful detail with a loading screen in between.
        const bodyWhilePending = queryDetailBodyNode();
        const loadingWhilePending = document.body.textContent?.includes('Reading this pull request') === true;

        releaseDetailRead();
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });
        expect(bodyWhilePending).toBe(mountedBody);
        expect(loadingWhilePending).toBe(false);
        expect(detailBodyNode()).toBe(mountedBody);
    });

    it('replaces the ready source detail while a different entry is being read', async () => {
        const shell = await mountShell();
        await measureFillRegion(900);
        await openTheRow(shell);
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        const releaseDetailRead = harness.blockNextDetailRead(LONG_ENTRY_ID);

        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
        });
        await act(async () => { await Promise.resolve(); });

        // Ready detail is useful only for the exact entry and source instance
        // that produced it. Retaining it here would show the old provider body
        // beneath the newly selected entry's aggregate header.
        await expect(shell.getByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();
        expect(queryDetailBodyNode()).toBeNull();
        expect(document.body.textContent).toContain('Reading this pull request from Example forge');

        releaseDetailRead();
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });
    });

    it('draws the tab row the entry kind declares while its first read settles (F10)', async () => {
        const shell = await mountShell({ tabbedDetail: true });
        await measureFillRegion(900);
        await openTheRow(shell);
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        const tabNames = () => Array.from(document.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent?.trim() ?? '');
        const settledTabs = tabNames();
        expect(settledTabs).toContain('Files');
        const releaseDetailRead = harness.blockNextDetailRead(LONG_ENTRY_ID);
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
        });
        await act(async () => { await Promise.resolve(); });
        // The kind already says which tabs it has: the row stands from first paint over the reading lines, so the
        // story never moves under a row inserted when the read lands.
        expect(queryDetailBodyNode()).toBeNull();
        expect(document.body.textContent).toContain('Reading this pull request from Example forge');
        expect(tabNames()).toEqual(settledTabs);
        await expect(shell.getByRole('tab', { name: 'Overview', state: { selected: true } })).resolves.toBeDefined();
        releaseDetailRead();
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });
        await vi.waitFor(() => expect(queryDetailBodyNode()).not.toBeNull());
        expect(tabNames()).toEqual(settledTabs);
        await expect(shell.getByRole('tab', { name: 'Overview', state: { selected: true } })).resolves.toBeDefined();
    });

    it('updates the host detail identity after a source mutation', async () => {
        const shell = await mountShell({ hostedDetail: true });
        await openTheRow(shell);
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');

        harness.publishNewerObservation();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Complete source mutation' }));
        });
        await expect(shell.getByRole('heading', {
            name: 'Replace the duplicated normalizer after mutation',
        })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Close' })).resolves.toBeUndefined();
    });

    it('never renders A post-mutation state under deferred B and retires it before A is revisited', async () => {
        const shell = await mountShell({ hostedDetail: true });
        await openTheRow(shell);
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');

        harness.publishNewerObservation();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Complete source mutation' }));
        });
        await expect(shell.getByRole('heading', {
            name: 'Replace the duplicated normalizer after mutation',
        })).resolves.toBeDefined();

        const releaseB = harness.blockNextDetailRead(LONG_ENTRY_ID);
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
        });
        await expect(shell.getByRole('heading', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();
        await expect(shell.queryByRole('heading', { name: 'Replace the duplicated normalizer after mutation' }))
            .resolves.toBeUndefined();
        await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer after mutation' }))
            .resolves.toBeDefined();
        await expect(shell.getByRole('progressbar', { name: 'Reading this pull request from Example forge' })).resolves.toBeDefined();
        releaseB();
        await act(async () => { await Promise.resolve(); });

        const releaseA = harness.blockNextDetailRead('17');
        // The provider has returned to its original facts. Open the current retained
        // row; the fresh selection's exact read must publish the restored facts.
        harness.restoreSourceEntry();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Replace the duplicated normalizer after mutation' }));
        });
        await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' }))
            .resolves.toBeDefined();
        await expect(shell.queryByText('Replace the duplicated normalizer after mutation'))
            .resolves.toBeUndefined();
        await expect(shell.getByRole('progressbar', { name: 'Reading this pull request from Example forge' })).resolves.toBeDefined();
        releaseA();
        await act(async () => { await Promise.resolve(); });

        // A completion that started in the first A lifetime cannot become
        // current again merely because the reader later returns to the same
        // entry/source identity. The lifecycle generation, not only key
        // equality, makes this late answer inert.
        const releaseStaleA = harness.blockNextReobservation('17');
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Complete source mutation' }));
            await Promise.resolve();
        });
        harness.restoreSourceEntry();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
            await shell.press(await shell.getByRole('button', { name: 'Replace the duplicated normalizer' }));
        });
        releaseStaleA();
        await act(async () => {
            for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
        });
        await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' }))
            .resolves.toBeDefined();
        await expect(shell.queryByText('Replace the duplicated normalizer after mutation'))
            .resolves.toBeUndefined();
    });

    it('retires post-mutation state when the same local entry belongs to a different source', async () => {
        const shell = await mountShell({ otherSourceEntry: true, hostedDetail: true });
        await openTheRow(shell);
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');

        harness.publishNewerObservation();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Complete source mutation' }));
        });
        const releaseOther = harness.blockNextDetailRead('17');
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Another source matching entry' }));
        });

        await expect(shell.getByRole('heading', { name: 'Another source matching entry' }))
            .resolves.toBeDefined();
        // A's updated list row remains valid; its detail heading and body must retire.
        await expect(shell.getByRole('button', { name: 'Replace the duplicated normalizer after mutation' }))
            .resolves.toBeDefined();
        await expect(shell.queryByRole('heading', { name: 'Replace the duplicated normalizer after mutation' }))
            .resolves.toBeUndefined();
        expect(queryDetailBodyNode()).toBeNull();
        await expect(shell.getByRole('progressbar', { name: 'Reading this pull request from Another source' })).resolves.toBeDefined();
        releaseOther();
    });

    it('discloses the READY180 Sentry exact-read request through shared failure details', async () => {
        const entryRef = { source: SOURCE, kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId: '4' };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        const failure = { class: 'transient' as const, code: 'sentry-upstream-unavailable',
            requestId: '25bc3cf6-b2b6-49b3-a01e-2b6927276834' };
        const shell = await mountShell({ subPath, securityAlert: true, activeSurface: true,
            deferLinkedEntry: true, exactReadFailure: failure });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        await expect(shell.getByText(failure.code)).resolves.toBeDefined();
        await expect(shell.getByText('Request ID')).resolves.toBeDefined();
        await expect(shell.getByText(failure.requestId)).resolves.toBeDefined();
        expect(currentHarness?.exactReads).toHaveLength(1);
    });

    it.each([
        [404, 'github_not_found', false],
        [410, 'github_gone', true],
    ] as const)('settles restored alert HTTP %s through one exact read (%s; unresumable: %s)', async (_status, code, partialScan) => {
        const entryId = '4';
        const entryRef = { source: SOURCE, kindId: 'dependabot-alert', collisionScope: 'example/repository', entryId };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        const requestId = 'A89C:E6813:2EE25D2:4481C49:6AEB94CC';
        // The native GitHub get reports HTTP404/410 as unresolved, preserving
        // its bounded provider detail rather than asserting source absence.
        const detail = `GitHub request ID: ${requestId}`;
        const shell = await mountShell({ subPath, securityAlert: true, activeSurface: true,
            ...(partialScan ? { partialScan: true } : { deferLinkedEntry: true }),
            exactReadFailure: { class: 'unknown', code, detail } });
        expect(readTriageListWindowSnapshot(shell.context.hostApi, currentHarness!.ephemeralSharedScope).loadMore?.kind)
            .toBe(partialScan ? 'unresumable' : 'available');
        await vi.waitFor(() => { expect(currentHarness?.getEntryIds).toEqual([entryId]); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        await expect(shell.getByText(code)).resolves.toBeDefined();
        await expect(shell.getByText(detail)).resolves.toBeDefined();
        await expect(shell.queryByText('No connection to open this through')).resolves.toBeUndefined();
        await expect(shell.queryByText('These details are not loaded')).resolves.toBeUndefined();
        expect(currentHarness?.exactReads).toHaveLength(1);
        // Direct open overlaps one read-detail-v1 with the exact read; 404/410 triggers no second read (82d82a59090).
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
        expect(currentHarness?.continuedScanPages).toEqual([]);
        expect(lastPageLocation?.subPath ?? subPath).toEqual(subPath);
        // A context publication cannot retire the route or repeat the settled read.
        await act(async () => { await shell.updateSurface(surfaceContext({ securityAlert: true })); });
        expect(currentHarness?.getEntryIds).toEqual([entryId]);
        expect(lastPageLocation?.subPath ?? subPath).toEqual(subPath);
        await expect(shell.getByText(detail)).resolves.toBeDefined();
    });

    it.each(['4', '1'])('retains a host-parsed restored alert %s after closing a previous detail', async (entryId) => {
        // The live AppShell decodes the host segment before publishing subPath.
        // Exercise that boundary rather than feeding the plugin its own builder output.
        const route = matchWorkspaceRoutePatterns(['plugins/[pluginId]/[localId]/[...subPath]'],
            `/plugins/happier.triage/triage/e,${SOURCE.pluginId},${SOURCE.localId},dependabot-alert,github%3A1424792902,${entryId}`);
        const subPath = route?.params.subPath;
        if (subPath === undefined) throw new Error('The host did not match the restored entry route');
        expect(subPath).toContain('github:1424792902');
        const code = 'github_gone';
        const detail = 'GitHub request ID: restored-route-request';
        const requestedLocations: string[] = [];
        const shell = await mountShell({ subPath, securityAlert: true, activeSurface: true, partialScan: true,
            onPageLocationRequest: location => { requestedLocations.push(location); },
            exactReadFailure: { class: 'unknown', code, detail } });
        await expect(shell.getByRole('button', { name: 'Details' })).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' })); });
        await act(async () => { await shell.updatePageLocation(''); });
        requestedLocations.length = 0;
        await act(async () => { await shell.updatePageLocation(subPath); });
        // The reopened route draws its reading frame first (its tab row publishes through the host), then the exact
        // read's settled failure replaces it.
        await vi.waitFor(async () => { await expect(shell.getByRole('button', { name: 'Details' })).resolves.toBeDefined(); });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        await expect(shell.getByText(code)).resolves.toBeDefined();
        await expect(shell.getByText(detail)).resolves.toBeDefined();
        expect(requestedLocations).not.toContain('');
        expect(currentHarness?.continuedScanPages).toEqual([]);
    });

    it('keeps a warm restored alert pending until its exact read settles and preserves it on Refresh', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const requestedLocations: string[] = [];
        const alertPath = (entryId: string) => `e,${SOURCE.pluginId},${SOURCE.localId},dependabot-alert,example%2Frepository,${entryId}`;
        const shell = await mountShell({ subPath: alertPath('4'), securityAlert: true, activeSurface: true,
            partialScan: true, publishCurrentUiContext: context => { published = context; },
            onPageLocationRequest: location => { requestedLocations.push(location); } });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' })); });
        await act(async () => { await shell.updatePageLocation(''); });
        requestedLocations.length = 0;
        const release = currentHarness!.blockNextReobservation('1');
        await act(async () => { await shell.updatePageLocation(alertPath('1')); });
        await expect(shell.queryByText('This entry is outside the current filter')).resolves.toBeUndefined();
        expect(document.body.textContent).toContain('Reading this dependabot alert from Example forge');
        await expect(shell.getByRole('heading', { name: 'Dependabot alert' })).resolves.toBeDefined();
        await act(async () => { await refreshMountedShell(shell, published); });
        expect(requestedLocations).not.toContain('');
        await act(async () => { release(); });
        await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        expect(currentHarness?.continuedScanPages).toEqual([]);
    });

    it('keeps a restored alert selected after an exact transport failure and Refresh retries that entry', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const refused = new Set([TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1]);
        const subPath = `e,${SOURCE.pluginId},${SOURCE.localId},dependabot-alert,example%2Frepository,1`;
        const shell = await mountShell({ subPath, securityAlert: true, activeSurface: true, partialScan: true,
            hostedDetail: true, refusedHostReads: refused, publishCurrentUiContext: context => { published = context; } });
        await expect(shell.queryByText('This entry is outside the current filter')).resolves.toBeUndefined();
        await expect(shell.getByRole('heading', { name: 'Dependabot alert' })).resolves.toBeDefined();
        const detail = document.querySelector<HTMLElement>('[role="group"][aria-label="Details pane"]');
        await vi.waitFor(() => expect(detail?.textContent).toContain('These details could not be read'));
        expect(detail?.textContent).toContain('Example forge');
        expect(detail?.textContent?.split('These details could not be read')).toHaveLength(2);
        await expect(shell.getByRole('button', { name: 'Retry' })).resolves.toBeDefined();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        await expect(shell.getByText('unavailable plugin_mounted_caller_unavailable')).resolves.toBeDefined();
        refused.clear();
        // The entry retry must not depend on a list refresh supplying a new row.
        refused.add(TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1);
        await act(async () => { await refreshMountedShell(shell, published); });
        await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        await expect(shell.queryByText('These details could not be read')).resolves.toBeUndefined();
        expect(lastPageLocation?.subPath ?? subPath).not.toBe('');
    });

    it('keeps an unobservable routed entry and its valid source facet', async () => {
        const filters = { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, sources: [{ source: SOURCE }] };
        const subPath = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            filters,
            selection: { source: { pluginId: 'qa.unconfigured', localId: 'source' },
                kindId: 'change', collisionScope: 'qa/absent', entryId: 'ghost' },
        });
        const hostTarget = { ready: false, pending: true, executionReady: false };
        const shell = await mountShell({ subPath, hostTarget, activeSurface: true, automaticDemandOnly: true, hostedDetail: true });
        // Missing admission is still pending, not a settled noActiveInstance.
        expect(lastPageLocation).toBeNull();
        expect(currentHarness?.getEntryIds).toEqual([]);
        hostTarget.ready = true;
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: false }); });
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), requesterExecutionReady: true }); });
        await expect(shell.getByText('These details are not loaded')).resolves.toBeDefined();
        await expect(shell.getByRole('group', { name: 'Details pane' })).resolves.toBeDefined();
        expect(lastPageLocation).toBeNull();
        expect(currentHarness?.getEntryIds).toEqual([]);
    });

    it('settles a routed entry whose configured source is unavailable on this machine once', async () => {
        // Live READY240: a source that is configured but not installed on the
        // selected Machine looped the route settlement to "Maximum update depth".
        const consoleError = vi.spyOn(console, 'error');
        try {
            const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' } });
            const shell = await mountShell({ subPath, activeSurface: true, unavailableSourceCode: 'plugin_disabled', explicitOpen: true });
            await expect(shell.getByText('These details are not loaded')).resolves.toBeDefined();
            expect(lastPageLocation).toBeNull();
            expect(consoleError.mock.calls.map(call => String(call[0])).filter(text => text.includes('Maximum update depth')))
                .toEqual([]);
            expect(currentHarness?.exactReads).toEqual([]);
        } finally {
            consoleError.mockRestore();
        }
    });

    it('waits for initial source answers before qualifying a restored link through an unobserved connection', async () => {
        let release!: () => void;
        const secondInitialScan = new Promise<void>(resolve => { release = resolve; });
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' } });
        const shell = await mountShell({ subPath, activeSurface: true, automaticDemandOnly: true,
            secondInstance: true, firstInstanceObservesEntry: false, secondInitialScan });
        try {
            await act(async () => {
                await vi.waitFor(() => { expect(currentHarness?.initialScanInstanceIds).toContain(SECOND_INSTANCE); });
            });
            expect(currentHarness?.exactReads).toEqual([]);
        } finally {
            await act(async () => { release(); });
        }
        await expect.poll(() => currentHarness?.readDetailInstanceIds).toEqual([SECOND_INSTANCE]);
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(currentHarness?.exactReads.every(read => read.sourceInstanceId === SECOND_INSTANCE)).toBe(true);
    });

    it('keeps a readable route identity through a terminal exact-read failure', async () => {
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'github:1424792902', entryId: '54' } });
        let release!: () => void;
        const secondInitialScan = new Promise<void>(resolve => { release = resolve; });
        const shell = await mountShell({ subPath, activeSurface: true, hostedDetail: true, automaticDemandOnly: true,
            secondInstance: true, secondInitialScan, exactReadFailure: { class: 'transient', code: 'provider-busy' } });
        try {
            await expect(shell.getByRole('heading', { name: 'Pull request #54' })).resolves.toBeDefined();
            await expect(shell.getByText('Reading this pull request from Example forge')).resolves.toBeDefined();
        } finally {
            await act(async () => { release(); });
        }
        await expect(shell.getByText('These details could not be read')).resolves.toBeDefined();
        const detail = document.querySelector('[role="group"][aria-label="Details pane"]');
        expect(detail?.textContent).toContain('Pull request #54');
        expect(detail?.textContent).not.toMatch(/github:1424792902|Reading/);
        expect(detail?.textContent?.split('These details could not be read')).toHaveLength(2);
    });

    it('shows reading feedback on a cold deep link before selecting the entry', async () => {
        let release!: () => void;
        const secondInitialScan = new Promise<void>(resolve => { release = resolve; });
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' } });
        const shell = await mountShell({ subPath, activeSurface: true, automaticDemandOnly: true,
            secondInstance: true, firstInstanceObservesEntry: false, secondInitialScan });
        try {
            await act(async () => {
                await vi.waitFor(() => { expect(currentHarness?.initialScanInstanceIds).toContain(SECOND_INSTANCE); });
            });
            await expect(shell.getByText('Reading this pull request from Example forge')).resolves.toBeDefined();
            await expect(shell.queryByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeUndefined();
        } finally {
            await act(async () => { release(); });
        }
        await vi.waitFor(async () => {
            await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        });
        await expect(shell.queryByText('Reading this pull request from Example forge')).resolves.toBeUndefined();
    });

    it.each([
        { layout: 'the wide details pane', hostedDetail: true },
        { layout: 'the pushed phone page', hostedDetail: false },
    ])('draws a cold deep link\'s facts and tab row from its route before the entry is listed, in $layout (F10)', async ({ hostedDetail }) => {
        let release!: () => void;
        const secondInitialScan = new Promise<void>(resolve => { release = resolve; });
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' } });
        const shell = await mountShell({ subPath, activeSurface: true, automaticDemandOnly: true, tabbedDetail: true,
            hostedDetail, secondInstance: true, firstInstanceObservesEntry: false, secondInitialScan });
        const tabNames = () => Array.from(document.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent?.trim() ?? '');
        const facts = () => document.querySelector('[data-testid="triage-detail-facts"]');
        let readingTabs: string[] = [];
        try {
            await act(async () => {
                await vi.waitFor(() => { expect(currentHarness?.initialScanInstanceIds).toContain(SECOND_INSTANCE); });
            });
            await expect(shell.getByText('Reading this pull request from Example forge')).resolves.toBeDefined();
            // The route already names the entry's kind: its facts strip and tab row stand while the list still reads,
            // so neither is inserted above the story when the entry arrives.
            readingTabs = tabNames();
            expect(readingTabs).toContain('Files');
            expect(facts()).not.toBeNull();
        } finally {
            await act(async () => { release(); });
        }
        await vi.waitFor(async () => {
            await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        });
        expect(tabNames()).toEqual(readingTabs);
        expect(facts()).not.toBeNull();
    });

    it('keeps the wide routed detail region mounted through the first list pass', async () => {
        let release!: () => void;
        const secondInitialScan = new Promise<void>(resolve => { release = resolve; });
        const subPath = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
        });
        const shell = await mountShell({ subPath, activeSurface: true, automaticDemandOnly: true,
            secondInstance: true, firstInstanceObservesEntry: false, secondInitialScan });
        await measureFillRegion(1440);
        const findRegion = () => document.querySelector(`[data-testid="${TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1}"]`);
        let initialRegion: Element | null = null;
        try {
            initialRegion = findRegion();
            expect(initialRegion).not.toBeNull();
            expect(initialRegion?.textContent).toContain('Reading this pull request from Example forge');
            expect(initialRegion?.querySelector('[role="heading"]')?.textContent).toBe('Pull request #17');
        } finally {
            await act(async () => { release(); });
        }
        await vi.waitFor(async () => {
            await expect(shell.getByRole('heading', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        });
        expect(findRegion()).toBe(initialRegion);
        expect(lastPageLocation).toBeNull();
        expect(currentHarness?.readDetailInstanceIds).toEqual([SECOND_INSTANCE]);
    });

    it.each([
        { placement: 'beside', hostedDetail: true, scansAfterDetail: [INSTANCE], closeLabel: 'Close details' },
        { placement: 'pushed', hostedDetail: false, scansAfterDetail: [], closeLabel: 'PRs & Issues' },
    ])('defers the parent list scan while a cold direct detail loads, then populates a visible beside list once the detail arrives ($placement)', async ({ hostedDetail, scansAfterDetail, closeLabel }) => {
        const subPath = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
        });
        let releaseDetail!: () => void;
        const shell = await mountShell({ subPath, activeSurface: true, automaticDemandOnly: true,
            accountData: true, deferLinkedEntry: true, hostedDetail,
            onHarness: (harness) => { releaseDetail = harness.blockNextReobservation('17'); } });
        // While the cold direct detail is still in flight (detailRow === null), 0 competing list scans fire in either placement.
        await vi.waitFor(() => expect(currentHarness?.exactReads).toHaveLength(1));
        expect(currentHarness?.initialScanInstanceIds).toEqual([]);

        // Once the direct detail arrives, desktop `beside` immediately runs 1 clean list pass to populate the visible
        // side list (R5), while narrow `pushed` keeps list scans deferred until detail dismissal.
        await act(async () => { releaseDetail(); });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        const expectPopulatedList = () => expect(
            document.querySelector('[data-testid="triage-shell-list-region"]')?.textContent,
        ).toContain('Earlier change');
        if (hostedDetail) await vi.waitFor(expectPopulatedList);
        expect(currentHarness?.initialScanInstanceIds).toEqual(scansAfterDetail);
        expect(currentHarness?.exactReads).toHaveLength(1);

        await act(async () => { await shell.press(await shell.getByRole('button', { name: closeLabel })); });
        await vi.waitFor(expectPopulatedList);
        expect(currentHarness?.initialScanInstanceIds).toEqual([INSTANCE]);
    });

    it('links an existing Task from the issue Fix menu and can open and unlink it', async () => {
        const id = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const title = 'Review onboarding checklist';
        const taskRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id) };
        const taskKey = `todo.${id}`;
        const scope = { serverId: 'fixture-server', accountId: 'fixture-account' };
        let row: { version: number; value: unknown } = {
            version: 1, value: { id, title, state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, links: [] },
        };
        let attempts = 0;
        let unreachable = true;
        const port: AccountJsonKvCollectionPort = {
            async read(key) { return key === taskKey ? structuredClone(row) : { value: null, version: -1 }; },
            async list() { return [{ key: taskKey, ...structuredClone(row) }]; },
            async mutate(mutations) {
                const errors = mutations.filter(mutation => mutation.key !== taskKey || mutation.version !== row.version)
                    .map(mutation => ({ key: mutation.key, ...row }));
                if (errors.length > 0) return { success: false, errors };
                const mutation = mutations[0];
                row = { version: row.version + 1, value: mutation.value };
                return { success: true, results: [{ key: taskKey, version: row.version }] };
            },
        };
        const listeners = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
        const opens: PluginUiTestkitOpenSurfaceInput[] = [];
        const calls: string[] = [];
        const openNewSession = vi.fn();
        const shell = await mountShell({
            fixPullRequestState: 'unprojected', accountData: true,
            async watchAccountData(selection, listener) {
                if (selection.kind === 'internalTasks') listeners.add(listener);
                return { dispose() { listeners.delete(listener); } };
            },
            detailHost: {
                openNewSession,
                openSurface: request => { opens.push(request); },
                async executeAction({ action, input }) {
                    calls.push(typeof action === 'string' ? action : action.localId);
                    if (action !== 'tasks.internal.list' && action !== 'tasks.internal.read' && action !== 'tasks.internal.edit') return;
                    if (unreachable) throw new TypeError('Failed to fetch');
                    // A concurrent version change at the storage boundary refuses the first real edit.
                    if (action === 'tasks.internal.edit' && ++attempts === 1) row = { ...row, version: row.version + 1 };
                    const result = await executeInternalTaskAction({
                        actionId: action, input, scope, port, requireCurrent() {},
                        createId() { throw new Error('Linking must use an existing Task'); },
                    });
                    if (action === 'tasks.internal.edit' && result.status === 'applied') {
                        for (const listener of listeners) listener({ kind: 'internalTasks', accountId: scope.accountId,
                            tasks: [{ taskId: id, ownerAccountId: scope.accountId }] });
                    }
                    return result;
                },
            },
        });
        await openTheRow(shell);
        const linkLabel = 'Link to a Task…';
        const press = async (kit: PluginUiTestkit, role: 'button' | 'menuitem' | 'tab', name: string | RegExp) => {
            const target = await vi.waitFor(async () => {
                const match = (await kit.queryAllByRole(role)).find(candidate => candidate.state?.disabled !== true &&
                    (typeof name === 'string' ? candidate.name === name : name.test(candidate.name ?? '')));
                if (match === undefined) throw new Error(`No available ${role} named ${name}`);
                return match;
            });
            await act(async () => { await kit.press(target); });
        };
        const chooseTask = async () => {
            await press(shell, 'button', /fix options/i);
            await press(shell, 'menuitem', linkLabel);
            await press(shell, 'menuitem', new RegExp(`^${title}`));
        };
        // While the Tasks can't be read, the issue says so instead of "No Task to link".
        await press(shell, 'button', /fix options/i);
        await press(shell, 'menuitem', linkLabel);
        await expect(shell.getByText('Linked Tasks could not be read.')).resolves.toBeDefined();
        await expect(shell.queryByText('No Task to link')).resolves.toBeUndefined();
        unreachable = false;
        await press(shell, 'button', 'Retry: Task');
        await press(shell, 'menuitem', new RegExp(`^${title}`));
        await expect(shell.getByText(`${title} could not be linked. Try again.`)).resolves.toBeDefined();
        attempts = 0;
        await press(shell, 'tab', 'Activity');
        await chooseTask();
        await expect(shell.getByText(`${title} could not be linked. Try again.`)).resolves.toBeDefined();
        await chooseTask();
        await press(shell, 'button', title);
        expect(opens).toHaveLength(1);
        expect(opens[0].view).toEqual(TRIAGE_TASK_DETAIL_DESTINATION_V1);
        expect(parseTriageRouteSubPathV1(opens[0].subPath).selection).toEqual(taskRef);
        const task = await mountShell({
            subPath: opens[0].subPath, accountData: true, sharedTask: true, sharedTaskAccess: 'owner',
            noScannedEntries: true, automaticDemandOnly: true,
        });
        await expect(task.getByRole('heading', { name: title })).resolves.toBeDefined();
        await press(task, 'button', /options$/i);
        await expect(task.getByRole('menuitem', { name: 'Add instructions…' })).resolves.toBeDefined();
        await expect(task.queryByRole('menuitem', { name: linkLabel })).resolves.toBeUndefined();
        await task.dispose();
        mounted.splice(mounted.indexOf(task), 1);

        await press(shell, 'button', `Unlink ${title}`);
        await vi.waitFor(() => expect(document.querySelector('[data-testid="triage-story-linked-tasks"]')).toBeNull());
        expect(attempts).toBe(3);
        expect(row.value).toMatchObject({ links: [] });
        expect(calls.filter(action => ['session.message.send', 'session.spawn_new', 'sessions/link-entry-v1',
            'tasks.internal.create', 'tasks/open-create-v1'].includes(action))).toEqual([]);
        expect(openNewSession).not.toHaveBeenCalled();

        const pr = await mountShell({ tabbedDetail: true });
        await openTheRow(pr);
        await press(pr, 'button', /options$/i);
        await expect(pr.getByRole('menuitem', { name: 'Add instructions…' })).resolves.toBeDefined();
        await expect(pr.queryByRole('menuitem', { name: linkLabel })).resolves.toBeUndefined();
    }, 60_000);

    it.each([
        { linkReadable: true, state: 'active' },
        { linkReadable: false, state: 'active' },
        { linkReadable: false, state: 'unknown' },
        { linkReadable: true, state: 'loading' },
        { linkReadable: true, state: 'archived' },
    ] as const)('after a field takes the issue Task it shows the Fix or Session for $state', async ({ linkReadable, state }) => {
        const scope = { serverId: 'fixture-server', accountId: 'fixture-account' };
        const taskId = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const sessionId = 'session-linked-001';
        const about = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const unstarted = createTodoItemV1({ id: taskId, title: 'Fix the normalizer', about }, 1);
        let row = { key: `todo.${taskId}`, version: 1, value: unstarted };
        const port: AccountJsonKvCollectionPort = {
            async read(key) { return key === row.key ? structuredClone(row) : { value: null, version: -1 }; },
            async list() { return [structuredClone(row)]; },
            async mutate() { throw new Error('The open issue only reads the Task'); },
        };
        const listeners = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
        let finishRead: (value: null) => void = () => {};
        const loading = new Promise<null>(resolve => { finishRead = resolve; });
        const openNewSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>();
        const shell = await mountShell({
            ...(state === 'archived' ? { archivedSessionId: sessionId } : {}),
            ...(state === 'loading' ? { readSession: () => loading } : {}),
            ...(state === 'unknown' ? { readSession: () => null } : {}),
            fixPullRequestState: 'unprojected', accountData: true, unassigned: true, sessionTitle: 'Fix from the message field',
            async watchAccountData(selection, listener) {
                if (selection.kind === 'internalTasks') listeners.add(listener);
                return { dispose() { listeners.delete(listener); } };
            },
            detailHost: {
                openNewSession,
                async executeAction({ action, input }) {
                    if (action !== 'tasks.internal.list') return;
                    return executeInternalTaskAction({ actionId: action, input, port, scope, requireCurrent() {},
                        createId() { throw new Error('The open issue does not create a Task'); } });
                },
            },
        });
        await openTheRow(shell);
        await expect(shell.getByRole('button', { name: 'Start a Session' })).resolves.toBeDefined();
        const harness = currentHarness!;
        const detailReads = () => harness.readDetailInputs.filter(input => input.entryRef.entryId === about.entryId).length;
        const openingReads = detailReads();
        expect(openingReads).toBeGreaterThan(0);

        // The App's field writes the Session relationship before the Task claim reaches this mounted page.
        if (linkReadable) await harness.seedLinkedSessions(1);
        const publishTask = async (value: typeof unstarted) => {
            row = { ...row, value, version: row.version + 1 };
            await act(async () => {
                for (const listener of listeners) listener({ kind: 'internalTasks', accountId: scope.accountId,
                    tasks: [{ taskId, ownerAccountId: scope.accountId }] });
            });
        };
        const claimed = bindTodoClaimV1(unstarted, { sessionId }, 2);
        await publishTask(claimed);
        if (state === 'archived') {
            const press = async (role: 'button' | 'menuitem', name: string | RegExp) => {
                const target = await vi.waitFor(async () => {
                    const match = (await shell.queryAllByRole(role)).find(candidate => candidate.state?.disabled !== true
                        && (typeof name === 'string' ? candidate.name === name : name.test(candidate.name ?? '')));
                    if (match === undefined) throw new Error(`No available ${role} named ${name}`);
                    return match;
                });
                await act(async () => { await shell.press(target); });
            };
            await press('button', /fix options/i);
            await press('menuitem', 'Add instructions…');
            await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
            expect(openNewSession.mock.calls[0]?.[0].request).toMatchObject({
                postCreateAction: { input: { take: { kind: 'outside', archivedTake: {
                    task: { taskId, ownerAccountId: scope.accountId }, expectedVersion: 2, replaceAttempt: { sessionId },
                } } } },
            });
            await expect(shell.queryByRole('button', { name: 'Open Session' })).resolves.toBeUndefined();
        } else {
            await expect(shell.getByRole('button', { name: 'Open Session' })).resolves.toBeDefined();
        }

        const sessionCard = () => document.querySelector(
            `[data-testid="triage-story-agent"] [data-testid="triage-session-card-${sessionId}"]`);
        if (state === 'active' || state === 'archived') {
            await vi.waitFor(() => expect(sessionCard()?.textContent ?? '').toContain('Fix from the message field'));
            if (!linkReadable) {
                const agent = () => document.querySelector('[data-testid="triage-story-agent"]');
                expect(agent()?.textContent).toContain('You took this on in Happier');
                await expect(shell.queryByRole('button', { name: 'Start a Session' })).resolves.toBeUndefined();
                await expect(shell.queryByRole('button', { name: 'Send to a Session…' })).resolves.toBeUndefined();
            }
        } else if (!linkReadable) {
            expect(sessionCard()).toBeNull();
            await publishTask({ ...claimed, title: 'Fix the duplicated normalizer', updatedAt: 3 });
        }
        expect(detailReads()).toBe(openingReads + 1);
        await act(async () => { finishRead(null); });
    });

    it('shows whose Task stays In progress on the issue after its Session settles and opens the Task', async () => {
        const scope = { serverId: 'task-home', accountId: 'task-viewer' };
        const taskId = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const about = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const row = { key: `todo.${taskId}`, version: 1, value: bindTodoClaimV1(
            { ...createTodoItemV1({ id: taskId, title: 'Untangle the normalizer', about }, 1), owner: 'bob' }, { sessionId: 'bobs' }, 2) };
        const port: AccountJsonKvCollectionPort = {
            async read(key) { return key === row.key ? structuredClone(row) : { value: null, version: -1 }; },
            async list() { return [structuredClone(row)]; },
            async mutate() { throw new Error('The open issue only reads the Task'); },
        };
        const opens: PluginUiTestkitOpenSurfaceInput[] = [];
        const shell = await mountShell({
            fixPullRequestState: 'unprojected', accountData: true, responsible: true,
            readSession: ({ sessionId }) => ({ sessionId, title: 'Fix', lifecycle: 'active', runtime: 'idle', operational: 'ready',
                pendingPermissions: [], settled: true,
                workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } }),
            peopleDirectory: ({ enabled }) => ({ status: enabled ? 'ready' : 'idle', retry() {},
                people: enabled ? [{ accountId: 'bob', name: 'Bob Stone' }] : [] }),
            detailHost: {
                openSurface: request => { opens.push(request); },
                async executeAction({ action, input }) {
                    if (action !== 'tasks.internal.list') return;
                    return executeInternalTaskAction({ actionId: action, input, port, scope, requireCurrent() {},
                        createId() { throw new Error('The open issue does not create a Task'); } });
                },
            },
        });
        await openTheRow(shell);
        const tasks = () => document.querySelector('[data-testid="triage-story-linked-tasks"]');
        await vi.waitFor(() => expect(tasks()?.textContent ?? '').toContain('Bob Stone · In progress'));
        expect(tasks()?.querySelector('[aria-label="Bob Stone"], [data-testid*="avatar"]')).not.toBeNull();
        await expect(shell.queryByRole('button', { name: 'Open Session' })).resolves.toBeUndefined();
        expect(document.querySelector('[data-testid="triage-story-agent"] [data-testid="triage-session-card-bobs"]')).toBeNull();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Open the Task' })); });
        await vi.waitFor(() => expect(opens).toHaveLength(1));
        expect(parseTriageRouteSubPathV1(opens[0].subPath).selection)
            .toEqual({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId) });
    });

    it.each([
        { completed: false, state: 'ready_for_review', label: 'Ready for review' },
        { completed: true, state: 'completed', label: 'Done' },
    ])('reopens an about-only returned Task and shows its title, state and result ($state)', async ({ completed, state, label }) => {
        const graph = await graphFixture();
        try {
            const { parentId: _parent, ...task } = graph.readStored('old');
            const about = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
            graph.rows.get('todo.old')!.value = { ...task, title: 'Replace the duplicated normalizer', about };
            returnGraphTask(graph, 'The normalizer is fixed.', 3, {});
            graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), lastReturned: { by: { sessionId: 'session' }, version: 3 } };
            if (completed) graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), state, done: true, completedAt: 4 };
            const openIssue = async () => {
                const shell = await mountShell({ fixPullRequestState: 'unprojected', taskGraph: graph, taskInventory: true,
                    sharedTask: true, accountData: true, noScannedEntries: true, subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                        selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' } }) });
                return shell;
            };
            let shell = await openIssue();
            await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
            expect((document.body.textContent ?? '').match(/Replace the duplicated normalizer/g)).toHaveLength(1);
            await expect(shell.getByText(label)).resolves.toBeDefined();
            await expect(shell.getByText('The normalizer is fixed.')).resolves.toBeDefined();
            await shell.dispose();
            mounted.splice(mounted.indexOf(shell), 1);
            shell = await openIssue();
            await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
            expect((document.body.textContent ?? '').match(/Replace the duplicated normalizer/g)).toHaveLength(1);
            await expect(shell.getByText(label)).resolves.toBeDefined();
            await expect(shell.getByText('The normalizer is fixed.')).resolves.toBeDefined();
            await expect(shell.queryByRole('button', { name: 'Unlink Replace the duplicated normalizer' })).resolves.toBeUndefined();
            await shell.dispose();
            mounted.splice(mounted.indexOf(shell), 1);
        } finally { await graph.kit.dispose(); }
    });

    it('asks which Task is meant before Add instructions opens a field', async () => {
        const about = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        // Both Tasks were taken from this issue, so they share its title.
        const rows = ['started', 'unstarted'].map((state, index) => {
            const id = `a53badec-991d-4c1a-8747-078c17d09b5${index}`;
            return { key: `todo.${id}`, version: 1, value: { id, title: 'Accept every postcode', about, state, done: false, createdAt: 1, updatedAt: 1 } };
        });
        const port: AccountJsonKvCollectionPort = {
            async read(key) { return rows.find(row => row.key === key) ?? { value: null, version: -1 }; },
            async list() { return structuredClone(rows); },
            async mutate() { throw new Error('Asking which Task is meant writes nothing.'); },
        };
        const opens: PluginUiTestkitOpenSurfaceInput[] = [];
        const openNewSession = vi.fn();
        const shell = await mountShell({
            fixPullRequestState: 'unprojected', accountData: true,
            detailHost: {
                openNewSession,
                openSurface: request => { opens.push(request); },
                async executeAction({ action, input }) {
                    if (action !== 'tasks.internal.list') return;
                    return executeInternalTaskAction({ actionId: action, input, port, requireCurrent() {},
                        scope: { serverId: 'fixture-server', accountId: 'fixture-account' },
                        createId() { throw new Error('Asking which Task is meant creates nothing.'); } });
                },
            },
        });
        await openTheRow(shell);
        const press = async (role: 'button' | 'menuitem', name: string | RegExp) => {
            const target = await vi.waitFor(async () => {
                const match = (await shell.queryAllByRole(role)).find(candidate => candidate.state?.disabled !== true
                    && (typeof name === 'string' ? candidate.name === name : name.test(candidate.name ?? '')));
                if (match === undefined) throw new Error(`No available ${role} named ${name}`);
                return match;
            });
            await act(async () => { await shell.press(target); });
        };
        await press('button', /fix options/i);
        await press('menuitem', 'Add instructions…');
        await press('button', /^Accept every postcode, To do · /);
        expect(openNewSession).not.toHaveBeenCalled();
        expect(opens.map(open => parseTriageRouteSubPathV1(open.subPath).selection?.entryId)).toEqual(['a53badec-991d-4c1a-8747-078c17d09b51']);
    }, 60_000);

    it('offers private work only to the person Responsible for a colleague’s Task, and names exactly that Task', async () => {
        const entryId = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const label = 'Work on my own…';
        const openStart = async (owner: string | undefined, responsible: boolean) => {
            const open = vi.fn<HostTaskOwnWork['open']>();
            const shell = await mountShell({
                subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                    selection: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(entryId, owner) } }),
                activeSurface: true, automaticDemandOnly: true, accountData: true, noScannedEntries: true,
                sharedTask: true, sharedTaskAccess: owner === undefined ? 'owner' : 'edit', responsible, taskOwnWork: { open },
            });
            await expect(shell.getByRole('heading', { name: 'Review onboarding checklist' })).resolves.toBeDefined();
            const options = await vi.waitFor(async () => {
                const button = (await shell.queryAllByRole('button')).find(candidate => candidate.state?.disabled !== true && /options$/i.test(candidate.name ?? ''));
                if (button === undefined) throw new Error('The Task has no start options yet.');
                return button;
            });
            await act(async () => { await shell.press(options); });
            await expect(shell.getByRole('menuitem', { name: 'Add instructions…' })).resolves.toBeDefined();
            return { shell, open };
        };
        const colleague = await openStart('task-owner', true);
        await act(async () => { await colleague.shell.press(await colleague.shell.getByRole('menuitem', { name: label })); });
        expect(colleague.open).toHaveBeenCalledExactlyOnceWith({ title: 'Review onboarding checklist', notes: 'Read it before Friday.',
            taskRef: { taskId: entryId, ownerAccountId: 'task-owner', scope: { serverId: 'task-home', accountId: 'task-viewer' } } });
        for (const other of [await openStart('task-owner', false), await openStart(undefined, true)]) {
            await expect(other.shell.queryByRole('menuitem', { name: label })).resolves.toBeUndefined();
        }
    });

    it('opens the returned Task handover for an editor with the open findings and Prompt Library default', async () => {
        const selection = { source: INTERNAL_TASK_SOURCE_V1,
            ...internalTaskLocalRefV1('a53badec-991d-4c1a-8747-078c17d09b5f', 'task-owner') };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection });
        const pullRequestHeadSha = 'a'.repeat(40);
        const pullRequestUrl = 'https://github.com/example/repository/pull/17';
        const earlier = { by: { sessionId: 'earlier-session' }, version: 4, report: 'Implemented the first pass',
            branch: 'first-pass', pullRequestUrl, pullRequestHeadSha };
        const admittedReview = { reviewId: 'returned-review', roundOrdinal: 3 };
        const openNewSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>();
        const findingsRead = vi.fn();
        const open = (editable: boolean) => mountShell({
            subPath, activeSurface: true, automaticDemandOnly: true, accountData: true,
            noScannedEntries: true, sharedTask: true, sharedTaskEdit: editable, sessionTitle: 'Earlier implementation',
            onHarness({ accountKv }) {
                accountKv.seed(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, {
                    ...TriageActionsCatalogValueV1Schema.parse(TRIAGE_SEEDED_ACTIONS_V1),
                    taskDefaults: { handoverPrompt: 'handover-notes' },
                });
            },
            detailHost: {
                openNewSession,
                async executeAction(request) {
                    if (request.action === 'prompts.invocation.resolve') {
                        expect(request.input).toEqual({ invocationId: 'handover-notes' });
                        return { status: 'resolved', text: 'Explain the follow-up.' };
                    }
                    if (request.action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                        const reply = await currentHarness!.executeAction(request);
                        const exact = TriageReobserveEntryResultV1Schema.parse(reply);
                        if (exact.kind !== 'observed') return reply;
                        const { observation } = exact;
                        const { outcome } = observation;
                        if (outcome.kind !== 'present') return reply;
                        return { ...exact, observation: { ...observation, outcome: { ...outcome, snapshot: {
                            ...outcome.snapshot, version: 5,
                        } } }, taskFields: { title: 'Review onboarding checklist', body: 'Check the onboarding flow.' },
                            detailData: { state: 'ready_for_review', access: editable ? 'edit' : 'view', earlierResult: earlier,
                                links: [{ url: pullRequestUrl }] } };
                    }
                    if (request.action === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1
                        && TriageReadEntryDetailInputV1Schema.parse(request.input).entryRef.kindId === 'pull-request') {
                        expect(request.input).toMatchObject({ returnedReviewHead: pullRequestHeadSha });
                        return { kind: 'read', instance: configuredInstance(), linkedSessions: [], admittedReview };
                    }
                    if (request.action === 'reviews.comments.list') {
                        findingsRead(request.input);
                        return { items: [
                            { state: 'open', findingId: 'a', body: 'Check missing input' },
                            { state: 'open', findingId: 'b', body: 'Handle empty result' },
                            { state: 'resolved', findingId: 'c', body: 'Already answered' },
                        ] };
                    }
                },
            },
        });
        const viewer = await open(false);
        await vi.waitFor(() => viewer.getByText('Implemented the first pass'));
        expect(await viewer.queryByRole('button', { name: 'Hand over…' })).toBeUndefined();
        expect(findingsRead).not.toHaveBeenCalled();
        await viewer.dispose();
        mounted.splice(mounted.indexOf(viewer), 1);

        const editor = await open(true);
        await vi.waitFor(() => editor.getByText('Implemented the first pass'));
        await expect(editor.getByText('What came back')).resolves.toBeDefined();
        expect(findingsRead).not.toHaveBeenCalled();
        const handover = await editor.findByRole('button', { name: 'Hand over…' });
        await act(async () => { await editor.press(handover); });
        const seed = await vi.waitFor(() => {
            expect(openNewSession).toHaveBeenCalledTimes(1);
            return openNewSession.mock.calls[0][0].request;
        });
        expect(seed.prompt).toContain('Check the onboarding flow.');
        expect(seed.prompt).toContain('Implemented the first pass');
        expect(seed.prompt).toContain('Explain the follow-up.');
        expect(seed.prompt).toContain(`Branch: first-pass
Returned version: 4
Its Session: Earlier implementation
${pullRequestUrl}`);
        expect(seed.prompt).toContain('Still open from the review:\n- Check missing input\n- Handle empty result');
        expect(seed.prompt).not.toContain('Already answered');
        expect(findingsRead).toHaveBeenCalledExactlyOnceWith({ ...admittedReview, states: ['open'], allPages: true });
    });

    it('opens a cold built-in Task before the configured-source roster settles', async () => {
        const entryId = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const selection = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(entryId, 'task-owner') };
        const roster = Promise.withResolvers<void>();
        const rosterStarted = vi.fn();
        const shell = await mountShell({
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection }),
            activeSurface: true, automaticDemandOnly: true, accountData: true,
            noScannedEntries: true, sharedTask: true,
            beforeSourceRosterQuery() { rosterStarted(); return roster.promise; },
        });
        try {
            await vi.waitFor(() => expect(rosterStarted).toHaveBeenCalled());
            await vi.waitFor(() => expect(currentHarness?.exactReads[0]?.entryRef).toEqual(selection));
            await expect(shell.getByRole('heading', { name: 'Review onboarding checklist' })).resolves.toBeDefined();
        } finally {
            await act(async () => { roster.resolve(); });
        }
        expect(currentHarness?.exactReads.map(read => read.entryRef)).toEqual([selection]);
    });

    it.each(['readable', 'locked'] as const)('names an owner-qualified shared Task opened by link (%s)', async (access) => {
        const entryId = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const selection = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(entryId, 'task-owner') };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection });
        const labels: string[] = [];
        let releaseDetail!: () => void;
        const shell = await mountShell({
            subPath, activeSurface: true, automaticDemandOnly: true, accountData: true,
            noScannedEntries: true, sharedTask: true,
            ...(access === 'locked' ? { exactReadFailure: { class: 'permission', code: 'task_content_unavailable' } } : {}),
            onHarness: harness => { releaseDetail = harness.blockNextReobservation(entryId); },
            publishCurrentUiContext: context => {
                if (context?.entity?.kind === selection.kindId) labels.push(context.entity.label);
            },
        });
        await vi.waitFor(() => expect(currentHarness?.exactReads[0]?.entryRef).toEqual(selection));
        const loadingLabels = [...labels];
        await act(async () => { releaseDetail(); });
        if (access === 'readable') {
            await expect(shell.getByRole('heading', { name: 'Review onboarding checklist' })).resolves.toBeDefined();
        } else {
            await expect(shell.getByRole('button', { name: 'Retry' })).resolves.toBeDefined();
        }
        expect(new Set(loadingLabels)).toEqual(new Set(['Task']));
        expect(labels.at(-1)).toBe(access === 'readable' ? 'Review onboarding checklist' : 'Task');
        expect(labels.every(label => !label.includes(entryId))).toBe(true);
    });

    it('opens an unloaded restored link exactly and leaves further pages to visible Load more', async () => {
        const subPath = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: {
                source: SOURCE,
                kindId: 'pull-request',
                collisionScope: 'example/repository',
                entryId: '17',
            },
        });
        const shell = await mountShell({ subPath, deferLinkedEntry: true, activeSurface: true });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(currentHarness?.continuedScanPages).toEqual([]);
        expect(currentHarness?.getEntryIds).toEqual(['17']);
        expect(currentHarness?.exactReads).toHaveLength(1);
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' }));
        });
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more' }));
        });
        expect(currentHarness?.continuedScanPages).toHaveLength(1);
        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        await expect(shell.queryByText('These details are not loaded')).resolves.toBeUndefined();
    });

    it.each([
        ['', true], ['missing-entry-532', true], ['', false], ['missing-entry-532', false],
    ] as const)('opens an identity-only link through one exact source read (query: %s; explicit: %s)', async (query, explicitOpen) => {
        const subPath = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            query,
            selection: {
                source: SOURCE,
                kindId: 'pull-request',
                collisionScope: 'example/repository',
                entryId: '532',
            },
        });
        const shell = await mountShell({ subPath, explicitOpen, deferLinkedEntry: true, activeSurface: true,
            secondInstance: true });
        await act(async () => {
            await vi.waitFor(async () => {
                await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            });
        });
        expect(currentHarness?.getEntryIds).toEqual(['532']);
        expect(currentHarness?.continuedScanPages).toEqual([]);
        expect(currentHarness?.exactReads).toEqual([{ v: 1, entryRef: { source: SOURCE, kindId: 'pull-request',
            collisionScope: 'example/repository', entryId: '532' }, sourceInstanceId: INSTANCE, sourceInstanceRowId: instanceRow().instanceTag, includeTaskFields: true }]);
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
        await expect(shell.queryByText('These details are not loaded')).resolves.toBeUndefined();
        expect(document.querySelector('[data-testid="triage-detail-facts.checks"]')?.getAttribute('aria-label')).toContain('Checks');
        expect(document.querySelector('[data-testid="triage-detail-facts.reviewers"]')?.getAttribute('aria-label')).toContain('Reviewers');
        expect(document.body.textContent).not.toContain('Reading…');
    });

    it.each([true, false])('uses list-owned source availability for a fresh off-window link (explicit: %s)', async (explicitOpen) => {
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '710' } });
        const shell = await mountShell({ subPath, explicitOpen, deferSourceDescriptor: true, activeSurface: true, secondInstance: true });
        await act(async () => {
            await vi.waitFor(() => { expect(currentHarness?.getEntryIds).toEqual(['710']); });
        });
        expect(currentHarness?.getEntryIds).toEqual(['710']);
        expect(currentHarness?.continuedScanPages).toEqual([]);
        expect(currentHarness?.exactReads).toEqual([{ v: 1, entryRef: { source: SOURCE, kindId: 'pull-request',
            collisionScope: 'example/repository', entryId: '710' }, sourceInstanceId: INSTANCE, sourceInstanceRowId: instanceRow().instanceTag, includeTaskFields: true }]);
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
        await expect(shell.queryByText('No connection to open this through')).resolves.toBeUndefined();
        await act(async () => { await shell.updateSurface(surfaceContext()); });
        await act(async () => {
            await vi.waitFor(async () => { await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined(); });
        });
        await expect(shell.queryByText('These details are not loaded')).resolves.toBeUndefined();
        await act(async () => { await shell.updateSurface({ ...surfaceContext(), textScale: 1.25 }); });
        expect(currentHarness?.getEntryIds).toEqual(['710']);
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
    });

    it.each([false, true])('opens an unloaded identity when the host publishes before acknowledging (pinned: %s)', async (pinned) => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        let requested!: (subPath: string) => void;
        const request = new Promise<string>(resolve => { requested = resolve; });
        let acknowledge!: () => void;
        const acknowledgement = new Promise<void>(resolve => { acknowledge = resolve; });
        const routes: string[] = [];
        const shell = await mountShell({ activeSurface: true, secondInstance: true, tabbedDetail: true,
            ...(pinned ? { pinnedEntryIds: ['532'] } : {}),
            replacePageLocation: async ({ subPath }) => {
                routes.push(subPath);
                if (routes.length === 1) { requested(subPath); await acknowledgement; }
                return subPath;
            },
            publishCurrentUiContext: context => { published = context; } });
        const command = (published as PluginUiContextEnrichmentV1 | null)?.commands?.find(entry => entry.title === 'Switch to Board');
        if (command?.command.kind !== 'executeAction') throw new Error('Expected the mounted Action');
        const address = TriageMountedUiInputV1Schema.parse(command.command.input);
        const declaration = PluginActionContributionV2Schema.parse(
            PLUGIN_MANIFEST.contributes.actions?.find(action => action.id === 'ui/mounted-v1'));
        if (declaration.execution.target !== 'client') throw new Error('Missing mounted client Action');
        const client = await createPluginClientTestkit({ manifest: PLUGIN_MANIFEST,
            target: { ...declaration.execution.client, platform: 'web' }, activate: activateMountedUi });
        try {
            const handler = client.registration('actions', declaration.id);
            if (!handler) throw new Error('Mounted client Action did not activate');
            let result!: Promise<unknown>;
            await act(async () => {
                result = Promise.resolve(handler({ mountId: address.mountId,
                    operation: { kind: 'openDetail', entryRef: { source: SOURCE, kindId: 'pull-request',
                        collisionScope: 'example/repository', entryId: '532' } } }, {
                    plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                    contribution: { id: declaration.id, qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${declaration.id}` },
                    invocationSurface: 'agent', signal: new AbortController().signal,
                    ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
                }));
            });
            const subPath = await request;
            await act(async () => { await shell.updatePageLocation(subPath); });
            await act(async () => { acknowledge(); await result; });
            expect(await result).toEqual({ status: 'applied' });
            expect(routes).toEqual([subPath]);
            await act(async () => {
                await vi.waitFor(async () => { await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined(); });
            });
            await act(async () => {
                expect(await handler({ mountId: address.mountId, operation: { kind: 'selectDetailTab', tab: 'overview' } }, {
                    plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                    contribution: { id: declaration.id, qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${declaration.id}` },
                    invocationSurface: 'agent', signal: new AbortController().signal,
                    ui: clientActionUi(shell), ephemeralSharedScope: currentHarness!.ephemeralSharedScope,
                })).toEqual({ status: 'applied' });
            });
        } finally { await client.dispose(); }
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(currentHarness?.getEntryIds).toEqual(['532']);
        expect(currentHarness?.exactReads).toHaveLength(1);
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
    });

    it.each([true, false])('shows source absence once every connection says an identity-only link is gone (explicit: %s)', async (explicitOpen) => {
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'github:1424792902', entryId: '532' } });
        const shell = await mountShell({ subPath, explicitOpen, absentEntryIds: ['532'], activeSurface: true, secondInstance: true });
        await act(async () => {
            await vi.waitFor(async () => {
                await expect(shell.getByText('This entry is no longer at the source.')).resolves.toBeDefined();
            });
        });
        expect(currentHarness?.getEntryIds).toEqual(['532', '532']);
        expect(currentHarness?.exactReads).toHaveLength(2);
        // Details are read once a connection has the entry; none has it here.
        expect(currentHarness?.readDetailInstanceIds).toEqual([]);
        expect(lastPageLocation).toBeNull();
        await expect(shell.getByRole('heading', { name: 'Pull request #532' })).resolves.toBeDefined();
        expect(document.body.textContent).not.toMatch(/github:1424792902|Reading…/);
        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        await expect(shell.queryByText('No connection to open this through')).resolves.toBeUndefined();
    });

    it('presents an exact revoked task refusal without blaming its available connection', async () => {
        const entryId = '532';
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId } });
        const shell = await mountShell({ subPath, explicitOpen: true, revokedEntryIds: [entryId], activeSurface: true });
        await vi.waitFor(async () => {
            await expect(shell.getByText('This task isn’t shared with you anymore')).resolves.toBeDefined();
        });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        await expect(shell.getByText('task_not_found')).resolves.toBeDefined();
        await expect(shell.queryByText("This entry's details are unavailable right now. Try again when the connection is available.")).resolves.toBeUndefined();
        await expect(shell.queryByText('No connection to open this through')).resolves.toBeUndefined();
        expect(currentHarness?.getEntryIds).toEqual([entryId]);
        expect(currentHarness?.exactReads).toHaveLength(1);
        // Direct open overlaps one read-detail-v1 with the exact read; refusal triggers no second read (82d82a59090).
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
    });

    it.each(['deployment_unavailable', 'deployment_access_denied'])('says an issue of an app nobody shared with this person may not be theirs (%s)', async (revokedEntryCode) => {
        const entryId = '532';
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId } });
        const shell = await mountShell({ subPath, explicitOpen: true, revokedEntryIds: [entryId], revokedEntryCode, activeSurface: true });
        await vi.waitFor(async () => {
            await expect(shell.getByText('It may have been deleted, or it isn’t shared with you.')).resolves.toBeDefined();
        });
        await expect(shell.queryByText("This entry's details are unavailable right now. Try again when the connection is available.")).resolves.toBeUndefined();
    });

    it('settles a cold routed detail when its roster fails and opens it after Retry', async () => {
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        let failed = true;
        const shell = await mountShell({ subPath, activeSurface: true, automaticDemandOnly: true,
            noScannedEntries: true, rosterFailure: () => failed
                ? new PluginError({ code: 'unavailable', retryable: true }) : undefined });

        await expect(shell.getByText('These details could not be read')).resolves.toBeDefined();
        expect(currentHarness?.exactReads).toEqual([]);
        failed = false;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Retry' })); });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(currentHarness?.exactReads).toEqual([{ v: 1, entryRef, sourceInstanceId: INSTANCE,
            sourceInstanceRowId: instanceRow().instanceTag, includeTaskFields: true }]);
    });

    it('reads a cold route through its admitted connection before list scans settle', async () => {
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        const scan = Promise.withResolvers<void>();
        const shell = await mountShell({ subPath, activeSurface: true, automaticDemandOnly: true,
            firstInitialScan: scan.promise, noScannedEntries: true });
        try {
            await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            expect(currentHarness?.initialScanInstanceIds).toEqual([INSTANCE]);
            expect(currentHarness?.exactReads).toEqual([{ v: 1, entryRef, sourceInstanceId: INSTANCE,
                sourceInstanceRowId: instanceRow().instanceTag, includeTaskFields: true }]);
        } finally {
            await act(async () => { scan.resolve(); });
        }
        expect(currentHarness?.getEntryIds).toEqual(['17']);
        expect(currentHarness?.continuedScanPages).toEqual([]);
    });

    it('keeps an explicit exact open independent of the remaining list continuation', async () => {
        const subPath = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: {
                source: SOURCE,
                kindId: 'pull-request',
                collisionScope: 'example/repository',
                entryId: '17',
            },
        });
        const shell = await mountShell({ subPath, explicitOpen: true, deferLinkedEntry: true, activeSurface: true });
        await act(async () => {
            await vi.waitFor(async () => {
                await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            });
        });
        await expect(shell.queryByText('These details are not loaded')).resolves.toBeUndefined();
        expect(currentHarness?.continuedScanPages).toEqual([]);
        expect(currentHarness?.getEntryIds).toEqual(['17']);
    });

    it('keeps one source detail mount while the open shell crosses split and stacked layouts', async () => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        let aggregateReads = 0;
        const shell = await mountShell({ activeSurface: true, secondInstance: true,
            onAggregateRead: () => { aggregateReads += 1; },
            publishCurrentUiContext: context => { published = context; } });
        await measureFillRegion(900);
        await openTheRow(shell);
        const readLens = () => {
            for (const entry of (published as PluginUiContextEnrichmentV1 | null)?.commands ?? []) {
                if (entry.command.kind !== 'executeAction') continue;
                const parsed = TriageMountedUiInputV1Schema.safeParse(entry.command.input);
                if (parsed.success && parsed.data.operation.kind === 'setLens'
                    && parsed.data.operation.filters.tasks === undefined) return parsed.data;
            }
            throw new Error('The shell published no PRs & Issues lens');
        };
        const address = readLens();
        if (address.operation.kind !== 'setLens') throw new Error('Expected a lens operation');
        const filters = { ...address.operation.filters, sources: [{ source: SOURCE, sourceInstanceId: INSTANCE }] };
        await act(async () => {
            expect(await shell.context.hostApi.executeAction('ui/mounted-v1', {
                mountId: address.mountId, operation: { ...address.operation, filters },
            })).toEqual({ status: 'applied' });
        });
        const mountedBody = detailBodyNode();
        const readsBeforeResize = aggregateReads;
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
        const exactReadsBeforeResize = currentHarness?.exactReads.length;

        for (const width of [1280, 1920, 390, 1440]) {
            await measureFillRegion(width);
            const lens = readLens();
            expect(lens.operation).toMatchObject({ kind: 'setLens', filters });
            expect(lens.mountId).toBe(address.mountId);
            expect(detailBodyNode()).toBe(mountedBody);
        }

        // Responsive composition changes the detail container's layout, not
        // the detail's parent identity. Tabs, scroll and parser state therefore
        // remain owned by the same mounted source subtree.
        expect(detailBodyNode()).toBe(mountedBody);
        expect(aggregateReads).toBe(readsBeforeResize);
        expect(currentHarness?.exactReads.length).toBe(exactReadsBeforeResize);
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
    });

    it('renders the aggregate-owned header beside it', async () => {
        const shell = await mountShell();

        await openTheRow(shell);

        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        // The header keeps the address and opening time as separate facts so it can wrap between them.
        await expect(shell.getByText('example/repository #17')).resolves.toBeDefined();
        await expect(shell.getByText(openedFixtureEntry())).resolves.toBeDefined();
    });

    it('returns to the list when the detail is closed', async () => {
        const shell = await mountShell();

        await openTheRow(shell);
        // Pushed (no pane beside the page): the platform's Back is the detail's one way back.
        await act(async () => { focusButton('PRs & Issues'); });
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'PRs & Issues' }));
        });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        expect(activeElementName()).toContain('Replace the duplicated normalizer');
    });

    it('clears the stacked selection once when the host settles the declared Back step', async () => {
        // `core/SURFACE.md` §3.3 precedence 3. The host consumes ONE system
        // Back with the step this page declared, and the only thing that
        // reaches a mounted surface is a new location — so a shell that read
        // its location once, at construction, left the reader on a detail
        // screen the system Back button appeared to do nothing to.
        const shell = await mountShell();
        await openTheRow(shell);
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();

        const declared = lastPageLocation;
        if (declared === null) throw new Error('the shell declared no page location for its selection');
        const backLocation = declared.backLocation;
        // A selection-free step, declared with the selection and not before it.
        expect(backLocation).toBeDefined();
        expect(backLocation).not.toBe(declared.subPath);

        // The location the shell itself asked for, settled and delivered back.
        // It must NOT close anything: the reader is looking at the entry it
        // names, and a rule that fired here would slam the detail shut on the
        // render after every press.
        await act(async () => { await shell.updatePageLocation(declared.subPath); });
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        await act(async () => { focusButton('PRs & Issues'); });

        // Now the host walks the declared step. The location names no entry.
        await act(async () => { await shell.updatePageLocation(backLocation as string); });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        await expect(shell.getByRole('button', {
            name: 'Replace the duplicated normalizer',
        })).resolves.toBeDefined();
        expect(activeElementName()).toContain('Replace the duplicated normalizer');
    });

    it.each([false, true])('re-observes a selected entry excluded by a partial window before deciding absence (absent: %s)', async (absent) => {
        let published: PluginUiContextEnrichmentV1 | null = null;
        const absentEntryIds: string[] = [];
        const shell = await mountShell({ absentEntryIds, activeSurface: true,
            publishCurrentUiContext: context => { published = context; } });
        await openTheRow(shell);
        await act(async () => { await shell.updatePageLocation(lastPageLocation!.subPath); });
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        expect(harness.getEntryIds).toEqual(['17']);
        const release = harness.blockNextReobservation('17');
        if (absent) absentEntryIds.push('17');
        harness.deferLinkedEntry.current = true;
        try {
            await act(async () => {
                // The page's Refresh owns both list demand and the selected entry's fresh exact read.
                await refreshMountedShell(shell, published);
            });
            await vi.waitFor(() => {
                const snapshot = readTriageListWindowSnapshot(shell.context.hostApi, harness.ephemeralSharedScope);
                expect(snapshot.window?.rows.some(row => row.entryRef.entryId === '17')).toBe(false);
                expect(snapshot.window?.lanes.find(lane => lane.sourceInstanceId === INSTANCE)?.health)
                    .toEqual({ kind: 'partial', reason: 'more-pages' });
            });
            await vi.waitFor(() => { expect(harness.exactReads).toHaveLength(2); });
            // An incomplete list cannot settle the exact entry's existence.
            await expect(shell.queryByText('This entry is no longer in the list')).resolves.toBeUndefined();
            await expect(shell.queryByText('This entry is no longer at the source.')).resolves.toBeUndefined();
        } finally {
            await act(async () => { release(); });
        }
        await vi.waitFor(async () => {
            if (absent) await expect(shell.getByText('This entry is no longer at the source.')).resolves.toBeDefined();
            else await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        });
        expect(harness.getEntryIds).toEqual(['17', '17']);
        expect(harness.exactReads.map(read => read.sourceInstanceId)).toEqual([INSTANCE, INSTANCE]);
        expect(harness.continuedScanPages).toEqual([]);
    });

    it('refuses a selection whose route would not fit instead of dropping it silently', async () => {
        // `core/SURFACE.md` §3.2. The 1,024-byte bound is real and fails closed
        // in transport, but the page used to discard that refusal: the reducer
        // had already opened the entry, so the reader ended up on a detail
        // screen their URL did not name — unshareable, unreloadable, and
        // silent about it. The preflight moves the refusal in front of the
        // reducer, where it can still be shown and still preserves the lens.
        const selection = TriageEntryRefV1Schema.parse({
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: LONG_SCOPE,
            entryId: LONG_ENTRY_ID,
        });
        const bytes = (value: string): number => new TextEncoder().encode(value).byteLength;
        const selectionSegmentBytes = bytes(buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query: 'x', selection,
        })) - bytes(buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query: 'x', selection: null,
        }));
        // The padding is the settled query, and the query now REACHES the
        // window (`core/SURFACE.md` §6) — so it is a run the target row's own
        // summary contains. A run nothing matched would empty the list, and the
        // press this case is about would have nothing to press.
        const openedAt = nearlyFullLocation();
        // The page's own location is legal; only ADDING the selection is not.
        expect(bytes(openedAt)).toBeLessThanOrEqual(PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1);
        expect(bytes(openedAt) + selectionSegmentBytes)
            .toBeGreaterThan(PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1);

        const shell = await mountShell({ subPath: openedAt });
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: LONG_REF_ROW_TITLE }));
        });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        await expect(shell.getByText('That entry could not be opened')).resolves.toBeDefined();
        // The prior effective lens survives: the row is still listed under the
        // same query the page was opened at.
        await expect(shell.getByRole('button', { name: LONG_REF_ROW_TITLE }))
            .resolves.toBeDefined();
        // And the host was never asked, so no location moved either.
        expect(lastPageLocation).toBeNull();
    });

    it('opens the entry a Composer launch named, over the route the page was mounted at', async () => {
        // `core/SURFACE.md` §3.2's deciding direct-launch case, and `core/COMPOSER.md`
        // §7's assignment of it to `ui/surface.tsx`. **View details** produces a
        // complete strict launch input and the host carries it unchanged, so a
        // surface that forwards only `subPath` reports `{ kind: 'opened' }` and
        // silently drops the reader on the page's own prior location.
        //
        // The mounted route names A and the launch names B, so an entry read
        // from the route cannot pass for one read from the launch.
        const entryA = {
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: LONG_SCOPE,
            entryId: LONG_ENTRY_ID,
        } as const;
        const entryB = {
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: 'example/repository',
            entryId: '17',
        } as const;
        const shell = await mountShell({
            subPath: buildTriageRouteSubPathV1({
                ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                selection: entryA,
            }),
            launchInput: buildTriageEntryDetailLaunchInput({
                entryRef: entryB,
                sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
            }) as unknown as JsonValue,
        });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });

        // B is what the reader is looking at, not the route's A.
        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        await expect(shell.queryByText(LONG_REF_ROW_TITLE)).resolves.toBeUndefined();

        // And acceptance is not complete at the reducer: the same location
        // writer every other selection uses was asked to replace the page
        // location, so the URL names B rather than the A it was opened at.
        const settled = lastPageLocation;
        if (settled === null) throw new Error('the launch selection wrote no page location');
        expect(settled.subPath).toBe(buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: entryB,
        }));

        // The launch is consumed once. A mount that re-read it on every render
        // would reopen the detail the host's own Back step just closed.
        const backLocation = settled.backLocation;
        expect(backLocation).toBeDefined();
        await act(async () => { await shell.updatePageLocation(backLocation as string); });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
        await expect(shell.getByRole('button', {
            name: 'Replace the duplicated normalizer',
        })).resolves.toBeDefined();
    });

    it.each([false, true])('adopts a replacement launch on the same mounted page (Composer origin: %s)', async (composerOrigin) => {
        const entryA = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const entryB = { source: SOURCE, kindId: 'pull-request', collisionScope: LONG_SCOPE, entryId: LONG_ENTRY_ID };
        // Delivered launch input is a host boundary fact, replaced without
        // changing the semantic mount or its host API.
        const deliveredLaunch = { current: buildTriageEntryDetailLaunchInput({
            entryRef: entryA,
            sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
        }) as unknown as JsonValue | undefined };
        const shell = await mountShell({ deliveredLaunch });
        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        // The host retires a consumed handoff when its location settles.
        deliveredLaunch.current = undefined;
        await act(async () => { await shell.updatePageLocation(lastPageLocation!.subPath); });

        deliveredLaunch.current = buildTriageEntryDetailLaunchInput({
            entryRef: entryB,
            sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
            ...(composerOrigin ? { originComposer: { kind: 'newSession' as const, instanceId: '44444444-4444-4444-8444-444444444444' } } : {}),
        }) as unknown as JsonValue;
        await act(async () => { await shell.updatePageLocation(''); });
        await expect(shell.getByText(LONG_REF_ROW_TITLE)).resolves.toBeDefined();
        await expect(shell.queryByText('Replace the duplicated normalizer')).resolves.toBeUndefined();
        expect(lastPageLocation?.subPath).toBe(buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryB }));
        if (composerOrigin) {
            expect(lastPageLocation?.backLocation).toBeUndefined();
        } else {
            expect(lastPageLocation?.backLocation).toBe(buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: null }));
        }
    });

    it('omits backLocation on Composer-origin View details launch so first Back returns to the originating Composer', async () => {
        const entryB = {
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: 'example/repository',
            entryId: '17',
        } as const;
        const shell = await mountShell({
            subPath: '',
            launchInput: buildTriageEntryDetailLaunchInput({
                entryRef: entryB,
                sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
                originComposer: { kind: 'session', sessionId: 'session-origin-1' },
            }) as unknown as JsonValue,
        });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        const settled = lastPageLocation;
        if (settled === null) throw new Error('the Composer-origin launch wrote no page location');
        expect(settled.subPath).toBe(buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: entryB,
        }));
        expect(settled.backLocation).toBeUndefined();
    });

    it('never substitutes the window connection for a launched connection whose full observation is absent', async () => {
        // The authority half of the same rule `openEntryDetails` enforces on the
        // way out: a launch names ONE exact connection, and the page that
        // receives it must act under that one. The window makes its own
        // qualification for every row it lists, and for an entry two of the
        // reader's accounts both observe, that answer is the deterministic tie
        // break — never the account the reader actually pressed **View details**
        // on. Adopting a launch by entry identity alone therefore opens somebody
        // else's connection while the page looks exactly right.
        const entry = {
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: 'example/repository',
            entryId: '17',
        } as const;
        const shell = await mountShell({
            secondInstance: true,
            // The second connection is configured and therefore nameable, but
            // this pass did not observe the entry through it. Only the first
            // connection has a full observation the detail contract may admit.
            secondInstanceObservesEntry: false,
            launchInput: buildTriageEntryDetailLaunchInput({
                entryRef: entry,
                sourceInstance: { source: SOURCE, sourceInstanceId: SECOND_INSTANCE },
            }) as unknown as JsonValue,
        });
        const harness = currentHarness;
        if (harness === null) throw new Error('the shell was not mounted');
        await act(async () => {
            await refreshTriageListWindow('manual', shell.context.hostApi, harness.ephemeralSharedScope);
        });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });

        // This page can name the launched connection from configured-source
        // facts, but it must not hand the first connection's observation to
        // the second connection's detail renderer.
        const configured = readTriageListWindowSnapshot(shell.context.hostApi, harness.ephemeralSharedScope).configuredSources;
        const secondLabel = configured.find(source => source.sourceInstanceId === SECOND_INSTANCE)?.displayLabel;
        const firstLabel = configured.find(source => source.sourceInstanceId === INSTANCE)?.displayLabel;
        expect(secondLabel).toContain('Second account');
        expect(firstLabel).toContain('Example account');
        await expect(shell.getByText('example/repository #17')).resolves.toBeDefined();
        await expect(shell.getByText(openedFixtureEntry())).resolves.toBeDefined();
        // The line names the connection by its own name: the source's mark leads the line already (H4).
        await expect(shell.getByText('via Second account')).resolves.toBeDefined();
        await expect(shell.getByText('No connection to open this through')).resolves.toBeDefined();
        // Exact-only opens may prepare the launched connection, but never the window's tie-break connection.
        expect(harness.readDetailInstanceIds).toEqual([SECOND_INSTANCE]);
        // The header and refusal both stay on the launched connection; neither
        // silently falls through to the window's qualified account.
        await expect(shell.queryByText(`via ${firstLabel}`)).resolves.toBeUndefined();
    });

    it('falls through to the page location when the launch input is not admitted', async () => {
        // `openEntryDetails` admits the input through the SAME parser before it
        // navigates, so an inadmissible one only reaches here from something
        // else entirely. It is not a different page: the reader lands on the
        // location the host routed them to, which is what an ordinary open is.
        // The refused input names an entry that exists, under a connection to
        // ANOTHER source — the parser's `sourceMismatch` — so a surface that
        // forwarded it unvalidated would open the wrong entry rather than
        // crash, and would still pass a shallower assertion.
        const entryB = {
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: 'example/repository',
            entryId: '17',
        } as const;
        const shell = await mountShell({
            subPath: buildTriageRouteSubPathV1({
                ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                selection: entryB,
            }),
            launchInput: {
                v: 1,
                kind: 'entryDetail',
                entryRef: {
                    source: SOURCE,
                    kindId: 'pull-request',
                    collisionScope: LONG_SCOPE,
                    entryId: LONG_ENTRY_ID,
                },
                sourceInstance: { source: OTHER_SOURCE, sourceInstanceId: INSTANCE },
            },
        });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        await expect(shell.queryByText(LONG_REF_ROW_TITLE)).resolves.toBeUndefined();
    });

    it('refuses a Composer launch whose route would not fit, exactly as pressing that row is refused', async () => {
        // `core/SURFACE.md` §3.2 has ONE preflight site for row activation, and
        // `applyLensEdit` is it. The adoption used to dispatch `rowActivated`
        // raw, so a launch onto a page whose lens is already near the subpath
        // byte cap opened the detail with no location write and no refusal —
        // while pressing that same row on that same page WAS refused. Two
        // producers of one selection cannot disagree about whether it is legal.
        const entry = TriageEntryRefV1Schema.parse({
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: LONG_SCOPE,
            entryId: LONG_ENTRY_ID,
        });
        const bytes = (value: string): number => new TextEncoder().encode(value).byteLength;
        const selectionSegmentBytes = bytes(buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query: 'x', selection: entry,
        })) - bytes(buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query: 'x', selection: null,
        }));
        const openedAt = nearlyFullLocation();
        // The page's own location is legal; only ADDING the launched selection
        // to it is not.
        expect(bytes(openedAt)).toBeLessThanOrEqual(PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1);
        expect(bytes(openedAt) + selectionSegmentBytes)
            .toBeGreaterThan(PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1);

        const shell = await mountShell({
            subPath: openedAt,
            launchInput: buildTriageEntryDetailLaunchInput({
                entryRef: entry,
                sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
            }) as unknown as JsonValue,
        });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });

        await expect(shell.getByText('That entry could not be opened')).resolves.toBeDefined();
        // Nothing opened, so there is no detail region and no Close beside it.
        await expect(shell.queryByText('Close')).resolves.toBeUndefined();
        // The prior effective lens survives: the row is still listed under the
        // query the page was opened at.
        await expect(shell.getByRole('button', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();
        // And the host was never asked, so no location moved either.
        expect(lastPageLocation).toBeNull();
    });

    it('opens an explicitly launched entry the page lens excludes through its exact source read', async () => {
        // `core/SURFACE.md` §3.2 and `core/COMPOSER.md` §7: a ref the current
        // projection has not materialized STILL selects, and the header says so
        // rather than refusing. The adoption used to scan only the mounted
        // window — already filtered by the page's own lens — and fall off the
        // end with no else branch, so a launch onto a page carrying an ordinary
        // query produced no detail, no header, no location write and no message
        // at all, while the opener still reported `{ kind: 'opened' }`.
        const entryB = {
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: 'example/repository',
            entryId: '17',
        } as const;
        // An ordinary reader state, not a bounded window: a settled query the
        // OTHER row matches and the launched entry does not.
        const query = 'canonical';
        const openedAt = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query });
        const shell = await mountShell({
            hostedDetail: true,
            subPath: openedAt,
            launchInput: buildTriageEntryDetailLaunchInput({
                entryRef: entryB,
                sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE },
            }) as unknown as JsonValue,
        });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await Promise.resolve(); });

        // Explicit launch and pin opens now share the one exact-read owner;
        // a filtered-out row is not evidence that the source lacks the entry.
        await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        expect(currentHarness?.getEntryIds).toEqual(['17']);
        expect(currentHarness?.readDetailInstanceIds).toEqual([INSTANCE]);
        await expect(shell.getByRole('group', { name: 'Details pane' })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Close' })).resolves.toBeUndefined();
        await expect(shell.queryByText('This entry is no longer in the list')).resolves.toBeUndefined();

        // Acceptance is not complete at the reducer: the one route owner wrote
        // the result, so a copied link, reload and Back name the launched entry.
        const settled = lastPageLocation;
        if (settled === null) throw new Error('the launch selection wrote no page location');
        expect(settled.subPath).toBe(buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1, query, selection: entryB,
        }));

        // Closing returns to the list the page's lens really does produce: the
        // other row is listed and the launched entry is not. That exclusion is
        // what made the old fall-through silent.
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Close details' }));
        });
        await expect(shell.getByRole('button', { name: LONG_REF_ROW_TITLE })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', {
            name: 'Replace the duplicated normalizer',
        })).resolves.toBeUndefined();
    });

    it.each(['unclassified transient', 'unclassified transient without work', 'permission', 'disconnected'] as const)('uses the right issue page when the tracker is %s', async mode => {
        const scope = { serverId: 'server-a', accountId: 'fixture-account' };
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const subPath = buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef });
        const id = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const workTitle = 'Shared work that I can read';
        const hasWork = mode !== 'unclassified transient without work';
        let failure: TriageSourceFailureV1 | undefined;
        let published: PluginUiContextEnrichmentV1 | null = null;
        const openSurface = vi.fn();
        const shell = await mountShell({
            subPath, activeSurface: true, accountData: true, publishCurrentUiContext: context => { published = context; }, fixPullRequestState: 'unprojected',
            ...(mode === 'disconnected' ? { noActiveSource: true, noScannedEntries: true }
                : { exactReadFailure: () => failure }),
            detailHost: { openSurface, async executeAction({ action }) {
                if (action === 'tasks.internal.list') return {
                    status: 'ok', scope, undoneOrder: hasWork ? [id] : [], completedOrder: [],
                    todos: hasWork ? [createTodoItemV1({ id, title: workTitle, about: entryRef }, 1)] : [],
                };
            } },
        });
        if (mode !== 'disconnected') {
            await vi.waitFor(async () => { await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined(); });
            failure = { class: mode === 'permission' ? 'permission' : 'transient', code: 'test-source-refusal' };
            await act(async () => { await refreshMountedShell(shell, published); });
        }
        if (mode === 'unclassified transient' || mode === 'unclassified transient without work') {
            await expect(shell.findByRole('button', { name: 'Retry' })).resolves.toBeDefined();
            await expect(shell.queryByRole('heading', { name: workTitle })).resolves.toBeUndefined();
            await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
        } else {
            await expect(shell.findByRole('heading', { name: workTitle })).resolves.toBeDefined();
            await expect(shell.findByRole('button', { name: 'Open the Task' })).resolves.toBeDefined();
            await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
            const recovery = await shell.findByRole('button', { name: mode === 'permission' ? 'Retry' : 'Configure Example forge' });
            if (mode === 'permission') {
                failure = { class: 'transient', code: 'test-source-offline' };
                const reads = currentHarness!.exactReads.length;
                await act(async () => { await shell.press(recovery); });
                await vi.waitFor(() => expect(currentHarness!.exactReads.length).toBeGreaterThan(reads));
                await expect(shell.getByRole('heading', { name: workTitle })).resolves.toBeDefined();
                await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
            } else {
                await act(async () => { await shell.press(recovery); });
                await vi.waitFor(() => expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({
                    view: { pluginId: SOURCE.pluginId, localId: 'settings' },
                })));
            }
        }
    });

    it.each(['issue page', 'missed assignment'] as const)('shows the right launch controls for an open GitHub issue on the %s', async placement => {
        const launches = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>();
        launches.mockRejectedValueOnce(new PluginError({ code: 'unavailable', retryable: true }));
        const repository = GITHUB_OTHER_REPOSITORY_RESPONSE;
        const transport = createStubGithubTransport({ respond(request) {
            switch (new URL(request.url).pathname) {
                case `/repositories/${repository.id}`: return { status: 200, body: repository };
                case '/user': return { status: 200, body: { login: 'colleague' } };
                case `/repos/${repository.full_name}/issues/7`: return { status: 200, body: GITHUB_ISSUE_RESPONSE };
                case `/repos/${repository.full_name}/issues/7/parent`: return { status: 404, body: {} };
                case `/repos/${repository.full_name}/issues/7/sub_issues`:
                case `/repos/${repository.full_name}/issues/7/blocked_by`: return { status: 200, body: [] };
                default: return undefined;
            }
        } });
        const source = { pluginId: GITHUB_TEST_ACCOUNT.service.pluginId, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
        const entryRef = { source, kindId: 'issue', collisionScope: buildGithubCollisionScope(String(repository.id)), entryId: '7' };
        const instance = TriageConfiguredSourceInstanceV1Schema.parse({
            v: 1, instance: { source, sourceInstanceId: INSTANCE }, localInstanceKey: 'github.com',
            binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
            configuration: { v: 1, token: encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'account' } }) },
        });
        const page = await mountShell({
            detailHost: { openNewSession: launches },
            ...(placement === 'missed assignment'
                ? { detailTab: { kind: 'embedded' as const, role: 'workflowMissedEntry', presentation: 'content' as const } }
                : { subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef }) }),
            activeSurface: true, accountData: true, noScannedEntries: true, automaticDemandOnly: true,
            launchInput: buildTriageEntryDetailLaunchInput({
                entryRef, sourceInstance: instance.instance,
            }) as unknown as JsonValue,
            exactSource: { instance, descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
                executeGet: async (_operation, request) => {
                    const result = await getGithubTriageEntry(request, transport.context);
                    // The fixture crosses this provider boundary in-process; the Action wire carries JSON.
                    return TriageGetResultV1Schema.parse(JSON.parse(JSON.stringify(result)));
                },
            },
        });
        if (placement === 'missed assignment') {
            await expect(page.findByRole('button', { name: 'Fix' })).resolves.toBeDefined();
            expect(launches).not.toHaveBeenCalled();
            await expect(page.queryByRole('button', { name: 'Ask' })).resolves.toBeUndefined();
            await expect(page.queryByRole('button', { name: 'More actions' })).resolves.toBeUndefined();
            expect(currentHarness?.exactReads).toEqual(expect.arrayContaining([
                expect.objectContaining({ entryRef, sourceInstanceId: INSTANCE }),
            ]));
            const fix = await vi.waitFor(async () => {
                const button = await page.getByRole('button', { name: 'Fix' });
                expect(button.state?.disabled).not.toBe(true);
                return button;
            });
            await act(async () => { await page.press(fix); });
            await vi.waitFor(() => expect(launches).toHaveBeenCalledOnce());
            expect(launches.mock.calls[0]?.[0].request).toMatchObject({
                postCreateAction: { input: { entryRef, sourceInstanceId: INSTANCE, take: { kind: 'outside' } } },
            });
            await pressGraphButton(page, 'Fix');
            await vi.waitFor(() => expect(launches).toHaveBeenCalledTimes(2));
            return;
        }
        await expect(page.findByRole('button', { name: 'Ask' })).resolves.toBeDefined();
        await expect(page.findByRole('button', { name: 'Fix options' })).resolves.toBeDefined();
        await pressGraphButton(page, 'More actions');
        await expect(page.findByRole('menuitem', { name: 'Orchestrate this' })).resolves.toBeDefined();
    });

    it.each([
        { status: 429, code: 'github_rate_limited', keepsDraft: true },
        { status: 503, code: 'github_server_error', keepsDraft: true },
        { status: 403, code: 'github_forbidden', keepsDraft: false },
    ])('settles an open GitHub issue with an unsent comment after $code', async ({ status, code, keepsDraft }) => {
        const repository = GITHUB_OTHER_REPOSITORY_RESPONSE;
        const issuePath = `/repos/${repository.full_name}/issues/7`;
        const opened = 'The already-read GitHub issue body';
        let issueStatus = 200;
        let latestRead: ReturnType<typeof TriageGetResultV1Schema.parse> | undefined;
        let exactReads = 0;
        let published: PluginUiContextEnrichmentV1 | null = null;
        const transport = createStubGithubTransport({ respond(request) {
            switch (new URL(request.url).pathname) {
                case `/repositories/${repository.id}`: return { status: 200, body: repository };
                case '/user': return { status: 200, body: { login: 'colleague' } };
                case issuePath: return issueStatus === 200 ? { status: 200, body: GITHUB_ISSUE_RESPONSE }
                    : { status: issueStatus, headers: { 'x-github-request-id': 'read-17' }, body: { message: 'Issue read refused' } };
                case `${issuePath}/parent`: return { status: 404, body: {} };
                case `${issuePath}/sub_issues`:
                case `${issuePath}/blocked_by`: return { status: 200, body: [] };
                default: return undefined;
            }
        } });
        const source = { pluginId: GITHUB_TEST_ACCOUNT.service.pluginId, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
        const entryRef = { source, kindId: 'issue', collisionScope: buildGithubCollisionScope(String(repository.id)), entryId: '7' };
        const instance = TriageConfiguredSourceInstanceV1Schema.parse({
            v: 1, instance: { source, sourceInstanceId: INSTANCE }, localInstanceKey: 'github.com',
            binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
            configuration: { v: 1, token: encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'account' } }) },
        });
        const shell = await mountShell({
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef }),
            activeSurface: true, accountData: true, noScannedEntries: true, explicitOpen: true,
            publishCurrentUiContext: context => { published = context; },
            exactSource: { instance, descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
                async executeGet(_operation, request) {
                    exactReads++;
                    // The source Action can already be rate-limited before attempting another HTTP request.
                    latestRead = issueStatus === 429
                        ? { kind: 'unresolved', localRef: request.localRef,
                            failure: { class: 'rateLimit', code: 'github_rate_limited' } }
                        : TriageGetResultV1Schema.parse(JSON.parse(JSON.stringify(await getGithubTriageEntry(request, transport.context))));
                    return latestRead;
                },
                // The fixture renders the public composer that GitHub uses, without fetching comments unrelated to the exact read.
                renderDetail(input) {
                    const { observation } = TriageDetailSurfaceInputV1Schema.parse(input);
                    return <><Text value={opened} /><TriageSourceCommentComposer sourceName="GitHub"
                        action={{ pluginId: source.pluginId, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate }}
                        buildInput={body => ({ body })} internal={{ anchor: observation.entryRef }} /></>;
                },
            },
        });
        await vi.waitFor(() => expect(document.body.textContent).toContain(opened));
        const entityLabel = () => published?.entity?.label;
        expect.soft(entityLabel()).toBe(GITHUB_ISSUE_RESPONSE.title);
        const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="triage-source-comment-card"] textarea');
        if (editor === null) throw new Error('The source comment editor did not open');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Keep this unsent comment');
            editor.dispatchEvent(new Event('input', { bubbles: true }));
        });
        issueStatus = status;
        await act(async () => { await refreshMountedShell(shell, published); });
        await vi.waitFor(() => expect(latestRead).toMatchObject({ kind: 'unresolved', failure: { code } }));
        const retry = await shell.findByRole('button', { name: 'Retry' });
        if (keepsDraft) {
            expect.soft(entityLabel()).toBe(GITHUB_ISSUE_RESPONSE.title);
            expect.soft(document.body.textContent).toContain(opened);
            expect.soft(editor.isConnected).toBe(true);
            expect.soft(editor.value).toBe('Keep this unsent comment');
            expect.soft(document.body.textContent).toContain('Last read');
            expect.soft(document.body.textContent).not.toContain('These details could not be read');
            expect(document.body.textContent).not.toContain('they may be out of date');
            const readsBeforeRetry = exactReads;
            await act(async () => { await shell.press(retry); });
            await vi.waitFor(() => expect(exactReads).toBe(readsBeforeRetry + 1));
            await expect(shell.getByText(opened)).resolves.toBeDefined();
            expect(editor.isConnected).toBe(true);
        } else {
            await expect(shell.queryByText(opened)).resolves.toBeUndefined();
            expect(editor.isConnected).toBe(false);
        }
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Details' })); });
        expect(document.body.textContent).toContain(code);
        if (status === 503) expect(document.body.textContent).toContain('read-17');
    });

    it('shows authorized work when the reader’s own GitHub connection gets an issue HTTP 404', async () => {
        const repository = GITHUB_REPOSITORY_RESPONSE;
        const issuePath = `/repos/${repository.full_name}/issues/7`;
        const transport = createStubGithubTransport({ respond(request) {
            switch (new URL(request.url).pathname) {
                case `/repositories/${repository.id}`: return { status: 200, body: repository };
                case '/user': return { status: 200, body: { login: 'colleague' } };
                case issuePath: return { status: 404, headers: { 'content-type': 'application/json' }, body: {
                    message: 'Not Found',
                    documentation_url: 'https://docs.github.com/rest/issues/issues#get-an-issue',
                    status: '404',
                } };
                default: return undefined;
            }
        } });
        const source = { pluginId: GITHUB_TEST_ACCOUNT.service.pluginId, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
        const entryRef = { source, kindId: 'issue', collisionScope: buildGithubCollisionScope(String(repository.id)), entryId: '7' };
        const token = encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'account' } });
        if (token === null) throw new Error('Invalid GitHub test configuration');
        const instance = TriageConfiguredSourceInstanceV1Schema.parse({
            v: 1, instance: { source, sourceInstanceId: INSTANCE }, localInstanceKey: 'github.com',
            binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
            configuration: { v: 1, token },
        });
        const id = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const workTitle = 'Shared work that I can read without GitHub access';
        let exactResult: TriageGetResultV1 | undefined;
        const shell = await mountShell({
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef }),
            activeSurface: true, accountData: true, noScannedEntries: true,
            exactSource: { instance, descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
                executeGet: async (_operation, request) => {
                    exactResult = await getGithubTriageEntry(request, transport.context);
                    return exactResult;
                },
            },
            detailHost: { async executeAction({ action }) {
                if (action === 'tasks.internal.list') return {
                    status: 'ok', scope: { serverId: 'server-a', accountId: 'fixture-account' },
                    undoneOrder: [id], completedOrder: [],
                    todos: [createTodoItemV1({ id, title: workTitle, about: entryRef }, 1)],
                };
            } },
        });
        await vi.waitFor(() => expect(transport.requests.some(request => new URL(request.url).pathname === issuePath)).toBe(true));
        await expect(shell.findByRole('heading', { name: workTitle })).resolves.toBeDefined();
        expect(exactResult).toMatchObject({ kind: 'unresolved', failure: { class: 'permission', code: 'github_not_found' } });
        expect(exactResult).not.toHaveProperty('failure.signIn');
        await expect(shell.findByRole('button', { name: 'Retry' })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Manage sources' })).resolves.toBeUndefined();
    });

    it('shows authorized work when the reader’s own Linear connection gets an issue GraphQL error', async () => {
        let issueRequested = false;
        const transport = linearHost(({ operationName }) => {
            if (operationName === 'LinearViewer') return { data: { viewer: { id: 'viewer-1' } } };
            if (operationName === 'LinearIssue') {
                issueRequested = true;
                return { data: null, errors: [inaccessibleIssueError] };
            }
            throw new Error(`Unexpected Linear test operation: ${operationName}`);
        });
        const instance = TriageConfiguredSourceInstanceV1Schema.parse(linearInstance);
        const source = instance.instance.source;
        const declaration = LINEAR_PLUGIN.manifest.contributes.targetedPluginContributions.find(({ id }) => id === source.localId);
        const admitted = admitTriageSourceDescriptorV1(declaration?.descriptor);
        if (!admitted.ok) throw new Error(`Invalid Linear test descriptor: ${admitted.reason}`);
        const entryRef = { source, ...linearLocalRef };
        const id = 'a53badec-991d-4c1a-8747-078c17d09b5f';
        const workTitle = 'Shared work that I can read without Linear access';
        let exactResult: TriageGetResultV1 | undefined;
        const shell = await mountShell({
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: entryRef }),
            activeSurface: true, accountData: true, noScannedEntries: true,
            exactSource: { instance, descriptor: admitted.descriptor,
                executeGet: async (_operation, request) => {
                    exactResult = await getLinearEntry(request, transport.context);
                    return exactResult;
                },
            },
            detailHost: { async executeAction({ action }) {
                if (action === 'tasks.internal.list') return {
                    status: 'ok', scope: { serverId: 'server-a', accountId: 'fixture-account' },
                    undoneOrder: [id], completedOrder: [],
                    todos: [createTodoItemV1({ id, title: workTitle, about: entryRef }, 1)],
                };
            } },
        });
        await vi.waitFor(() => expect(issueRequested).toBe(true));
        await expect(shell.findByRole('heading', { name: workTitle })).resolves.toBeDefined();
        expect(exactResult).toMatchObject({ kind: 'unresolved', failure: { class: 'permission', code: 'linear/notFoundUnverified' } });
        await expect(shell.findByRole('button', { name: 'Retry' })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Manage sources' })).resolves.toBeUndefined();
    });

    it('says the source contributes no detail view rather than mounting nothing', async () => {
        const shell = await mountShell({ contributesDetail: false });

        await openTheRow(shell);

        await expect(shell.getByText('This source has no detail view')).resolves.toBeDefined();
        await expect(shell.queryByText(DETAIL_BODY_TEXT)).resolves.toBeUndefined();
    });
});


// Substitute the host's held-action binding. Preview and writes still reach the Task graph fixture.
const graphHeldHosts = new WeakMap<PluginUiHostApi, PluginUiHostApi>();
function heldGraphDeleteHost(host: PluginUiHostApi, admittedHost: TaskGraphFixture['host'], onHeld: () => boolean | void): PluginUiHostApi {
    const existing = graphHeldHosts.get(host);
    if (existing !== undefined) return existing;
    const executeAction: PluginUiHostApi['executeAction'] = async (action, input, options) => {
        if (action !== TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 || options?.onHeld === undefined) {
            return host.executeAction(action, input, options);
        }
        if (onHeld() === false) throw declinedGraphDelete();
        let finish!: (value: 'sent' | 'dropped') => void;
        const decision = new Promise<'sent' | 'dropped'>(resolve => { finish = resolve; });
        options.onHeld({
            send: () => finish('sent'), drop: () => finish('dropped'), decision,
            presentActionFailure: (...args) => {
                if (host.presentActionFailure === undefined) throw new Error('Missing host failure presentation');
                return host.presentActionFailure(...args);
            },
            notify: message => { void admittedHost.notify(message); },
        });
        if (await decision === 'dropped') throw declinedGraphDelete();
        return admittedHost.executeAction(action, input);
    };
    const binding = { ...host, executeAction };
    graphHeldHosts.set(host, binding);
    return binding;
}

function declinedGraphDelete() {
    return new PluginError({ code: 'denied', diagnostics: [
        { severity: 'error', code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, message: 'Declined' },
    ] });
}

it.each([
    { title: 'Workflow-started Task', startedByWorkflowRunId: 'fix-issue' },
    { title: 'Hand-started Task', startedByWorkflowRunId: undefined },
])('keeps the Runs list and start button on a mounted $title', async ({ title, startedByWorkflowRunId }) => {
    const task = { ...createTodoItemV1({ id: 'work', title }, 1), state: 'started' as const,
        ...(startedByWorkflowRunId === undefined ? {} : { startedByWorkflowRunId }) };
    const graph = await graphFixture({ rows: new Map([['todo.work', { value: task, version: 1 }]]) });
    const start = vi.fn();
    const page = await openGraphPage(graph, 'work', { activeSurface: true, taskInventory: true,
        renderWorkflowRunsForSubject: props => 'runId' in props
            ? <Text value={`Started by ${props.runId}`} />
            : <>
                <Text value="Earlier Run" />
                {props.start && <Button title="Run a Workflow" onPress={start} />}
            </>,
    });

    await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
    if (startedByWorkflowRunId === undefined) {
        await expect(page.queryByText('Started by fix-issue')).resolves.toBeUndefined();
    } else {
        await vi.waitFor(async () => expect(await page.queryByText(`Started by ${startedByWorkflowRunId}`)).toBeDefined());
    }
    await vi.waitFor(async () => expect(await page.queryByText('Earlier Run')).toBeDefined());
    const button = await page.findByRole('button', { name: 'Run a Workflow' });
    await act(async () => { await page.press(button); });
    expect(start).toHaveBeenCalledOnce();
});

async function openGraphPage(taskGraph: TaskGraphFixture, id: string, options: {
    selection?: ReturnType<TaskGraphFixture['ref']>;
    readSession?: PluginUiTestkitHostHandlers['readSession'];
    pluginVersion?: string;
    watchSession?: PluginUiTestkitHostHandlers['watchSession'];
    renderSessionQuestion?: PluginUiPresentationHost['renderSessionQuestion'];
    renderSessionPart?: PluginUiPresentationHost['renderSessionPart'];
    query?: string;
    taskInventory?: boolean;
    taskPin?: Readonly<{ entryRef: ReturnType<TaskGraphFixture['ref']>; title: string }>;
    watchAccountData?: PluginUiDataClient['watchAccountData'];
    wrapAccountKv?: (kv: AccountKvService) => AccountKvService;
    onOpenTaskGraphDestination?: (subPath: string) => void;
    explicitOpen?: () => boolean;
    executeAction?: (request: PluginUiTestkitExecuteActionInput) => Promise<JsonValue | undefined>;
    presentActionFailure?: PluginUiTestkitHostHandlers['presentActionFailure'];
    selectActionInput?: PluginUiTestkitHostHandlers['selectActionInput'];
    subPath?: string;
    scope?: ReturnType<typeof createTriageEphemeralSharedScopeFixture>;
    holdDelete?: true | (() => boolean | void);
    openNewSession?: PluginUiTestkitHostHandlers['openNewSession'];
    onNotification?: (notification: Readonly<{ message: string; severity?: string }>) => void;
    onHarness?: (harness: ReturnType<typeof createHarness>) => void;
    publishCurrentUiContext?: (context: PluginUiContextEnrichmentV1 | null) => void;
    activeSurface?: boolean;
    renderTaskPersonTop?: OwnHost['renderTaskPersonTop'];
    renderWorkflowRunsForSubject?: OwnHost['renderWorkflowRunsForSubject'];
    hostedDetail?: boolean;
    namedSource?: NamedSourceFixture;
    taskShareSheet?: OwnHost['taskShareSheet'];
    discussionTask?: ReturnType<TaskGraphFixture['ref']>;
    launchInput?: JsonValue;
    taskPageChrome?: boolean;
    parentMenu?: boolean;
    exactPullRequestState?: () => 'open' | 'merged' | 'closed';
} = {}) {
    return await mountShell({ taskGraph, taskInventory: options.taskInventory ?? (options.query !== undefined), taskPin: options.taskPin, sharedTask: true, hostedDetail: options.hostedDetail, namedSource: options.namedSource, renderTaskPersonTop: options.renderTaskPersonTop, parentMenu: options.parentMenu, activeSurface: options.activeSurface, accountData: true, noScannedEntries: options.exactPullRequestState === undefined,
        discussionTask: options.discussionTask,
        renderWorkflowRunsForSubject: options.renderWorkflowRunsForSubject,
        taskShareSheet: options.taskShareSheet,
        taskPageChrome: options.taskPageChrome,
        launchInput: options.discussionTask === undefined ? options.launchInput : buildTriageEntryDetailLaunchInput({
            entryRef: options.discussionTask,
            sourceInstance: { source: options.discussionTask.source,
                sourceInstanceId: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId },
        }) as unknown as JsonValue,
        exactPullRequestState: options.exactPullRequestState,
        automaticDemandOnly: options.query === undefined && options.exactPullRequestState === undefined,
        watchAccountData: options.watchAccountData,
        wrapAccountKv: options.wrapAccountKv,
        readSession: options.readSession,
        renderSessionQuestion: options.renderSessionQuestion,
        renderSessionPart: options.renderSessionPart,
        graphPageScope: options.scope,
        pluginVersion: options.pluginVersion,
        explicitOpen: options.explicitOpen,
        holdGraphDelete: options.holdDelete === true ? () => undefined : options.holdDelete,
        subPath: options.subPath ?? buildTriageRouteSubPathV1({
            ...(taskGraph.viewer.accountId === 'guest' ? TRIAGE_ROUTE_DEFAULT_LENS_V1 : TRIAGE_MY_TASKS_ROUTE_LENS_V1),
            ...(options.query === undefined ? {} : { filters: { ...TRIAGE_MY_TASKS_ROUTE_LENS_V1.filters, tasks: 'everyone' } }),
            query: options.query ?? '',
            selection: options.query === undefined ? options.selection ?? taskGraph.ref(id) : null,
        }),
        onNotification: options.onNotification,
        onHarness: options.onHarness,
        publishCurrentUiContext: options.publishCurrentUiContext,
        detailHost: { executeAction: options.executeAction, presentActionFailure: options.presentActionFailure,
            watchSession: options.watchSession,
            ...(options.openNewSession === undefined ? {} : { openNewSession: options.openNewSession }),
            selectActionInput: options.selectActionInput,
            ...(options.onOpenTaskGraphDestination === undefined ? {} : {
            openSurface: ({ subPath }) => { if (subPath !== undefined) options.onOpenTaskGraphDestination?.(subPath); },
        }) },
    });
}

it.each([
    {
        about: { source: { pluginId: GITHUB_TEST_ACCOUNT.service.pluginId, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 },
            kindId: 'issue', collisionScope: buildGithubCollisionScope('8815'), entryId: '127' },
        displayName: 'GitHub',
        label: 'GitHub · #127',
        hostedDetail: true,
    },
    {
        about: { source: { pluginId: 'acme.unknown', localId: 'issues' }, kindId: 'issue', collisionScope: 'acme', entryId: '127' },
        displayName: undefined,
        label: '#127',
        hostedDetail: false,
    },
    {
        about: { ...linearLocalRef, source: linearInstance.instance.source, entryId: 'a53badec-991d-4c1a-8747-078c17d09b5f' },
        displayName: 'Linear',
        label: 'Linear',
        hostedDetail: false,
    },
])('shows $label as plain text on the recipient’s shared Task', async ({ about, displayName, label, hostedDetail }) => {
    const title = 'Shared issue work';
    const graph = await graphFixture({ childOnly: true, access: 'view', rows: new Map([
        ['todo.old', { value: createTodoItemV1({ id: 'old', title, about }, 1), version: 1 }],
    ]) });
    const page = await openGraphPage(graph, 'old', { activeSurface: true, hostedDetail, taskInventory: true,
        ...(displayName === undefined ? {} : { namedSource: { source: about.source, displayName } }) });

    await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
    expect(graph.requests.some(request => request.startsWith('GET /v1/tasks/') && request.endsWith('/old'))).toBe(true);
    await vi.waitFor(async () => expect(await page.queryByText(label)).toBeDefined());
    await expect(page.queryByRole('button', { name: label })).resolves.toBeUndefined();
    await expect(page.queryByRole('link', { name: label })).resolves.toBeUndefined();
    expect(currentHarness?.exactReads.filter(read => read.entryRef.source.pluginId === about.source.pluginId)).toEqual([]);
});

it.each([
    { target: 'Task', refusal: undefined },
    { target: 'Task', refusal: 'task_access_denied' },
    { target: 'Task', refusal: 'signed_out' },
    { target: 'outside issue', refusal: undefined },
    { target: 'outside issue', refusal: 'deployment_access_denied' },
])('retains the open $target on transport loss and settles the next answer ($refusal)', async ({ target, refusal }) => {
    const graph = target === 'Task' ? await graphFixture() : null;
    const body = graph === null ? DETAIL_BODY_TEXT : 'Already read Task notes';
    const listeners = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
    let published: PluginUiContextEnrichmentV1 | null = null;
    let failure: string | undefined;
    let reads = 0;
    let notesDraft: HTMLTextAreaElement | null = null;
    const executeAction = async ({ action }: PluginUiTestkitExecuteActionInput) => {
        if (action !== TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) return undefined;
        reads++;
        if (failure !== undefined) throw new PluginError({ code: failure });
        return undefined;
    };
    const options = {
        activeSurface: true,
        hostedDetail: true,
        watchAccountData: (async (selection, listener) => {
            // Ordinary Home reconnects wake Task data watches even if catch-up has no collection changes.
            if (selection.kind === 'internalTasks') listeners.add(listener);
            return { dispose() { listeners.delete(listener); } };
        }) satisfies PluginUiDataClient['watchAccountData'],
        publishCurrentUiContext: (context: PluginUiContextEnrichmentV1 | null) => { published = context; },
    };
    try {
        if (graph !== null) graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), notes: body };
        const page = graph === null ? await mountShell({ ...options, accountData: true, noScannedEntries: true,
            explicitOpen: true,
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                selection: { source: SOURCE, kindId: 'issue', collisionScope: 'example/repository', entryId: '17' } }),
            detailHost: { executeAction },
        }) : await openGraphPage(graph, 'old', { ...options, taskInventory: true, executeAction });
        await vi.waitFor(() => expect(document.body.textContent).toContain(body));
        if (graph !== null && refusal === undefined) {
            await pressGraphButton(page, 'Edit title and notes');
            notesDraft = document.querySelector<HTMLTextAreaElement>('[data-testid="' + TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1 + '"] textarea[aria-label="Notes"]');
            if (notesDraft === null) throw new Error('Task Notes editor did not open');
            const editor = notesDraft;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Unsaved notes');
                editor.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        const readCount = reads;
        expect(readCount).toBe(1);

        failure = 'server_unreachable';
        await act(async () => { await refreshMountedShell(page, published); });
        await vi.waitFor(() => expect(reads).toBe(readCount + 1));
        await act(async () => {});
        if (notesDraft === null) {
            expect.soft(document.body.textContent).toContain(body);
        } else {
            expect(notesDraft.isConnected).toBe(true);
            expect(notesDraft.value).toBe('Unsaved notes');
        }
        expect.soft(document.body.textContent).toContain('they may be out of date');

        failure = refusal;
        await act(async () => { for (const listener of listeners) listener(); });
        await vi.waitFor(() => expect(reads).toBe(readCount + 2));
        if (refusal === undefined) {
            await vi.waitFor(() => expect(document.body.textContent).not.toContain('they may be out of date'));
            if (notesDraft === null) expect(document.body.textContent).toContain(body);
            else {
                expect(notesDraft.isConnected).toBe(true);
                expect(notesDraft.value).toBe('Unsaved notes');
            }
        } else {
            await vi.waitFor(() => expect(document.body.textContent).not.toContain(body));
        }
        expect(document.body.textContent).not.toContain('they may be out of date');
        expect(reads).toBe(readCount + 2);
    } finally { await graph?.kit.dispose(); }
});

it('keeps already-read Task notes and Retry after a Home HTTP 503', async () => {
    const graph = await graphFixture();
    let published: PluginUiContextEnrichmentV1 | null = null;
    const notes = 'Already read Task notes before Home HTTP 503';
    try {
        graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), notes };
        const page = await openGraphPage(graph, 'destination', { hostedDetail: true, activeSurface: true,
            publishCurrentUiContext: context => { published = context; } });
        await vi.waitFor(() => expect(document.body.textContent).toContain(notes));
        const entityLabel = () => published?.entity?.label;
        expect(entityLabel()).toBe('Destination job');
        graph.network.readStatus = 503;
        await act(async () => { await refreshMountedShell(page, published); });
        await expect(page.findByRole('button', { name: 'Retry' })).resolves.toBeDefined();
        // The tab keeps the Task's name, and the failure is one line, not a page that denies the details.
        expect.soft(entityLabel()).toBe('Destination job');
        expect.soft(document.body.textContent).not.toContain('These details could not be read');
        expect.soft(document.body.textContent).toContain('Last read');
        expect.soft(document.body.textContent).toContain(notes);
        expect(document.body.textContent).not.toContain('they may be out of date');
    } finally { await graph.kit.dispose(); }
});

it('preserves stored Task Notes when saving after a width change and fresh detail mount', async () => {
    const graph = await graphFixture();
    const notes = 'Keep **these notes**.  \n\n- And this line.\n';
    const edits: ReturnType<typeof TriageEditTaskActionInputV1Schema.parse>[] = [];
    const open = () => openGraphPage(graph, 'old', { executeAction: async ({ action, input }) => {
        if (action === TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1) edits.push(TriageEditTaskActionInputV1Schema.parse(input));
        return undefined; // Delegate to the fixture's real source action and stored Task writer.
    } });
    const edit = async (page: Awaited<ReturnType<typeof open>>) => {
        await pressGraphButton(page, 'Edit title and notes');
        return document.querySelector<HTMLTextAreaElement>(`[data-testid="${TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1}"] textarea[aria-label="Notes"]`);
    };
    try {
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), notes };
        const wide = await open();
        await measureFillRegion(1280);
        const firstEditor = await edit(wide);
        expect(firstEditor?.value).toBe(notes);
        await measureFillRegion(390);
        // Exercise the fresh-detail case even when the shell happens to retain its detail.
        await act(async () => { await wide.dispose(); });
        const narrow = await open();
        await measureFillRegion(390);
        const remountedEditor = await edit(narrow);
        expect(remountedEditor?.value).toBe(notes);
        expect(remountedEditor).not.toBe(firstEditor);
        await pressGraphButton(narrow, 'Save changes');
        expect(edits).toEqual([]);
        expect(graph.readStored('old').notes).toBe(notes);

        await edit(narrow);
        const title = document.querySelector<HTMLInputElement>(`[data-testid="${TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1}"] input[aria-label="Title"]`)!;
        expect(title.value).toBe('Existing task');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Renamed task');
            title.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await pressGraphButton(narrow, 'Save changes');
        expect(edits.map(({ fields, expectedVersion }) => ({ fields, expectedVersion })))
            .toEqual([{ fields: { title: 'Renamed task' }, expectedVersion: 1 }]);
        expect(graph.readStored('old')).toMatchObject({ title: 'Renamed task', notes });
    } finally { await graph.kit.dispose(); }
});

describe.each(['list', 'address', 'discussion'] as const)('Task Notes resize from the %s', entryPoint => {
    it.each([
        { start: 1280, end: 390, operation: 'read' },
        { start: 390, end: 1280, operation: 'read' },
        { start: 1280, end: 390, operation: 'cancel' },
        { start: 390, end: 1280, operation: 'save' },
    ] as const)('keeps the mounted Notes for $operation from $start to $end', async ({ start, end, operation }) => {
        const graph = await graphFixture();
        const notes = 'Stored Task Notes.';
        const draft = 'Unsaved Task Notes.  \n';
        const edits: ReturnType<typeof TriageEditTaskActionInputV1Schema.parse>[] = [];
        const nextRead = Promise.withResolvers<void>();
        let exactReads = 0;
        let resizing = false;
        const kit: typeof graph.kit = { ...graph.kit, invokeAction: async (...call: Parameters<typeof graph.kit.invokeAction>) => {
            if (call[0] === 'internal/tasks/get-v1') {
                exactReads += 1;
                if (resizing) await nextRead.promise;
            }
            return graph.kit.invokeAction(...call);
        } };
        const notesSection = () => document.querySelector(`[data-testid="${TRIAGE_TASK_STORY_TEST_ID_V1}:notes"]`);
        const editor = () => notesSection()?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]');
        try {
            graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), notes };
            const page = await openGraphPage({ ...graph, kit }, 'old', {
                query: entryPoint === 'list' ? 'Existing task' : undefined,
                discussionTask: entryPoint === 'discussion' ? graph.ref('old') : undefined,
                taskPageChrome: true,
                executeAction: async ({ action, input }) => {
                    if (action === TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1) edits.push(TriageEditTaskActionInputV1Schema.parse(input));
                    return undefined;
                },
            });
            async function measure(width: number) {
                if (entryPoint !== 'discussion') return measureFillRegion(width);
                // The qualified launch uses DetailPage's outer layout and has no Collection stage.
                let node = notesSection()?.parentElement ?? null;
                let layout: LayoutHandler | undefined;
                while (node !== null) {
                    const handler: unknown = Reflect.get(node, '__reactLayoutHandler');
                    if (typeof handler === 'function') layout = handler as LayoutHandler;
                    node = node.parentElement;
                }
                expect(layout).toBeDefined();
                await act(async () => { layout!({ nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } } }); });
            }
            if (entryPoint === 'list') {
                await measure(start);
                await pressGraphButton(page, 'Existing task');
            }
            await vi.waitFor(() => expect(notesSection()?.textContent).toContain(notes));
            await measure(start);
            const pinned = () => document.querySelector('[data-testid="triage-detail-footer"]') !== null;
            expect(pinned()).toBe(start === 390);
            const sectionBefore = notesSection();
            let editorBefore: HTMLTextAreaElement | undefined | null;
            if (operation !== 'read') {
                await pressGraphButton(page, 'Edit title and notes');
                editorBefore = editor();
                expect(editorBefore?.value).toBe(notes);
                await act(async () => {
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editorBefore, draft);
                    editorBefore!.dispatchEvent(new Event('input', { bubbles: true }));
                });
                expect(editor()?.value).toBe(draft);
            }
            const readsBeforeResize = exactReads;
            expect(readsBeforeResize).toBeGreaterThan(0);
            resizing = true;
            await measure(end);
            expect(pinned()).toBe(end === 390);
            if (operation === 'read') expect(notesSection()?.textContent).toContain(notes);
            else expect(editor()?.value).toBe(draft);
            expect(notesSection()).toBe(sectionBefore);
            if (operation !== 'read') expect(editor()).toBe(editorBefore);
            expect(exactReads).toBe(readsBeforeResize);
            resizing = false;
            nextRead.resolve();
            if (operation === 'cancel') {
                await pressGraphButton(page, 'Cancel');
                expect(editor()).toBeNull();
                expect(notesSection()?.textContent).toContain(notes);
                await pressGraphButton(page, 'Edit title and notes');
                expect(editor()?.value).toBe(notes);
                await pressGraphButton(page, 'Cancel');
            } else if (operation === 'save') {
                await pressGraphButton(page, 'Save changes');
                await vi.waitFor(() => expect(notesSection()?.textContent).toContain(draft.trim()));
                expect(editor()).toBeNull();
            }
            expect(edits.map(({ fields, expectedVersion }) => ({ fields, expectedVersion })))
                .toEqual(operation === 'save' ? [{ fields: { body: draft }, expectedVersion: 1 }] : []);
            expect(graph.readStored('old').notes).toBe(operation === 'save' ? draft : notes);
        } finally { nextRead.resolve(); await graph.kit.dispose(); }
    });
});

const missingWords = 'The date is missing.';
const missingField = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What’s missing?"]');

async function fillWhatIsMissing(words = missingWords) {
    const field = await vi.waitFor(() => {
        const found = missingField();
        expect(found).not.toBeNull();
        return found!;
    });
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

async function writeWhatIsMissing(page: Awaited<ReturnType<typeof openGraphPage>>, button = 'Open it again') {
    await fillWhatIsMissing();
    await pressGraphButton(page, button);
}

it.each(['save', 'version conflict'] as const)('keeps a Discussion Task editor across Details remounts until %s', async ending => {
    const graph = await graphFixture();
    const shared = createTriageEphemeralSharedScopeOriginFixture();
    const edits: ReturnType<typeof TriageEditTaskActionInputV1Schema.parse>[] = [];
    const editorRoot = () => document.querySelector(`[data-testid="${TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1}"]`);
    const title = () => editorRoot()?.querySelector<HTMLInputElement>('input[aria-label="Title"]');
    const notes = () => editorRoot()?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]');
    const originalWidth = window.innerWidth;
    const mount = async (id: string, width: number) => {
        window.innerWidth = width;
        window.dispatchEvent(new Event('resize'));
        const page = await mountShell({
            taskGraph: graph, sharedTask: true, accountData: true, noScannedEntries: true,
            localNavigation: true, hostedDetail: true,
            detailTab: {
                kind: 'destination', container: 'detailsTab',
                destination: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: triageProtocol.TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1 },
                instanceKey: triageProtocol.buildTriageEntryRouteSegmentV1(graph.ref(id)),
            },
            graphPageScope: shared.forExecutionOrigin(`${id}:${width}`),
            detailHost: { executeAction: async ({ action, input }) => {
                if (action === TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1) edits.push(TriageEditTaskActionInputV1Schema.parse(input));
                return undefined; // Use the fixture's real source action and versioned Task writer.
            } },
        });
        await vi.waitFor(async () => {
            expect(editorRoot() ?? await page.queryByRole('button', { name: 'Edit title and notes' })).toBeTruthy();
        });
        return page;
    };
    const close = async (page: PluginUiTestkit) => {
        mounted.splice(mounted.indexOf(page), 1);
        await act(async () => { await page.dispose(); });
        expect(editorRoot()).toBeNull();
    };
    const enter = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
        const prototype = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const typedTitle = 'Rename from the draft';
    const typedNotes = 'Unsaved **notes**.  \n';
    const writeDraft = async (page: PluginUiTestkit) => {
        await pressGraphButton(page, 'Edit title and notes');
        await act(async () => {
            enter(title()!, typedTitle);
            enter(notes()!, typedNotes);
        });
    };
    const expectDraft = () => {
        expect(title()?.value).toBe(typedTitle);
        expect(notes()?.value).toBe(typedNotes);
    };
    try {
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), notes: 'Stored notes' };
        let page = await mount('old', 1440);
        await writeDraft(page);
        expectDraft();
        if (ending === 'version conflict') {
            graph.rows.set('todo.old', { version: 2, value: { ...graph.readStored('old'), notes: 'A newer edit' } });
        }
        // The App changes the Details frame, disposing the surface while retaining the tab address.
        for (const width of [390, 1440]) {
            const previousEditor = editorRoot();
            await close(page);
            page = await mount('old', width);
            expect(editorRoot()).not.toBe(previousEditor);
            expectDraft();
        }

        await close(page);
        const other = await mount('destination', 390);
        expect(editorRoot()).toBeNull();
        await pressGraphButton(other, 'Edit title and notes');
        expect(title()?.value).toBe(graph.readStored('destination').title);
        await pressGraphButton(other, 'Cancel');
        await close(other);

        page = await mount('old', 390);
        expectDraft();
        await pressGraphButton(page, 'Save changes');
        expect(edits.map(({ fields, expectedVersion }) => ({ fields, expectedVersion })))
            .toEqual([{ fields: { title: typedTitle, body: typedNotes }, expectedVersion: 1 }]);
        if (ending === 'version conflict') {
            expect(graph.readStored('old').notes).toBe('A newer edit');
            expectDraft();
        } else {
            expect(graph.readStored('old')).toMatchObject({ title: typedTitle, notes: typedNotes });
            expect(editorRoot()).toBeNull();
            await close(page);
            page = await mount('old', 1440);
            expect(editorRoot()).toBeNull();
            await pressGraphButton(page, 'Edit title and notes');
            await act(async () => { enter(notes()!, 'Discard these words'); });
        }
        await pressGraphButton(page, 'Cancel');
        await close(page);
        await mount('old', 1440);
        expect(editorRoot()).toBeNull();
        expect(edits).toHaveLength(1);
    } finally {
        window.innerWidth = originalWidth;
        window.dispatchEvent(new Event('resize'));
        shared.retire();
        await graph.kit.dispose();
    }
});

function startGraphTaskWithPi(graph: TaskGraphFixture, id: string) {
    const { parentId: _parent, ...task } = graph.readStored(id);
    graph.rows.get(`todo.${id}`)!.value = {
        ...task, state: 'started', assignee: { kind: 'session', sessionId: 'session' },
        linkedSessions: { session: { title: 'Pi work', linkedAt: 2 } },
        claimedAt: 2, attemptBinding: { sessionId: 'session' },
    };
}

function graphPiSession(failed = false): NonNullable<PluginUiTestkitHostHandlers['readSession']> {
    return ({ sessionId }) => ({
        sessionId, title: 'Pi work', agent: { agentId: 'pi', displayName: 'Pi' },
        lifecycle: failed ? 'failed' : 'active', runtime: 'waiting', operational: 'ready',
        workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
        settled: true, pendingPermissions: [],
    });
}

describe.each([
    { layout: 'wide', hostedDetail: true },
    { layout: 'pinned phone foot', hostedDetail: false },
])('Task Start in the $layout', ({ hostedDetail }) => {
    it.each([
        { answer: 'open', state: 'backlog', inMenu: true },
        { answer: 'taken', state: 'started', inMenu: true },
        { answer: 'not_now', state: 'backlog', inMenu: false },
        { answer: 'absent', state: 'backlog', inMenu: false },
    ] as const)('places Start according to the $answer ask in $state', async ({ answer, state, inMenu }) => {
        const graph = await graphFixture();
        try {
            const { parentId: _parent, ...task } = graph.readStored('old');
            const ask = { to: 'colleague', by: graph.viewer.accountId, at: 2,
                ...(answer === 'taken' || answer === 'not_now' ? { answer, answeredAt: 3 } : {}) };
            graph.rows.get('todo.old')!.value = { ...task, state, ...(answer === 'absent' ? {} : { ask }) };
            const page = await openGraphPage(graph, 'old', { hostedDetail });
            await page.findByRole('heading', { name: task.title });
            const more = await page.findByRole('button', { name: 'More actions' });
            const foot = document.querySelector('[data-testid="triage-detail-footer"]');
            expect(foot !== null).toBe(!hostedDetail);
            const start = (await page.queryAllByRole('button')).find(({ name }) => /^Start(?: with .+)?$/.test(name ?? ''));
            if (inMenu) {
                expect(start).toBeUndefined();
                await act(async () => { await page.press(more); });
                await expect(page.findByRole('menuitem', { name: 'Start' })).resolves.toBeDefined();
            } else {
                expect(start).toBeDefined();
            }
        } finally { await graph.kit.dispose(); }
    });
});

it.each(taskTakeRefusalCases)('shows the Task store’s %s refusal on a Ready row Take', async (refusal, sentence) => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, createdBy: graph.viewer.accountId };
        const dispatch = vi.fn(async (input: unknown) => {
            const start = TriageStartEntrySessionInputV1Schema.parse(input);
            expect(start.take).toEqual({ expectedVersion: 1 });
            makeTaskStartRefuse(graph, 'old', refusal);
            return projectNativeJsonValueForTransport(await graph.kit.invokeAction(
                TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, projectNativeJsonValueForTransport(start),
            ));
        });
        const { host } = graphStarts(graph, 'old');
        const page = await openGraphPage(graph, 'old', {
            ...host, query: '',
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_MY_TASKS_ROUTE_LENS_V1, selection: null,
                filters: { ...TRIAGE_MY_TASKS_ROUTE_LENS_V1.filters, ready: true } }),
            executeAction: async ({ action, input }) => testkitTriageActionId(action) === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1
                ? dispatch(input) : undefined,
            presentActionFailure: () => ({ reason: 'Host diagnostic', nextStep: null, technicalDetails: [] }),
        });
        await measureFillRegion(1440);
        await pressGraphButton(page, 'Take Existing task');
        await seesText(sentence);
        expect(dispatch).toHaveBeenCalledOnce();
        expect(document.body.textContent).not.toMatch(/Host diagnostic|unconfirmed|could not be created|No workspace could be prepared/iu);
    } finally { await graph.kit.dispose(); }
});

it('shows the stopped mark beside the saved status and keeps the held Task controls', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        const page = await openGraphPage(graph, 'old', { readSession: graphPiSession() });
        await expect(page.findByRole('tab', { name: 'Session' })).resolves.toBeDefined();
        await expect(page.findByRole('button', { name: 'Change status, In progress' })).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Mark as done' })).resolves.toBeUndefined();
        await pressGraphButton(page, 'Change status, In progress');
        await expect(page.getByRole('menuitemradio', { name: 'In progress', state: { checked: true } })).resolves.toBeDefined();
        await vi.waitFor(() => {
            const properties = document.querySelector(`[data-testid="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}"]`);
            expect(properties?.textContent).toContain('Stopped');
        });
        await expect(page.findByRole('button', { name: 'Open Pi work' })).resolves.toBeDefined();
        await expect(page.findByRole('button', { name: 'Hand over…' })).resolves.toBeDefined();
        await pressGraphButton(page, 'More actions');
        await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0));
        const controls = [...(await page.queryAllByRole('button')), ...(await page.queryAllByRole('menuitem'))];
        expect(controls.some(control => control.name?.startsWith('Start'))).toBe(false);
        expect(graph.readStored('old').state).toBe('started');
    } finally { await graph.kit.dispose(); }
});

it('says what the list row knows while the Task is read, and offers no second Start', async () => {
    const graph = await graphFixture();
    const read = Promise.withResolvers<void>();
    try {
        startGraphTaskWithPi(graph, 'old');
        const kit: typeof graph.kit = { ...graph.kit, invokeAction: async (...call: Parameters<typeof graph.kit.invokeAction>) => {
            if (call[0] === 'internal/tasks/get-v1') await read.promise;
            return graph.kit.invokeAction(...call);
        } };
        const page = await openGraphPage({ ...graph, kit }, 'old', { query: 'Existing task', readSession: graphPiSession() });
        await measureFillRegion(1200);
        await seesText('In progress');
        await pressGraphButton(page, 'Existing task');
        await vi.waitFor(() => {
            expect(document.body.textContent).toContain('Reading this task');
        });
        const buttons = await page.queryAllByRole('button');
        // The list row's own mark, and the page's status beside it.
        expect(buttons.filter(button => button.name === 'Change status, In progress')).toHaveLength(2);
        expect(buttons.filter(button => button.name?.startsWith('Start') === true)).toEqual([]);
        read.resolve();
        await seesText('Pi’s work');
        await expect(page.queryByRole('button', { name: 'Mark as done' })).resolves.toBeUndefined();
    } finally { read.resolve(); await graph.kit.dispose(); }
});

it('gives the page’s foot to the answer of whoever is asked, and takes it back once it is given', async () => {
    const graph = await graphFixture();
    const shown: TaskPersonTopProps[] = [];
    /** Stands in for the App's question, whose buttons live in the page's foot. */
    function Question(props: TaskPersonTopProps) {
        const [open, setOpen] = React.useState(true);
        const { onFoot } = props;
        React.useLayoutEffect(() => {
            onFoot(open ? <Button title="Take it" onPress={() => setOpen(false)} /> : null);
            return () => onFoot(null);
        }, [onFoot, open]);
        return null;
    }
    try {
        const ask = { to: graph.viewer.accountId, by: 'colleague', at: 2 };
        const task = { ...graph.readStored('old'), owner: ask.to, ask };
        graph.rows.get('todo.old')!.value = task;
        const page = await openGraphPage(graph, 'old', { renderTaskPersonTop: props => { shown.push(props); return <Question {...props} />; } });
        const take = await page.findByRole('button', { name: 'Take it' });
        const foots = () => [...document.querySelectorAll('[data-testid="triage-detail-footer"]')].map(foot => foot.textContent);
        expect(foots()).toEqual(['Take it']);
        expect(shown.at(-1)).toMatchObject({ title: task.title, state: task.state, done: false, ask, responsible: ask.to,
            version: graph.rows.get('todo.old')!.version, hasAgentClaim: false, canEdit: true,
            taskRef: { taskId: 'old', ownerAccountId: graph.viewer.accountId, scope: graph.viewer } });
        await act(async () => { await page.press(take); });
        expect(foots()).not.toContain('Take it');
    } finally { await graph.kit.dispose(); }
});

it.each([false, true])('takes an asked Task and sends its attachment after the page closes (retry after release: %s)', async retry => {
    const graph = await graphFixture();
    const shown: TaskPersonTopProps[] = [];
    try {
        const task = { ...graph.readStored('old'), owner: graph.viewer.accountId,
            ask: { to: graph.viewer.accountId, by: 'colleague', at: 2 } };
        graph.rows.get('todo.old')!.value = task;
        const page = await openGraphPage(graph, 'old', { renderTaskPersonTop: props => { shown.push(props); return null; } });
        await vi.waitFor(() => expect(shown.at(-1)?.title).toBe(task.title));
        const takeAndDeliver = shown.at(-1)?.takeAndDeliver;
        expect(takeAndDeliver).toBeTypeOf('function');
        await act(async () => { await page.dispose(); });
        const session = { serverId: graph.viewer.serverId, sessionId: 'visible-work' };
        const idempotencyKey = 'held-join-key';
        const expectedVersion = shown.at(-1)!.version + 1;
        let refused = false;
        const executeAction = vi.fn(async (_action: unknown, raw: unknown) => {
            const input = TriageStartEntrySessionInputV1Schema.parse(raw);
            expect(input).toMatchObject({ v: 1, workspaceMode: 'reference_only', finalOpen: 'suppressed',
                destination: { kind: 'existing', ...session }, take: { expectedVersion },
                display: { title: task.title }, delivery: { kind: 'send', text: task.title, idempotencyKey, returnResult: true } });
            expect(input.sourceInstanceId).toBe(INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId);
            expect(input.delivery?.attachments).toEqual([{ entryRef: input.entryRef, display: input.display,
                sourceInstanceId: input.sourceInstanceId, title: task.title }]);
            expect(input.entryRef).toMatchObject({ source: INTERNAL_TASK_SOURCE_V1, entryId: task.id });
            expect(input.resume).toEqual(refused ? { phase: 'openPending', sessionId: session.sessionId,
                disposition: 'existing', takeExpectedVersion: expectedVersion + 2 } : undefined);
            if (retry && !refused) {
                refused = true;
                return TriageStartEntrySessionActionResultV1Schema.parse({ v: 1, type: 'openPending',
                    disposition: 'existing', sessionId: session.sessionId, delivery: 'rejected', retryDelivery: true,
                    takeExpectedVersion: expectedVersion + 2,
                    deliveryResult: { status: 'rejected', code: 'session_input_archived' } });
            }
            return TriageStartEntrySessionActionResultV1Schema.parse({ v: 1, type: 'linked', finalOpen: 'suppressed',
                disposition: 'existing', sessionId: session.sessionId, delivery: 'accepted',
                taskClaim: { attempt: { sessionId: session.sessionId }, version: expectedVersion + (refused ? 3 : 1) } });
        });
        const take = () => takeAndDeliver!({ session, expectedVersion, idempotencyKey, executeAction });
        if (retry) await expect(take()).resolves.toEqual({ kind: 'notDelivered', reason: 'session_input_archived' });
        await expect(take()).resolves.toEqual({ kind: 'taken' });
        expect(executeAction).toHaveBeenCalledWith({ pluginId: 'happier.triage', localId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 },
            expect.anything(), undefined);
    } finally { await graph.kit.dispose(); }
});

it.each([false, true])('exposes an asked Task’s claim binding only while it is held (released: %s)', async released => {
    const graph = await graphFixture();
    const shown: TaskPersonTopProps[] = [];
    try {
        startGraphTaskWithPi(graph, 'old');
        const task = { ...graph.readStored('old'), owner: graph.viewer.accountId,
            ask: { to: graph.viewer.accountId, by: 'colleague', at: 2 } };
        graph.rows.get('todo.old')!.value = task;
        const readSession = graphPiSession();
        await openGraphPage(graph, 'old', {
            readSession: async request => {
                const state = await readSession(request);
                return state === null || !released ? state : { ...state, taskClaimFacts: { hostLostAt: 3 } };
            },
            renderTaskPersonTop: props => { shown.push(props); return null; },
        });
        await vi.waitFor(() => {
            expect(shown.at(-1)?.hasAgentClaim).toBe(!released);
            expect(shown.at(-1)?.claim).toEqual(released ? undefined : task.attemptBinding);
            // Its people may still read the Session of a claim that ended with its computer, so the page keeps naming it.
            expect(shown.at(-1)?.releasedClaim).toEqual(released ? task.attemptBinding : undefined);
            expect(shown.at(-1)?.linkedSessionIds).toEqual([task.attemptBinding?.sessionId]);
        });
    } finally { await graph.kit.dispose(); }
});

it.each([
    // What the App publishes for a stopped worker (pluginSurfaceSessionState.test.ts): its Session is still open, or archived since.
    ['open', { lifecycle: 'cancelled', workStatus: { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Stopped' } }],
    ['archived', { lifecycle: 'archived', workStatus: { state: 'archived', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Archived' } }],
] as const)('reads a stopped worker by ID and shows its stop beside the saved status on a freshly opened Task (Session %s)', async (session, published) => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        const readIds: string[] = [];
        const page = await openGraphPage(graph, 'old', { readSession: ({ sessionId, includeArchivedStop }) => {
            readIds.push(sessionId);
            return {
                sessionId, runtime: 'offline', operational: 'none', pendingPermissions: [], ...published,
                ...(includeArchivedStop && published.lifecycle === 'archived' ? { archivedStopWord: 'Stopped' } : {}),
            };
        } });
        await expect(page.findByRole('button', { name: 'Change status, In progress' })).resolves.toBeDefined();
        await vi.waitFor(() => {
            const properties = document.querySelector(`[data-testid="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}"]`);
            const card = document.querySelector('[data-testid="triage-session-card-session"]');
            expect(properties?.textContent).toContain('Stopped');
            expect(card?.textContent).toContain(session === 'archived' ? 'Archived' : 'Stopped');
        });
        expect(readIds).toContain('session');
        expect(graph.readStored('old').state).toBe('started');
    } finally { await graph.kit.dispose(); }
});

it.each([true, false])('counts a claimed worker on a paused Task only while it is working (settled: %s)', async settled => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        graph.rows.get('todo.old')!.value = {
            ...graph.readStored('old'),
            hold: { at: 2, by: { kind: 'person', accountId: graph.viewer.accountId } },
        };
        const readSession = graphPiSession();
        const page = await openGraphPage(graph, 'old', {
            readSession: async request => {
                const state = await readSession(request);
                return settled || state == null ? state : {
                    ...state, settled: false,
                    workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
                };
            },
        });
        await expect(page.findByRole('tab', { name: 'Session' })).resolves.toBeDefined();
        await expect(page.getByText('New work paused')).resolves.toBeDefined();
        await vi.waitFor(() => {
            const banner = document.querySelector('[data-testid="triage-task-pause"]');
            expect(banner).not.toBeNull();
            expect(banner?.textContent?.includes('1 is still working')).toBe(!settled);
        });
    } finally { await graph.kit.dispose(); }
});

it.each([
    { target: 'issue', recovery: 'watch' },
    { target: 'Task', recovery: 'retry' },
    { target: 'pull request', recovery: 'retry' },
] as const)('recovers the saved Actions on the open $target by $recovery', async ({ target, recovery }) => {
    const graph = target === 'Task' ? await graphFixture() : null;
    let unavailable = true;
    const reads: boolean[] = [];
    let invalidateActions: Parameters<PluginUiDataClient['watchAccountData']>[1] | undefined;
    const notifications: string[] = [];
    const options = {
        activeSurface: true,
        onNotification: ({ message }: { message: string }) => { notifications.push(message); },
        watchAccountData: (async (selection, listener, options) => {
            if (selection.kind === 'kv' && selection.key === TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) {
                invalidateActions = listener;
            }
            const dispose = () => { if (invalidateActions === listener) invalidateActions = undefined; };
            options?.signal?.addEventListener('abort', dispose, { once: true });
            return { dispose };
        }) satisfies PluginUiDataClient['watchAccountData'],
        wrapAccountKv: (kv: AccountKvService): AccountKvService => ({
            ...kv,
            async get<TValue extends JsonValue>(key: string, options?: Parameters<AccountKvService['get']>[1]) {
                if (key === TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) {
                    reads.push(options?.fresh === true);
                    if (unavailable) throw new PluginError({ code: 'plugin_account_storage_unavailable', retryable: true });
                }
                return kv.get<TValue>(key, options);
            },
        }),
    };

    try {
        const page = graph === null ? await mountShell({
            ...options, accountData: true, automaticDemandOnly: true,
            ...(target === 'pull request' ? {
                resource: true, linkedSessionCount: 1, tabbedDetail: true, sessionTitle: 'Previously linked work',
            } : {
                subPath: buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                    selection: { source: SOURCE, kindId: 'issue', collisionScope: 'example/repository', entryId: '17' } }),
            }),
        }) : await openGraphPage(graph, 'old', options);
        const failure = 'Saved actions could not be read.';
        const retry = { name: 'Retry: Actions' };
        await vi.waitFor(() => expect(invalidateActions).toBeDefined());
        await vi.waitFor(async () => { await expect(page.getByText(failure)).resolves.toBeDefined(); });
        if (target === 'pull request') {
            await vi.waitFor(() => expect(document.querySelector('[data-testid="triage-story-agent"]')?.textContent)
                .toContain('Previously linked work'));
        }
        await expect(page.queryByRole('button', { name: 'Ask' })).resolves.toBeUndefined();

        if (recovery === 'retry') {
            await act(async () => { await page.press(await page.getByRole('button', retry)); });
            await expect(page.getByText(failure)).resolves.toBeDefined();
            expect(notifications).toEqual([]);
        }
        unavailable = false;
        await act(async () => {
            if (recovery === 'watch') invalidateActions?.();
            else await page.press(await page.getByRole('button', retry));
        });
        await expect(page.findByRole('button', { name: 'Ask' })).resolves.toBeDefined();
        await expect(page.queryByText(failure)).resolves.toBeUndefined();
        if (target === 'issue') {
            await expect(page.findByRole('button', { name: 'Fix options' })).resolves.toBeDefined();
        }
        expect(reads).toEqual(recovery === 'watch' ? [false, true] : [false, true, true]);
        expect(invalidateActions).toBeUndefined();
    } finally { await graph?.kit.dispose(); }
});

it.each([
    ['free', true], ['held by a worker that failed', false], ['finished', false],
] as const)('offers a plain start only on a Task that can be taken (%s)', async (kind, offered) => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        if (kind === 'held by a worker that failed') startGraphTaskWithPi(graph, 'old');
        else graph.rows.get('todo.old')!.value = kind === 'finished' ? { ...task, state: 'completed', done: true } : task;
        const page = await openGraphPage(graph, 'old', { readSession: graphPiSession(true) });
        await expect(page.findByRole('button', { name: 'Ask' })).resolves.toBeDefined();
        if (kind === 'held by a worker that failed') await expect(page.findByRole('button', { name: 'Hand over…' })).resolves.toBeDefined();
        await pressGraphButton(page, 'More actions');
        await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0));
        const starts = [...(await page.queryAllByRole('button')), ...(await page.queryAllByRole('menuitem'))]
            .filter(control => control.name?.startsWith('Start'));
        expect(starts.length > 0, starts.map(control => control.name).join()).toBe(offered);
    } finally { await graph.kit.dispose(); }
});

it('marks an open Task as done from its menu, which then no longer offers it', async () => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'unstarted', done: false };
        const page = await openGraphPage(graph, 'old');
        await pressGraphButton(page, 'More actions');
        await act(async () => { await page.press(await page.findByRole('menuitem', { name: 'Mark as done' })); });
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'completed', done: true }));
        await expect(page.findByRole('button', { name: 'Open again' })).resolves.toBeDefined();
        await pressGraphButton(page, 'More actions');
        await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0));
        expect(await page.queryByRole('menuitem', { name: 'Mark as done' })).toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it.each([
    { initialState: 'unstarted' as const, initialDone: false, surface: 'List', action: 'Mark as done', target: 'Done', finalState: 'completed' as const, finalDone: true },
    { initialState: 'unstarted' as const, initialDone: false, surface: 'Board', action: 'Mark as done', target: 'Done', finalState: 'completed' as const, finalDone: true },
    { initialState: 'completed' as const, initialDone: true, surface: 'Task page', action: 'Open again', target: 'To do', finalState: 'unstarted' as const, finalDone: false },
])('shows $action on $surface before the write finishes and while its reread is pending', async ({ initialState, initialDone, surface, action, target, finalState, finalDone }) => {
    const graph = await graphFixture();
    const write = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: initialState, done: initialDone };
        const page = await openGraphPage(graph, 'old', {
            ...(initialState === 'completed' ? {} : { query: 'Existing task' }),
            executeAction: async ({ action: invoked }) => {
                if (invoked === TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 || invoked === 'tasks.internal.transition') {
                    writeStarted.resolve();
                    await write.promise;
                }
                return undefined;
            },
        });
        const rowKey = encodeURIComponent(triageEntryRowKey(graph.ref('old')));
        const listStatus = (name: string) => document.querySelector(
            `[data-testid="triage-task-order-drop:${rowKey}"] [aria-label="Change status, ${name}"]`,
        );
        // On the Board the passive status mark is a ring for To do and gains a check for Done.
        const boardMark = () => document.querySelector(`[data-testid="triage-entry-row:${rowKey}:chrome"] svg`);
        if (surface !== 'Task page') {
            await measureFillRegion(1440);
            if (surface === 'Board') await pressToolbarMenuItem(page, 'View', 'menuitemradio', 'Board');
            await pressGraphButton(page, 'Existing task');
            await vi.waitFor(() => {
                expect(queryDetailButton('Change status, To do')).toBeDefined();
                if (surface === 'List') expect(listStatus('To do')).not.toBeNull();
                else expect(boardMark()?.querySelectorAll('path')).toHaveLength(0);
            });
        }
        await vi.waitFor(() => expect(document.body.textContent).toContain(initialState === 'completed' ? 'Done' : 'To do'));
        const release = currentHarness!.blockNextReobservation('old');
        try {
            let press: Promise<void>;
            if (action === 'Mark as done') press = pressGraphMenu(page, action);
            else {
                await pressGraphButton(page, action);
                press = writeWhatIsMissing(page);
            }
            await writeStarted.promise;
            try {
                await vi.waitFor(async () => {
                    if (surface === 'Task page') {
                        expect(await page.queryByRole('button', { name: `Change status, ${target}` })).toBeDefined();
                    } else {
                        expect(queryDetailButton(`Change status, ${target}`)).toBeDefined();
                        if (surface === 'List') expect(listStatus(target)).not.toBeNull();
                        else expect(boardMark()?.querySelectorAll('path')).toHaveLength(1);
                    }
                });
                expect(graph.readStored('old')).toMatchObject({ state: initialState, done: initialDone });
            } finally { write.resolve(); }
            await press;
            await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: finalState, done: finalDone }));
            await expect(page.findByRole('button', { name: `Change status, ${target}` })).resolves.toBeDefined();
            expect(document.body.textContent).not.toContain(`Moving to ${target}…`);
            if (action === 'Open again') {
                // A second press is admitted against the edition written by the first, before its exact read returns.
                await pressGraphMenu(page, 'Mark as done');
                await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'completed', done: true }));
            }
        } finally {
            write.resolve();
            release();
        }
        await expect(page.findByRole('button', { name: 'Change status, Done' })).resolves.toBeDefined();
    } finally { await graph.kit.dispose(); }
});

it('reobserves the changed Task once without reading its Account detail again', async () => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'unstarted', done: false };
        const page = await openGraphPage(graph, 'old');
        await page.findByRole('button', { name: 'Change status, To do' });
        const harness = currentHarness!;
        const count = () => ({
            exact: harness.exactReads.filter(input => input.entryRef.entryId === 'old').length,
            source: harness.getEntryIds.filter(id => id === 'old').length,
            detail: harness.readDetailInputs.filter(input => input.entryRef.entryId === 'old').length,
        });
        const before = count();
        await pressGraphMenu(page, 'Mark as done');
        await page.findByRole('button', { name: 'Open again' });
        await vi.waitFor(() => expect(count().source - before.source).toBe(1));
        await act(async () => {});
        const after = count();
        expect({ exact: after.exact - before.exact, source: after.source - before.source, detail: after.detail - before.detail })
            .toEqual({ exact: 1, source: 1, detail: 0 });
    } finally { await graph.kit.dispose(); }
});

it('does not let a Task read started before a write restore its old status when it arrives last', async () => {
    const graph = await graphFixture();
    const listeners = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
    let holdNextRead = false;
    const oldReadHeld = Promise.withResolvers<void>();
    const heldRead = Promise.withResolvers<void>();
    try {
        const kit: typeof graph.kit = { ...graph.kit, invokeAction: async (...call: Parameters<typeof graph.kit.invokeAction>) => {
            if (holdNextRead && call[0] === 'internal/tasks/get-v1') {
                holdNextRead = false;
                const result = await graph.kit.invokeAction(...call);
                oldReadHeld.resolve();
                await heldRead.promise;
                return result;
            }
            return graph.kit.invokeAction(...call);
        } };
        const page = await openGraphPage({ ...graph, kit }, 'old', { taskInventory: true, watchAccountData: async (selection, listener) => {
            if (selection.kind === 'internalTasks') listeners.add(listener);
            return { dispose() { listeners.delete(listener); } };
        } });
        await vi.waitFor(() => expect(document.body.textContent).toContain('To do'));
        holdNextRead = true;
        const row = graph.rows.get('todo.old')!;
        row.version++;
        await act(async () => {
            for (const listener of listeners) listener({ kind: 'internalTasks', accountId: graph.viewer.accountId,
                tasks: [{ taskId: 'old', ownerAccountId: graph.viewer.accountId }] });
        });
        await oldReadHeld.promise;
        row.version--;
        await pressGraphMenu(page, 'Mark as done');
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'completed', done: true }));
        heldRead.resolve();
        await vi.waitFor(async () => expect(await page.queryByText('Done')).toBeDefined());
    } finally {
        heldRead.resolve();
        await graph.kit.dispose();
    }
});

it.each([['open', false], ['finished', true]] as const)('keeps the Task’s own entries in one menu, in order (%s)', async (_kind, finished) => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: finished ? 'completed' : 'unstarted', done: finished };
        const page = await openGraphPage(graph, 'old');
        await expect(page.findByRole('button', { name: 'Ask' })).resolves.toBeDefined();
        await pressGraphButton(page, 'More actions');
        await expect(page.findByRole('menuitem', { name: 'Investigate' })).resolves.toBeDefined();
        const names = (await page.queryAllByRole('menuitem')).map(item => item.name?.split(' · ')[0]);
        expect(names.filter(name => name !== 'Share…')).toEqual(['Investigate', 'Edit title and notes',
            ...(finished ? [] : ['Mark as done', 'Pause new work']), 'Orchestrate this', 'Delete']);
        await pressGraphChoice('Edit title and notes');
        await vi.waitFor(() => expect(document.querySelector('input[aria-label="Title"]')).not.toBeNull());
    } finally { await graph.kit.dispose(); }
});

it.each([['free', 'unstarted'], ['finished', 'completed']] as const)(
'opens an ordinary draft from Investigate and leaves the Task as it is (%s)', async (_kind, state) => {
    const graph = await graphFixture();
    const openNewSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state, done: state === 'completed' };
        const before = graph.readStored('old');
        const page = await openGraphPage(graph, 'old', { openNewSession });
        await expect(page.findByRole('button', { name: 'Ask' })).resolves.toBeDefined();
        await pressGraphMenu(page, 'Investigate');
        await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledTimes(1));
        expect(openNewSession.mock.calls[0][0].request.prompt).toBe('Look into this and tell me what you find.');
        expect(graph.readStored('old')).toEqual(before);
    } finally { await graph.kit.dispose(); }
});

function mountDiscussionTask(graph: TaskGraphFixture, options: Pick<Parameters<typeof mountShell>[0],
    'hostedDetail' | 'resource' | 'detailHost' | 'renderTaskPersonTop' | 'onDiscussionPaneMenuSelect' | 'coversDiscussion'> = {}) {
    const entryRef = graph.ref('old');
    const sourceInstance = { source: INTERNAL_TASK_SOURCE_V1,
        sourceInstanceId: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId };
    return mountShell({
        ...options,
        taskGraph: graph, sharedTask: true, accountData: true, noScannedEntries: true,
        localNavigation: true, discussionTaskDetail: true,
        ...(options.resource ? {} : { launchInput: buildTriageEntryDetailLaunchInput({ entryRef, sourceInstance }) as unknown as JsonValue }),
        detailHost: {
            ...options.detailHost,
            executeAction: async request => {
                if (request.action === 'discussion.get') {
                    return { discussion: { title: 'Falling sales', capabilities: { postMessages: true } } };
                }
                if (options.resource && request.action === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1) {
                    return { kind: 'resolved', entryRef, sourceInstance, locator: testkitLocator() };
                }
                return options.detailHost?.executeAction?.(request);
            },
        },
    });
}

function seedDiscussionTask(graph: TaskGraphFixture, fields: Partial<ReturnType<TaskGraphFixture['readStored']>> = {}) {
    const { parentId: _parent, ...task } = graph.readStored('old');
    graph.rows.get('todo.old')!.value = { ...task, discussion: { serverId: graph.viewer.serverId, discussionId: 'falling' }, ...fields };
    return task.title;
}

const taskActionFoot = () => document.querySelector('[data-testid="triage-detail-footer"]');
const taskActionRow = () => document.querySelector('[data-testid="triage-action-row-verbs"]');

it('puts a linked Discussion Task launch actions in the head menu, including Ask and Open again', async () => {
    const graph = await graphFixture();
    const openNewSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>().mockResolvedValue(undefined);
    const selectActionInput = vi.fn<NonNullable<PluginUiTestkitHostHandlers['selectActionInput']>>().mockResolvedValue({
        kind: 'serverStartDraft', draft: {
            executionTarget: { serverId: graph.viewer.serverId, machineId: 'machine-a' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
            directory: { kind: 'path', path: '/workspace' },
        },
    });
    try {
        const title = seedDiscussionTask(graph, { state: 'completed', done: true, completedAt: 3 });
        const transitions: (JsonValue | undefined)[] = [];
        const page = await mountDiscussionTask(graph, {
            detailHost: {
                openNewSession, selectActionInput,
                executeAction: async ({ action, input }) => {
                    if (action === 'tasks.internal.transition') transitions.push(input);
                    if (action === 'discussion.post') return { status: 'applied' };
                    if (testkitTriageActionId(action) === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                        return graph.invoke(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, input);
                    }
                    return undefined;
                },
            },
        });
        await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
        await vi.waitFor(() => expect(document.body.textContent).toMatch(/From\s*Falling sales/));
        expect(taskActionFoot()).toBeNull();
        expect(taskActionRow()).toBeNull();
        await expect(page.findByRole('button', { name: 'Change status, Done' })).resolves.toBeDefined();
        const more = await page.findByRole('button', { name: 'More actions' });
        await act(async () => { await page.press(more); });
        const headMenuItems = await page.queryAllByRole('menuitem');
        expect(headMenuItems[0]?.name?.split(' · ')[0]).toBe('Open again');
        await expect(page.findByRole('menuitem', { name: 'Ask' })).resolves.toBeDefined();
        await pressGraphChoice('Ask');
        await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
        expect(openNewSession.mock.calls[0]?.[0].request).toMatchObject({ creationReview: { body: { params: { action: 'Ask' } } } });
        await act(async () => { await page.press(await page.findByRole('button', { name: 'More actions' })); });
        await pressGraphChoice('Open again');
        expect(graph.readStored('old').state).toBe('completed');
        await writeWhatIsMissing(page);
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'unstarted', done: false }));
        expect(transitions).toHaveLength(1);
        await vi.waitFor(() => expect(taskActionFoot()?.querySelector('[aria-label="More actions"]')).toBeTruthy());
        expect(await page.queryAllByRole('button', { name: 'More actions' })).toHaveLength(1);
    } finally { await graph.kit.dispose(); }
});

it('keeps the foot for a linked Discussion Task addressed as a resource', async () => {
    const graph = await graphFixture();
    try {
        const title = seedDiscussionTask(graph, { state: 'completed', done: true, completedAt: 3 });
        const page = await mountDiscussionTask(graph, { resource: true });
        await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
        await expect(page.findByRole('button', { name: 'Open again' })).resolves.toBeDefined();
        expect(taskActionFoot()?.textContent).toContain('Open again');
        expect(taskActionFoot()?.querySelector('[aria-label="More actions"]')).toBeTruthy();
        expect(await page.queryAllByRole('button', { name: 'More actions' })).toHaveLength(1);
    } finally { await graph.kit.dispose(); }
});

it.each([{ hostedDetail: false, layout: 'phone' }, { hostedDetail: true, layout: 'computer' }])(
    'keeps Start in the existing action row for an unstarted Discussion Task on $layout', async ({ hostedDetail }) => {
        const graph = await graphFixture();
        try {
            const title = seedDiscussionTask(graph, { state: 'unstarted', done: false });
            const page = await mountDiscussionTask(graph, { hostedDetail });
            await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
            await vi.waitFor(async () => {
                expect((await page.queryAllByRole('button')).some(button => /^Start(?: with .+)?$/.test(button.name ?? ''))).toBe(true);
            });
            expect(taskActionFoot() !== null).toBe(!hostedDetail);
            expect((hostedDetail ? taskActionRow() : taskActionFoot())?.querySelector('[aria-label="More actions"]')).toBeTruthy();
            expect(await page.queryAllByRole('button', { name: 'More actions' })).toHaveLength(1);
        } finally { await graph.kit.dispose(); }
    },
);

it.each([{ hostedDetail: false, layout: 'phone' }, { hostedDetail: true, layout: 'computer' }])(
    'keeps Take it in the foot of an asked Discussion Task on $layout', async ({ hostedDetail }) => {
        const graph = await graphFixture();
        // The App's question renders across the presentation host boundary.
        function Question({ onFoot }: TaskPersonTopProps) {
            React.useLayoutEffect(() => {
                onFoot(<Button title="Take it" />);
                return () => onFoot(null);
            }, [onFoot]);
            return null;
        }
        try {
            const title = seedDiscussionTask(graph, { owner: graph.viewer.accountId,
                ask: { to: graph.viewer.accountId, by: 'colleague', at: 2 } });
            const page = await mountDiscussionTask(graph, { hostedDetail, renderTaskPersonTop: props => <Question {...props} /> });
            await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
            await expect(page.findByRole('button', { name: 'Take it' })).resolves.toBeDefined();
            expect(taskActionFoot()?.textContent).toBe('Take it');
            expect(taskActionRow()?.querySelector('[aria-label="More actions"]')).toBeTruthy();
            expect(await page.queryAllByRole('button', { name: 'More actions' })).toHaveLength(1);
        } finally { await graph.kit.dispose(); }
    },
);

it('uses the single head menu for a linked Discussion Task at computer width', async () => {
    const graph = await graphFixture();
    try {
        const title = seedDiscussionTask(graph, { state: 'completed', done: true, completedAt: 3 });
        const keepTab = vi.fn();
        const page = await mountDiscussionTask(graph, { hostedDetail: true, onDiscussionPaneMenuSelect: keepTab });
        await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
        const more = await page.findByRole('button', { name: 'More actions' });
        expect(document.querySelector('header[aria-label="Task pane"] [aria-label="More actions"]')).not.toBeNull();
        expect(taskActionFoot()).toBeNull();
        expect(taskActionRow()).toBeNull();
        await expect(page.findByRole('button', { name: 'Change status, Done' })).resolves.toBeDefined();
        expect(await page.queryAllByRole('button', { name: 'More actions' })).toHaveLength(1);
        await act(async () => { await page.press(more); });
        await expect(page.findByRole('menuitem', { name: 'Ask' })).resolves.toBeDefined();
        await expect(page.findByRole('menuitem', { name: 'Open again' })).resolves.toBeDefined();
        await pressGraphChoice('Keep tab');
        expect(keepTab).toHaveBeenCalledExactlyOnceWith('keep');
    } finally { await graph.kit.dispose(); }
});

it.each([{ state: 'completed', done: true, inHead: true }, { state: 'unstarted', done: false, inHead: false }] as const)(
    'offers a phone its page menu in the head only when a $state Discussion Task keeps no actions at its foot', async ({ inHead, state, done }) => {
        const graph = await graphFixture();
        try {
            const title = seedDiscussionTask(graph, { state, done, ...(done ? { completedAt: 3 } : {}) });
            const page = await mountDiscussionTask(graph, { coversDiscussion: true });
            await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
            await expect(page.findByRole('button', { name: 'More actions' })).resolves.toBeDefined();
            expect(document.querySelector('nav[aria-label="Task pages"] [aria-label="More actions"]') !== null).toBe(inHead);
            expect(taskActionFoot() !== null).toBe(!inHead);
            expect(await page.queryAllByRole('button', { name: 'More actions' })).toHaveLength(1);
        } finally { await graph.kit.dispose(); }
    },
);

it('keeps the foot for an unlinked Task launch', async () => {
    const graph = await graphFixture();
    try {
        const title = seedDiscussionTask(graph, { state: 'completed', done: true, completedAt: 3, discussion: undefined });
        const page = await mountDiscussionTask(graph);
        await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
        await expect(page.findByRole('button', { name: 'Open again' })).resolves.toBeDefined();
        expect(taskActionFoot()?.textContent).toContain('Open again');
    } finally { await graph.kit.dispose(); }
});

it('opens What’s missing from the head menu of a returned Discussion Task', async () => {
    const graph = await graphFixture();
    const openNewSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>().mockResolvedValue({
        status: 'opened', requestId: 'open-again',
    });
    try {
        const settledClaim = { attempt: { sessionId: 'session', runId: 'returned-run' }, expectedVersion: 0 };
        const title = seedDiscussionTask(graph, { state: 'completed', done: true, settledClaim });
        const page = await mountDiscussionTask(graph, { detailHost: { openNewSession } });
        await expect(page.findByRole('heading', { name: title })).resolves.toBeDefined();
        await pressGraphButton(page, 'More actions');
        await pressGraphChoice('Open again');
        expect(graph.readStored('old').state).toBe('completed');
        await writeWhatIsMissing(page);
        await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
        expect(openNewSession.mock.calls[0]?.[0].request.prompt).toContain('The date is missing.');
        // The Task is open before its words leave for a new Session, and what came back stays on it.
        expect(graph.readStored('old')).toMatchObject({ state: 'unstarted', done: false, settledClaim });
        expect(openNewSession.mock.calls[0]?.[0].request.postCreateAction)
            .toMatchObject({ input: { take: { expectedVersion: graph.rows.get('todo.old')!.version } } });
    } finally { await graph.kit.dispose(); }
});

it('draws a Task’s notes and links with the page, so nothing under them moves later', async () => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, notes: 'Call the printer.', links: [{ url: 'https://example.test/paper', title: 'Paper prices' }] };
        const page = await openGraphPage(graph, 'old');
        await expect(page.findByRole('button', { name: 'Add a blocker' })).resolves.toBeDefined();
        expect(document.querySelector('[data-testid="triage-task-links"]')?.textContent).toContain('Paper prices');
        expect(document.body.textContent).toContain('Call the printer.');
    } finally { await graph.kit.dispose(); }
});

async function openFinishedTask(graph: TaskGraphFixture, options: {
    worker?: 'person' | 'agent' | 'different report' | 'same report' | 'run';
    archived?: boolean;
    refuseOpen?: boolean;
    holdOpen?: Promise<void>;
    refuseSend?: boolean;
    beforeStart?: () => Promise<void>;
    loseSendReply?: boolean;
    refuseSecondSend?: boolean;
} = {}) {
    const row = graph.rows.get('todo.old')!;
    const worker = options.worker ?? 'agent';
    const { linkedSessions: _links, ...task } = graph.readStored('old');
    const runId = worker === 'run' || worker === 'same report' ? 'returned-run' : undefined;
    row.value = { ...task, state: 'completed', done: true,
        ...(worker === 'person' ? { owner: graph.viewer.accountId }
            : worker === 'run' ? {} : { assignee: { kind: 'session', sessionId: 'session' }, formerWorkers: [digestTodoWorkerSessionIdV1('session')] }),
        ...(worker === 'different report' || runId !== undefined ? {
            report: 'The first draft is ready.',
            settledClaim: { attempt: { sessionId: worker === 'same report' ? 'session' : 'former',
                ...(runId === undefined ? {} : { runId }) }, expectedVersion: 0 },
        } : {}),
    };
    const invoker = createTestkitActionInvoker(options.refuseSend ? { send: [{ status: 'rejected', code: 'session_input_muted' }] } : {});
    const { collections } = createTestkitCorpusCollections();
    const calls: Array<{ action: string; input: unknown }> = [];
    const startInputs: Array<ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>> = [];
    const admitted = new Set<string>();
    const context = {
        signal: new AbortController().signal,
        services: {
            storage: { account: { collection: ({ id }: PluginAccountCollectionDefinition) =>
                id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks
                    : id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID ? collections.sourceInstances : collections.userMarks } },
            actions: { execute: async (id: string, input: unknown) => {
                if (id === 'tasks.internal.transition') return graph.invoke(id, input);
                const result = await (invoker.execute as (id: string, value: unknown) => Promise<unknown>)(id, input);
                if (id !== 'session.message.send' || !options.loseSendReply) return result;
                if (options.refuseSecondSend && startInputs.length === 2) {
                    return { status: 'rejected', code: 'session_input_muted' };
                }
                const localId = sessionInputId(input);
                const status = admitted.has(localId) ? 'alreadyAccepted' : 'accepted';
                admitted.add(localId);
                return { status, localId };
            } },
        },
    } as unknown as PluginInvocationContext;
    const start = createTriageStartEntrySessionActionHandler();
    const openNewSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>(async () => ({ status: 'opened', requestId: 'open-again' }));
    const changes = watchGraphChanges(graph);
    const inputResults = vi.fn();
    let acceptedLocalId: string | undefined;
    function sessionInputId(input: unknown) {
        if (input === null || typeof input !== 'object' || !('idempotencyKey' in input)
            || typeof input.idempotencyKey !== 'string') throw new Error('No original input');
        return derivePluginSessionInputLocalIdV1({
            caller: { pluginId: 'happier.triage', contributionLocalId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 },
            sessionId: 'session', idempotencyKey: input.idempotencyKey,
        });
    }
    const originalInputId = () => sessionInputId(invoker.callsFor('session.message.send')[0]?.input);
    const page = await openGraphPage(graph, 'old', {
        openNewSession, watchAccountData: changes.watchAccountData, watchSession: () => {},
        readSession: ({ sessionId }) => ({
            sessionId, title: 'Session work', agent: sessionId === 'session'
                ? { agentId: 'pi', displayName: 'Pi' } : { agentId: 'claude', displayName: 'Claude' },
            lifecycle: options.archived ? 'archived' : 'active',
            runtime: 'waiting', operational: 'ready',
            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
            settled: true, pendingPermissions: [],
        }),
        presentActionFailure: ({ failure }) => ({
            reason: failure.errorCode === 'session_input_muted' ? 'This Session is muted.' : null,
            nextStep: null, technicalDetails: [],
        }),
        executeAction: async ({ action, input }) => {
            if (action === 'session.input.result.get') {
                inputResults(input);
                const localId = originalInputId();
                expect(input).toEqual({ sessionId: 'session', localId });
                return { ok: true, sessionId: 'session', localId, result: { kind: 'pending' },
                    ...(acceptedLocalId !== localId ? {} : { acceptedTurnId: 'accepted-task-turn' }) };
            }
            if (action === 'discussion.post' || action === 'session.pending.withdraw' || action === 'tasks.internal.transition') {
                calls.push({ action, input });
                if (action === 'discussion.post') return { status: 'posted' };
                if (action === 'session.pending.withdraw') return { outcome: 'removed' };
                if (input !== null && typeof input === 'object' && 'state' in input && input.state === 'unstarted' && !('claim' in input)) {
                    await options.holdOpen;
                    if (options.refuseOpen) return { status: 'refused', reason: 'task_version_conflict' };
                }
            }
            if (testkitTriageActionId(action) === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                await options.beforeStart?.();
                calls.push({ action: 'start', input });
                const parsed = TriageStartEntrySessionInputV1Schema.parse(input);
                startInputs.push(parsed);
                const result = await start(parsed, context);
                if (options.loseSendReply && startInputs.length === 1) throw new PluginError({ code: 'timeout' });
                return PluginJsonValueV2Schema.parse(result);
            }
            return undefined;
        },
    });
    await pressGraphButton(page, 'Open again');
    return { page, calls, startInputs, openNewSession, changes,
        inputResults, admitted,
        async publishInput(accepted = false) {
            acceptedLocalId = accepted ? originalInputId() : undefined;
            await act(async () => { page.invalidateSession('session', `sha256:${'b'.repeat(64)}`); });
        },
        sends: () => invoker.callsFor('session.message.send'),
        posts: () => calls.filter(({ action }) => action === 'discussion.post').map(({ input }) => input),
        transitions: () => calls.filter(({ action }) => action === 'tasks.internal.transition').map(({ input }) => input),
    };
}

/** Another Session takes the open Task and finishes it. */
async function finishInAnotherSession(graph: TaskGraphFixture) {
    const change = async (input: object) => expect(await graph.invoke('tasks.internal.transition', {
        taskId: 'old', expectedVersion: graph.rows.get('todo.old')!.version, ...input,
    })).toMatchObject({ status: 'applied' });
    await change({ state: 'started', claim: { kind: 'take', attemptBinding: { sessionId: 'another' } } });
    await change({ state: 'completed' });
    return change;
}

describe('opening a finished Task with instructions', () => {
    it('keeps the lost-reply notice until the original Session input arrives and posts it once', async () => {
        const graph = await graphFixture();
        const notice = 'It isn’t clear whether it arrived.';
        try {
            const flow = await openFinishedTask(graph, { loseSendReply: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText(notice);
            await vi.waitFor(() => expect(flow.inputResults).toHaveBeenCalled());
            const delivery = flow.startInputs[0]?.delivery;
            if (delivery?.kind !== 'send' || delivery.idempotencyKey === undefined) throw new Error('Expected the original send');
            const localId = delivery.idempotencyKey;
            await flow.publishInput();
            await vi.waitFor(() => expect(flow.inputResults).toHaveBeenCalledTimes(2));
            expect(document.body.textContent).toContain(notice);
            expect(missingField()?.value).toBe(missingWords);
            expect(flow.posts()).toEqual([]);
            await flow.publishInput(true);
            await seesText('Open again: ' + missingWords);
            expect(document.body.textContent).not.toContain(notice);
            await flow.publishInput(true);
            expect(flow.sends()).toEqual([expect.objectContaining({ input: expect.objectContaining({ idempotencyKey: localId, message: missingWords }) })]);
            expect(flow.posts()).toEqual([expect.objectContaining({ localId,
                content: { v: 1, parts: [{ t: 'text', text: missingWords }], taskChangeRequest: true },
            })]);
        } finally { await graph.kit.dispose(); }
    });

    it.each([false, true])('sends again after a lost reply with edited words: %s', async edited => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { loseSendReply: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('It isn’t clear whether it arrived.');
            await vi.waitFor(() => expect(flow.inputResults).toHaveBeenCalled());
            const words = edited ? 'Please add the date and time.' : missingWords;
            if (edited) {
                expect(missingField()?.disabled).toBe(false);
                await fillWhatIsMissing(words);
            }
            await pressGraphButton(flow.page, 'Send it back');
            await seesText('Open again: ' + words);
            expect(missingField()).toBeNull();
            const [first, second] = flow.startInputs.map(({ delivery }) => delivery?.idempotencyKey);
            expect(first).toEqual(expect.any(String));
            expect(second).toEqual(expect.any(String));
            expect(second === first).toBe(!edited);
            expect(flow.admitted.size).toBe(edited ? 2 : 1);
            expect(flow.sends()).toEqual([
                expect.objectContaining({ input: expect.objectContaining({ idempotencyKey: first, message: missingWords }) }),
                expect.objectContaining({ input: expect.objectContaining({ idempotencyKey: second, message: words }) }),
            ]);
            await flow.publishInput(true);
            expect(flow.posts()).toEqual([expect.objectContaining({ localId: second,
                content: { v: 1, parts: [{ t: 'text', text: words }], taskChangeRequest: true },
            })]);
        } finally { await graph.kit.dispose(); }
    });

    it('keeps following the original send when its retry is refused', async () => {
        const graph = await graphFixture();
        const notice = 'It isn’t clear whether it arrived.';
        try {
            const flow = await openFinishedTask(graph, { loseSendReply: true, refuseSecondSend: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText(notice);
            await vi.waitFor(() => expect(flow.inputResults).toHaveBeenCalled());
            await pressGraphButton(flow.page, 'Send it back');
            await seesText('This Session is muted.');
            expect(graph.readStored('old')).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'session' } });
            expect(document.body.textContent).toContain(notice);
            await flow.publishInput(true);
            await seesText('Open again: ' + missingWords);
            expect(flow.posts()).toHaveLength(1);
        } finally { await graph.kit.dispose(); }
    });

    it('closes the form and stops following a lost reply on Cancel', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { loseSendReply: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('It isn’t clear whether it arrived.');
            await vi.waitFor(() => expect(flow.inputResults).toHaveBeenCalledTimes(1));
            await pressGraphButton(flow.page, 'Cancel');
            await vi.waitFor(() => expect(missingField()).toBeNull());
            await flow.publishInput(true);
            expect(flow.inputResults).toHaveBeenCalledTimes(1);
            expect(flow.posts()).toEqual([]);
            expect(document.body.textContent).not.toContain(missingWords);
        } finally { await graph.kit.dispose(); }
    });

    it('opens before sending to its assigned Session, and Undo releases it as open', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph);
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('Open again: ' + missingWords);
            expect(flow.calls.map(({ action }) => action)).toEqual(['tasks.internal.transition', 'start', 'discussion.post']);
            expect(flow.startInputs[0]).toMatchObject({ destination: { kind: 'existing', sessionId: 'session' }, take: { expectedVersion: 2 } });
            expect(flow.startInputs[0]?.take).not.toHaveProperty('replaceAttempt');
            expect(flow.sends()).toHaveLength(1);
            await pressGraphButton(flow.page, 'Undo');
            await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'unstarted', done: false }));
            expect(flow.transitions()).toEqual([
                expect.objectContaining({ state: 'unstarted', expectedVersion: 1 }),
                expect.objectContaining({ state: 'unstarted', expectedVersion: 3, claim: expect.objectContaining({ kind: 'release' }) }),
            ]);
        } finally { await graph.kit.dispose(); }
    });

    it('keeps refused words and posts them once after retrying at the version given back', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { refuseSend: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('It’s open again, but your words weren’t sent. This Session is muted.');
            expect(graph.readStored('old')).toMatchObject({ state: 'unstarted', done: false });
            expect(missingField()?.value).toBe(missingWords);
            expect(flow.posts()).toEqual([]);
            const currentVersion = graph.rows.get('todo.old')!.version;
            expect(currentVersion).toBeGreaterThan(2);
            await pressGraphButton(flow.page, 'Send it to Pi');
            await seesText('Open again: ' + missingWords);
            expect(flow.transitions()).toEqual([expect.objectContaining({ state: 'unstarted', expectedVersion: 1 })]);
            expect(flow.startInputs.map(({ take }) => take)).toEqual([{ expectedVersion: 2 }, { expectedVersion: currentVersion }]);
            expect(flow.sends()).toHaveLength(2);
            expect(flow.posts()).toEqual([expect.objectContaining({
                content: { v: 1, parts: [{ t: 'text', text: missingWords }], taskChangeRequest: true },
            })]);
            expect(missingField()).toBeNull();
        } finally { await graph.kit.dispose(); }
    });

    it.each([
        { name: 'after the page has read it', read: true },
        { name: 'before the page has read it', read: false },
    ])('sends refused words to nobody once another Session finished the Task and it was opened again, $name', async ({ read }) => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { refuseSend: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('It’s open again, but your words weren’t sent.');
            const change = await finishInAnotherSession(graph);
            await change({ state: 'unstarted' });
            if (read) await flow.changes.push('old');
            else await pressGraphButton(flow.page, 'Send it to Pi');
            await seesText('It changed while you were reading.');
            expect(missingField()?.value).toBe(missingWords);
            expect(await flow.page.queryByRole('button', { name: 'Send it to Pi' })).toBeUndefined();
            expect(flow.sends()).toHaveLength(1);
            expect(flow.posts()).toEqual([]);
            expect(graph.readStored('old')).toMatchObject({ state: 'unstarted', assignee: { kind: 'session', sessionId: 'another' } });
            expect(graph.readStored('old')).not.toHaveProperty('attemptBinding');
        } finally { await graph.kit.dispose(); }
    });

    it('starts afresh with the Session that finished the Task meanwhile', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { refuseSend: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('It’s open again, but your words weren’t sent.');
            await finishInAnotherSession(graph);
            await flow.changes.push('old');
            await seesText('It changed while you were reading.');
            expect(missingField()?.value).toBe(missingWords);
            await pressGraphButton(flow.page, 'Open it again for Claude');
            await seesText('Open again: ' + missingWords);
            expect(flow.sends().map(({ input }) => input)).toEqual([
                expect.objectContaining({ sessionId: 'session' }), expect.objectContaining({ sessionId: 'another', message: missingWords }),
            ]);
            expect(flow.posts()).toHaveLength(1);
        } finally { await graph.kit.dispose(); }
    });

    it('offers no retry when the Task changed between opening and sending', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { beforeStart: async () => {
                const change = await finishInAnotherSession(graph);
                await change({ state: 'unstarted' });
            } });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('It changed while you were reading.');
            expect(missingField()?.value).toBe(missingWords);
            expect(await flow.page.queryByRole('button', { name: 'Send it to Pi' })).toBeUndefined();
            expect(flow.sends()).toEqual([]);
            expect(flow.posts()).toEqual([]);
        } finally { await graph.kit.dispose(); }
    });

    it('shares one reopen, send and Activity post between two presses in flight', async () => {
        const graph = await graphFixture();
        const releaseOpen = Promise.withResolvers<void>();
        try {
            const flow = await openFinishedTask(graph, { holdOpen: releaseOpen.promise });
            await fillWhatIsMissing();
            const button = await flow.page.getByRole('button', { name: 'Open it again for Pi' });
            await act(async () => {
                await Promise.all([flow.page.press(button), flow.page.press(button)]);
            });
            await vi.waitFor(() => expect(flow.transitions()).toHaveLength(1));
            releaseOpen.resolve();
            await seesText('Open again: ' + missingWords);
            expect(flow.transitions()).toHaveLength(1);
            expect(flow.sends()).toHaveLength(1);
            expect(flow.posts()).toHaveLength(1);
        } finally { releaseOpen.resolve(); await graph.kit.dispose(); }
    });

    it('sends nothing if the Task owner refuses to open it', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { refuseOpen: true });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('It changed while you were reading.');
            expect(graph.readStored('old').state).toBe('completed');
            expect(flow.calls.map(({ action }) => action)).toEqual(['tasks.internal.transition']);
            expect(missingField()?.value).toBe(missingWords);
            expect(await flow.page.queryByRole('button', { name: 'Send it to Pi' })).toBeUndefined();
        } finally { await graph.kit.dispose(); }
    });

    it('reopens a person’s Task and Undo completes it again', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { worker: 'person' });
            await writeWhatIsMissing(flow.page);
            await seesText('Open again: ' + missingWords);
            expect(graph.readStored('old').state).toBe('unstarted');
            expect(flow.calls.map(({ action }) => action)).toEqual(['tasks.internal.transition', 'discussion.post']);
            await pressGraphButton(flow.page, 'Undo');
            await vi.waitFor(() => expect(graph.readStored('old').state).toBe('completed'));
        } finally { await graph.kit.dispose(); }
    });

    it('names and addresses the assigned Session when another Session wrote the report', async () => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, { worker: 'different report' });
            await writeWhatIsMissing(flow.page, 'Open it again for Pi');
            await seesText('Open again: ' + missingWords);
            expect(flow.sends()).toEqual([expect.objectContaining({
                input: expect.objectContaining({ sessionId: 'session', message: missingWords }),
            })]);
        } finally { await graph.kit.dispose(); }
    });

    it.each([
        { worker: 'agent', archived: true, name: 'an archived Session', button: 'Open it again for Pi' },
        { worker: 'run', archived: false, name: 'a Run report without an assignment', button: 'Open it again' },
        { worker: 'same report', archived: false, name: 'a Run report from the assigned Session', button: 'Open it again' },
    ] as const)('opens a composer with the opened version for $name', async ({ button, ...options }) => {
        const graph = await graphFixture();
        try {
            const flow = await openFinishedTask(graph, options);
            await writeWhatIsMissing(flow.page, button);
            await vi.waitFor(() => expect(flow.openNewSession).toHaveBeenCalledTimes(1));
            const request = flow.openNewSession.mock.calls[0]![0].request;
            expect(request.prompt).toContain(missingWords);
            expect(request.postCreateAction).toMatchObject({ input: { take: { expectedVersion: 2 } } });
            expect(request.postCreateAction).not.toHaveProperty('input.take.replaceAttempt');
            expect(graph.readStored('old').state).toBe('unstarted');
            expect(flow.calls.map(({ action }) => action)).toEqual(['tasks.internal.transition']);
        } finally { await graph.kit.dispose(); }
    });

    it('takes and releases an opened Task through its owner using an ordinary claim', async () => {
        const graph = await graphFixture();
        try {
            startGraphTaskWithPi(graph, 'old');
            const invoke = (input: unknown) => graph.invoke('tasks.internal.transition', input);
            await expect(invoke({ taskId: 'old', state: 'completed', expectedVersion: 1 }))
                .resolves.toMatchObject({ status: 'applied', todo: { version: 2, state: 'completed' } });
            await expect(invoke({ taskId: 'old', state: 'unstarted', expectedVersion: 2 }))
                .resolves.toMatchObject({ status: 'applied', todo: { version: 3, state: 'unstarted' } });
            const attemptBinding = { sessionId: 'session' };
            const takeKey = makeTodoGiveBackTakeKeyV1('task-instructions');
            const taken = await invoke({ taskId: 'old', state: 'started', expectedVersion: 3,
                claim: { kind: 'take', attemptBinding, takeKey } });
            expect(taken).toMatchObject({ status: 'applied', todo: { version: 4, state: 'started' },
                beforeTake: { takeKey, state: 'unstarted' } });
            expect(taken).toHaveProperty('beforeTake');
            if (taken === null || typeof taken !== 'object' || !('beforeTake' in taken)) throw new Error('Expected a take receipt');
            await expect(invoke({ taskId: 'old', state: 'unstarted', expectedVersion: 4,
                claim: { kind: 'release', attemptBinding, beforeTake: taken.beforeTake } }))
                .resolves.toMatchObject({ status: 'applied', todo: { version: 5, state: 'unstarted' } });
            expect(graph.readStored('old')).not.toHaveProperty('attemptBinding');
        } finally { await graph.kit.dispose(); }
    });
});

it('preserves Pi and its Session tab on a viewer-qualified own Task address', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        const selection = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('old', graph.viewer.accountId) };
        const page = await openGraphPage(graph, 'old', { selection, readSession: graphPiSession() });
        await expect(page.getByRole('heading', { name: 'Existing task' })).resolves.toBeDefined();
        await expect(page.findByRole('tab', { name: 'Session' })).resolves.toBeDefined();
        await vi.waitFor(() => expect(document.body.textContent).toContain('Pi’s work'));
    } finally { await graph.kit.dispose(); }
});

it('still says who did a Task and leads to that chat after it was marked as done', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        const { linkedSessions: _links, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = task;
        const page = await openGraphPage(graph, 'old', { readSession: graphPiSession() });
        await pressGraphMenu(page, 'Mark as done');
        await vi.waitFor(() => expect(graph.readStored('old').state).toBe('completed'));
        await expect(page.findByRole('button', { name: 'Change status, Done' })).resolves.toBeDefined();
        await vi.waitFor(() => expect(document.body.textContent).toContain('Pi’s work'));
        await expect(page.findByRole('button', { name: 'Open Pi work' })).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Start a Session' })).resolves.toBeUndefined();
        expect(document.querySelector('[data-testid="triage-session-card-session"]')).not.toBeNull();
        // The status says it; a Happier Task has no other source it could have been saved at.
        expect(document.body.textContent).not.toContain('Saved at the source');
    } finally { await graph.kit.dispose(); }
});

it.each([true, false])('gives a viewer of a finished Task no way to a chat that is not shared with them (earlier workers in the answer: %s)', async named => {
    const graph = await graphFixture({ childOnly: true, access: 'view' });
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'completed', done: true, completedAt: 3,
            assignee: { kind: 'session', sessionId: 'session' }, ...(named ? { formerWorkers: [digestTodoWorkerSessionIdV1('session')] } : {}) };
        const readIds: string[] = [];
        const page = await openGraphPage(graph, 'old', { readSession: input => { readIds.push(input.sessionId); return graphPiSession()(input); } });
        await expect(page.findByRole('heading', { name: 'Existing task' })).resolves.toBeDefined();
        await vi.waitFor(() => expect(document.body.textContent).toContain('Done'));
        expect(document.querySelector('[data-testid="triage-session-card-session"]')).toBeNull();
        await expect(page.queryByRole('button', { name: 'Open Pi work' })).resolves.toBeUndefined();
        await expect(page.queryByRole('tab', { name: 'Session' })).resolves.toBeUndefined();
        expect(readIds).not.toContain('session');
    } finally { await graph.kit.dispose(); }
});

it('opens a shared finished Task again without its worker’s chat when that chat is not shared', async () => {
    const graph = await graphFixture({ childOnly: true, access: 'edit' });
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'completed', done: true, completedAt: 3,
            assignee: { kind: 'session', sessionId: 'session' }, formerWorkers: [digestTodoWorkerSessionIdV1('session')] };
        const readIds: string[] = [];
        const actions: string[] = [];
        const page = await openGraphPage(graph, 'old', {
            readSession: input => { readIds.push(input.sessionId); return graphPiSession()(input); },
            executeAction: async ({ action }) => { actions.push(action); return action === 'discussion.post' ? { status: 'posted' } : undefined; },
        });
        await pressGraphButton(page, 'Open again');
        await writeWhatIsMissing(page);
        await seesText('Open again: ' + missingWords);
        expect(graph.readStored('old').state).toBe('unstarted');
        expect(actions.filter(action => testkitTriageActionId(action) === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1)).toEqual([]);
        expect(readIds).not.toContain('session');
    } finally { await graph.kit.dispose(); }
});

it('keeps saying which Discussion a Task came from while its tabs change on a phone', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'),
            discussion: { serverId: graph.viewer.serverId, discussionId: 'falling' } };
        const page = await openGraphPage(graph, 'old', { readSession: graphPiSession(), executeAction: async ({ action }) =>
            action === 'discussion.get' ? { discussion: { title: 'Falling sales', capabilities: { postMessages: true } } } : undefined });
        const saysOrigin = () => vi.waitFor(() => expect(document.body.textContent).toMatch(/From\s*Falling sales/));
        await saysOrigin();
        for (const name of ['Session', 'Overview', 'Session', 'Overview']) {
            const tab = await page.findByRole('tab', { name });
            await act(async () => { await page.press(tab); });
            await expect(page.findByRole('tab', { name, state: { selected: true } })).resolves.toBeDefined();
            await saysOrigin();
        }
    } finally { await graph.kit.dispose(); }
});

it('shows the worker on the Task and the earlier permission on its own Session card', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        const task = graph.rows.get('todo.old')!;
        task.value = { ...graph.readStored('old'), linkedSessions: {
            session: { title: 'Pi work', linkedAt: 2 },
            earlier: { title: 'Earlier work', linkedAt: 3 },
        } };
        const currentSession = graphPiSession();
        const page = await openGraphPage(graph, 'old', { readSession: input => input.sessionId === 'earlier'
            ? { sessionId: 'earlier', title: 'Earlier work', agent: { agentId: 'codex', displayName: 'Codex' },
                lifecycle: 'active', runtime: 'waiting', operational: 'permission_required',
                workStatus: { state: 'permission_required', bucket: 'needs_you', tone: 'attention',
                    attentionType: 'approval', word: 'Permission required' },
                pendingPermissions: [{ requestId: 'permission', toolName: 'Bash', summary: 'Check the migration', answers: ['allowOnce'] }] }
            : currentSession(input) });
        await expect(page.findByRole('button', { name: 'Change status, In progress' })).resolves.toBeDefined();
        await seesText('Pi’s work');
        const earlier = document.querySelector('[data-testid="triage-session-card-earlier"]');
        expect(earlier?.textContent).toContain('Codex needs you');
        await expect(page.getByRole('button', { name: 'Open Earlier work' })).resolves.toBeDefined();
    } finally { await graph.kit.dispose(); }
});

it('keeps a late permission on the returned Session card while the Task stays Ready for review', async () => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'ready_for_review',
            settledClaim: { expectedVersion: 0, attempt: { sessionId: 'session' } },
        };
        const page = await openGraphPage(graph, 'old', { readSession: ({ sessionId }) => ({
            sessionId, title: 'Returned work', agent: { agentId: 'pi', displayName: 'Pi' },
            lifecycle: 'active', runtime: 'waiting', operational: 'permission_required',
            workStatus: { state: 'permission_required', bucket: 'needs_you', tone: 'attention',
                attentionType: 'approval', word: 'Permission required' },
            pendingPermissions: [{ requestId: 'permission', toolName: 'Bash', summary: 'Check the migration', answers: ['allowOnce'] }],
        }) });
        await expect(page.findByRole('button', { name: 'Change status, Ready for review' })).resolves.toBeDefined();
        await expect(page.findByRole('button', { name: 'Open Returned work' })).resolves.toBeDefined();
        const card = document.querySelector('[data-testid="triage-session-card-session"]');
        expect(card?.textContent).toContain('Pi needs you');
        // The one who brought it back still gives the work its name.
        expect(document.body.textContent).toContain('Pi’s work');
        await expect(page.queryByRole('button', { name: 'Allow once' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

function graphPermissionSession(sessionId: string, title: string, summary = 'Check the migration') {
    return {
        sessionId, title, agent: { agentId: 'codex', displayName: 'Codex' },
        lifecycle: 'active', runtime: 'waiting', operational: 'permission_required',
        workStatus: { state: 'permission_required', bucket: 'needs_you', tone: 'attention',
            attentionType: 'approval', word: 'Permission required' },
        pendingPermissions: [{ requestId: 'permission', toolName: 'Bash', summary, answers: ['allowOnce'] }],
    } as const;
}

function renderGraphQuestion(...waiting: string[]): NonNullable<PluginUiPresentationHost['renderSessionQuestion']> {
    return ({ candidates }) => {
        const question = candidates.find(({ sessionId }) => waiting.includes(sessionId));
        return question === undefined ? null : <span>{`Question from ${question.sessionId}`}</span>;
    };
}

it('keeps a manually linked question in its Session after the successor returns', async () => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        const former = graphPermissionSession('former', 'Earlier attempt');
        const manual = graphPermissionSession('manual', 'Manually linked work', 'Check the rollout');
        graph.rows.get('todo.old')!.value = { ...task, state: 'ready_for_review', updatedAt: 3,
            settledClaim: { expectedVersion: 0, attempt: { sessionId: 'successor' } },
            linkedSessions: {
                former: { title: 'Earlier attempt', linkedAt: 1 },
                successor: { title: 'Returned attempt', linkedAt: 3 },
                manual: { title: manual.title, linkedAt: 4 },
            },
        };
        const currentSession = graphPiSession();
        const page = await openGraphPage(graph, 'old', {
            readSession: input => input.sessionId === former.sessionId ? former
                : input.sessionId === manual.sessionId ? manual : currentSession(input),
            renderSessionQuestion: renderGraphQuestion('former', manual.sessionId),
            renderSessionPart: input => input.part === 'chat' && input.sessionId === manual.sessionId
                ? <span>{manual.pendingPermissions[0].summary}</span>
                : null,
        });
        await expect(page.findByRole('button', { name: 'Change status, Ready for review' })).resolves.toBeDefined();
        await vi.waitFor(() => {
            for (const sessionId of ['former', manual.sessionId]) {
                expect(document.querySelector(`[data-testid="triage-session-card-${sessionId}"]`)?.textContent ?? '').toContain('Codex needs you');
            }
        });
        expect(document.body.textContent).not.toContain('Question from former');
        expect(document.body.textContent).not.toContain('Question from manual');
        expect(document.querySelector('[data-testid="triage-permission-card"]')).toBeNull();

        await pressGraphButton(page, manual.title);
        await vi.waitFor(async () => expect(await page.queryByText(manual.pendingPermissions[0].summary)).toBeDefined());
    } finally { await graph.kit.dispose(); }
});

it.each([true, false])('shows the bound Session question on a returned Task only after Take (%s)', async taken => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'started',
            ...(taken ? { claimedAt: 2 } : {}),
            attemptBinding: { sessionId: 'former' },
            settledClaim: { expectedVersion: 0, attempt: { sessionId: 'session' } },
            linkedSessions: {
                former: { title: 'Earlier attempt', linkedAt: 1 },
                session: { title: 'Pi work', linkedAt: 2 },
            },
        };
        const currentSession = graphPiSession();
        const page = await openGraphPage(graph, 'old', {
            readSession: input => input.sessionId === 'former' ? graphPermissionSession('former', 'Earlier attempt') : currentSession(input),
            renderSessionQuestion: renderGraphQuestion('former'),
        });
        await vi.waitFor(() => expect(document.querySelector('[data-testid="triage-session-card-former"]')?.textContent).toContain('Codex needs you'));
        if (taken) await vi.waitFor(() => expect(document.body.textContent).toContain('Question from former'));
        else expect(document.body.textContent).not.toContain('Question from former');
    } finally { await graph.kit.dispose(); }
});

it('shows the previous result as earlier work after the successor settles without returning', async () => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'started',
            attemptBinding: { sessionId: 'session' }, claimedAt: 3,
            assignee: { kind: 'session', sessionId: 'session' },
            settledClaim: { expectedVersion: 1, attempt: { sessionId: 'former' } },
            lastReturned: { by: { sessionId: 'former' }, version: 2 },
            report: 'Saved report from the earlier attempt',
            linkedSessions: {
                former: { title: 'Earlier attempt', linkedAt: 2 },
                session: { title: 'Pi work', linkedAt: 3 },
            },
        };
        const currentSession = graphPiSession();
        const page = await openGraphPage(graph, 'old', {
            readSession: input => input.sessionId === 'former' ? graphPermissionSession('former', 'Earlier attempt') : currentSession(input),
        });
        await vi.waitFor(async () => expect(await page.queryByText('Saved report from the earlier attempt')).toBeDefined());
        await expect(page.findByRole('button', { name: 'Change status, In progress' })).resolves.toBeDefined();
        await expect(page.getByText('Earlier result')).resolves.toBeDefined();
        await expect(page.getByRole('button', { name: 'Open its Session' })).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Accept' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('lets a Task’s title and facts scroll away with its story where the Task is the page, and stands them above it beside the list', async () => {
    const graph = await graphFixture();
    try {
        const page = await openGraphPage(graph, 'old');
        await expect(page.findByRole('heading', { name: 'Existing task' })).resolves.toBeDefined();
        const scroller = () => document.querySelector(`[data-testid="${TRIAGE_DETAIL_TASK_SCROLL_TEST_ID_V1}"]`);
        const properties = () => document.querySelector(`[data-testid="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}"]`);
        const titles = () => [...document.querySelectorAll('[role="heading"]')].filter(node => node.textContent === 'Existing task');
        await vi.waitFor(() => expect(scroller()).not.toBeNull());
        expect(titles().map(node => scroller()!.contains(node))).toEqual([true]);
        expect(scroller()!.contains(properties())).toBe(true);

        await measureFillRegion(1440);
        expect(properties()).not.toBeNull();
        expect(scroller()!.contains(properties())).toBe(false);
        expect(titles().some(node => scroller()!.contains(node))).toBe(false);
    } finally { await graph.kit.dispose(); }
});

it('keeps a failed Pi attempt In progress on the Task page', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        const page = await openGraphPage(graph, 'old', { readSession: graphPiSession(true) });
        await expect(page.findByRole('tab', { name: 'Session' })).resolves.toBeDefined();
        await expect(page.getByRole('button', { name: 'Change status, In progress' })).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Mark as done' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('keeps the job page To do when its Task has settled Pi work', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        const task = graph.rows.get('todo.old')!;
        task.value = { ...graph.readStored('old'), parentId: 'other' };
        const page = await openGraphPage(graph, 'other', { readSession: graphPiSession() });
        await expect(page.getByRole('heading', { name: 'Existing job' })).resolves.toBeDefined();
        await expect(page.getByRole('button', { name: 'Change status, To do' })).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Mark as done' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

/** `old` came back from its agent at one edition; a pull request may wait for the person's yes. */
function returnGraphTask(graph: TaskGraphFixture, report: string, edition: number, handoff?: Readonly<{ merged?: boolean }>) {
    const attempt = { sessionId: 'session' };
    graph.rows.set('todo.old', { version: edition, value: { ...graph.readStored('old'), state: 'ready_for_review', report,
        settledClaim: { attempt, expectedVersion: edition - 1 },
        ...(handoff === undefined ? {} : { handoff: { kind: 'mark_completed_on_merge', requireAccept: true, taskId: 'old',
            attempt, returnVersion: edition, prRef: { url: 'https://example.test/pull/61' },
            ...(handoff.merged ? { mergeCommitSha: 'a'.repeat(40) } : {}) } }) } });
}
it('sends the same Task draft after its plugin version remounts the page', async () => {
    const graph = await graphFixture();
    const shared = createTriageEphemeralSharedScopeOriginFixture();
    const sent = vi.fn();
    const post = vi.fn();
    const mount = (version: string, taskId = 'old') => openGraphPage(graph, taskId, {
        pluginVersion: version,
        scope: shared.forExecutionOrigin(version),
        readSession: graphPiSession(),
        executeAction: async ({ action, input }) => {
            if (testkitTriageActionId(action) === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                sent(TriageStartEntrySessionInputV1Schema.parse(input));
                return { v: 1, type: 'linked', sessionId: 'session', disposition: 'existing', finalOpen: 'suppressed',
                    delivery: 'accepted' };
            }
            if (action === 'discussion.post') {
                post(input);
                return { status: 'posted' };
            }
            return undefined;
        },
    });
    const field = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should change?"]');
    try {
        returnGraphTask(graph, 'The first draft is ready.', 3);
        const first = await mount('0.0.1');
        await pressGraphButton(first, 'Ask for a change');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), missingWords);
            field()?.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(field()?.value).toBe(missingWords);
        await act(async () => { await first.dispose(); });
        const other = await mount('0.0.2', 'other');
        await other.getByRole('heading', { name: 'Existing job' });
        expect(field()).toBeNull();
        await act(async () => { await other.dispose(); });
        const replacement = await mount('0.0.2');
        await vi.waitFor(() => expect(field()?.value).toBe(missingWords));
        await pressGraphButton(replacement, 'Send it to Pi');
        await vi.waitFor(() => expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            content: { v: 1, parts: [{ t: 'text', text: missingWords }], taskChangeRequest: true },
        })));
        expect(sent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            delivery: expect.objectContaining({ text: missingWords }),
        }));
    } finally { await graph.kit.dispose(); }
});

it.each(['returned', 'finished'] as const)('presents the Session’s computer when a $0 Task send is refused', async kind => {
    const graph = await graphFixture();
    const machineId = 'tasks-own-computer';
    const message = '2 machines can’t be reached.';
    const presentActionFailure = vi.fn<NonNullable<PluginUiTestkitHostHandlers['presentActionFailure']>>(
        ({ failure }) => ({ reason: failure.message ?? null, nextStep: null, technicalDetails: [] }),
    );
    try {
        returnGraphTask(graph, 'The first draft is ready.', 3);
        if (kind === 'finished') {
            graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), state: 'completed', done: true,
                assignee: { kind: 'session', sessionId: 'session' }, formerWorkers: [digestTodoWorkerSessionIdV1('session')] };
        }
        const readSession = graphPiSession();
        const page = await openGraphPage(graph, 'old', {
            readSession: async request => {
                const session = await readSession(request);
                return session && { ...session, workspace: { machineId } };
            },
            executeAction: async ({ action }) => {
                if (testkitTriageActionId(action) === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                    throw Object.assign(new PluginError({ code: 'machine_unreachable', message }), {
                        actionHandlerInvocation: 'notStarted' as const,
                    });
                }
                return undefined;
            },
            presentActionFailure,
        });
        await pressGraphButton(page, kind === 'returned' ? 'Ask for a change' : 'Open again');
        const label = kind === 'returned' ? 'What should change?' : 'What’s missing?';
        const field = await vi.waitFor(() => {
            const field = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
            expect(field).not.toBeNull();
            return field!;
        });
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, missingWords);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await pressGraphButton(page, kind === 'returned' ? 'Send it to Pi' : 'Open it again for Pi');
        await seesText(message);
        expect(document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)?.value).toBe(missingWords);
        expect(presentActionFailure).toHaveBeenCalledWith(expect.objectContaining({
            failure: expect.objectContaining({ errorCode: 'machine_unreachable', details: { machineId } }),
        }));
    } finally { await graph.kit.dispose(); }
});

const seesText = (words: string) => vi.waitFor(() => expect(document.body.textContent).toContain(words));
const YES = { returnVersion: 3, attempt: { sessionId: 'session' }, acceptedBy: { kind: 'person', accountId: 'account' } };

it.each([false, true])('accepts what came back on the Task page and says who did (encrypted Home: %s)', async encrypted => {
    const graph = await graphFixture({ encrypted });
    try {
        returnGraphTask(graph, 'Both emails are written.', 3);
        const page = await openGraphPage(graph, 'old');
        await seesText('Both emails are written.');
        expect((await page.queryAllByRole('button')).filter(button => button.name === 'Accept')).toHaveLength(1);
        await pressGraphButton(page, 'Accept');
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'completed', returnAcceptances: [YES] }));
        await seesText('You accepted it.');
        // The page says it; the write adds no line that pushes it down.
        expect(document.body.textContent).not.toContain('Saved at the source');
        await expect(page.queryByRole('button', { name: 'Accept' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it.each(['chat-only turn', 'another Return'] as const)('S56 waits for a new Return after asking for a correction (%s)', async outcome => {
    const graph = await graphFixture();
    const attempt = { sessionId: 'session' };
    const version = () => graph.rows.get('todo.old')!.version;
    const transition = (input: object, claimant?: typeof attempt) => graph.execute('tasks.internal.transition',
        { taskId: 'old', expectedVersion: version(), ...input }, claimant);
    const firstReport = outcome === 'another Return' ? 'First work report' : undefined;
    const returnTask = (report?: string) => transition({
        state: 'ready_for_review', claim: { kind: 'result', ...(report === undefined ? {} : { report }) },
    }, attempt);
    const invoker = createTestkitActionInvoker();
    const { collections } = createTestkitCorpusCollections();
    const start = createTriageStartEntrySessionActionHandler();
    const refresh = Promise.withResolvers<void>();
    const refreshing = vi.fn();
    let correctionPosted = false;
    const context = {
        signal: new AbortController().signal,
        services: {
            storage: { account: { collection: ({ id }: PluginAccountCollectionDefinition) =>
                id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks
                    : id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID ? collections.sourceInstances : collections.userMarks } },
            actions: { execute: async (id: string, input: unknown) => id === 'tasks.internal.transition'
                ? graph.invoke(id, input)
                : (invoker.execute as (id: string, value: unknown) => Promise<unknown>)(id, input) },
        },
    } as unknown as PluginInvocationContext;
    const open = async (id: 'old' | 'other', working = false, inList = false) => {
        const idle = graphPiSession();
        const page = await openGraphPage(graph, id, {
            ...(inList ? { query: 'Existing task' } : {}),
            readSession: async request => {
                const session = await idle(request);
                return working && session ? { ...session, runtime: 'working', operational: 'working', settled: false, workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' } } : session;
            },
            executeAction: async ({ action, input }) => {
                if (action === 'discussion.post') {
                    correctionPosted = true;
                    return { status: 'posted' };
                }
                if (correctionPosted && testkitTriageActionId(action) === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                    refreshing();
                    await refresh.promise;
                }
                if (testkitTriageActionId(action) === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                    return PluginJsonValueV2Schema.parse(await start(TriageStartEntrySessionInputV1Schema.parse(input), context));
                }
                return undefined;
            },
        });
        if (inList) {
            await measureFillRegion(1200);
            await pressGraphButton(page, 'Existing task');
        }
        return page;
    };
    const ask = async (page: PluginUiTestkit, words: string) => {
        const expectedVersion = version() + 1;
        await pressGraphButton(page, 'Ask for a change');
        const field = await vi.waitFor(() => {
            const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should change?"]');
            expect(field).not.toBeNull();
            return field!;
        });
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await pressGraphButton(page, 'Send it to Pi');
        await vi.waitFor(() => expect(invoker.callsFor('session.message.send').at(-1)).toMatchObject({ input: { message: expect.stringContaining(words) } }));
        expect(version()).toBe(expectedVersion);
        expect(graph.readStored('old')).toMatchObject({ state: 'started', attemptBinding: attempt });
    };
    try {
        expect(await transition({ state: 'started', claim: { kind: 'take', attemptBinding: attempt } })).toMatchObject({ status: 'applied' });
        expect(await returnTask(firstReport)).toMatchObject({
            status: 'applied', todo: { lastReturned: { by: attempt, version: version() } },
        });
        const firstReturn = version();
        let page = await open('old');
        await ask(page, 'Please fix the date.');
        await vi.waitFor(() => expect(refreshing).toHaveBeenCalled());
        await vi.waitFor(() => expect(document.querySelector('textarea[aria-label="What should change?"]')).toBeNull());
        refresh.resolve();
        await leaveGraphPage(page);

        page = await open('old', true, true);
        await vi.waitFor(async () => expect((await page.queryAllByRole('button'))
            .filter(button => button.name === 'Change status, In progress')).toHaveLength(2));
        expect(await page.queryByRole('button', { name: 'Accept' })).toBeUndefined();
        expect(await page.queryByRole('button', { name: 'Ask for a change' })).toBeUndefined();
        await leaveGraphPage(page);

        page = await open('old', false, true);
        await vi.waitFor(async () => expect((await page.queryAllByRole('button'))
            .filter(button => button.name === 'Change status, In progress')).toHaveLength(2));
        expect(await graph.invoke('tasks.internal.read', { taskId: 'old' })).toMatchObject({ status: 'applied', todo: {
            state: 'started', lastReturned: { by: attempt, version: firstReturn },
        } });
        expect(graph.readStored('old').report).toBe(firstReport);
        await seesText('Earlier result');
        await seesText(firstReport ?? 'A result, without a report.');
        expect(await page.queryByRole('button', { name: 'Accept' })).toBeUndefined();
        expect(await page.queryByRole('button', { name: 'Ask for a change' })).toBeUndefined();
        expect(graph.readStored('old').returnAcceptances ?? []).toEqual([]);
        if (outcome === 'chat-only turn') return;
        await leaveGraphPage(page);

        expect(await returnTask('Corrected date and source')).toMatchObject({
            status: 'applied', todo: { lastReturned: { by: attempt, version: version() } },
        });
        const secondReturn = version();
        expect(secondReturn).toBeGreaterThan(firstReturn);
        page = await open('old', false, true);
        await vi.waitFor(async () => expect((await page.queryAllByRole('button'))
            .filter(button => button.name === 'Change status, Ready for review')).toHaveLength(2));
        await seesText('Corrected date and source');
        expect(document.body.textContent).not.toContain('First work report');
        await pressGraphButton(page, 'Accept');
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({
            state: 'completed', returnAcceptances: [{ ...YES, returnVersion: secondReturn }],
        }));
    } finally { refresh.resolve(); await graph.kit.dispose(); }
});

it('takes a yes back from the card that says it, and the Task asks for it again', async () => {
    const graph = await graphFixture();
    try {
        returnGraphTask(graph, 'Both emails are written.', 3);
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), parentId: 'other' };
        const page = await openGraphPage(graph, 'old');
        await seesText('Both emails are written.');
        await pressGraphButton(page, 'Accept');
        await seesText('You accepted “Existing task”');
        await pressGraphButton(page, 'Undo');
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'ready_for_review', done: false }));
        await pressGraphButton(page, 'Accept');
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'completed', returnAcceptances: [YES] }));
    } finally { await graph.kit.dispose(); }
});

it('keeps a claimed job part out of review when its Agent finished without returning', async () => {
    const graph = await graphFixture();
    try {
        startGraphTaskWithPi(graph, 'old');
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), parentId: 'other' };
        const page = await openGraphPage(graph, 'old', { readSession: graphPiSession() });
        await page.findByRole('button', { name: 'Change status, In progress' });
        await seesText('Pi’s work');
        await expect(page.queryByRole('button', { name: 'Accept' })).resolves.toBeUndefined();
        expect(graph.readStored('old').state).toBe('started');
    } finally { await graph.kit.dispose(); }
});

it.each([
    { plain: false, deleteFirst: false }, { plain: false, deleteFirst: true },
    { plain: true, deleteFirst: false }, { plain: true, deleteFirst: true },
])('own-page Accept shares the deletion notice (plain: $plain, Delete first: $deleteFirst)', async ({ plain, deleteFirst }) => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const answer = Promise.withResolvers<void>();
    const acceptStarted = vi.fn();
    const deletion = delayGraphDeletion(graph, 'spare');
    try {
        returnGraphTask(graph, 'Both emails are written.', 3, plain ? undefined : { merged: true });
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), parentId: 'other' };
        graph.rows.set('todo.spare', { version: 1, value: {
            ...graph.readStored('destination'), id: 'spare', title: 'Spare task', parentId: 'old',
            state: 'completed', done: true, completedAt: Date.now(),
        } });
        const page = await openGraphPage(graph, 'old', { holdDelete: true, executeAction: async ({ action }) => {
            if (action === TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1) {
                acceptStarted();
                await answer.promise;
            }
            return undefined;
        } });
        await seesText('Both emails are written.');
        const label = plain ? 'Mark as done' : 'Accept';
        const accept = await vi.waitFor(async () => {
            const button = [...document.querySelectorAll<HTMLElement>('button, [role="button"]')]
                .find(node => (node.getAttribute('aria-label') ?? node.textContent) === label);
            expect(button, document.body.textContent ?? '').toBeDefined();
            return button!;
        });
        const holdDeletion = async () => {
            await pressGraphButton(page, 'More for Spare task');
            await pressGraphChoice('Delete');
            await seesText('“Spare task” is deleted');
        };
        if (deleteFirst) await holdDeletion();
        await act(async () => { accept.click(); });
        if (deleteFirst) {
            await vi.waitFor(() => expect(acceptStarted.mock.calls.length + deletion.started.mock.calls.length).toBe(1));
            expect(acceptStarted).not.toHaveBeenCalled();
            expect(deletion.started).toHaveBeenCalledOnce();
            await act(async () => { deletion.release(); });
        }
        await vi.waitFor(() => expect(acceptStarted).toHaveBeenCalledOnce());
        if (!deleteFirst) await holdDeletion();
        await act(async () => { answer.resolve(); });
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({
            state: 'completed', returnAcceptances: [YES],
        }));
        const notice = document.querySelectorAll('[data-testid="triage-job-notice"]');
        expect(notice).toHaveLength(1);
        expect(notice[0]!.textContent).toContain(deleteFirst ? 'You accepted “Existing task”' : '“Spare task” is deleted');
        await pressGraphButton(page, 'Undo');
        if (deleteFirst) {
            await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'ready_for_review' }));
            expect(deletedGraphRow(graph, 'spare')).toHaveLength(1);
        } else {
            expect(deletion.started).not.toHaveBeenCalled();
            await seesText('Spare task');
            expect(graph.readStored('old').state).toBe('completed');
        }
    } finally {
        answer.resolve(); deletion.release();
        await graph.kit.dispose();
    }
});

it.each([false, true])('accepts nothing when something newer came back meanwhile, shows it, and accepts that (encrypted Home: %s)', async encrypted => {
    const graph = await graphFixture({ encrypted });
    try {
        returnGraphTask(graph, 'The first try.', 3);
        const page = await openGraphPage(graph, 'old');
        await seesText('The first try.');
        returnGraphTask(graph, 'The second try.', 6);
        await pressGraphButton(page, 'Accept');
        await seesText('The second try.');
        await seesText('It changed while you were reading. Look at it again first.');
        expect(graph.readStored('old')).toMatchObject({ state: 'ready_for_review' });
        expect(graph.readStored('old').returnAcceptances).toBeUndefined();
        await pressGraphButton(page, 'Accept');
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'completed',
            returnAcceptances: [{ ...YES, returnVersion: 6 }] }));
    } finally { await graph.kit.dispose(); }
});

it.each([false, true])('records a yes to a pull request and completes the Task only once it is merged (merged: %s)', async merged => {
    const graph = await graphFixture();
    try {
        returnGraphTask(graph, 'The number keyboard is fixed.', 3, { merged });
        const page = await openGraphPage(graph, 'old');
        await seesText('The number keyboard is fixed.');
        if (merged) expect(document.body.textContent).toContain('It’s merged, and still waits for your Accept.');
        await pressGraphButton(page, 'Accept');
        await seesText('You accepted it.');
        expect(graph.readStored('old')).toMatchObject({ state: merged ? 'completed' : 'ready_for_review', returnAcceptances: [YES] });
        expect(document.body.textContent?.includes('It’s done once the pull request is merged.')).toBe(!merged);
        await expect(page.queryByRole('button', { name: 'Accept' })).resolves.toBeUndefined();
        await expect(page.queryByRole('button', { name: 'Mark as done' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('does not offer Accept when the pull request belongs to a different attempt', async () => {
    const graph = await graphFixture();
    try {
        returnGraphTask(graph, 'The latest result.', 3, {});
        const task = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, handoff: { ...task.handoff, attempt: { sessionId: 'earlier-session' } } };
        const page = await openGraphPage(graph, 'old');
        await seesText('The latest result.');
        await expect(page.queryByRole('button', { name: 'Accept' })).resolves.toBeUndefined();
        await expect(page.queryByRole('button', { name: 'Mark as done' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('asks again for a version that came back after an accepted one', async () => {
    const graph = await graphFixture();
    try {
        returnGraphTask(graph, 'The second try.', 6, {});
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), returnAcceptances: [YES] };
        const page = await openGraphPage(graph, 'old');
        await seesText('The second try.');
        expect(document.body.textContent).toContain('An earlier version was accepted. This one is new.');
        expect(document.body.textContent).not.toContain('You accepted it.');
        await expect(page.getByRole('button', { name: 'Accept' })).resolves.toBeDefined();
    } finally { await graph.kit.dispose(); }
});

it('uses the saved Start at once when sending an unstarted Task to a Session', async () => {
    const graph = await graphFixture({ childOnly: true, access: 'edit' });
    const dispatch = vi.fn();
    const resolvePrompt = vi.fn();
    try {
        const task = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'unstarted' };
        const page = await openGraphPage(graph, 'old', {
            onHarness({ accountKv }) {
                accountKv.seed(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, {
                    ...TRIAGE_SEEDED_ACTIONS_V1,
                    taskDefaults: { handoverPrompt: 'handover-notes' },
                    actions: TRIAGE_SEEDED_ACTIONS_V1.actions.map(action =>
                        action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1 && action.target.kind === 'agent'
                            ? { ...action, target: { ...action.target, delivery: 'send' } } : action),
                });
            },
            selectActionInput: async () => ({ kind: 'sessionAddress', session: { serverId: graph.viewer.serverId, sessionId: 'recipient' } }),
            async executeAction({ action, input }) {
                if (action === 'prompts.invocation.resolve') {
                    resolvePrompt(input);
                    return { status: 'resolved', text: 'Handover instructions' };
                }
                if (testkitTriageActionId(action) === TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1) {
                    dispatch(input);
                    return { v: 1, type: 'sent', sessionId: 'recipient', delivery: 'accepted' };
                }
            },
        });
        await pressGraphButton(page, 'Send to a Session…');
        await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ handoff: expect.objectContaining({ delivery: 'send' }) })));
        expect(resolvePrompt).not.toHaveBeenCalled();
    } finally { await graph.kit.dispose(); }
});

it.each([
    ['view', 1440], ['view', 390], ['edit', 1440], ['edit', 390],
] as const)('shows Task launch offers only when the reader can edit (%s at %ipx)', async (access, width) => {
    const graph = await graphFixture({ childOnly: true, access });
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, state: 'unstarted' };
        const page = await openGraphPage(graph, 'old', { taskShareSheet: { open: vi.fn() } });
        await page.findByRole('heading', { name: 'Existing task' });
        await seesText(access === 'edit' ? 'Shared with you · You can edit' : 'Shared with you · View only');
        await measureFillRegion(width);
        const buttons = (await page.getAllByRole('button')).map(button => button.name ?? '');
        for (const offer of [/^Start(?: with .+)?$/, /^Start options$/, /^Start a Session$/, /^Send to a Session…$/]) {
            expect.soft(buttons.some(name => offer.test(name)), String(offer)).toBe(access === 'edit');
        }
        await pressGraphButton(page, 'More actions');
        await expect(page.findByRole('menuitem', { name: 'Share…' })).resolves.toBeDefined();
        const menu = (await page.queryAllByRole('menuitem')).map(item => item.name?.split(' · ')[0]);
        for (const name of ['Investigate', 'Orchestrate this']) {
            expect.soft(menu.includes(name), name).toBe(access === 'edit');
        }
        expect.soft(buttons.includes('Ask') || menu.includes('Ask'), 'Ask').toBe(access === 'edit');
    } finally { await graph.kit.dispose(); }
});

it('refreshes shared Task access once per grant change while keeping the open draft', async () => {
    let access: 'view' | 'edit' = 'edit';
    const graph = await graphFixture({ childOnly: true, get access() { return access; } });
    try {
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), notes: 'Stored notes.' };
        const page = await openGraphPage(graph, 'old', { query: 'Existing task', taskInventory: true });
        await measureFillRegion(1440);
        await pressGraphButton(page, 'Existing task');
        const scope = currentHarness!.ephemeralSharedScope;
        const row = () => readTriageListWindowSnapshot(page.context.hostApi, scope).window?.rows
            .find(item => item.entryRef.entryId === 'old');
        const exactReads = () => graph.requests.filter(request => request === 'GET /v1/tasks/account/old').length;
        const refreshList = async () => {
            await act(async () => { await refreshTriageListWindow('manual', page.context.hostApi, scope); });
        };
        const assertRowAccess = (viewOnly: boolean) => {
            const snapshot = row()?.content?.outcome.snapshot;
            expect(snapshot?.version).toBe(1);
            expect(snapshot?.taskCapabilities !== undefined).toBe(viewOnly);
        };
        const editable = 'Shared with you · You can edit';
        const viewOnly = 'Shared with you · View only';
        const expectWorkControls = async (mayEdit: boolean) => {
            for (const name of ['Start a Session', 'Send to a Session…']) {
                await vi.waitFor(async () => expect((await page.queryByRole('button', { name })) !== undefined).toBe(mayEdit));
            }
        };
        const expectAccess = async (mayEdit: boolean) => {
            await vi.waitFor(() => expect(document.body.textContent).toContain(mayEdit ? editable : viewOnly));
            await expectWorkControls(mayEdit);
        };
        await expectAccess(true);
        await vi.waitFor(() => assertRowAccess(false));
        const openingReads = exactReads();
        const changeAccess = async (next: typeof access, expectedReads: number) => {
            access = next;
            await refreshList();
            assertRowAccess(next === 'view');
            await vi.waitFor(() => expect(exactReads()).toBe(expectedReads));
        };

        await refreshList();
        expect(exactReads()).toBe(openingReads);
        await changeAccess('view', openingReads + 1);
        await expectAccess(false);
        await refreshList();
        expect(exactReads()).toBe(openingReads + 1);
        await changeAccess('edit', openingReads + 2);
        await expectAccess(true);
        await refreshList();
        expect(exactReads()).toBe(openingReads + 2);

        await pressGraphButton(page, 'Edit title and notes');
        const title = () => document.querySelector<HTMLInputElement>('input[aria-label="Title"]');
        const notes = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]');
        const typedTitle = 'Unsaved title';
        const typedNotes = 'Unsaved **notes**.  \n';
        await act(async () => {
            for (const [field, draft, prototype] of [
                [title(), typedTitle, HTMLInputElement.prototype],
                [notes(), typedNotes, HTMLTextAreaElement.prototype],
            ] as const) {
                expect(field).not.toBeNull();
                Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, draft);
                field!.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });

        await changeAccess('view', openingReads + 3);
        await expectWorkControls(false);
        expect(title()?.value).toBe(typedTitle);
        expect(notes()?.value).toBe(typedNotes);
        await changeAccess('edit', openingReads + 4);
        await expectWorkControls(true);
        expect(title()?.value).toBe(typedTitle);
        expect(notes()?.value).toBe(typedNotes);
        await refreshList();
        expect(exactReads()).toBe(openingReads + 4);
    } finally { await graph.kit.dispose(); }
});

it('shows a reader who may only view the Task what came back, without a button', async () => {
    const graph = await graphFixture({ childOnly: true, access: 'view' });
    try {
        returnGraphTask(graph, 'Both emails are written.', 3);
        const page = await openGraphPage(graph, 'old');
        await expect(page.findByRole('heading', { name: 'Existing task' })).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Accept' })).resolves.toBeUndefined();
        await expect(page.queryByRole('button', { name: 'Mark as done' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('keeps the step when Home cannot be reached, and accepts once it can', async () => {
    const graph = await graphFixture();
    try {
        returnGraphTask(graph, 'Both emails are written.', 3);
        const page = await openGraphPage(graph, 'old');
        await seesText('Both emails are written.');
        graph.network.down = true;
        await pressGraphButton(page, 'Accept');
        await vi.waitFor(() => expect(document.querySelector('[role="alert"], [role="status"]')).not.toBeNull());
        expect(document.body.textContent).not.toContain('You accepted it.');
        expect(graph.readStored('old').state).toBe('ready_for_review');
        graph.network.down = false;
        await pressGraphButton(page, 'Accept');
        await vi.waitFor(() => expect(graph.readStored('old')).toMatchObject({ state: 'completed', returnAcceptances: [YES] }));
    } finally { await graph.kit.dispose(); }
});

async function pressGraphButton(shell: PluginUiTestkit, name: string) {
    const target = await vi.waitFor(async () => {
        const button = await shell.queryByRole('button', { name });
        expect(button, `Missing ${name} in ${document.body.textContent}`).toBeDefined();
        return button!;
    });
    await act(async () => { await shell.press(target); });
}

async function pressGraphChoice(label: string) {
    const item = await vi.waitFor(() => {
        const node = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]')]
            .find(choice => choice.textContent?.includes(label) && choice.getAttribute('aria-disabled') !== 'true');
        expect(node, `Missing ${label} in ${document.body.textContent}`).toBeDefined();
        return node!;
    });
    await act(async () => { item.click(); });
}

async function pressGraphMenu(shell: PluginUiTestkit, label: string) {
    await pressGraphButton(shell, 'More actions');
    await pressGraphChoice(label);
}

function graphStarts(graph: TaskGraphFixture, deletedId: string) {
    const starts: Array<{ task: string; version: number | undefined; deletes: number }> = [];
    const host = {
        selectActionInput: async () => ({ kind: 'serverStartDraft', draft: {
            executionTarget: { serverId: graph.viewer.serverId, machineId: 'machine-a' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
            directory: { kind: 'path', path: '/workspace' },
        } }),
        executeAction: async ({ action, input }) => {
            if (testkitTriageActionId(action) !== TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) return undefined;
            const { entryRef, take } = TriageStartEntrySessionInputV1Schema.parse(input);
            starts.push({ task: entryRef.entryId, version: take && 'expectedVersion' in take ? take.expectedVersion : undefined,
                deletes: deletedGraphRow(graph, deletedId).length });
            return { v: 1, type: 'linked', sessionId: 'started', disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' };
        },
    } satisfies Pick<NonNullable<Parameters<typeof openGraphPage>[2]>, 'executeAction' | 'selectActionInput'>;
    return { starts, host };
}

it.each(['start', 'undo', 'refused'] as const)('uses the visible phase Start count during held deletion (%s)', async decision => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const deletion = delayGraphDeletion(graph, 'spare');
    const { starts, host } = graphStarts(graph, 'spare');
    try {
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true };
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), group: true };
        const task = { ...graph.readStored('destination'), parentId: 'old', createdBy: graph.viewer.accountId };
        graph.rows.set('todo.keep', { value: { ...task, id: 'keep', title: 'Keep task' }, version: 3 });
        graph.rows.set('todo.spare', { value: { ...task, id: 'spare', title: 'Spare task' }, version: 7 });
        const page = await openGraphPage(graph, 'old', { holdDelete: true, ...host });
        await page.findByRole('button', { name: 'Start 2 Tasks' });
        await pressGraphButton(page, 'More for Spare task');
        await pressGraphChoice('Delete');
        await seesText('“Spare task” is deleted');
        await page.findByRole('button', { name: 'Start 1 Task' });
        expect(await page.queryByRole('button', { name: 'Start 2 Tasks' })).toBeUndefined();
        if (decision === 'undo') {
            await pressGraphButton(page, 'Undo');
            await page.findByRole('button', { name: 'Start 2 Tasks' });
            expect(deletedGraphRow(graph, 'spare')).toHaveLength(0);
            expect(starts).toEqual([]);
            return;
        }

        await pressGraphButton(page, 'Start 1 Task');
        await vi.waitFor(() => expect(deletion.started).toHaveBeenCalledOnce());
        expect(starts).toEqual([]);
        if (decision === 'refused') {
            graph.rows.get('todo.spare')!.version++;
        }
        await act(async () => { deletion.release(); });
        if (decision === 'refused') {
            await seesText('“Spare task” is still there');
            expect(deletedGraphRow(graph, 'spare')).toHaveLength(0);
        }
        await vi.waitFor(() => expect(starts).toEqual([{ task: 'keep', version: 3, deletes: decision === 'refused' ? 0 : 1 }]));
        if (decision === 'refused') {
            await pressGraphButton(page, 'Start 2 Tasks');
            await vi.waitFor(() => expect(starts).toHaveLength(3));
            await seesText('“Spare task” is still there');
        }
    } finally { deletion.release(); await graph.kit.dispose(); }
});

it.each(['start', 'undo'] as const)('stops leading to a phase during held deletion (%s)', async decision => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const deletion = delayGraphDeletion(graph, 'old');
    const { starts, host } = graphStarts(graph, 'old');
    try {
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true };
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), group: true, createdBy: graph.viewer.accountId };
        graph.rows.set('todo.child', { version: 2, value: {
            ...graph.readStored('destination'), id: 'child', title: 'Phase task', parentId: 'old',
        } });
        const page = await openGraphPage(graph, 'other', { holdDelete: true, ...host });
        await page.findByRole('button', { name: 'Start Existing task' });
        await pressGraphButton(page, 'More for Existing task');
        await pressGraphChoice('Delete');
        await seesText('“Existing task” is deleted');
        expect(await page.queryByRole('button', { name: 'Start Existing task' })).toBeUndefined();
        if (decision === 'undo') {
            await pressGraphButton(page, 'Undo');
            await page.findByRole('button', { name: 'Start Existing task' });
            return;
        }

        await pressGraphButton(page, 'Start 1 Task');
        await vi.waitFor(() => expect(deletion.started).toHaveBeenCalledOnce());
        expect(starts).toEqual([]);
        await act(async () => { deletion.release(); });
        await vi.waitFor(() => expect(starts).toEqual([{ task: 'child', version: 3, deletes: 1 }]));
        expect(graph.readStored('child').parentId).toBe('other');
    } finally { deletion.release(); await graph.kit.dispose(); }
});

it.each([false, true])('says after the pause that a separately shared grandchild can still be started (%s)', async shared => {
    const graph = await graphFixture({ taskGrants: id => shared && id === 'nested' ? [{
        principal: { kind: 'team', teamId: 'team' }, accessLevel: 'edit',
        createdByAccountId: 'account', createdAt: 1, display: { name: 'Another team' },
    }] : [] });
    const sentence = 'People you gave only one task can still start it.';
    const grantReads = () => graph.requests.filter(request => request.endsWith('/grants'));
    try {
        graph.rows.set('todo.destination', { value: { ...graph.readStored('destination'), parentId: 'other' }, version: 1 });
        if (shared) graph.rows.set('todo.nested', {
            value: { ...graph.readStored('destination'), id: 'nested', title: 'Nested work', parentId: 'old' }, version: 1,
        });
        if (shared) graph.rows.set('todo.finished', {
            value: { ...graph.readStored('destination'), id: 'finished', title: 'Finished work', parentId: 'old', state: 'completed', done: true },
            version: 1,
        });
        const job = await openGraphPage(graph, 'other');
        await job.findByRole('button', { name: 'More actions' });
        expect(grantReads()).toEqual([]);
        await pressGraphMenu(job, 'Pause new work');
        await vi.waitFor(() => expect(grantReads().sort()).toEqual([
            'GET /v1/tasks/account/destination/grants',
            ...(shared ? ['GET /v1/tasks/account/nested/grants'] : []),
            'GET /v1/tasks/account/old/grants',
        ]));
        if (shared) await vi.waitFor(() => expect(document.body.textContent).toContain(sentence));
        else expect(document.body.textContent).not.toContain(sentence);
        await pressGraphButton(job, 'Allow new work');
        await vi.waitFor(() => expect(document.body.textContent).not.toContain('New work paused'));
        expect(document.body.textContent).not.toContain(sentence);
    } finally { await graph.kit.dispose(); }
});

it.each([
    ['destination', 'Show the basket', 'After “Show the basket”'],
    ['missing', '1 blocker you can’t see here', 'Waits for something you can’t see here'],
] as const)('names once what a waiting Task needs (%s) and restores Start when it can be taken', async (blockerId, label, line) => {
    const graph = await graphFixture();
    try {
        const { parentId: _parent, ...task } = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, blockedBy: [blockerId] };
        graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), title: 'Show the basket' };
        const openNewSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openNewSession']>>();
        const waiting = await openGraphPage(graph, 'old', { openNewSession });
        await waiting.findByRole('button', { name: 'Ask' });
        await pressGraphButton(waiting, 'More actions');
        await waiting.findByRole('menuitem', { name: 'Investigate' });
        const isWorkLaunch = ({ name }: { name?: string }) => /^(?:Start(?:$| with | a Session)|Send to a Session|Review first)/u.test(name ?? '');
        const controls = [...await waiting.queryAllByRole('button'), ...await waiting.queryAllByRole('menuitem')];
        expect(controls.filter(isWorkLaunch).map(({ name }) => name)).toEqual([]);
        expect(openNewSession).not.toHaveBeenCalled();
        await seesText(label);
        expect(document.body.textContent).not.toContain(line);

        mounted.splice(mounted.indexOf(waiting), 1);
        await act(async () => { await waiting.dispose(); });
        graph.rows.set(`todo.${blockerId}`, { version: 1,
            value: { ...graph.readStored('destination'), id: blockerId, state: 'completed', done: true } });
        const ready = await openGraphPage(graph, 'old', { openNewSession });
        await vi.waitFor(async () => {
            const start = (await ready.queryAllByRole('button')).find(isWorkLaunch);
            expect(start).toBeDefined();
        });
        expect(document.body.textContent).not.toContain(line);
    } finally { await graph.kit.dispose(); }
});

it.each([false, true])('removes a finished prerequisite from a saved plan Task (encrypted: %s)', async encrypted => {
    const graph = await graphFixture({ encrypted });
    try {
        const saved = await graph.execute('tasks.internal.create', { plan: {
            title: 'Checkout plan', sessionId: 'lead', source: { kind: 'plan_run', id: 'checkout' },
            tasks: [
                { id: 'keep', title: 'Keep the basket for thirty days' },
                { id: 'restore', title: 'Show the saved basket after signing in', blockedBy: ['keep'] },
                { id: 'verify', title: 'Verify checkout', blockedBy: ['restore'] },
            ],
        } });
        expect(saved).toMatchObject({ status: 'plan_applied' });
        if (saved.status !== 'plan_applied') throw new Error('Expected the saved checkout plan');
        const [keep, restore, verify] = saved.tasks;
        const before = graph.rows.get(`todo.${keep!.taskId}`)!;
        await expect(graph.execute('tasks.internal.transition', {
            taskId: keep!.taskId, expectedVersion: before.version, state: 'completed',
        })).resolves.toMatchObject({ status: 'applied' });

        const task = await openGraphPage(graph, restore!.taskId);
        await seesText('Needs');
        await pressGraphButton(task, 'Remove, Keep the basket for thirty days');
        await vi.waitFor(() => expect(graph.readStored(restore!.taskId).blockedBy, document.body.textContent).toEqual([]));
        await expect(task.queryByRole('button', { name: 'Remove, Keep the basket for thirty days' })).resolves.toBeUndefined();
        expect(graph.readStored(keep!.taskId).state).toBe('completed');
        expect(graph.readStored(verify!.taskId).blockedBy).toEqual([restore!.taskId]);
        expect(document.body.textContent).not.toContain('Request failed.');
    } finally { await graph.kit.dispose(); }
});

it('says on a Task what its job waits for, until somebody has begun it', async () => {
    const graph = await graphFixture();
    try {
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true, blockedBy: ['destination'] };
        graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), title: 'Show the basket' };
        const waiting = await openGraphPage(graph, 'old');
        await seesText('After “Show the basket”');
        mounted.splice(mounted.indexOf(waiting), 1);
        await act(async () => { await waiting.dispose(); });

        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), state: 'started' };
        const begun = await openGraphPage(graph, 'old');
        await begun.findByRole('button', { name: 'More actions' });
        expect(document.body.textContent).not.toContain('After “Show the basket”');
    } finally { await graph.kit.dispose(); }
});

it('names an inherited blocker on the job page and keeps its piece out of Start', async () => {
    const graph = await graphFixture();
    try {
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true, blockedBy: ['destination'] };
        graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), title: 'Show the basket' };
        const page = await openGraphPage(graph, 'other');
        await seesText('After “Show the basket”');
        expect(await page.queryByRole('button', { name: 'Start Existing task' })).toBeUndefined();
        expect(await page.queryByRole('button', { name: 'Start 1 Task' })).toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('offers to send the unsent and refused issues when a saved plan opens its job', async () => {
    const graph = await graphFixture();
    const destination = { source: SOURCE, sourceInstanceId: INSTANCE, kindId: 'issue', placeId: 'project', initialStatusId: 'backlog' };
    const calls: JsonValue[] = [];
    try {
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true, savedPlanJobTaskId: 'other', creationIntent: 'tracker_copy' };
        const attempt = { source: SOURCE, sourceInstanceId: INSTANCE, kindId: 'issue', id: '597d003e-aed6-466c-9af0-111202e3aec5' };
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), savedPlanJobTaskId: 'other', creationIntent: 'tracker_copy',
            trackerCopyAttempt: { ...attempt, refused: true } };
        graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), parentId: 'other', savedPlanJobTaskId: 'other', creationIntent: 'tracker_copy',
            trackerCopyAttempt: { ...attempt, id: 'ed988c22-b142-4275-83ec-10383b1c9227' } };
        await openGraphPage(graph, 'other', {
            taskInventory: true,
            launchInput: { savedPlanTrackerCopy: { jobTaskId: 'other', destination } },
            executeAction: async ({ action, input }) => {
                const { pluginId, localId } = triageProtocol.TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1;
                if (typeof action === 'string' || action.pluginId !== pluginId || action.localId !== localId) return undefined;
                if (input === undefined) throw new Error('Expected the job copy input');
                calls.push(input);
                return { kind: 'refused', reason: 'tracker_offline' };
            },
        });
        const notice = (kind: string) => document.querySelector(`[data-testid="triage-job-tracker-${kind}"]`);
        const button = (kind: string) => notice(kind)?.querySelector<HTMLElement>('button, [role="button"]');
        await vi.waitFor(() => expect(notice('unsent')).toBeTruthy());
        expect(button('unknown')).toBeNull();
        expect(calls).toEqual([]);

        const send = button('unsent');
        if (!send) throw new Error('Unsent issues have no send button');
        await act(async () => { send.click(); });
        await vi.waitFor(() => expect(calls).toEqual([{ v: 1, jobTaskId: 'other', destination, taskIds: ['other'] }]));
        const retry = button('refused');
        if (!retry) throw new Error('Refused issues have no retry button');
        await act(async () => { retry.click(); });
        await vi.waitFor(() => expect(calls).toHaveLength(2));
        expect(calls[1]).toMatchObject({
            v: 1, jobTaskId: 'other', destination, taskIds: expect.arrayContaining(['old']),
        });
        expect(calls[1]).not.toMatchObject({ taskIds: expect.arrayContaining(['destination']) });
    } finally { await graph.kit.dispose(); }
});

it('pauses a job on the Tasks page, reopens its child and clears the pause', async () => {
    const graph = await graphFixture();
    try {
        const job = await openGraphPage(graph, 'other');
        await pressGraphMenu(job, 'Pause new work');
        await vi.waitFor(() => expect(graph.readStored('other').hold).toBeDefined());
        mounted.splice(mounted.indexOf(job), 1);
        await act(async () => { await job.dispose(); });

        const child = await openGraphPage(graph, 'old');
        await expect(child.getByText('Paused with Existing job')).resolves.toBeDefined();
        await pressGraphButton(child, 'Allow new work');
        await vi.waitFor(() => expect(graph.readStored('other').hold).toBeUndefined());
        await vi.waitFor(async () => expect(await child.queryByRole('button', { name: 'Allow new work' })).toBeUndefined());
    } finally { await graph.kit.dispose(); }
});

it('takes the reason from whoever paused the Task and shows it to everybody else', async () => {
    const graph = await graphFixture();
    const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Say why"]');
    const say = async (words: string) => {
        await act(async () => {
            field()!.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field()!, words);
            field()!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { field()!.blur(); });
    };
    try {
        const job = await openGraphPage(graph, 'other');
        await pressGraphMenu(job, 'Pause new work');
        await vi.waitFor(() => expect(field()).not.toBeNull());
        await say('Until Sam has read it');
        await vi.waitFor(() => expect(graph.readStored('other').hold?.reason).toBe('Until Sam has read it'));
        expect(field()!.value).toBe('Until Sam has read it');
        mounted.splice(mounted.indexOf(job), 1);
        await act(async () => { await job.dispose(); });

        const reopened = await openGraphPage(graph, 'other');
        await expect(reopened.findByRole('button', { name: 'Allow new work' })).resolves.toBeDefined();
        await vi.waitFor(() => expect(field()?.value).toBe('Until Sam has read it'));
        await say('');
        expect(field()!.value).toBe('Until Sam has read it');
        mounted.splice(mounted.indexOf(reopened), 1);
        await act(async () => { await reopened.dispose(); });

        const row = graph.rows.get('todo.other')!;
        row.value = { ...graph.readStored('other'), hold: { ...graph.readStored('other').hold!, by: { kind: 'person', accountId: 'sam' } } };
        const again = await openGraphPage(graph, 'other');
        await expect(again.findByRole('button', { name: 'Allow new work' })).resolves.toBeDefined();
        expect(field()).toBeNull();
        expect(document.body.textContent).toContain('Until Sam has read it');
    } finally { await graph.kit.dispose(); }
});

async function leaveGraphPage(page: PluginUiTestkit) {
    mounted.splice(mounted.indexOf(page), 1);
    await act(async () => { await page.dispose(); });
}

const deletedGraphRow = (graph: TaskGraphFixture, id: string) =>
    graph.requests.filter(request => request.startsWith('DELETE ') && request.endsWith('/' + id + '/delete'));

it.each(['undo', 'expiry'] as const)('holds own phase deletion on its job until %s', async decision => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const scope = createTriageEphemeralSharedScopeFixture();
    try {
        const destinations: string[] = [];
        const held = vi.fn();
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), group: true };
        const child = await openGraphPage(graph, 'old', { scope, holdDelete: held,
            onOpenTaskGraphDestination: subPath => destinations.push(subPath) });
        await pressGraphMenu(child, 'Delete the phase');
        await vi.waitFor(() => expect(destinations).toEqual([
            buildTriageRouteSubPathV1({ ...TRIAGE_MY_TASKS_ROUTE_LENS_V1, selection: graph.ref('other') }),
        ]));
        expect(graph.previews).toHaveLength(0);
        expect(await child.queryByRole('button', { name: 'Undo' })).toBeUndefined();
        if (decision === 'undo') await leaveGraphPage(child);

        const job = decision === 'undo'
            ? await openGraphPage(graph, 'other', { scope, holdDelete: held, subPath: destinations[0] })
            : child;
        if (decision === 'expiry') {
            await act(async () => { await child.updatePageLocation(destinations[0]!); });
        }
        await job.findByRole('heading', { name: 'Existing job' });
        await job.findByRole('button', { name: 'Undo' });
        expect(await job.queryByText('Existing task')).toBeUndefined();
        expect(graph.previews).toHaveLength(0);
        expect(deletedGraphRow(graph, 'old')).toHaveLength(0);
        if (decision === 'undo') {
            const reload = await openGraphPage(graph, 'other', {
                scope: createTriageEphemeralSharedScopeFixture(), holdDelete: held, subPath: destinations[0],
            });
            await vi.waitFor(() => reload.getByText('Existing task'));
            expect(await reload.queryByRole('button', { name: 'Undo' })).toBeUndefined();
            expect(held).toHaveBeenCalledTimes(1);
            expect(deletedGraphRow(graph, 'old')).toHaveLength(0);
            await leaveGraphPage(reload);
            await pressGraphButton(job, 'Undo');
            await vi.waitFor(() => job.getByText('Existing task'));
            expect(deletedGraphRow(graph, 'old')).toHaveLength(0);
            expect(graph.rows.has('todo.old')).toBe(true);
        } else {
            await vi.waitFor(() => expect(deletedGraphRow(graph, 'old')).toHaveLength(1), { timeout: 11_000 });
            await leaveGraphPage(job);
            expect(deletedGraphRow(graph, 'old')).toHaveLength(1);
        }
    } finally { await graph.kit.dispose(); }
}, 18_000);

it.each(['same page', 'new page'] as const)('holds a whole job on the Tasks list (%s) and restores the job on Undo', async destination => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const scope = createTriageEphemeralSharedScopeFixture();
    try {
        const destinations: string[] = [];
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true, createdBy: graph.viewer.accountId };
        graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), createdBy: graph.viewer.accountId };
        const job = await openGraphPage(graph, 'other', { scope, holdDelete: true,
            // The host answers an open with a launch, also where the page is already mounted.
            explicitOpen: () => destinations.length > 0,
            onOpenTaskGraphDestination: subPath => destinations.push(subPath) });
        await pressGraphMenu(job, 'Delete the job');
        await vi.waitFor(() => expect(destinations).toEqual([buildTriageRouteSubPathV1(TRIAGE_MY_TASKS_ROUTE_LENS_V1)]));
        expect(graph.previews).toHaveLength(0);
        if (destination === 'same page') await act(async () => { await job.updatePageLocation(destinations[0]!); });
        else await leaveGraphPage(job);
        const list = destination === 'same page' ? job
            : await openGraphPage(graph, 'other', { scope, holdDelete: true, subPath: destinations[0] });
        await measureFillRegion(1200);
        await list.findByRole('button', { name: 'Undo' });
        await vi.waitFor(() => list.getByText('Its Task stays in your list.'));
        await vi.waitFor(() => list.getByText('Destination job'));
        expect(await list.queryByText('Existing job')).toBeUndefined();
        expect(deletedGraphRow(graph, 'other')).toHaveLength(0);
        await pressGraphButton(list, 'Undo');
        await vi.waitFor(() => list.getByText('Existing job'));
        expect(deletedGraphRow(graph, 'other')).toHaveLength(0);
    } finally { await graph.kit.dispose(); }
});

it('leaves the job and its phase alone when the deletion confirmation is declined', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const scope = createTriageEphemeralSharedScopeFixture();
    try {
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), group: true };
        const destinations: string[] = [];
        const decline = vi.fn(() => false);
        const child = await openGraphPage(graph, 'old', { scope, holdDelete: decline,
            onOpenTaskGraphDestination: subPath => destinations.push(subPath) });
        await pressGraphMenu(child, 'Delete the phase');
        await vi.waitFor(() => expect(destinations).toHaveLength(1));
        await leaveGraphPage(child);
        const job = await openGraphPage(graph, 'other', { scope, holdDelete: decline, subPath: destinations[0] });
        await vi.waitFor(() => expect(decline).toHaveBeenCalledTimes(1));
        await job.findByRole('heading', { name: 'Existing job' });
        await vi.waitFor(() => job.getByText('Existing task'));
        expect(await job.queryByRole('button', { name: 'Undo' })).toBeUndefined();
        expect(deletedGraphRow(graph, 'old')).toHaveLength(0);
        expect(graph.rows.has('todo.old')).toBe(true);
    } finally { await graph.kit.dispose(); }
});

it.each(['refused', 'wrong page', 'reload', 'other Account', 'disappeared'] as const)(
    'drops or isolates own Task deletion when the destination is %s', async scenario => {
        const graph = await graphFixture({ conflictOnDelete: false });
        const scope = createTriageEphemeralSharedScopeFixture();
        const target = scenario === 'other Account'
            ? { ...graph, viewer: { ...graph.viewer, accountId: 'other-viewer' } }
            : graph;
        const held = vi.fn();
        const onNotification = vi.fn();
        try {
            const destinations: string[] = [];
            const child = await openGraphPage(graph, 'old', { scope, holdDelete: held, onNotification,
                onOpenTaskGraphDestination: subPath => {
                    destinations.push(subPath);
                    if (scenario === 'refused') throw new Error('Surface unavailable');
                } });
            await pressGraphMenu(child, 'Delete');
            await vi.waitFor(() => expect(destinations).toHaveLength(1));
            expect(graph.previews).toHaveLength(0);
            if (scenario === 'refused') {
                await vi.waitFor(() => expect(onNotification).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' })));
            }
            await leaveGraphPage(child);
            if (scenario === 'wrong page') {
                const unrelated = await openGraphPage(graph, 'destination', { scope, holdDelete: held });
                await unrelated.findByRole('heading', { name: 'Destination job' });
                await leaveGraphPage(unrelated);
            }
            if (scenario === 'disappeared') graph.rows.delete('todo.old');
            const job = await openGraphPage(target, 'other', {
                holdDelete: held, subPath: destinations[0],
                scope: scenario === 'reload' ? createTriageEphemeralSharedScopeFixture() : scope,
            });
            await job.findByRole('heading', { name: 'Existing job' });
            if (scenario !== 'disappeared') await vi.waitFor(() => job.getByText('Existing task'));
            await leaveGraphPage(job);
            expect(graph.previews).toHaveLength(0);
            expect(held).not.toHaveBeenCalled();
            expect(deletedGraphRow(graph, 'old')).toHaveLength(0);
        } finally { await graph.kit.dispose(); }
    },
);

function delayGraphDeletion(graph: TaskGraphFixture, id: string) {
    const started = vi.fn();
    const answer = Promise.withResolvers<void>();
    const execute = graph.host.executeAction.bind(graph.host);
    const calls = vi.spyOn(graph.host, 'executeAction').mockImplementation(async (action, input, options) => {
        if (action === TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 && (input as { taskId?: string }).taskId === id) {
            started();
            await answer.promise;
        }
        return execute(action, input, options);
    });
    return { started, release: answer.resolve, calls };
}

it('rereads healthy Tasks on a nameless signal, reports refused refresh, and recovers on the next signal', async () => {
    const graph = await graphFixture();
    try {
        const refusedHostReads = new Set<string>();
        const watchers = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true, createdBy: graph.viewer.accountId, title: 'Existing job' };
        const page = await mountShell({
            taskGraph: graph, taskInventory: true, sharedTask: true, accountData: true,
            noScannedEntries: true, refusedHostReads,
            async watchAccountData(selection, listener) {
                if (selection.kind === 'internalTasks') watchers.add(listener);
                return { dispose() { watchers.delete(listener); } };
            },
            subPath: buildTriageRouteSubPathV1({ ...TRIAGE_MY_TASKS_ROUTE_LENS_V1, selection: null }),
        });
        await measureFillRegion(1440);
        const snapshot = () => readTriageListWindowSnapshot(page.context.hostApi, currentHarness!.ephemeralSharedScope);
        const reads = () => graph.requests.filter(request => request.startsWith('GET /v1/tasks?') || request === 'GET /v1/tasks').length;
        await vi.waitFor(() => {
            expect(snapshot().window?.coverage).toBe('complete');
            expect(watchers.size).toBeGreaterThan(0);
        });
        const reconnect = async () => {
            await act(async () => { for (const watcher of watchers) watcher(undefined); });
        };
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true, createdBy: graph.viewer.accountId, title: 'Changed Task' };
        const beforeHealthyReconnect = reads();
        await reconnect();
        await vi.waitFor(() => expect(reads()).toBe(beforeHealthyReconnect + 1));
        await vi.waitFor(() => expect(document.body.textContent).toContain('Changed Task'));

        refusedHostReads.add(TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1);
        await act(async () => {
            await refreshTriageListWindow('manual', page.context.hostApi, currentHarness!.ephemeralSharedScope);
        });
        await vi.waitFor(() => expect(snapshot().freshness).toBe('stale'));
        const taskLane = () => snapshot().window?.lanes.find(lane =>
            lane.source.pluginId === graph.ref('old').source.pluginId
                && lane.source.localId === graph.ref('old').source.localId);
        expect(taskLane()?.health.kind).toBe('unavailable');
        expect(snapshot().unreadableSources?.map(source => source.sourceInstanceId)).toContain(taskLane()?.sourceInstanceId);
        await vi.waitFor(() => {
            const review = document.querySelector('[aria-label$="source needs attention"], [aria-label$="sources need attention"]');
            expect(review?.getAttribute('aria-label') ?? document.body.textContent).toMatch(/needs? attention|sources could not be reached/i);
        });
        expect(document.body.textContent).not.toContain('Happier tasks may have more');
        await expect(page.queryByRole('button', { name: 'Load more' })).resolves.toBeUndefined();

        refusedHostReads.clear();
        const beforeRecovery = reads();
        await reconnect();
        await vi.waitFor(() => expect(snapshot().window?.coverage).toBe('complete'));
        expect(reads()).toBe(beforeRecovery + 1);
    } finally { await graph.kit.dispose(); }
});


function seedTaskJobs(graph: TaskGraphFixture, jobCount: number, piecesPerJob: number): void {
    const { parentId: _parent, ...task } = graph.readStored('old');
    graph.rows.clear();
    for (let job = 1; job <= jobCount; job++) {
        const id = `job-${job}`;
        graph.rows.set(`todo.${id}`, { version: 1, value: {
            ...task, id, group: true, title: `Small job Task ${job}`, createdBy: graph.viewer.accountId,
        } });
        for (let piece = 1; piece <= piecesPerJob; piece++) {
            const childId = `${id}-piece-${piece}`;
            graph.rows.set(`todo.${childId}`, { version: 1, value: {
                ...task, id: childId, parentId: id, title: `Piece ${job}.${piece}`, createdBy: graph.viewer.accountId,
            } });
        }
    }
}

it('treats a five-job page with only folded pieces left as complete', async () => {
    const graph = await graphFixture();
    try {
        seedTaskJobs(graph, 5, 33);
        const page = await openGraphPage(graph, 'job-1', { hostedDetail: true, taskInventory: true });
        await measureFillRegion(1440);
        await page.findByRole('heading', { name: 'Small job Task 1' });
        await vi.waitFor(() => page.getByText('5 loaded'));
        expect(document.body.textContent).not.toContain('Happier tasks may have more');
        await expect(page.queryByRole('button', { name: 'Load more' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('finds a matching folded piece from the initial search', async () => {
    const graph = await graphFixture();
    try {
        seedTaskJobs(graph, 5, 33);
        const page = await openGraphPage(graph, 'job-1', { hostedDetail: true, taskInventory: true, query: 'Piece 2.19' });
        await measureFillRegion(1440);
        await vi.waitFor(() => expect(document.body.textContent).toContain('Piece 2.19'));
        await vi.waitFor(() => {
            const snapshot = readTriageListWindowSnapshot(page.context.hostApi, currentHarness!.ephemeralSharedScope);
            expect(snapshot.window?.coverage).toBe('complete');
        });
        expect(document.body.textContent).not.toContain('Happier tasks may have more');
        await expect(page.queryByRole('button', { name: 'Load more' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});

it('keeps Load more across more than one page of jobs until the last job', async () => {
    const graph = await graphFixture();
    try {
        seedTaskJobs(graph, 60, 0);
        const page = await openGraphPage(graph, 'job-1', { hostedDetail: true, taskInventory: true });
        await measureFillRegion(1440);
        await page.findByRole('heading', { name: 'Small job Task 1' });
        await vi.waitFor(async () => expect(await page.queryByRole('button', { name: 'Load more' })).toBeDefined());
        const more = await page.findByRole('button', { name: 'Load more' });
        await act(async () => { await page.press(more); });
        await vi.waitFor(() => expect(document.body.textContent).toContain('60 loaded'));
        await expect(page.queryByRole('button', { name: 'Load more' })).resolves.toBeUndefined();
    } finally { await graph.kit.dispose(); }
});


function watchGraphChanges(graph: TaskGraphFixture) {
    const listeners = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
    const watchAccountData: PluginUiDataClient['watchAccountData'] = async (selection, listener) => {
        if (selection.kind === 'internalTasks') listeners.add(listener);
        return { dispose() { listeners.delete(listener); } };
    };
    const push = async (id: string) => {
        await act(async () => {
            for (const listener of listeners) listener({ kind: 'internalTasks', accountId: graph.viewer.accountId,
                tasks: [{ taskId: id, ownerAccountId: graph.viewer.accountId }] });
        });
    };
    return { watchAccountData, push };
}

type OwnDeleteDestinationOptions = Pick<NonNullable<Parameters<typeof openGraphPage>[2]>,
    'scope' | 'taskInventory' | 'taskPin' | 'watchAccountData' | 'executeAction'>;

async function openTasksAfterOwnDelete(graph: TaskGraphFixture, options: OwnDeleteDestinationOptions) {
    const scope = options.scope ?? createTriageEphemeralSharedScopeFixture();
    graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true, createdBy: graph.viewer.accountId };
    graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), createdBy: graph.viewer.accountId };
    const opened = vi.fn();
    const job = await openGraphPage(graph, 'other', { scope, onOpenTaskGraphDestination: opened });
    await pressGraphMenu(job, 'Delete the job');
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    await leaveGraphPage(job);
    const list = await openGraphPage(graph, 'other', { scope, holdDelete: true, subPath: opened.mock.calls[0]![0], ...options });
    await measureFillRegion(1200);
    await vi.waitFor(() => list.getByText('Destination job'));
    return list;
}

async function reachTasksAfterOwnDelete(graph: TaskGraphFixture, options: OwnDeleteDestinationOptions = {}) {
    const list = await openTasksAfterOwnDelete(graph, options);
    await list.findByRole('button', { name: 'Undo' });
    return list;
}

it('hides a held job, keeps its Tasks in the list and folds them back on Undo', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    try {
        const firstTask = { ...graph.readStored('old'), createdBy: graph.viewer.accountId };
        graph.rows.get('todo.old')!.value = firstTask;
        graph.rows.set('todo.second', { version: 1, value: { ...firstTask, id: 'second', title: 'Second task' } });

        const list = await reachTasksAfterOwnDelete(graph, { taskInventory: true });
        expect(await list.queryByRole('button', { name: 'Existing job' })).toBeUndefined();
        await list.findByRole('button', { name: 'Existing task' });
        await list.findByRole('button', { name: 'Second task' });

        await pressGraphButton(list, 'Undo');
        await list.findByRole('button', { name: 'Existing job' });
        expect(await list.queryByText('0 of 2 done')).toBeDefined();
        expect(await list.queryByRole('button', { name: 'Existing task' })).toBeUndefined();
        expect(await list.queryByRole('button', { name: 'Second task' })).toBeUndefined();
        expect(deletedGraphRow(graph, 'other')).toHaveLength(0);
        await leaveGraphPage(list);

        const deleting = await reachTasksAfterOwnDelete(graph, { taskInventory: true });
        await pressGraphButton(deleting, 'Close');
        await deleting.findByRole('button', { name: 'Existing task' });
        await deleting.findByRole('button', { name: 'Second task' });
        expect(await deleting.queryByRole('button', { name: 'Existing job' })).toBeUndefined();
        expect(deletedGraphRow(graph, 'other')).toHaveLength(1);
    } finally { await graph.kit.dispose(); }
});

it('keeps a pinned Task and a search result visible while their job deletion is held', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    try {
        const firstTask = { ...graph.readStored('old'), createdBy: graph.viewer.accountId };
        graph.rows.get('todo.old')!.value = firstTask;
        graph.rows.set('todo.second', { version: 1, value: { ...firstTask, id: 'second', title: 'Searchable child' } });
        graph.rows.set('todo.third', { version: 1, value: { ...graph.readStored('destination'),
            id: 'third', title: 'Searchable top-level Task', createdBy: graph.viewer.accountId } });
        const list = await reachTasksAfterOwnDelete(graph, { taskInventory: true,
            taskPin: { entryRef: graph.ref('old'), title: firstTask.title } });
        expect.soft(await list.queryByRole('button', { name: 'Existing task' }), 'pinned Task').toBeDefined();
        expect(await list.queryByRole('button', { name: 'Existing job' })).toBeUndefined();
        await list.findByRole('button', { name: 'Searchable child' });

        await act(async () => {
            await list.updatePageLocation(buildTriageRouteSubPathV1({ ...TRIAGE_MY_TASKS_ROUTE_LENS_V1, query: 'Searchable' }));
        });
        await list.findByRole('button', { name: 'Searchable top-level Task' });
        expect(await list.queryByRole('button', { name: 'Destination job' })).toBeUndefined();
        expect.soft(await list.queryByRole('button', { name: 'Searchable child' }), 'Task found by search').toBeDefined();
        expect(await list.queryByRole('button', { name: 'Undo' })).toBeDefined();
    } finally { await graph.kit.dispose(); }
});

it('keeps Try again after the Home refuses the arrived delete preview', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const failedPreview = Promise.withResolvers<void>();
    const refused = vi.fn();
    const execute = graph.host.executeAction.bind(graph.host);
    vi.spyOn(graph.host, 'executeAction').mockImplementation(async (action, input, options) => {
        if (action === 'tasks.internal.read' && (input as { preview?: { kind: string } }).preview?.kind === 'delete'
            && !refused.mock.calls.length) {
            refused();
            await failedPreview.promise;
            return { status: 'failed', reason: 'server_unreachable' };
        }
        return execute(action, input, options);
    });
    try {
        const list = await openTasksAfterOwnDelete(graph, { taskInventory: true });
        await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
        await act(async () => { failedPreview.resolve(); });
        expect.soft(await list.queryByText('“Existing job” is still there'), 'deletion refusal card').toBeDefined();
        expect(deletedGraphRow(graph, 'other')).toHaveLength(0);

        await pressGraphButton(list, 'Try again');
        await list.findByRole('button', { name: 'Undo' });
    } finally { failedPreview.resolve(); await graph.kit.dispose(); }
});

it('keeps a deleted job hidden and its Task in the list when the Tasks refresh fails', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const refresh = Promise.withResolvers<void>();
    const failedRefresh = vi.fn();
    try {
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), createdBy: graph.viewer.accountId };
        const list = await reachTasksAfterOwnDelete(graph, { taskInventory: true, executeAction: async ({ action }) => {
            if (action !== TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1 || deletedGraphRow(graph, 'other').length === 0) return undefined;
            failedRefresh();
            await refresh.promise;
            throw new PluginError({ code: 'unavailable', retryable: true });
        } });
        expect(await list.queryByRole('button', { name: 'Existing job' })).toBeUndefined();
        await pressGraphButton(list, 'Close');
        await vi.waitFor(() => expect(failedRefresh).toHaveBeenCalled());
        await act(async () => { refresh.resolve(); });
        await list.findByRole('button', { name: 'Destination job' });
        expect(deletedGraphRow(graph, 'other')).toHaveLength(1);
        expect(await list.queryByRole('button', { name: 'Existing job' })).toBeUndefined();
        await list.findByRole('button', { name: 'Existing task' });
    } finally { refresh.resolve(); await graph.kit.dispose(); }
});

it('own-page delete repair waits for a held phase answer before the job opens Tasks', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const first = delayGraphDeletion(graph, 'old');
    try {
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), group: true };
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), group: true };
        const opened = vi.fn();
        const job = await openGraphPage(graph, 'other', { holdDelete: true, onOpenTaskGraphDestination: opened });
        await pressGraphButton(job, 'More for Existing task');
        await pressGraphChoice('Delete');
        await job.findByRole('button', { name: 'Undo' });

        await pressGraphMenu(job, 'Delete the job');
        expect(opened).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(first.started).toHaveBeenCalledOnce());
        await act(async () => { first.release(); });
        await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
        expect(deletedGraphRow(graph, 'old')).toHaveLength(1);
    } finally { first.release(); await graph.kit.dispose(); }
});

it.each(['on its own', 'beside an open Task', 'of the open Task'] as const)('deletes from a row with Undo and no question, %s', async place => {
    const graph = await graphFixture({ conflictOnDelete: false });
    try {
        graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), createdBy: graph.viewer.accountId };
        graph.rows.set('todo.third', { version: 1, value: { ...graph.readStored('destination'), id: 'third', title: 'Third task' } });
        const held = vi.fn();
        const list = await openGraphPage(graph, 'destination', { holdDelete: held, taskInventory: true, hostedDetail: place !== 'on its own',
            ...(place === 'on its own' ? { subPath: buildTriageRouteSubPathV1(TRIAGE_MY_TASKS_ROUTE_LENS_V1) }
                : { selection: graph.ref(place === 'of the open Task' ? 'destination' : 'third') }) });
        await measureFillRegion(1440);

        await pressGraphButton(list, 'More actions for Destination job');
        await pressGraphChoice('Delete');
        await list.findByRole('button', { name: 'Undo' });
        await seesText('“Destination job” is deleted');
        expect(held).toHaveBeenCalledOnce();
        expect(deletedGraphRow(graph, 'destination')).toHaveLength(0);
        expect(await list.queryByRole('button', { name: 'More actions for Destination job' })).toBeUndefined();
        if (place === 'of the open Task') {
            await vi.waitFor(async () => expect(await list.queryByRole('heading', { name: 'Destination job' })).toBeUndefined());
        }

        await pressGraphButton(list, 'Undo');
        await list.findByRole('button', { name: 'More actions for Destination job' });
        expect(deletedGraphRow(graph, 'destination')).toHaveLength(0);

        await pressGraphButton(list, 'More actions for Destination job');
        await pressGraphChoice('Delete');
        await list.findByRole('button', { name: 'Undo' });
        await pressGraphButton(list, 'More actions for Third task');
        await pressGraphChoice('Delete');
        await vi.waitFor(() => expect(deletedGraphRow(graph, 'destination')).toHaveLength(1));
        await seesText('“Third task” is deleted');
        expect(deletedGraphRow(graph, 'third')).toHaveLength(0);
    } finally { await graph.kit.dispose(); }
});

it('own-page delete repair waits for the held list answer before previewing a row deletion', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const first = delayGraphDeletion(graph, 'other');
    try {
        graph.rows.set('todo.third', { version: 1, value: { ...graph.readStored('destination'),
            id: 'third', title: 'Third task', createdBy: graph.viewer.accountId } });
        const list = await reachTasksAfterOwnDelete(graph);
        const rowPreviews = (id: string) => first.calls.mock.calls.filter(([action, input]) => {
            const read = input as { taskId?: string; preview?: { kind: string } };
            return action === 'tasks.internal.read' && read.taskId === id && read.preview?.kind === 'delete';
        });
        await pressGraphButton(list, 'More actions for Destination job');
        await pressGraphChoice('Delete');
        expect(rowPreviews('destination')).toHaveLength(0);
        await vi.waitFor(() => expect(first.started).toHaveBeenCalledOnce());
        await pressGraphButton(list, 'More actions for Third task');
        await pressGraphChoice('Delete');
        await seesText('“Third task” is still there');
        await act(async () => { first.release(); });
        await list.findByRole('button', { name: 'Undo' });
        await pressGraphButton(list, 'Close');
        await vi.waitFor(() => expect(deletedGraphRow(graph, 'destination')).toHaveLength(1));
        expect(deletedGraphRow(graph, 'other')).toHaveLength(1);
        expect(rowPreviews('destination')).toHaveLength(1);
        expect(rowPreviews('third')).toHaveLength(0);
        expect(deletedGraphRow(graph, 'third')).toHaveLength(0);
    } finally { first.release(); await graph.kit.dispose(); }
});

it('own-page delete repair says why the Task stays when the first target inventory fails', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const changes = watchGraphChanges(graph);
    const scope = createTriageEphemeralSharedScopeFixture();
    try {
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), group: true };
        const opened = vi.fn();
        const child = await openGraphPage(graph, 'old', { scope, onOpenTaskGraphDestination: opened });
        await pressGraphMenu(child, 'Delete the phase');
        await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
        await leaveGraphPage(child);

        const execute = graph.host.executeAction.bind(graph.host);
        const inventory = vi.fn(async () => {
            if (inventory.mock.calls.length === 1) return { status: 'failed', reason: 'server_unreachable' };
            return execute('tasks.internal.list', {});
        });
        vi.spyOn(graph.host, 'executeAction').mockImplementation((action, input, options) =>
            action === 'tasks.internal.list' ? inventory() : execute(action, input, options));
        const held = vi.fn();
        const notices = vi.fn();
        const job = await openGraphPage(graph, 'other', { scope, holdDelete: held, subPath: opened.mock.calls[0]![0],
            watchAccountData: changes.watchAccountData, onNotification: notices,
            presentActionFailure: ({ failure }) => ({ reason: failure.errorCode === 'server_unreachable' ? 'Can’t reach this Home' : null,
                nextStep: null, technicalDetails: [] }) });
        await job.findByRole('heading', { name: 'Existing job' });
        await vi.waitFor(() => expect(inventory).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(notices).toHaveBeenCalledWith(expect.objectContaining({
            message: '“Existing task” is still there\nCan’t reach this Home',
        })));
        expect(await job.queryByRole('button', { name: 'Try again' })).toBeUndefined();
        await changes.push('old');
        expect(inventory).toHaveBeenCalledTimes(2);
        await act(async () => { expect(await inventory.mock.results[1]!.value).toMatchObject({ status: 'ok' }); });
        expect(notices).toHaveBeenCalledOnce();
        expect(held).not.toHaveBeenCalled();
        expect(deletedGraphRow(graph, 'old')).toHaveLength(0);
    } finally { await graph.kit.dispose(); }
});

it('own-page delete repair reads the arrival once without a list inventory watch', async () => {
    const graph = await graphFixture({ conflictOnDelete: false });
    const changes = watchGraphChanges(graph);
    const execute = vi.spyOn(graph.host, 'executeAction');
    const inventoryReads = () => execute.mock.calls.filter(([action]) => action === 'tasks.internal.list').length;
    try {
        const list = await reachTasksAfterOwnDelete(graph, { watchAccountData: changes.watchAccountData });
        const heldReads = inventoryReads();
        await changes.push('other');
        expect(inventoryReads()).toBe(heldReads);
        await pressGraphButton(list, 'Undo');
        await vi.waitFor(() => list.getByText('Existing job'));

        const idleReads = inventoryReads();
        await changes.push('other');
        expect(inventoryReads()).toBe(idleReads);
        expect(deletedGraphRow(graph, 'other')).toHaveLength(0);
    } finally { await graph.kit.dispose(); }
});

it('opens a phase, its Task and its job from the picture while Home cannot answer', async () => {
    const graph = await graphFixture();
    const releaseReads: (() => void)[] = [];
    try {
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), title: 'New checkout', group: true };
        const task = graph.readStored('old');
        graph.rows.get('todo.old')!.value = { ...task, parentId: 'build' };
        graph.rows.set('todo.build', { version: 1, value: { ...task, id: 'build', title: 'Build', group: true } });
        graph.rows.set('todo.move', { version: 1, value: { ...task, id: 'move', title: 'Move', group: true } });
        graph.rows.set('todo.pack', { version: 1, value: { ...task, id: 'pack', title: 'Pack the boxes', parentId: 'move' } });
        const destinations: string[] = [];
        const page = await openGraphPage(graph, 'build', {
            onOpenTaskGraphDestination: subPath => destinations.push(subPath),
        });
        await page.findByRole('heading', { name: 'Build' });
        const picture = await vi.waitFor(() => {
            const node = document.querySelector<HTMLElement>('[data-testid="triage-job-picture"]');
            expect(node).not.toBeNull();
            return node!;
        });
        const layout: LayoutHandler = Reflect.get(picture, '__reactLayoutHandler');
        await act(async () => { layout({ nativeEvent: { layout: { x: 0, y: 0, width: 1100, height: 900 } } }); });
        const move = picture.querySelector<HTMLElement>('[role="button"][aria-label^="Move,"]');
        expect(move).not.toBeNull();
        graph.network.down = true;
        const pressAndArrive = async (control: HTMLElement, entryId: string, title: string) => {
            releaseReads.push(currentHarness!.blockNextReobservation(entryId));
            await act(async () => { control.click(); });
            const subPath = destinations.at(-1);
            expect(parseTriageRouteSubPathV1(subPath).selection?.entryId).toBe(entryId);
            const window = readTriageListWindowSnapshot(page.context.hostApi, currentHarness!.ephemeralSharedScope);
            expect(window.window?.rows.some(row => row.entryRef.entryId === entryId) ?? false).toBe(false);
            await act(async () => { await page.updatePageLocation(subPath!); });
            expect(currentHarness!.exactReads.some(read => read.entryRef.entryId === entryId)).toBe(true);
            await expect(page.queryByRole('heading', { name: title })).resolves.toBeDefined();
            await expect(page.queryByRole('button', { name: 'More actions' })).resolves.toBeUndefined();
            expect((await page.queryAllByRole('button')).some(button => /^Start(?: with .+)?$/.test(button.name ?? ''))).toBe(false);
        };
        await pressAndArrive(move!, 'move', 'Move');
        await expect(page.queryByRole('heading', { name: 'Build' })).resolves.toBeUndefined();
        await expect(page.getByText('0 of 1 done')).resolves.toBeDefined();
        expect(document.querySelector('[role="img"][aria-label="To do"]')).not.toBeNull();
        const movedPicture = document.querySelector<HTMLElement>('[data-testid="triage-job-picture"]')!;
        await act(async () => { Reflect.get(movedPicture, '__reactLayoutHandler')({ nativeEvent: { layout: { x: 0, y: 0, width: 1100, height: 900 } } }); });
        expect(movedPicture.querySelector('[aria-label^="Move,"][aria-current="true"]')).not.toBeNull();
        const pack = document.querySelector<HTMLElement>('[aria-label^="Pack the boxes,"]');
        expect(pack, document.body.textContent ?? '').not.toBeNull();
        await pressAndArrive(pack!, 'pack', 'Pack the boxes');
        const backToJob = document.querySelector<HTMLElement>('[role="link"][aria-label="New checkout"]');
        expect(backToJob).not.toBeNull();
        await pressAndArrive(backToJob!, 'other', 'New checkout');
        await act(async () => { releaseReads.pop()!(); });
        await vi.waitFor(() => page.getByRole('button', { name: 'Retry' }));
        await expect(page.getByRole('heading', { name: 'New checkout' })).resolves.toBeDefined();
    } finally {
        for (const release of releaseReads) release();
        await graph.kit.dispose();
    }
});

it('moves a task found by search to a job outside the window with one detail inventory read', async () => {
    const graph = await graphFixture();
    try {
        graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), title: 'Add Apple Pay' };
        graph.rows.get('todo.other')!.value = { ...graph.readStored('other'), state: 'completed', done: true };
        graph.rows.set('todo.child', { version: 1, value: { ...graph.readStored('old'), id: 'child', title: 'Checkout child', parentId: 'old' } });
        graph.rows.set('todo.grandchild', { version: 1, value: { ...graph.readStored('old'), id: 'grandchild', title: 'Checkout grandchild', parentId: 'child' } });
        graph.rows.set('todo.complete', { version: 1, value: { ...graph.readStored('destination'), id: 'complete', title: 'Finished task', state: 'completed', done: true } });
        graph.rows.set('todo.canceled', { version: 1, value: { ...graph.readStored('destination'), id: 'canceled', title: 'Canceled task', state: 'canceled', done: true } });
        const notices: string[] = [];
        const destinations: string[] = [];
        const executeAction = vi.spyOn(graph.host, 'executeAction');
        const page = await openGraphPage(graph, 'old', {
            query: 'apple',
            parentMenu: true,
            onOpenTaskGraphDestination: subPath => destinations.push(subPath),
            onNotification: notice => notices.push(notice.message),
        });
        await measureFillRegion(1200);
        await vi.waitFor(() => {
            const window = readTriageListWindowSnapshot(page.context.hostApi, currentHarness!.ephemeralSharedScope);
            expect(window.window?.rows.map(row => row.entryRef)).toEqual([graph.ref('old')]);
        });
        await pressGraphButton(page, 'Add Apple Pay');
        // The page's path names the job already, so the parent stands behind the properties' menu.
        await pressGraphButton(page, 'More properties');
        expect(executeAction.mock.calls.filter(([action]) => action === 'tasks.internal.list')).toHaveLength(1);
        const parentChoices = [...document.querySelectorAll('[data-testid="parent-choice"]')].map(choice => choice.textContent?.trim());
        expect(parentChoices).toContain('Existing job');
        for (const ineligible of ['Add Apple Pay', 'Checkout child', 'Checkout grandchild', 'Finished task', 'Canceled task']) {
            expect(parentChoices).not.toContain(ineligible);
        }
        await pressGraphButton(page, 'Destination job');
        await vi.waitFor(() => expect(graph.readStored('old').parentId).toBe('destination'));
        await vi.waitFor(() => expect(notices).toEqual(['Moved to Destination job\nIts 2 sub-tasks go along.']));
        expect(destinations).toEqual([buildTriageRouteSubPathV1({ ...TRIAGE_MY_TASKS_ROUTE_LENS_V1,
            selection: graph.ref('destination'),
        })]);
        await act(async () => { await page.updatePageLocation(destinations[0]!); });
        await expect(page.getByRole('heading', { name: 'Destination job' })).resolves.toBeDefined();
    } finally { await graph.kit.dispose(); }
});

it('refreshes a linked Task from its one inventory watch when its own version or inherited readiness changes', async () => {
    const graph = await graphFixture();
    try {
        const executeAction = vi.spyOn(graph.host, 'executeAction');
        const listeners = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
        const page = await openGraphPage(graph, 'old', {
            async watchAccountData(selection, listener) {
                if (selection.kind === 'internalTasks') listeners.add(listener);
                return { dispose() { listeners.delete(listener); } };
            },
        });
        const exactReads = () => currentHarness?.exactReads.filter(read => read.entryRef.entryId === 'old').length;
        const inventoryReads = () => executeAction.mock.calls.filter(([action]) => action === 'tasks.internal.list').length;
        const update = async (id: string, values: Partial<ReturnType<typeof graph.readStored>>) => {
            const row = graph.rows.get(`todo.${id}`)!;
            row.value = { ...graph.readStored(id), ...values };
            row.version++;
            await act(async () => {
                for (const listener of listeners) listener({ kind: 'internalTasks', accountId: graph.viewer.accountId,
                    tasks: [{ taskId: id, ownerAccountId: graph.viewer.accountId }] });
            });
        };
        await expect(page.getByRole('heading', { name: 'Existing task' })).resolves.toBeDefined();
        await vi.waitFor(() => expect(listeners.size).toBeGreaterThan(0));
        const openingReads = inventoryReads();
        expect(readTriageListWindowSnapshot(page.context.hostApi, currentHarness!.ephemeralSharedScope).window?.rows ?? []).toEqual([]);
        expect(exactReads()).toBe(1);

        await update('old', { title: 'Renamed task' });
        await vi.waitFor(() => expect(inventoryReads()).toBe(openingReads + 1));
        await vi.waitFor(() => expect(exactReads()).toBe(2));
        expect(openingReads).toBe(1);
        await expect(page.getByRole('heading', { name: 'Renamed task' })).resolves.toBeDefined();

        await update('other', { hold: { at: 2, by: { kind: 'person', accountId: graph.viewer.accountId } } });
        await vi.waitFor(() => expect(exactReads()).toBe(3));
        await expect(page.getByText('Paused with Existing job')).resolves.toBeDefined();
        expect(inventoryReads()).toBe(3);

        await update('destination', { title: 'Other destination' });
        expect(inventoryReads()).toBe(4);
        expect(exactReads()).toBe(3);

        await pressGraphButton(page, 'Allow new work');
        await vi.waitFor(() => expect(exactReads()).toBe(4));
        await vi.waitFor(() => expect(graph.readStored('other').hold).toBeUndefined());
        await act(async () => {
            for (const listener of listeners) listener({ kind: 'internalTasks', accountId: graph.viewer.accountId,
                tasks: [{ taskId: 'other', ownerAccountId: graph.viewer.accountId }] });
        });
        expect(inventoryReads()).toBe(5);
        expect(exactReads()).toBe(4);
    } finally { await graph.kit.dispose(); }
});

it('opens a child-only share without disclosing the paused job and presents a refused transition', async () => {
    const graph = await graphFixture({ childOnly: true });
    try {
        const parent = graph.rows.get('todo.other')!;
        parent.value = { ...graph.readStored('other'), hold: { at: 1, by: { kind: 'person', accountId: 'account' } } };
        const child = await openGraphPage(graph, 'old');
        await expect(child.getByRole('heading', { name: 'Existing task' })).resolves.toBeDefined();
        expect(document.body.textContent).not.toContain('Existing job');
        expect(document.querySelector('[data-testid="triage-task-pause"]')).toBeNull();
        await pressGraphButton(child, 'More actions');
        expect(await child.queryByRole('menuitem', { name: 'Delete' })).toBeUndefined();
        expect(await child.queryByRole('menuitem', { name: 'Allow new work' })).toBeUndefined();
        await pressGraphButton(child, 'More actions');
        await pressGraphButton(child, 'Change status, To do');
        await pressGraphChoice('In progress');
        await vi.waitFor(() => expect(graph.requests).toContain('PUT /v1/tasks/account/old'));
        await vi.waitFor(() => expect(document.body.textContent).toContain('This change is not available for this task.'));
        expect(graph.readStored('old').state).toBe('unstarted');
    } finally { await graph.kit.dispose(); }
});

it.each([
    { scenario: 'Merge in Happier', inHappier: true },
    { scenario: 'squash on the forge before opening' },
    { scenario: 'a later descendant', laterHead: true, containsReturnedHead: true },
    { scenario: 'an unrelated later head', laterHead: true, containsReturnedHead: false, refusal: 'task_pr_head_rewritten' },
    { scenario: 'the Task page with no commit in the return', taskPage: true, noReturnedHead: true, refusal: 'task_pr_returned_head_missing' },
    { scenario: 'the Task page with an unavailable comparison', taskPage: true, laterHead: true, refusal: 'task_pr_comparison_unavailable' },
    { scenario: 'the phase page with a typed comparison failure', phasePage: true, laterHead: true, comparisonFailure: 'machine_offline', refusal: 'machine_offline' },
    { scenario: 'another Account with edit access', shared: true },
    { scenario: 'a readable Task without edit access', shared: true, viewOnly: true },
    { scenario: 'an addressed read-only Task', taskPage: true, shared: true, viewOnly: true },
    { scenario: 'the addressed Task and another completed Task on the same pull request', taskPage: true, completedCompetitor: true },
    { scenario: 'the addressed phase return and another completed Task on the same pull request', phasePage: true, completedCompetitor: true },
    { scenario: 'a concurrent Accept on the same open Task', taskPage: true, accept: 'racing' },
    { scenario: 'a renewed return on the same open Task', taskPage: true, superseded: true, refreshSuperseded: true },
    { scenario: 'a merge seen later on the same open Task', taskPage: true, shared: true, mergeLater: true },
    { scenario: 'a fresh merge after a Task evidence outage', taskPage: true, shared: true, mergeLater: true, mergeAfterOutage: true },
    { scenario: 'Accept before Merge', accept: 'before' },
    { scenario: 'Accept after Merge', accept: 'after' },
    { scenario: 'a closed pull request', closed: true },
    { scenario: 'a newer return before Task admission', superseded: true, refusal: 'task_version_conflict' },
    { scenario: 'two Tasks returning the same pull request', competing: true },
])('settles the matching Task through pull request detail for $scenario', async ({
    inHappier, laterHead, containsReturnedHead, shared, viewOnly, accept, closed, superseded, competing,
    taskPage, phasePage, noReturnedHead, comparisonFailure, refusal, completedCompetitor, refreshSuperseded, mergeLater, mergeAfterOutage,
}) => {
    const url = testkitLocator().webUrl!;
    const returnedHead = '1'.repeat(40);
    const mergeCommit = '3'.repeat(40);
    const prState: { value: 'open' | 'merged' | 'closed' } = { value: inHappier || mergeLater ? 'open' : closed ? 'closed' : 'merged' };
    const readPullRequest = vi.fn(async () => {
        if (mergeAfterOutage && prState.value === 'open') return undefined;
        return {
            state: prState.value, url, headBranch: 'worker/fix',
            headSha: laterHead ? '2'.repeat(40) : returnedHead,
            mergeCommitSha: mergeAfterOutage ? undefined : mergeCommit, containsReturnedHead,
        };
    });
    const graph = await graphFixture({
        childOnly: shared, access: viewOnly ? 'view' : undefined,
        linkedEvidence: {
            readPullRequest,
            readDeployment: async () => { throw new Error('Merge does not read deployments'); },
            compareCommit: async () => {
                if (comparisonFailure !== undefined) throw Object.assign(new Error('Machine offline'), { code: comparisonFailure });
                return undefined;
            },
        },
    });
    try {
        returnGraphTask(graph, 'A returned change', 3);
        const returned = graph.readStored('old');
        graph.rows.set('todo.old', { version: 3, value: {
            ...returned, handoff: {
                kind: 'mark_completed_on_merge', taskId: 'old', attempt: returned.settledClaim!.attempt,
                returnVersion: 3, prRef: { url, ...(noReturnedHead ? {} : { headSha: returnedHead }) },
                ...(accept === undefined ? {} : { requireAccept: true }),
            },
        } });
        if (phasePage) {
            graph.rows.set('todo.destination', { version: 1, value: { ...graph.readStored('destination'), parentId: 'other', group: true } });
            graph.rows.set('todo.old', { version: 3, value: { ...graph.readStored('old'), parentId: 'destination' } });
        }
        const initial = graph.readStored('old');
        if (competing || completedCompetitor) {
            graph.rows.set('todo.another', { version: 3, value: {
                ...initial, id: 'another', ...(completedCompetitor ? { state: 'completed', completedAt: 4 } : {}),
                handoff: { ...initial.handoff!, taskId: 'another', ...(completedCompetitor ? { mergeCommitSha: mergeCommit } : {}) },
            } });
        }
        const acceptReturn = async (version: number) => {
            expect(await graph.invoke('tasks.internal.transition', { taskId: 'old', expectedVersion: version,
                claim: { kind: 'accept', returnVersion: 3 } })).toMatchObject({ status: 'applied' });
        };
        if (accept === 'before') {
            await acceptReturn(3);
            expect(graph.readStored('old').state).toBe('ready_for_review');
        }
        const observed: unknown[] = [];
        const executeAction = async ({ action, input }: PluginUiTestkitExecuteActionInput) => {
            if (action !== 'tasks.internal.transition') return undefined;
            if (accept === 'racing' && observed.length === 0) await acceptReturn(3);
            if (superseded && observed.length === 0) {
                expect(input).toMatchObject({ taskId: 'old', expectedVersion: 3, claim: { kind: 'merge' } });
                graph.rows.set('todo.old', { version: 4, value: { ...initial, report: 'A newer returned change',
                    settledClaim: { ...initial.settledClaim!, expectedVersion: 3 },
                    handoff: { ...initial.handoff!, returnVersion: 4 } } });
            }
            const result = await graph.invoke(action, input).catch((error: unknown) => {
                observed.push(error);
                throw error;
            });
            observed.push(result);
            return PluginJsonValueV2Schema.parse(result);
        };
        let notifyTaskChanges: (() => void) | undefined;
        const open = async () => {
            if (taskPage || phasePage) {
                return openGraphPage(graph, taskPage ? 'old' : 'destination', {
                    executeAction, ...(mergeLater ? { exactPullRequestState: () => prState.value } : {}),
                    watchAccountData: async (target, receive) => {
                        if (target.kind === 'internalTasks') notifyTaskChanges = () => receive(undefined);
                        return { dispose() {} };
                    },
                });
            }
            const shell = await mountShell({ taskGraph: graph, resource: !inHappier, exactPullRequestState: () => prState.value,
                detailHost: { executeAction },
            });
            if (inHappier) await openTheRow(shell);
            await expect(shell.getByText(DETAIL_BODY_TEXT)).resolves.toBeDefined();
            return shell;
        };
        const shell = await open();
        if (inHappier) {
            expect(graph.readStored('old')).toEqual(initial);
            prState.value = 'merged';
            currentHarness?.publishNewerObservation();
            // The provider confirms its write and calls the mounted source's completion callback.
            await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Complete source mutation' })); });
        }
        if (accept === 'racing' || refreshSuperseded || mergeLater) {
            const first = mergeLater
                ? { status: 'refused', reason: mergeAfterOutage ? 'task_pr_unavailable' : 'task_pr_not_merged' }
                : { code: 'task_version_conflict' };
            await vi.waitFor(() => expect(observed).toEqual([expect.objectContaining(first)]));
            expect(graph.rows.get('todo.old')?.version).toBe(mergeLater ? 3 : 4);
            expect(graph.readStored('old').handoff?.mergeCommitSha).toBeUndefined();
            if (mergeLater) {
                prState.value = 'merged';
                const harness = currentHarness!;
                const refreshObservation = async () => {
                    harness.publishNewerObservation();
                    await act(async () => { await refreshTriageListWindow('manual', shell.context.hostApi, harness.ephemeralSharedScope); });
                };
                await refreshObservation();
                if (mergeAfterOutage) {
                    const attempts = [
                        expect.objectContaining(first),
                        expect.objectContaining({ status: 'refused', reason: 'task_pr_comparison_unavailable' }),
                    ];
                    await vi.waitFor(() => expect(observed).toEqual(attempts));
                    await refreshObservation();
                    await refreshObservation();
                    expect(observed).toEqual(attempts);
                    expect(readPullRequest).toHaveBeenCalledTimes(2);
                    expect(graph.rows.get('todo.old')?.version).toBe(3);
                    return;
                }
            } else {
                await act(async () => { notifyTaskChanges?.(); notifyTaskChanges?.(); });
            }
            await vi.waitFor(() => expect(graph.readStored('old').state).toBe('completed'));
            expect(observed).toEqual([expect.objectContaining(first), expect.objectContaining({ status: 'applied' })]);
            expect(graph.rows.get('todo.old')?.version).toBe(mergeLater ? 4 : 5);
            expect(readPullRequest).toHaveBeenCalledTimes(mergeLater ? 2 : 1);
            return;
        }
        if (closed || competing || viewOnly) {
            if (viewOnly) await vi.waitFor(() => expect(graph.requests.some(request =>
                request === 'GET /v1/tasks' || request.startsWith('GET /v1/tasks?'))).toBe(true));
            expect(observed).toEqual([]);
            expect(graph.rows.get('todo.old')?.version).toBe(3);
            expect(graph.readStored('old')).toEqual(initial);
            expect(graph.rows.get('todo.another')?.version).toBe(competing ? 3 : undefined);
            expect(readPullRequest).not.toHaveBeenCalled();
            return;
        }
        if (refusal !== undefined) {
            // Stale Task editions cross the host boundary as typed errors.
            const refused = superseded ? expect.objectContaining({ code: refusal })
                : expect.objectContaining({ status: comparisonFailure === undefined ? 'refused' : 'failed', reason: refusal });
            await vi.waitFor(() => expect(observed).toEqual([refused]));
            if (superseded) {
                expect(graph.readStored('old').report).toBe('A newer returned change');
                expect(readPullRequest).not.toHaveBeenCalled();
                expect(graph.requests.some(request => request.startsWith('PUT /v1/tasks/'))).toBe(false);
            }
            expect(graph.rows.get('todo.old')?.version).toBe(superseded ? 4 : 3);
            expect(graph.readStored('old')).toMatchObject({ state: 'ready_for_review',
                handoff: { returnVersion: superseded ? 4 : 3 } });
            expect(graph.readStored('old').handoff?.mergeCommitSha).toBeUndefined();
            if (taskPage || phasePage) {
                const said = noReturnedHead ? 'It’s merged, but this came back without a commit to compare.' : phasePage
                    ? 'Couldn’t check whether this work was merged.' : 'It’s merged, but whether it holds this work couldn’t be checked.';
                await vi.waitFor(() => expect(document.body.textContent).toContain(said));
                if (taskPage) {
                    // The card holds the step that ends it, so the menu doesn't offer it again.
                    expect((await shell.queryAllByRole('button')).filter(button => button.name === 'Mark as done' || button.name === 'Accept')).toHaveLength(1);
                    await pressGraphButton(shell, 'More actions');
                    await expect(shell.findByRole('menuitem', { name: 'Delete' })).resolves.toBeDefined();
                    expect(await shell.queryByRole('menuitem', { name: 'Mark as done' })).toBeUndefined();
                    await pressGraphButton(shell, 'More actions');
                }
                const listReads = () => graph.requests.filter(request => request === 'GET /v1/tasks' || request.startsWith('GET /v1/tasks?')).length;
                const before = listReads();
                await act(async () => { notifyTaskChanges?.(); });
                await vi.waitFor(() => expect(listReads()).toBeGreaterThan(before));
                expect(observed).toHaveLength(1);
                mounted.splice(mounted.indexOf(shell), 1);
                await act(async () => { await shell.dispose(); });
                await open();
                await vi.waitFor(() => expect(observed).toEqual([refused, refused]));
            }
            return;
        }
        await vi.waitFor(() => expect(graph.readStored('old').handoff?.mergeCommitSha).toBe(mergeCommit));
        expect(graph.readStored('old').state).toBe(accept === 'after' ? 'ready_for_review' : 'completed');
        if (accept === 'after') await acceptReturn(4);
        expect(graph.readStored('old').state).toBe('completed');
        if (completedCompetitor) expect(graph.rows.get('todo.another')?.version).toBe(3);
        const settled = structuredClone(graph.rows.get('todo.old'));
        await open();
        expect(graph.rows.get('todo.old')).toEqual(settled);
        expect(readPullRequest).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', prRef: { url, headSha: returnedHead },
            returnedHeadSha: returnedHead });
    } finally { await graph.kit.dispose(); }
});
