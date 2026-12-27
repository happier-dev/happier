import { createRegistryUpdateCheck, type RegistryUpdateCheckFilterV1, type RegistryUpdateTrackerV1 } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';
import { createSkillsUpdateTracker } from '@happier-dev/protocol/registries/updates/skillsUpdateTrackerV1';
import { createSkillActionExecuteV1, type SkillActionPortV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionOperations';
import { registryUpstreamEqualV1, type RegistryProvenanceV1, type RegistryUpstreamV1 } from '@happier-dev/protocol/registries';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { randomUUID } from '@/platform/randomUUID';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readMcpServerCatalogInContext, requireUpdatedMcpServerCatalogMutation, writeMcpServerCatalogAndPublishInContext } from '@/sync/api/account/apiMcpServerCatalog';
import { readAcpCatalogInContext, requireUpdatedAcpCatalogMutation, writeAcpCatalogRecordAndPublishInContext } from '@/sync/api/account/apiAcpCatalog';
import { createUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { readUiSkillLibraryCatalogV1 } from '@/sync/ops/actions/pluginSkillActionDeps';

type UpdateCheckParams = Parameters<typeof createRegistryUpdateCheck>[0];
type CatalogObservation = Parameters<RegistryUpdateTrackerV1['record']>[0][number];

function observationForOrigin(origin: Readonly<{ kind: 'registry'; provenance: RegistryProvenanceV1; upstream?: RegistryUpstreamV1 }> | undefined,
    change: CatalogObservation | undefined): RegistryUpstreamV1 | undefined {
    if (!origin || !change?.provenance || stableJsonStringify(origin.provenance) !== stableJsonStringify(change.provenance)
        || registryUpstreamEqualV1(origin.upstream, change.upstream)) return undefined;
    return change.upstream;
}

const catalogUnavailable = (code: string) => Object.assign(new Error(code), { code });

/** Checks what the Account itself holds (skills, MCP servers, Agents) without a computer. */
export function checkAccountHeldUpdates(account: LazyActionAccountContext, input: Readonly<{
    filter: RegistryUpdateCheckFilterV1 | undefined;
    ctx: UpdateCheckParams['ctx'];
    readSources: UpdateCheckParams['readSources'];
    admitSource: UpdateCheckParams['admitSource'];
    readLatest: UpdateCheckParams['readLatest'];
    registry: Pick<SkillActionPortV1, 'readRegistryItem' | 'readRegistrySource' | 'readLinkSkills' | 'fetchLinkSkillFiles' | 'fetchRegistrySkillFiles'>;
}>) {
    const { signal } = input.ctx;
    const store = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account);
    if (!store.organization) throw catalogUnavailable('skill_catalog_unavailable');
    const skills = createSkillActionExecuteV1({ ...input.registry, store, randomId: randomUUID,
        skillRules: { ...store.organization, ruleWriteContext: () => ({ nowMs: Date.now(), newId: randomUUID }),
            listSkills: (listSignal, skillIds) => readUiSkillLibraryCatalogV1(account, listSignal, skillIds) },
        // Update operations never create skills or write Session selection.
        includeInSession: async () => { throw new Error('registry_update_cannot_include_in_session'); },
    });
    const selected = (keys: readonly string[] | undefined, id: string) => !keys || keys.includes(id);
    return createRegistryUpdateCheck({
        ctx: input.ctx, readSources: input.readSources, admitSource: input.admitSource, readLatest: input.readLatest,
        trackers: [
            createSkillsUpdateTracker({ surface: 'ui', execute: skills, signal }),
            { kind: 'mcpServer', record: async changes => {
                const snapshot = await readMcpServerCatalogInContext(account, signal);
                if (snapshot.status !== 'ready' || snapshot.authority !== 'active' || snapshot.revision === 'absent') {
                    throw catalogUnavailable('mcp_catalog_unavailable');
                }
                const byKey = new Map(changes.map(change => [change.key, change]));
                const now = Date.now();
                const servers = snapshot.catalog.servers.map(entry => {
                    const origin = entry.origin?.kind === 'registry' ? entry.origin : undefined;
                    const upstream = observationForOrigin(origin, byKey.get(entry.id));
                    if (!origin || !upstream) return entry;
                    return { ...entry, updatedAt: Math.max(now, entry.updatedAt + 1), origin: { ...origin, upstream,
                        upstreamObservedAt: Math.max(now, (origin.upstreamObservedAt ?? -1) + 1) } };
                });
                if (servers.every((entry, index) => entry === snapshot.catalog.servers[index])) return;
                requireUpdatedMcpServerCatalogMutation(await writeMcpServerCatalogAndPublishInContext(account, {
                    catalog: { ...snapshot.catalog, servers }, previousCatalog: snapshot.catalog, expectedRevision: snapshot.revision,
                }, signal));
            }, list: async keys => {
                const snapshot = await readMcpServerCatalogInContext(account, signal);
                if (snapshot.status !== 'ready') throw catalogUnavailable('mcp_catalog_unavailable');
                return snapshot.catalog.servers.flatMap(entry => selected(keys, entry.id) && entry.origin?.kind === 'registry'
                    ? [{ key: entry.id, provenance: entry.origin.provenance, upstream: entry.origin.upstream }] : []);
            } },
            { kind: 'agent', record: async changes => {
                const { catalog } = await readAcpCatalogInContext(account, signal);
                if (catalog.status !== 'ready' || catalog.revision === 'absent') throw catalogUnavailable('acp_catalog_unavailable');
                const byKey = new Map(changes.map(change => [change.key, change]));
                const definitions = catalog.record.definitions.map(entry => {
                    const origin = entry.origin?.kind === 'registry' ? entry.origin : undefined;
                    const upstream = observationForOrigin(origin, byKey.get(entry.id));
                    return origin && upstream ? { ...entry, origin: { ...origin, upstream } } : entry;
                });
                if (definitions.every((entry, index) => entry === catalog.record.definitions[index])) return;
                requireUpdatedAcpCatalogMutation(await writeAcpCatalogRecordAndPublishInContext(account, {
                    record: { ...catalog.record, definitions }, expectedRevision: catalog.revision,
                }, signal));
            }, list: async keys => {
                const { catalog } = await readAcpCatalogInContext(account, signal);
                if (catalog.status !== 'ready') throw catalogUnavailable('acp_catalog_unavailable');
                return catalog.record.definitions.flatMap(entry => selected(keys, entry.id) && entry.origin?.kind === 'registry'
                    ? [{ key: entry.id, provenance: entry.origin.provenance, upstream: entry.origin.upstream }] : []);
            } },
        ],
    }).checkNow(input.filter);
}
