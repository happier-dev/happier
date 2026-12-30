import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_PROMOTE_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ScmWorktreesEnrichmentResponseSchema } from '@happier-dev/protocol/scm';
import { buildWorktreeRelativePath } from '@happier-dev/protocol/scm/worktreeName';
import { SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN, ScmWorktreeCreateResponseSchema, ScmWorktreeRemoveResponseSchema } from '@happier-dev/protocol/scm/worktrees';
import { MachineStorageItemsListResultV1Schema, PileReviewV1Schema, PileApplyResultV1Schema,
  TrashRestoreResultV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { AutomationV3RunListResponseSchema, buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { fetchJson } from '../../src/testkit/http';
import { waitFor } from '../../src/testkit/timing';
import { assertAcceptedTurnStartLifecycle } from '../../src/testkit/automationsEverywhereTurnStarted';
import { assertGuardStopLifecycle } from '../../src/testkit/automationsEverywhereGuardStop';
import { assertCredentialAttentionLifecycle } from '../../src/testkit/automationsEverywhereCredentialAttention';
import { assertSetupSettlement } from '../../src/testkit/automationsEverywhereSetupSettlement';
import { createRunDirs } from '../../src/testkit/runDir';

let fixture: TeamSetupFFixture | undefined;
afterEach(async () => { await fixture?.stop(); fixture = undefined; }, 0);

it('P01.F6 settled producer fact survives notification fan-out', async () => {
  fixture = await startTeamSetupFFixture({
    testDir: await mkdtemp(join(tmpdir(), 'automations-p01-f6-')),
    serverEnv: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
      HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
      HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1' },
  });
  const actor = await fixture.createAccount('producer-owner');
  const machine = await fixture.enrollDaemon(actor, {
    env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' },
  });
  // Establish the real executor → PostgreSQL Home → daemon path before the
  // assertion about missing producer declarations, so setup is never the RED.
  await fixture.assertKnownGoodMachineControl(actor, machine);
  const result = await actor.execute('workflow.events.list', machine.target);
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(`Event catalog refused (${result.errorCode})`);
  const catalog = WorkflowEventsListOutputV1Schema.parse(result.result).events;
  expect(catalog.find(({ event }) => event.identity.pluginId === 'happier.machine.services'
    && event.identity.localId === 'deployment-failed')?.event.automation)
    .toMatchObject({ completesActionIds: expect.arrayContaining([DEPLOYMENT_DEPLOY_ACTION_ID_V1]) });
  for (const [localId, actionId] of [['rollback-completed', DEPLOYMENT_ROLLBACK_ACTION_ID_V1],
    ['promotion-completed', DEPLOYMENT_PROMOTE_ACTION_ID_V1]] as const) {
    expect(catalog.find(({ event }) => event.identity.pluginId === 'happier.machine.services'
      && event.identity.localId === localId)?.event.automation)
      .toMatchObject({ completesActionIds: [actionId], completionOutcome: 'succeeded' });
  }
  expect(catalog.some(({ event }) => event.identity.pluginId === 'happier.machine.services'
    && event.identity.localId === 'worktree-removed'),
  'The settled removal owner must be selectable through the ordinary Event catalog').toBe(true);
  const removal = catalog.find(row => row.event.identity.pluginId === 'happier.machine.services'
    && row.event.identity.localId === 'worktree-removed');
  expect(removal, 'The settled removal owner must be selectable through the ordinary Event catalog').toBeDefined();
  const selected = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse(removal);
  expect(selected.event.automation).toMatchObject({ completesActionIds: ['scm.worktree.remove'] });
  // Headless authoring consumes the daemon's exact assignment for this source.
  expect(selected.observationBinding?.materializationRef).toMatchObject({
    machineId: machine.target.machineId, pluginId: selected.event.identity.pluginId,
  });
  if (!selected.observationBinding) throw new Error('Removal source has no exact watcher assignment');
  const targetContext = { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
    project: { machineId: machine.target.machineId, directory: machine.workspaceDir } } } as const;
  const setup = await actor.execute('action.invoke', { action: selected.setupAction.identity,
    expectedContributorOccurrenceId: selected.setupAction.occurrenceId, input: { v: 1, ...machine.target } },
  { ...targetContext, presentUserConfirmation: { actionId: 'action.invoke' } });
  expect(setup.ok, JSON.stringify(setup)).toBe(true);
  if (!setup.ok) throw new Error(`Removal source setup refused (${setup.errorCode})`);
  const source = PluginEventAutomationSetupResultV1Schema.parse(setup.result);
  const linked = await actor.executeReviewed('workflow.trigger.add', {
    target: { kind: 'inline', definition: { version: 1,
      inputs: [{ name: 'payload', valueType: 'json', required: true }],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'review', document: { text: 'Review the settled worktree removal.',
        references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    } },
    project: { machineId: machine.target.machineId, directory: machine.workspaceDir },
    trigger: { kind: 'pluginEvent', enabled: true, eventRef: selected.event.identity,
      sourceInstanceId: source.sourceInstanceId, sourceContractVersion: source.sourceContractVersion,
      sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: selected.observationBinding.materializationRef },
      filter: null, maximumObservationAgeMs: null },
  });
  expect(linked.ok, JSON.stringify(linked)).toBe(true);
  if (!linked.ok) throw new Error(`Removal trigger refused (${linked.errorCode})`);
  const saved = WorkflowTriggerWriteResultV1Schema.parse(linked.result);
  expect(saved.triggerId, 'A single trigger add returns the committed trigger identity').toBeTypeOf('string');
  const readSelectedTrigger = async () => {
    const listed = await actor.execute('workflow.trigger.list', { automationId: saved.set.automationId, triggerId: saved.triggerId });
    if (!listed.ok) throw new Error(`Removal source read refused (${listed.errorCode})`);
    return WorkflowTriggerListResultV1Schema.parse(listed.result).sets
      .flatMap(set => set.triggers).find(row => row.id === saved.triggerId);
  };
  const readSourceDiagnostic = async () => {
    const trigger = await readSelectedTrigger();
    const status = trigger?.kind === 'pluginEvent' ? trigger.sourceStatus : undefined;
    return { automationId: saved.set.automationId, triggerId: saved.triggerId ?? null,
      triggerFound: trigger !== undefined, triggerKind: trigger?.kind ?? null,
      source: status ? { state: status.state, code: status.code, observedCount: status.observedCount,
        admittedCount: status.admittedCount, skippedCount: status.skippedCount } : null };
  };
  try {
    await waitFor(async () => {
      const trigger = await readSelectedTrigger();
      return trigger?.kind === 'pluginEvent' && trigger.sourceStatus?.state === 'observing';
    }, { context: 'Removal source starts observing before the mutation' });
  } catch (error) {
    console.error('F6_DAEMON_DIAGNOSTIC', JSON.stringify(await readDaemonDiagnostics(machine.daemon)));
    console.error('F6_REMOVAL_SOURCE_DIAGNOSTIC', JSON.stringify(await readSourceDiagnostic()));
    throw error;
  }

  // Git only prepares this fixture's repository. Both worktree mutations use
  // the ordinary Action executor and the enrolled daemon's native backend.
  // Settle their approvals before reading the native outcomes.
  await initGitRepo({ repoDir: machine.workspaceDir });
  execGit(machine.workspaceDir, ['commit', '--allow-empty', '-m', 'Initial']);
  const created = await actor.executeReviewed('scm.worktree.create', { cwd: machine.workspaceDir,
    displayName: 'f6-removal' }, { ...targetContext, presentUserConfirmation: { actionId: 'scm.worktree.create' } });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  if (!created.ok) throw new Error(`Worktree creation refused (${created.errorCode})`);
  const checkout = ScmWorktreeCreateResponseSchema.parse(created.result);
  if (!checkout.success) throw new Error(`Native worktree creation failed (${checkout.errorCode})`);
  const checkoutPhysicalRoot = await realpath(checkout.worktreePath);
  const opened = await actor.executeReviewed('projects.open', { ...machine.target,
    source: { kind: 'folder', path: checkout.worktreePath }, materialization: { kind: 'attach' } });
  expect(opened.ok, JSON.stringify(opened)).toBe(true);
  if (!opened.ok) throw new Error('Created checkout was not accepted');
  const accepted = OpenProjectResultV1Schema.parse(opened.result);
  if (accepted.kind !== 'opened') throw new Error('Created checkout was not accepted');

  const secret = 'F6_PRIVATE_WORKTREE_VALUE_NEVER_IN_EVENT_CAUSE';
  const secretPath = join(checkout.worktreePath, '.private-env');
  await writeFile(secretPath, secret);
  const removalInput = { cwd: machine.workspaceDir, worktreePath: checkout.worktreePath,
    confirmed: true, authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN };
  const removalContext = { ...targetContext, presentUserConfirmation: { actionId: 'scm.worktree.remove' } } as const;
  // An existing directory that Git never registered exercises a native refusal.
  const unregisteredPath = join(machine.workspaceDir, 'f6-unregistered-directory');
  await mkdir(unregisteredPath);
  const rejected = await actor.executeReviewed('scm.worktree.remove', { ...removalInput,
    worktreePath: unregisteredPath }, removalContext);
  expect(rejected).toMatchObject({ ok: true, result: { success: false } });
  await expect(access(unregisteredPath)).resolves.toBeUndefined();
  await expect(access(checkout.worktreePath)).resolves.toBeUndefined();
  const readRuns = async () => {
    const response = await fetchJson<unknown>(`${fixture!.server.baseUrl}/v3/automations/${encodeURIComponent(saved.set.automationId)}/runs`, {
      headers: { Authorization: `Bearer ${actor.credentials.token}`,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
    });
    expect(response.status).toBe(200);
    return AutomationV3RunListResponseSchema.parse(response.data).runs;
  };
  const readRunPayload = async (runId: string) => {
    const opened = await actor.execute('workflow.run.get', { runId });
    expect(opened.ok, JSON.stringify(opened)).toBe(true);
    if (!opened.ok) throw new Error(`Removal Run read refused (${opened.errorCode})`);
    return WorkflowRunGetResultV1Schema.parse(opened.result).acceptedContext.inputs.payload;
  };
  // The untracked file keeps the worktree until its loss is accepted by number.
  const kept = await actor.executeReviewed('scm.worktree.remove', removalInput, removalContext);
  expect(kept).toMatchObject({ ok: true, result: { success: false, uncommittedChangeCount: 1 } });
  await expect(access(secretPath)).resolves.toBeUndefined();
  expect(await readRuns()).toEqual([]);
  const removed = await actor.executeReviewed('scm.worktree.remove', { ...removalInput,
    discardUncommittedChanges: 1 }, removalContext);
  if (!removed.ok) throw new Error(`Worktree removal Action refused (${removed.errorCode})`);
  const removalResult = ScmWorktreeRemoveResponseSchema.parse(removed.result);
  expect(removalResult.success, `Worktree removal refused: ${JSON.stringify({
    errorCode: removalResult.errorCode, uncommittedChangeCount: removalResult.uncommittedChangeCount,
  })}`).toBe(true);
  await expect(access(checkout.worktreePath)).rejects.toMatchObject({ code: 'ENOENT' });
  try {
    await waitFor(async () => {
      const runs = await readRuns();
      expect(runs.length).toBeLessThanOrEqual(1);
      return runs.length === 1 && typeof runs[0]!.producedSessionId === 'string';
    }, { failFast: true, context: 'One settled removal starts one Workflow Run' });
  } catch (error) {
    // Keep owner-authored lifecycle facts after disposable worker scratch is
    // reclaimed. Never project the cause payload, private content or headers.
    console.error('F6_DAEMON_DIAGNOSTIC', JSON.stringify(await readDaemonDiagnostics(machine.daemon)));
    const observedRuns = await readRuns();
    console.error('F6_REMOVAL_RUN_DIAGNOSTIC', JSON.stringify({
      runs: observedRuns.map(run => ({ id: run.id, state: run.state, workflowRunState: run.workflowRunState,
        errorCode: run.errorCode, producedSessionId: run.producedSessionId,
        executionDispatchState: run.executionDispatchState })),
      source: await readSourceDiagnostic(),
    }));
    throw error;
  }
  const runs = await readRuns();
  expect(runs).toHaveLength(1);
  expect(runs[0]!.cause).toMatchObject({ kind: 'trigger', triggerId: saved.triggerId,
    triggerKind: 'pluginEvent', evidence: { eventRef: selected.event.identity } });
  // Membership is public routing evidence. The canonical Run reader opens the
  // immutable payload selected by this Workflow's declared input.
  const payload = await readRunPayload(runs[0]!.id);
  expect(payload).toMatchObject({ workspace: accepted.workspace, machineId: machine.target.machineId,
    worktreePath: checkoutPhysicalRoot, outcome: 'removed', removalKind: 'deleted' });
  expect(JSON.stringify(payload)).not.toMatch(/stdout|stderr/);
  expect(JSON.stringify(payload)).not.toContain(secret);
  expect(JSON.stringify(runs[0]!.cause)).not.toContain(secret);
  expect(JSON.stringify(runs[0]!.cause)).not.toContain('stdout');
  expect(JSON.stringify(runs[0]!.cause)).not.toContain('stderr');
  // Storage uses the same settled producer. These checkouts have no accepted
  // Workspace, and retirement moves the root before the observation is read.
  for (const [index, removalKind] of (['deleted', 'retired'] as const).entries()) {
    const create = await actor.executeReviewed('scm.worktree.create', { cwd: machine.workspaceDir,
      displayName: `f6-storage-${removalKind}` },
    { ...targetContext, presentUserConfirmation: { actionId: 'scm.worktree.create' } });
    if (!create.ok) throw new Error(`Storage fixture creation refused (${create.errorCode})`);
    const worktree = ScmWorktreeCreateResponseSchema.parse(create.result);
    if (!worktree.success) throw new Error(`Storage fixture creation failed (${worktree.errorCode})`);
    const physicalRoot = await realpath(worktree.worktreePath);
    // The list shows the last measurement; only an explicit one includes this new checkout.
    const measured = await actor.executeReviewed('machines.storage.size.refresh', { ...machine.target, categoryId: 'worktrees' });
    if (!measured.ok) throw new Error(`Storage measurement refused (${measured.errorCode})`);
    const inventory = await actor.execute('machines.storage.worktrees.list', machine.target);
    if (!inventory.ok) throw new Error(`Storage inventory refused (${inventory.errorCode})`);
    const item = MachineStorageItemsListResultV1Schema.parse(inventory.result).items
      .find(candidate => candidate.path === worktree.worktreePath);
    if (!item) throw new Error('Created worktree missing from the storage owner inventory');
    const checked = await actor.execute('machines.storage.items.check', { ...machine.target,
      refs: [{ itemId: item.itemId, path: item.path }] });
    if (!checked.ok) throw new Error(`Storage review refused (${checked.errorCode})`);
    const review = PileReviewV1Schema.parse(checked.result);
    expect(review.items).toHaveLength(1);
    const actionId = removalKind === 'retired' ? 'machines.storage.trash.move' : 'machines.storage.deleteNow';
    const applied = await actor.executeReviewed(actionId, { ...machine.target, items: review.items.map(row => ({
      ref: row.ref, expect: row.expect,
      ...(removalKind === 'retired' ? { claimedVerdict: row.verdict, reason: row.reason } : {}),
    })) }, { presentUserConfirmation: { actionId } });
    if (!applied.ok) throw new Error(`Storage removal refused (${applied.errorCode})`);
    const outcomes = PileApplyResultV1Schema.parse(applied.result).outcomes;
    if (outcomes.some(outcome => outcome.status === 'skipped' && outcome.reason?.code === 'changed_since_review')) {
      const current = await actor.execute('machines.storage.items.check', { ...machine.target,
        refs: [{ itemId: item.itemId, path: item.path }] });
      const currentReview = current.ok ? PileReviewV1Schema.parse(current.result) : null;
      const projectReason = (reason: typeof review.items[number]['reason']) => ({ code: reason.code,
        ...(typeof reason.detail?.path === 'string' ? { relativePath: relative(physicalRoot, reason.detail.path) } : {}),
        ...(typeof reason.detail?.sessionId === 'string' ? { sessionId: reason.detail.sessionId } : {}) });
      const projectReview = (value: typeof review) => ({ items: value.items.map(row => ({ expect: row.expect,
        identity: row.ref.identity, verdict: row.verdict, reasonCode: row.reason.code,
        losses: row.loses?.map(projectReason) })), staying: value.staying.map(row => projectReason(row.reason)) });
      console.error('F6_STORAGE_CURRENTNESS_DIAGNOSTIC', JSON.stringify({ removalKind,
        reviewed: projectReview(review), current: currentReview ? projectReview(currentReview)
          : { errorCode: current.ok ? null : current.errorCode }, outcomes }));
      console.error('F6_STORAGE_DAEMON_DIAGNOSTIC', JSON.stringify(await readDaemonDiagnostics(machine.daemon)));
    }
    expect(outcomes)
      .toEqual([{ itemId: item.itemId, status: removalKind === 'retired' ? 'moved' : 'deleted' }]);
    await expect(access(worktree.worktreePath)).rejects.toMatchObject({ code: 'ENOENT' });
    const expectedCount = index + 2;
    await waitFor(async () => {
      const observed = await readRuns();
      expect(observed.length).toBeLessThanOrEqual(expectedCount);
      return observed.length === expectedCount && observed.every(run => typeof run.producedSessionId === 'string');
    }, { failFast: true, context: `One unassociated storage ${removalKind} fact retains its original physical root` });
    expect(await readRuns()).toEqual(expect.arrayContaining([expect.objectContaining({ cause: expect.objectContaining({
      kind: 'trigger', triggerId: saved.triggerId, triggerKind: 'pluginEvent',
      evidence: expect.objectContaining({ eventRef: selected.event.identity }),
    }) })]));
    expect(await Promise.all((await readRuns()).map(run => readRunPayload(run.id))))
      .toEqual(expect.arrayContaining([expect.objectContaining({ workspace: null, project: null,
        machineId: machine.target.machineId, worktreePath: physicalRoot, outcome: 'removed', removalKind })]));
  }
  await assertGuardStopLifecycle(fixture, actor, machine);
  await assertCredentialAttentionLifecycle(fixture);
  await assertAcceptedTurnStartLifecycle(fixture, actor, machine);
  await assertSetupSettlement(fixture, actor, machine);
});

it('Storage reviews squash and rewritten worktrees as Safe and restores the exact retired checkout', async () => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir('storage-worktree-patch-id');
  fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite' });
  const actor = await fixture.createAccount('storage-owner');
  const machine = await fixture.enrollDaemon(actor);
  await fixture.assertKnownGoodMachineControl(actor, machine);
  const { execute, executeReviewed } = await actor.actionsFromEnrolledCli(machine);
  const cwd = await realpath(machine.workspaceDir);
  const origin = join(testDir, 'origin.git');
  const git = (path: string, ...args: string[]) => execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim();
  const binary = Buffer.from([0, 0xff, 0xa5, 0x0a]);
  const tracked = 'tracked.bin';
  async function commitFile(path: string, name: string, contents: string | Buffer) {
    await writeFile(join(path, name), contents);
    execGit(path, ['add', '--', name]);
    execGit(path, ['commit', '-m', name]);
  }

  // Two commits squash as a pair, and two are replayed onto an advanced main.
  // The local bare origin makes default-branch discovery real without a forge.
  await initGitRepo({ repoDir: cwd });
  execGit(cwd, ['branch', '-M', 'main']);
  execGit(cwd, ['config', 'commit.gpgsign', 'false']);
  await commitFile(cwd, '.gitignore', '.dev/\n');
  await commitFile(cwd, tracked, binary);
  execGit(testDir, ['init', '--bare', '-b', 'main', origin]);
  execGit(cwd, ['remote', 'add', 'origin', origin]);
  const paths = { squash: join(cwd, buildWorktreeRelativePath('squash')),
    rewritten: join(cwd, buildWorktreeRelativePath('rewritten')),
    dirty: join(cwd, buildWorktreeRelativePath('dirty')),
    unmatched: join(cwd, buildWorktreeRelativePath('unmatched')) };
  for (const [branch, path] of Object.entries(paths)) execGit(cwd, ['worktree', 'add', '-b', branch, path, 'main']);
  for (const branch of ['squash', 'rewritten'] as const) {
    for (const part of [1, 2]) await commitFile(paths[branch], `${branch}-${part}`, `${branch} part ${part}\n`);
  }
  const edit = Buffer.from([0, 0x19, 0x94, 0xff]);
  await writeFile(join(paths.dirty, tracked), edit);
  await commitFile(paths.unmatched, 'unpublished', 'This commit never reaches main.\n');
  await commitFile(cwd, 'main-only', 'Advance main before integrating both branches.\n');
  execGit(cwd, ['merge', '--squash', 'squash']);
  execGit(cwd, ['commit', '-m', 'Land both squash patches in one commit']);
  execGit(cwd, ['cherry-pick', 'rewritten~2..rewritten']);
  execGit(cwd, ['push', '-u', 'origin', 'main']);
  execGit(cwd, ['remote', 'set-head', 'origin', 'main']);

  const snapshot = () => Promise.all(Object.values(paths).map(async path => ({
    branch: git(path, 'symbolic-ref', 'HEAD'), head: git(path, 'rev-parse', 'HEAD'),
    status: git(path, 'status', '--porcelain', '--untracked-files=all'),
    files: await Promise.all(git(path, 'ls-files', '-z').split('\0').filter(Boolean).map(async name => ({
      name, bytes: await readFile(join(path, name)),
    }))),
  })));
  const original = await snapshot();
  const opened = await executeReviewed('projects.open', { ...machine.target,
    source: { kind: 'folder', path: cwd }, materialization: { kind: 'attach' } });
  if (!opened.ok) throw new Error(`Storage discovery Workspace refused (${opened.errorCode})`);
  expect(OpenProjectResultV1Schema.parse(opened.result)).toMatchObject({ kind: 'opened', directory: cwd });

  const enriched = await execute('scm.worktrees.enrichment', { cwd, worktreePaths: Object.values(paths) }, {
    externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
      project: { machineId: machine.target.machineId, directory: cwd } },
  });
  if (!enriched.ok) throw new Error(`SCM enrichment refused (${enriched.errorCode})`);
  const patchMerged = { mergeStatus: 'merged_patch_id', mergedByPatchId: true, mergedIntoDefault: true, changeCount: 0 };
  expect(ScmWorktreesEnrichmentResponseSchema.parse(enriched.result)).toMatchObject({ success: true,
    worktrees: expect.arrayContaining([
      expect.objectContaining({ path: paths.squash, ...patchMerged }),
      expect.objectContaining({ path: paths.rewritten, ...patchMerged }),
      expect.objectContaining({ path: paths.dirty, mergeStatus: 'merged_ancestry', changeCount: 1 }),
      expect.objectContaining({ path: paths.unmatched, mergeStatus: 'unmerged', ahead: 1, changeCount: 0 }),
    ]),
  });

  const measured = await executeReviewed('machines.storage.size.refresh', { ...machine.target, categoryId: 'worktrees' });
  if (!measured.ok) throw new Error(`Storage worktree measurement refused (${measured.errorCode})`);
  const listed = await execute('machines.storage.worktrees.list', machine.target);
  if (!listed.ok) throw new Error(`Storage worktree list refused (${listed.errorCode})`);
  const inventory = MachineStorageItemsListResultV1Schema.parse(listed.result).items;
  const items = Object.values(paths).map(path => {
    const item = inventory.find(row => row.path === path);
    if (!item) throw new Error(`Storage inventory omitted ${relative(cwd, path)}`);
    return item;
  });
  const checked = await execute('machines.storage.items.check', { ...machine.target,
    refs: items.map(({ itemId, path }) => ({ itemId, path })) });
  if (!checked.ok) throw new Error(`Storage worktree review refused (${checked.errorCode})`);
  const review = PileReviewV1Schema.parse(checked.result);
  const reviewed = (path: string) => review.items.find(item => item.ref.path === path);
  for (const [path, code] of [[paths.dirty, 'changed_files'], [paths.unmatched, 'unpushed_commits']] as const) {
    expect(inventory.find(item => item.path === path)).toMatchObject({ verdict: 'keep', reason: { code } });
    const item = reviewed(path);
    if (item) expect(item).toMatchObject({ verdict: 'keep', reason: { code } });
    else expect(review.staying.find(item => item.item.path === path)).toMatchObject({ reason: { code } });
  }
  for (const path of [paths.squash, paths.rewritten]) {
    const safe = { verdict: 'safe', reason: { code: 'merged_clean', detail: { mergedByPatchId: true } } };
    expect({ listed: inventory.find(item => item.path === path), checked: reviewed(path) }, relative(cwd, path))
      .toMatchObject({ listed: { ...safe, collectable: true }, checked: safe });
  }

  const candidate = reviewed(paths.squash);
  if (!candidate) throw new Error('Review omitted the squash-merged checkout');
  const moveAction = 'machines.storage.trash.move';
  const moved = await executeReviewed(moveAction, { ...machine.target, items: [{ ref: candidate.ref,
    expect: candidate.expect, claimedVerdict: candidate.verdict }] }, { presentUserConfirmation: { actionId: moveAction } });
  if (!moved.ok) throw new Error(`Storage Trash move refused (${moved.errorCode})`);
  const retired = PileApplyResultV1Schema.parse(moved.result);
  expect(retired).toMatchObject({ mode: 'trash', outcomes: [{ itemId: candidate.ref.itemId, status: 'moved' }] });
  expect(retired.trashEntryIds).toHaveLength(1);
  const [entryId] = retired.trashEntryIds!;
  const checkoutWhileRetired = await Promise.allSettled([access(paths.squash)]);
  const undoAction = 'machines.storage.trash.restore';
  const restored = await executeReviewed(undoAction, { ...machine.target, batchId: retired.batchId, entryIds: [entryId] },
    { presentUserConfirmation: { actionId: undoAction } });
  if (!restored.ok) throw new Error(`Storage Undo refused (${restored.errorCode})`);
  expect(TrashRestoreResultV1Schema.parse(restored.result).outcomes)
    .toEqual([{ entryId, status: 'restored', path: paths.squash }]);
  expect(checkoutWhileRetired).toMatchObject([{ status: 'rejected', reason: { code: 'ENOENT' } }]);
  expect(await snapshot()).toEqual(original);
});
