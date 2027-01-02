import { definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import {
    TriageConfiguredSourceInstanceV1Schema,
    TriageGetResultV1Schema,
    TriageSourceDescriptorV1Schema,
    TriageSourcesContributionProtocolV1,
    type TriageGetPresentV1,
    type TriageListScopeUnitsResultV1,
    type TriageScanResultV1,
    type TriageTaskWriteResultV1,
} from '@happier-dev/triage-protocol/v1';

const fixture = createTriageSourceV1Fixture();
const configured = fixture.configuredInstance;
const source = configured.instance.source;
const instanceId = configured.instance.sourceInstanceId;
const protocol = TriageSourcesContributionProtocolV1;
const parsedBase = TriageGetResultV1Schema.parse(fixture.getResult);
if (parsedBase.kind !== 'present') throw new Error('The public fixture must provide a present entry');
const base = parsedBase;
const initialTask = { ...base, localRef: { ...base.localRef, kindId: 'issue', entryId: 'task-1' },
    snapshot: { ...base.snapshot, dueDate: '2026-10-25' } };
const entryRef = { source, ...initialTask.localRef };

export const externalTaskSourceFixture = { fixture, source, configured, instanceId, base, initialTask, entryRef } as const;

export type ExternalTaskSourceOptions = Readonly<{
    readOnly?: boolean;
    requiredTransitionField?: boolean;
    initialTaskPage?: boolean;
    firstInstanceKeepsPaging?: boolean;
    scopeSelection?: boolean;
    completedScan?: boolean;
    completedScanSupport?: boolean;
    declaresDiscussion?: boolean;
    unboundedCompleted?: boolean;
    accountSource?: boolean;
    findings?: boolean;
    versionedEdits?: boolean;
    taskParent?: typeof entryRef;
    copyIssueByUuid?: boolean;
    verifiedAbsent?: boolean;
    acceptsTaskBody?: boolean;
    createOutcome?: (title: string) => 'refused' | 'uncertain' | 'uncertainAbsent' | undefined;
}>;

const requiredResolution = { id: 'resolution', label: 'Resolution', kind: 'choice',
    options: [{ id: 'fixed', label: 'Fixed' }] } as const;

/** A public SDK plugin that can be installed by any test host. Each instance owns its provider state. */
export function createExternalTaskSource(options: ExternalTaskSourceOptions = {}) {
    const configured = options.accountSource ? TriageConfiguredSourceInstanceV1Schema.parse({
        ...fixture.configuredInstance, binding: { purpose: fixture.descriptor.purpose, source: 'accountData' },
    }) : fixture.configuredInstance;
    const execution = options.accountSource ? { execution: {
        target: 'account', account: { artifactId: 'example-account-source', exportName: 'activate' },
    } as const } : {};
    const descriptor = TriageSourceDescriptorV1Schema.parse({
        ...fixture.descriptor,
        ...(options.scopeSelection ? { scopeUnit: { singularLabel: 'Team', pluralLabel: 'teams' } } : {}),
        kinds: [fixture.descriptor.kinds[0], {
            id: 'issue', workflowSubject: 'issue', displayName: 'Issue', task: true,
            ...(options.versionedEdits ? { versionedEdits: true } : {}),
            taskCapabilities: {
                ...(options.completedScanSupport === false ? {} : { completedScan: true }),
                ...(options.copyIssueByUuid ? { requestedCreateIdCollisionScope: entryRef.collisionScope } : {}),
                createFields: ['title', ...(options.declaresDiscussion ? ['discussion'] : []), ...(options.acceptsTaskBody ? ['body'] : [])],
                editFields: options.declaresDiscussion ? ['title', 'discussion'] : ['title'],
                completingTransitionId: 'finish',
                transitions: [{ id: 'begin', label: 'Begin', state: { presentation: 'active', nativeLabel: 'Started', stage: 'started' } },
                    {
                        id: 'finish', label: 'Finish', state: { presentation: 'resolved', completionReason: 'completed' },
                        ...(options.requiredTransitionField ? { requiredFields: [requiredResolution] } : {}),
                    }],
            },
        }, ...(options.findings ? ['dependabot-alert', 'code-scanning-alert', 'external-finding'].map(id => ({
            id, workflowSubject: 'errorIssue', displayName: id,
        })) : [])],
    });
    let task: Extract<TriageGetPresentV1, { kind: 'present' }> = { ...initialTask, snapshot: { ...initialTask.snapshot,
        ...(options.taskParent === undefined ? {} : { relations: { parent: options.taskParent } }),
    } };
    const writes: { role: string; input: JsonValue }[] = [];
    const readRequests: string[] = [];
    const created = new Map<string, typeof task>();
    let writeResult: TriageTaskWriteResultV1 | null = null;
    const definition = definePlugin<Readonly<Record<string, PluginActionDefinition>>>({
        id: source.pluginId, version: '0.0.0',
        actions: {
            discover: { ...execution, title: 'Discover', surfaces: protocol.operations.listInstances.declaration.surfaces,
                dangerLevel: protocol.operations.listInstances.declaration.dangerLevel,
                inputSchema: protocol.operations.listInstances.declaration.input.schema,
                resultSchema: protocol.operations.listInstances.declaration.resultSchema,
                run: async () => options.accountSource && fixture.listInstancesResult.kind === 'complete'
                    ? { ...fixture.listInstancesResult, candidates: fixture.listInstancesResult.candidates.map(candidate => ({ ...candidate, binding: configured.binding })) }
                    : fixture.listInstancesResult },
            scan: { ...execution, title: 'Scan', surfaces: protocol.operations.scan.declaration.surfaces,
                dangerLevel: protocol.operations.scan.declaration.dangerLevel,
                inputSchema: protocol.operations.scan.declaration.input.schema,
                resultSchema: protocol.operations.scan.declaration.resultSchema,
                run: async (raw: JsonValue): Promise<TriageScanResultV1> => {
                    const input = protocol.operations.scan.declaration.input.schema.parse(raw);
                    if (options.completedScan || options.unboundedCompleted) {
                        const selected = options.unboundedCompleted || input.completed?.kindIds.length === 1
                            && input.completed.kindIds[0] === 'issue' && input.completed.sinceMs <= 100;
                        return { kind: 'complete', observations: selected ? [{ ...task, snapshot: { ...task.snapshot,
                            state: { presentation: 'resolved', completionReason: 'completed' }, completedAtMs: 100 } }] : [],
                            evidence: { kind: 'walkFinished' } };
                    }
                    const selectedTask = input.instance.instance.sourceInstanceId === instanceId ? task
                        : { ...task, localRef: { ...task.localRef, entryId: 'task-2' } };
                    const observedTask = options.scopeSelection ? { ...selectedTask, snapshot: {
                        ...selectedTask.snapshot,
                        scopeUnitId: input.instance.instance.sourceInstanceId === instanceId ? 'team-a' : 'team-b',
                    } } : selectedTask;
                    if (options.firstInstanceKeepsPaging && input.instance.instance.sourceInstanceId === instanceId) {
                        return { kind: 'page', observations: [observedTask], evidence: { kind: 'partial', reason: 'pageLimit' },
                            continuation: { v: 1, token: input.page.kind === 'initial' ? 'after-task' : `${input.page.continuation.token}/next` } };
                    }
                    if (options.findings) {
                        const rows = [base, ...['dependabot-alert', 'code-scanning-alert', 'external-finding'].map(kindId => ({
                            ...base, localRef: { ...base.localRef, kindId, entryId: 'same-number' },
                        })), observedTask];
                        // The separately authored source owns this opaque continuation, including its admitted page size.
                        const [offset, limit] = input.page.kind === 'initial' ? [0, input.page.limit]
                            : input.page.continuation.token.split('/').map(Number);
                        if (offset === undefined || limit === undefined) throw new Error('Invalid fixture scan continuation');
                        const observations = rows.slice(offset, offset + limit);
                        return offset + limit >= rows.length
                            ? { kind: 'complete', observations, evidence: { kind: 'walkFinished' } }
                            : { kind: 'page', observations, evidence: { kind: 'partial', reason: 'pageLimit' },
                                continuation: { v: 1, token: `${offset + limit}/${limit}` } };
                    }
                    return input.page.kind === 'initial' && !options.initialTaskPage ? {
                        kind: 'page', observations: [base], evidence: { kind: 'partial', reason: 'pageLimit' },
                        continuation: { v: 1, token: 'after-pr' },
                    } : { kind: 'complete', observations: [observedTask], evidence: { kind: 'walkFinished' } };
                } },
            get: { ...execution, title: 'Get', surfaces: protocol.operations.get.declaration.surfaces,
                dangerLevel: protocol.operations.get.declaration.dangerLevel,
                inputSchema: protocol.operations.get.declaration.input.schema,
                resultSchema: protocol.operations.get.declaration.resultSchema,
                run: async (raw: JsonValue) => {
                    if (options.copyIssueByUuid) {
                        const { localRef } = protocol.operations.get.declaration.input.schema.parse(raw);
                        readRequests.push(localRef.entryId);
                        const exact = created.get(localRef.entryId);
                        if (!exact && options.verifiedAbsent) return { kind: 'absent' as const, localRef };
                        if (!exact) throw new Error('Unknown issue UUID');
                        return exact;
                    }
                    readRequests.push('get');
                    const { localRef } = protocol.operations.get.declaration.input.schema.parse(raw);
                    const exact = created.get(localRef.entryId);
                    if (exact) return exact;
                    return options.requiredTransitionField ? { ...task, snapshot: { ...task.snapshot,
                        taskCapabilities: descriptor.kinds.find(kind => kind.id === task.localRef.kindId)?.taskCapabilities,
                    } } : task;
                } },
            ...(options.scopeSelection ? {
                scopes: { ...execution, title: 'List teams', surfaces: protocol.operations.listScopeUnits.declaration.surfaces,
                    dangerLevel: protocol.operations.listScopeUnits.declaration.dangerLevel,
                    inputSchema: protocol.operations.listScopeUnits.declaration.input.schema,
                    resultSchema: protocol.operations.listScopeUnits.declaration.resultSchema,
                    run: async (raw: JsonValue): Promise<TriageListScopeUnitsResultV1> => {
                        const input = protocol.operations.listScopeUnits.declaration.input.schema.parse(raw);
                        readRequests.push(`scope:${input.mode}`);
                        if (input.mode !== 'configured') throw new Error('The aggregate must never discover provider units');
                        return { kind: 'page' as const, status: 'complete' as const,
                            selection: { kind: 'selected' as const, unitIds: ['team-a', 'team-b'] },
                            units: [{ id: 'team-a', label: 'Platform' }, { id: 'team-b', label: 'Mobile' }] };
                    } },
            } : {}),
            ...(!options.readOnly ? {
                create: { ...execution, title: 'Create', surfaces: protocol.operations.create.declaration.surfaces,
                    dangerLevel: protocol.operations.create.declaration.dangerLevel,
                    inputSchema: protocol.operations.create.declaration.input.schema,
                    resultSchema: protocol.operations.create.declaration.resultSchema,
                    confirmation: { title: 'Create issue?', body: 'Creates one provider issue.' },
                    run: async (raw: JsonValue): Promise<TriageTaskWriteResultV1> => {
                        const input = protocol.operations.create.declaration.input.schema.parse(raw);
                        writes.push({ role: 'create', input });
                        if (writeResult) return writeResult;
                        if (options.createOutcome) {
                            const outcome = options.createOutcome(input.fields.title);
                            if (outcome === 'refused') return { kind: 'refused', reason: 'providerRefused' };
                            const entryId = input.requestedId ?? String(writes.length);
                            const observation = { ...task, localRef: { ...task.localRef, entryId }, snapshot: { ...task.snapshot, title: input.fields.title } };
                            if (outcome === 'uncertainAbsent') return { kind: 'uncertain' };
                            created.set(entryId, observation);
                            if (outcome === 'uncertain') return { kind: 'uncertain' };
                            return { kind: 'applied', observation };
                        }
                        task = { ...task, snapshot: { ...task.snapshot, title: input.fields.title } };
                        return { kind: 'applied', observation: task };
                    } },
                edit: { ...execution, title: 'Edit', surfaces: protocol.operations.edit.declaration.surfaces,
                    dangerLevel: protocol.operations.edit.declaration.dangerLevel,
                    inputSchema: protocol.operations.edit.declaration.input.schema,
                    resultSchema: protocol.operations.edit.declaration.resultSchema,
                    confirmation: { title: 'Edit issue?', body: 'Edits the selected provider issue.' },
                    run: async (raw: JsonValue): Promise<TriageTaskWriteResultV1> => {
                        const input = protocol.operations.edit.declaration.input.schema.parse(raw);
                        writes.push({ role: 'edit', input });
                        if (writeResult) return writeResult;
                        task = { ...task, snapshot: { ...task.snapshot, title: input.fields.title ?? task.snapshot.title } };
                        return { kind: 'applied', observation: task };
                    } },
                transition: { ...execution, title: 'Transition', surfaces: protocol.operations.transition.declaration.surfaces,
                    dangerLevel: protocol.operations.transition.declaration.dangerLevel,
                    inputSchema: protocol.operations.transition.declaration.input.schema,
                    resultSchema: protocol.operations.transition.declaration.resultSchema,
                    confirmation: { title: 'Change issue status?', body: 'Changes the native provider status.' },
                    run: async (raw: JsonValue): Promise<TriageTaskWriteResultV1> => {
                        const input = protocol.operations.transition.declaration.input.schema.parse(raw);
                        writes.push({ role: 'transition', input });
                        if (writeResult) return writeResult;
                        if (options.requiredTransitionField && input.transitionId === 'finish'
                            && !input.fieldValues?.some(field => field.fieldId === requiredResolution.id
                                && field.value === requiredResolution.options[0].id)) {
                            return { kind: 'refused', reason: 'nativeFieldUnavailable' };
                        }
                        const { completedAtMs: _completedAtMs, ...snapshot } = task.snapshot;
                        task = { ...task, snapshot: { ...snapshot,
                            ...(input.transitionId === 'finish' ? { completedAtMs: 100 } : {}),
                            state: input.transitionId === 'finish' ? { presentation: 'resolved', completionReason: 'completed' }
                                : { presentation: 'active', nativeLabel: input.transitionId, stage: 'started' } } };
                        return { kind: 'applied', observation: task };
                    } },
            } : {}),
        },
        ui: { renderers: [{ id: 'detail', kind: 'declarative', root: { kind: 'text', text: 'External task' } }] },
        contributesTo: { 'happier.triage': { sources: { [source.localId]: protocol.contribute({
            descriptor,
            operations: {
                listInstances: protocol.operations.listInstances.bind('discover'),
                scan: protocol.operations.scan.bind('scan'),
                get: protocol.operations.get.bind('get'),
                ...(options.scopeSelection ? { listScopeUnits: protocol.operations.listScopeUnits.bind('scopes') } : {}),
                ...(!options.readOnly ? {
                    create: protocol.operations.create.bind('create'),
                    edit: protocol.operations.edit.bind('edit'),
                    transition: protocol.operations.transition.bind('transition'),
                } : {}),
            },
            surfaces: { detail: { renderer: 'detail' } },
        }) } } },
    });
    return { configured, definition, writes, readRequests, setWriteResult: (result: TriageTaskWriteResultV1 | null) => {
        writeResult = result;
    } };
}
