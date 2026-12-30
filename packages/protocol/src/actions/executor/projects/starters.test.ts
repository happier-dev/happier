import { ApprovalRequestSchema, type ApprovalRequest } from '../../../approvals/approvalRequestV1.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '../../actionExecutor.js';
import { getActionSpec } from '../../actionSpecs.js';
import { listHappierStarterCatalogV1, readHappierStarterCatalogItemV1, parseStarterCatalogV1 } from '../../../registries/formats/happierStarterCatalog.js';
import { ScmWorkingSnapshotSchema } from '../../../scm/workingSnapshot.js';
import { createScmCapabilities } from '../../../scm/capabilities.js';
import { SCM_OPERATION_ERROR_CODES } from '../../../scm/operationError.js';
import { createScmOperationUnknownOutcome } from '../../../scm/operationOutcome.js';
import { ProjectStarterCreateOutputV1Schema } from '../../../projects/starters/createV1.js';
import { createRegistryHostV1 } from '../../../registries/registryHostV1.js';
import type { RegistryRemoteSourceDescriptorV1 } from '../../../registries/registrySourcesV1.js';
import { RegistryStarterV1Schema } from '../../../registries/registryStarterV1.js';
import { renderDeployPlanBriefV1 } from '../../../deployments/suggestions/deploySuggestionsV1.js';
import { ActionsSettingsV1Schema } from '../../actionSettings.js';
import { bindPresentUserActionConfirmationV1 } from '../approvalReview.js';

const input = { serverId: 'home', machineId: 'machine', requestKey: 'starter-1', starterId: 'static-website',
  description: renderDeployPlanBriefV1('\nBuild a bakery website.\nKeep this first message unchanged.\n', {
    source: { kind: 'starter', starterId: 'static-website' }, targetId: 'own', title: 'Bakery website',
    why: 'A static site fits a few pages.', whatToBuild: 'A bakery website',
    stack: { framework: 'html', output: 'static' }, data: { kind: 'none' }, variables: [],
  }), destinationParentPath: '/projects', destinationDirectoryName: 'bakery',
  repository: { owner: 'alice', name: 'bakery' } };
const starter = RegistryStarterV1Schema.parse({ repository: 'https://github.com/mdn/beginner-html-site-styled', title: 'Static website', description: 'A small HTML and CSS website starter.', tags: ['website'], buildGoal: 'Build a website.' });
const starterSelector = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
  repository: { nameWithOwner: 'mdn/beginner-html-site-styled', cloneUrl: starter.repository, webUrl: starter.repository }, protocol: 'https' };
const resolvedStarterAddress = { success: true, kind: 'resolved', selector: starterSelector };
const catalog = parseStarterCatalogV1({ schemaVersion: 1, starters: [{ itemId: 'static-website', starter }] });
const registryActionExecute = ({ actionId }: { actionId: string }) => Promise.resolve(actionId === 'registries.items.list'
  ? { pages: [listHappierStarterCatalogV1({ sourceId: 'builtin:starters', catalog, fetchedAt: 1 })] }
  : { item: readHappierStarterCatalogItemV1({ sourceId: 'builtin:starters', catalog, fetchedAt: 1, itemId: 'static-website' }) });
const snapshot = ScmWorkingSnapshotSchema.parse({
  projectKey: 'machine:/projects/bakery', fetchedAt: 1,
  repo: { isRepo: true, rootPath: '/projects/bakery', backendId: 'git', mode: '.git' },
  capabilities: createScmCapabilities(),
  branch: { head: 'main', headOid: '6c7a360ddb4a0d75be06044bf8a914f260ff10c7', upstream: null, ahead: 0, behind: 0, detached: false },
  hasConflicts: false, entries: [],
  totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
});

function startFromUi(executor: ReturnType<typeof createActionExecutor>, request: unknown) {
  const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) } as const;
  return executor.execute('projects.starters.create', request,
    bindPresentUserActionConfirmationV1('projects.starters.create', request, context));
}

describe('starter creation public Action', () => {
  it('refuses a native checkout from ordinary starter attachment without handing off its guest path', async () => {
    const source = { id: 'source', revision: 1, name: 'bakery', repository: starterSelector,
      defaultRef: 'main', audience: [], createdByAccountId: 'alice', owner: { kind: 'account', accountId: 'alice' } };
    const executor = createActionExecutor({
      projectSourcesRead: async () => ({ ok: true, canManage: true, source }),
      projectsOpen: async () => ({ kind: 'opened', directory: '/projects/bakery', setup: 'notRequired',
        workspace: { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'native',
          managedId: 'guest', controller: { machineId: 'machine', installationId: 'installation' }, rootPath: '/guest/bakery' },
        facts: { projectKey: 'project' } }),
    });
    const result = await startFromUi(executor, { ...input, resume: {
      directory: '/projects/bakery', repositoryUrl: 'https://github.com/alice/bakery', repository: starterSelector, sourceId: 'source',
    } });
    expect(result).toEqual({ ok: true, result: expect.objectContaining({ kind: 'partial', phase: 'project', code: 'invalid_action_output' }) });
    expect(result).not.toHaveProperty('result.sessionHandoff');
  });

  it.each([{ parent: '/projects', expected: '/projects/bakery' },
    { parent: '/projects/my\\folder', expected: '/projects/my\\folder/bakery' },
    { parent: '/projects/myfolder\\', expected: '/projects/myfolder\\/bakery' },
    { parent: 'C:\\Users\\alice\\src\\', expected: 'C:\\Users\\alice\\src\\bakery' },
    { parent: '\\\\server\\share\\src', expected: '\\\\server\\share\\src\\bakery' }])(
    'preserves destination path shape and refuses unavailable filesystem access at $parent', async ({ parent, expected }) => {
      const executor = createActionExecutor({
        scmActionExecute: async () => ({ success: true, auth: { state: 'authenticated', profileKind: 'connected_account' },
          defaultRepositoryName: 'bakery', targets: [] }),
        filesystemActionExecute: async ({ actionId, input: request }) => {
          expect(actionId).toBe('daemon.filesystem.browseDirectory');
          expect(request).toMatchObject({ path: expected });
          return { ok: false, errorCode: 'EACCES', error: 'Permission denied' };
        },
      });
      const { starterId: _starterId, ...base } = input;
      expect(await startFromUi(executor, { ...base, source: { kind: 'scratch' }, destinationParentPath: parent }))
        .toMatchObject({ ok: true, result: { kind: 'failed', phase: 'checkout', code: 'EACCES' } });
    });
  it.each(['starter', 'scratch'] as const)('creates a %s source on the selected forge and hands off the accepted checkout', async kind => {
    const hostedRepository = { provider: { ...starterSelector.provider, id: 'happier.scm.forge.bitbucket/bitbucket', kind: 'bitbucket',
      displayName: 'Bitbucket', baseUrl: 'https://bitbucket.org' }, nameWithOwner: 'alice/bakery', visibility: 'private',
      webUrl: 'https://bitbucket.org/alice/bakery', cloneUrl: 'https://bitbucket.org/alice/bakery.git' };
    const effects: string[] = [];
    const executor = createActionExecutor({
      registryActionExecute,
      filesystemActionExecute: async ({ actionId }) => {
        effects.push(actionId);
        return actionId === 'daemon.filesystem.browseDirectory' ? { ok: false, error: 'Absent', errorCode: 'ENOENT' } : { success: true };
      },
      scmActionExecute: async ({ actionId, input: raw }) => {
        effects.push(actionId);
        const request = raw as { providerKind?: string; pushCurrentBranch?: boolean };
        if (actionId === 'scm.hostingRepository.resolveAddress') return resolvedStarterAddress;
        if (actionId === 'scm.hostingRepository.describePublishTargets') {
          expect(request.providerKind).toBe('bitbucket');
          return { success: true, auth: { state: 'authenticated', profileKind: 'connected_account' }, defaultRepositoryName: 'bakery', targets: [] };
        }
        if (actionId === 'scm.repository.init') return { success: true, alreadyInitialized: false,
          snapshot: { ...snapshot, branch: { ...snapshot.branch, headOid: undefined } } };
        if (actionId === 'scm.repository.clone') return { success: true, destinationPath: '/projects/bakery', cloneProtocol: 'https',
          cloneUrl: starter.repository, repository: { ...hostedRepository, provider: starterSelector.provider }, snapshot };
        expect(request.providerKind).toBe('bitbucket');
        expect(request.pushCurrentBranch).toBe(kind === 'starter');
        return { success: true, pushed: kind === 'starter', remote: { name: 'origin' }, repository: hostedRepository };
      },
      projectSourcesCreate: async value => ({ ok: true, canManage: true, source: { name: value.name,
        repository: value.repository, defaultRef: value.defaultRef, audience: value.audience, id: 'source', revision: 1,
        createdByAccountId: 'alice', owner: { kind: 'account', accountId: 'alice' } } }),
      projectsOpen: async () => ({ kind: 'opened', workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace',
        rootPath: '/projects/bakery' }, directory: '/projects/bakery', setup: 'notRequired', facts: { projectKey: 'project' } }),
    });
    const { starterId: _starterId, ...base } = input;
    const result = await startFromUi(executor, { ...base,
      source: kind === 'starter' ? { kind, starterId: input.starterId } : { kind },
      repository: { ...input.repository, providerKind: 'bitbucket' } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'created', repositoryUrl: hostedRepository.webUrl,
      sessionHandoff: { directory: '/projects/bakery',
        initialMessage: input.description } } });
    if (kind === 'scratch') {
      expect(effects).not.toContain('scm.repository.clone');
      expect(result).not.toHaveProperty('result.commit');
      expect(result).not.toHaveProperty('result.starterId');
      expect(result).not.toHaveProperty('result.sessionHandoff.starterBuildGoal');
    } else {
      expect(result).toMatchObject({ result: {
        starterId: input.starterId,
        commit: snapshot.branch.headOid,
        sessionHandoff: { starterBuildGoal: starter.buildGoal },
      } });
    }
  });
  it('selects the exact registry source when catalog starters share an item id', async () => {
    const reads: string[] = [];
    let listedSources: unknown;
    const executor = createActionExecutor({
      registryActionExecute: async ({ actionId, input: request }) => {
        const value = request as { sourceIds?: string[]; sourceId?: string };
        if (actionId === 'registries.items.list') {
          listedSources = value.sourceIds;
          return { pages: ['first', 'chosen'].map(sourceId => listHappierStarterCatalogV1({ sourceId, catalog, fetchedAt: 1 })) };
        }
        reads.push(value.sourceId ?? '');
        return { item: readHappierStarterCatalogItemV1({ sourceId: value.sourceId!, catalog, fetchedAt: 1, itemId: 'static-website' }) };
      },
      scmActionExecute: async ({ actionId }) => actionId === 'scm.hostingRepository.resolveAddress'
        ? resolvedStarterAddress : { success: true, auth: { state: 'authentication_required', profileKind: 'no_auth' }, defaultRepositoryName: 'bakery', targets: [] },
    });
    const result = await startFromUi(executor, { ...input, starterSourceId: 'chosen' });
    expect(result).toMatchObject({ ok: true, result: { kind: 'failed', code: 'scm_account_required' } });
    expect(listedSources).toEqual(['chosen']);
    expect(reads).toEqual(['chosen']);
  });
  it('refuses ambiguous starter IDs in one catalog before resolving a repository for cloning', async () => {
    const source: RegistryRemoteSourceDescriptorV1 = { id: 'starters', title: 'Starters', format: 'happier-catalog',
      kinds: ['starter'], url: 'https://catalog.test/starters.json', enabled: true, addedAt: 0,
      origin: { kind: 'user' }, removable: true };
    const catalogBody = { schemaVersion: 1, starters: [
      { itemId: input.starterId, starter },
      { itemId: input.starterId, starter: { ...starter, repository: 'https://github.com/happier/next-starter' } },
    ] };
    const forbidden = async (): Promise<never> => { throw new Error('Unexpected non-catalog fetch'); };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source],
      http: { getText: forbidden, getBytes: forbidden, getJson: async () => ({ ok: true, fetchedAt: 1, value: catalogBody }) },
    });
    const checkoutEffects: string[] = [];
    const executor = createActionExecutor({
      registryActionExecute: ({ actionId, input: value }) => registry.execute(actionId, value),
      scmActionExecute: async ({ actionId }) => {
        if (actionId === 'scm.hostingRepository.describePublishTargets') return {
          success: true, auth: { state: 'authentication_required', profileKind: 'no_auth' },
          defaultRepositoryName: 'bakery', targets: [],
        };
        checkoutEffects.push(actionId);
        return resolvedStarterAddress;
      },
    });
    expect(await startFromUi(executor, { ...input, starterSourceId: source.id }))
      .toMatchObject({ ok: true, result: { kind: 'failed', phase: 'starter', code: 'starter_unavailable' } });
    expect(checkoutEffects).toEqual([]);
  });

  it('uses the reviewed Starter version after the registry makes a different version current', async () => {
    const sourceId = 'starters';
    const itemId = input.starterId;
    const catalogUrl = 'https://catalog.test/v1/community-index/catalog.json';
    const source: RegistryRemoteSourceDescriptorV1 = { id: sourceId, title: 'Starters', format: 'happier-catalog',
      kinds: ['starter'], url: catalogUrl, enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true };
    const item = (version: string, repository: string) => {
      const versionCatalog = parseStarterCatalogV1({ schemaVersion: 1, starters: [{ itemId, starter: { ...starter, repository } }] });
      const value = readHappierStarterCatalogItemV1({ sourceId, catalog: versionCatalog, fetchedAt: 1, itemId });
      if (value.payload.kind !== 'starter') throw new Error('Expected a Starter payload');
      return { ...value, summary: { ...value.summary, version },
        payload: { ...value.payload, ref: { kind: 'version' as const, version } } };
    };
    const a = item('1.0.0', starter.repository);
    const b = item('2.0.0', 'https://github.com/happier/next-starter');
    let current = a;
    let aAvailable = true;
    const forbidden = async (): Promise<never> => { throw new Error('Unexpected non-catalog fetch'); };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source],
      http: { getText: forbidden, getBytes: forbidden, getJson: async url => {
        if (url === catalogUrl) return { ok: true, fetchedAt: 1,
          value: { v: 1, kind: 'happier-catalog', items: [{ summary: current.summary }] } };
        if (url.endsWith('/versions/1.0.0')) return aAvailable ? { ok: true, fetchedAt: 1, value: a } : { ok: false, status: { state: 'not_found' } };
        if (url.endsWith('/versions/2.0.0')) return { ok: true, fetchedAt: 1, value: b };
        throw new Error(`Unexpected catalog read ${url}`);
      } },
    });
    const selection = { kind: 'starter', sourceId, itemId, version: a.summary.version } as const;
    const reviewed = await registry.fetchRequest({ op: 'read', ...selection });
    expect(reviewed).toMatchObject({ op: 'read', item: a });
    if (reviewed.op !== 'read') throw new Error('Expected to review a Starter');
    current = b;
    const repositories: unknown[] = [];
    const executor = createActionExecutor({
      registryActionExecute: ({ actionId, input: value }) => registry.execute(actionId, value),
      scmActionExecute: async ({ actionId, input: value }) => {
        if (actionId === 'scm.hostingRepository.resolveAddress') {
          repositories.push(value);
          return resolvedStarterAddress;
        }
        // Stop at the next owner boundary. This test exercises which upstream address was resolved.
        return { success: true, auth: { state: 'authentication_required', profileKind: 'no_auth' },
          defaultRepositoryName: 'bakery', targets: [] };
      },
    });
    const { starterId, ...base } = input;
    const unpinned = { kind: 'starter', starterId, sourceId } as const;
    const pinned = { ...unpinned, version: reviewed.item.summary.version };
    const accountRequired = { ok: true, result: { kind: 'failed', phase: 'account', code: 'scm_account_required' } };
    expect(await startFromUi(executor, { ...base, source: unpinned })).toMatchObject(accountRequired);
    expect(await startFromUi(executor, { ...base, source: pinned })).toMatchObject(accountRequired);
    aAvailable = false;
    expect(await startFromUi(executor, { ...base, source: pinned })).toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(repositories).toEqual([{ address: 'https://github.com/happier/next-starter' }, { address: starter.repository }]);
  });

  it('admits the reviewed operands and defaults to a private repository', () => {
    const spec = getActionSpec('projects.starters.create');
    expect(spec.inputSchema.parse(input)).toMatchObject({ repository: { visibility: 'private' } });
    expect(spec.inputSchema.safeParse({ ...input, commit: 'moving-main' }).success).toBe(false);
    expect(spec.approvalPolicy?.uiConfirmation).toBe('direct');
  });
  it('refuses an unknown starter before any host effects', async () => {
    const result = await startFromUi(createActionExecutor({ registryActionExecute: () => Promise.resolve({ pages: [] }) }),
      { ...input, starterId: 'missing' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'failed', code: 'starter_unavailable' } });
  });
});

// These ports cross into the target daemon and Home HTTP service. The Action
// normalization, admission, child execution and result projection remain real.
// Actual non-repository discovery and starter-to-clone composition are covered by
// CLI scmRpc.hostingRepositoryPublish.integration.test.ts using the real owner.
it.each([{ surface: 'ui', sourceFailure: false, publishFailure: false }, { surface: 'cli', sourceFailure: false, publishFailure: false },
  { surface: 'ui', sourceFailure: true, publishFailure: false }, { surface: 'ui', sourceFailure: false, publishFailure: true }] as const)(
  'preserves reviewed effects on $surface (Source refusal: $sourceFailure, publish refusal: $publishFailure)', async ({ surface, sourceFailure, publishFailure }) => {
  let request: ApprovalRequest | null = null;
  const approvalActions: string[] = [];
  const calls: { actionId: string; input: unknown; context?: unknown }[] = [];
  // Publication returns its pre-push hosted summary. Default-branch metadata
  // may be absent; the SCM clone and push owners establish the current branch.
  const hostedRepository = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    nameWithOwner: 'alice/bakery', visibility: 'private', webUrl: 'https://github.com/alice/bakery', cloneUrl: 'https://github.com/alice/bakery.git' };
  const executor = createActionExecutor({
    registryActionExecute,
    approvalsCreate: async ({ request: value }) => {
      request = ApprovalRequestSchema.parse(value);
      approvalActions.push(request.actionId);
      return { artifactId: 'approval' };
    },
    approvalsGet: async () => request,
    approvalsUpdate: async ({ request: value }) => { request = ApprovalRequestSchema.parse(value); return { ok: true }; },
    isApprovalExecutionOriginCurrent: async () => true,
    scmActionExecute: async args => {
      calls.push({ actionId: args.actionId, input: args.input, context: args.context });
      if (args.actionId === 'scm.hostingRepository.resolveAddress') return resolvedStarterAddress;
      if (args.actionId === 'scm.hostingRepository.describePublishTargets') return { success: true,
        auth: { state: 'authenticated', profileKind: 'connected_account' }, defaultRepositoryName: 'projects', targets: [] };
      if (args.actionId === 'scm.repository.clone') return { success: true, destinationPath: '/projects/bakery',
        cloneProtocol: 'https', cloneUrl: 'https://github.com/mdn/beginner-html-site-styled.git', repository: {
          provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          nameWithOwner: 'mdn/beginner-html-site-styled', webUrl: 'https://github.com/mdn/beginner-html-site-styled', visibility: 'public' }, snapshot };
      return publishFailure ? { success: false, errorCode: 'COMMAND_FAILED', error: 'Push failed', repository: hostedRepository }
        : { success: true, pushed: true, remote: { name: 'origin' }, repository: hostedRepository };
    },
    projectSourcesCreate: async value => { calls.push({ actionId: 'projects.sources.create', input: value });
      return sourceFailure ? { ok: false, error: 'source_conflict' } : ({ ok: true, canManage: true, source: { name: value.name, repository: value.repository, defaultRef: value.defaultRef, id: 'source', revision: 1,
      audience: [], createdByAccountId: 'alice', owner: { kind: 'account', accountId: 'alice' } } }); },
    projectsOpen: async value => { calls.push({ actionId: 'projects.open', input: value }); return ({ kind: 'opened', workspace: { serverId: 'home', machineId: 'machine',
      workspaceId: 'workspace', rootPath: '/projects/bakery' }, directory: '/projects/bakery', setup: 'notRequired', facts: { projectKey: 'project' } }); },
  });
  const context = { surface, authority: 'present_user', actionCaller: { kind: 'host' },
    serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'alice', actionRequestId: 'starter-1',
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'scm.hostingRepository.describePublishTargets': { approvalRequiredSurfaces: ['ui', 'cli'] },
      'scm.hostingRepository.publish': { approvalRequiredSurfaces: ['ui', 'cli'] },
    } }) } as const;
  const result = await executor.execute('projects.starters.create', input, surface === 'ui'
    ? bindPresentUserActionConfirmationV1('projects.starters.create', input, context) : context);
  if (surface === 'cli') {
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(calls).toEqual([]);
    const decision = await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, context);
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
    expect(approvalActions).toEqual(['projects.starters.create']);
    expect(request).toMatchObject({ status: 'executed', execution: { ok: true, result: {
      kind: 'created', projectId: 'project', sourceId: 'source',
      sessionHandoff: { initialMessage: input.description, starterBuildGoal: starter.buildGoal },
    } } });
  } else if (publishFailure) {
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'partial', phase: 'publish',
      code: 'COMMAND_FAILED', repositoryUrl: 'https://github.com/alice/bakery', directory: '/projects/bakery',
      resume: { directory: '/projects/bakery', repositoryUrl: 'https://github.com/alice/bakery', publishPending: true, commit: snapshot.branch.headOid } } });
    expect(calls.filter(call => call.actionId === 'projects.open')).toHaveLength(0);
    // Retrying with the emitted continuation skips checkout/clone and reuses the SCM publish owner.
    const retryCalls: typeof calls = [];
    const retryExecutor = createActionExecutor({
      registryActionExecute,
      scmActionExecute: async ({ actionId, input: value, context: callContext }) => {
        retryCalls.push({ actionId, input: value, context: callContext });
        if (actionId === 'scm.repository.clone') throw new Error('must not repeat clone on publish retry');
        if (actionId === 'scm.hostingRepository.publish') {
          return { success: true, pushed: true, remote: { name: 'origin' }, repository: hostedRepository };
        }
        throw new Error(`unexpected retry scm action ${actionId}`);
      },
      projectSourcesCreate: async value => {
        retryCalls.push({ actionId: 'projects.sources.create', input: value });
        return { ok: true, canManage: true, source: { name: value.name, repository: value.repository, defaultRef: value.defaultRef, id: 'source', revision: 1,
          audience: [], createdByAccountId: 'alice', owner: { kind: 'account', accountId: 'alice' } } };
      },
      projectsOpen: async value => {
        retryCalls.push({ actionId: 'projects.open', input: value });
        return { kind: 'opened', workspace: { serverId: 'home', machineId: 'machine',
          workspaceId: 'workspace', rootPath: '/projects/bakery' }, directory: '/projects/bakery', setup: 'notRequired', facts: { projectKey: 'project' } };
      },
    });
    const retryInput = { ...input, resume: (result as { ok: true; result: { resume: typeof input.resume } }).result.resume };
    const retried = await retryExecutor.execute('projects.starters.create', retryInput,
      bindPresentUserActionConfirmationV1('projects.starters.create', retryInput, context));
    expect(retried, JSON.stringify(retried)).toMatchObject({ ok: true, result: {
      kind: 'created', projectId: 'project', sourceId: 'source', commit: snapshot.branch.headOid,
      repositoryUrl: 'https://github.com/alice/bakery',
      sessionHandoff: { initialMessage: input.description, starterBuildGoal: starter.buildGoal },
    } });
    expect(retryCalls.map(call => call.actionId)).toEqual([
      'scm.hostingRepository.publish', 'projects.sources.create', 'projects.open',
    ]);
    expect(retryCalls[0]?.input).toMatchObject({ cwd: '/projects/bakery', pushCurrentBranch: true, remoteConflictStrategy: 'set-url' });
  } else if (sourceFailure) {
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'partial', phase: 'source',
      code: 'source_conflict', repositoryUrl: 'https://github.com/alice/bakery', directory: '/projects/bakery' } });
    expect(calls.filter(call => call.actionId === 'scm.hostingRepository.publish')).toHaveLength(1);
    expect(calls.filter(call => call.actionId === 'projects.open')).toHaveLength(0);
  } else {
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'created', projectId: 'project', sourceId: 'source', commit: snapshot.branch.headOid,
      sessionHandoff: { directory: '/projects/bakery',
        initialMessage: input.description } } });
    expect(approvalActions).toEqual([]);
    // F6: one creation publishes one repository and one Source, then hands off;
    // validation and Production are later effects, never part of create.
    expect(calls.filter(call => call.actionId === 'scm.hostingRepository.publish')).toHaveLength(1);
    expect(calls.filter(call => call.actionId === 'projects.sources.create')).toHaveLength(1);
    const opens = calls.filter(call => call.actionId === 'projects.open');
    expect(opens).toHaveLength(1);
    expect(opens[0]?.input).toMatchObject({ source: { kind: 'source', id: 'source', checkoutPath: '/projects/bakery' },
      materialization: { kind: 'attach' } });
    expect(calls.slice(0, 2).map(call => call.actionId)).toEqual([
      'scm.hostingRepository.describePublishTargets', 'scm.hostingRepository.resolveAddress',
    ]);
    expect(calls.some(call => call.actionId.startsWith('deployments.'))).toBe(false);
  }
  expect(calls.find(call => call.actionId === 'scm.repository.clone')?.input).toMatchObject({ ...starterSelector, initialCheckout: { branch: 'main', revision: 'latest-stable' } });
  expect(calls.find(call => call.actionId === 'scm.repository.clone')?.context).toMatchObject({
    externalActionTarget: { kind: 'machine', machineId: input.machineId } });
  expect(calls.find(call => call.actionId === 'scm.hostingRepository.publish')?.input).toMatchObject({
    owner: 'alice', repositoryName: 'bakery', visibility: 'private', pushCurrentBranch: true, remoteConflictStrategy: 'set-url' });
});

it('refuses disconnected SCM before workspace or repository mutation with the existing connect recovery', async () => {
  const executor = createActionExecutor({
    registryActionExecute,
    scmActionExecute: async ({ actionId }) => actionId === 'scm.hostingRepository.resolveAddress' ? resolvedStarterAddress : ({ success: true, auth: { state: 'authentication_required', profileKind: 'no_auth',
      remediation: { kind: 'auth_required', action: 'connect_github' } }, defaultRepositoryName: 'bakery', targets: [] }),
    projectsOpen: async () => { throw new Error('must not mutate a workspace'); },
  });
  expect(await startFromUi(executor, input)).toMatchObject({ ok: true, result: {
      kind: 'failed', phase: 'account', code: 'scm_account_required', remediation: { action: 'connect_github' },
    } });
});


it('preserves the unconfirmed clone destination without offering a publication continuation', async () => {
  const directory = '/projects/bakery';
  const executor = createActionExecutor({
    registryActionExecute,
    scmActionExecute: async ({ actionId }) => {
      if (actionId === 'scm.hostingRepository.resolveAddress') return resolvedStarterAddress;
      if (actionId === 'scm.hostingRepository.describePublishTargets') return { success: true,
        auth: { state: 'authenticated', profileKind: 'connected_account' }, defaultRepositoryName: 'bakery', targets: [] };
      if (actionId === 'scm.repository.clone') return {
        success: false,
        error: 'Could not read the checkout snapshot',
        errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
        outcome: createScmOperationUnknownOutcome({ kind: 'repository_status', cwd: directory }),
      };
      throw new Error('must not publish an unconfirmed checkout');
    },
  });
  expect(await startFromUi(executor, input)).toEqual({ ok: true, result: {
    kind: 'failed', phase: 'checkout', code: SCM_OPERATION_ERROR_CODES.COMMAND_OUTCOME_UNKNOWN, directory,
  } });
});

it('returns checkout_failed for an unparseable clone result before publication', async () => {
  const executor = createActionExecutor({
    registryActionExecute,
    scmActionExecute: async ({ actionId }) => {
      if (actionId === 'scm.hostingRepository.resolveAddress') return resolvedStarterAddress;
      if (actionId === 'scm.hostingRepository.describePublishTargets') return { success: true,
        auth: { state: 'authenticated', profileKind: 'connected_account' }, defaultRepositoryName: 'bakery', targets: [] };
      if (actionId === 'scm.repository.clone') return { success: true, destinationPath: '/projects/bakery' };
      throw new Error('must not publish an unvalidated checkout');
    },
  });
  expect(await startFromUi(executor, input)).toMatchObject({ ok: true,
      result: { kind: 'failed', phase: 'checkout', code: 'checkout_failed' } });
});

it('passes the whole repository address to SCM and refuses an unrecognized subdirectory URL before effects', async () => {
  const address = starter.repository + '/tree/main/example';
  const unsupportedCatalog = parseStarterCatalogV1({ schemaVersion: 1, starters: [{ itemId: 'static-website', starter: { ...starter, repository: address } }] });
  const executor = createActionExecutor({
    registryActionExecute: async ({ actionId }) => actionId === 'registries.items.list'
      ? { pages: [listHappierStarterCatalogV1({ sourceId: 'builtin:starters', catalog: unsupportedCatalog, fetchedAt: 1 })] }
      : { item: readHappierStarterCatalogItemV1({ sourceId: 'builtin:starters', catalog: unsupportedCatalog, fetchedAt: 1, itemId: 'static-website' }) },
    scmActionExecute: async args => {
      expect(args.actionId).toBe('scm.hostingRepository.resolveAddress');
      expect(args.input).toEqual({ address });
      return { success: true, kind: 'unknown' };
    },
  });
  expect(await startFromUi(executor, input)).toMatchObject({ ok: true,
      result: { kind: 'failed', phase: 'starter', code: 'starter_unavailable' } });
});


it.each(['source', 'project'] as const)('resumes the exact created repository and Source after %s refusal without repeating completed effects', async failingPhase => {
  const hostedRepository = { provider: starterSelector.provider, nameWithOwner: 'alice/bakery', visibility: 'private',
    webUrl: 'https://github.com/alice/bakery', cloneUrl: 'https://github.com/alice/bakery.git' };
  const source = { id: 'source-created-before-retry', revision: 1, name: 'bakery', repository: { provider: hostedRepository.provider,
    repository: { nameWithOwner: hostedRepository.nameWithOwner, webUrl: hostedRepository.webUrl, cloneUrl: hostedRepository.cloneUrl }, protocol: 'https' },
    defaultRef: 'main', audience: [], createdByAccountId: 'alice', owner: { kind: 'account', accountId: 'alice' } };
  let shouldFail = true;
  const scmCalls: string[] = [];
  const sourceWrites: unknown[] = [];
  const sourceReads: unknown[] = [];
  const opened: unknown[] = [];
  const executor = createActionExecutor({
    registryActionExecute,
    scmActionExecute: async ({ actionId }) => {
      scmCalls.push(actionId);
      if (actionId === 'scm.hostingRepository.resolveAddress') return resolvedStarterAddress;
      if (actionId === 'scm.hostingRepository.describePublishTargets') return { success: true,
        auth: { state: 'authenticated', profileKind: 'connected_account' }, defaultRepositoryName: 'bakery', targets: [] };
      if (actionId === 'scm.repository.clone') return { success: true, destinationPath: '/projects/bakery', cloneProtocol: 'https',
        cloneUrl: starter.repository, repository: { ...hostedRepository, nameWithOwner: 'mdn/beginner-html-site-styled' }, snapshot };
      return { success: true, pushed: true, remote: { name: 'origin' }, repository: hostedRepository };
    },
    projectSourcesCreate: async value => { sourceWrites.push(value); return failingPhase === 'source' && shouldFail
      ? { ok: false, error: 'source_conflict' } : { ok: true, canManage: true, source }; },
    projectSourcesRead: async value => { sourceReads.push(value); return { ok: true, canManage: true, source }; },
    projectsOpen: async value => {
      opened.push(value);
      if (failingPhase === 'project' && shouldFail) return { kind: 'refused', code: 'workspace_unavailable' };
      return { kind: 'opened', workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/projects/bakery' },
        directory: '/projects/bakery', setup: 'notRequired', facts: { projectKey: 'project' } };
    },
  });
  const first = await startFromUi(executor, input);
  expect(first).toMatchObject({ ok: true, result: { kind: 'partial', phase: failingPhase, resume: {
    directory: '/projects/bakery', commit: snapshot.branch.headOid, repositoryUrl: hostedRepository.webUrl,
    repository: { repository: { nameWithOwner: 'alice/bakery' } },
    ...(failingPhase === 'project' ? { sourceId: source.id } : {}),
  } } });
  if (!first.ok) throw new Error('expected partial result');
  const partial = ProjectStarterCreateOutputV1Schema.parse(first.result);
  if (partial.kind !== 'partial') throw new Error('expected partial result');
  const effectsBeforeRetry = [...scmCalls];
  shouldFail = false;
  const retried = await startFromUi(executor, { ...input, resume: partial.resume });
  expect(retried).toMatchObject({ ok: true, result: { kind: 'created', projectId: 'project', sourceId: source.id,
    repositoryUrl: hostedRepository.webUrl, commit: snapshot.branch.headOid,
    sessionHandoff: { initialMessage: input.description } } });
  expect(scmCalls).toEqual(effectsBeforeRetry);
  expect(sourceWrites).toHaveLength(failingPhase === 'source' ? 2 : 1);
  expect(sourceReads).toEqual(failingPhase === 'project' ? [{ serverId: 'home', sourceId: source.id }] : []);
  expect(sourceWrites.at(-1)).toMatchObject({ requestKey: input.requestKey, repository: { repository: { nameWithOwner: 'alice/bakery' } } });
  expect(opened.at(-1)).toMatchObject({ source: { kind: 'source', id: source.id, selector: { repository: { nameWithOwner: 'alice/bakery' } } } });
});

it.each(['starter', 'scratch'] as const)('refuses a first %s Create whose repository name is taken, without a continuation that would adopt it', async kind => {
  const publications: unknown[] = [];
  const executor = createActionExecutor({
    registryActionExecute,
    filesystemActionExecute: async ({ actionId }) => actionId === 'daemon.filesystem.browseDirectory'
      ? { ok: false, error: 'Absent', errorCode: 'ENOENT' } : { success: true },
    scmActionExecute: async ({ actionId, input: value }) => {
      if (actionId === 'scm.hostingRepository.resolveAddress') return resolvedStarterAddress;
      if (actionId === 'scm.hostingRepository.describePublishTargets') return { success: true,
        auth: { state: 'authenticated', profileKind: 'connected_account' }, defaultRepositoryName: 'bakery', targets: [] };
      if (actionId === 'scm.repository.init') return { success: true, alreadyInitialized: false };
      if (actionId === 'scm.repository.clone') return { success: true, destinationPath: '/projects/bakery', cloneProtocol: 'https',
        cloneUrl: starter.repository, repository: { provider: starterSelector.provider, nameWithOwner: 'mdn/beginner-html-site-styled',
          visibility: 'public', webUrl: starter.repository, cloneUrl: starter.repository }, snapshot };
      expect(actionId).toBe('scm.hostingRepository.publish');
      publications.push(value);
      return { success: false, errorCode: 'REMOTE_ALREADY_EXISTS', error: 'A repository with this name already exists.' };
    },
    projectSourcesCreate: async () => { throw new Error('must not register the existing repository'); },
    projectsOpen: async () => { throw new Error('must not open the existing repository'); },
  });
  const { starterId: _starterId, ...rest } = input;
  const refused = await startFromUi(executor, kind === 'scratch' ? { ...rest, source: { kind: 'scratch' } } : input);
  expect(publications).toEqual([expect.objectContaining({ repositoryName: 'bakery', requireNewRepository: true })]);
  expect(refused).toMatchObject({ ok: true, result: { phase: 'publish', code: 'REMOTE_ALREADY_EXISTS' } });
  if (!refused.ok) throw new Error('Expected refusal');
  expect(refused.result).not.toHaveProperty('resume');
  // A continued Create may meet the repository its own interrupted attempt created.
  await startFromUi(executor, { ...input, resume: { directory: '/projects/bakery', publishPending: true } });
  expect(publications[1]).not.toHaveProperty('requireNewRepository');
});

it.each(['REMOTE_REJECTED', 'COMMAND_OUTCOME_UNKNOWN'] as const)('continues the checkout after publication reports %s', async code => {
  const repository = { provider: starterSelector.provider, nameWithOwner: 'alice/bakery', visibility: 'private',
    webUrl: 'https://github.com/alice/bakery', cloneUrl: 'https://github.com/alice/bakery.git' };
  let checkouts = 0;
  let publications = 0;
  let sourceWrites = 0;
  const executor = createActionExecutor({
    registryActionExecute,
    scmActionExecute: async ({ actionId }) => {
      if (actionId === 'scm.hostingRepository.resolveAddress') return resolvedStarterAddress;
      if (actionId === 'scm.hostingRepository.describePublishTargets') return { success: true,
        auth: { state: 'authenticated', profileKind: 'connected_account' }, defaultRepositoryName: 'bakery', targets: [] };
      if (actionId === 'scm.repository.clone') {
        if (++checkouts > 1) return { success: false, errorCode: 'INVALID_PATH' };
        return { success: true, destinationPath: '/projects/bakery', cloneProtocol: 'https',
          cloneUrl: starter.repository, repository: { ...repository, nameWithOwner: 'mdn/beginner-html-site-styled' }, snapshot };
      }
      expect(actionId).toBe('scm.hostingRepository.publish');
      if (++publications === 1) return { success: false, errorCode: code, error: 'Could not publish the repository' };
      return { success: true, pushed: true, remote: { name: 'origin' }, repository };
    },
    projectSourcesCreate: async value => {
      sourceWrites++;
      return { ok: true, canManage: true, source: { id: 'source', revision: 1, name: value.name,
        repository: value.repository, defaultRef: 'main', audience: [],
        createdByAccountId: 'alice', owner: { kind: 'account', accountId: 'alice' } } };
    },
    projectsOpen: async value => {
      expect(value.source).toMatchObject({ kind: 'source', id: 'source', checkoutPath: '/projects/bakery' });
      return { kind: 'opened', workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace',
        rootPath: '/projects/bakery' }, directory: '/projects/bakery', setup: 'notRequired', facts: { projectKey: 'project' } };
    },
  });
  const first = await startFromUi(executor, input);
  expect(first).toMatchObject({ ok: true, result: { kind: 'partial', phase: 'publish', code } });
  if (!first.ok) throw new Error('Expected partial result');
  const partial = ProjectStarterCreateOutputV1Schema.parse(first.result);
  if (partial.kind !== 'partial') throw new Error('Expected partial result');
  const retry = await startFromUi(executor, { ...input, resume: partial.resume });
  expect(retry).toMatchObject({ ok: true, result: { kind: 'created', sourceId: 'source', repositoryUrl: repository.webUrl,
    sessionHandoff: { directory: '/projects/bakery', initialMessage: input.description, starterBuildGoal: starter.buildGoal } } });
  expect({ checkouts, publications, sourceWrites }).toEqual({ checkouts: 1, publications: 2, sourceWrites: 1 });
});
