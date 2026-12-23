import { readFile } from 'node:fs/promises';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { DATABASE_INSIGHT_SOURCES_POINT_REF_V1, DatabaseInsightSourceOperationSchemasV1 } from '@happier-dev/plugin-sdk/database';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

const id = 'dbw-qa.capture-verification';
const sourceId = 'capture';
const recordKey = 'captured-orders';
const { pluginId, pointId, protocol } = DATABASE_INSIGHT_SOURCES_POINT_REF_V1;
const value = defineProtocolJsonValue();
const name = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' };
const applicable = defineProtocolArray(name, { minItems: 1 }).optional();
const action = { surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'], dangerLevel: 'safe' };
const sourceProtocol = defineContributionProtocol({
    ...protocol,
    descriptor: defineProtocolObject({
        displayName: name, targetKinds: applicable, engineIds: applicable, evidenceSchema: value,
        changeResourceRef: defineProtocolObject({ pluginId: name, localId: name }, closed),
    }, closed),
    operations: {
        list: { required: true, input: { kind: 'protocolDefined', schema: defineProtocolObject({ target: value }, closed) }, resultSchema: value, action },
        detail: { required: true, input: { kind: 'protocolDefined', schema: defineProtocolObject({ target: value, recordKey: name }, closed) }, resultSchema: value, action },
    },
});

async function loadFinding(target, readCurrent = false) {
    const seed = JSON.parse(await readFile(new URL('./fixture.json', import.meta.url), 'utf8'));
    const phase = readCurrent && (await readFile(seed.phasePath, 'utf8')).trim() === 'after' ? 'after' : 'before';
    if (target.kind !== 'worktree' || target.projectKey !== seed.projectKey
        || target.workspace.workspaceId !== seed.workspaceId || target.source.serviceId !== seed.serviceId) {
        return { ok: false, code: 'database_target_unavailable' };
    }
    return { ok: true, finding: { ...seed[phase], sourceRef: { pluginId: id, localId: sourceId } } };
}

const schemas = DatabaseInsightSourceOperationSchemasV1;
const plugin = definePlugin({
    id, version: '0.0.0',
    actions: {
        list: { title: 'Review captured Orders baseline', ...action, inputSchema: schemas.listInput, resultSchema: schemas.listResult,
            async run({ target }) {
                const baseline = await loadFinding(target);
                if (!baseline.ok) return baseline;
                const { title, summary } = baseline.finding;
                return { ok: true, findings: [{ recordKey, title, summary }] };
            } },
        detail: { title: 'Read captured Orders finding', ...action, inputSchema: schemas.detailInput, resultSchema: schemas.detailResult,
            async run(input) {
                const current = await loadFinding(input.target, true);
                if (!current.ok) return current;
                return input.recordKey === recordKey ? current : { ok: false, code: 'capture_read_expired', status: 'unavailable', reason: 'trace_expired' };
            } },
    },
    contributesTo: { [pluginId]: { [pointId]: { [sourceId]: sourceProtocol.contribute({
        descriptor: { displayName: 'Orders verification fixture', targetKinds: ['worktree'], engineIds: ['postgresql'],
            evidenceSchema: { type: 'object' }, changeResourceRef: { pluginId: id, localId: 'changes' } },
        operations: { list: sourceProtocol.operations.list.bind('list'), detail: sourceProtocol.operations.detail.bind('detail') },
    }) } } },
    resources: { changes: { kind: 'asset', path: 'changes.json', contentType: 'application/json' } },
});

export const { manifest, activate } = plugin;
