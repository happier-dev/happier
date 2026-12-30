import { ScmHostingRepositoryResolveAddressResponseV1Schema, ScmRepositoryCloneInputSchema, ScmRepositoryCloneOutputSchema } from '../../../scm/repositoryClone.js';
import { SCM_OPERATION_ERROR_CODES } from '../../../scm/operationError.js';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '../../../registries/registryActionsV1.js';
import { projectStarterDestinationPathV1, type ProjectStarterCreateInputV1, type ProjectStarterCreateOutputV1 } from '../../../projects/starters/createV1.js';
import { ScmHostingRepositoryDescribePublishTargetsResponseSchema, ScmHostingRepositoryPublishResponseSchema, ScmHostingRepositorySummarySchema, ScmRepositoryInitResponseSchema } from '../../../scm/repositoryProvisioning.js';
import { ProjectSourcesCreateOutputV1Schema, projectSourceRepositorySelectorFromHostingSummaryV1, type ProjectSourceRepositorySelectorV1 } from '../../../projects/sources/projectSourceV1.js';
import { OpenProjectResultV1Schema } from '../../../projects/openProjectV1.js';
import { isManagedWorkspaceRefV2 } from '../../../workspaces/workspaceRefV1.js';
import { DaemonFilesystemListDirectoryResponseSchema } from '../../../machines/fileBrowser.js';
import { FilesystemMutationOutputSchema } from '../../filesystemActionFamily.js';
import { PROJECT_STARTER_CHILD_ACTION_IDS_V1 as CHILD } from '../../specs/projectStartersActionIdsV1.js';
import type { ActionExecuteResult } from '../types.js';

/** Finite composition only; each child retains its existing transport and state owner. */
export async function createProjectFromStarter(input: ProjectStarterCreateInputV1,
  executeReviewed: (id: typeof CHILD[keyof typeof CHILD], input: unknown) => Promise<ActionExecuteResult>): Promise<ActionExecuteResult> {
  const scratch = input.source?.kind === 'scratch';
  const starterId = input.source?.kind === 'starter' ? input.source.starterId : input.starterId;
  const starterSourceId = input.source?.kind === 'starter' ? input.source.sourceId : input.starterSourceId;
  let phase: Extract<ProjectStarterCreateOutputV1, { kind: 'failed' | 'partial' }>['phase'] = 'starter';
  let resume = input.resume;
  let checkoutCreated = Boolean(resume);
  let directory = resume?.directory;
  let repositoryUrl = resume?.repositoryUrl;
  let sourceId = resume?.sourceId;
  const failed = (code: string, remediation?: Extract<ProjectStarterCreateOutputV1, { kind: 'failed' | 'partial' }>['remediation']): ActionExecuteResult => ({ ok: true, result: {
    kind: checkoutCreated ? 'partial' : 'failed', phase, code,
    ...(directory ? { directory } : {}), ...(repositoryUrl ? { repositoryUrl } : {}), ...(sourceId ? { sourceId } : {}), ...(resume ? { resume } : {}), ...(remediation ? { remediation } : {}),
  } satisfies ProjectStarterCreateOutputV1 });
  let resolvedCommit = resume?.commit;
  let starterBuildGoal = scratch ? undefined : resume?.starterBuildGoal;
  if (!resume) {
    const resolveStarter = async (): Promise<{
      selector: ProjectSourceRepositorySelectorV1;
      buildGoal: string;
    } | ActionExecuteResult | undefined> => {
      if (scratch) return undefined;
      let catalogSourceId = starterSourceId;
      let version = input.source?.kind === 'starter' ? input.source.version : undefined;
      if (!catalogSourceId || !version) {
        const listed = await executeReviewed(CHILD.listStarters, { kind: 'starter', query: starterId,
          ...(starterSourceId ? { sourceIds: [starterSourceId] } : {}) });
        if (!listed.ok) return listed;
        const pageResult = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(listed.result);
        const summary = pageResult.pages.flatMap(page => page.items).find(item => item.itemId === starterId
          && (!starterSourceId || item.sourceId === starterSourceId));
        if (!summary) return failed('starter_unavailable');
        catalogSourceId = summary.sourceId;
        version ??= summary.version;
      }
      const loaded = await executeReviewed(CHILD.readStarter, { kind: 'starter', sourceId: catalogSourceId, itemId: starterId,
        ...(version ? { version } : {}) });
      if (!loaded.ok) return loaded;
      const item = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(loaded.result).item;
      const starter = item.payload.kind === 'starter' ? item.payload.starter : null;
      if (!starter) return failed('starter_unavailable');
      const resolved = await executeReviewed(CHILD.resolveAddress, { address: starter.repository });
      if (!resolved.ok) return resolved;
      const address = ScmHostingRepositoryResolveAddressResponseV1Schema.parse(resolved.result);
      if (address.kind !== 'resolved' || address.selector.provider.kind !== 'github' || address.selector.provider.baseUrl !== 'https://github.com') return failed('starter_unavailable');
      return { selector: address.selector, buildGoal: starter.buildGoal };
    };
    const [starter, described] = await Promise.all([
      resolveStarter(),
      executeReviewed(CHILD.describePublishTargets, { cwd: input.destinationParentPath, providerKind: input.repository.providerKind,
        ...(input.repository.providerId ? { providerId: input.repository.providerId } : {}) }),
    ]);
    if (starter && 'ok' in starter) return starter;
    phase = 'account';
    if (!described.ok) return described;
    const targets = ScmHostingRepositoryDescribePublishTargetsResponseSchema.parse(described.result);
    if (!targets.success) return failed(targets.errorCode ?? 'scm_account_required', targets.remediation);
    if (targets.auth.state !== 'authenticated') return failed('scm_account_required', targets.auth.remediation);
    phase = 'checkout';
    if (starter) {
      // The credential-free selector omits the clone provider's URL safety defaults.
      const cloneInput = ScmRepositoryCloneInputSchema.parse({ ...starter.selector,
        destinationParentPath: input.destinationParentPath, destinationDirectoryName: input.destinationDirectoryName,
        initialCheckout: { branch: 'main', revision: 'latest-stable' },
        confirmed: true, authorizationToken: 'clone-repository' });
      const cloned = await executeReviewed(CHILD.clone, cloneInput);
      if (!cloned.ok) return cloned.errorCode === 'invalid_action_output' ? failed('checkout_failed') : cloned;
      const parsedClone = ScmRepositoryCloneOutputSchema.safeParse(cloned.result);
      if (!parsedClone.success) return failed('checkout_failed');
      const clone = parsedClone.data;
      if (!clone.success) {
        const outcome = clone.outcome;
        if (outcome?.kind === 'outcome_unknown') {
          directory = outcome.reconciliation.kind === 'repository_status'
            ? outcome.reconciliation.cwd ?? clone.destinationPath
            : clone.destinationPath;
          return failed(outcome.errorCode, clone.remediation);
        }
        return failed(clone.errorCode ?? 'checkout_failed', clone.remediation);
      }
      checkoutCreated = true;
      directory = clone.destinationPath;
      resolvedCommit = clone.snapshot?.branch.headOid ?? undefined;
      if (!resolvedCommit) return failed('checkout_revision_unavailable');
      starterBuildGoal = starter.buildGoal;
    } else {
      const destination = projectStarterDestinationPathV1(input.destinationParentPath, input.destinationDirectoryName);
      const inspected = await executeReviewed(CHILD.browseDirectory, { path: destination });
      if (!inspected.ok) {
        if (inspected.errorCode !== 'ENOENT') return failed(inspected.errorCode);
      } else {
        const location = DaemonFilesystemListDirectoryResponseSchema.parse(inspected.result);
        if (location.ok) return failed(SCM_OPERATION_ERROR_CODES.INVALID_PATH);
        if (location.errorCode !== 'ENOENT') return failed(location.errorCode ?? 'checkout_failed');
      }
      const created = await executeReviewed(CHILD.createDirectory, { rootPath: input.destinationParentPath, path: input.destinationDirectoryName });
      if (!created.ok) return failed(created.errorCode);
      const folder = FilesystemMutationOutputSchema.parse(created.result);
      if (!folder.success) return failed(folder.errorCode ?? 'checkout_failed');
      directory = destination;
      checkoutCreated = true;
      const initialized = await executeReviewed(CHILD.init, { cwd: directory, initialBranch: 'main' });
      if (!initialized.ok) return failed(initialized.errorCode);
      const repository = ScmRepositoryInitResponseSchema.parse(initialized.result);
      if (!repository.success) return failed(repository.errorCode ?? 'checkout_failed', repository.remediation);
      // A fresh scratch checkout cannot reuse a repository detected by init.
      if (repository.alreadyInitialized) return failed(SCM_OPERATION_ERROR_CODES.INVALID_PATH);
    }
  }
  if (!resume || resume.publishPending) {
    phase = 'publish';
    const checkout = { directory: directory!,
      ...(resolvedCommit ? { commit: resolvedCommit } : {}),
      ...(starterBuildGoal ? { starterBuildGoal } : {}) };
    resume ??= { ...checkout, publishPending: true };
    // The existing publish action reads the destination before it creates a repository.
    const published = await executeReviewed(CHILD.publish, { cwd: directory, providerKind: input.repository.providerKind,
      ...(input.repository.providerId ? { providerId: input.repository.providerId } : {}),
      ...(input.repository.providerBaseUrl ? { providerBaseUrl: input.repository.providerBaseUrl } : {}),
      owner: input.repository.owner, repositoryName: input.repository.name, visibility: input.repository.visibility,
      remoteName: 'origin', remoteUrlKind: 'https', remoteConflictStrategy: 'set-url', pushCurrentBranch: !scratch,
      // Only a continued Create may meet the repository its earlier attempt made.
      ...(input.resume ? {} : { requireNewRepository: true }) });
    if (!published.ok) return failed(published.errorCode);
    const publish = ScmHostingRepositoryPublishResponseSchema.parse(published.result);
    if (!publish.success) {
      // SCM includes the created repository when attaching or pushing later fails; emit continuation so Retry reuses checkout and repo.
      const repository = ScmHostingRepositorySummarySchema.safeParse(publish.repository);
      if (repository.success) {
        repositoryUrl = repository.data.webUrl;
        const selector = projectSourceRepositorySelectorFromHostingSummaryV1(repository.data, 'https');
        resume = { ...checkout, repositoryUrl, repository: selector, publishPending: true };
      } else if (!input.resume && publish.errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_ALREADY_EXISTS) {
        // The name belongs to somebody's existing repository: a continuation would adopt it.
        resume = undefined;
      }
      return failed(publish.errorCode ?? 'publish_failed', publish.remediation);
    }
    repositoryUrl = publish.repository.webUrl;
    const selector = projectSourceRepositorySelectorFromHostingSummaryV1(publish.repository, 'https');
    if (!scratch && !publish.pushed) {
      resume = { ...checkout, repositoryUrl, repository: selector, publishPending: true };
      return failed('publish_incomplete');
    }
    resume = { ...checkout, repositoryUrl, repository: selector };
  }
  directory = resume.directory;
  repositoryUrl = resume.repositoryUrl;
  const selector = resume.repository;
  resolvedCommit = resume.commit;
  phase = resume.sourceId ? 'project' : 'source';
  const created = resume.sourceId ? await executeReviewed(CHILD.readSource, { serverId: input.serverId, sourceId: resume.sourceId })
    : await executeReviewed(CHILD.saveSource, { serverId: input.serverId, requestKey: input.requestKey,
    name: input.repository.name, repository: selector, defaultRef: 'main', audience: [] });
  if (!created.ok) return failed(created.errorCode);
  const source = ProjectSourcesCreateOutputV1Schema.parse(created.result);
  if (!source.ok) return failed(source.error);
  sourceId = source.source.id;
  resume = { ...resume, sourceId };
  phase = 'project';
  // Register the newly published checkout, never the upstream starter's identity.
  const opened = await executeReviewed(CHILD.openProject, { serverId: input.serverId, machineId: input.machineId,
    source: { kind: 'source', id: sourceId, revision: source.source.revision, selector, defaultRef: 'main', checkoutPath: directory },
    materialization: { kind: 'attach' } });
  if (!opened.ok) return failed(opened.errorCode);
  const project = OpenProjectResultV1Schema.parse(opened.result);
  if (project.kind !== 'opened') return failed(project.kind === 'refused' ? project.code : project.kind);
  if (isManagedWorkspaceRefV2(project.workspace)) return failed('invalid_action_output');
  if (!project.facts?.projectKey) return failed('invalid_action_output');
  return { ok: true, result: { kind: 'created', projectId: project.facts.projectKey, sourceId, repositoryUrl,
    ...(!scratch && starterId ? { starterId } : {}), ...(resolvedCommit ? { commit: resolvedCommit } : {}), workspace: project.workspace,
    sessionHandoff: { machineId: input.machineId, directory: project.directory,
      initialMessage: input.description, ...(starterBuildGoal ? { starterBuildGoal } : {}) },
  } satisfies ProjectStarterCreateOutputV1 };
}
