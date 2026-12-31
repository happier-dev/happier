import { GITHUB_COMMENT_CREATE_ACTION_REF_V1, GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
    buildTriageEntryRouteSegmentV1,
    MAX_TRIAGE_LIST_WINDOW_ROWS_V1,
    createTriageListSourceDirectoryReaderV1,
    TriageEntryLocatorV1Schema, TriageEntryRepositoryRefV1Schema, TriageSourceEntrySnapshotV1Schema,
    TriageSourceFailureV1Schema, TriageListInvocationErrorV1Schema, TriageScanContinuationV1Schema,
    TriageScanPageV1Schema, TriageSourceScanEvidenceV1Schema, TriageSourceViewerFactsV1Schema,
    TriageReadConfiguredSourceInstancesResultV1Schema, TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
    TriageReadSessionHandoffChoicesInputV1Schema, TriageSessionHandoffChoicesV1Schema,
    TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1, TRIAGE_LIST_ENTRIES_ACTION_REF_V1,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import { githubRepositorySelector } from '@/components/projects/sources/githubRepositoryDirectory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

const listSourceDirectory = createTriageListSourceDirectoryReaderV1({
    TriageEntryLocatorV1Schema, TriageEntryRepositoryRefV1Schema, TriageSourceEntrySnapshotV1Schema,
    TriageSourceFailureV1Schema, TriageListInvocationErrorV1Schema, TriageScanContinuationV1Schema,
    TriageScanPageV1Schema, TriageSourceScanEvidenceV1Schema, TriageSourceViewerFactsV1Schema,
});

const EXAMPLE_COUNT = 4;
type ListDirectory = ReturnType<typeof listSourceDirectory.parse>;

function readAssignmentChoices(value: unknown) {
    const parsed = TriageSessionHandoffChoicesV1Schema.safeParse(value);
    return parsed.success && parsed.data.kind === 'choices' ? parsed.data.assignment : undefined;
}
type ExampleObservation = Readonly<{
    sourceInstanceId: string;
    outcome: Readonly<{ kind: 'present'; locator: { displayPath?: string }; snapshot: { title: string };
        viewer: { involvement: readonly string[] } }> | Readonly<{ kind: 'absent' | 'merged' | 'unresolved' }>;
}>;
type ExampleCandidate = Readonly<{
    entryRef: TriageEntryRefV1;
    lane: '1-open' | '2-done';
    observation: ExampleObservation;
    otherObservations: readonly ExampleObservation[];
}>;

export function isGithubAssignmentSource(pluginId: string) {
    return pluginId === GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId;
}

export function collectAssignmentExamples(rows: readonly ExampleCandidate[], sourceIds: ReadonlySet<string>) {
    const examples = new Map<string, Readonly<{ id: string; sourceId: string; label: string; title: string }>>();
    for (const row of rows) {
        if (row.lane !== '1-open' || row.entryRef.kindId !== 'issue') continue;
        for (const { sourceInstanceId, outcome } of [row.observation, ...row.otherObservations]) {
            if (!sourceIds.has(sourceInstanceId) || outcome.kind !== 'present'
                || !outcome.locator.displayPath || !outcome.viewer.involvement.includes('assignee')) continue;
            const id = buildTriageEntryRouteSegmentV1(row.entryRef);
            const displayPath = outcome.locator.displayPath;
            const label = isGithubAssignmentSource(row.entryRef.source.pluginId)
                ? displayPath.match(/#\d+$/)?.[0] ?? displayPath : displayPath;
            examples.set(id, { id, sourceId: sourceInstanceId, label, title: outcome.snapshot.title });
            break;
        }
        if (examples.size === EXAMPLE_COUNT) break;
    }
    return [...examples.values()];
}

/** `machineId` is the computer the page reads its list with; a source's own scope can only be read there. */
export async function readAssignmentWindowSources(accountLifetime: ServerAccountScopeLifetime, signal: AbortSignal, machineId?: string) {
    const execute = scopedHomeActionExecutor(accountLifetime.scope);
    async function read(action: typeof TRIAGE_LIST_ENTRIES_ACTION_REF_V1 | typeof TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1
        | typeof TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1, input: JsonValue, onMachineId?: string) {
        const response = await execute(ACTION_INVOKE_ACTION_ID_V1, { action, input }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal,
            ...(onMachineId ? { externalActionTarget: { kind: 'machine', machineId: onMachineId } } : {}),
        });
        if (!response.ok) throw response;
        return response.result;
    }
    const configuredRead = read(TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1, { v: 1 });
    const listRead = async (limit: number) => {
        const configuredSources: ListDirectory['configuredSources'][number][] = [];
        const rows: ListDirectory['rows'][number][] = [];
        let cursor: ListDirectory['configuredSourcesNextCursor'];
        do {
            const response = await read(TRIAGE_LIST_ENTRIES_ACTION_REF_V1, {
                v: 1, sources: { kind: 'allConfigured', ...(cursor ? { cursor } : {}) },
                order: 'smart', limit,
            }, machineId);
            const page = listSourceDirectory.parse(response);
            configuredSources.push(...page.configuredSources);
            rows.push(...page.rows);
            cursor = page.configuredSourcesNextCursor;
        } while (cursor && !signal.aborted);
        return { configuredSources, rows };
    };
    const [configured, list] = await Promise.all([
        configuredRead.then(value => TriageReadConfiguredSourceInstancesResultV1Schema.parse(value)),
        // Tasks and pull requests share this page, so read it whole to find the issues given to the person.
        listRead(MAX_TRIAGE_LIST_WINDOW_ROWS_V1).catch(async failure => {
            if (signal.aborted) throw failure;
            // Recover the source directory when the optional issue scan fails as a whole.
            return await listRead(0).catch(() => ({ configuredSources: [], rows: [] }));
        }),
    ]);
    if (configured.kind !== 'read' || configured.status !== 'complete') throw configured;
    const instances = configured.instances.filter(row => row.lifecycle === 'active').map(row => row.configured);
    const sources = instances.map(instance => {
        const { sourceInstanceId: id } = instance.instance;
        const summary = list.configuredSources.find(source => source.sourceInstanceId === id);
        const scope = summary?.scope?.projection;
        const units = scope?.kind === 'page' ? scope.units : [];
        const selected = scope?.kind === 'page' && scope.status === 'complete' && scope.selection.kind === 'selected'
            ? scope.selection.unitIds : [];
        const repositoryName = selected.length === 1 && isGithubAssignmentSource(instance.instance.source.pluginId)
            ? selected[0] : undefined;
        const repository = repositoryName
            ? readProjectSourceRepositoryIdentityV1(githubRepositorySelector(repositoryName, null)) : null;
        return { instance, id, summary, units, repositoryName, repository };
    });
    const assignmentRepositories = sources.flatMap(({ id, repository }) => repository ? [{ sourceId: id, repository }] : []);
    const choices = await read(TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1,
        TriageReadSessionHandoffChoicesInputV1Schema.parse({
            v: 1, projection: 'sessionHandoff', task: 'fix', button: true, assignmentRepositories,
        })).then(readAssignmentChoices, () => undefined);
    return { sources, rows: list.rows, choices };
}

export async function readAssignmentStartDecision(
    accountLifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
    machineId: string,
    directory: string,
    agentTargetKey: string,
) {
    const execute = scopedHomeActionExecutor(accountLifetime.scope);
    const response = await execute(ACTION_INVOKE_ACTION_ID_V1, {
        action: TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1,
        input: TriageReadSessionHandoffChoicesInputV1Schema.parse({
            v: 1, projection: 'sessionHandoff', task: 'fix', button: true,
            assignmentStart: { machineId, directory, outgoingAction: GITHUB_COMMENT_CREATE_ACTION_REF_V1, agentChoice: { kind: 'target', targetKey: agentTargetKey } },
        }),
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
    if (!response.ok) throw response;
    return readAssignmentChoices(response.result)?.startDecision;
}
