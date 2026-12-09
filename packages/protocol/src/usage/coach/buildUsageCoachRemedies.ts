import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import type { UsageCoachFinding, UsageCoachAdmittedRemedy } from '../../usage/coach/coachFinding.js';
import type { UsagePromptComposition } from '../../usage/coach/usagePromptComposition.js';
import { UsageCoachRemedySchema } from '../../usage/coach/coachRemedy.js';
import { SessionModelSelectionIntentV1Schema } from '../../providers/selection/v1.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { selectLatestUsageMcpBindingWindows, type UsageMcpBindingUsage } from '../../usage/coach/usageMcpBindingUsage.js';
import type { McpServerCatalogSnapshotV1 } from '../../mcp/servers/serverCatalogV1.js';
import { readSessionMcpSelectionV1FromMetadata } from '../../mcp/servers/sessionSelectionV1.js';

import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';

export type UsageCoachRemedySession = Readonly<{
    id: string; serverId?: string; active: boolean;
    access?: Readonly<{ capabilities: Readonly<{ submitAgentInput: boolean }> }>;
    ownerMetadata: Readonly<Record<string, unknown>> | null;
    agentTarget: AgentExecutionTargetV1 | null;
}>;

let sessionModelSelectionIntentReadSchema: typeof SessionModelSelectionIntentV1Schema | null = null;
function getSessionModelSelectionIntentReadSchema(): typeof SessionModelSelectionIntentV1Schema {
    sessionModelSelectionIntentReadSchema ??= createStoredReadSchema(SessionModelSelectionIntentV1Schema);
    return sessionModelSelectionIntentReadSchema;
}

export function buildUsageCoachRemedies(input: Readonly<{
    findings: readonly UsageCoachFinding[];
    composition: readonly UsagePromptComposition[];
    mcpUsage?: readonly UsageMcpBindingUsage[];
    mcpCatalog?: McpServerCatalogSnapshotV1;
    sessions: readonly UsageCoachRemedySession[];
    serverId: string;
    accountId?: string;
}>): UsageCoachAdmittedRemedy[] {
    if (!input.findings.some(finding => finding.currentness === 'current')) return [];
    const sessionsById = new Map<string, UsageCoachRemedySession[]>();
    for (const session of input.sessions) {
        const matches = sessionsById.get(session.id);
        if (matches) matches.push(session); else sessionsById.set(session.id, [session]);
    }
    const compositionById = new Map<string, number[]>();
    for (const [index, row] of input.composition.entries()) {
        const matches = compositionById.get(row.evidenceId);
        if (matches) matches.push(index); else compositionById.set(row.evidenceId, [index]);
    }

    type ReadyMcpCatalog = Extract<McpServerCatalogSnapshotV1, { status: 'ready' }>;
    let mcpUsageByEvidenceId: Map<string, number[]> | null = null;
    let catalogBindingsById: Map<string, ReadyMcpCatalog['catalog']['bindings'][number]> | null = null;
    let catalogServersById: Map<string, ReadyMcpCatalog['catalog']['servers'][number]> | null = null;
    let forceIncludeServerIdsBySession: Map<UsageCoachRemedySession, ReadonlySet<string> | null> | null = null;

    const getMcpUsageByEvidenceId = () => {
        if (!mcpUsageByEvidenceId) {
            mcpUsageByEvidenceId = new Map<string, number[]>();
            const mcpUsage = input.mcpUsage;
            if (mcpUsage) {
                for (let index = 0; index < mcpUsage.length; index += 1) {
                    const row = mcpUsage[index]!;
                    const matches = mcpUsageByEvidenceId.get(row.evidenceId);
                    if (matches) matches.push(index); else mcpUsageByEvidenceId.set(row.evidenceId, [index]);
                }
            }
        }
        return mcpUsageByEvidenceId;
    };

    const getCatalogIndexes = (catalog: ReadyMcpCatalog) => {
        if (!catalogBindingsById || !catalogServersById) {
            catalogBindingsById = new Map();
            for (const binding of catalog.catalog.bindings) {
                if (!catalogBindingsById.has(binding.id)) catalogBindingsById.set(binding.id, binding);
            }
            catalogServersById = new Map();
            for (const server of catalog.catalog.servers) {
                if (!catalogServersById.has(server.id)) catalogServersById.set(server.id, server);
            }
        }
        return { bindingsById: catalogBindingsById, serversById: catalogServersById };
    };

    const getSessionForceIncludeServerIds = (session: UsageCoachRemedySession): ReadonlySet<string> | null => {
        forceIncludeServerIdsBySession ??= new Map();
        const cached = forceIncludeServerIdsBySession.get(session);
        if (cached !== undefined) return cached;
        const selection = readSessionMcpSelectionV1FromMetadata(session.ownerMetadata);
        const set = selection && selection.forceIncludeServerIds.length > 0
            ? new Set(selection.forceIncludeServerIds)
            : null;
        forceIncludeServerIdsBySession.set(session, set);
        return set;
    };

    const proposals: UsageCoachAdmittedRemedy[] = [];
    for (const finding of input.findings) {
        if (finding.currentness === 'current' && finding.detectorId === 'model_misfit' && finding.modelComparison && input.accountId) {
            const observed = finding.modelComparison;
            const targets = (sessionsById.get(observed.sessionId) ?? []).filter(session => session.serverId === input.serverId);
            const session = targets.length === 1 ? targets[0] : undefined;
            if (!session || session.active !== false || session.access?.capabilities.submitAgentInput !== true) continue;
            const metadata = session.ownerMetadata;
            // The active runtime coordinator/runId is not projected here. Only this real
            // inactive V1 intent owner can supply an exact Apply and Undo condition.
            if (!metadata || metadata.modelSelectionIntentV2 !== undefined) continue;
            const intent = getSessionModelSelectionIntentReadSchema().safeParse(metadata.modelSelectionIntentV1);
            const target = session.agentTarget;
            if (!intent.success || !intent.data.selection || !target
                || buildBackendTargetKeyV2(target) !== observed.agentTargetKey
                || intent.data.selection.agentTargetKey !== observed.agentTargetKey
                || intent.data.selection.modelId !== observed.modelId
                || intent.data.selection.providerConnectionId !== observed.providerConnectionId) continue;
            const remedy = UsageCoachRemedySchema.safeParse({ kind: 'model', sessionId: session.id,
                modelId: observed.candidateModelId, providerConnectionId: observed.providerConnectionId,
                expected: { owner: 'inactive', scope: { serverId: input.serverId, accountId: input.accountId, sessionId: session.id },
                    selection: intent.data.selection, updatedAt: intent.data.updatedAt } });
            if (remedy.success) proposals.push({ detectorId: finding.detectorId,
                evidenceIds: [...new Set(finding.evidence.map(ref => ref.id))], remedy: remedy.data });
            continue;
        }
        if (finding.currentness === 'current' && finding.detectorId === 'mcp_overhead') {
            const catalog = input.mcpCatalog;
            if (!catalog || catalog.status !== 'ready' || catalog.authority !== 'active' || typeof catalog.revision !== 'number'
                || finding.evidence.some(ref => ref.kind !== 'mcp_usage')) continue;
            const evidenceIds = [...new Set(finding.evidence.map(ref => ref.id))];
            const mcpUsage = input.mcpUsage;
            let matchedUsage: UsageMcpBindingUsage[];
            if (!mcpUsage || mcpUsage.length === 0) {
                matchedUsage = [];
            } else {
                const usageByEvidenceId = getMcpUsageByEvidenceId();
                if (evidenceIds.length === 1) {
                    const indices = usageByEvidenceId.get(evidenceIds[0]!);
                    matchedUsage = indices ? indices.map(index => mcpUsage[index]!) : [];
                } else {
                    const matchedIndices: number[] = [];
                    for (const id of evidenceIds) {
                        const indices = usageByEvidenceId.get(id);
                        if (indices) {
                            for (const index of indices) matchedIndices.push(index);
                        }
                    }
                    matchedIndices.sort((a, b) => a - b);
                    matchedUsage = matchedIndices.map(index => mcpUsage[index]!);
                }
            }
            const records = selectLatestUsageMcpBindingWindows(matchedUsage);
            if (!records.length || records.length !== evidenceIds.length
                || new Set(records.map(row => row.evidenceId)).size !== records.length
                || records.some(row => row.v !== 2 || row.coverage !== 'complete')) continue;
            const sources = [...new Set(records.map(row => row.sessionId))].map(id => sessionsById.get(id) ?? []);
            if (sources.some(sessions => sessions.length !== 1 || sessions[0]!.serverId !== input.serverId
                || sessions[0]!.access?.capabilities.submitAgentInput !== true)) continue;
            const witnessedByBindingId = new Map<string, UsageMcpBindingUsage['bindings'][number][]>();
            for (const row of records) {
                for (const binding of row.bindings) {
                    const bucket = witnessedByBindingId.get(binding.bindingId);
                    if (bucket) bucket.push(binding); else witnessedByBindingId.set(binding.bindingId, [binding]);
                }
            }
            const { bindingsById, serversById } = getCatalogIndexes(catalog);
            const candidates: ReadyMcpCatalog['catalog']['bindings'][number][] = [];
            for (const [bindingId, witnessed] of witnessedByBindingId.entries()) {
                const binding = bindingsById.get(bindingId);
                const server = binding && serversById.get(binding.serverId);
                if (!binding?.enabled || !server || witnessed.some(row => row.toolCallCount > 0 || row.serverId !== server.id
                    || row.serverRevision !== server.updatedAt || row.bindingRevision !== binding.updatedAt)) continue;
                if (sources.some(sessions => getSessionForceIncludeServerIds(sessions[0]!)?.has(server.id) === true)) continue;
                candidates.push(binding);
                if (candidates.length > 1) break;
            }
            // One exact target is actionable; a multi-binding finding needs another observation.
            if (candidates.length !== 1) continue;
            const candidate = candidates[0]!;
            const remedy = UsageCoachRemedySchema.safeParse({ kind: 'mcp_binding', bindingId: candidate.id,
                serverId: candidate.serverId, target: candidate.target, agentId: candidate.agentId,
                enabled: false, expectedRevision: catalog.revision });
            if (remedy.success) proposals.push({ detectorId: finding.detectorId, evidenceIds, remedy: remedy.data });
            continue;
        }
        if (finding.currentness !== 'current' || !['duplicated_instructions', 'context_bloat'].includes(finding.detectorId)) continue;
        const evidenceIds = [...new Set(finding.evidence.map(ref => ref.id))];
        if (finding.evidence.some(ref => ref.kind !== 'composition')) continue;
        const records = evidenceIds.flatMap(id => compositionById.get(id) ?? [])
            .sort((a, b) => a - b).map(index => input.composition[index]!);
        if (records.length !== evidenceIds.length || new Set(records.map(row => row.evidenceId)).size !== records.length) continue;
        const sessionIds = new Set(records.map(row => row.sessionId));
        if (sessionIds.size !== 1) continue;
        const sessions = sessionsById.get(records[0]?.sessionId ?? '') ?? [];
        if (sessions.length !== 1) continue;
        const session = sessions[0]!;
        if (session.serverId !== input.serverId || session.access?.capabilities.submitAgentInput !== true) continue;
        const metadata = session.ownerMetadata;
        const agentTarget = session.agentTarget;
        if (typeof metadata?.machineId !== 'string' || !metadata.machineId || typeof metadata.path !== 'string' || !metadata.path || !agentTarget) continue;
        const text = [
            `Review the repository instruction/context configuration associated with the observed Usage Coach finding ${finding.summaryCode}.`,
            `Evidence: ${finding.evidenceKey}; observations: ${finding.measurements.map(row => `${row.metric}=${row.value} ${row.unit}`).join(', ')}.`,
            'Inspect the actual source configuration, explain a minimal improvement that preserves intended instructions and behavior, and perform the repository remedy through this Session.',
            'These observations do not authorize Git rollback, permission-policy changes, or cache-TTL changes.',
        ].join('\n');
        const remedy = UsageCoachRemedySchema.safeParse({ kind: 'prepared_session', input: {
            executionTarget: { serverId: input.serverId, machineId: metadata.machineId },
            directory: { kind: 'path', path: metadata.path }, agentTarget, initialInput: { text },
        } });
        if (remedy.success) proposals.push({ detectorId: finding.detectorId, evidenceIds, remedy: remedy.data });
    }
    return proposals;
}
