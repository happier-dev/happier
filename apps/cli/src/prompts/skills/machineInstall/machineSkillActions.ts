import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import type { PromptLibraryArtifactStore } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PromptLibraryStackActionPortV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { isPromptExternalLinkForMachine, type PromptExternalLinkEntryV1, type PromptExternalLinksV1 } from '@happier-dev/protocol/prompts/library/promptExternalLinksV1';
import { readSkillBundleContentV1, readReadOnlySkillContentV1 } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { FIRST_PARTY_SKILLS_V1, type ReadOnlySkillV1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import { isPluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { SkillActionPortV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionOperations';
import { readAvailablePluginSkillItemsV1, readCompleteSkillLibraryInventoryV1 } from '@happier-dev/protocol/prompts/library/skills/readSkillLibraryCatalog';
import { SkillFoundListResultV1Schema, type SkillFoundListResultV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import { scanNativeSkillRoots } from '@/prompts/skills/native/scanNativeSkillRoots';
import { installMachineSkill, uninstallMachineSkill, refreshMachineSkillInstalls, createMachineSkillReceiptMatcher,
  type MachineSkillInstallAgent, type MachineSkillInstallResult, type MachineSkillInstallContent } from './machineSkillInstall';

export type MachineSkillActionsRowOutcome = Readonly<{
  status: 'unchanged' | 'updated' | 'conflict' | 'unavailable'; revision?: number; reason?: string;
}>;
export type MachineSkillActionsMutation = Readonly<{
  results: readonly MachineSkillInstallResult[]; row: MachineSkillActionsRowOutcome;
  upsertReceipts?: readonly PromptExternalLinkEntryV1[]; removeReceiptIds?: readonly string[];
}>;
export type MachineSkillActionsInput = Readonly<{
  store: PromptLibraryArtifactStore; organization?: PromptLibraryStackActionPortV1;
  target: MachineAdministrationTargetV1; libraryServerIdentityId: string;
  homeDirectory: string; happierHomeDirectory: string; agents: readonly MachineSkillInstallAgent[];
  readInstalledAgents?: () => Promise<readonly string[]>; nowMs?: () => number;
  readPluginSkills: NonNullable<SkillActionPortV1['readPluginSkills']>;
}>;
function errorCode(error: unknown): string {
  return error && typeof error === 'object' && typeof Reflect.get(error, 'code') === 'string'
    ? String(Reflect.get(error, 'code')) : 'unreachable';
}
function fail(code: string, reason?: string): never { throw Object.assign(new Error(code), { code, ...(reason ? { reason } : {}) }); }

let cachedFirstPartySkillContents: readonly MachineSkillInstallContent[] | null = null;
function getFirstPartySkillContents(): readonly MachineSkillInstallContent[] | null {
  if (cachedFirstPartySkillContents !== null) return cachedFirstPartySkillContents;
  const resolved: MachineSkillInstallContent[] = [];
  for (const stub of FIRST_PARTY_SKILLS_V1) {
    const bundled = readReadOnlySkillContentV1(stub.skillId, []);
    if (!bundled) return null;
    resolved.push({ skillId: stub.skillId, name: bundled.frontmatter.name, bundleBody: bundled.body, digest: bundled.digest });
  }
  cachedFirstPartySkillContents = resolved;
  return cachedFirstPartySkillContents;
}

type ReceiptRead = Readonly<{ value: PromptExternalLinksV1; revision: number | 'absent'; sourceSettingsVersion?: number }>;

/** Account read/currentness and receipt CAS compose with the one machine filesystem owner. */
export function createMachineSkillActions(input: MachineSkillActionsInput) {
  const organization = input.organization ?? input.store.organization;
  if (!organization) return fail('library_unavailable', 'organization_unavailable');
  const port = organization;
  const nowMs = input.nowMs ?? Date.now;
  const current = (signal?: AbortSignal) => {
    signal?.throwIfAborted(); port.assertCurrent();
    if (input.target.serverIdentityId !== input.libraryServerIdentityId) fail('wrong_home');
  };
  const owns = (receipt: PromptExternalLinkEntryV1) => isPromptExternalLinkForMachine(receipt, input);
  const filesystem = (receipts: readonly PromptExternalLinkEntryV1[], agents = input.agents) => ({
    homeDirectory: input.homeDirectory, happierHomeDirectory: input.happierHomeDirectory,
    machineId: input.target.machineId, serverIdentityId: input.target.serverIdentityId, agents,
    receipts: receipts.filter(owns),
  });
  async function readReceipts(signal?: AbortSignal): Promise<ReceiptRead> {
    current(signal);
    let projection: Awaited<ReturnType<PromptLibraryStackActionPortV1['readCatalog']>>;
    try { projection = await port.readCatalog(signal, 'external-links'); }
    catch (error) { current(signal); return fail('library_unavailable', errorCode(error)); }
    current(signal);
    const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'external-links' });
    if (read.status !== 'ready') return fail('library_unavailable', read.reason);
    if (read.record.key !== 'external-links') return fail('library_unavailable', 'invalid-stored-content');
    if (read.authority === 'inactive' && projection.sourceSettingsVersion === undefined) return fail('library_unavailable', 'source-currentness-unavailable');
    return { value: read.record.value, revision: read.revision,
      ...(read.authority === 'inactive' ? { sourceSettingsVersion: projection.sourceSettingsVersion } : {}) };
  }
  const agentsById = new Map<string, MachineSkillInstallAgent>();
  for (const agent of input.agents) if (!agentsById.has(agent.agentId)) agentsById.set(agent.agentId, agent);
  async function readContent(skillId: string, signal?: AbortSignal, pluginSkills?: readonly ReadOnlySkillV1[]): Promise<MachineSkillInstallContent> {
    current(signal);
    const bundledDirect = readReadOnlySkillContentV1(skillId, pluginSkills ?? []);
    if (bundledDirect) {
      return { skillId, name: bundledDirect.frontmatter.name, bundleBody: bundledDirect.body, digest: bundledDirect.digest };
    }
    if (isPluginSkillIdV1(skillId)) {
      if (pluginSkills !== undefined) return fail('not_found');
      const loadedPluginSkills = await input.readPluginSkills(signal, [skillId]);
      current(signal);
      const bundledPlugin = readReadOnlySkillContentV1(skillId, loadedPluginSkills);
      if (bundledPlugin) {
        return { skillId, name: bundledPlugin.frontmatter.name, bundleBody: bundledPlugin.body, digest: bundledPlugin.digest };
      }
      return fail('not_found');
    }
    const artifact = await input.store.read(skillId, signal ? { signal } : undefined);
    current(signal);
    if (!artifact || artifact.id !== skillId) return fail('not_found');
    const content = readSkillBundleContentV1(artifact);
    if (!content) return fail('skill_content_unavailable');
    return { skillId, name: content.frontmatter.name, bundleBody: content.body, digest: content.digest };
  }
  async function persist(read: ReceiptRead, upserts: readonly PromptExternalLinkEntryV1[], removals: readonly string[], signal?: AbortSignal): Promise<MachineSkillActionsRowOutcome> {
    if (upserts.length === 0 && removals.length === 0) return { status: 'unchanged' };
    const removalSet = removals.length > 0 ? new Set(removals) : null;
    const upsertById = upserts.length > 0 ? new Map(upserts.map(upsert => [upsert.id, upsert])) : null;
    const seenOwnedIds = new Set<string>();
    const links: PromptExternalLinkEntryV1[] = [];
    for (const link of read.value.links) {
      const owned = owns(link);
      if (owned) {
        seenOwnedIds.add(link.id);
        if (removalSet?.has(link.id)) continue;
        links.push(upsertById?.get(link.id) ?? link);
      } else {
        links.push(link);
      }
    }
    for (const receipt of upserts) if (!seenOwnedIds.has(receipt.id)) links.push(receipt);
    try {
      current(signal);
      const result = await port.writeRecord({ record: { key: 'external-links', value: { ...read.value, links } },
        expectedRevision: read.revision, ...(read.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: read.sourceSettingsVersion }) }, signal);
      // A durable receipt survives later cancellation/publication failure; do not recheck after acknowledgement.
      if (result.status === 'updated' || result.status === 'conflict') return { status: result.status, revision: result.revision };
      return { status: 'unavailable', reason: result.status };
    } catch (error) { return { status: 'unavailable', reason: signal?.aborted ? 'cancelled' : errorCode(error) }; }
  }
  async function selectedAgents(requested: readonly string[] | undefined, signal?: AbortSignal): Promise<readonly MachineSkillInstallAgent[]> {
    current(signal);
    if (requested === undefined && !input.readInstalledAgents) return fail('installed_agents_unavailable');
    const ids = requested ?? await input.readInstalledAgents!();
    current(signal);
    const selected: MachineSkillInstallAgent[] = [];
    for (const id of new Set(ids)) {
      const agent = agentsById.get(id);
      if (!agent) return fail('unknown_agent');
      selected.push(agent);
    }
    return selected;
  }
  async function libraryContents(signal?: AbortSignal): Promise<readonly MachineSkillInstallContent[]> {
    if (!input.store.list) return fail('library_unavailable', 'inventory_unavailable');
    const list = input.store.list;
    const [inventory, pluginSkills] = await Promise.all([
      readCompleteSkillLibraryInventoryV1({ list: async ({ limit, cursor, coarseKind, signal }) => {
        current(signal);
        const page = await list({ limit, cursor, coarseKind, signal });
        current(signal);
        if (page.coverage !== 'complete') return fail('library_unavailable', 'inventory_incomplete');
        return { ...page, coverage: 'complete' as const, items: page.items.map(item => {
          if (!item.header) return fail('library_unavailable', 'header_unavailable');
          return { ...item, artifactId: item.id, header: item.header };
        }) };
      } }, { includeBody: false, signal }).catch(error => {
        current(signal); return fail('library_unavailable', errorCode(error));
      }),
      readAvailablePluginSkillItemsV1(() => input.readPluginSkills(signal), signal),
    ]);
    current(signal);
    const contents: MachineSkillInstallContent[] = [];
    const artifactIds = inventory.map(artifact => artifact.artifactId);
    if (artifactIds.length > 1 && input.store.readMany) {
      const settledBatch = await input.store.readMany(artifactIds, signal ? { signal } : undefined)
        .catch(error => { current(signal); return fail('library_unavailable', errorCode(error)); });
      current(signal);
      for (let i = 0; i < artifactIds.length; i += 1) {
        const settled = settledBatch[i];
        if (!settled) continue;
        if (settled.status === 'rejected') {
          // Found annotates native items from readable library content only.
          // An unreadable neighbour cannot withdraw the native inventory.
          if (['not_found', 'skill_content_unavailable'].includes(errorCode(settled.reason))) continue;
          return fail('library_unavailable', errorCode(settled.reason));
        }
        const skillId = artifactIds[i]!;
        const artifact = settled.value;
        if (!artifact || artifact.id !== skillId) continue;
        const content = readSkillBundleContentV1(artifact);
        if (content) contents.push({ skillId, name: content.frontmatter.name, bundleBody: content.body, digest: content.digest });
      }
    } else if (artifactIds.length > 0) {
      const openedArtifacts = await Promise.all(
        artifactIds.map(async artifactId => {
          try { return await readContent(artifactId, signal, pluginSkills); }
          catch (error) {
            current(signal);
            // Found annotates native items from readable library content only.
            // An unreadable neighbour cannot withdraw the native inventory.
            if (['not_found', 'skill_content_unavailable'].includes(errorCode(error))) return null;
            throw error;
          }
        }),
      ).catch(error => { current(signal); return fail('library_unavailable', errorCode(error)); });
      for (const item of openedArtifacts) if (item !== null) contents.push(item);
    }
    const firstParty = getFirstPartySkillContents();
    if (!firstParty) return fail('library_unavailable', 'not_found');
    contents.push(...firstParty);
    for (const stub of pluginSkills) {
      const bundled = readReadOnlySkillContentV1(stub.skillId, [stub]);
      if (!bundled) return fail('library_unavailable', 'not_found');
      contents.push({ skillId: stub.skillId, name: bundled.frontmatter.name, bundleBody: bundled.body, digest: bundled.digest });
    }
    return contents;
  }
  return {
    found: async (request: Readonly<{ directory?: string; signal?: AbortSignal }> = {}): Promise<SkillFoundListResultV1> => {
      current(request.signal);
      const scan = await scanNativeSkillRoots({ purpose: 'found', home: input.homeDirectory, directory: request.directory,
        agents: input.agents, signal: request.signal });
      current(request.signal);
      // Library membership and install receipts annotate native rows only.
      if (scan.items.length === 0) return SkillFoundListResultV1Schema.parse({ scannedAt: nowMs(), roots: scan.roots, items: [] });
      const [contents, receipts] = await Promise.all([libraryContents(request.signal), readReceipts(request.signal)]);
      current(request.signal);
      const context = filesystem(receipts.value.links);
      const skillIdByDigest = new Map<string, string>();
      const libraryNames = new Set<string>();
      for (const skill of contents) {
        if (!skillIdByDigest.has(skill.digest)) skillIdByDigest.set(skill.digest, skill.skillId);
        libraryNames.add(skill.name);
      }
      const matchReceipt = createMachineSkillReceiptMatcher(context);
      return SkillFoundListResultV1Schema.parse({ scannedAt: nowMs(), roots: scan.roots, items: scan.items.map(item => {
        const receipt = item.scope === 'plugin' ? null : matchReceipt(item);
        return {
          ...item,
          inLibrary: skillIdByDigest.get(item.digest) ?? null,
          masksLibrary: item.scope !== 'plugin' && libraryNames.has(item.name),
          happierInstalled: receipt?.current ?? false,
          managedSkillId: receipt?.managedSkillId ?? null,
        };
      }) });
    },
    install: async (request: Readonly<{ skillId: string; agents?: readonly string[]; signal?: AbortSignal }>): Promise<MachineSkillActionsMutation> => {
      const agents = await selectedAgents(request.agents, request.signal);
      const [read, skill] = await Promise.all([readReceipts(request.signal), readContent(request.skillId, request.signal)]);
      current(request.signal);
      const changed = installMachineSkill({ ...filesystem(read.value.links, agents), skill, nowMs: nowMs() });
      return { ...changed, row: await persist(read, changed.upsertReceipts, [], request.signal) };
    },
    uninstall: async (request: Readonly<{ skillId: string; force?: boolean; signal?: AbortSignal }>): Promise<MachineSkillActionsMutation> => {
      const read = await readReceipts(request.signal); current(request.signal);
      const changed = uninstallMachineSkill({ ...filesystem(read.value.links), skillId: request.skillId, force: request.force });
      return { ...changed, row: await persist(read, [], changed.removeReceiptIds, request.signal) };
    },
    refresh: async (request: Readonly<{ artifactIds?: readonly string[]; signal?: AbortSignal }> = {}): Promise<MachineSkillActionsMutation> => {
      const read = await readReceipts(request.signal);
      const requestedIds = request.artifactIds === undefined ? null : new Set(request.artifactIds);
      const receipts = read.value.links.filter(link => owns(link) && (requestedIds === null || requestedIds.has(link.artifactId)));
      const uniqueSkillIds = [...new Set(receipts.map(receipt => receipt.artifactId))];
      const skills: MachineSkillInstallContent[] = [];
      const pluginSkillIds: string[] = [];
      const artifactSkillIds: string[] = [];
      for (const skillId of uniqueSkillIds) {
        const firstParty = readReadOnlySkillContentV1(skillId, []);
        if (firstParty) {
          skills.push({ skillId, name: firstParty.frontmatter.name, bundleBody: firstParty.body, digest: firstParty.digest });
        } else if (isPluginSkillIdV1(skillId)) {
          pluginSkillIds.push(skillId);
        } else {
          artifactSkillIds.push(skillId);
        }
      }
      const [pluginResult, artifactResults] = await Promise.all([
        pluginSkillIds.length > 0
          ? input.readPluginSkills(request.signal, pluginSkillIds).catch(() => { current(request.signal); return null; })
          : Promise.resolve(null),
        artifactSkillIds.length === 0
          ? Promise.resolve(null)
          : artifactSkillIds.length > 1 && input.store.readMany
            ? input.store.readMany(artifactSkillIds, request.signal ? { signal: request.signal } : undefined)
              .catch(() => { current(request.signal); return null; })
            : Promise.allSettled(artifactSkillIds.map(id => input.store.read(id, request.signal ? { signal: request.signal } : undefined))),
      ]);
      current(request.signal);
      if (pluginResult) {
        for (const skillId of pluginSkillIds) {
          const bundled = readReadOnlySkillContentV1(skillId, pluginResult);
          if (bundled) skills.push({ skillId, name: bundled.frontmatter.name, bundleBody: bundled.body, digest: bundled.digest });
        }
      }
      if (artifactResults) {
        for (let i = 0; i < artifactSkillIds.length; i += 1) {
          const settled = artifactResults[i];
          if (!settled || settled.status !== 'fulfilled') continue;
          const skillId = artifactSkillIds[i]!;
          const artifact = settled.value;
          if (!artifact || artifact.id !== skillId) continue;
          const content = readSkillBundleContentV1(artifact);
          if (content) skills.push({ skillId, name: content.frontmatter.name, bundleBody: content.body, digest: content.digest });
        }
      }
      const skillsById = new Map(skills.map(skill => [skill.skillId, skill]));
      const changed = refreshMachineSkillInstalls({ ...filesystem(receipts.filter(receipt => {
        const skill = skillsById.get(receipt.artifactId);
        return skill !== undefined && skill.digest !== receipt.lastLibraryDigest;
      })), skills, nowMs: nowMs() });
      return { ...changed, row: await persist(read, changed.upsertReceipts, [], request.signal) };
    },
  };
}
