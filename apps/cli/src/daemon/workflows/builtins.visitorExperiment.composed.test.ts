import { builtin, harness } from './builtins.composed.testkit';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { type WorkflowJsonValue } from './input';
import { WORKFLOW_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { projectExperimentRun } from '../../../../ui/sources/sync/domains/workflows/experimentRun';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it('refuses a visitor experiment without permission to publish before making versions', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'visitor-source' });
    const h = harness({
      deploymentAction: async (id, input) => {
        if (id === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
          expect(input).toMatchObject({ serverId: 'home', environmentId: environment.id });
          return { ok: true, environment, targetLinks: [] };
        }
        throw new Error(`The visitor experiment attempted ${id} without permission`);
      },
      homeDomainAction: async ({ actionId, input }) => {
        expect(actionId).toBe(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1);
        expect(input).toMatchObject({ serverId: 'home', projectSourceId: environment.projectSourceId });
        return { items: [{ environmentId: environment.id, mayChange: false }] };
      },
    });
    const outcome = await h.run(builtin('improve-through-experiments'), {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' },
      winner: 'person', nextRound: 'ask', shares: [50, 25, 25], roundDays: 1, readingAfterDays: 1, endsAtMs: Date.now() + 3 * 86_400_000,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: 86_400_000, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    });
    expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: { visitors: { startRefusal: 'may_not_publish' } } });
    expect(h.sessionInputs).toHaveLength(0);
  });

  it('explains why the visitor experiment cannot start from a branch missing its live fallback', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'visitor-source' });
    const address = { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' } as const;
    const day = 86_400_000;
    const original = 'a'.repeat(40);
    const runId = 'builtin-run';
    const candidate = `${runId}-1-1`;
    const h = harness({
      workSessionId: 'visitor-builder',
      workspaceScm: {
        realizeWorktree: async () => ({ directory: '/fixture/visitor', checkoutRootPath: '/fixture/visitor', branchName: 'new-version' }),
        verifyRecordedWorkspace: async () => 'available',
      },
      originalCommittedRevision: original,
      bypassCommandApprovals: true,
      checks: [{ commit: original, fallback: false, previews: [{ versionId: candidate, available: true }] }],
      session: async id => {
        expect(id).toBe('visitor-build');
        return { branch: 'new-version', base: 'main', title: 'Preview', body: '',
          previewAddresses: [{ versionId: candidate, address: 'https://site.test/preview', name: 'New page' }] };
      },
      deploymentAction: async id => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        return { ok: true, environment, targetLinks: [] };
      },
      homeDomainAction: async ({ actionId }) => {
        expect(actionId).toBe(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1);
        return { items: [{ environmentId: environment.id, environmentName: 'Website', key: address.key, mayChange: true,
          production: true, revision: 12, content: null, changedAtMs: 1, lastAskedOnDay: null,
          serving: { originalVersionId: 'original', allowedOrigins: ['https://site.test'],
            versions: [{ id: 'original', value: { kind: 'branch', name: 'main' } }, { id: 'kept', value: { kind: 'branch', name: 'kept' } }],
            rules: [{ id: 'ordinary', kind: 'everyone', off: false, versionId: 'kept' }], test: null } }] };
      },
    });
    const finished = await h.run(builtin('improve-through-experiments'), {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: address, winner: 'person', nextRound: 'ask', shares: [50, 50], roundDays: 1, readingAfterDays: 1, endsAtMs: Date.now() + 3 * day,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: day, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    }, false, runId);
    expect(h.store.list().find(row => row.blockId === 'visitor-previews')?.result).toMatchObject({ reason: 'fallback_unverified' });
    expect(h.scmRequests).toEqual([]);
    expect(finished.state).toBe('succeeded');
    expect(h.store.list().find(row => row.blockId === 'visitor-record')?.result).toMatchObject({ startRefusal: 'fallback_unverified' });
    const summary = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false },
      { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' });
    if (!summary.ok) throw new Error(JSON.stringify(summary));
    const { run } = WorkflowRunGetResultV1Schema.parse(summary.result);
    const rows = await Promise.all(h.store.list().map(row => h.store.readInvocationBindingRow(row.recordId)));
    expect(projectExperimentRun(run, rows.flatMap(row => row ? [row] : [])).visitors).toMatchObject({ startRefusal: 'fallback_unverified' });
  });

  it.each([
    { answer: { choice: 'go_back' }, restore: 'confirmed' },
    { answer: { choice: 'go_back' }, restore: 'unconfirmed', stopFailure: 'allocation_changed' },
    { answer: { choice: 'go_back' }, restore: 'unconfirmed', stopFailure: 'unavailable' },
    { answer: { choice: 'keep', versionId: 'challenger' }, restore: undefined },
    { answer: 'not_now', restore: undefined },
    { answer: { choice: 'keep_and_show', versionId: 'challenger' }, restore: undefined, followup: true },
  ] as const)('settles the admitted visitor choice $answer with restore $restore ($stopFailure)', async (scenario) => {
    const { answer, restore } = scenario;
    const followup = 'followup' in scenario;
    const stopFailure = 'stopFailure' in scenario ? scenario.stopFailure : undefined;
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'visitor-source' });
    const address = { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' } as const;
    const day = 86_400_000;
    const now = Date.now();
    const endsAtMs = now + 3 * day;
    const versions = [{ id: 'challenger', branch: 'challenger', share: 50 }];
    const shares = [{ versionId: 'original', percent: 50 }, { versionId: 'challenger', percent: 50 }];
    const started = { environmentId: environment.id, key: address.key, testId: 'allocated-test', round: 1, revision: 12, allocationRevision: 10, endsAtMs };
    const second = { ...started, round: 2, revision: 14, allocationRevision: 13 };
    const secondVersions = [{ id: 'new-page', branch: 'new-page', share: 50 }];
    const secondShares = [{ versionId: 'challenger', percent: 50 }, { versionId: 'new-page', percent: 50 }];
    let active: typeof started | undefined;
    let allocation = shares;
    let servingVersion = 'original';
    const counted = (split: typeof started) => {
      const first = split.round === 1;
      return { choice: { kind: 'ask' }, result: {
        testId: split.testId, round: split.round, allocationRevision: split.allocationRevision, readAt: now,
        case: first ? 'one-winner' : 'too-close', keepVersion: first ? 'challenger' : null,
        qualifyingVersions: first ? ['challenger'] : [], gaps: [],
        versions: allocation.map(({ versionId }) => ({ version: versionId, assigned: 100, displayed: 100, couldntShow: 0, unreported: 0 })),
        arrival: [], display: [], limits: [], cohorts: [],
        goals: [{ id: 'signup', unit: 'rate', direction: 'higher', purpose: 'main', versions: allocation.map(({ versionId }, index) =>
          ({ version: versionId, value: (first ? [0.03, 0.7] : [0.0921, 0.6852])[index], n: 100, range: null })), contrasts: [] }],
      } };
    };
    const homeCalls: string[] = [];
    const h = harness({
      bypassCommandApprovals: true,
      deploymentAction: async id => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        return { ok: true, environment, targetLinks: [] };
      },
      homeDomainAction: async ({ actionId, input }) => {
        homeCalls.push(actionId);
        switch (actionId) {
          case DEPLOYMENT_VERSION_START_ACTION_ID_V1:
            if (active) {
              expect(followup).toBe(true);
              expect(input).toMatchObject({ expectedRevision: started.revision + 1, shares: secondShares });
              active = second;
              allocation = secondShares;
            } else {
              active = started;
            }
            return active;
          case DEPLOYMENT_VERSION_LIST_ACTION_ID_V1:
            return { items: [{ environmentId: environment.id, environmentName: 'Website', key: address.key,
              mayChange: true, production: true, revision: active?.revision ?? 9, content: null, changedAtMs: now, lastAskedOnDay: null,
              serving: { originalVersionId: 'original', allowedOrigins: ['https://site.test'],
                versions: [...new Set(['original', ...allocation.map(({ versionId }) => versionId)])]
                  .map(versionId => ({ id: versionId, value: { kind: 'branch', name: versionId } })),
                rules: [{ id: 'ordinary', kind: 'everyone', off: false, versionId: servingVersion }],
                test: active ? { id: active.testId, ruleId: 'ordinary', round: active.round, allocationRevision: active.allocationRevision,
                  state: 'running', startedAtMs: now - 2 * day, newVisitorsUntilMs: now - day, resultOnMs: now - 1, endsAtMs, endedAtMs: null, keptVersionId: null, shares: allocation } : null,
              }, ...(active ? { countedResults: [counted(active)] } : {}) }] };
          case DEPLOYMENT_VERSION_STOP_ACTION_ID_V1:
            expect(input).toEqual({ serverId: 'home', environmentId: environment.id, key: address.key,
              expectedRevision: started.revision, allocationRevision: started.allocationRevision });
            if (stopFailure === 'allocation_changed') return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict',
              details: { reason: 'deployment_version_allocation_changed' } };
            if (stopFailure === 'unavailable') return { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' };
            return { ...started, revision: started.revision + 1 };
          case DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1: {
            if (!active) throw new Error('No visitor allocation');
            const versionId = active.round === 1 ? 'challenger' : 'new-page';
            expect(input).toMatchObject({ expectedRevision: active.revision, versionId });
            servingVersion = versionId;
            return { ...active, revision: active.revision + 1 };
          }
          default:
            throw new Error(`Unexpected Home Action ${actionId}`);
        }
      },
    });

    // Exercise the starter's counted reading and decision corridor. Start the already-built
    // versions at the Home boundary so this case does not need a repository or a deploy.
    const starter = builtin('improve-through-experiments');
    const visitor = starter.blocks.find(block => block.id === 'visitor-experiment');
    if (visitor?.kind !== 'group') throw new Error('Missing visitor experiment');
    const round = visitor.body.find(block => block.id === 'visitor-rounds');
    if (round?.kind !== 'loop') throw new Error('Missing visitor rounds');
    const work = round.body[0];
    if (work?.kind !== 'group') throw new Error('Missing visitor round');
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const item = (field: string) => ({ kind: 'item' as const, field: 'value' as const, path: [field] });
    const first = { kind: 'compare' as const, operator: 'eq' as const,
      left: { kind: 'iteration' as const, field: 'index' as const }, right: literal(0) };
    const previousBaseline = { kind: 'result' as const, producer: { blockId: work.id,
      scope: { kind: 'previous_iteration' as const, loopBlockId: round.id } }, path: ['visitor-view', 'bestVersionId'] };
    const baseline = followup ? previousBaseline : literal('original');
    const required = new Set(['visitor-reading', 'visitor-admission-list', 'visitor-plan', 'visitor-question',
      'visitor-answer-next', 'visitor-answer', 'visitor-decision', 'visitor-keep', 'visitor-restore',
      'visitor-permission', 'visitor-switch', ...(followup ? ['visitor-running-list', 'visitor-view'] : [])]);
    const body = work.body.filter(block => required.has(block.id)).map(block => {
      if (block.kind === 'loop' && block.id === 'visitor-reading') return { ...block, body: block.body.map(read =>
        read.kind === 'action' && read.id === 'visitor-read'
          ? { ...read, input: { ...read.input, baselineVersionId: baseline } } : read) };
      if (block.kind !== 'action') return block;
      switch (block.id) {
        case 'visitor-question':
          return { ...block, input: { ...block.input, versions: followup ? item('eligible') : literal(versions), baselineVersionId: baseline,
            nextVersions: followup ? item('next') : literal(versions), nextResultOnMs: literal(now + 2 * day) } };
        case 'visitor-permission':
          return { ...block, input: { ...block.input, checked: literal(true) } };
        case 'visitor-switch':
          return { ...block, onlyWhen: followup ? { kind: 'any' as const, conditions: [first, {
            kind: 'compare' as const, operator: 'eq' as const, right: literal(true),
            left: { kind: 'result' as const, producer: { blockId: 'visitor-permission', scope: { kind: 'current' as const } }, path: ['show'] },
          }] } : first,
            input: { serverId: literal('home'), environmentId: literal(environment.id), key: literal(address.key),
              expectedRevision: followup ? item('revision') : literal(9), shares: followup ? item('shares') : literal(shares),
              newVisitorsUntilMs: literal(now + day), resultOnMs: literal(now + 2 * day), endsAtMs: literal(endsAtMs) } };
        case 'visitor-view': {
          const { baselinePreviews: _baselinePreviews, ...input } = block.input;
          return { ...block, input: { ...input, ideas: literal([]) } };
        }
        default: return block;
      }
    });
    const always = work.always?.map(block => {
      if (block.kind !== 'action' || block.id !== 'visitor-record') return block;
      const { reports: _reports, release: _release, view, previews: _previews, ...input } = block.input;
      return { ...block, input: followup ? { ...input, view } : input };
    });
    const repetition = followup ? { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop', items: literal([
      { shares, revision: 9, eligible: [], next: [] },
      { shares: secondShares, revision: started.revision + 1, eligible: versions, next: secondVersions },
      { shares: [], revision: 0, eligible: secondVersions, next: [] },
    ]) } : round.repetition;
    const definition = WorkflowDefinitionV1Schema.parse({ ...starter,
      blocks: [{ ...visitor, body: visitor.body.map(block => block === round ? { ...round, repetition, body: [{ ...work, body, always }] } : block) }],
      finalOutput: { kind: 'result', producer: { blockId: visitor.id, scope: { kind: 'current' } }, path: ['visitor-finish'] },
    });
    const runId = 'builtin-run';
    const input = {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: address, winner: answer === 'not_now' ? 'results' : 'person', nextRound: 'ask', maxRounds: 2,
      shares: [50, 50], roundDays: 1, readingAfterDays: 1, endsAtMs,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: day, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    };
    const waiting = await h.run(definition, input, false, runId);
    const describeRows = () => h.store.list().map(({ blockId, lifecycle, reason, validationIssues }) => ({ blockId, lifecycle, reason, validationIssues }));
    expect(waiting, JSON.stringify({ waiting, rows: describeRows() })).toMatchObject({ state: 'waiting_for_review' });
    expect(h.store.list().find(row => row.blockId === 'visitor-read' && row.lifecycle === 'completed')?.result)
      .toMatchObject({ state: 'settled', split: { allocationRevision: started.allocationRevision } });
    expect(homeCalls).not.toContain(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1);
    expect(homeCalls).not.toContain(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1);
    const hold = h.store.list().find(row => row.lifecycle === 'waiting_for_review');
    if (!hold) throw new Error('Expected the issued visitor choice');
    expect(hold.blockId).toBe(answer === 'not_now' ? 'visitor-answer-next' : 'visitor-answer');
    await h.store.commitFact({ key: hold.key, lifecycle: 'completed', result: answer,
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });

    if (followup) {
      expect(await h.runRetained(runId), JSON.stringify(describeRows())).toMatchObject({ state: 'waiting_for_review' });
      const secondHold = h.store.list().find(row => row.blockId === 'visitor-answer' && row.lifecycle === 'waiting_for_review');
      if (!secondHold) throw new Error('Expected the second round choice');
      const project = async () => {
        const response = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' });
        if (!response.ok) throw new Error(JSON.stringify(response));
        const { run } = WorkflowRunGetResultV1Schema.parse(response.result);
        const rows = await Promise.all(h.store.list().map(row => h.store.readInvocationBindingRow(row.recordId)));
        return projectExperimentRun(run, rows.flatMap(row => row ? [row] : []));
      };
      await h.store.commitFact({ key: secondHold.key, lifecycle: 'completed', result: { choice: 'keep', versionId: 'new-page' },
        review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
      const applying = (await project()).visitors;
      expect(applying).not.toHaveProperty('keep');
      expect(applying?.rounds[1]).toMatchObject({ bestVersionId: 'challenger',
        results: [{ versionId: 'new-page', value: 0.6852, baseValue: 0.0921 }] });
      expect((await project()).visitors?.rounds[0]?.results?.[0]?.value).toBe(0.7);
      expect(await h.runRetained(runId), JSON.stringify(describeRows())).toMatchObject({ state: 'succeeded' });
      expect((await project()).visitors?.keep).toMatchObject({ versionId: 'new-page', state: 'confirmed' });
      expect(servingVersion).toBe('new-page');
      return;
    }
    const finished = await h.runRetained(runId);
    expect(finished, JSON.stringify({ finished, rows: describeRows() })).toMatchObject({ state: 'succeeded' });
    if (stopFailure) {
      const stop = h.store.list().filter(row => row.blockId === 'visitor-restore').at(-1);
      expect(stop).toMatchObject({
        lifecycle: 'failed', reason: stopFailure === 'allocation_changed' ? 'deployment_conflict' : 'deployment_unavailable',
      });
    }
    const lastRecord = h.store.list().filter(row => row.blockId === 'visitor-record').at(-1)?.result;
    if (restore) {
      expect(lastRecord).toMatchObject({ restore: { state: restore } });
      expect(finished.finalOutput).toMatchObject({ restore: { state: restore } });
      if (stopFailure) {
        const summary = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' });
        if (!summary.ok) throw new Error(JSON.stringify(summary));
        const { run } = WorkflowRunGetResultV1Schema.parse(summary.result);
        const rows = await Promise.all(h.store.list().filter(row => row.runId === runId)
          .map(row => h.store.readInvocationBindingRow(row.recordId)));
        expect(projectExperimentRun(run, rows.flatMap(row => row ? [row] : [])).visitors?.restore)
          .toMatchObject({ state: stopFailure === 'allocation_changed' ? 'superseded' : 'unconfirmed',
            code: stopFailure === 'allocation_changed' ? 'deployment_version_allocation_changed' : 'deployment_unavailable' });
      }
    } else {
      expect(lastRecord).not.toHaveProperty('restore');
    }
    await h.runRetained(runId);
    expect(homeCalls.filter(id => id === DEPLOYMENT_VERSION_STOP_ACTION_ID_V1)).toHaveLength(restore ? 1 : 0);
    expect(homeCalls.filter(id => id === DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1)).toHaveLength(typeof answer === 'object' && answer.choice === 'keep' ? 1 : 0);
    expect(h.scmRequests).toEqual([]);
  });

  it('forks the next visitor round from the checked live commit after reopening the Run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'visitor-round-checkout-'));
    onTestFinished(() => rm(directory, { force: true, recursive: true }));
    const repo = join(directory, 'repo');
    await mkdir(repo);
    runGit(repo, ['init', '-b', 'main']);
    runGit(repo, ['config', 'user.name', 'Visitor fixture']);
    runGit(repo, ['config', 'user.email', 'visitor@example.test']);
    await writeFile(join(repo, 'A'), 'original');
    runGit(repo, ['add', 'A']);
    runGit(repo, ['commit', '-m', 'Initial site']);
    const original = runGit(repo, ['rev-parse', 'HEAD']).trim();

    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'source' });
    const address = { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' } as const;
    const day = 86_400_000;
    const now = Date.now();
    const endsAtMs = now + 5 * day;
    const started: { revision: number; allocationRevision: number; round: number; testId: string; environmentId: string; key: string }[] = [];
    let checked = '';
    let checkout = '';
    let kept = 'A';
    let deployed = original;
    const servingVersion = (id: string) => {
      const files = runGit(repo, ['ls-tree', '--name-only', deployed]).trim().split('\n');
      return files.includes(id) ? id : 'A';
    };
    const h = harness({
      workSessionId: 'visitor-builder',
      projectDirectory: repo,
      originalCommittedRevision: original,
      bypassCommandApprovals: true,
      workspaceScm: {
        realizeWorktree: async ({ baseRef, displayName }) => {
          checkout = join(directory, displayName);
          runGit(repo, ['worktree', 'add', '-b', displayName, checkout, baseRef]);
          return { directory: checkout, checkoutRootPath: checkout, branchName: displayName };
        },
        verifyRecordedWorkspace: async (workspace) => {
          runGit(workspace.checkoutRootPath, ['rev-parse', '--verify', 'HEAD']);
          return 'available';
        },
      },
      session: async id => {
        if (id === 'visitor-check') {
          checked = runGit(checkout, ['rev-parse', 'HEAD']).trim();
          return { commit: checked, fallback: true, previews: [] };
        }
        expect(id).toBe('visitor-build');
        const additions = started.length === 0 ? ['B'] : ['C', 'D'];
        for (const name of additions) await writeFile(join(checkout, name), name);
        runGit(checkout, ['add', ...additions]);
        runGit(checkout, ['commit', '-m', 'New versions']);
        return { branch: runGit(checkout, ['branch', '--show-current']).trim(), base: 'main',
          title: 'Visitor previews', body: '', previewAddresses: additions.map(versionId => ({ versionId, address: 'https://site.test/' + versionId, name: versionId })) };
      },
      deploymentAction: async id => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        return { ok: true, environment, targetLinks: [] };
      },
      homeDomainAction: async ({ actionId, input }) => {
        switch (actionId) {
          case DEPLOYMENT_VERSION_START_ACTION_ID_V1: {
            deployed = checked;
            const round = started.length + 1;
            const split = { environmentId: address.environmentId, key: address.key, testId: 'allocation',
              round, revision: 10 * round, allocationRevision: 10 * round };
            started.push(split);
            return split;
          }
          case DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1:
            expect(input).toMatchObject({ versionId: 'B', expectedRevision: 10 });
            kept = 'B';
            return { ...started[0]!, revision: 11 };
          case DEPLOYMENT_VERSION_STOP_ACTION_ID_V1:
            expect(input).toMatchObject({ expectedRevision: 20, allocationRevision: 20 });
            return { ...started[1]!, revision: 21 };
          default:
            throw new Error(`Unexpected Home Action ${actionId}`);
        }
      },
    });

    // The deploy provider and Home are outside this run. Keep the starter's real builder,
    // check result and switch receipts, with test answers in place of waiting for visitors.
    const starter = builtin('improve-through-experiments');
    const visitor = starter.blocks.find(block => block.id === 'visitor-experiment');
    if (visitor?.kind !== 'group') throw new Error('Missing visitor experiment');
    const round = visitor.body.find(block => block.id === 'visitor-rounds');
    if (round?.kind !== 'loop') throw new Error('Missing visitor rounds');
    const work = round.body[0];
    if (work?.kind !== 'group') throw new Error('Missing visitor round');
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const iteration = { kind: 'iteration', field: 'index' } as const;
    const isRound = (index: number) => ({ kind: 'compare' as const, operator: 'eq' as const, left: iteration, right: literal(index) });
    const exists = (blockId: string, ...path: string[]) => ({ kind: 'exists' as const,
      value: { kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path } });
    const body = work.body.flatMap((block): typeof work.body => {
      switch (block.id) {
        case 'visitor-build':
          if (block.kind !== 'step') throw new Error('Missing visitor builder');
          return [{ ...block, onlyWhen: { kind: 'not', condition: isRound(2) }, input: [literal(address)] }];
        case 'visitor-check':
          if (block.kind !== 'step') throw new Error('Missing visitor checker');
          // The test answers as a Session, which the starter's background Role can't be.
          return [{ ...block, input: [literal(address)], execution: { ...block.execution, roleId: 'builder', executionTarget: { kind: 'session' } } }];
        case 'visitor-switch':
          if (block.kind !== 'action') throw new Error('Missing visitor switch');
          return [{ ...block, onlyWhen: exists('visitor-check', 'commit'), input: {
            serverId: literal(address.serverId), environmentId: literal(address.environmentId), key: literal(address.key),
            expectedRevision: literal(9), ruleId: literal('ordinary'), newVisitorsUntilMs: literal(now + day),
            resultOnMs: literal(now + 2 * day), endsAtMs: literal(endsAtMs),
            shares: literal([{ versionId: 'A', percent: 50 }, { versionId: 'B', percent: 50 }]),
          } }, {
            kind: 'wait', id: 'visitor-fixture-continue', name: 'Wait to continue the test', onlyWhen: isRound(0),
            document: { text: 'Continue the visitor experiment.', references: [], attachments: [] },
            choices: [{ id: 'continue', label: 'Continue' }],
          }];
        case 'visitor-keep':
          if (block.kind !== 'action') throw new Error('Missing visitor keep');
          return [{ ...block, onlyWhen: isRound(1), input: { serverId: literal(address.serverId),
            environmentId: literal(address.environmentId), key: literal(address.key), expectedRevision: literal(10), versionId: literal('B') } }];
        case 'visitor-restore':
          if (block.kind !== 'action') throw new Error('Missing visitor restore');
          return [{ ...block, onlyWhen: isRound(2), input: { serverId: literal(address.serverId),
            environmentId: literal(address.environmentId), key: literal(address.key), expectedRevision: literal(20), allocationRevision: literal(20) } }];
        default:
          return [];
      }
    });
    // Recording the round and its result at the Home are outside this run.
    const { always: _finish, ...experiment } = visitor;
    const { always: _record, ...roundWork } = work;
    const definition = WorkflowDefinitionV1Schema.parse({ ...starter,
      blocks: [{ ...experiment,
        body: visitor.body.map(block => block === round ? { ...round, body: [{ ...roundWork, body }] } : block) }],
      finalOutput: { kind: 'result', producer: { blockId: visitor.id, scope: { kind: 'current' } }, path: ['visitor-rounds'] },
    });
    const input = {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: address, winner: 'person', nextRound: 'ask', maxRounds: 2,
      shares: [50, 25, 25], roundDays: 1, readingAfterDays: 1, endsAtMs,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: day, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    };
    const runId = 'builtin-run';
    const describeRows = () => h.store.list().map(({ blockId, lifecycle, reason, validationIssues }) => ({ blockId, lifecycle, reason, validationIssues }));
    const waiting = await h.run(definition, input, false, runId);
    expect(waiting, JSON.stringify(describeRows())).toMatchObject({ state: 'waiting_for_review' });
    const hold = h.store.list().find(row => row.blockId === 'visitor-fixture-continue' && row.lifecycle === 'waiting_for_review');
    if (!hold) throw new Error('Expected the continue wait');
    expect(servingVersion('B')).toBe('B');
    await writeFile(join(checkout, 'unchecked'), 'not deployed');
    runGit(checkout, ['add', 'unchecked']);
    runGit(checkout, ['commit', '-m', 'An unchecked edit after going live']);
    await h.store.commitFact({ key: hold.key, lifecycle: 'completed', result: 'continue',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });

    // A fresh coordinator still has the preceding checkout's commit in the same repository.
    const finished = await h.runRetained(runId);
    expect(finished, JSON.stringify(describeRows())).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'visitor-restore' && row.lifecycle === 'completed')).toBeDefined();
    expect(started).toHaveLength(2);
    expect(runGit(repo, ['ls-tree', '--name-only', deployed]).trim().split('\n')).toEqual(['A', 'B', 'C', 'D']);
    expect(servingVersion(kept)).toBe('B');
  });
});
