import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { buildQualifiedPluginContributionKey, createPluginContributionIdentity, deriveSkillTrustV1, estimateSkillCostV1, normalizePluginActionInputHintsV2, PluginContributesV2Schema, PluginManifestV2Schema } from '@happier-dev/protocol';
import { decideMarketplaceListingReviewV1 } from '@happier-dev/protocol/marketplace';
import {
  createHappierCommunitySourceV1,
  createPluginRegistrySourceDescriptorV1,
  createRegistryHostV1,
  listRegistrySourcesV1,
  readRegistryHttpRateLimitV1,
  registryMarketplaceSourceV1,
} from '@happier-dev/protocol/registries';
import { resolveMachineSetupSoftwareOptions } from '@happier-dev/protocol/inputs/machineSetupSoftwareOptions';
import { selectAcpRegistryDistributionV1 } from '@happier-dev/protocol/acp/catalog/registry/mapAcpRegistryAgentV1';
import { readSkillOutsideReferencesV1 } from '@happier-dev/protocol/prompts/library/skills/skillReferencesV1';

import { resolveBuildAccountServiceUrl } from '../../../packages/cli-common/src/happierCloud.ts';
import { buildMcpAddDetailModel } from '../../ui/sources/components/settings/mcpServers/add/mcpAddModalConfig.ts';
import { appListingCatalogFacts, appListingImageTag } from '../../ui/sources/components/store/catalog/storeAppListingFacts.ts';
import { listBundledBotTemplates } from '../../../packages/plugins/bot-templates/src/catalog.ts';
import { projectDiscovery, projectFeaturedTour } from './generate-marketplace-catalog.mjs';
import { syncGeneratedDirectorySync } from './writeChangedFile.mjs';

const outputDir = fileURLToPath(new URL('../public/r11/data/store/', import.meta.url));
const pluginsDir = fileURLToPath(new URL('../../../packages/plugins/', import.meta.url));
const editorialPath = fileURLToPath(new URL('../marketplace/catalog.source.json', import.meta.url));
const assetBase = '/r11/data/store';
const pageSize = 48;
const previewSize = 8;
const bounds = {
  'mcp-registry': {
    max: 100, shown: 'most recently updated', ranking: 'Editorial references first, then most recently updated on the first registry page',
    reason: 'The daily export counts the full index and ships one 100-row browse page plus exact editorial matches.',
    searchInHappier: 'https://cloud.happier.dev/plugins?view=kind&kind=mcpServer',
  },
  'skills-sh': {
    max: 200, shown: 'most installed', ranking: 'Editorial references first, then the skills.sh leaderboard order',
    reason: 'skills.sh has over a million listings. Its shared adapter exposes a bounded leaderboard and exact editorial searches.',
    searchInHappier: 'https://cloud.happier.dev/plugins?view=kind&kind=skill',
  },
};

function publicHttp() {
  // A selected read may reopen the same catalogue, pinned Git index or skill tree
  // for each item. Share those HTTP reads only for the lifetime of this export.
  const shared = new Map();
  async function get(url, read) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password) {
      return { ok: false, status: { state: 'invalid_source' } };
    }
    let response;
    try {
      response = await fetch(target, { method: 'GET', credentials: 'omit' });
    } catch {
      return { ok: false, status: { state: 'unreachable' } };
    }
    if (!response.ok) {
      const limited = readRegistryHttpRateLimitV1({ status: response.status, headers: response.headers, nowMs: Date.now() });
      return { ok: false, status: limited ?? { state: response.status === 404 ? 'invalid_source' : 'unreachable' } };
    }
    try {
      return { ok: true, value: await read(response), fetchedAt: Date.now() };
    } catch {
      return { ok: false, status: { state: 'invalid_source' } };
    }
  }
  return {
    getJson: (url, { source } = {}) => {
      if (!['acp-registry', 'coolify-templates', 'dokploy-templates', 'git', 'happier-catalog', 'happier-npm'].includes(source?.format)) {
        return get(url, response => response.json());
      }
      if (!shared.has(url)) shared.set(url, get(url, response => response.json()));
      return shared.get(url);
    },
    getText: url => get(url, response => response.text()),
    getBytes: url => get(url, async response => new Uint8Array(await response.arrayBuffer())),
  };
}

const readJson = path => readFile(path, 'utf8').then(JSON.parse);
const digest = input => createHash('sha256').update(input).digest('hex').slice(0, 20);
const safeLink = value => typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/.test(value) ? value : undefined;
const refKey = ref => {
  switch (ref.type) {
    case 'registryItem': return JSON.stringify([ref.kind, ref.sourceId, ref.itemId]);
    case 'providerContribution': return ref.contributionKey;
    case 'software': {
      const v = ref.value;
      return JSON.stringify(v.kind === 'toolchain' ? [v.adapterId, v.tool] : [v.pluginId, v.recipeId, v.revision]);
    }
    default: return JSON.stringify(ref);
  }
};

async function readDeclarations() {
  const plugins = [];
  for (const dir of await readdir(pluginsDir, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith('_')) continue;
    const root = join(pluginsDir, dir.name);
    try {
      const raw = await readJson(join(root, '.happier-plugin/plugin.json'));
      const { id, version, description } = PluginManifestV2Schema.shape;
      plugins.push({ root, manifest: {
        id: id.parse(raw.id), version: version.parse(raw.version), description: description.parse(raw.description),
        contributes: PluginContributesV2Schema.parse(Object.fromEntries(
          ['registrySources', 'providers', 'machineRecipes'].flatMap(key =>
            raw.contributes?.[key] === undefined ? [] : [[key, raw.contributes[key]]]),
        )),
      } });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return plugins;
}

async function declarationSources(plugins) {
  const roots = new Map();
  const pluginSources = [];
  const local = [
    { id: 'builtin:providers', title: 'Happier Provider plugins', format: 'bundled', rows: [] },
    { id: 'builtin:machine-recipes', title: 'Happier Machine recipes', format: 'bundled', rows: [] },
  ];
  const recipes = [];
  for (const { manifest, root } of plugins) {
    roots.set(manifest.id, root);
    for (const definition of manifest.contributes?.registrySources ?? []) {
      if (!('packageContent' in definition)) continue;
      pluginSources.push(createPluginRegistrySourceDescriptorV1({
        pluginId: manifest.id, pluginVersion: manifest.version, occurrenceId: 'website-export', definition, suppliers: [],
      }));
    }
    for (const provider of manifest.contributes?.providers ?? []) {
      const contributionKey = buildQualifiedPluginContributionKey(createPluginContributionIdentity({
        pluginId: manifest.id, localId: provider.id,
      }));
      local[0].rows.push({
        sourceId: local[0].id, kind: 'provider', itemId: provider.id, title: provider.name,
        description: provider.description ?? manifest.description, version: manifest.version,
        providerDetails: { kind: provider.kind },
        ref: { type: 'providerContribution', contributionKey },
      });
    }
    for (const recipe of manifest.contributes?.machineRecipes ?? []) {
      recipes.push({ pluginId: manifest.id, pluginVersion: manifest.version, definition: recipe });
    }
  }
  if (plugins.length) {
    const options = await resolveMachineSetupSoftwareOptions({
      deps: { machineRecipesRead: async () => ({ entries: recipes }) },
      ctx: {}, actionId: null, input: {}, softwareOnly: true,
    });
    if (!options.ok) throw new Error(options.errorCode);
    for (const { label, value, version, description, disabled } of options.result) {
      const recipe = recipes.find(entry => entry.pluginId === value.pluginId && entry.definition.id === value.recipeId)?.definition;
      local[1].rows.push({
        sourceId: local[1].id, kind: 'software', itemId: value.recipeId ?? value.tool, title: label,
        description, version, ref: { type: 'software', value }, disabled,
        softwareDetails: recipe ? {
          inputHints: normalizePluginActionInputHintsV2(recipe.inputHints, recipe.inputSchema),
        } : undefined,
      });
    }
    const bots = listBundledBotTemplates();
    if (bots.length) local.push({
      id: bots[0].source.registryItem.sourceId, title: 'Happier Bot templates', format: 'bundled',
      rows: bots.map(({ source, identity, content }) => ({
        sourceId: source.registryItem.sourceId, kind: 'bot', itemId: source.contributionId,
        title: identity.name, description: identity.description, version: source.registryItem.version,
        publisher: { name: 'Happier', verification: 'happier-reviewed' },
        ref: { type: 'botTemplate', source }, botDetails: content,
      })),
    });
  }
  return { pluginSources, roots, local };
}

function toListing(item, details = {}) {
  const { kind, sourceId, itemId, publisher, version, license, problem, flags,
    appMetadata, agentDistribution, vendorPlugin, pluginListing, pluginGit, themeMetadata, petMetadata,
    browserExtensionListing, installs, starterDeploy, providerDetails, softwareDetails, botDetails } = item;
  const title = typeof item.title === 'string' ? item.title : item.title.fallback;
  const description = typeof item.description === 'string' ? item.description : item.description?.fallback ?? '';
  const ref = item.ref ?? { type: 'registryItem', kind, sourceId, itemId };
  const slug = `item-${kind}-${digest(refKey(ref))}`;
  const links = Object.fromEntries(Object.entries(item.links ?? {})
    .filter(([, value]) => safeLink(value)));
  return {
    kind, sourceId, itemId, title, slug, publisher, version, license, flags, problem,
    category: appMetadata?.category ?? vendorPlugin?.categories?.[0] ?? 'General',
    description,
    updatedAt: item.updatedAt === undefined ? undefined : new Date(item.updatedAt).toISOString().slice(0, 10),
    links, ref, appMetadata, agentDistribution, vendorPlugin, pluginListing, themeMetadata, petMetadata,
    browserExtensionListing, installs, starterDeploy, providerDetails, softwareDetails, botDetails,
    ...details,
    installLocator: details.installLocator ?? pluginGit,
  };
}

function publicDetails(source, summary, payload) {
  switch (payload.kind) {
    case 'app': {
      const app = payload.state === 'ready' ? payload.app : null;
      const catalog = appListingCatalogFacts({ version: summary.version, appVersion: app?.data?.version,
        repository: summary.links?.repository, catalog: source });
      return { appDetails: {
        state: payload.state, catalogRef: payload.ref,
        ...(app ? {
          description: app.description,
          documentationUrl: safeLink(app.documentationUrl),
          releaseVersion: catalog.version ?? appListingImageTag(app.compose),
          services: app.compose.services,
          persistentVolumes: app.volumes.filter(volume => volume.persistent).length,
          generatedSecrets: app.generatedSecrets.length,
          domains: app.domains.map(({ service, containerPort, protocol }) => ({ service, containerPort, protocol })),
          minimumResources: app.minimumResources,
          firstRunSetup: Boolean(app.firstRunSetup),
        } : { diagnostics: payload.diagnostics }),
      } };
    }
    case 'mcpServer': {
      const model = buildMcpAddDetailModel(payload.server);
      return { mcpDetails: model.supported ? { ...model, fields: model.fields.map(field => {
        const { defaultValue, ...presentation } = field;
        return field.secret ? presentation : field;
      }) } : model };
    }
    case 'skill': {
      const { ref, files, skillMarkdown, notImported } = payload.skill;
      return { skillDetails: { ref, fileCount: files.length, trust: deriveSkillTrustV1(files),
        scripts: files.filter(file => file.unixMode === 0o755).length,
        ...(!summary.problem ? { cost: estimateSkillCostV1(skillMarkdown),
          outsideReferences: readSkillOutsideReferencesV1(skillMarkdown, files.map(file => file.path)),
        } : {}),
        notImported } };
    }
    case 'agent': {
      const { authors, licenseUrl, distributions } = payload.agent;
      const selected = selectAcpRegistryDistributionV1(distributions);
      return { agentDetails: { authors, licenseUrl: safeLink(licenseUrl), ...(!selected ? {} : selected.kind === 'archive'
        ? { archives: Object.fromEntries(Object.entries(selected.distribution).map(([key, asset]) =>
          [key, { url: safeLink(asset.archiveUrl), checksumPublished: Boolean(asset.sha256) }])) }
        : { package: selected.distribution.package, version: selected.distribution.version }) } };
    }
    case 'plugin':
      return 'listing' in payload ? { pluginContents: payload.listing.summary, installLocator: payload.listing.distribution } : {};
    case 'browserExtension':
      return { browserExtensionListing: payload.listing };
    default:
      return {};
  }
}

async function readListing(fetchSource, source, item, kind) {
  const pluginOrigin = item.kind === 'plugin' ? source.format === 'claude-marketplace'
    ? { kind: 'imported', sourceId: source.id }
    : { kind: 'happier', sourceId: source.id } : undefined;
  // These adapters already expose the whole public listing presentation at browse time.
  if (item.kind === 'pet' || source.format === 'chrome-web-store' || item.pluginGit || item.problem?.code === 'unsupported_entry'
    || item.problem?.code === 'removed_from_source') return toListing(item, { pluginOrigin });
  const result = await fetchSource({ op: 'read', kind, itemId: item.itemId, version: item.version });
  if (result.op !== 'read') return toListing(item, { pluginOrigin, detailStatus: result.status?.state ?? 'invalid_source' });
  const { summary, payload } = result.item;
  return toListing({ ...item, ...summary, kind: item.kind, sourceId: item.sourceId, itemId: item.itemId,
    title: item.title,
    // A digest pins template/extension content; keep the displayed browse version.
    version: item.kind === 'app' || item.kind === 'browserExtension' ? item.version : summary.version ?? item.version,
    links: { ...item.links, ...summary.links },
  }, { pluginOrigin, ...publicDetails(source, summary, payload) });
}

function catalogInstallability(source, listing) {
  if (listing.problem) return false;
  if (listing.detailStatus) return null;
  if (listing.pluginListing) return decideMarketplaceListingReviewV1({
    source: registryMarketplaceSourceV1(source), review: listing.pluginListing.review,
  }).installable;
  switch (listing.kind) {
    case 'app': return listing.appDetails?.state === 'ready' ? true : null;
    case 'browserExtension': return source.format === 'chrome-web-store' ? null : true;
    case 'mcpServer': return listing.mcpDetails?.supported ?? null;
    case 'plugin': return Boolean(listing.installLocator);
    case 'agent': return listing.agentDistribution?.kind === 'archive'
      ? Object.values(listing.agentDistribution.platforms).includes('supported') : Boolean(listing.agentDistribution);
    case 'theme': return listing.themeMetadata ? listing.themeMetadata.includes.length > 0 : null;
    default: return true;
  }
}

function isExcluded(source, item) {
  // Website editorial ruling in OWNER-FEEDBACK.md, Round 16.
  return source.format === 'acp-registry' && item.itemId === 'gemini';
}

async function readKind(fetchSource, source, kind, editorial) {
  const bound = bounds[source.format];
  let cursor = null;
  let fetchedAt = 0;
  let references = 0;
  let upstreamTotal;
  const items = new Map();
  const identities = new Map();
  const read = async args => {
    const result = await fetchSource({ op: 'list', kind, ...args });
    if (result.op !== 'list' || result.page.status.state !== 'ok') {
      throw new Error((result.op === 'list' ? result.page.status : result.status)?.state ?? 'invalid_source');
    }
    return result.page;
  };
  const seenCursors = new Set();
  do {
    const page = await read({ cursor });
    fetchedAt = Math.max(fetchedAt, page.status.fetchedAt);
    references = Math.max(references, page.discovery?.items.length ?? 0);
    upstreamTotal = page.total ?? upstreamTotal;
    for (const item of page.items) {
      identities.set(item.itemId, !item.problem);
      if (!bound || items.size < bound.max) items.set(item.itemId, item);
    }
    cursor = page.nextCursor;
    if (cursor !== null && seenCursors.has(cursor)) throw new Error('repeated_cursor');
    seenCursors.add(cursor);
  } while (cursor !== null && (!bound || source.format === 'mcp-registry' || items.size < bound.max));

  const coverage = bound ? 'bounded' : source.format === 'chrome-web-store' ? 'discovery' : 'enumerated';
  const complete = cursor === null && source.format !== 'skills-sh' && coverage !== 'discovery';
  const sourceReported = upstreamTotal !== undefined &&
    ['skills-sh', 'open-vsx', 'codex-pets', 'petdex', 'happier-npm'].includes(source.format);
  const upstreamTotalKind = sourceReported ? 'source-reported' : complete ? 'exact' : undefined;
  upstreamTotal = sourceReported ? upstreamTotal : complete ? identities.size : undefined;

  let selected = [...items.values()];
  if (bound) {
    const preferred = editorial.filter(ref => ref.type === 'registryItem' && ref.kind === kind && ref.sourceId === source.id);
    for (const ref of preferred) {
      if (items.has(ref.itemId)) continue;
      const query = source.format === 'skills-sh' ? ref.itemId.split('/').at(-1) : ref.itemId;
      const page = await read({ query });
      const match = page.items.find(item => item.itemId === ref.itemId);
      if (match) items.set(match.itemId, match);
    }
    const picked = new Set(preferred.map(ref => ref.itemId));
    selected = [...items.values()].sort((a, b) =>
      Number(picked.has(b.itemId)) - Number(picked.has(a.itemId))
      || (source.format === 'mcp-registry' ? (b.updatedAt ?? 0) - (a.updatedAt ?? 0) : 0)).slice(0, bound.max);
  }
  const resolved = [];
  // Resolve one output page together. Work is proportional to the selected slice,
  // and only the list traversal is needed to count off-site MCP entries.
  for (let offset = 0; offset < selected.length; offset += pageSize) {
    const batch = selected.slice(offset, offset + pageSize);
    resolved.push(...await Promise.all(batch.map(item => readListing(fetchSource, source, item, kind))));
  }
  const eligibility = resolved.map(listing => catalogInstallability(source, listing));
  const knownInstallable = eligibility.filter(value => value === true).length;
  const installableTotal = !complete ? undefined : source.format === 'mcp-registry'
    ? [...identities.values()].filter(Boolean).length
    : (source.format === 'happier-npm' || upstreamTotal === resolved.length) && !eligibility.includes(null)
      ? knownInstallable : undefined;
  return {
    rows: resolved.filter(item => !isExcluded(source, item)), fetchedAt, references, upstreamTotal,
    upstreamTotalKind, bound, coverage, knownInstallable,
    installableTotal,
  };
}

async function previousRows(output, index, sourceId) {
  if (!index?.sources[sourceId]?.lastGoodAt) return [];
  const details = [];
  for (const kind of Object.keys(index.sources[sourceId].kinds)) {
    for (let page = 1; page <= index.kinds[kind].pages; page++) {
      if (index.version === 1) {
        // The first chunked refresh can still be seeded by the previous artifact.
        const { items } = await readJson(join(output, 'pages', kind, `${page}.json`));
        const listings = await Promise.all(items.filter(item => item.sourceId === sourceId)
          .map(item => readJson(join(output, 'details', `${item.slug}.json`))));
        details.push(...listings);
      } else {
        const { items } = await readJson(join(output, 'details', kind, `${page}.json`));
        details.push(...Object.values(items).filter(item => item.sourceId === sourceId));
      }
    }
  }
  return details;
}

function rowFromListing(it, icon) {
  const { kind, sourceId, itemId, slug, title, publisher, category, flags, problem, pluginOrigin } = it;
  const preview = [...it.description];
  return { kind, sourceId, itemId, slug, title, publisher, category, flags, pluginOrigin,
    problem: problem?.code ? { code: problem.code } : undefined,
    description: preview.length > 180 ? preview.slice(0, 180).join('').trimEnd() + '…' : it.description, icon };
}

function localMark(title, files) {
  const initial = title.trim().slice(0, 1).toUpperCase();
  const letter = /^[A-Z0-9]$/.test(initial) ? initial : '?';
  const path = `icons/${letter === '?' ? 'other' : letter}.svg`;
  if (!files.has(path)) files.set(path, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#252933"/><text x="16" y="22" fill="#fff" font-family="system-ui,sans-serif" font-size="18" text-anchor="middle">${letter}</text></svg>`);
  return { src: `${assetBase}/${path}` };
}

function legacySlug({ kind, sourceId, itemId }) {
  const originalSources = {
    app: 'builtin:compose-catalog', agent: 'builtin:acp-registry', mcpServer: 'builtin:mcp-registry',
    skill: 'builtin:skills-sh', provider: 'builtin:providers', software: 'builtin:machine-recipes',
  };
  if (originalSources[kind] !== sourceId) return null;
  const oldId = kind === 'software' && itemId === 'google-chrome' ? 'chrome' : itemId;
  return `item-${kind === 'mcpServer' ? 'mcp' : kind}-${oldId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
}

function projectFiles({ listings, sources, discovery, tour, snapshotAt }) {
  const files = new Map();
  const json = (path, value) => files.set(path, JSON.stringify(value) + '\n');
  const byKind = new Map();
  const byReference = new Map();
  const legacy = {};
  for (const it of listings) {
    const icon = localMark(it.title, files);
    const row = rowFromListing(it, icon);
    byReference.set(refKey(it.ref), row);
    if (!byKind.has(it.kind)) byKind.set(it.kind, []);
    byKind.get(it.kind).push({ row, detail: { ...it, icon } });
    const alias = legacySlug(it);
    if (alias) legacy[alias] ??= it.slug;
  }
  json('legacy.json', legacy);
  const picked = new Map(discovery.items.flatMap(item => {
    const row = byReference.get(refKey(item.reference));
    return row ? [[item.id, { row, title: item.title, copy: item.description }]] : [];
  }));
  const featured = tour.flatMap(({ item, capability, href, reason }) =>
    picked.has(item) ? [{ slug: picked.get(item).row.slug, title: picked.get(item).title, capability, href, reason }] : []);
  const jobs = discovery.jobs.map(job => ({ ...job, groups: job.groups.map(group => ({
    ...group, items: group.items.flatMap(id => picked.has(id) ? [picked.get(id).row.slug] : []),
  })) }));
  const discoveryCopy = Object.fromEntries([...picked.values()].flatMap(({ row, copy }) => copy ? [[row.slug, copy]] : []));
  const firstRows = new Map([...picked.values()].map(({ row }) => [row.slug, row]));
  const kinds = {};
  for (const [kind, entries] of byKind) {
    const rows = entries.map(({ row }) => row);
    const pages = Math.ceil(rows.length / pageSize);
    // Each source's rows are contiguous within a kind (listings arrive source by source), so its run can be paged alone.
    const runs = [];
    rows.forEach((row, i) => {
      const last = runs.at(-1);
      if (last?.id === row.sourceId) last.count++;
      else runs.push({ id: row.sourceId, start: i, count: 1 });
    });
    kinds[kind] = { count: rows.length, pages, sources: runs };
    const locations = {};
    for (let page = 1; page <= pages; page++) {
      const batch = entries.slice((page - 1) * pageSize, page * pageSize);
      const items = Object.fromEntries(batch.map(({ detail }) => {
        locations[detail.slug] = page;
        return [detail.slug, detail];
      }));
      json(`pages/${kind}/${page}.json`, { items: batch.map(({ row }) => row), nextPage: page < pages ? page + 1 : null });
      json(`details/${kind}/${page}.json`, { items });
    }
    json(`locations/${kind}.json`, locations);
    json(`search/${kind}.json`, { items: rows });
    for (const row of rows.slice(0, previewSize)) firstRows.set(row.slug, row);
  }
  const shelf = [];
  const pools = [...byKind.values()];
  for (let i = 0; shelf.length < 66; i++) {
    const batch = pools.flatMap(entries => entries[i] ? [entries[i].row] : []);
    if (!batch.length) break;
    for (const { slug, kind, title, icon } of batch.slice(0, 66 - shelf.length)) shelf.push({ slug, kind, title, icon });
  }
  json('shelf.json', { total: listings.length, items: shelf });
  for (const source of Object.values(sources)) {
    for (const kind of Object.keys(source.kinds)) kinds[kind] ??= { count: 0, pages: 0, sources: [] };
  }
  for (const [kind, entry] of Object.entries(kinds)) {
    const counts = Object.values(sources).flatMap(source => source.kinds[kind] ? [source.kinds[kind]] : []);
    entry.knownInstallable = counts.reduce((sum, count) => sum + (count.knownInstallable ?? 0), 0);
    if (counts.every(count => count.installableTotal !== undefined)) {
      entry.installableTotal = counts.reduce((sum, count) => sum + count.installableTotal, 0);
    }
  }
  json('index.json', {
    version: 2, snapshotAt, total: listings.length, sources, kinds, pageSize,
    featured, jobs, discoveryCopy, items: [...firstRows.values()],
  });
  return files;
}

export async function exportStore({ output = outputDir, editorialFile = editorialPath, http = publicHttp(), sourceIds, onSource } = {}) {
  let previous;
  try { previous = await readJson(join(output, 'index.json')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  const { pluginSources, roots, local } = await declarationSources(sourceIds ? [] : await readDeclarations());
  const sources = listRegistrySourcesV1({
    record: { v: 2, sources: [], disabledSourceIds: [] }, pluginSources,
    communitySource: createHappierCommunitySourceV1(resolveBuildAccountServiceUrl()),
  }).filter(source => !sourceIds || sourceIds.includes(source.id));
  const host = createRegistryHostV1({
    host: 'node', http, readSources: async () => sources,
    packageContent: { read: async source => ({
      text: await readFile(join(roots.get(source.packageContent.pluginId), source.packageContent.path), 'utf8'),
      fetchedAt: Date.now(),
    }) },
  });
  const editorialSource = (await readJson(editorialFile)).discovery;
  const discovery = projectDiscovery(editorialSource);
  const tour = projectFeaturedTour(editorialSource);
  const editorial = discovery.items.map(item => item.reference);
  const manifest = {};
  const listings = new Map();
  const report = result => {
    onSource?.(result.sourceId, result.entry);
    return result;
  };
  const results = await Promise.all(sources.map(source => host.withSource(source.id, async (_descriptor, fetchSource) => {
    const base = { title: source.title, url: safeLink(source.url), format: source.format,
      origin: source.origin.kind };
    try {
      const kinds = await Promise.all(source.kinds.map(kind => readKind(fetchSource, source, kind, editorial)));
      const entry = { ...base, error: null, lastGoodAt: new Date(Math.max(...kinds.map(result => result.fetchedAt))).toISOString(),
        references: Math.max(...kinds.map(result => result.references)),
        kinds: Object.fromEntries(source.kinds.map((kind, i) => {
          const { rows, references, fetchedAt, ...coverage } = kinds[i];
          return [kind, { count: rows.length, ...coverage }];
        })) };
      return { sourceId: source.id, entry, rows: kinds.flatMap(kind => kind.rows) };
    } catch (error) {
      const old = previous?.sources[source.id];
      const entry = { ...base, lastGoodAt: old?.lastGoodAt ?? null, references: old?.references ?? 0,
        kinds: old?.kinds ?? Object.fromEntries(source.kinds.map(kind => [kind, { count: 0, bound: bounds[source.format] }])),
        error: error.message };
      return { sourceId: source.id, entry, rows: await previousRows(output, previous, source.id) };
    }
  }).then(report)));
  const snapshotAt = new Date().toISOString().slice(0, 10);
  for (const source of local) {
    const rows = source.rows.map(item => toListing(item));
    const kind = rows[0]?.kind;
    if (!kind) continue;
    const installableTotal = source.rows.filter(row => !row.disabled).length;
    results.push(report({ sourceId: source.id, rows, entry: { title: source.title, format: source.format, origin: 'built_in',
      kinds: { [kind]: { count: rows.length, coverage: 'enumerated', upstreamTotal: rows.length, upstreamTotalKind: 'exact',
        knownInstallable: installableTotal, installableTotal } }, error: null, lastGoodAt: new Date().toISOString() } }));
  }
  for (const { sourceId, entry, rows } of results) {
    manifest[sourceId] = entry;
    for (const row of rows) listings.set(row.slug, row);
  }
  const files = projectFiles({ listings: [...listings.values()], sources: manifest, discovery, tour, snapshotAt });
  await mkdir(output, { recursive: true });
  syncGeneratedDirectorySync(output, files);
  return { files, manifest };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { files } = await exportStore({
    ...(process.argv[2] ? { output: resolve(process.argv[2]) } : {}),
    onSource: (id, source) => console.log(id, JSON.stringify(source)),
  });
  const bytes = contents => Buffer.byteLength(contents);
  console.log('Store files:', files.size, 'total bytes:', [...files.values()].reduce((sum, file) => sum + bytes(file), 0));
  for (const path of ['index.json', 'shelf.json']) {
    const file = files.get(path);
    console.log(path, bytes(file), 'bytes raw,', gzipSync(file).length, 'gzip');
  }
}
