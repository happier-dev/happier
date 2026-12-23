import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { PluginUiSessionStateV1Schema, PluginUiTargetedContributionsV1Schema } from '@happier-dev/protocol/plugins/ui';
import {
    TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TriageReadSourceSessionLinksActionResultV1Schema,
    TriageReadSourceSessionLinksInputV1Schema,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';
import {
    TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListEntriesInputV1Schema,
    TriageListEntriesResultV1Schema,
} from '../../../../../../packages/plugins/triage/src/actions/listEntriesProtocol';
import { createTriageSourceV1Fixture } from '../../../../../../packages/triage-protocol/src/testing/v1/fixtures';

const sourceFixture = createTriageSourceV1Fixture();
const { source, sourceInstanceId } = sourceFixture.configuredInstance.instance;
const linkedSessionId = 'home-specimen-triage-session';
const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
const custody = { kind: 'development', registeredRootId: 'home-specimen' } as const;
const descriptor = sourceFixture.descriptor;
const populatedTargetedContributions = PluginUiTargetedContributionsV1Schema.parse({
    target: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, occurrenceId: 'home-specimen', sourceCustody: custody },
    points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{ protocol, contributions: [{
        contributor: { pluginId: source.pluginId, contributionId: source.localId, occurrenceId: 'home-specimen-source', sourceCustody: custody },
        protocol, descriptor, operations: [], surfaces: [],
    }] }] }],
});

const entries = [
    { entryId: '2493', repository: 'studio/ui', title: 'Retry relay handshake on 503', viewer: 'reviewRequested' },
    { entryId: '2491', repository: 'studio/runtime', title: 'Cache workspace manifests', viewer: 'author' },
    { entryId: '2486', repository: 'studio/ui', title: 'Improve settings search ranking', viewer: 'author' },
    { entryId: '2481', repository: 'studio/runtime', title: 'Keep drafts when resizing the composer' },
    { entryId: '2475', repository: 'studio/ui', title: 'Clarify the review controls' },
    { entryId: '2471', repository: 'studio/runtime', title: 'Reuse the workspace route parser' },
    { entryId: '2460', repository: 'studio/ui', title: 'Align the keyboard shortcut menu' },
    { entryId: '920', repository: 'studio/ui', kindId: 'issue', title: 'Keep keyboard focus on the active card' },
] as const;
const linkedEntryId = entries[1].entryId;

export function createHomeTriageWidgetFixture(now: number, empty: boolean) {
    const targetedContributions: NonNullable<SurfaceContext['targetedContributions']> = empty
        ? { target: populatedTargetedContributions.target, points: [] }
        : populatedTargetedContributions;
    const rows = empty ? [] : entries.map((item, index) => {
        const { entryId, repository, title } = item;
        const kindId = 'kindId' in item ? item.kindId : 'pull-request';
        const viewer = 'viewer' in item ? item.viewer : undefined;
        const observedAtMs = now - (index + 1) * 12 * 60_000;
        const entryRef = { source, kindId, collisionScope: repository, entryId };
        const attention = viewer === 'reviewRequested'
            ? { level: 'required', fromSourceInstanceId: sourceInstanceId, reasonId: 'review-requested', reasonLabel: 'Review requested' }
            : undefined;
        return {
            entryRef, lane: '1-open', sortAtMs: observedAtMs, presence: { kind: 'present', observedAtMs },
            ...(attention ? { attention } : {}),
            selected: { kind: 'selected', sourceInstanceId, reason: 'onlyPresent' },
            observation: { sourceInstanceId, observedAtMs, outcome: {
                kind: 'present',
                locator: { v: 1, displayPath: `${repository} #${entryId}`, webUrl: `https://example.test/${repository}/${kindId === 'issue' ? 'issues' : 'pull'}/${entryId}` },
                snapshot: { v: 1, title, scopeLabel: repository, state: { presentation: 'active', nativeLabel: 'Open' }, facts: [] },
                viewer: { involvement: viewer ? [viewer] : [] },
            } },
            otherObservations: [], observedByCount: 1,
        };
    });
    const list = TriageListEntriesResultV1Schema.parse({
        v: 1, configuredSourcesStatus: 'complete',
        configuredSources: empty ? [] : [{ source, sourceInstanceId, configurationRowId: sourceInstanceId, configurationRevision: 1, available: true }],
        window: { v: 1, coverage: 'complete', assembledAtMs: now, rows,
            lanes: empty ? [] : [{ source, sourceInstanceId, health: { kind: 'walkFinished' }, exhausted: true }] },
    });
    const session = PluginUiSessionStateV1Schema.parse({
        sessionId: linkedSessionId, lifecycle: 'active', runtime: 'working', operational: 'working', pendingPermissions: [],
        agent: { agentId: 'codex', displayName: 'Codex' },
        workStatus: { state: 'working', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
    });
    const lanes = empty ? [] : [{ source, sourceInstanceId, displayLabel: descriptor.displayName,
        kindIds: descriptor.kinds.map(kind => kind.id), health: { kind: 'complete' } }];
    const linksFor = (entryRef: TriageEntryRefV1) => !empty && entryRef.entryId === linkedEntryId
        ? [{ entryRef, sourceInstanceId, sessionId: linkedSessionId, linkedAtMs: now - 60_000,
            displayPath: `${entryRef.collisionScope} #${entryRef.entryId}` }]
        : [];
    return {
        targetedContributions,
        async executeAction(actionId: string, input: unknown): Promise<unknown> {
            if (actionId === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                TriageListEntriesInputV1Schema.parse(input);
                return list;
            }
            if (actionId === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
                const request = TriageReadSourceSessionLinksInputV1Schema.parse(input);
                if ('entries' in request) return TriageReadSourceSessionLinksActionResultV1Schema.parse({
                    kind: 'entries', entries: request.entries.map(selection => ({ ...selection,
                        result: { kind: 'complete', links: linksFor(selection.entryRef), lanes } })),
                });
                if ('entryRef' in request) return TriageReadSourceSessionLinksActionResultV1Schema.parse({
                    kind: 'complete', links: linksFor(request.entryRef), lanes,
                });
            }
            throw new Error(`Unsupported Home Triage fixture Action: ${actionId}`);
        },
        async readSession(sessionId: string) {
            return !empty && sessionId === linkedSessionId ? session : null;
        },
    };
}
