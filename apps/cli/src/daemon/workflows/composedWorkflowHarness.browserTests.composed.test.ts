import { makeCheckWorkflowCallChain, negativeCheckRestartCases } from './composedWorkflowHarnessCases.composed.testkit';
import { readWorkflowRunStepSettingsV1, workflowRunUpdateRequestDigestV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { accountId, agentTarget, createDirectRunKeyFixture, currentness, leafLabel, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionId, sessionInputBoundary, sessionReadiness, step, unexpectedWorkflowDefinitions, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { workflowRunRevisionRecordIdV1, type WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createBrowserDaemonRuntimeActionExecutor } from '@/daemon/browser/actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '@/daemon/browser/control/broker';
import { createBrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import { createBrowserDaemonFeatureGate } from '@/daemon/browser/featureGate';
import { createBrowserRequestRulesOwner } from '@/daemon/browser/sidecar/requestRulesOwner';
import { workflowBrowserSessionId } from './workflowBrowserPreparation';
import { writeReviewedHar } from '@/daemon/browser/diagnostics/saveHar';
import type { BrowserSidecarCdpEventNotification, BrowserSidecarContextCaptureSurface } from '@/daemon/browser/sidecar/controlAdapter';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import * as fsPromises from 'node:fs/promises';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec, ActionIdSchema, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { bindProcessLogger, Logger } from '@/ui/logger';
import { WorkflowRunAddressedSummariesResultV1Schema, WorkflowRunStartRequestV1Schema, WorkflowRunSummariesRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


it.each(['inline', 'saved', 'suite', 'size default', 'size override', 'no suite size', 'one suite size', 'sized suite', 'serial sizes', 'helper', 'open failure', 'late open'] as const)('owns the Browser for an ordinary %s Workflow start', async (kind) => {
  const { captureWorkflowReviewV1 } = await import('@happier-dev/protocol/workflows/workflowReviewCaptureV1');
  const { createBrowserAutomationCdpAdapter } = await import('../browser/automation/adapters/cdp');
  type Query = import('../browser/automation/adapters/cdp').BrowserAutomationCdpPageQueryInput;
  const { createBrowserAutomationDaemonService } = await import('../browser/automation/service');
  const { createBrowserAutomationRoutes } = await import('../browser/automation/routes');
  const { readBrowserSurfaceSessionAccountIdV1 } = await import('@happier-dev/protocol/browser/session/surfaceId');
  const { createBrowserStoragePartitionOwner } = await import('../browser/storage/partitions');
  const { createBrowserProfileStore, deriveSessionBrowserProfileId } = await import('../browser/profiles/store');
  type BrowserCommand = import('@happier-dev/protocol/browser/control/v1').BrowserCommandV1;
  const directory = await projectDirectory();
  const requester = 'workflow-requester';
  const runId = randomUUID();
  const retryRunId = randomUUID();
  const sizedSuite = kind === 'sized suite' || kind === 'serial sizes';
  const singleSizeSuite = kind === 'one suite size';
  const savedDesktopSuite = singleSizeSuite || kind === 'no suite size';
  const desktop = { kind: 'custom', width: 900, height: 700 } as const;
  const phone = { kind: 'custom', width: 390, height: 844 } as const;
  const definitionId = randomUUID();
  const childPath = '.happier/workflows/captured.yaml';
  const childId = kind === 'no suite size' ? `repo:${childPath}` : randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const appUrl = 'https://ledger.test/';
  const scenario = { scenarioId: 'ledger', targetId: 'desktop', attempt: 1 };
  const draft = captureWorkflowReviewV1({
    kind: 'review', reviewId: 'review', reviewerId: 'tester', roundOrdinal: 1, scenarios: [scenario],
  }, {
    v: 1, targets: [{ targetId: 'desktop', kind: 'browser',
      ...(savedDesktopSuite ? { viewport: { width: desktop.width, height: desktop.height } }
        : sizedSuite || kind === 'size default' || kind === 'size override' ? { viewport: { width: phone.width, height: phone.height } } : {}) }], scenarios: [{ scenarioId: 'ledger', title: 'Ledger' }],
    recordings: [], notCovered: [],
    steps: [{ ...scenario, stepId: 'ready', occurrence: 1, title: 'Ledger ready', verdict: 'passed', verification: 'checked', moments: [],
      actions: [{ actionId: 'browser.automation.check', requestId: 'recorded-check', status: 'succeeded', input: {
        v: 1, automationRequestId: 'recorded-check', browserSessionId: 'recorded-session', viewId: 'recorded-view',
        navigationGeneration: 1, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'review' },
        actionKind: 'check', payload: { locator: 'text=Ready', expect: { kind: 'visible' } },
      } }],
    }],
  }).drafts[0]!.definition!;
  const rules = { v: 1, services: [{ id: 'ledger', name: 'Ledger', mode: 'answers', origins: ['https://ledger.test'], answers: [] }] };
  const setup = draft.blocks[0]!;
  if (setup.kind !== 'group') throw new Error('Expected captured setup');
  const openPage = setup.body[0]!;
  const checkPage = draft.blocks[1]!;
  if (openPage.kind !== 'action' || checkPage.kind !== 'action') throw new Error('Expected captured open and check');
  const secondPage = { ...openPage, id: 'second_page', input: {
    ...openPage.input, viewId: { kind: 'literal', value: 'authored-view' } as const,
  } };
  const helper: WorkflowDefinitionV1 = { version: 1, inputs: draft.inputs, defaults: {}, blocks: [setup] };
  const branch = { kind: 'loop', id: 'data', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'collect_outcomes',
    items: { kind: 'literal', value: [{ name: 'First cart' }, { name: 'Second cart' }] } }, body: [checkPage] } as const;
  const child: WorkflowDefinitionV1 = { ...draft, blocks: [{
    kind: 'action', id: 'rules', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, input: { rules: { kind: 'literal', value: rules } },
  }, ...(sizedSuite ? [setup, branch] : draft.blocks)] };
  // The host boundary returns an already approved checkout document and its byte digest.
  const approvedChild = kind === 'no suite size' ? await (async () => {
    const { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } = await import(
      '@happier-dev/protocol/workflows/workflowDocumentV1');
    expect(child).toMatchObject({ savedFrom: { reviewId: 'review', expectationId: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    const yaml = await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1, definition: child });
    const parsed = await parseWorkflowDocumentYamlIngressV1(yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return { workflow: childId, path: childPath, document: parsed.document, yaml,
      digest: createHash('sha256').update(yaml).digest('hex'), consent: 'trusted' as const };
  })() : undefined;
  const sizeMember = { kind: 'workflow', id: 'member', workflowRef: childId,
    input: { app_url: { kind: 'input', name: 'app_url' }, browser_size: { kind: 'item', field: 'value', path: ['emulation'] } },
    onFailure: { then: 'continue' },
  } satisfies WorkflowDefinitionV1['blocks'][number];
  const suiteSizeItems = [{ name: 'Phone', emulation: phone }, ...singleSizeSuite ? [] : [{ name: '900 x 700', emulation: desktop }]];
  const definition: WorkflowDefinitionV1 = sizedSuite || singleSizeSuite ? { ...draft, purpose: 'suite', inputs: [draft.inputs[0]!], blocks: [{
    kind: 'loop', id: 'sizes', repetition: {
      kind: 'items', items: { kind: 'literal', value: suiteSizeItems },
      execution: kind === 'serial sizes' ? 'sequential' : 'parallel', failurePolicy: 'collect_outcomes',
    },
    body: kind === 'serial sizes' ? [{
      kind: 'group', id: 'wrapped', body: [
        { kind: 'group', id: 'per-test', purpose: 'setup', body: [{
          kind: 'action', id: 'shared-reset', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
          input: { rules: { kind: 'literal', value: rules } },
        }] },
        sizeMember,
      ],
    }] : [sizeMember],
  }] } : kind === 'no suite size' ? { ...draft, purpose: 'suite', inputs: [draft.inputs[0]!], blocks: [{
    ...sizeMember, input: { app_url: sizeMember.input.app_url },
  }] } : kind === 'suite' ? { ...draft, purpose: 'suite', blocks: [
    setup,
    { kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [{
      kind: 'workflow', id: 'member', workflowRef: childId, input: { app_url: { kind: 'input', name: 'app_url' } },
    }] },
  ] } : kind === 'helper' ? { ...draft, blocks: [
    { kind: 'workflow', id: 'sign_in', workflowRef: childId, input: { app_url: { kind: 'input', name: 'app_url' } } },
    { ...checkPage, input: { ...checkPage.input, navigationGeneration: { kind: 'literal', value: 1 } } },
  ] } : kind === 'saved' ? { ...child, blocks: [child.blocks[0]!, setup, {
    ...checkPage, input: { ...checkPage.input, navigationGeneration: {
      kind: 'result', producer: { blockId: setup.id, scope: { kind: 'current' } },
      path: [openPage.id, 'events', 'last', 'navigationGeneration'],
    } },
  }, secondPage] }
    : kind === 'late open' ? { ...draft, blocks: [{ ...setup, body: [{ ...openPage, timeoutMs: 200 }] }, checkPage] } : child;
  const storage = createWorkflowRunStorageTestkit({ runId, accountId: requester, machineId, origin: { kind: 'direct' } });
  const retry = createWorkflowRunStorageTestkit({ runId: retryRunId, accountId: requester, machineId, origin: { kind: 'direct' } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => requester,
    storage: { execute: async (operation, options) => (operation.runId === retryRunId ? retry : storage).execute(operation, options) },
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Ledger' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId
        ? { sourceKey: childId, definitionId: childId, revision, definition: kind === 'helper' ? helper : child } : null,
    } }),
    admitProjectWorkspace: async () => ({ ok: true,
      ...(approvedChild ? { openRepository: async () => ({ get: async (workflow: string) => {
        expect(workflow).toBe(childId);
        return approvedChild;
      } }) } : {}),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
  });
  const source = kind === 'inline' ? { kind: 'inline', definition } as const : { kind: 'saved', definitionId, revision } as const;
  const context = { surface: kind === 'inline' ? 'ui' : 'cli', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  await expect(owner.execute({
    actionId: 'workflow.run.start',
    input: { runId, source, inputs: { app_url: appUrl, ...(kind === 'size override' ? { browser_size: desktop } : {}) } },
    context,
  })).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
  if (kind === 'saved' || kind === 'no suite size') {
    expect(definition).toHaveProperty('savedFrom');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: requester, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(storage.acceptedEnvelope()!),
    });
    if (opened.kind !== 'available') throw new Error(opened.kind);
    const { savedFrom: _rootOrigin, ...authored } = definition;
    const baseline = normalizeWorkflowIngress(authored);
    if (baseline.kind !== 'parsed') throw new Error(JSON.stringify(baseline.issues));
    expect(opened.content.authoredDefinition).toStrictEqual(baseline.definition);
    expect(opened.content.definition).not.toHaveProperty('savedFrom');
    if (kind === 'no suite size') {
      expect(opened.content.repositoryDigests).toEqual({ [childId]: approvedChild?.digest });
      expect(opened.content.frozenChildren[childId]).toBeDefined();
      expect(opened.content.frozenChildren[childId]).not.toHaveProperty('savedFrom');
    }
  }

  const profileRoot = join(directory, 'browser-storage');
  const profiles = createBrowserProfileStore({ storageRootDirectory: profileRoot,
    partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }) });
  const purge = vi.spyOn(profiles, 'purgeForSessionDeleted');
  const open = new Map<string, Extract<BrowserCommand, { kind: 'openView' }>>();
  const engines = new Set<string>();
  const closedAtPurge: boolean[] = [];
  let lateAnswer = false;
  const commands: BrowserCommand[] = [];
  const checks: Query[] = [];
  let retrying = false;
  const order: string[] = [];
  const broker = createBrowserDaemonControlBroker();
  broker.registerAdapter({
    adapterKind: 'chromiumSidecar', supportsOpenView: () => true, ownsView: ({ viewId }) => open.has(viewId),
    listViews: sessionId => [...open.values()].filter(view => view.browserSessionId === sessionId)
      .map(({ browserSessionId, viewId, target, platform }) => ({
        browserSessionId, viewId, target, platform, sourceId: viewId, adapterKind: 'chromiumSidecar', events: [],
      })),
    async dispatchCommand(command, scope) {
      commands.push(command);
      if (command.kind !== 'openView' && command.kind !== 'closeView') throw new Error('Unexpected Browser command');
      const { browserSessionId, viewId, commandId } = command;
      if (command.kind === 'openView') {
        if (sizedSuite) order.push(command.emulation?.kind === 'custom' ? String(command.emulation.width) : 'no size');
        const profileId = deriveSessionBrowserProfileId(browserSessionId);
        if (!engines.has(browserSessionId)) {
          engines.add(browserSessionId);
          profiles.register({ profileId, storageMode: 'ephemeral', owner: { kind: 'session', id: browserSessionId },
            cleanupOnSessionClose: true, beforePurge: async () => {
              closedAtPurge.push(![...open.values()].some(view => view.browserSessionId === browserSessionId));
              engines.delete(browserSessionId);
            } });
          await mkdir(profiles.resolveProfileDirectory(profileId), { recursive: true });
        }
        if (kind === 'open failure') return { v: 1, commandId, status: 'failed',
          error: { code: 'adapter_unavailable', message: 'Open failed', retryable: false } };
        if (kind === 'late open') {
          const signal = scope?.signal;
          if (!signal) throw new Error('Expected open deadline');
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
          // The remote Browser accepted this Open before the Action deadline fired.
          await new Promise<void>(resolve => setImmediate(resolve));
          lateAnswer = true;
        }
        open.set(viewId, command);
        if (kind === 'saved' && viewId === runId) open.set('popup', { ...command, viewId: 'popup' });
      } else {
        if (sizedSuite) {
          const closing = open.get(viewId)?.emulation;
          if (closing?.kind === 'custom') order.push('close ' + closing.width);
        }
        open.delete(viewId);
      }
      return { v: 1, commandId, status: 'dispatched', adapterKind: 'chromiumSidecar',
        events: command.kind === 'openView' ? [{
          kind: 'navigationCommitted', eventId: commandId, occurredAt: 1, browserSessionId, viewId,
          navigationGeneration: 1, currentUrl: appUrl,
        }] : [] };
    },
  });
  const hasOpenView = (id: string) => commands.some(command =>
    command.browserSessionId === id && 'viewId' in command && open.has(command.viewId));
  const openWhenRulesStopped: string[] = [];
  const rulesOwner = createBrowserRequestRulesOwner({ isOpen: hasOpenView, stop: async id => {
    if (hasOpenView(id)) openWhenRulesStopped.push(id);
  } });
  const rulesSet = vi.spyOn(rulesOwner, 'set');
  const control = createBrowserDaemonControlRoutes({ broker, profiles, requestRules: rulesOwner });
  const featureGate = createBrowserDaemonFeatureGate({
    env: { NODE_ENV: 'test' },
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
      features: { browser: { enabled: true, internal: { enabled: true }, sidecar: { enabled: true },
        viewTargets: { enabled: true }, automation: { enabled: true } } },
    }) }),
  });
  await featureGate.refresh();
  const met = kind !== 'inline';
  const openFailed = kind === 'open failure' || kind === 'late open';
  const automationService = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({ transport: {
    ownsView: ({ viewId }) => open.has(viewId),
    // Open reported generation 1; an independent navigation committed before this step.
    getNavigationGeneration: () => 2,
    dispatchControlCommand: async () => { throw new Error('Unexpected Browser automation navigation'); },
    dispatchPageQuery: async query => {
      checks.push(query);
      const emulation = open.get(query.viewId)?.emulation;
      const passed = met && (kind !== 'sized suite' || retrying || emulation?.kind !== 'custom' || emulation.width !== phone.width);
      return { ok: true, data: { check: { met: passed, expected: 'visible', observed: passed ? 'visible' : 'missing' } } };
    },
  } }) });
  const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({ control, featureGate,
    automation: createBrowserAutomationRoutes({ service: automationService }) });
  const action = {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) =>
      ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('Recorded Browser checks do not launch an Agent Run'); },
  };
  const automationRequestIds: string[] = [];
  const sessionInput = sessionInputBoundary();
  const run = (store: WorkflowRunStorageTestkit) => workflowDaemonProcess({ directory, storage: store, accountId: requester, sessionInput, action })({
    runId: store.run().id, attempt: 0, expectedRevision: store.run().revision, accountCurrentness: currentness,
    acceptedEnvelope: store.acceptedEnvelope()!,
  });
  const result = await run(storage).then(result => {
    for (const check of checks) {
      automationRequestIds.push(...automationService.getTimeline(check).entries.map(entry => entry.automationRequestId));
    }
    return result;
  });
  if (savedDesktopSuite) {
    try {
      expect(result).toMatchObject({ state: 'succeeded' });
      expect(commands.filter(command => command.kind === 'openView').map(command => command.emulation))
        .toEqual([singleSizeSuite ? phone : desktop]);
      if (singleSizeSuite) {
        const rows = storage.rows().map(({ index }) => openRowProgress(storage, index));
        expect(rows.flatMap(row => row.invocationPath.blockId === 'sizes' && row.frame?.source.kind === 'item'
          ? [row.frame.source.displayLabel] : [])).toEqual(['Phone']);
      }
    } finally { automationService.dispose(); }
    return;
  }
  if (sizedSuite) {
    try {
      const suiteOpens = commands.filter(command => command.kind === 'openView');
      expect(suiteOpens.map(command => command.emulation)).toEqual(kind === 'serial sizes' ? [phone, desktop]
        : expect.arrayContaining([phone, desktop]));
      expect(suiteOpens).toHaveLength(2);
      const summary = WorkflowRunAddressedSummariesResultV1Schema.parse(await owner.execute({
        actionId: WORKFLOW_RUN_SUMMARY_ACTION_ID_V1, input: { runIds: [runId] },
        context: { surface: 'rpc', authority: 'account_automation' },
      })).runSummaries[0];
      expect(summary?.memberResults?.map(({ blockId, row, outcome }) => [blockId, row, outcome])).toEqual([
        ['member', [{ blockId: 'sizes', index: 0 }], kind === 'serial sizes' ? 'passed' : 'failed'],
        ['member', [{ blockId: 'sizes', index: 1 }], 'passed'],
      ]);
      const rows = storage.rows().map(({ index }) => openRowProgress(storage, index));
      const labels = rows.flatMap(row => row.invocationPath.blockId === 'sizes' && row.frame?.source.kind === 'item'
        ? [row.frame.source.displayLabel] : []);
      expect(labels).toEqual(expect.arrayContaining(['Phone', '900 x 700']));
      expect(rows.filter(row => row.invocationPath.blockId === checkPage.id
        && row.invocationPath.scope.some(marker => marker.kind === 'iteration' && marker.blockId === 'sizes' && marker.index === 1))
        .map(row => row.invocationPath.scope.at(-1))).toEqual([
        { kind: 'iteration', blockId: 'data', index: 0 }, { kind: 'iteration', blockId: 'data', index: 1 },
      ]);
      if (kind === 'serial sizes') {
        expect(result).toMatchObject({ state: 'succeeded' });
        expect(order).toEqual(['390', 'close 390', '900', 'close 900']);
        expect(rows.filter(row => row.invocationPath.blockId === 'shared-reset')).toHaveLength(2);
      } else {
        expect(result).toMatchObject({ state: 'failed', reason: 'workflow_tests_failed' });
        await expect(owner.execute({
          actionId: 'workflow.run.start', input: { runId: retryRunId, source, inputs: { app_url: appUrl },
            testSelection: { kind: 'failed_in_run', runId } }, context,
        })).resolves.toMatchObject({ admission: 'created',
          testSelection: { tests: [{ blockId: 'member', scope: [{ kind: 'iteration', blockId: 'sizes', index: 0 }] }] } });
        retrying = true;
        await expect(run(retry)).resolves.toMatchObject({ state: 'succeeded' });
        expect(commands.slice(commands.indexOf(suiteOpens.at(-1)!) + 1).filter(command => command.kind === 'openView')
          .map(command => command.emulation)).toEqual([phone]);
      }
    } finally { automationService.dispose(); }
    return;
  }
  automationService.dispose();
  if (kind === 'size default' || kind === 'size override') {
    expect(commands.filter(command => command.kind === 'openView').map(command => command.emulation))
      .toEqual([kind === 'size default' ? phone : desktop]);
  }
  expect(result).toMatchObject(met && !openFailed ? { state: 'succeeded' } : { state: 'failed', reason: openFailed ? 'workflow_not_set_up' : 'workflow_tests_failed' });
  if (!met) expect(openRowProgress(storage, rowFor(storage, 'step_1')!).reason?.code).toBe('browser_check_not_met');
  const opens = commands.filter(command => command.kind === 'openView');
  const closes = commands.filter(command => command.kind === 'closeView');
  expect(opens).toHaveLength(kind === 'suite' ? 3 : kind === 'saved' ? 2 : 1);
  expect(opens[0]!.viewId).toBe(runId);
  const sessions = [...new Set(opens.map(command => command.browserSessionId))];
  expect(sessions).toHaveLength(kind === 'suite' ? 3 : 1);
  expect(sessions.every(sessionId => readBrowserSurfaceSessionAccountIdV1(sessionId) === requester)).toBe(true);
  expect(closes.map(command => command.viewId)).toEqual(kind === 'suite'
    ? [opens[1]!.viewId, opens[2]!.viewId, runId] : kind === 'saved'
      ? [runId, 'popup', 'authored-view'] : kind === 'open failure' ? [] : [runId]);
  expect(purge.mock.calls.map(([{ sessionId }]) => sessionId).toSorted()).toEqual(sessions.toSorted());
  expect(closedAtPurge).toEqual(sessions.map(() => true));
  for (const sessionId of sessions) {
    await expect(fsPromises.stat(profiles.resolveProfileDirectory(deriveSessionBrowserProfileId(sessionId))))
      .rejects.toMatchObject({ code: 'ENOENT' });
  }
  expect(open.size).toBe(0);
  expect(engines.size).toBe(0);
  expect(openWhenRulesStopped).toEqual([]);
  expect(lateAnswer).toBe(kind === 'late open');
  const checkedOpens = openFailed ? [] : kind === 'suite' ? opens.slice(1) : opens.slice(0, 1);
  expect(checks.map(check => [check.browserSessionId, check.viewId, check.navigationGeneration])).toEqual(checkedOpens
    .map(command => [command.browserSessionId, command.viewId, 2]));
  if (!openFailed && kind !== 'helper') {
    expect(rulesSet.mock.calls.map(([id]) => id)).toEqual(checks.map(check => check.browserSessionId));
  }
  const requests = [...commands.map(command => command.commandId), ...automationRequestIds];
  expect(new Set(requests).size).toBe(requests.length);
});

it.each(['refusal before verdict reply', 'refusal after verdict reply', 'Stop', 'shutdown'] as const)(
  'settles a retained answer recording with the Workflow verdict (%s)', async ordering => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const childId = randomUUID();
    const browserSessionId = workflowBrowserSessionId(runId, accountId);
    const origin = 'http://localhost:43719';
    const file = 'answers.har';
    const definition: WorkflowDefinitionV1 = {
      version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(), blocks: [
        { kind: 'group', id: 'setup', purpose: 'setup', body: [{
          kind: 'action', id: 'prepare', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, input: {
            rules: { kind: 'literal', value: { v: 1, services: [{
              id: 'outside', name: 'Outside', mode: 'passThrough', origins: [origin],
              record: { file, expectedHash: 'absent' },
            }] } },
          },
        }] },
        { kind: 'workflow', id: 'member', workflowRef: childId, input: {}, onFailure: { then: 'continue' } },
      ],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, sourceArtifactId: randomUUID(), definition, directory,
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId ? {
        sourceKey: childId, definitionId: childId, revision: { headerVersion: 1, bodyVersion: 1 },
        definition: { version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks: [step('request')] },
      } : null,
    });
    const home = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const execution = new AbortController();
    const worker = new AbortController();
    const claimSignal = AbortSignal.any([execution.signal, worker.signal]);
    const rules = createBrowserRequestRulesOwner({ isOpen: () => false, stop: async () => {} });
    const control = createBrowserDaemonControlRoutes({
      broker: createBrowserDaemonControlBroker(), requestRules: rules,
      saveReviewedHar: (review, context) => {
        expect(home.run().state).toBe('succeeded');
        if (ordering === 'refusal after verdict reply') execution.abort();
        if (ordering === 'shutdown') worker.abort();
        return writeReviewedHar({ ...review, rootPath: directory, signal: context.signal });
      },
    });
    const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({
      control, featureGate: { isEnabled: () => true, refresh: async () => {} },
    });
    const sessionInput = sessionInputBoundary({}, { onObserve: async () => {
      const recording = rules.forBrowser(browserSessionId)?.recording;
      if (!recording) throw new Error('Expected the setup action to retain an answer recording');
      const page = { targetId: 'target', sessionId: 'cdp' };
      let events: ((event: BrowserSidecarCdpEventNotification) => void) | undefined;
      let beforeNavigation: Parameters<NonNullable<BrowserSidecarContextCaptureSurface['subscribeBeforeNavigation']>>[0] | undefined;
      const capture = {
        resolvePageHandle: () => null,
        transport: { dispatchPageCommand: async () => ({ body: 'answer', base64Encoded: false }) },
        subscribeViewLifecycle: () => () => {},
        subscribeBeforeNavigation: (listener: NonNullable<typeof beforeNavigation>) => {
          beforeNavigation = listener;
          return () => { beforeNavigation = undefined; };
        },
        subscribeCdpEvents: (listener: NonNullable<typeof events>) => {
          events = listener;
          return () => { events = undefined; };
        },
      } satisfies BrowserSidecarContextCaptureSurface;
      const close = await recording.har.attach({ capture, matches: url => new URL(url).origin === origin,
        resolveInputControl: () => undefined });
      await beforeNavigation?.({ browserSessionId, viewId: 'view' }, page, {});
      events?.({ sessionId: page.sessionId, method: 'Network.requestWillBeSent', params: {
        requestId: 'request', timestamp: 1, wallTime: 1, request: { url: origin + '/outside', method: 'GET' },
      } });
      events?.({ sessionId: page.sessionId, method: 'Network.responseReceived', params: {
        requestId: 'request', response: { status: 200, headers: {} },
      } });
      events?.({ sessionId: page.sessionId, method: 'Network.loadingFinished', params: { requestId: 'request', timestamp: 2 } });
      await close();
      await recording.browserClosed(recording.har.count());
    } });
    const storage: Pick<WorkflowRunStorageTestkit, 'execute'> = {
      execute: async (...args) => {
        const [operation] = args;
        if (operation.operation !== 'transition' || operation.state !== 'succeeded') return home.execute(...args);
        expect(openRowProgress(home, rowFor(home, '$root')!).answerRecording).toMatchObject({ status: 'recording', count: 1 });
        if (ordering === 'Stop') {
          home.requestControl('cancelled');
          execution.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        }
        const verdict = await home.execute(...args);
        if (ordering === 'refusal before verdict reply') {
          expect(home.run().state).toBe('succeeded');
          execution.abort();
        }
        return verdict;
      },
    };
    const result = await workflowDaemonProcess({ directory, storage, sessionInput, action: {
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
      observeRun: async () => { throw new Error('Preparing a Browser does not launch a Run'); },
    } })({ runId, attempt: 0, expectedRevision: home.run().revision, acceptedEnvelope, accountCurrentness: currentness,
      signal: claimSignal, storageSignal: worker.signal });

    const state = ordering === 'Stop' ? 'cancelled' : 'succeeded';
    expect(result).toMatchObject({ state });
    expect(home.run().state).toBe(state);
    if (ordering === 'shutdown') expect(worker.signal.aborted).toBe(true);
    const bytes = readFile(join(directory, file), 'utf8');
    if (ordering === 'Stop' || ordering === 'shutdown') {
      await expect(bytes).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      expect(JSON.parse(await bytes).log.entries).toHaveLength(1);
      expect(openRowProgress(home, rowFor(home, '$root')!).answerRecording).toMatchObject({
        status: 'saved', file, serviceId: 'outside', count: 1,
      });
    }
  },
);

it.each(['mixed', 'setup only', 'loop', 'parallel', 'shared', 'thrown', 'standalone', 'reclaimed', 'cancelled', 'stopped'] as const)(
  'settles prepared Browser misses at the owning test boundary (%s)', async scenario => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const nextRunId = randomUUID();
    const definitionId = randomUUID();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const retry = createWorkflowRunStorageTestkit({ runId: nextRunId, machineId, origin: { kind: 'direct' } });
    const origin = 'http://localhost:43719';
    const address = origin + '/after';
    const message = 'Outside · GET ' + address;
    const browserIds = { missing: 'missing-browser', both: 'both-browser', shared: 'shared-browser' } as const;
    const prepare = (id: keyof typeof browserIds) => ({
      kind: 'action' as const, id: 'prepare-' + id, actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
      input: {
        browserSessionId: { kind: 'literal' as const, value: browserIds[id] },
        rules: { kind: 'literal' as const, value: { v: 1, services: [{ id: 'outside', name: 'Outside',
          mode: 'answers', origins: [origin], answers: [] }] } },
      },
    });
    const test = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
      version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks,
    });
    const children = {
      green: test([step('green-check')]),
      red: test([step('red-check')]),
      missing: test([prepare('missing'), step('missing-check')]),
      both: test([prepare('both'), step('both-check')]),
    };
    const childRefs = { green: randomUUID(), red: randomUUID(), missing: randomUUID(), both: randomUUID() };
    const member = (id: keyof typeof children) => ({
      kind: 'workflow' as const, id, workflowRef: childRefs[id], input: {}, onFailure: { then: 'continue' as const },
    });
    const membersInOrder = [member('green'), member('red'), member('missing'), member('both')];
    const blocks: WorkflowDefinitionV1['blocks'] = scenario === 'loop' ? [{
      kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [member('missing')],
    }] : scenario === 'parallel' ? [{
      kind: 'parallel', id: 'lanes', maxConcurrent: 2, failurePolicy: 'collect_outcomes',
      branches: [{ id: 'left', blocks: [member('missing'), step('release')] }, { id: 'right', blocks: [member('both')] }],
    }] : scenario === 'shared' || scenario === 'thrown' ? [
      { kind: 'group', id: 'setup', purpose: 'setup', body: [prepare('shared'), step('shared-request')] },
      scenario === 'shared' ? member('green') : step('red-check'),
    ] : scenario === 'setup only' ? [member('green'), member('missing')]
      : scenario === 'cancelled' ? [member('missing'), member('red'), {
        kind: 'wait', id: 'held', document: { text: 'Stop here', references: [], attachments: [] },
      }]
      : scenario === 'stopped' ? [member('missing'), member('red'), prepare('shared'), step('shared-request')]
      : scenario === 'reclaimed' ? [...membersInOrder.slice(0, -1), step('restart-check'), member('both')]
      : membersInOrder;
    const definition: WorkflowDefinitionV1 = scenario === 'standalone' ? children.missing
      : { ...test(blocks), purpose: 'suite',
        ...(scenario === 'cancelled' ? { alwaysAtEnd: [step('cleanup')] } : {}) };
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: { execute: async (operation, options) =>
        await (operation.runId === nextRunId ? retry : storage).execute(operation, options) },
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Prepared Browser suite' } }) },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
        readWorkflowDefinition: async ref => {
          if (ref.kind !== 'artifact') return null;
          const id = (Object.keys(children) as Array<keyof typeof children>).find(id => member(id).workflowRef === ref.artifactId);
          return id ? { sourceKey: ref.artifactId, definitionId: ref.artifactId, revision, definition: children[id] } : null;
        },
      } }),
      admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    const source = { kind: 'saved', definitionId, revision } as const;
    await owner.execute({ actionId: 'workflow.run.start', input: { runId, source }, context });

    // The managed process and its network request are the only Browser boundary fixtures.
    const open = new Set<string>();
    const rules = createBrowserRequestRulesOwner({ isOpen: id => open.has(id), stop: async id => { open.delete(id); } });
    const control = createBrowserDaemonControlRoutes({ broker: createBrowserDaemonControlBroker(), requestRules: rules });
    const featureGate = createBrowserDaemonFeatureGate({
      env: { NODE_ENV: 'test' },
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { browser: { enabled: true, internal: { enabled: true }, sidecar: { enabled: true },
          viewTargets: { enabled: true }, automation: { enabled: true } } },
      }) }),
    });
    await featureGate.refresh();
    const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({ control, featureGate });
    const action = {
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
      buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) =>
        ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
      observeRun: async () => { throw new Error('Preparing a Browser does not launch a Run'); },
    };
    let iteration = 0;
    const restart = new AbortController();
    const stop = new AbortController();
    const rightOpened = Promise.withResolvers<void>();
    const rightMayRequest = Promise.withResolvers<void>();
    const sessionInput = sessionInputBoundary({ 'red-check': 'failed', ...(scenario === 'parallel' ? {} : { 'both-check': 'failed' }) }, {
      onObserve: async label => {
        if (label === 'restart-check' && !restart.signal.aborted) {
          restart.abort(new Error('simulated_daemon_restart'));
          restart.signal.throwIfAborted();
        }
        if (label === 'release') {
          expect.soft([...open]).toEqual([browserIds.both]);
          rightMayRequest.resolve();
          return;
        }
        const id = label === 'missing-check' ? browserIds.missing : label === 'both-check' ? browserIds.both
          : label === 'shared-request' ? browserIds.shared : undefined;
        if (!id) return;
        const policy = rules.forBrowser(id);
        expect(policy).toBeDefined();
        open.add(id);
        if (scenario === 'parallel') {
          if (id === browserIds.both) {
            rightOpened.resolve();
            await rightMayRequest.promise;
          } else await rightOpened.promise;
        }
        if (scenario === 'loop' && iteration++ === 1 || scenario === 'parallel' && id === browserIds.both) return;
        expect(policy!.answerRequest({ method: 'GET', address: address + '?ignored=fixture' })).toEqual({ kind: 'block' });
        if (scenario === 'stopped' && id === browserIds.shared && !stop.signal.aborted) {
          storage.requestControl('cancel_requested');
          stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        }
      },
    });
    const claim = { runId, attempt: 0, expectedRevision: storage.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()! };
    const run = (options?: { attempt?: number; signal?: AbortSignal }) =>
      workflowDaemonProcess({ directory, storage, sessionInput, action })({
        ...claim, expectedRevision: storage.run().revision, ...options,
      });
    if (scenario === 'reclaimed') {
      await expect(run({ signal: restart.signal })).rejects.toThrow();
      expect(restart.signal.aborted).toBe(true);
      expect.soft(rowFor(storage, 'missing')).toMatchObject({ lifecycle: 'failed' });
      expect(rowFor(storage, 'both')).toBeUndefined();
    }
    if (scenario === 'cancelled') {
      await expect(run()).resolves.toMatchObject({ state: 'waiting_for_review' });
      storage.requestControl('cancel_requested');
      await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
        state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    }
    const reason = ['shared', 'standalone', 'thrown'].includes(scenario) ? 'browser_request_unanswered'
      : scenario === 'setup only' || scenario === 'loop' || scenario === 'parallel' ? 'workflow_not_set_up' : 'workflow_tests_failed';
    const state = scenario === 'cancelled' || scenario === 'stopped' ? 'cancelled' : 'failed';
    const result = await run(scenario === 'cancelled' ? { attempt: 1 } : scenario === 'stopped' ? { signal: stop.signal } : undefined);
    expect.soft(result).toMatchObject({ state, reason,
      ...(['shared', 'standalone', 'thrown', 'stopped'].includes(scenario) ? { reasonMessage: message } : {}) });
    expect.soft([...open]).toEqual([]);
    await expect.soft(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context }))
      .resolves.toMatchObject({ run: { state, ...(state === 'failed' ? { errorCode: reason } : {}) } });
    if (state === 'cancelled' || scenario === 'shared' || scenario === 'thrown' || scenario === 'standalone') {
      const root = rowFor(storage, '$root')!;
      await expect.soft(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: root.id }, context }))
        .resolves.toMatchObject({ invocation: { index: { lifecycle: state }, progress: {
          reason: { code: reason, ...(scenario === 'cancelled' ? {} : { message }) },
        } } });
    }
    if (scenario === 'thrown') {
      expect.soft(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['shared-request']);
      const row = rowFor(storage, 'red-check')!;
      await expect.soft(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: row.id }, context }))
        .resolves.toMatchObject({ invocation: { index: { lifecycle: 'failed' }, progress: {
          reason: { code: 'browser_request_unanswered', message },
        } } });
    }
    const members = scenario === 'loop' ? [
      { blockId: 'missing', row: [{ blockId: 'matrix', index: 0 }], outcome: 'not_set_up' },
      { blockId: 'missing', row: [{ blockId: 'matrix', index: 1 }], outcome: 'passed' },
    ] : scenario === 'parallel' ? [{ blockId: 'missing', outcome: 'not_set_up' }, { blockId: 'both', outcome: 'passed' }]
      : scenario === 'shared' ? [{ blockId: 'green', outcome: 'passed' }]
      : scenario === 'setup only' ? [{ blockId: 'green', outcome: 'passed' }, { blockId: 'missing', outcome: 'not_set_up' }]
      : scenario === 'mixed' || scenario === 'reclaimed' ? [
        { blockId: 'green', outcome: 'passed' }, { blockId: 'red', outcome: 'failed' },
        { blockId: 'missing', outcome: 'not_set_up' }, { blockId: 'both', outcome: 'failed' },
      ] : undefined;
    if (members) {
      await expect.soft(owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] },
        context: { surface: 'rpc', authority: 'account_automation' } }))
        .resolves.toMatchObject({ runSummaries: [{ memberResults: members }] });
    }
    for (const [id, code] of [['missing', 'browser_request_unanswered'], ['both', 'workflow_tests_failed']] as const) {
      if (!members?.some(item => item.blockId === id && item.outcome !== 'passed')) continue;
      const row = rowFor(storage, id)!;
      await expect.soft(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: row.id }, context }))
        .resolves.toMatchObject({ invocation: { index: { lifecycle: 'failed' }, progress: { reason: { code, message } } } });
    }
    if (scenario === 'setup only') {
      await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId: nextRunId, source,
        testSelection: { kind: 'failed_in_run', runId } }, context })).resolves.toMatchObject({
        testSelection: { tests: [{ blockId: 'missing', scope: [] }] },
      });
    }
  },
);

it.each([
  { path: 'top-level test live', purpose: 'test', met: false, fails: true, recovery: false },
  { path: 'top-level test live (met)', purpose: 'test', met: true, fails: false, recovery: false },
  { path: 'ordinary Workflow live', met: false, fails: false, recovery: false },
  { path: 'top-level test after daemon restart', purpose: 'test', met: false, fails: true, recovery: true },
  { path: 'top-level test after daemon restart (met)', purpose: 'test', met: true, fails: false, recovery: true },
  { path: 'ordinary Workflow after daemon restart', met: false, fails: false, recovery: true },
  ...negativeCheckRestartCases.map(fixture => ({ ...fixture, met: false, recovery: true,
    ...(fixture.callers.length === 0 ? { purpose: 'test' as const } : {}) })),
] satisfies readonly {
  path: string; purpose?: 'test'; met: boolean; fails: boolean; recovery: boolean;
  callers?: readonly WorkflowDefinitionV1['purpose'][]; pauseForReview?: boolean;
}[])('settles a Browser check $path', async test => {
  const { met, fails, recovery } = test;
  const purpose = 'purpose' in test ? test.purpose : undefined;
  const callers = 'callers' in test ? test.callers : [];
  const pauseForReview = 'pauseForReview' in test && test.pauseForReview;
  const state = fails ? 'failed' : 'succeeded';
  const directory = await projectDirectory();
  const runId = randomUUID();
  const actionId = 'browser.automation.check';
  const request = {
    v: 1, automationRequestId: 'check-request', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'check', payload: { locator: 'text=Ready', expect: { kind: 'visible' } },
  };
  const check = { met, expected: 'visible', observed: met ? 'visible' : 'missing' };
  const browserResult = {
    v: 1, automationRequestId: request.automationRequestId, status: 'succeeded', durationMs: 1,
    adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
    navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
    check,
  };
  const definition: WorkflowDefinitionV1 = {
    version: 1, ...(purpose ? { purpose } : {}), inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'action', id: 'check', actionId, ...(pauseForReview ? { pauseForReview } : {}),
      input: Object.fromEntries(Object.entries(request).map(([key, value]) => [key, { kind: 'literal', value }])) }],
    alwaysAtEnd: [step('cleanup')],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, ...makeCheckWorkflowCallChain(definition, callers),
    authenticatedStarterV1: { requestRef: 'start-browser-check', requester: { serverId: 'server-1', accountId } },
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary();
  const runtimeActionExecute = vi.fn(async () => browserResult);
  let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
  const artifactId = 'browser-check-approval';
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute,
    approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
    approvalsGet: async () => approval,
    approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
    isApprovalExecutionOriginCurrent: async () => true,
  });
  const account = { serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: accountId };
  const lost = 'simulated_daemon_loss_while_waiting_for_browser_check_approval';
  const process = () => workflowDaemonProcess({ directory, storage, sessionInput, action: {
    executor,
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), ...account,
      ...(recovery ? { actionsSettings: ActionsSettingsV1Schema.parse({
        v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
      }) } : { bypassApprovals: true }),
    }),
    observeApproval: async () => { throw new Error(lost); },
    observeRun: async () => { throw new Error('A browser check does not launch a Run'); },
  } });
  const coordinate = (daemon: ReturnType<typeof process>) => daemon({ runId, attempt: 0,
    expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope });
  if (recovery) {
    await expect(coordinate(process())).rejects.toThrow(lost);
    expect(rowFor(storage, 'check')?.lifecycle).toBe('waiting_for_approval');
    expect(runtimeActionExecute).not.toHaveBeenCalled();
    await expect(executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
      { ...account, surface: 'ui', authority: 'present_user' })).resolves.toMatchObject({ ok: true });
    expect(approval).toMatchObject({ execution: { ok: true, result: { check } } });
    const observer = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId,
      observeSession: async () => { throw new Error('A Browser Action does not use a Session reply'); },
      cancelSession: async () => { throw new Error('A nonterminal Run does not cancel its Session'); },
      actionExecutor: { execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, ...account }) },
    });
    await createWorkflowRunRecoveryReader({
      accountId, machineId,
      storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
        ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] } : storage.execute(operation, options) },
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }), reconcileInvocation: observer,
    })('reconnect');
    // Read the Browser fact before a replacement coordinator can do anything with it.
    const recovered = rowFor(storage, 'check')!;
    expect(recovered.lifecycle).toBe(state === 'failed' ? 'failed' : 'completed');
    const progress = openRowProgress(storage, recovered);
    expect(progress.review).toBeUndefined();
    expect(progress.result).toMatchObject({ check });
    expect(progress.reason?.code).toBe(state === 'failed' ? 'browser_check_not_met' : undefined);
  }
  const result = await coordinate(process());

  expect(runtimeActionExecute).toHaveBeenCalledOnce();
  expect(sessionInput.enqueue.mock.calls.map(([input]) => leafLabel(input.text))).toEqual(['cleanup']);
  expect.soft(result).toMatchObject(state === 'failed' ? { state, reason: 'workflow_tests_failed' } : { state });
  const row = rowFor(storage, 'check')!;
  expect.soft(row.lifecycle).toBe(state === 'failed' ? 'failed' : 'completed');
  const progress = openRowProgress(storage, row);
  expect.soft(progress.result).toMatchObject({ check });
  expect(progress.reason?.code).toBe(state === 'failed' ? 'browser_check_not_met' : undefined);
});

it('starts the unassigned locator repair in a fresh Codex Session for the Run requester', async () => {
  const { WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1,
    WORKFLOW_RUN_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { ExternalActionTargetV1Schema } = await import('@happier-dev/protocol/actions/externalActionTargetV1');
  const { workflowLocatorRepairSearchRunIdV1 } = await import('@happier-dev/protocol/workflows/workflowLocatorRepairV1');
  const directory = await projectDirectory();
  const runId = randomUUID();
  const searchId = workflowLocatorRepairSearchRunIdV1(runId);
  const definitionId = randomUUID();
  const testId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const request = { v: 1, automationRequestId: 'old-save', browserSessionId: 'ledger', viewId: 'ledger',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'click', timeoutMs: 1000, payload: { locator: { kind: 'css', selector: '#save' } } };
  const test: WorkflowDefinitionV1 = { version: 1, purpose: 'test', inputs: [], defaults: {}, blocks: [{
    kind: 'action', id: 'save', actionId: 'browser.automation.click',
    input: Object.fromEntries(Object.entries(request).map(([field, value]) => [field, { kind: 'literal', value }])),
  }] };
  const definition: WorkflowDefinitionV1 = { ...test, purpose: 'suite', blocks: [
    { kind: 'workflow', id: 'test', workflowRef: testId, input: {} },
  ] };
  const saved = { definitionId, revision, definition, metadata: { title: 'Ledger' }, access: 'owner' as const };
  const project = { machineId, directory };
  const requester = { serverId: 'home', accountId: 'ledger-requester' };
  const context = { surface: 'ui' as const, authority: 'present_user' as const, bypassApprovals: true,
    runtimeAccountId: requester.accountId,
    callerPermissionMode: 'safe-yolo' as const, externalActionTarget: { kind: 'machine' as const, machineId, project },
    actionRequestAttributionV1: { requestRef: 'ledger-repair', requester, persona: { serverId: 'home', sessionId: 'author-session' }, origin: null } };
  const codex = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const red = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const search = createWorkflowRunStorageTestkit({ runId: searchId, machineId, origin: { kind: 'direct' } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: async (operation, options) => {
      const id = operation.operation === 'list' ? operation.request.runId : 'runId' in operation ? operation.runId : undefined;
      return (id === searchId ? search : red).execute(operation, options);
    } },
    definitions: { get: async () => saved },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async ({ context: startContext }) => ({ effects: {
      resolveTargetAvailability: async () => true,
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === testId
        ? { definition: test, sourceKey: testId } : null,
      readScheduledRoleManagedDefaults: async () => ({
        personalProjectDefaults: { defaultAgentTarget:
          startContext.actionRequestAttributionV1?.requester?.accountId === requester.accountId ? codex : agentTarget },
      }),
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner });
  let canOpenSavedTest = false;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    workflowAction: actions,
    executeOrdinaryChildAction: async ({ actionId, input, context: childContext }) => {
      ExternalActionTargetV1Schema.parse(childContext.externalActionTarget);
      if (actionId === WORKFLOW_DEFINITION_GET_ACTION_ID_V1) {
        expect(childContext.actionRequestAttributionV1?.requester).toEqual(requester);
        if (!canOpenSavedTest) return { ok: false, errorCode: 'run_access_denied', error: 'run_access_denied' };
        return { ok: true, result: input.definitionId === testId ? { ...saved, definitionId: testId, definition: test } : saved };
      }
      if (actionId !== WORKFLOW_RUN_START_ACTION_ID_V1) throw new Error('Unexpected repair Action');
      return { ok: true, result: await owner.execute({ actionId, input: WorkflowRunStartRequestV1Schema.parse(input), context: childContext }) };
    },
    runtimeActionExecute: async () => ({
      v: 1, automationRequestId: request.automationRequestId, status: 'failed', errorCode: 'selector_not_found', durationMs: 1,
      adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
      navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
    }),
  });
  const claim = (storage: WorkflowRunStorageTestkit) => ({ runId: storage.run().id, attempt: 0,
    expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()! });
  await owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, context,
    input: { runId, source: { kind: 'inline', sourceArtifactId: definitionId, definition }, executionTarget: { kind: 'session' } } })
    .catch(error => { throw new Error(JSON.stringify(error)); });
  await expect(workflowDaemonProcess({ directory, storage: red, action: { executor,
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('The Browser click does not start a Run'); },
  } })(claim(red))).resolves.toMatchObject({ state: 'failed' });
  const occurrence = rowFor(red, 'save')!;
  expect(openRowProgress(red, occurrence).reason?.code).toBe('selector_not_found');
  const input = { runId, occurrences: [occurrence.id] };
  await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, {
    ...context, runtimeAccountId: accountId,
    actionRequestAttributionV1: { ...context.actionRequestAttributionV1, requester: { ...requester, accountId } },
  })).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
  await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context))
    .resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
  canOpenSavedTest = true;
  const started = await executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context);
  if (!started.ok) throw new Error(JSON.stringify(started));
  expect(started.result).toMatchObject({ run: { id: searchId } });

  const launch = vi.fn(raw => SpawnDaemonSessionRequestSchema.parse(raw));
  sessionReadiness.start = raw => {
    launch(raw);
    return { type: 'success', sessionId: 'codex-search', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
    } };
  };
  const searchInput = sessionInputBoundary({}, { sessionId: 'codex-search' });
  searchInput.observe.mockImplementation(async request => {
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId: request.sessionId, localId: request.localId,
      result: { kind: 'final_text', text: JSON.stringify({ repairs: [{ occurrence: occurrence.id, noRepair: 'No replacement.' }] }) } };
  });
  await expect(workflowDaemonProcess({ directory, storage: search, sessionInput: searchInput })(claim(search)))
    .resolves.toMatchObject({ state: 'succeeded' });
  expect(launch.mock.results.map(result => result.value)).toEqual([
    expect.objectContaining({ backendTarget: expect.objectContaining({ backendId: 'codex' }), permissionMode: 'read-only' }),
  ]);
});

it.each([
  ['failed', 'selector_not_found', false],
  ['failed', 'selector_ambiguous', true],
  ['timed_out', 'timed_out', false],
  ['stale', 'stale_navigation', false],
  ['policy_denied', 'blocked_by_policy', false],
  ['unsupported', 'unsupported_action', false],
] as const)('settles a Browser click with status %s and reason %s (continue: %s)', async (status, errorCode, continueOnFailure) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const actionId = 'browser.automation.click';
  const request = {
    v: 1, automationRequestId: 'check-request', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'click', timeoutMs: 1000, payload: { locator: 'text=Save filter' },
  };
  const browserResult = {
    v: 1, automationRequestId: request.automationRequestId, status, errorCode, durationMs: 1,
    adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
    navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
  };
  const definition: WorkflowDefinitionV1 = {
    version: 1, ...(continueOnFailure ? {} : { purpose: 'test' as const }), inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'action', id: 'click', actionId,
      ...(continueOnFailure ? { onFailure: { then: 'continue' as const } } : {}),
      input: Object.fromEntries(Object.entries(request).map(([key, value]) => [key, { kind: 'literal', value }])) }],
    alwaysAtEnd: [step('cleanup')],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary();
  const runtimeActionExecute = vi.fn(async () => browserResult);
  const coordinate = workflowDaemonProcess({ directory, storage, sessionInput, action: {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('A browser click does not launch a Run'); },
  } });
  const result = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
    accountCurrentness: currentness, acceptedEnvelope });

  expect(runtimeActionExecute).toHaveBeenCalledOnce();
  expect(sessionInput.enqueue.mock.calls.map(([input]) => leafLabel(input.text))).toEqual(['cleanup']);
  expect.soft(result).toMatchObject({ state: continueOnFailure ? 'succeeded' : 'failed' });
  const row = rowFor(storage, 'click')!;
  expect.soft(row.lifecycle).toBe('failed');
  const progress = openRowProgress(storage, row);
  expect.soft(progress.result).toMatchObject({ status, errorCode });
  expect(progress.reason?.code).toBe(errorCode);
});

it.each([
  ['mixed tests', 'plain'], ['mixed tests', 'e2ee'],
  ['shared setup', 'plain'], ['shared setup', 'e2ee'],
  ['loop', 'plain'], ['cleanup only', 'plain'], ['inline cleanup only', 'plain'],
  ['empty selection', 'plain'], ['standalone', 'plain'], ['standalone empty', 'plain'],
  ['passed', 'plain'], ['stopped before a step', 'plain'],
] as const)(
  'settles and reopens the authored QA result: %s (%s)', async (scenario, mode) => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const childRefs = { red: randomUUID(), unready: randomUUID(), green: randomUUID() };
    const child = (id: keyof typeof childRefs) => ({
      kind: 'workflow', id, workflowRef: childRefs[id], input: {}, onFailure: { then: 'continue' },
    } as const);
    const test = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
      version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks,
    });
    const checkTitle = 'Private authored check H4';
    const setupTitle = 'Private authored setup step H4';
    const setup = { kind: 'group', id: 'setup', purpose: 'setup', body: [step('readiness', { name: setupTitle })] } as const;
    const children = {
      red: test([step('check', { name: checkTitle })]),
      unready: test([setup, step('unreached')]),
      green: test([step('green')]),
    };
    const blocks: WorkflowDefinitionV1['blocks'] = scenario === 'mixed tests' ? [child('red'), child('unready'), child('green')]
      : scenario === 'shared setup' ? [setup, child('green')]
      : scenario === 'loop' ? [{ kind: 'loop', id: 'loop',
        repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [child('red')] }]
      : scenario === 'empty selection' ? [{ ...child('green'), onlyWhen: {
        kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 2 },
      } }]
      : [child('green')];
    const cleanup = step('cleanup');
    const definition: WorkflowDefinitionV1 = scenario === 'standalone' ? children.red
      : scenario === 'passed' || scenario === 'stopped before a step' ? children.green
      : scenario === 'standalone empty' ? { ...test([{ ...step('unreached'), runWhen: 'failure' }]), alwaysAtEnd: [cleanup] }
      : scenario === 'inline cleanup only' ? { ...test([...blocks, { ...cleanup, runWhen: 'always' }]), purpose: 'suite' }
      : { ...test(blocks), purpose: 'suite', alwaysAtEnd: [cleanup] };
    const keyFixture = await createDirectRunKeyFixture(mode);
    const { runCrypto, keyCensus } = await keyFixture.prepare(runId, 3);
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, runCrypto,
      readWorkflowDefinition: async ref => {
        if (ref.kind !== 'artifact') return null;
        const key = (Object.keys(childRefs) as Array<keyof typeof childRefs>).find(key => childRefs[key] === ref.artifactId);
        return key ? { sourceKey: ref.artifactId, definition: children[key] } : null;
      },
    });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
    const readSummary = async (storagePort: Parameters<typeof createWorkflowRunActionOwner>[0]['storage'] = storage) => await createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: storagePort, definitions: { get: vi.fn() },
      resolveEncryption: async () => keyFixture.encryption,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    }).execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] },
      context: { surface: 'rpc', authority: 'account_automation' } });
    if (scenario === 'stopped before a step') {
      await storage.execute({ operation: 'cancel', runId, expectedRevision: storage.run().revision });
      expect(storage.run().state).toBe('cancelled');
      expect(storage.rows()).toEqual([]);
      await expect(readSummary()).resolves.toEqual({ runSummaries: [{ runId, purpose: 'test', outcome: 'not_run', at: storage.run().finishedAt }] });
      return;
    }
    const sessionInput = sessionInputBoundary({
      ...(scenario === 'mixed tests' || scenario === 'standalone' ? { check: 'failed' } : {}),
      ...(scenario === 'shared setup' || scenario === 'mixed tests' ? { readiness: 'failed' } : {}),
      ...(scenario === 'cleanup only' || scenario === 'inline cleanup only' ? { cleanup: 'failed' } : {}),
    });
    if (scenario === 'loop') sessionInput.observe.mockResolvedValueOnce({
      ok: true, sessionId, localId: 'check', result: { kind: 'failed', message: 'First iteration failed' },
    });
    const result = await workflowDaemonProcess({ directory, storage, sessionInput, encryption: keyFixture.encryption })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: keyFixture.encryption.witness, acceptedEnvelope,
    });
    const expected = scenario === 'passed' ? { state: 'succeeded' } : scenario === 'cleanup only' || scenario === 'inline cleanup only' ? { state: 'succeeded', completedWithFailures: true }
      : scenario === 'empty selection' || scenario === 'standalone empty' ? { state: 'skipped', reason: 'no_matching_tests' }
      : { state: 'failed', reason: scenario === 'shared setup' ? 'workflow_not_set_up' : 'workflow_tests_failed' };
    const { settledTerminalCustody, ...durableOutcome } = result;
    expect(settledTerminalCustody).toBe(true);
    expect(durableOutcome).toMatchObject(expected);
    const reopened = await storage.execute({ operation: 'get', runId });
    expect(reopened).toMatchObject({ run: { state: expected.state, ...('reason' in expected ? { errorCode: expected.reason } : {}) } });
    if (!('reason' in expected)) expect(storage.run().errorCode).toBeUndefined();
    const replacement = sessionInputBoundary();
    await expect(workflowDaemonProcess({ directory, storage, sessionInput: replacement, encryption: keyFixture.encryption })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: keyFixture.encryption.witness, acceptedEnvelope,
    })).resolves.toEqual(durableOutcome);
    expect(replacement.enqueue).not.toHaveBeenCalled();
    await expect(storage.execute({ operation: 'get', runId })).resolves.toEqual(reopened);
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage, definitions: { get: vi.fn() },
      resolveEncryption: async () => keyFixture.encryption,
      prepareWorkspace: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.wait', input: { runId, timeoutSeconds: 1 },
      context: { surface: 'rpc', authority: 'account_automation' },
    })).resolves.toMatchObject({ observation: 'terminal', run: storage.run() });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(
      scenario === 'mixed tests' ? ['check', 'readiness', 'green', 'cleanup']
        : scenario === 'shared setup' ? ['readiness', 'cleanup'] : scenario === 'passed' ? ['green'] : scenario === 'loop' ? ['check', 'check', 'cleanup']
        : scenario === 'empty selection' || scenario === 'standalone empty' ? ['cleanup']
        : scenario === 'standalone' ? ['check'] : ['green', 'cleanup']);
    if (scenario === 'mixed tests' || scenario === 'shared setup') {
      const progressFor = (id: string) => openRowProgress(storage, rowFor(storage, id, runCrypto)!, runCrypto);
      expect(progressFor('readiness').reason).toMatchObject({
        code: 'session_input_failed', message: 'Provider rejected the required step input',
      });
      expect(progressFor('setup').reason?.code).toBe('workflow_not_set_up');
      if (scenario === 'shared setup') expect(rowFor(storage, 'green', runCrypto)).toBeUndefined();
      else expect(progressFor('unready').reason?.code).toBe('workflow_not_set_up');
      const at = storage.run().finishedAt;
      const member = (blockId: keyof typeof childRefs, outcome: string) =>
        ({ blockId, outcome, workflowRef: childRefs[blockId], at,
          ...(outcome === 'not_run' ? {} : { invocationId: rowFor(storage, blockId, runCrypto)!.id }),
          ...(outcome === 'failed' ? { errorCode: 'workflow_tests_failed', failedStepTitle: checkTitle, failedStepInvocationId: rowFor(storage, 'check', runCrypto)!.id } : {}),
          ...(outcome === 'not_set_up' ? { errorCode: 'workflow_not_set_up', failedStepTitle: setupTitle, failedStepInvocationId: rowFor(storage, 'readiness', runCrypto)!.id } : {}),
        });
      const reads = vi.fn(async (...args: Parameters<typeof storage.execute>) => await storage.execute(...args));
      const home = 'http://workflow-home.test';
      const transport = mode === 'e2ee' ? vi.spyOn(axios, 'post').mockClear().mockImplementation(async (url, body: unknown) => {
        expect(url).toBe(home + WORKFLOW_RUN_STORAGE_HTTP_PATH);
        expect(body).toEqual({ operation: 'summaries', request: { runIds: [runId] }, pageByteLimit: expect.any(Number) });
        if (typeof body !== 'object' || body === null || !('request' in body)
          || !('pageByteLimit' in body) || typeof body.pageByteLimit !== 'number') throw new Error('Invalid storage request');
        const data = await reads({ operation: 'summaries', request: WorkflowRunSummariesRequestV1Schema.parse(body.request),
          pageByteLimit: body.pageByteLimit });
        expect(data).toMatchObject({ acceptedEnvelopesByRunId: { [runId]: acceptedEnvelope } });
        for (const title of [checkTitle, setupTitle]) {
          expect(JSON.stringify(body)).not.toContain(title);
          expect(JSON.stringify(data)).not.toContain(title);
        }
        return { data };
      }) : undefined;
      const logPath = join(directory, 'summary.log');
      let restoreLogger: (() => void) | undefined;
      if (transport) {
        const oldLogLevel = process.env.HAPPIER_LOG_LEVEL;
        process.env.HAPPIER_LOG_LEVEL = 'debug';
        const capturedLogger = new Logger({ logFilePath: logPath, allowDangerousRemoteLogging: false, pruneCurrentProcessLogs: false });
        if (oldLogLevel === undefined) delete process.env.HAPPIER_LOG_LEVEL;
        else process.env.HAPPIER_LOG_LEVEL = oldLogLevel;
        restoreLogger = bindProcessLogger(capturedLogger);
        capturedLogger.debug('Reading encrypted Run summaries');
      }
      try {
        await expect(readSummary(transport ? createWorkflowRunStorageClient({ token: 'test-token', serverHttpBaseUrl: home })
          : { execute: reads })).resolves.toEqual({ runSummaries: [{ runId, purpose: 'suite', at: storage.run().finishedAt,
          outcome: scenario === 'mixed tests' ? 'failed' : 'not_set_up',
          errorCode: expected.reason, failedStepTitle: scenario === 'mixed tests' ? checkTitle : setupTitle,
          failedStepInvocationId: rowFor(storage, scenario === 'mixed tests' ? 'check' : 'readiness', runCrypto)!.id,
          memberResults: scenario === 'mixed tests'
            ? [member('red', 'failed'), member('unready', 'not_set_up'), member('green', 'passed')]
            : [member('green', 'not_run')],
        }] });
      } finally {
        restoreLogger?.();
      }
      if (transport) {
        expect(transport).toHaveBeenCalledTimes(1);
        const log = await readFile(logPath, 'utf8');
        expect(log).toContain('Reading encrypted Run summaries');
        expect(log).not.toContain(checkTitle);
        expect(log).not.toContain(setupTitle);
      }
      expect(reads.mock.calls.map(([operation]) => operation.operation)).toEqual(['summaries']);
    }
    if (scenario === 'passed') {
      await expect(readSummary()).resolves.toEqual({ runSummaries: [{ runId, purpose: 'test', outcome: 'passed', at: storage.run().finishedAt }] });
    }
    if (scenario === 'standalone') {
      await expect(readSummary()).resolves.toEqual({ runSummaries: [{
        runId, purpose: 'test', outcome: 'failed', errorCode: 'workflow_tests_failed', failedStepTitle: checkTitle, at: storage.run().finishedAt,
        failedStepInvocationId: rowFor(storage, 'check')!.id,
      }] });
    }
    if (scenario === 'loop') {
      const rows = storage.rows().filter(({ index }) => openRowProgress(storage, index).invocationPath.blockId === 'red');
      expect(rows.map(({ index }) => index.lifecycle)).toEqual(['failed', 'completed']);
      await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] },
        context: { surface: 'rpc', authority: 'account_automation' },
      })).resolves.toMatchObject({ runSummaries: [{ memberResults: [
        { blockId: 'red', row: [{ blockId: 'loop', index: 0 }], outcome: 'failed',
          errorCode: 'workflow_tests_failed', failedStepTitle: checkTitle },
        { blockId: 'red', row: [{ blockId: 'loop', index: 1 }], outcome: 'passed' },
      ] }] });
    }
  },
);

it.each([
  { scenario: 'lower the limit', initial: 2, edited: 1, nextTimeout: 1_000, attempts: 1, state: 'failed' },
  { scenario: 'raise the limit', initial: 1, edited: 2, nextTimeout: 1_000, attempts: 2, state: 'succeeded' },
  { scenario: 'shorten the retry deadline', initial: 1, edited: 2, nextTimeout: 25, attempts: 2, state: 'failed' },
] as const)('keeps the admitted browser target and uses the saved retry policy when people $scenario', async ({ initial, edited, nextTimeout, attempts, state }) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const input = {
    v: 1, automationRequestId: 'retry-check', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'waitFor', timeoutMs: 5_000, payload: { locator: 'text=Ready' },
  };
  const definitionAt = (maxAttempts: number, timeoutMs: number, locator = input.payload.locator): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'loop', id: 'checks', repetition: {
      kind: 'items', items: { kind: 'literal', value: ['first', 'second'] }, execution: 'sequential', failurePolicy: 'fail_stop',
    }, body: [{ kind: 'action', id: 'check', actionId: 'browser.automation.waitFor', timeoutMs,
      retry: { maxAttempts, allowSideEffects: true },
      input: Object.fromEntries(Object.entries({ ...input, payload: { locator } }).map(([key, value]) => [key, { kind: 'literal', value }])) }] }],
  });
  const definition = definitionAt(initial, 1_000);
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const firstStarted = Promise.withResolvers<void>();
  const firstStopped = Promise.withResolvers<void>();
  let first = true;
  const runtimeActionExecute = vi.fn(async ({ context }: Parameters<NonNullable<Parameters<typeof createActionExecutor>[0]['runtimeActionExecute']>>[0]) => {
    if (first) {
      first = false;
      firstStarted.resolve();
      // Let the Workflow deadline settle this attempt as a retryable failure.
      await firstStopped.promise;
    } else {
      const signal = context.signal;
      if (!signal) throw new Error('Missing retry deadline');
      await new Promise<void>(resolve => setTimeout(resolve, 150));
      signal.throwIfAborted();
    }
    return { v: 1, automationRequestId: input.automationRequestId, status: 'succeeded', durationMs: 1,
      adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
      navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0 };
  });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const running = workflowDaemonProcess({ directory, storage, action: {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('A browser wait does not launch a Run'); },
  } })({ runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
    acceptedEnvelope, registerRunRevisionSubmission: submit => { submitRevision = submit; } });
  void running.then(() => firstStarted.reject(new Error('Run ended before the first attempt started')), firstStarted.reject);
  try {
    await firstStarted.promise;
    if (!submitRevision) throw new Error('Missing coordinator endpoint');
    const revise = async (revised: WorkflowDefinitionV1, requestId: string) => {
      const before = definition.blocks[0];
      const after = revised.blocks[0];
      if (before?.kind !== 'loop' || after?.kind !== 'loop') throw new Error('Missing Action loop');
      const settings = readWorkflowRunStepSettingsV1(after.body[0]!, before.body[0]!);
      if (!settings) throw new Error('Missing updated Action settings');
      const recordId = workflowRunRevisionRecordIdV1(runId, accountId, requestId);
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
        mode: 'plain', randomBytes,
        binding: { v: 1, purpose: 'run_revision', accountId, runId, recordId, revision: 1 },
        revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
          settings: [settings], materializedLeaves: [] },
      }));
      return submitRevision!({ runId, editedAtMs: 42, editorAccountId: accountId, requestId,
        revisionRecord: { id: recordId, revision: 1, contentEnvelope } });
    };
    await expect(revise(definitionAt(edited, nextTimeout, 'text=Next'), 'change-browser-target'))
      .resolves.toEqual({ kind: 'needs_new_start' });
    await expect(revise(definitionAt(edited, nextTimeout), 'change-retry-policy'))
      .resolves.toEqual({ kind: 'accepted', revision: 1 });
    await expect.soft(running).resolves.toMatchObject({ state });
    expect(runtimeActionExecute.mock.calls).toHaveLength(attempts + (state === 'succeeded' ? 1 : 0));
    for (const [request] of runtimeActionExecute.mock.calls) {
      expect(request.input).toMatchObject({ payload: { locator: 'text=Ready' } });
    }
    const progress = storage.rows().map(({ index }) => openRowProgress(storage, index))
      .filter(row => row.invocationPath.blockId === 'check'
        && row.invocationPath.scope.some(segment => segment.kind === 'iteration' && segment.blockId === 'checks' && segment.index === 0));
    expect(progress.find(row => row.attempt === '0')?.reason?.code).toBe('code_step_timeout');
    if (attempts === 2) {
      expect(runtimeActionExecute.mock.calls[1]?.[0].input).toEqual(runtimeActionExecute.mock.calls[0]?.[0].input);
      if (state === 'failed') expect(progress.find(row => row.attempt === '1')?.reason?.code).toBe('code_step_timeout');
    }
  } finally {
    firstStopped.resolve();
    await running.catch(() => undefined);
  }
});
