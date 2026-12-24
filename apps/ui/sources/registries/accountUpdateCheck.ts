import { createRegistryUpdateCheck, type RegistryUpdateCheckFilterV1 } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';
import { createSkillsUpdateTracker } from '@happier-dev/protocol/registries/updates/skillsUpdateTrackerV1';
import { createSkillActionExecuteV1, type SkillActionPortV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionOperations';
import { randomUUID } from '@/platform/randomUUID';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readMcpServerCatalogInContext } from '@/sync/api/account/apiMcpServerCatalog';
import { readAcpCatalogInContext } from '@/sync/api/account/apiAcpCatalog';
import { createUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { readUiSkillLibraryCatalogV1 } from '@/sync/ops/actions/pluginSkillActionDeps';

type UpdateCheckParams = Parameters<typeof createRegistryUpdateCheck>[0];

const catalogUnavailable = (code: string) => Object.assign(new Error(code), { code });

/**
 * Checks what the Account itself holds (skills, MCP servers, Agents) without a computer.
 * MCP server and Agent observations stay in the reply every page already overlays; a computer's check records them.
 */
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
            { kind: 'mcpServer', record: async () => {}, list: async keys => {
                const snapshot = await readMcpServerCatalogInContext(account, signal);
                if (snapshot.status !== 'ready') throw catalogUnavailable('mcp_catalog_unavailable');
                return snapshot.catalog.servers.flatMap(entry => selected(keys, entry.id) && entry.origin?.kind === 'registry'
                    ? [{ key: entry.id, provenance: entry.origin.provenance, upstream: entry.origin.upstream }] : []);
            } },
            { kind: 'agent', record: async () => {}, list: async keys => {
                const { catalog } = await readAcpCatalogInContext(account, signal);
                if (catalog.status !== 'ready') throw catalogUnavailable('acp_catalog_unavailable');
                return catalog.record.definitions.flatMap(entry => selected(keys, entry.id) && entry.origin?.kind === 'registry'
                    ? [{ key: entry.id, provenance: entry.origin.provenance, upstream: entry.origin.upstream }] : []);
            } },
        ],
    }).checkNow(input.filter);
}
