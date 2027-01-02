import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type RuntimeActionExecuteArgs } from '@happier-dev/protocol/actions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { WorkflowActionLeafV1, WorkflowAgentLeafV1, WorkflowDefinitionV1, WorkflowNestedLeafV1, WorkflowWaitLeafV1 } from '@happier-dev/protocol/workflows';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readWorkflowTestOutcomeV1, WorkflowRunInvocationIndexV1Reader } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/executor/approvalResults';
import { WorkflowCheckpointEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { openWorkflowFinalResultStoredEnvelopeV1, openWorkflowInvocationFilmStoredEnvelopeV1, openWorkflowProgressSnapshotV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createWorkflowActionAdmissionReader } from '../../workflows/workflowActionAdmission';
import { createProductionWorkflowRunCoordinator, DurableWorkflowCoordinatorStore } from '../../workflows/production';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createDaemonApprovalExecutionOriginCurrentness } from '../../externalActions/daemonExternalActionTargetResolver';
import { createEncryptedWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from '../../workflows/workflowRunStorage.testkit';
import { createWorkflowCoordinator, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, workflowInvocationKey, type WorkflowCoordinatorStore } from '../../workflows/coordinator';
import { buildWorkflowActionContext } from '../../workflows/workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from '../../workflows/workflowCoordinator.testkit';

import {
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1,
  prepareWorkflowRunDataKeyV1,
  type AvailableAutomationAccountEncryptionV1,
} from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { connectBrowserSidecarCdpTransport } from './cdpTransport';
import { createPreparedBrowserRequests, projectBrowserHarAnswers, readBrowserHar } from './preparedRequests';
import { createBrowserDiagnosticsDaemonStore } from '../diagnostics/store';
import { createSidecarCdpDiagnosticsRuntime } from './diagnostics/runtime';
import { writeReviewedHar } from '../diagnostics/saveHar';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { createBrowserAutomationRoutes } from '../automation/routes';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';
import { hasPreparedRequestsChromium, managedBrowserToolsRoot, resolvePreparedRequestsChromium } from './preparedRequestsChromium.testkit';


function actionContext(surface: 'agent' | 'cli', browserRequestRulesRun?: RuntimeActionExecuteArgs['context']['browserRequestRulesRun']) {
  return { surface, browserRequestRulesRun };
}

const recordingCredentials = {
  authorization: 'fixture-authorization-secret',
  cookie: 'fixture-request-cookie-secret',
  setCookie: 'fixture-response-cookie-secret',
  query: 'fixture-query-secret',
  body: 'fixture-access-token-secret',
  proxyAuthorization: 'fixture-proxy-authorization-secret',
  apiKey: 'fixture-api-key-header-secret',
  password: 'fixture-response-password-secret',
};

type Recording = Parameters<NonNullable<Parameters<typeof createWorkflowCoordinator>[0]['retainAnswerRecording']>>[0];

describe.skipIf(!hasPreparedRequestsChromium)('prepared Browser actions across Workflow dispatches', () => {
  async function setup(approvalDeps?: Partial<ActionExecutorDeps>, machineAdmission?: RuntimeActionExecuteArgs['context']['machineAdmission'], outsideServices = false, refuseLateSetup = false) {
    const root = await mkdtemp(join(tmpdir(), 'happier-probe-'));
    if (managedBrowserToolsRoot) vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', managedBrowserToolsRoot);
    const leaked: string[] = [];
    const profileVisits: string[] = [];
    const sealed = createServer((q, r) => {
      if (q.url === '/tap-batch') {
        r.setHeader('content-type', 'text/html');
        r.end('<!doctype html><link rel="icon" href="data:,"><button id="disabled" disabled>Disabled</button><button id="enabled">Enabled</button>');
        return;
      }
      if (q.url === '/missing-open' || q.url === '/missing-navigate') {
        r.writeHead(404, { 'Content-Type': 'text/html' });
        r.end('<!doctype html><link rel="icon" href="data:,"><body>' + q.url);
        return;
      }
      if (q.url?.startsWith('/profile/')) {
        const seed = /^\/profile\/seed\/(member|admin)$/.exec(q.url)?.[1];
        const user = /(?:^|; )suite_user=(member|admin)(?:;|$)/.exec(q.headers.cookie ?? '')?.[1] ?? 'signed out';
        if (seed) r.setHeader('Set-Cookie', 'suite_user=' + seed + '; Path=/profile; Max-Age=86400; HttpOnly');
        else profileVisits.push(user);
        r.setHeader('Content-Type', 'text/html');
        const stripe = q.url === '/profile/prepared'
          ? '<script>addEventListener("DOMContentLoaded", () => fetch('
            + JSON.stringify('http://127.0.0.1:' + (sealed.address() as AddressInfo).port + '/stripe')
            + ').then(r=>r.text()).then(s=>document.body.textContent += " " + s))</script>'
          : '';
        r.end('<!doctype html><link rel="icon" href="data:,">' + stripe + '<body>' + (seed ?? user));
        return;
      }
      leaked.push(q.url ?? '');
      if (q.url === '/outside-services') {
        const port = (sealed.address() as AddressInfo).port;
        const addresses = [
          '/same-origin',
          `http://127.0.0.1:${port}/loopback`,
          `http://one.suite-fixture.test:${port}/one?secret=hidden`,
          `http://one.suite-fixture.test:${port}/again`,
          `http://two.suite-fixture.test:${port}/two`,
        ];
        r.setHeader('content-type', 'text/html');
        r.end(`<!doctype html><link rel="icon" href="data:,"><body><script>
          Promise.all(${JSON.stringify(addresses)}.map(url => fetch(url, {mode: 'no-cors'})))
            .then(() => {document.body.textContent = 'services reached'});
        </script>`);
        return;
      }
      if (q.url?.startsWith('/record-inline-data?')) {
        const authenticated = q.headers.authorization === 'Bearer ' + recordingCredentials.authorization
          && q.headers.cookie?.includes('fixture_cookie=' + recordingCredentials.cookie)
          && new URL(q.url, 'http://localhost').searchParams.get('api_key') === recordingCredentials.query;
        r.writeHead(authenticated ? 200 : 401, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'fixture_session=' + recordingCredentials.setCookie + '; Path=/; HttpOnly',
          'Proxy-Authorization': 'Basic ' + recordingCredentials.proxyAuthorization,
          'X-Api-Key': recordingCredentials.apiKey,
        });
        r.end(JSON.stringify({ access_token: recordingCredentials.body, password: recordingCredentials.password, message: 'safe replay' }));
        return;
      }
      if (q.url === '/corr6-preflight-only') { r.writeHead(403).end(); return; }
      if (q.url === '/corr5-cors' || q.url === '/corr5-real-options') {
        r.setHeader('Access-Control-Allow-Origin', q.headers.origin ?? '*');
        r.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        r.setHeader('Access-Control-Allow-Headers', 'X-Fixture');
        if (q.headers['access-control-request-method']) r.writeHead(204).end();
        else if (q.method === 'OPTIONS') r.writeHead(200, { 'Content-Type': 'application/json' }).end('invalid JSON');
        else r.writeHead(200, { 'Content-Type': 'text/plain' }).end('cross-origin answer');
        return;
      }
      if (q.url === '/record-inline') {
        r.setHeader('content-type', 'text/html');
        r.end('<!doctype html><link rel="icon" href="data:,"><body>loading</body>');
        return;
      }
      if (q.url?.startsWith('/record-')) r.setHeader('content-type', 'text/html');
      if (q.url === '/record-second') r.setHeader('X-Api-Key', 'fixture-late-credential');
      r.end(q.url?.startsWith('/record-') ? '<link rel="icon" href="data:,">real service' : 'real service');
    });
    sealed.listen(0, '0.0.0.0'); await once(sealed, 'listening');
    const address = 'http://localhost:' + (sealed.address() as AddressInfo).port;
    const profileStore = createBrowserProfileStore({ storageRootDirectory: root, partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    let chromium: ReturnType<typeof spawn> | undefined;
    let lateSetupRefusal = 'No late Fetch.enable sent';
    let createLateTarget: (() => Promise<unknown>) | undefined;
    let chromiumExited: Promise<unknown> | undefined;
    const startRuntime = () => createProductBrowserSidecarControlAdapterFactory({ profileStore,
      resolveManagedCandidate: resolvePreparedRequestsChromium,
      createLaunchOwnerFactory: options => createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...options,
        ...(refuseLateSetup ? { connectTransport: async (pipe, scope) => {
          let refusedCommandId: number | undefined;
          let initialFetchEnabled = false;
          const decoder = new StringDecoder();
          let fragments = '';
          const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable: pipe.readable, writable: new Writable({
            write(bytes: Buffer, _encoding, callback) {
              const command = JSON.parse(bytes.toString('utf8').slice(0, -1)) as { method: string; id: number };
              if (command.method === 'Fetch.enable') {
                if (initialFetchEnabled) {
                  lateSetupRefusal = 'Sent the refused CDP command';
                  refusedCommandId = command.id;
                  // Let Chromium return its actual unsupported-method reply on the popup session.
                  command.method = 'Fetch.unsupportedFixtureCommand';
                }
                initialFetchEnabled = true;
              }
              pipe.writable.write(Buffer.from(JSON.stringify(command) + '\0'), callback);
            },
            destroy(error, callback) { pipe.writable.destroy(); callback(error); },
          }) }, signal: scope?.signal });
          pipe.readable.on('data', (bytes: Buffer) => {
            const frames = (fragments + decoder.write(bytes)).split('\0');
            fragments = frames.pop() ?? '';
            for (const frame of frames) {
              const message = JSON.parse(frame) as { id?: number; error?: { code: number } };
              if (refusedCommandId !== undefined && message.id === refusedCommandId) {
                lateSetupRefusal = message.error?.code === -32601 ? 'Chromium refused Fetch.enable' : JSON.stringify(message);
              }
            }
          });
          await transport.dispatchBrowserCommand({ method: 'Browser.getVersion', ...scope });
          createLateTarget = () => transport.dispatchBrowserCommand({ method: 'Target.createTarget', params: { url: 'about:blank' } });
          return { transport, dispose: () => transport.dispose() };
        } } : {}),
        spawnProcess: (file, args) => {
          chromium = spawn(file, [...args, ...(outsideServices ? [
            '--no-proxy-server', '--host-resolver-rules=MAP *.suite-fixture.test 127.0.0.1',
          ] : [])], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
          chromiumExited = once(chromium, 'exit');
          void chromiumExited.catch(() => {});
          return chromium;
        } }),
    })({ machineId: 'machine' });
    let beforeSaveRecording: (() => void) | undefined;
    let finishFilm: (() => Promise<{ kind: 'unavailable'; reason: 'capture_unavailable' }>) | undefined;
    let discardFilm: () => Promise<void> = async () => {};
    let keepPassedTestFilms = false;
    const publishedFilms: boolean[] = [];
    let retainedRecording: Recording | undefined;
    let observeRecording = false;
    const start = async () => {
      const runtime = await startRuntime();
      if (!runtime.ok || !runtime.requestRules) throw new Error('Managed Chromium and its request rules are required');
      const broker = createBrowserDaemonControlBroker();
      broker.registerAdapter(runtime.adapter);
      const automation = createBrowserAutomationDaemonService({
        adapter: createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({
          adapter: runtime.adapter, contextCapture: runtime.contextCapture,
        }) }),
        subscribeViewLifecycle: runtime.adapter.subscribeViewLifecycle,
      });
      const control = createBrowserDaemonControlRoutes({ broker, requestRules: runtime.requestRules, automation: () => automation,
        saveReviewedHar: (review, context) => {
          beforeSaveRecording?.();
          return writeReviewedHar({ ...review, rootPath: root, signal: context.signal });
        } });
      return { runtime: { ...runtime, requestRules: runtime.requestRules }, execute: createBrowserDaemonRuntimeActionExecutor({
        control, automation: createBrowserAutomationRoutes({ service: automation }), featureGate: { isEnabled: () => true, refresh: async () => {} },
        resolveRunFilmRecorder: () => finishFilm && (async () => ({ finish: finishFilm!, discard: discardFilm })) }) };
    };
    let { runtime, execute } = await start();
    const rules = { v: 1, services: [{ id: 'outside', name: 'Payments', mode: 'answers', origins: [address], answers: [
      { method: 'GET', path: '/page', status: 200, headers: { 'content-type': 'text/html' }, body: { encoding: 'utf8', data: '<link rel="icon" href="data:,">prepared' } },
    ] }] };
    const workspace = { machineId: 'machine', directory: root, checkoutRootPath: root };
    const open = (commandId = 'open', viewId = 'v') => ({ kind: 'openView', commandId, browserSessionId: 'b', viewId, platform: 'web', engineOverride: 'managed',
      target: { kind: 'externalUrl', targetId: 'p', url: address + '/page' } });
    const leaf = (id: string, actionId: string,
      input: Record<string, Extract<WorkflowActionLeafV1['input'][string], { kind: 'literal' }>['value']>): WorkflowActionLeafV1 => ({ id, kind: 'action', actionId,
      input: Object.fromEntries(Object.entries(input).map(([k, value]) => [k, { kind: 'literal', value }])) });
    const set = leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules });
    const wait: WorkflowWaitLeafV1 = { kind: 'wait', id: 'ask', document: { text: 'Go on?', references: [], attachments: [] } };
    const msg = (id: string) => leaf(id, 'session.message.send', { sessionId: 'd', reply: 'none', message: id });
    const sent: string[] = [];
    const store = createInMemoryWorkflowCoordinatorStore();
    async function requestMissing(browserSessionId: string, viewId: string, path: string) {
      await readBody(browserSessionId, viewId, 'prepared');
      const capture = runtime.contextCapture!;
      const page = capture.resolvePageHandle({ browserSessionId, viewId })!;
      await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
        expression: `fetch(${JSON.stringify(path + '?secret=hidden')}).catch(() => undefined)`, awaitPromise: true,
      } });
      expect(runtime.requestRules.read(browserSessionId).unanswered).toContainEqual(
        expect.objectContaining({ method: 'GET', address: address + path }),
      );
    }
    const missesOnList: string[] = [];
    let inspectView: ((browserSessionId: string, viewId: string) => Promise<void>) | undefined;
    let beforeOpen: ((input: RuntimeActionExecuteArgs['input']) => Promise<void>) | undefined;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...approvalDeps, runtimeActionExecute: async (args: RuntimeActionExecuteArgs) => {
      if (args.actionId === 'browser.view.open') await beforeOpen?.(args.input);
      if (args.actionId === 'browser.view.list' && (missesOnList.length || inspectView)) {
        const { browserSessionId } = args.input as { browserSessionId: string };
        const [view] = runtime.adapter.listViews?.(browserSessionId) ?? [];
        if (!view) throw new Error('Expected the saved test’s open Browser');
        if (inspectView) await inspectView(browserSessionId, view.viewId);
        if (missesOnList.length) await requestMissing(browserSessionId, view.viewId, missesOnList.shift()!);
      }
      const run = args.context.browserRequestRulesRun;
      const recording = run?.answerRecording;
      if (observeRecording && args.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set && run && recording) {
        return execute({ ...args, context: { ...args.context, browserRequestRulesRun: {
          ...run, answerRecording: { ...recording, retain: candidate => {
            retainedRecording = candidate;
            return recording.retain(candidate);
          } },
        } } });
      }
      return execute(args);
    },
      sessionSendMessage: async (a) => { sent.push(a.message);
        // Emulate the Session transport's terminal refusal for the sibling's failing check.
        if (a.message === 'alwaysFailed') return { ok: false, errorCode: 'test_check_failed', error: 'Check failed' };
        return { status: 'accepted', localId: 'm' }; } });
    let verifyMiss = false;
    const agentInputs: string[] = [];
    const coordinator = (s: WorkflowCoordinatorStore = store, rootInvocationRecordId?: string, observeApproval?: NonNullable<Parameters<typeof createWorkflowCoordinator>[0]['action']>['observeApproval'], retainAnswerRecording?: (recording: Recording) => void) => createWorkflowCoordinator({
      ...(finishFilm ? {
        keepPassedTestFilms,
        publishTestFilm: async ({ keep }) => { publishedFilms.push(keep); },
      } : {}),
      store: s, rootInvocationRecordId, retainAnswerRecording, browserAccountId: approvalDeps ? 'account' : 'workflow-requester',
      onInvocationSettled: async ({ invocation }) => {
        if (verifyMiss && invocation.blockId === 'firstOpen') {
          expect(invocation.lifecycle).toBe('completed');
          await requestMissing('b', 'v', '/missing-image');
        }
      }, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async params => {
        await params.beforeInputAdmission();
        if (params.conversationBinding?.kind !== 'existing_session') throw new Error('Expected the frozen existing Session');
        const sessionId = params.conversationBinding.sessionId;
        agentInputs.push(sessionId);
        await params.onInputAccepted({ kind: 'session', sessionId, localInputId: 'agent-input' });
        const result = await execute({ actionId: 'browser.view.open', context: actionContext('agent'),
          input: { ...open('agent-open', 'agent-view'), browserSessionId: sessionId } });
        expect(result).toMatchObject({ status: 'dispatched' });
        await vi.waitFor(() => expect(leaked).toContain('/page'), { timeout: 8000 });
        return { kind: 'completed', result: 'opened' };
      },
      action: { executor, observeApproval, buildContext: async params => ({ ...buildWorkflowActionContext(params),
        ...(machineAdmission ? { machineAdmission, verifyMachineAdmissionCurrent: async () => true } : {}),
        ...(approvalDeps ? { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
          expectedAccountId: 'account', defaultSessionMachineId: 'machine' } : {}),
        actionsSettings: setActionApprovalOverride({
          settings: setActionApprovalOverride({
            settings: setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined), actionId: 'browser.view.open', surface: 'agent', approvalRequired: approvalDeps !== undefined }),
            actionId: 'browser.navigate', surface: 'agent', approvalRequired: false,
          }),
          actionId: 'browser.automation.tap', surface: 'agent', approvalRequired: false,
        }) }),
        observeRun: async () => { throw new Error('none'); } } });
    const childRef = randomUUID();
    const accept = async (definition: WorkflowDefinitionV1, child?: WorkflowDefinitionV1, sibling?: { id: string; definition: WorkflowDefinitionV1 }, sourceArtifactId?: string) => {
      const a = await materializeWorkflowAcceptedSnapshotV1({ definition,
        context: { source: { kind: 'inline', ...(sourceArtifactId ? { sourceArtifactId } : {}) }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true, readWorkflowDefinition: async ref => sibling && ref.kind === 'artifact' && ref.artifactId === sibling.id
            ? { definition: sibling.definition, sourceKey: sibling.id } : child ? { definition: child, sourceKey: childRef } : null,
          resolveSessionTarget: async sessionId => typeof sessionId === 'string'
            ? { address: { serverId: 'home', sessionId }, machineId: 'machine' } : null,
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
      if (!a.ok) throw new Error(JSON.stringify(a.error));
      return a.snapshot;
    };
    const answer = async (target = store) => { const row = target.list().find(r => r.blockId === 'ask')!;
      await target.commitFact({ key: row.key, lifecycle: 'completed', review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } }); };
    const def = (blocks: WorkflowDefinitionV1['blocks'], more: Partial<WorkflowDefinitionV1> = {}): WorkflowDefinitionV1 =>
      ({ version: 1, defaults: {}, inputs: [], blocks, ...more });
    const rows = () => store.list().map(r => [r.blockId, r.lifecycle, r.reason]);
    const readBody = async (browserSessionId: string, viewId: string, expected: string) => {
      await vi.waitFor(async () => {
        const capture = runtime.contextCapture!;
        const page = capture.resolvePageHandle({ browserSessionId, viewId });
        expect(page).toBeDefined();
        expect(await capture.transport.dispatchPageCommand({ ...page!, method: 'Runtime.evaluate',
          params: { expression: 'document.body?.textContent', returnByValue: true },
        })).toMatchObject({ result: { value: expected } });
      }, { timeout: 8000 });
    };
    const crashChromium = async () => {
      if (!chromium?.pid) throw new Error('The fixture has no Chromium PID');
      const exited = once(chromium, 'exit');
      process.kill(chromium.pid, 'SIGKILL');
      await exited;
    };
    return { executor, profileStore, profileVisits, agentInputs, crashChromium, root,
      beforeSaveRecording: (before: () => void) => { beforeSaveRecording = before; },
      observeRecording: () => { observeRecording = true; },
      recording: () => retainedRecording,
      publishedFilms,
      recordFilms: (finish: NonNullable<typeof finishFilm>, discard: typeof discardFilm, keep = false) => {
        finishFilm = finish;
        discardFilm = discard;
        keepPassedTestFilms = keep;
      },
      beforeOpenView: (inspect: NonNullable<typeof beforeOpen>) => { beforeOpen = inspect; }, inspectOpenView: (inspect: NonNullable<typeof inspectView>) => { inspectView = inspect; }, requestMissing, missDuringNextList: (path = '/missing-image') => { missesOnList.push(path); }, readBody, expectMissBeforeQuestion: () => { verifyMiss = true; }, leaked, get execute() { return execute; }, get runtime() { return runtime; }, rules, open, set, wait, msg, leaf, sent, store, coordinator, accept, answer, def, rows, childRef, address,
      createLateTarget: async () => {
        if (!createLateTarget) throw new Error('Expected the Chromium Browser connection');
        return await createLateTarget();
      },
      readLateSetupRefusal: () => lateSetupRefusal, chromiumExit: () => chromiumExited,
      restart: async () => { await runtime.dispose?.(); ({ runtime, execute } = await start()); },
      close: async () => { await runtime.dispose?.(); await new Promise<void>(r => sealed.close(() => r())); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); } };
  }

  const act = (t: Awaited<ReturnType<typeof setup>>, actionId: string, input: unknown) =>
    t.execute({ actionId: ActionIdSchema.parse(actionId), context: actionContext('cli'), input } as Parameters<typeof t.execute>[0]);

  it.each([false, true])('stops a Browser Action sequence at a disabled tap (disabled: %s)', async disabled => {
    const t = await setup();
    try {
      const open = t.leaf('open', 'browser.view.open', {
        ...t.open(), target: { kind: 'externalUrl', targetId: 'tap-batch', url: t.address + '/tap-batch' },
      });
      const tap = t.leaf('tap', 'browser.automation.tap', {
        v: 1, automationRequestId: 'tap', browserSessionId: 'b', viewId: 'v', actionKind: 'tap',
        requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'tap-batch' }, timeoutMs: 2000,
        payload: { locator: disabled ? '#disabled' : '#enabled' },
      });
      const accepted = await t.accept(t.def([open, tap, t.msg('next')]));
      const result = await t.coordinator().run({ ...accepted, runId: randomUUID(), observesRunFromStart: true });
      expect(t.rows()).toContainEqual(['open', 'completed', undefined]);
      expect(t.rows()).toContainEqual(disabled ? ['tap', 'failed', 'field_value_rejected'] : ['tap', 'completed', undefined]);
      expect(result.state).toBe(disabled ? 'interrupted' : 'succeeded');
      expect(t.rows().some(([id]) => id === 'next')).toBe(!disabled);
      expect(t.sent).toEqual(disabled ? [] : ['next']);
    } finally { await t.close(); }
  });

  it.each([
    ['decide', 'prepared'], ['replay', 'prepared'], ['decide', 'suite setup'], ['replay', 'suite setup'], ['decide', 'live suite setup'], ['decide', 'live named suite setup'], ['decide', 'named suite setup'], ['replay', 'named suite setup'], ['replay', 'default id'], ['replay', 'sibling'],
    ['replay', 'different id'], ['replay', 'pass through'], ['replay', 'cleared'],
    ['replay', 'replacement policy'], ['replay', 'no Set and rows unavailable'],
    ['replay', 'live answers'], ['replay', 'live pass-only answers'], ['replay', 'ended'], ['replay', 'rows unavailable'], ['decide', 'ordinary Session'],
  ] as const)('settles an approved Browser Open through %s (%s)', async (entrance, mode) => {
    const runId = randomUUID();
    const rootId = randomUUID();
    const artifactId = 'approve-open';
    const accountId = 'account';
    const encryption = { witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
      runCrypto: { mode: 'plain' as const } };
    let request: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
    let storage: ReturnType<typeof createWorkflowRunStorageTestkit>;
    let rowsUnavailable = false;
    let completedHistoryReads = 0;
    const readAdmission = createWorkflowActionAdmissionReader({ nativeAccountId: accountId,
      storage: { execute: (operation, options) => {
        if (rowsUnavailable && operation.operation === 'invocations.list'
          && Array.isArray(operation.lifecycles) && operation.lifecycles.includes('completed')) {
          completedHistoryReads++;
          throw new Error('Home unavailable');
        }
        return storage.execute(operation, options);
      } },
      resolveEncryption: async () => ({ kind: 'available', witness: encryption.witness }) });
    const currentness = createDaemonApprovalExecutionOriginCurrentness({
      accountId, machineId: 'machine', serverId: 'home',
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'home' }),
      resolveTarget: async ({ target }) => target ?? null,
      isAccountCurrent: async () => true,
      isSessionCallerCurrent: async ({ caller }) => caller.sessionId === 'b',
      listAccountApiTokens: async () => ({ tokens: [] }),
      readWorkflowActionAdmission: readAdmission,
    });
    const t = await setup({
      isApprovalExecutionOriginCurrent: currentness,
      approvalsCreate: async ({ request: next }) => {
        expect(request).toBeUndefined();
        request = ApprovalRequestV2Schema.parse(next);
        return { artifactId };
      },
      approvalsGet: async () => request ?? null,
      approvalsUpdate: async ({ request: next }) => {
        if (!request) throw new Error('Expected the open Ask');
        const transition = decideApprovalRequestTransition(request, next);
        if (!transition.ok) return transition;
        request = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
    });
    const currentAccount = { accountId, serverId: 'home', serverIdentityId: 'home' };
    const approve = async () => {
      if (entrance === 'decide') {
        return t.executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
          { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            ...currentAccount, runtimeAccountId: accountId });
      }
      if (!request || request.v !== 2) throw new Error('Expected the durable approval');
      const now = Date.now();
      const approved = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', updatedAtMs: now,
        decision: { kind: 'approve', decidedAtMs: now, authority: 'present_user' } });
      expect(decideApprovalRequestTransition(request, approved)).toMatchObject({ ok: true });
      request = approved;
      return t.executor.replayApprovedApprovalRequest({ artifactId, callerAuthority: 'present_user', currentAccount });
    };
    try {
      if (mode === 'ordinary Session') {
        const asked = await t.executor.execute('browser.view.open', t.open(), {
          surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'b', starterDepth: 0, turnDepth: 0 },
          defaultSessionId: 'b', defaultSessionMachineId: 'machine', ...currentAccount, runtimeAccountId: accountId,
          actionsSettings: setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined), actionId: 'browser.view.open',
            surface: 'agent', approvalRequired: true }),
        });
        expect(asked).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
        expect(await approve()).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(t.leaked).toContain('/page'), { timeout: 8000 });
        expect(t.leaked).toContain('/page');
        return;
      }
      const automatic = automaticBrowserActions(t);
      const open = mode === 'default id' ? automatic.open : t.leaf('open', 'browser.view.open',
        { ...t.open(), ...(mode === 'different id' ? { browserSessionId: 'another' } : {}) });
      const passThrough = { ...t.rules, services: [{ id: 'outside', name: 'Payments', mode: 'passThrough', origins: [t.address] }] };
      const passOnly = { ...t.rules, services: t.rules.services.map(service => ({ ...service, unanswered: 'pass' })) };
      const blocks = mode === 'default id' ? [automatic.set, open]
        : mode === 'pass through' ? [t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules: passThrough }), open]
          : mode === 'live pass-only answers' ? [t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules: passOnly }), open]
          : mode === 'cleared' ? [t.set, t.leaf('clear', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules: null }), open]
            : mode === 'no Set and rows unavailable' ? [t.msg('before'), open] : [t.set, open];
      const siblingId = randomUUID();
      const named = mode === 'named suite setup' || mode === 'live named suite setup';
      const suiteSetup = named || mode === 'suite setup' || mode === 'live suite setup';
      const accepted = mode === 'sibling' ? await t.accept(t.def([
        { kind: 'workflow', id: 'preparedTest', workflowRef: t.childRef, input: {} },
        { kind: 'workflow', id: 'ordinaryTest', workflowRef: siblingId, input: {} },
      ], { purpose: 'suite', alwaysAtEnd: [t.msg('end')] }), t.def([t.set], { purpose: 'test' }),
      { id: siblingId, definition: t.def([open], { purpose: 'test' }) })
        : suiteSetup ? await t.accept(t.def([
          { kind: 'group', id: 'setup', purpose: 'setup', body: [automatic.set] },
          { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} },
        ], { purpose: 'suite', alwaysAtEnd: [t.msg('end')] }), t.def([named ? open : automatic.open], { purpose: 'test' }))
          : await t.accept(t.def(blocks, { purpose: 'test', alwaysAtEnd: [t.msg('end')] }));
      storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: 'machine', origin: { kind: 'direct' }, state: 'claimed',
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted })) });
      const checkpoint = WorkflowCheckpointEnvelopeV1Schema.parse({ kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } });
      await storage.execute({ operation: 'initialize', runId, parentAttempt: 0, expectedRevision: 0,
        checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint })),
        rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId, sequence: '0',
            parentRecordId: null, memberOrdinal: '0', attempt: '0' }, progress: { kind: 'happier.workflow-progress.v1',
            invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId } })) } });
      const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, storage,
        encryption, rootRecordId: rootId, checkpoint, revision: storage.run().revision });
      const run = { ...accepted, runId, observesRunFromStart: true, hasApprovedOperation: false,
        origin: { kind: 'direct' as const, authenticatedStarterV1: {
          requestRef: 'start', requester: { serverId: 'home', accountId },
        } } };
      if (mode === 'live answers' || mode === 'live pass-only answers' || mode === 'live suite setup' || mode === 'live named suite setup') {
        const waiting = Promise.withResolvers<void>();
        const approvalSettled = Promise.withResolvers<void>();
        const running = t.coordinator(store, rootId, async () => {
          waiting.resolve();
          await approvalSettled.promise;
          const result = request && buildActionExecuteResultFromRecordedApprovalExecution(request);
          if (!result) throw new Error('Expected the real approval receipt');
          return result;
        }).run(run);
        try {
          expect(await Promise.race([running, waiting.promise])).toBeUndefined();
          expect(await approve()).toMatchObject({ ok: true });
          expect(request && buildActionExecuteResultFromRecordedApprovalExecution(request)).toMatchObject({ ok: true });
          if (suiteSetup) {
            const [open] = await store.listByLifecycle({ runId, lifecycles: ['waiting_for_approval'] });
            const operands = open?.execution?.kind === 'action' ? open.execution.input : {};
            if (typeof operands.browserSessionId !== 'string' || typeof operands.viewId !== 'string') {
              throw new Error('Expected the saved automatic Browser and view');
            }
            await t.readBody(operands.browserSessionId, operands.viewId, 'prepared');
          } else {
            await t.readBody('b', 'v', 'prepared');
          }
          expect(t.leaked).toEqual([]);
        } finally {
          approvalSettled.resolve();
          await running;
        }
        expect(await running).toMatchObject({ state: 'succeeded' });
        return;
      }
      expect(await t.coordinator(store, rootId).run(run)).toMatchObject({ state: 'paused', reason: 'approval_required' });
      await t.restart();
      if (mode === 'ended') {
        await storage.execute({ operation: 'transition', runId, expectedRevision: storage.run().revision, state: 'cancelled',
          checkpointEnvelope: storage.checkpointEnvelope(), custodyState: 'settled' });
      }
      if (mode === 'replacement policy') {
        const otherOrigin = new URL(t.address);
        otherOrigin.hostname = '127.0.0.1';
        const rules = { ...t.rules, services: t.rules.services.map(service => ({ ...service, origins: [otherOrigin.origin] })) };
        expect(await act(t, BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules })).toMatchObject({ ok: true });
        expect(t.runtime.requestRules.forBrowser('b')).toBeDefined();
      }
      rowsUnavailable = mode === 'rows unavailable' || mode === 'no Set and rows unavailable';
      const decided = await approve();
      if (mode === 'no Set and rows unavailable') {
        expect({ decided, completedHistoryReads }).toMatchObject({ decided: { ok: true }, completedHistoryReads: 0 });
      }
      rowsUnavailable = false;
      const recorded = request && buildActionExecuteResultFromRecordedApprovalExecution(request);
      if (mode === 'ended' || mode === 'rows unavailable') {
        expect(decided).toMatchObject({ ok: false, errorCode: 'approval_stale' });
        expect(recorded).toBeNull();
        expect(t.leaked).toEqual([]);
        return;
      }
      const refused = mode === 'prepared' || mode === 'default id' || mode === 'replacement policy' || mode === 'suite setup' || mode === 'named suite setup';
      if (recorded?.ok) await vi.waitFor(() => expect(t.leaked).toContain('/page'), { timeout: 8000 });
      const result = await t.coordinator(store, rootId).run({ ...run, observesRunFromStart: false });
      expect(t.sent).toContain('end');
      if (refused) {
        expect(t.leaked).toEqual([]);
        const failed = await store.listByLifecycle({ runId, lifecycles: ['failed'] });
        const open = failed.find(row => row.blockId === 'open');
        expect(open).toMatchObject({ reason: 'browser_request_rules_unsupported', reasonMessage: 'The test setup failed.' });
        expect(readWorkflowTestOutcomeV1([{ index: { lifecycle: open!.lifecycle },
          progress: { reason: { code: open!.reason! } } }])).toBe('not_set_up');
        expect(result).toMatchObject({ state: 'failed' });
      } else {
        expect(t.leaked).toContain('/page');
        expect(result).toMatchObject({ state: 'succeeded' });
      }
    } finally { await t.close(); }
  });


  it.each(['last-page close', 'Chromium exit'])('keeps prepared answers over %s and retires them at Run finish', async exit => {
    const t = await setup();
    try {
      const finishes: Array<() => Promise<unknown>> = [];
      expect(await t.execute({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, input: { browserSessionId: 'b', rules: t.rules },
        context: actionContext('cli', { workspace: { machineId: 'machine', directory: '/tmp' },
          retain: finish => { finishes.push(finish); } }) })).toMatchObject({ ok: true });
      const rejectPersonal = await t.execute({ actionId: 'browser.view.open', context: actionContext('cli'),
        input: { ...t.open(), engineOverride: 'userBrowser' } });
      expect(rejectPersonal).toMatchObject({ status: 'failed', error: { code: 'browser_request_rules_unsupported' } });
      const first = await act(t, 'browser.view.open', t.open());
      expect(first).toMatchObject({ status: 'dispatched' });
      await t.readBody('b', 'v', 'prepared');
      if (exit === 'Chromium exit') await t.crashChromium();
      else await act(t, 'browser.view.close', { kind: 'closeView', commandId: 'close', browserSessionId: 'b', viewId: 'v' });
      const reopened = await act(t, 'browser.view.open', t.open('again', 'v2'));
      expect(reopened).toMatchObject({ status: 'dispatched' });
      await t.readBody('b', 'v2', 'prepared');
      expect(t.leaked).toEqual([]);
      expect(finishes).toHaveLength(1);
      await finishes[0]!();
      expect(t.runtime.requestRules.read('b').services).toHaveLength(1);
      expect(t.runtime.requestRules.forBrowser('b')).toBeUndefined();
      const unprepared = await t.execute({ actionId: 'browser.view.open', context: actionContext('agent'),
        input: t.open('unprepared', 'v3') });
      expect(unprepared).toMatchObject({ status: 'dispatched' });
      await t.readBody('b', 'v3', 'real service');
      expect(t.leaked).toContain('/page');
      await t.runtime.stopSession?.('b');
      expect(t.runtime.requestRules.read('b')).toEqual({ services: [], unanswered: [] });
    } finally { await t.close(); }
  });

  it.each(['same runtime', 'restarted runtime', 'ordinary child'])('refuses an open after a question with preparations from a prior dispatch (%s)', async kind => {
    const t = await setup();
    try {
      const firstBlock: WorkflowActionLeafV1 | WorkflowNestedLeafV1 = kind === 'ordinary child' ? { kind: 'workflow', id: 'nested', workflowRef: t.childRef, input: {} } : t.set;
      const snap = await t.accept(t.def([firstBlock, t.wait, t.leaf('open', 'browser.view.open', t.open())],
        { ...(kind === 'ordinary child' ? {} : { purpose: 'test' }), alwaysAtEnd: [t.msg('cleanup')] }), kind === 'ordinary child' ? t.def([t.set]) : undefined);
      const run = { ...snap, runId: randomUUID(), observesRunFromStart: true };
      expect((await t.coordinator().run(run)).state).toBe('waiting_for_review');
      if (kind === 'restarted runtime') await t.restart();
      await t.answer();
      const result = await t.coordinator().run({ ...run, observesRunFromStart: false });
      expect({ result, open: t.store.list().find(row => row.blockId === 'open')?.reason, leaked: t.leaked, sent: t.sent })
        .toMatchObject({ result: { state: 'failed' }, open: 'browser_request_rules_unsupported', leaked: [], sent: ['cleanup'] });
    } finally { await t.close(); }
  });

  it.each(['same runtime', 'restarted runtime'])('refuses to reopen a preview after its answers are gone (%s)', async kind => {
    const t = await setup();
    try {
      const rules = { ...t.rules, services: t.rules.services.map(service => ({ ...service, unanswered: 'pass' })) };
      const run = { ...await t.accept(t.def([
        t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules }),
        t.leaf('firstOpen', 'browser.view.open', t.open('first')),
        t.wait,
        t.leaf('reopen', 'browser.view.open', t.open('reopen')),
      ], { purpose: 'test' })), runId: randomUUID(), observesRunFromStart: true };
      expect((await t.coordinator().run(run)).state).toBe('waiting_for_review');
      expect(t.store.list().find(row => row.blockId === 'firstOpen')).toMatchObject({ lifecycle: 'completed' });
      if (kind === 'restarted runtime') await t.restart();
      await t.answer();
      expect(await t.coordinator().run({ ...run, observesRunFromStart: false })).toMatchObject({
        state: 'failed', reason: 'workflow_not_set_up',
      });
      expect(t.store.list().find(row => row.blockId === 'reopen')).toMatchObject({
        lifecycle: 'failed', reason: 'browser_request_rules_unsupported',
      });
      expect(t.leaked).toEqual([]);
    } finally { await t.close(); }
  });

  it.each([
    { purpose: 'suite' as const, question: 'none' },
    { purpose: undefined, question: 'none' },
    { purpose: 'suite' as const, question: 'before Set' },
    { purpose: 'suite' as const, question: 'after Set' },
  ])('uses the caller’s prepared Browser in a called test ($purpose, question: $question)', async ({ purpose, question }) => {
    const t = await setup();
    try {
      const called: WorkflowNestedLeafV1 = { kind: 'workflow', id: 'calledTest', workflowRef: t.childRef, input: {} };
      const child = t.def([t.leaf('open', 'browser.view.open', t.open())], { purpose: 'test' });
      const parent = t.def([
        ...(question === 'before Set' ? [t.wait] : []),
        t.set,
        ...(question === 'after Set' ? [t.wait] : []),
        called,
      ], { ...(purpose ? { purpose } : {}), alwaysAtEnd: [t.msg('cleanup')] });
      const run = { ...await t.accept(parent, child), runId: randomUUID(), observesRunFromStart: true };
      let result = await t.coordinator().run(run);
      if (question !== 'none') {
        expect(result).toMatchObject({ state: 'waiting_for_review' });
        await t.restart();
        await t.answer();
        result = await t.coordinator().run({ ...run, observesRunFromStart: false });
      }
      const open = t.store.list().find(row => row.blockId === 'open');
      if (question === 'after Set') {
        expect(open).toMatchObject({ lifecycle: 'failed', reason: 'browser_request_rules_unsupported' });
        expect(result).toMatchObject({ state: 'failed', reason: 'workflow_not_set_up' });
      } else {
        expect(open).toMatchObject({ lifecycle: 'completed', result: { status: 'dispatched' } });
        expect(result).toMatchObject({ state: 'succeeded' });
      }
      expect(t.leaked).toEqual([]);
      expect(t.sent).toEqual(['cleanup']);
    } finally { await t.close(); }
  });

  it('reads no completed rows per Browser step on the first dispatch', async () => {
    const t = await setup();
    try {
      const reads = { lists: 0, rows: 0 };
      const store: WorkflowCoordinatorStore = {
        ...t.store,
        listByLifecycle: request => {
          const rows = t.store.listByLifecycle(request);
          reads.lists++;
          reads.rows += rows.length;
          return rows;
        },
      };
      const steps = Array.from({ length: 20 }, (_, i) =>
        t.leaf('list' + i, 'browser.view.list', { browserSessionId: 'b' }));
      const definition = t.def([t.set, t.leaf('open', 'browser.view.open', t.open()), ...steps]);
      const run = { ...await t.accept(definition), runId: randomUUID(), observesRunFromStart: true };
      expect(await t.coordinator(store).run(run)).toMatchObject({ state: 'succeeded' });
      expect(t.store.list().filter(row => row.blockId.startsWith('list') && row.lifecycle === 'completed')).toHaveLength(20);
      expect(reads.rows).toBe(0);
      expect(reads.lists).toBeLessThanOrEqual(3);
      expect(t.leaked).toEqual([]);
    } finally { await t.close(); }
  });

  it.each(['ordinary', 'test', 'end steps', 'explicit clear', 'different Browser', 'miss before question'])('resumes with %s', async kind => {
    const t = await setup();
    try {
      const open = t.open();
      if (kind === 'miss before question') t.expectMissBeforeQuestion();
      const alsoOpen = kind === 'different Browser' || kind === 'explicit clear';
      const main = alsoOpen ? [t.set] : [t.set, t.leaf('firstOpen', 'browser.view.open', open)];
      if (kind === 'explicit clear') main.push(t.leaf('clear', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules: null }));
      const body = alsoOpen
        ? [...main, t.wait, t.leaf('afterOpen', 'browser.view.open', { ...open, browserSessionId: kind === 'different Browser' ? 'other' : 'b' })]
        : kind === 'end steps' ? main : [...main, t.wait,
          ...(kind === 'ordinary' || kind === 'test' ? [t.msg('afterQuestion')] : [])];
      const definition = t.def(body, {
        ...(kind === 'test' || kind === 'miss before question' ? { purpose: 'test' } : {}),
        alwaysAtEnd: [...(kind === 'end steps' ? [t.wait] : []), t.msg('cleanup')],
      });
      const run = { ...await t.accept(definition), runId: randomUUID(), observesRunFromStart: true };
      let result = await t.coordinator().run(run);
      if (kind !== 'miss before question') {
        expect(result.state).toBe('waiting_for_review');
        await t.answer();
        result = await t.coordinator().run({ ...run, observesRunFromStart: false });
      }
      expect.soft(t.sent).toEqual(kind === 'ordinary' || kind === 'test' ? ['afterQuestion', 'cleanup'] : ['cleanup']);
      if (kind === 'miss before question') {
        expect(t.store.list().find(row => row.blockId === 'firstOpen')).toMatchObject({ lifecycle: 'completed' });
        expect(t.store.list().find(row => row.blockId === 'ask')).toMatchObject({
          lifecycle: 'failed', reason: 'browser_request_unanswered',
        });
        expect({ result, leaked: t.leaked }).toMatchObject({
          result: { state: 'failed', reason: 'browser_request_unanswered', reasonMessage: 'Payments · GET ' + t.address + '/missing-image' }, leaked: [],
        });
      } else {
        expect(result).toMatchObject({ state: 'succeeded' });
        if (alsoOpen) {
          expect(t.store.list().find(row => row.blockId === 'afterOpen')).toMatchObject({
            lifecycle: 'completed', result: { status: 'dispatched' },
          });
        } else expect(t.leaked).toEqual([]);
      }
    } finally { await t.close(); }
  });
  it.each([2, 20])('ordinary suite history reads with %i Browser steps', async count => {
    const t = await setup();
    try {
      const reads = { completedLists: 0, completedRows: 0 };
      const store: WorkflowCoordinatorStore = { ...t.store, listByLifecycle: request => {
        const rows = t.store.listByLifecycle(request);
        if (request.lifecycles.includes('completed')) {
          reads.completedLists++;
          reads.completedRows += rows.length;
        }
        return rows;
      } };
      const browser = automaticBrowserActions(t);
      const child = t.def([browser.open, ...Array.from({ length: count - 1 }, (_, index) =>
        t.leaf('observe' + index, 'browser.view.list', {}))], { purpose: 'test' });
      const definition = t.def([{ kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} }], { purpose: 'suite' });
      const result = await t.coordinator(store).run({ ...await t.accept(definition, child), runId: randomUUID(), observesRunFromStart: true });
      expect(result.state).toBe('succeeded');
      expect(reads).toEqual({ completedLists: 1, completedRows: count + 1 });
    } finally { await t.close(); }
  });

  it.each([2, 20])('prepared suite history reads with %i Browser steps', async count => {
    const t = await setup();
    try {
      const reads = { completedLists: 0, completedRows: 0 };
      const store: WorkflowCoordinatorStore = { ...t.store, listByLifecycle: request => {
        const rows = t.store.listByLifecycle(request);
        if (request.lifecycles.includes('completed')) {
          reads.completedLists++;
          reads.completedRows += rows.length;
        }
        return rows;
      } };
      const browser = automaticBrowserActions(t);
      const child = t.def([browser.open, ...Array.from({ length: count - 1 }, (_, index) =>
        t.leaf('observe' + index, 'browser.view.list', {}))], { purpose: 'test' });
      const definition = t.def([{ kind: 'group', id: 'outside-setup', purpose: 'setup', body: [browser.set] }, { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} }], { purpose: 'suite' });
      const result = await t.coordinator(store).run({ ...await t.accept(definition, child), runId: randomUUID(), observesRunFromStart: true });
      expect(result.state).toBe('succeeded');
      expect(t.leaked).toEqual([]);
      expect(reads.completedLists).toBe(1);
    } finally { await t.close(); }
  });

  it.each(['named Browser', 'wrapper scope', 'nested suite'] as const)(
    'applies the effective suite policy to a called test: %s', async scenario => {
      const t = await setup();
      try {
        const browser = automaticBrowserActions(t);
        const other = randomUUID();
        const setup = { kind: 'group', id: 'outside-setup', purpose: 'setup', body: [browser.set] } as const;
        const call = (id: string, workflowRef: string): WorkflowNestedLeafV1 =>
          ({ kind: 'workflow', id, workflowRef, input: {} });
        const member = call('first', t.childRef);
        const sibling = call('second', other);
        const override = t.leaf('allow', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, {
          rules: { v: 1, services: t.rules.services.map(service => ({
            id: service.id, name: service.name, origins: service.origins, mode: 'passThrough',
          })) },
        });
        const queriedOpen = (id: string, named = false, origin = t.address) => {
          const { commandId, browserSessionId, ...open } = t.open();
          return t.leaf(id, 'browser.view.open', { ...open, ...(named ? { browserSessionId } : {}),
            viewId: id, target: { ...open.target, url: origin + '/page' } });
        };
        const beforeEach = { kind: 'group', id: 'firstWrapper', body: [
          { kind: 'group', purpose: 'setup', id: 'firstSetup', body: [override] }, member,
        ], always: [t.msg('firstCleanup')] } as const;
        let second = t.def([queriedOpen('secondOpen'), browser.list], { purpose: 'test' });
        let first = t.def([queriedOpen('firstOpen', scenario === 'named Browser'), scenario === 'named Browser' ? t.leaf('observeNamed', 'browser.view.list', { browserSessionId: 'b' }) : browser.list], { purpose: 'test' });
        let blocks: WorkflowDefinitionV1['blocks'] = [setup, member];
        if (scenario === 'wrapper scope') blocks = [setup, beforeEach, sibling];
        if (scenario === 'nested suite') {
          const innerOrigin = t.address.replace('localhost', '127.0.0.1');
          const innerRules = { ...t.rules, services: [{ ...t.rules.services[0]!, id: 'other', origins: [innerOrigin] }] };
          first = t.def([{ ...setup, id: 'innerSetup', body: [t.leaf('innerPrepare',
            BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { rules: innerRules })] }, sibling], { purpose: 'suite' });
          second = t.def([queriedOpen('secondOpen'), queriedOpen('innerOpen', false, innerOrigin), browser.list], { purpose: 'test' });
        }
        const accepted = await t.accept(t.def(blocks, { purpose: 'suite' }), first, { id: other, definition: second });
        const opened: string[] = [];
        t.inspectOpenView(async (browserId, viewId) => {
          await t.readBody(browserId, viewId, scenario === 'wrapper scope' && viewId === 'firstOpen' ? 'real service' : 'prepared');
          opened.push(viewId);
          if (scenario === 'nested suite') {
            await t.readBody(browserId, 'innerOpen', 'prepared');
            opened.push('innerOpen');
          }
        });
        expect((await t.coordinator().run({ ...accepted, runId: randomUUID(), observesRunFromStart: true })).state).toBe('succeeded');
        expect(opened).toHaveLength(scenario === 'named Browser' ? 1 : 2);
        expect(t.leaked.filter(path => path === '/page')).toHaveLength(scenario === 'wrapper scope' ? 1 : 0);
      } finally { await t.close(); }
    },
  );

  it('loads Workflow 404 documents and keeps refused connection reasons in failed steps', async () => {
    const t = await setup();
    try {
      const listener = createServer();
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      const refused = 'http://127.0.0.1:' + (listener.address() as AddressInfo).port;
      await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
      const run = async (block: WorkflowActionLeafV1) => {
        const store = createInMemoryWorkflowCoordinatorStore();
        await t.coordinator(store).run({ ...await t.accept(t.def([block])), runId: randomUUID(), observesRunFromStart: true });
        return store.list().find(row => row.blockId === block.id);
      };
      const open = (id: string, url: string, viewId?: string) => {
        const input = t.open(id, viewId);
        return t.leaf(id, 'browser.view.open', { ...input, target: { ...input.target, url } });
      };
      const navigate = (id: string, url: string) => t.leaf(id, 'browser.navigate', {
        kind: 'navigate', commandId: id, browserSessionId: 'b', viewId: 'v', url,
      });

      expect(await run(open('missingOpen', t.address + '/missing-open'))).toMatchObject({ lifecycle: 'completed' });
      await t.readBody('b', 'v', '/missing-open');
      expect(await run(navigate('missingNavigate', t.address + '/missing-navigate'))).toMatchObject({ lifecycle: 'completed' });
      await t.readBody('b', 'v', '/missing-navigate');

      for (const step of [navigate('refusedNavigate', refused), open('refusedOpen', refused, 'refused-view')]) {
        expect(await run(step)).toMatchObject({
          lifecycle: 'failed',
          failureCause: { phase: step.actionId, nativeErrorCode: 'net::ERR_CONNECTION_REFUSED' },
        });
      }
    } finally { await t.close(); }
  });

  it('refuses a named Browser already open without the suite answers', async () => {
    const t = await setup();
    try {
      const open = t.open('warm-up', 'already-open');
      expect(await act(t, 'browser.view.open', {
        ...open, target: { ...open.target, url: t.address + '/warm-up' },
      })).toMatchObject({ status: 'dispatched' });
      await t.readBody('b', 'already-open', 'real service');
      const browser = automaticBrowserActions(t);
      const child = t.def([t.leaf('open', 'browser.view.open', t.open('suite-open', 'suite-view'))], { purpose: 'test' });
      const suite = t.def([
        { kind: 'group', id: 'outside-setup', purpose: 'setup', body: [browser.set] },
        { kind: 'workflow', workflowRef: t.childRef, id: 'member', input: {} },
      ], { purpose: 'suite' });
      const run = { ...await t.accept(suite, child), runId: randomUUID(), observesRunFromStart: true };
      expect(await t.coordinator().run(run)).toMatchObject({ state: 'failed' });
      expect(t.store.list().find(row => row.blockId === 'open')).toMatchObject({
        lifecycle: 'failed', reason: 'browser_request_rules_unsupported',
      });
      const member = t.store.list().find(row => row.blockId === 'member');
      expect(member).toMatchObject({ lifecycle: 'failed', reason: 'workflow_not_set_up' });
      expect(readWorkflowTestOutcomeV1([{ index: { lifecycle: member!.lifecycle },
        progress: { reason: { code: member!.reason! } } }])).toBe('not_set_up');
      expect(t.leaked).not.toContain('/page');
    } finally { await t.close(); }
  });

  it.each(['pass', 'fail', 'stop', 'conflict', 'empty', 'no owner'] as const)('records two tests from their initial navigation (%s)', async outcome => {
    const t = await setup();
    try {
      const file = 'answers.har';
      const location = join(t.root, file);
      const old = 'original answers';
      await writeFile(location, old);
      const expectedHash = createHash('sha256').update(old).digest('hex');
      const set = t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, {
        rules: { v: 1, services: [{ id: 'outside', name: 'Payments', mode: 'passThrough',
          origins: [outcome === 'empty' ? 'https://unused.test' : t.address], record: { file, expectedHash } }] },
      });
      const test = (path: string, last = false) => t.def([
        t.leaf('open', 'browser.view.open', { kind: 'openView', platform: 'web', engineOverride: 'managed',
          target: { kind: 'externalUrl', targetId: 'page', url: t.address + path } }),
        automaticBrowserActions(t).list,
        ...(last && outcome === 'fail' ? [t.msg('alwaysFailed')] : []),
      ], { purpose: 'test' });
      const next = randomUUID();
      const suite = t.def([
        { kind: 'group', id: 'setup', purpose: 'setup', body: [set] },
        { kind: 'workflow', id: 'first', workflowRef: t.childRef, input: {} },
        { kind: 'workflow', id: 'second', workflowRef: next, input: {} },
      ], { purpose: 'suite' });
      const runId = randomUUID();
      const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      const snapshot = await t.accept(suite, test('/record-first/fixture-late-credential'),
        { id: next, definition: test('/record-second', true) }, randomUUID());
      const controller = new AbortController();
      await t.store.ensureIntent({ key: rootKey, recordId: rootKey, logicalInvocationRecordId: rootKey,
        runId, blockId: '$root', blockKind: 'root', memberOrdinal: '0', path: { blockId: '$root', scope: [] },
        attempt: 0, lifecycle: 'running', acceptedAtMs: 1 });
      const activeRecordings: unknown[] = [];
      let fileBeforeSecond: string | undefined;
      let openedSecond = false;
      let bodyProbeFailed = false;
      t.inspectOpenView(async (browserId, viewId) => {
        try { await t.readBody(browserId, viewId, 'real service'); }
        catch (error) { bodyProbeFailed = true; throw error; }
      });
      t.beforeOpenView(async input => {
        activeRecordings.push((await t.store.readInvocationBindingRow(rootKey))?.progress.answerRecording);
        if (!JSON.stringify(input).includes('/record-second')) return;
        openedSecond = true;
        fileBeforeSecond = await readFile(location, 'utf8');
        if (outcome === 'conflict') await writeFile(location, 'concurrent edit');
        if (outcome === 'stop') controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      });
      let recording: Recording | undefined;
      const retain = outcome === 'no owner' ? undefined : (next: Recording) => { recording = next; };
      const result = await t.coordinator(undefined, undefined, undefined, retain)
        .run({ ...snapshot, runId, observesRunFromStart: true, signal: controller.signal });
      if (outcome === 'no owner') {
        expect((await readFile(location, 'utf8')) === old).toBe(true);
        expect(result).toMatchObject({ state: 'failed' });
        return;
      }
      const diagnostic = JSON.stringify({ state: result.state, reason: result.reason, rows: t.rows() });
      expect(bodyProbeFailed, diagnostic).toBe(false);
      expect(openedSecond, diagnostic).toBe(true);
      expect(activeRecordings).toEqual([{ status: 'recording' },
        outcome === 'empty' ? { status: 'recording' } : { status: 'recording', count: 1 }]);
      expect(fileBeforeSecond).toBe(old);
      expect(result.state, diagnostic).toBe(outcome === 'fail' ? 'failed' : outcome === 'stop' ? 'cancelled' : 'succeeded');
      expect(await readFile(location, 'utf8')).toBe(outcome === 'conflict' ? 'concurrent edit' : old);
      const finish = await recording?.finish();
      recording?.dispose();
      const bytes = await readFile(location, 'utf8');
      if (outcome === 'pass') {
        expect(bytes.includes('fixture-late-credential')).toBe(false);
        expect(JSON.parse(bytes).log.entries.map((entry: { request: { url: string } }) =>
          new URL(entry.request.url).pathname)).toEqual(['/record-first/REDACTED', '/record-second']);
        expect(finish).toMatchObject({ status: 'saved', count: 2, file });
      } else {
        expect(bytes).toBe(outcome === 'conflict' ? 'concurrent edit' : old);
        const errorCode = outcome === 'conflict' ? 'hash_mismatch'
          : outcome === 'empty' ? 'browser_har_no_answers' : 'browser_har_run_did_not_pass';
        const status = finish ?? (await t.store.readInvocationBindingRow(rootKey))?.progress.answerRecording;
        expect(status).toMatchObject({ status: 'unsaved', errorCode });
      }
    } finally { await t.close(); }
  });

  it.each(['file-backed', 'preflight only', 'replay'] as const)('handles Chromium preflights in a %s recording', async variant => {
    const t = await setup();
    try {
      const file = 'cors.har';
      const preflightOnly = variant === 'preflight only';
      const checksReplay = variant === 'replay';
      const outside = t.address.replace('localhost', '127.0.0.1');
      const service = { id: 'outside', name: 'Outside', origins: [outside] };
      const child = t.def([
        t.leaf('open', 'browser.view.open', { kind: 'openView', platform: 'web', engineOverride: 'managed',
          target: { kind: 'externalUrl', targetId: 'cors', url: t.address + '/record-inline' } }),
        automaticBrowserActions(t).list,
      ], { purpose: 'test' });
      const runId = randomUUID();
      const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      await t.store.ensureIntent({ key: rootKey, recordId: rootKey, logicalInvocationRecordId: rootKey,
        runId, blockId: '$root', blockKind: 'root', memberOrdinal: '0', path: { blockId: '$root', scope: [] },
        attempt: 0, lifecycle: 'running', acceptedAtMs: 1 });
      const run = async (rules: Parameters<typeof t.leaf>[2]['rules'], store: WorkflowCoordinatorStore, retain?: (recording: Recording) => void) => {
        const snapshot = await t.accept(t.def([
          { kind: 'group', id: 'setup', purpose: 'setup', body: [t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { rules })] },
          { kind: 'workflow', workflowRef: t.childRef, id: 'member', input: {} },
        ], { purpose: 'suite' }), child, undefined, retain ? randomUUID() : undefined);
        return t.coordinator(store, undefined, undefined, retain).run({ ...snapshot, runId: retain ? runId : randomUUID(), observesRunFromStart: true });
      };
      let replay = false;
      t.inspectOpenView(async (browserId, viewId) => {
        await t.readBody(browserId, viewId, 'loading');
        const capture = t.runtime.contextCapture!;
        const page = capture.resolvePageHandle({ browserSessionId: browserId, viewId })!;
        await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
          expression: `(async () => {
            ${replay || !checksReplay ? '' : `await (await fetch(${JSON.stringify(t.address + '/corr5-real-options')}, { method: 'OPTIONS' })).text();`}
            const response = await fetch(${JSON.stringify(outside + (preflightOnly ? '/corr6-preflight-only' : '/corr5-cors'))},
                { method: 'POST', headers: { 'X-Fixture': 'value' } })
                .catch(error => { if (!${preflightOnly}) throw error; return new Response('preflight rejected'); });
            document.body.textContent = await response.text();
          })()`, awaitPromise: true,
        } });
        await t.readBody(browserId, viewId, preflightOnly ? 'preflight rejected' : 'cross-origin answer');
      });
      const retained: Recording[] = [];
      expect(await run({ v: 1, services: [{ ...service, origins: checksReplay ? [outside, t.address] : [outside], mode: 'passThrough', record: { file, expectedHash: 'absent' } }] },
        t.store, recording => retained.push(recording))).toMatchObject({ state: 'succeeded' });
      const active = (await t.store.readInvocationBindingRow(rootKey))?.progress.answerRecording;
      const saved = await retained[0]?.finish();
      if (preflightOnly) {
        expect(t.leaked.filter(path => path === '/corr6-preflight-only')).toHaveLength(1);
        expect({ active, saved }).toEqual({
          active: { status: 'recording' },
          saved: { status: 'unsaved', count: 0, errorCode: 'browser_har_no_answers' },
        });
        await expect(readFile(join(t.root, file))).rejects.toMatchObject({ code: 'ENOENT' });
        return;
      }
      expect(saved).toMatchObject({ status: 'saved', file });
      const bytes = await readFile(join(t.root, file), 'utf8');
      if (!checksReplay) {
        expect({ active, saved }).toMatchObject({
          active: { status: 'recording', count: 1 },
          saved: { status: 'saved', count: 1, file },
        });
        const har = readBrowserHar(bytes);
        expect(har.log.entries.map(({ request }) => request.method).sort()).toEqual(['OPTIONS', 'POST']);
        expect(projectBrowserHarAnswers(har, url => url === outside + '/corr5-cors', { excludeWithheld: true }))
          .toMatchObject({ answers: [expect.objectContaining({ method: 'POST' })], omittedCount: 0 });
        return;
      }
      expect(JSON.parse(bytes).log.entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ request: expect.objectContaining({ method: 'OPTIONS', url: outside + '/corr5-cors',
          headers: expect.arrayContaining([expect.objectContaining({ name: expect.stringMatching(/^access-control-request-method$/i), value: 'POST' })]),
        }), _omitted: expect.objectContaining({ responseBody: expect.any(String) }) }),
        expect.objectContaining({ request: expect.objectContaining({ method: 'OPTIONS', url: t.address + '/corr5-real-options',
          headers: expect.not.arrayContaining([expect.objectContaining({ name: expect.stringMatching(/^access-control-request-method$/i) })]),
        }), _omitted: expect.objectContaining({ responseBody: expect.any(String) }) }),
      ]));
      const projected = projectBrowserHarAnswers(readBrowserHar(bytes), url =>
        url === outside + '/corr5-cors' || url === t.address + '/corr5-real-options', { excludeWithheld: true });
      expect(projected.omittedCount).toBe(1);
      expect(projected.answers).toEqual([expect.objectContaining({ method: 'POST', path: '/corr5-cors' })]);

      replay = true;
      t.leaked.length = 0;
      expect(await run({ v: 1, services: [{ ...service, mode: 'answers', answers: projected.answers }] },
        createInMemoryWorkflowCoordinatorStore())).toMatchObject({ state: 'succeeded' });
      expect(t.leaked).not.toContain('/corr5-cors');
    } finally { await t.close(); }
  });

  it('keeps network diagnostics for another service while recording and withholds the recorded path', async () => {
    const t = await setup();
    const diagnostics = createBrowserDiagnosticsDaemonStore({ machineId: 'machine' });
    const capture = t.runtime.contextCapture!;
    const diagnosticRuntime = createSidecarCdpDiagnosticsRuntime({ ownerAccountId: 'workflow-requester', store: diagnostics,
      isEnabled: () => true, contextCapture: {
        ...capture, getNavigationState: capture.getNavigationState!, subscribeCdpEvents: capture.subscribeCdpEvents!,
        subscribeViewLifecycle: capture.subscribeViewLifecycle!,
      } });
    try {
      const file = 'answers.har';
      const other = t.address.replace('localhost', '127.0.0.1');
      const key = 'fixture-late-credential';
      const initial = automaticBrowserActions(t);
      let diagnosticFailure: unknown;
      const observeRequests = async (browserSessionId: string, viewId: string) => {
        await t.readBody(browserSessionId, viewId, 'real service');
        await vi.waitFor(() => {
          expect(diagnostics.getSnapshot().events).toContainEqual(expect.objectContaining({
            kind: 'diagnostics.available', family: 'network', browserSessionId, viewId,
          }));
        });
        const page = capture.resolvePageHandle({ browserSessionId, viewId })!;
        await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
          expression: `(async () => {
            await (await fetch(${JSON.stringify(other + '/ordinary-network')}, { mode: 'no-cors' })).text();
            await (await fetch(${JSON.stringify('/record-network/' + key)})).text();
          })()`, awaitPromise: true,
        } });
        await vi.waitFor(() => {
          const events = diagnostics.getSnapshot().events.filter(event => event.family === 'network');
          const finished = (origin: string, path: string) => events.some(event =>
            event.kind === 'network.finished' && expect.objectContaining({
              status: 200, url: { origin, path, queryKeys: [] },
            }).asymmetricMatch(event.data));
          expect(finished(other, '/ordinary-network'), 'unrelated service retains its path and status').toBe(true);
          expect(JSON.stringify(events).includes(key), 'recorded service path stays private').toBe(false);
          expect(finished(t.address, '/'), 'recorded service retains its origin and status').toBe(true);
        });
      };
      t.inspectOpenView(async (browserSessionId, viewId) => {
        try { await observeRequests(browserSessionId, viewId); }
        catch (error) { diagnosticFailure = error; }
      });
      const run = await t.accept(t.def([
        { kind: 'group', id: 'setup', purpose: 'setup', body: [t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, {
          rules: { v: 1, services: [{ id: 'outside', name: 'Payments', mode: 'passThrough',
            origins: [t.address], record: { file, expectedHash: 'absent' } }] },
        })] },
        { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} },
      ], { purpose: 'suite' }), t.def([
        t.leaf('open', 'browser.view.open', { kind: 'openView', platform: 'web', engineOverride: 'managed',
          target: { kind: 'externalUrl', targetId: 'page', url: t.address + '/record-second' } }),
        initial.list,
      ], { purpose: 'test' }), undefined, randomUUID());
      let recording: Recording | undefined;
      const coordinator = t.coordinator(undefined, undefined, undefined, value => { recording = value; });
      const result = await coordinator.run({ ...run, runId: randomUUID(), observesRunFromStart: true });
      if (diagnosticFailure) throw diagnosticFailure;
      expect(result, JSON.stringify(t.rows())).toMatchObject({ state: 'succeeded' });
      expect(await recording?.finish()).toMatchObject({ status: 'saved', count: 2 });
      expect((await readFile(join(t.root, file), 'utf8')).includes(key)).toBe(false);
      recording?.dispose();
    } finally { diagnosticRuntime.dispose(); await t.close(); }
  });

  it('records one outside answer for a sized test and replays it in both Browsers', async () => {
    const t = await setup();
    try {
      const file = 'sizes.har';
      const url = t.address + '/record-sized';
      const phone = { kind: 'custom', width: 390, height: 844 } as const;
      const desktop = { kind: 'custom', width: 900, height: 700 } as const;
      const open = t.leaf('open', 'browser.view.open', {
        kind: 'openView', platform: 'web', engineOverride: 'managed',
        target: { kind: 'externalUrl', targetId: 'page', url },
      });
      const child = t.def([
        { ...open, input: { ...open.input, emulation: { kind: 'input', name: 'browser_size' } } },
        automaticBrowserActions(t).list,
      ], { purpose: 'test', inputs: [{ name: 'browser_size', valueType: 'json', required: false, default: phone }] });
      const run = async (record: boolean, store: WorkflowCoordinatorStore, retain?: (recording: Recording) => void) => {
        const service = { id: 'outside', name: 'Payments', origins: [t.address] };
        const prepare = t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, {
          rules: { v: 1, services: [record
            ? { ...service, mode: 'passThrough', record: { file, expectedHash: 'absent' } }
            : { ...service, mode: 'answers', recordingFile: file }] },
        });
        const suite = t.def([
          { kind: 'group', id: 'setup', purpose: 'setup', body: [prepare] },
          { kind: 'loop', id: 'sizes', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
            items: { kind: 'literal', value: [{ name: 'Phone', emulation: phone }, { name: 'Desktop', emulation: desktop }] } },
            body: [{ kind: 'workflow', id: 'member', workflowRef: t.childRef,
              input: { browser_size: { kind: 'item', field: 'value', path: ['emulation'] } } }],
          },
        ], { purpose: 'suite' });
        const snapshot = await t.accept(suite, child, undefined, record ? randomUUID() : undefined);
        return t.coordinator(store, undefined, undefined, retain).run({
          ...snapshot, runId: randomUUID(), observesRunFromStart: true,
        });
      };
      const opened: unknown[] = [];
      const viewed = new Set<string>();
      t.beforeOpenView(async input => {
        if (input && typeof input === 'object' && 'emulation' in input) opened.push(input.emulation);
      });
      t.inspectOpenView(async (browserId, viewId) => {
        await t.readBody(browserId, viewId, 'real service');
        viewed.add(browserId);
      });
      const retained: Recording[] = [];
      expect(await run(true, t.store, recording => retained.push(recording))).toMatchObject({ state: 'succeeded' });
      expect(retained).toHaveLength(1);
      try {
        expect(await retained[0]?.finish()).toMatchObject({ status: 'saved', file });
        const har = JSON.parse(await readFile(join(t.root, file), 'utf8'));
        expect(har.log.entries.map((entry: { request: { url: string } }) => entry.request.url)).toContain(url);
      } finally { retained[0]?.dispose(); }
      expect(opened).toHaveLength(2);
      expect(opened).toEqual(expect.arrayContaining([phone, desktop]));
      expect(viewed.size).toBe(2);

      opened.length = 0;
      viewed.clear();
      t.leaked.length = 0;
      expect(await run(false, createInMemoryWorkflowCoordinatorStore())).toMatchObject({ state: 'succeeded' });
      expect(opened).toHaveLength(2);
      expect(opened).toEqual(expect.arrayContaining([phone, desktop]));
      expect(viewed.size).toBe(2);
      expect(t.leaked).not.toContain('/record-sized');
    } finally { await t.close(); }
  });

  it.each(['saved', 'file saved after publication failure', 'lost verdict', 'Stop at verdict', 'completed with failures', 'write conflict',
    'inline plain', 'inline e2ee', 'inline failed', 'inline stopped', 'inline refused publication',
    'inline lost publication', 'inline missed attachment', 'inline lost attachment reply', 'inline Home stays away'] as const)(
    'settles a recording through the production executor (%s)', async outcome => {
      const inline = outcome.startsWith('inline');
      const fileSaved = outcome === 'saved' || outcome === 'file saved after publication failure';
      const accountId = 'workflow-requester';
      const t = await setup(undefined, inline ? { role: 'use', actorAccountId: accountId, custodianAccountId: 'installed-account',
        machineId: 'machine', installationId: 'installation', encryptionMode: 'plain' } : undefined);
      try {
        t.observeRecording();
        const encrypted = outcome === 'inline e2ee';
        const stopped = outcome === 'Stop at verdict' || outcome === 'inline stopped';
        const failed = outcome === 'completed with failures' || outcome === 'inline failed';
        const machineId = 'machine';
        const runId = randomUUID();
        const file = 'answers.har';
        const location = join(t.root, file);
        const old = 'original answers';
        await writeFile(location, old);
        const expectedHash = createHash('sha256').update(old).digest('hex');
        const setup = t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, {
          rules: { v: 1, services: [{ id: 'outside', name: 'Payments', mode: 'passThrough',
            origins: [t.address], record: inline ? { destination: 'suite' } : { file, expectedHash } }] },
        });
        const declaredOutput = outcome === 'inline plain';
        const reference = (blockId: string) => ({
          kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path: [],
        });
        const observed = automaticBrowserActions(t).list;
        const child = t.def([
          t.leaf('open', 'browser.view.open', { kind: 'openView', platform: 'web', engineOverride: 'managed',
            target: { kind: 'externalUrl', targetId: 'page', url: t.address + (inline ? '/record-inline' : '/record-first') } }),
          observed,
        ], { purpose: 'test', ...(declaredOutput ? { finalOutput: reference(observed.id) } : {}) });
        t.inspectOpenView(async (browserId, viewId) => {
          if (!inline) return t.readBody(browserId, viewId, 'real service');
          await t.readBody(browserId, viewId, 'loading');
          const capture = t.runtime.contextCapture!;
          const page = capture.resolvePageHandle({ browserSessionId: browserId, viewId })!;
          await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
            expression: `document.cookie = ${JSON.stringify('fixture_cookie=' + recordingCredentials.cookie + '; Path=/')};
              fetch(${JSON.stringify('/record-inline-data?api_key=' + recordingCredentials.query)},
                { headers: { Authorization: ${JSON.stringify('Bearer ' + recordingCredentials.authorization)} } })
                .then(async r => { document.body.textContent = r.ok && (await r.json()).message === 'safe replay' ? 'real service' : 'fixture refused'; })`,
            awaitPromise: true,
          } });
          await t.readBody(browserId, viewId, 'real service');
        });
        const snapshot = await t.accept(t.def([
          { kind: 'group', id: 'setup', purpose: 'setup', body: [setup] },
          { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {}, onFailure: { then: 'continue' } },
        ], { purpose: 'suite', ...(declaredOutput ? { finalOutput: reference('member') } : {}),
          ...(failed ? { alwaysAtEnd: [t.msg('alwaysFailed')] } : {}) }),
        child, undefined, randomUUID());
        const secret = new Uint8Array(32).fill(7);
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
          material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } });
        const accountEncryption: AvailableAutomationAccountEncryptionV1 = encrypted
          ? { kind: 'available', witness: { mode: 'e2ee', version: 1,
            contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material }
          : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
        const witness = accountEncryption.witness;
        const randomBytes = (length: number) => new Uint8Array(length).fill(5);
        const census = encrypted ? await createEncryptedWorkflowRunKeyCensusFixture({ runId, accountId, witness,
          recoverySecret: secret, randomBytes }) : undefined;
        const prepared = census ? await prepareWorkflowRunDataKeyV1({ accountId, encryption: accountEncryption, census, randomBytes }) : null;
        const runCrypto = prepared?.runCrypto ?? { mode: 'plain' as const };
        const ownerEnvelope = prepared?.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          ...(runCrypto.mode === 'plain' ? runCrypto : { ...runCrypto, randomBytes }),
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot,
        }));
        const home = createWorkflowRunStorageTestkit({ accountId, machineId, runId, origin: { kind: 'direct' }, acceptedEnvelope,
          ...(census ? { state: 'claimed', keyCensus: { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope } } : {}) });
        const statesAtWrite: ReturnType<typeof home.run>['state'][] = [];
        t.beforeSaveRecording(() => { statesAtWrite.push(home.run().state); });
        const rejectedVerdict = new Error('Home did not commit the verdict');
        const publicationError = outcome === 'inline refused publication'
          ? Object.assign(new Error('Home refused the recording'), { code: 'storage_unavailable' })
          : new Error('Home did not acknowledge the recording');
        const publications: string[] = [];
        const storage = {
          observeChanges: home.observeChanges,
          execute: async (...args: Parameters<typeof home.execute>) => {
            const [operation] = args;
            if (operation.operation === 'invocations.fact' && operation.resolution === 'root_answer_recording') {
              publications.push(operation.suiteAnswerRecordingEnvelope ? 'attachment' : 'status');
              if (outcome === 'inline Home stays away' || (outcome === 'file saved after publication failure' && publications.length === 1)) {
                throw publicationError;
              }
              if (operation.suiteAnswerRecordingEnvelope) {
                if (outcome === 'inline refused publication' || outcome === 'inline lost publication') throw publicationError;
                if (outcome === 'inline missed attachment' || outcome === 'inline lost attachment reply') {
                  await home.execute(outcome === 'inline missed attachment'
                    ? { ...operation, suiteAnswerRecordingEnvelope: undefined } : operation);
                  throw publicationError;
                }
              }
            }
            if (operation.operation === 'transition' && operation.state === 'succeeded') {
              if (outcome === 'lost verdict') throw rejectedVerdict;
              if (stopped) home.requestControl('cancelled');
              if (outcome === 'write conflict') await writeFile(location, 'concurrent edit');
            }
            return home.execute(...args);
          },
        };
        const coordinate = createProductionWorkflowRunCoordinator({
          token: 'token', accountId, machineId, storage,
          execution: {
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
            serverId: 'home', machineAdmissionTransport: vi.fn() as never,
            resolveExistingSessionConversation: async () => null,
            detachedRun: { actionExecutor: t.executor, resolveSessionConversation: async () => null } as never,
            action: { executor: t.executor, buildContext: async params => ({ ...buildWorkflowActionContext(params), bypassApprovals: true }),
              observeRun: async () => { throw new Error('unexpected observation'); } },
          },
          resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
          resolveAccountEncryption: async () => accountEncryption,
          isAcceptedAuthorizationCurrent: async () => true,
          workspaceScm: {
            realizeWorktree: async () => { throw new Error('unexpected worktree'); },
            inspectLocation: async () => ({ canonicalPath: t.root,
              inspection: { rootPath: t.root, isGitRepository: !inline, isWorktree: false, branch: 'main', committedRevision: 'abc' } }),
            verifyRecordedWorkspace: async () => 'available',
          },
        });
        const readProgress = (row: ReturnType<typeof home.rows>[number]) => openWorkflowProgressSnapshotV1({
          ...runCrypto, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
            sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
            memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
          destinationEnvelopes: row.destinationEnvelopes,
        });
        const result = coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, accountCurrentness: witness });
        if (outcome === 'lost verdict') {
          await expect(result).rejects.toThrow(rejectedVerdict);
          expect(home.run().state).toBe('running');
        } else if (stopped) {
          await expect(result).resolves.toMatchObject({ state: 'cancelled' });
          expect(home.run().state).toBe('cancelled');
        } else {
          const value = await result;
          const reasons = home.rows().map(row => {
            const progress = readProgress(row);
            return progress.kind === 'available' ? [progress.content.invocationPath.blockId, progress.content.reason?.code] : [progress.kind];
          });
          expect(value, JSON.stringify(reasons)).toMatchObject({ state: 'succeeded',
            ...(failed ? { completedWithFailures: true } : {}) });
          expect(home.run().state).toBe('succeeded');
        }
        const shouldWrite = fileSaved || outcome === 'write conflict';
        expect(statesAtWrite).toEqual(shouldWrite ? ['succeeded'] : []);
        const bytes = await readFile(location, 'utf8');
        if (fileSaved) expect(JSON.parse(bytes).log.entries).toHaveLength(1);
        else expect(bytes).toBe(outcome === 'write conflict' ? 'concurrent edit' : old);

        // A retained real recorder can no longer publish after any of these terminal paths.
        await expect(t.recording()?.finish()).resolves.toMatchObject({
          status: 'unsaved', errorCode: 'browser_request_rules_recording_unavailable',
        });
        expect(await readFile(location, 'utf8')).toBe(bytes);
        if (outcome === 'lost verdict' || stopped) return;
        const row = home.rows().find(row => row.index.parentRecordId === null)!;
        const opened = readProgress(row);
        if (inline) {
          expect(opened.kind).toBe('available');
          if (opened.kind !== 'available') throw new Error('Expected the requester’s root content');
          expect(opened.content.result).toBeUndefined();
          if (declaredOutput) {
            const producer = home.rows().map(readProgress).find(read => read.kind === 'available'
              && read.content.invocationPath.blockId === observed.id);
            if (producer?.kind !== 'available') throw new Error('Expected the called test output');
            expect(producer.content.result).toBeDefined();
            const final = openWorkflowFinalResultStoredEnvelopeV1({
              ...runCrypto, envelope: parseWorkflowStoredContentEnvelopeV1(home.resultEnvelope()),
              binding: { v: 1, purpose: 'final_result', accountId, runId },
            });
            expect(final).toMatchObject({ kind: 'available', content: { result: { value: producer.content.result } } });
          }
          expect(row.contentEnvelope).not.toContain('suite-answer-recording');
          const exact = await home.execute({ operation: 'invocations.get', runId, invocationId: row.index.id });
          expect(exact).toHaveProperty('invocation.index.id', row.index.id);
          const openedAttachment = row.filmEnvelope === undefined ? undefined : openWorkflowInvocationFilmStoredEnvelopeV1({
            ...runCrypto, envelope: parseWorkflowStoredContentEnvelopeV1(row.filmEnvelope),
            binding: { v: 1, purpose: 'invocation_film', accountId, runId, recordId: row.index.id },
          });
          const recording = openedAttachment?.kind === 'available' && openedAttachment.content.status === 'suite_answers'
            ? openedAttachment.content.recording : undefined;
          if (failed) {
            expect(recording).toBeUndefined();
            expect(opened.content.answerRecording).toMatchObject({ status: 'unsaved', errorCode: 'browser_har_run_did_not_pass' });
            return;
          }
          if (outcome === 'inline Home stays away') {
            expect(recording).toBeUndefined();
            expect(opened.content.answerRecording).toMatchObject({ status: 'recording', count: 2 });
            expect(publications).toEqual(['attachment', 'status']);
            return;
          }
          if (outcome === 'inline refused publication' || outcome === 'inline lost publication' || outcome === 'inline missed attachment') {
            expect(recording).toBeUndefined();
            expect(opened.content.answerRecording).toMatchObject({ status: 'unsaved', count: 2,
              errorCode: outcome === 'inline refused publication' ? 'storage_unavailable' : 'browser_har_recording_lost' });
            expect(publications).toEqual(['attachment', 'status']);
            return;
          }
          if (outcome === 'inline lost attachment reply') expect(publications).toEqual(['attachment']);
          expect(recording).toMatchObject({ serviceId: 'outside' });
          if (!recording) throw new Error('Expected inline answers');
          expect(recording.answers).toHaveLength(2);
          expect(opened.content.answerRecording).toBeUndefined();
          for (const credential of Object.values(recordingCredentials)) {
            expect(JSON.stringify(recording)).not.toContain(credential);
          }
          const location = '/record-inline-data';
          expect(recording.answers.find(answer => answer.path === location)).toMatchObject({
            query: 'api_key=REDACTED', headers: expect.not.objectContaining({ 'set-cookie': expect.anything() }),
          });
          const replay = createPreparedBrowserRequests({ v: 1, services: [{ id: 'outside', name: 'Payments',
            mode: 'answers', origins: [t.address], answers: recording.answers }] });
          expect(replay.answerRequest({ method: 'GET', address: t.address + location + '?api_key=another-credential' }))
            .toMatchObject({ kind: 'answer', answer: { status: 200, body: { data: expect.stringContaining('safe replay') } } });
          if (encrypted) {
            expect(row.filmEnvelope).not.toContain('safe replay');
            expect(openWorkflowProgressSnapshotV1({
              mode: 'e2ee', runDataKey: new Uint8Array(32).fill(9),
              envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
              binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
                sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
                memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
            }).kind).not.toBe('available');
          }
          return;
        }
        if (outcome === 'file saved after publication failure') expect(publications).toEqual(['status', 'status']);
        expect(opened).toMatchObject({ kind: 'available', content: { answerRecording: fileSaved
          ? { status: 'saved', count: 1, file, serviceId: 'outside' }
          : { status: 'unsaved', count: 1, errorCode: outcome === 'write conflict' ? 'hash_mismatch' : 'browser_har_run_did_not_pass' },
        } });
      } finally { await t.close(); }
    },
  );

  it('records only the distinct outside origins reached by a suite without rules', async () => {
    const t = await setup(undefined, undefined, true);
    try {
      const browser = automaticBrowserActions(t);
      const child = t.def([
        t.leaf('open', 'browser.view.open', { kind: 'openView', platform: 'web', engineOverride: 'managed', target: {
          kind: 'externalUrl', targetId: 'app', url: t.address.replace('localhost', 'app.suite-fixture.test') + '/outside-services',
        } }),
        browser.list,
      ], { purpose: 'test' });
      const snapshot = await t.accept(t.def([
        { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} },
      ], { purpose: 'suite' }), child, undefined, randomUUID());
      t.inspectOpenView((browserId, viewId) => t.readBody(browserId, viewId, 'services reached'));

      const accountId = 'workflow-requester';
      const machineId = 'machine';
      const runId = randomUUID();
      const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        acceptedSnapshot: snapshot,
      }));
      const home = createWorkflowRunStorageTestkit({ accountId, machineId, runId, origin: { kind: 'direct' }, acceptedEnvelope });
      const coordinate = createProductionWorkflowRunCoordinator({
        token: 'token', accountId, machineId, storage: home,
        execution: {
          credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
          serverId: 'home', machineAdmissionTransport: vi.fn() as never,
          resolveExistingSessionConversation: async () => null,
          detachedRun: { actionExecutor: t.executor, resolveSessionConversation: async () => null } as never,
          action: { executor: t.executor, buildContext: async params => ({ ...buildWorkflowActionContext(params), bypassApprovals: true }),
            observeRun: async () => { throw new Error('unexpected observation'); } },
        },
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }),
        isAcceptedAuthorizationCurrent: async () => true,
        workspaceScm: {
          realizeWorktree: async () => { throw new Error('unexpected worktree'); },
          inspectLocation: async () => ({ canonicalPath: t.root,
            inspection: { rootPath: t.root, isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' } }),
          verifyRecordedWorkspace: async () => 'available',
        },
      });
      const result = await coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, accountCurrentness: witness });
      expect(result, JSON.stringify({ result, requests: t.leaked })).toMatchObject({ state: 'succeeded' });
      expect(t.leaked).toEqual(expect.arrayContaining(['/same-origin', '/loopback', '/one?secret=hidden', '/again', '/two']));
      const row = home.rows().find(row => row.index.parentRecordId === null)!;
      expect(openWorkflowProgressSnapshotV1({
        mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
          memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
        destinationEnvelopes: row.destinationEnvelopes,
      })).toMatchObject({ kind: 'available', content: {
        outsideServiceOrigins: [
          t.address.replace('localhost', 'one.suite-fixture.test'),
          t.address.replace('localhost', 'two.suite-fixture.test'),
        ],
      } });
    } finally { await t.close(); }
  });

  function automaticBrowserActions(t: Awaited<ReturnType<typeof setup>>) {
    const { browserSessionId, viewId, commandId, ...open } = t.open();
    return {
      set: t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { rules: t.rules }),
      open: t.leaf('open', 'browser.view.open', open),
      reopen: t.leaf('reopen', 'browser.view.open', open),
      list: t.leaf('observe', 'browser.view.list', {}),
    };
  }

  it.each(['passThrough', 'answers', 'block'] as const)(
    'installs a called test’s answers after restart only when the suite uses no live preparation (%s)', async mode => {
      const t = await setup();
      try {
        const browser = automaticBrowserActions(t);
        const services = t.rules.services.flatMap(({ id, name, origins, answers }) => [
          { id, name, origins, mode, ...(mode === 'answers' ? { answers } : {}) },
          { id: 'other', name: 'Another service', origins: [t.address.replace('localhost', '127.0.0.1')], mode },
        ]);
        const suiteSet = t.leaf('suiteSet', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { rules: { v: 1, services } });
        const suite = t.def([
          { kind: 'group', id: 'parentSetup', purpose: 'setup', body: [suiteSet] },
          t.wait,
          { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} },
        ], { purpose: 'suite' });
        const child = t.def([browser.set, browser.open, browser.list], { purpose: 'test' });
        const accepted = await t.accept(suite, child);
        const run = { ...accepted, runId: randomUUID(), observesRunFromStart: true };
        let observed = false;
        t.inspectOpenView(async (browserId, viewId) => {
          await t.readBody(browserId, viewId, 'prepared');
          expect(t.runtime.requestRules.read(browserId).services).toEqual([
            expect.objectContaining({ serviceId: 'other', mode: 'passThrough' }),
            expect.objectContaining({ serviceId: 'outside', mode: 'answers' }),
          ]);
          observed = true;
        });

        expect(await t.coordinator().run(run)).toMatchObject({ state: 'waiting_for_review' });
        expect(t.rows()).toContainEqual(['suiteSet', 'completed', undefined]);
        await t.restart();
        await t.answer();
        const result = await t.coordinator().run({ ...run, observesRunFromStart: false });

        if (mode === 'passThrough') {
          expect(t.rows()).toContainEqual(['prepare', 'completed', undefined]);
          expect(result.state).toBe('succeeded');
          expect(observed).toBe(true);
        } else {
          expect(t.rows()).toContainEqual(['prepare', 'failed', 'browser_request_rules_unsupported']);
          expect(result.state).toBe('failed');
          expect(observed).toBe(false);
        }
        expect(t.leaked).toEqual([]);
      } finally { await t.close(); }
    },
  );

  it.each(['inherited', 'filmed', 'override', 'cleared', 'own Browser', 'restart', 'deleted', 'other requester', 'prepared', 'prepared deleted', 'prepared other requester'] as const)(
    'opens each saved test with its effective suite sign-in (%s)', async scenario => {
      const prepared = scenario.startsWith('prepared');
      const foreign = scenario.endsWith('other requester');
      const deleted = scenario.endsWith('deleted');
      const t = await setup(undefined, foreign ? {
        role: 'use', actorAccountId: 'workflow-requester', custodianAccountId: 'installed-account',
        machineId: 'machine', installationId: 'installation', encryptionMode: 'plain',
      } : undefined);
      try {
        const finishedFilms: string[] = [];
        if (scenario === 'filmed') {
          // Saving the last frames takes a moment, and the Browser has to stay open for it.
          t.recordFilms(async () => {
            await new Promise(resolve => setTimeout(resolve, 1_000));
            finishedFilms.push('film');
            return { kind: 'unavailable', reason: 'capture_unavailable' };
          }, async () => {}, true);
        }
        const open = t.open();
        const target = (path: string) => ({ ...open.target, url: t.address + '/profile/' + path });
        async function signIn(profileId: 'member' | 'admin') {
          await t.profileStore.registerPersistentProfile({
            profileId, storageMode: 'user', owner: { kind: 'user', id: 'installed-account' },
          });
          expect(await act(t, 'browser.view.open', { ...open, profileId, target: target('seed/' + profileId) }))
            .toMatchObject({ status: 'dispatched' });
          await t.readBody('b', 'v', profileId);
          await t.runtime.stopSession?.('b');
        }
        await signIn('member');
        if (deleted) {
          expect(await t.profileStore.purgeForExplicitRequest({ profileIds: ['member'] }))
            .toMatchObject({ purgedProfileIds: ['member'] });
        }
        if (scenario === 'override') await signIn('admin');
        const { commandId, browserSessionId, viewId, ...automatic } = open;
        const testOpen = (id: string, extra?: Record<string, string>) =>
          t.leaf(id, 'browser.view.open', { ...automatic, target: target(prepared ? 'prepared' : 'page'), ...extra });
        const check = (id: string, browserSessionId?: string) =>
          t.leaf(id, 'browser.view.list', browserSessionId ? { browserSessionId } : {});
        const child = t.def([testOpen('firstOpen'), check('firstCheck')], { purpose: 'test' });
        const other = t.def([...(scenario === 'restart' ? [t.wait] : []),
          testOpen('secondOpen', scenario === 'override' ? { profileId: 'admin' }
            : scenario === 'own Browser' ? { browserSessionId: 'authored-browser' } : undefined),
          check('secondCheck', scenario === 'own Browser' ? 'authored-browser' : undefined)], { purpose: 'test' });
        const sibling = { id: randomUUID(), definition: other };
        const called = [
          { kind: 'workflow', id: 'firstTest', workflowRef: t.childRef, input: {}, onFailure: { then: 'continue' } },
          { kind: 'workflow', id: 'secondTest', workflowRef: sibling.id, input: {}, onFailure: { then: 'continue' } },
        ] satisfies WorkflowNestedLeafV1[];
        const runSuite = async (suiteDefaults: WorkflowDefinitionV1['defaults'], expectedPages: string[]) => {
          const visitedBrowsers = new Set<string>();
          t.inspectOpenView(async (browserSessionId, viewId) => {
            const expected = expectedPages[visitedBrowsers.size];
            if (expected === undefined) throw new Error('Opened a Browser when the profile should have been refused');
            expect(visitedBrowsers.has(browserSessionId)).toBe(false);
            await t.readBody(browserSessionId, viewId, prepared && suiteDefaults.browserProfileId ? expected + ' stripe answered' : expected);
            visitedBrowsers.add(browserSessionId);
          });
          const rules = { v: 1, services: [{ id: 'outside', name: 'Stripe', mode: 'answers',
            origins: [t.address.replace('localhost', '127.0.0.1')],
            answers: [{ method: 'GET', path: '/stripe', status: 200, headers: { 'access-control-allow-origin': '*' },
              body: { encoding: 'utf8', data: 'stripe answered' } }],
          }] };
          const definition = t.def(prepared && suiteDefaults.browserProfileId
            ? [{ kind: 'group', id: 'setup', purpose: 'setup', body: [t.leaf('setSuiteRules', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { rules })] }, ...called]
            : called, { purpose: 'suite', defaults: suiteDefaults });
          const accepted = await t.accept(definition, child, sibling);
          const run = { ...accepted, runId: randomUUID(), observesRunFromStart: true };
          const store = createInMemoryWorkflowCoordinatorStore();
          let result = await t.coordinator(store).run(run);
          if (scenario === 'restart') {
            expect(result.state).toBe('waiting_for_review');
            expect(t.profileVisits).toEqual(['member']);
            await t.restart();
            await t.answer(store);
            result = await t.coordinator(store).run({ ...run, observesRunFromStart: false });
          }
          expect(visitedBrowsers.size, JSON.stringify(store.list().map(({ blockId, lifecycle, reason, reasonMessage }) =>
            ({ blockId, lifecycle, reason, reasonMessage })))).toBe(expectedPages.length);
          expect(t.profileVisits.splice(0)).toEqual(expectedPages);
          return { result, rows: store.list() };
        };

        // The same guest can use the same Browsers and page with their ordinary ephemeral profile.
        if (scenario === 'other requester') {
          expect((await runSuite({}, ['signed out', 'signed out'])).result.state).toBe('succeeded');
        }
        const denied = deleted || foreign;
        const expectedPages = denied ? [] : scenario === 'cleared' ? ['signed out', 'signed out']
          : ['member', scenario === 'override' ? 'admin' : scenario === 'own Browser' ? 'signed out' : 'member'];
        const { result, rows } = await runSuite(scenario === 'cleared' ? {} : { browserProfileId: 'member' }, expectedPages);
        if (denied) {
          const opens = rows.filter(row => row.blockId === 'firstOpen' || row.blockId === 'secondOpen');
          expect(opens).toHaveLength(2);
          expect(opens.map(({ lifecycle, reason }) => [lifecycle, reason])).toEqual([
            ['failed', 'profile_policy_denied'], ['failed', 'profile_policy_denied'],
          ]);
          expect(result).toMatchObject({ state: 'failed', reason: 'workflow_not_set_up' });
          for (const [index, blockId] of ['firstTest', 'secondTest'].entries()) {
            expect(rows.find(row => row.blockId === blockId)).toMatchObject({
              lifecycle: 'failed', reason: 'workflow_not_set_up', reasonMessage: opens[index]!.reasonMessage,
            });
            expect(opens[index]!.reasonMessage).toBeTruthy();
          }
        } else {
          expect(result.state).toBe('succeeded');
        }
        if (scenario === 'filmed') expect(finishedFilms).toHaveLength(2);
        if (prepared) expect(t.leaked).toEqual([]);
      } finally { await t.close(); }
    });

  it('discards each passing unwrapped test film before the next Browser opens', async () => {
    const t = await setup();
    try {
      const browser = automaticBrowserActions(t);
      const child = t.def([browser.open, browser.list], { purpose: 'test' });
      const sibling = { id: randomUUID(), definition: child };
      const definition = t.def([
        { kind: 'workflow', id: 'first', workflowRef: t.childRef, input: {} },
        { kind: 'workflow', id: 'second', workflowRef: sibling.id, input: {} },
      ], { purpose: 'suite' });
      const films: string[] = [];
      t.recordFilms(async () => {
        films.push('finish');
        return { kind: 'unavailable', reason: 'capture_unavailable' };
      }, async () => { films.push('discard'); });
      let previousBrowser: string | undefined;
      t.beforeOpenView(async () => {
        if (previousBrowser) expect(t.runtime.adapter.listViews?.(previousBrowser)).toEqual([]);
      });
      t.inspectOpenView(async browserId => { previousBrowser = browserId; });
      const accepted = await t.accept(definition, child, sibling);
      const result = await t.coordinator().run({ ...accepted, runId: randomUUID(), observesRunFromStart: true });
      expect(result.state).toBe('succeeded');
      expect(films).toEqual(['discard', 'discard']);
      expect(t.publishedFilms).toEqual([false, false]);
    } finally { await t.close(); }
  });

  it.each(['passed', 'failed', 'kept', 'pending rules', 'wrapped after failure', 'resumed'] as const)(
    'settles a Browser film with the test verdict (%s)', async scenario => {
      const t = await setup();
      try {
        const browser = automaticBrowserActions(t);
        const failure: WorkflowActionLeafV1 = { ...browser.open, id: 'failedOpen',
          input: { ...browser.open.input, profileId: { kind: 'literal', value: 'film-missing-profile' } } };
        const child = t.def([
          ...(scenario === 'resumed' ? [t.wait] : []),
          ...(scenario === 'pending rules' ? [browser.set] : []),
          browser.open, browser.list,
          ...(scenario === 'failed' ? [failure] : []),
        ], { purpose: 'test' });
        const wrapped = scenario === 'wrapped after failure';
        const definition = wrapped ? t.def([{
          kind: 'group', id: 'wrapper', body: [
            { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {}, onFailure: { then: 'continue' } },
          ], always: [failure],
        }], { purpose: 'suite' }) : child;
        const films: string[] = [];
        t.recordFilms(async () => {
          films.push('finish');
          return { kind: 'unavailable', reason: 'capture_unavailable' };
        }, async () => { films.push('discard'); }, scenario === 'kept');
        const accepted = await t.accept(definition, wrapped ? child : undefined);
        const run = { ...accepted, runId: randomUUID(), observesRunFromStart: true };
        let result = await t.coordinator().run(run);
        if (scenario === 'resumed') {
          expect(result.state).toBe('waiting_for_review');
          expect(films).toEqual([]);
          expect(t.publishedFilms.splice(0)).toEqual([true]);
          await t.answer();
          result = await t.coordinator().run({ ...run, observesRunFromStart: false });
        }
        if (scenario === 'failed' || wrapped) {
          expect(t.rows()).toContainEqual(['failedOpen', 'failed', 'profile_policy_denied']);
        }
        if (!wrapped) expect(result.state).toBe(scenario === 'failed' ? 'failed' : 'succeeded');
        expect(films).toEqual([scenario === 'passed' ? 'discard' : 'finish']);
        expect(t.publishedFilms).toEqual([scenario === 'failed' || wrapped || scenario === 'kept']);
      } finally { await t.close(); }
    },
  );

  it('reports an occupied suite sign-in as Not set up for the competing saved test', async () => {
    const t = await setup();
    const firstHasProfile = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    try {
      const open = t.open();
      const target = { ...open.target, url: t.address + '/profile/seed/member' };
      await t.profileStore.registerPersistentProfile({
        profileId: 'member', storageMode: 'user', owner: { kind: 'user', id: 'installed-account' },
      });
      expect(await act(t, 'browser.view.open', { ...open, profileId: 'member', target })).toMatchObject({ status: 'dispatched' });
      await t.readBody('b', 'v', 'member');
      await t.runtime.stopSession?.('b');
      const { commandId, browserSessionId, viewId, ...automatic } = open;
      const test = (prefix: string) => t.def([
        t.leaf(prefix + 'Open', 'browser.view.open', {
          ...automatic, target: { ...target, url: t.address + '/profile/page', targetId: prefix },
        }),
        t.leaf(prefix + 'Check', 'browser.view.list', {}),
      ], { purpose: 'test' });
      const sibling = { id: randomUUID(), definition: test('second') };
      const accepted = await t.accept(t.def([{
        kind: 'parallel', id: 'together', failurePolicy: 'collect_outcomes',
        branches: [
          { id: 'first', blocks: [{ kind: 'workflow', id: 'firstTest', workflowRef: t.childRef, input: {} }] },
          { id: 'second', blocks: [{ kind: 'workflow', id: 'secondTest', workflowRef: sibling.id, input: {} }] },
        ],
      }], { purpose: 'suite', defaults: { browserProfileId: 'member' } }), test('first'), sibling);
      t.beforeOpenView(async input => {
        if (input && typeof input === 'object' && 'target' in input
          && input.target && typeof input.target === 'object'
          && 'targetId' in input.target && input.target.targetId === 'second') await firstHasProfile.promise;
      });
      t.inspectOpenView(async (browserId, viewId) => {
        await t.readBody(browserId, viewId, 'member');
        firstHasProfile.resolve();
        await releaseFirst.promise;
      });
      const run = t.coordinator().run({ ...accepted, runId: randomUUID(), observesRunFromStart: true });
      const sentence = 'This browser profile is already open in another Session.';
      let result: Awaited<typeof run>;
      try {
        await vi.waitFor(() => expect(t.store.list().find(row => row.blockId === 'secondOpen')).toMatchObject({
          lifecycle: 'failed', reason: 'profile_policy_denied', reasonMessage: sentence,
        }), { timeout: 8000 });
      } finally {
        firstHasProfile.resolve();
        releaseFirst.resolve();
        result = await run;
      }
      expect(t.profileVisits).toEqual(['member']);
      expect(t.rows()).toContainEqual(['firstTest', 'completed', undefined]);
      const refused = t.store.list().find(row => row.blockId === 'secondTest')!;
      expect(refused).toMatchObject({ lifecycle: 'failed', reason: 'workflow_not_set_up', reasonMessage: sentence });
      const refusedBinding = await t.store.readInvocationBindingRow(refused.recordId);
      expect(readWorkflowTestOutcomeV1(refusedBinding ? [refusedBinding] : [])).toBe('not_set_up');
      expect(result).toMatchObject({ state: 'failed', reason: 'workflow_not_set_up', reasonMessage: sentence });
    } finally { await t.close(); }
  });

  it('applies the suite Setup answers before either saved test opens its own Browser', async () => {
    const t = await setup();
    try {
      const browser = automaticBrowserActions(t);
      const otherRef = randomUUID();
      const child = t.def([browser.open, t.msg('firstChecked')], { purpose: 'test' });
      const sibling = t.def([browser.open, t.msg('secondChecked')], { purpose: 'test' });
      const definition = t.def([
        { kind: 'group', id: 'outside-setup', purpose: 'setup', body: [browser.set] },
        { kind: 'workflow', id: 'firstTest', workflowRef: t.childRef, input: {} },
        { kind: 'workflow', id: 'secondTest', workflowRef: otherRef, input: {} },
      ], { purpose: 'suite' });
      const accepted = await t.accept(definition, child, { id: otherRef, definition: sibling });
      const result = await t.coordinator().run({ ...accepted, runId: randomUUID(), observesRunFromStart: true });
      expect(result.state).toBe('succeeded');
      expect(t.sent).toEqual(['firstChecked', 'secondChecked']);
      const opens = t.store.list().filter(row => row.blockId === 'open');
      const browserIds = opens.map(row => row.execution?.kind === 'action' && row.execution.input.browserSessionId);
      expect(browserIds).toHaveLength(2);
      expect(browserIds.every(id => typeof id === 'string')).toBe(true);
      expect(new Set(browserIds).size).toBe(2);
      expect(t.leaked).toEqual([]);
    } finally { await t.close(); }
  });

  it.each(['parallel', 'popup and override', 'one missing answer', 'explicit suite id', 'no suite Set'] as const)(
    'uses the suite Setup in each saved test (%s)', async scenario => {
      const t = await setup();
      try {
        const browser = automaticBrowserActions(t);
        const otherRef = randomUUID();
        const popupOrigin = t.address.replace('localhost', '127.0.0.1');
        const baseService = t.rules.services[0]!;
        const withPopup = scenario === 'popup and override';
        const uncovered = scenario === 'explicit suite id' || scenario === 'no suite Set';
        const rules = { ...t.rules, services: withPopup ? [baseService,
          { ...baseService, id: 'assets', name: 'Assets', origins: [popupOrigin], answers: [
            { ...baseService.answers[0]!, path: '/popup', body: { encoding: 'utf8', data: '<link rel="icon" href="data:,">suite popup' } },
          ] },
        ] : [baseService] };
        const changed = { ...t.rules, services: [
          { ...baseService, answers: [{ ...baseService.answers[0]!, body: { encoding: 'utf8', data: '<link rel="icon" href="data:,">test override' } }] },
        ] };
        const set = t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, {
          rules, ...(scenario === 'explicit suite id' ? { browserSessionId: 'suite-only' } : {}),
        });
        const { commandId, browserSessionId, ...open } = t.open();
        const firstOpen = t.leaf('open', 'browser.view.open', { ...open, viewId: 'firstView' });
        const secondOpen = t.leaf('open', 'browser.view.open', { ...open, viewId: 'secondView' });
        const first = t.def([...(withPopup ? [t.leaf('override', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { rules: changed })] : []),
          firstOpen, browser.list, t.msg('firstChecked')], { purpose: 'test' });
        const second = t.def([secondOpen, browser.list, t.msg('secondChecked')], { purpose: 'test' });
        const members: Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'workflow' }>[] = [
          { kind: 'workflow', id: 'firstTest', workflowRef: t.childRef, input: {}, onFailure: { then: 'continue' } },
          { kind: 'workflow', id: 'secondTest', workflowRef: otherRef, input: {}, onFailure: { then: 'continue' } },
        ];
        const calls: WorkflowDefinitionV1['blocks'] = scenario === 'parallel' ? [{
          kind: 'parallel', id: 'tests', maxConcurrent: 2, failurePolicy: 'collect_outcomes',
          branches: members.map((member, index) => ({ id: 'branch' + index, blocks: [member] })),
        }] : members;
        const bothOpen = Promise.withResolvers<void>();
        const observed = new Set<string>();
        t.inspectOpenView(async (browserId, viewId) => {
          const firstView = viewId === 'firstView';
          await t.readBody(browserId, viewId, uncovered ? 'real service' : withPopup && firstView ? 'test override' : 'prepared');
          observed.add(browserId);
          if (scenario === 'parallel') {
            if (observed.size === 2) bothOpen.resolve();
            await bothOpen.promise;
          }
          if (withPopup && firstView) {
            const capture = t.runtime.contextCapture!;
            const page = capture.resolvePageHandle({ browserSessionId: browserId, viewId })!;
            expect(await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
              expression: `Boolean(open(${JSON.stringify(popupOrigin + '/popup')}))`, userGesture: true, returnByValue: true,
            } })).toMatchObject({ result: { value: true } });
            const popup = await vi.waitFor(() => {
              const view = t.runtime.adapter.listViews?.(browserId).find(candidate => candidate.viewId !== viewId);
              if (!view) throw new Error('Expected the first test’s popup');
              return view;
            }, { timeout: 8000 });
            await t.readBody(browserId, popup.viewId, 'suite popup');
          }
          if (scenario === 'one missing answer' && firstView) await t.requestMissing(browserId, viewId, '/missing');
        });
        const definition = t.def([
          ...(scenario === 'no suite Set' ? [] : [{ kind: 'group' as const, id: 'setup', purpose: 'setup' as const, body: [set] }]),
          ...calls,
        ], { purpose: 'suite' });
        const snapshot = await t.accept(definition, first, { id: otherRef, definition: second });
        const result = await t.coordinator().run({ ...snapshot, runId: randomUUID(), observesRunFromStart: true });
        const outcomes = await Promise.all(members.map(async ({ id }) => {
          const member = t.store.list().find(row => row.blockId === id)!;
          return (await t.store.readInvocationBindingRow(member.recordId))!;
        }));
        const miss = scenario === 'one missing answer';
        expect(outcomes.map(row => readWorkflowTestOutcomeV1([row]))).toEqual([miss ? 'not_set_up' : 'passed', 'passed']);
        if (miss) expect(outcomes[0]?.progress.reason).toEqual({
          code: 'browser_request_unanswered', message: 'Payments · GET ' + t.address + '/missing',
        });
        expect(result).toMatchObject(miss ? { state: 'failed', reason: 'workflow_not_set_up' } : { state: 'succeeded' });
        expect(observed.size).toBe(2);
        expect(t.sent.sort()).toEqual(miss ? ['secondChecked'] : ['firstChecked', 'secondChecked']);
        expect(t.leaked.filter(path => path === '/page')).toHaveLength(uncovered ? 2 : 0);
        if (!uncovered) expect(t.leaked).toEqual([]);
        for (const id of observed) expect(t.runtime.adapter.listViews?.(id)).toEqual([]);
      } finally { await t.close(); }
    },
  );

  it.each([
    { boundary: 'question', restart: false }, { boundary: 'question', restart: true },
    { boundary: 'pause', restart: false }, { boundary: 'pause', restart: true },
  ])('refuses the called test’s Open after suite Setup and $boundary (service restart: $restart)', async ({ boundary, restart }) => {
    const t = await setup();
    try {
      const browser = automaticBrowserActions(t);
      const child = t.def([browser.open], { purpose: 'test' });
      const definition = t.def([
        { kind: 'group', id: 'setup', purpose: 'setup', body: [browser.set] },
        ...(boundary === 'question' ? [t.wait] : []),
        { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} },
      ], { purpose: 'suite', alwaysAtEnd: [t.msg('cleanup')] });
      const run = { ...await t.accept(definition, child), runId: randomUUID(), observesRunFromStart: true };
      let pause = boundary === 'pause';
      const store = {
        ...t.store,
        readControl: async () => pause && t.store.list().some(row => row.blockId === 'prepare' && row.lifecycle === 'completed')
          ? 'pause_requested' as const : 'running' as const,
        ensureIntent: async (intent: Parameters<typeof t.store.ensureIntent>[0]) => {
          if (pause && intent.blockId === 'open') throw new Error('Run admission refused while paused');
          return await t.store.ensureIntent(intent);
        },
      };
      expect(await t.coordinator(store).run(run)).toMatchObject({
        state: boundary === 'question' ? 'waiting_for_review' : 'paused',
      });
      if (restart) await t.restart();
      pause = false;
      if (boundary === 'question') await t.answer();
      const result = await t.coordinator(store).run({ ...run, observesRunFromStart: false });
      expect(result).toMatchObject({ state: 'failed', reason: 'workflow_not_set_up' });
      expect(t.store.list().find(row => row.blockId === 'open')).toMatchObject({
        lifecycle: 'failed', reason: 'browser_request_rules_unsupported',
      });
      expect(t.sent).toEqual(['cleanup']);
      expect(t.leaked).toEqual([]);
    } finally { await t.close(); }
  });

  it.each(['question before open', 'wait after open', 'ordinary helper'])(
    'guards automatically addressed prepared Browsers across a dispatch (%s)', async kind => {
      const t = await setup();
      try {
        const browser = automaticBrowserActions(t);
        const prepare: WorkflowActionLeafV1 | WorkflowNestedLeafV1 = kind === 'ordinary helper'
          ? { kind: 'workflow', id: 'helper', workflowRef: t.childRef, input: {} }
          : browser.set;
        const body = kind === 'wait after open'
          ? [prepare, browser.open, t.wait, browser.reopen] : [prepare, t.wait, browser.open];
        const run = { ...await t.accept(t.def(body, { purpose: 'test', alwaysAtEnd: [t.msg('cleanup')] }),
          kind === 'ordinary helper' ? t.def([browser.set]) : undefined), runId: randomUUID(), observesRunFromStart: true };
        expect(await t.coordinator().run(run)).toMatchObject({ state: 'waiting_for_review' });
        const setup = t.store.list().find(row => row.blockId === 'prepare')!;
        expect(setup.execution).toMatchObject({ kind: 'action', input: { browserSessionId: expect.stringContaining(run.runId) } });
        if (kind === 'wait after open') {
          if (setup.execution?.kind !== 'action') throw new Error('Expected persisted Set operands');
          expect(await t.runtime.adapter.listViews!(String(setup.execution.input.browserSessionId))).toEqual([]);
          expect(t.store.list().find(row => row.blockId === 'open')?.lifecycle).toBe('completed');
        }
        await t.answer();
        const result = await t.coordinator().run({ ...run, observesRunFromStart: false });
        expect(result).toMatchObject({ state: 'failed', reason: 'workflow_not_set_up' });
        expect(t.store.list().find(row => row.blockId === (kind === 'wait after open' ? 'reopen' : 'open'))).toMatchObject({
          lifecycle: 'failed', reason: 'browser_request_rules_unsupported',
        });
        expect(t.leaked).toEqual([]);
        expect(t.sent).toEqual(['cleanup']);
      } finally { await t.close(); }
    },
  );

  it('gives each automatically addressed data row its own Browser and missing-answer verdict', async () => {
    const t = await setup();
    try {
      const browser = automaticBrowserActions(t);
      t.missDuringNextList('/left');
      t.missDuringNextList('/right');
      const child = t.def([browser.set, browser.open, browser.list], { purpose: 'test', alwaysAtEnd: [t.msg('cleanup')] });
      const definition = t.def([{ kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
        body: [{ kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {}, onFailure: { then: 'continue' } }] }], { purpose: 'suite' });
      const run = { ...await t.accept(definition, child), runId: randomUUID(), observesRunFromStart: true };
      expect(await t.coordinator().run(run)).toMatchObject({ state: 'failed', reason: 'workflow_not_set_up' });
      const setups = t.store.list().filter(row => row.blockId === 'prepare');
      const ids = setups.map(row => row.execution?.kind === 'action' && row.execution.input.browserSessionId);
      expect(ids).toEqual([expect.any(String), expect.any(String)]);
      expect(new Set(ids).size).toBe(2);
      const members = t.store.list().filter(row => row.blockId === 'member');
      const rows = await Promise.all(members.map(row => t.store.readInvocationBindingRow(row.recordId)));
      expect(rows.map(row => readWorkflowTestOutcomeV1([row!]))).toEqual(['not_set_up', 'not_set_up']);
      expect(rows.map(row => row!.progress.reason)).toEqual(['/left', '/right'].map(path => ({
        code: 'browser_request_unanswered', message: 'Payments · GET ' + t.address + path,
      })));
      expect(t.leaked).toEqual([]);
      expect(t.sent).toEqual(['cleanup', 'cleanup']);
    } finally { await t.close(); }
  });

  it.each(['refused', 'closes normally', 'prepared'] as const)('settles late popup setup in the saved Run (%s)', async kind => {
    const refused = kind === 'refused';
    const t = await setup(undefined, undefined, false, refused);
    try {
      const accountId = 'workflow-requester';
      const machineId = 'machine';
      const runId = randomUUID();
      const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
      const rules = { ...t.rules, services: t.rules.services.map(service => ({ ...service, answers: [...service.answers, {
        method: 'GET', path: '/late-popup', status: 200, headers: { 'content-type': 'text/html' },
        body: { encoding: 'utf8', data: '<link rel="icon" href="data:,">prepared popup'
          + (kind === 'closes normally' ? '<script>window.close()</script>' : '') },
      }] })) };
      t.inspectOpenView(async (browserId, viewId) => {
        await t.readBody(browserId, viewId, 'prepared');
        const capture = t.runtime.contextCapture!;
        const page = capture.resolvePageHandle({ browserSessionId: browserId, viewId })!;
        let stop = () => {};
        const detached = Promise.withResolvers<void>();
        if (kind === 'closes normally') {
          stop = capture.subscribeCdpEvents!(event => {
            if (event.method === 'Target.detachedFromTarget' && event.params?.sessionId !== page.sessionId) detached.resolve();
          });
        }
        try {
          if (refused) {
            // Creating a fresh target over the browser connection does not wait on popup JS.
            await t.createLateTarget();
            await vi.waitFor(() => expect(t.readLateSetupRefusal()).toBe('Chromium refused Fetch.enable'), { timeout: 8000 });
            return;
          }
          expect(await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
            expression: `Boolean(open(${JSON.stringify(t.address + '/late-popup')}))`, userGesture: true, returnByValue: true,
          } })).toMatchObject({ result: { value: true } });
          if (kind === 'closes normally') await detached.promise;
          else {
            const popup = await vi.waitFor(() => {
              const view = t.runtime.adapter.listViews?.(browserId).find(candidate => candidate.viewId !== viewId);
              if (!view) throw new Error('Expected the prepared popup');
              return view;
            }, { timeout: 8000 });
            await t.readBody(browserId, popup.viewId, 'prepared popup');
          }
        } finally { stop(); }
      });
      const snapshot = await t.accept(t.def([
        t.leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: 'b', rules }),
        t.leaf('open', 'browser.view.open', t.open()),
        t.leaf('observe', 'browser.view.list', { browserSessionId: 'b' }),
        t.msg('check'),
      ], { purpose: 'test', alwaysAtEnd: [t.msg('cleanup')] }));
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot,
      }));
      const storage = createWorkflowRunStorageTestkit({ accountId, machineId, runId, origin: { kind: 'direct' }, acceptedEnvelope });
      const coordinate = createProductionWorkflowRunCoordinator({
        token: 'token', accountId, machineId, storage,
        execution: {
          credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
          serverId: 'home', machineAdmissionTransport: vi.fn() as never,
          resolveExistingSessionConversation: async () => null,
          detachedRun: { actionExecutor: t.executor, resolveSessionConversation: async () => null } as never,
          action: { executor: t.executor, buildContext: async params => ({ ...buildWorkflowActionContext(params), bypassApprovals: true }),
            observeRun: async () => { throw new Error('unexpected observation'); } },
        },
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }),
        isAcceptedAuthorizationCurrent: async () => true,
        workspaceScm: {
          realizeWorktree: async () => { throw new Error('unexpected worktree'); },
          inspectLocation: async () => ({ canonicalPath: t.root,
            inspection: { rootPath: t.root, isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' } }),
          verifyRecordedWorkspace: async () => 'available',
        },
      });
      await coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, accountCurrentness: witness });
      if (refused) expect(t.readLateSetupRefusal()).toBe('Chromium refused Fetch.enable');
      const run = storage.run();
      expect.soft(run.state).toBe(refused ? 'failed' : 'succeeded');
      expect.soft(t.sent).toEqual(refused ? ['cleanup'] : ['check', 'cleanup']);
      expect.soft(t.leaked).toEqual([]);
      expect.soft(t.runtime.adapter.listViews?.('b')).toEqual([]);
      const exited = t.chromiumExit();
      expect(exited).toBeDefined();
      await exited;
      if (refused) {
        const failedRow = storage.rows().find(row => row.index.lifecycle === 'failed' && row.index.parentRecordId !== null)!;
        expect(failedRow).toBeDefined();
        const reopened = await storage.execute({ operation: 'invocations.get', runId, invocationId: failedRow.index.id });
        expect(reopened).toHaveProperty('invocation.index.id', failedRow.index.id);
        const row = isRecord(reopened) && isRecord(reopened.invocation) ? reopened.invocation : undefined;
        if (typeof row?.contentEnvelope !== 'string') throw new Error('Expected the saved refusal');
        const index = WorkflowRunInvocationIndexV1Reader.parse(row.index);
        const progress = openWorkflowProgressSnapshotV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
            sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
          destinationEnvelopes: row.destinationEnvelopes,
        });
        expect(progress).toMatchObject({ kind: 'available', content: { reason: {
          code: 'browser_request_rules_unsupported', message: 'Browser request rules could not be installed on a new page.',
        } } });
        if (progress.kind !== 'available') throw new Error('Expected the saved Run progress');
        expect(readWorkflowTestOutcomeV1([{ index, progress: progress.content }])).toBe('not_set_up');
      }
    } finally { await t.close(); }
  });

  it('settles a missing Browser answer before running the later failing check', async () => {
    const t = await setup();
    try {
      t.missDuringNextList();
      const definition = t.def([t.set, t.leaf('firstOpen', 'browser.view.open', t.open()),
        t.leaf('observe', 'browser.view.list', { browserSessionId: 'b' }), t.msg('alwaysFailed')], {
        purpose: 'test', alwaysAtEnd: [t.msg('cleanup')],
      });
      const result = await t.coordinator().run({ ...await t.accept(definition), runId: randomUUID(), observesRunFromStart: true });
      expect(result).toMatchObject({ state: 'failed', reason: 'browser_request_unanswered',
        reasonMessage: 'Payments · GET ' + t.address + '/missing-image' });
      expect(t.store.list().find(row => row.blockId === 'alwaysFailed')).toBeUndefined();
      expect(t.sent).toEqual(['cleanup']);
      expect(t.leaked).toEqual([]);
    } finally { await t.close(); }
  });

  it.each([
    { boundary: 'end steps', miss: false }, { boundary: 'end steps', miss: true },
    { boundary: 'suite child', miss: false }, { boundary: 'suite child', miss: true },
  ])('settles $boundary after a deliberate Browser request (miss: $miss)', async ({ boundary, miss }) => {
    const t = await setup();
    try {
      if (miss) t.missDuringNextList();
      const inSuite = boundary === 'suite child';
      const child = t.def([t.set, t.leaf('firstOpen', 'browser.view.open', t.open()),
        t.leaf('observe', 'browser.view.list', { browserSessionId: 'b' }), ...(inSuite ? [t.wait] : [])], {
        purpose: 'test',
        alwaysAtEnd: [...(inSuite ? [] : [t.wait]), t.msg('cleanup')],
      });
      const sibling = { id: randomUUID(), definition: t.def([t.msg('sibling-ran')], { purpose: 'test' }) };
      const definition = inSuite ? t.def([
        { kind: 'workflow', id: 'awaitedTest', workflowRef: t.childRef, input: {}, onFailure: { then: 'continue' } },
        { kind: 'workflow', id: 'siblingTest', workflowRef: sibling.id, input: {} },
      ], { purpose: 'suite' }) : child;
      const snapshot = await t.accept(definition, inSuite ? child : undefined, inSuite ? sibling : undefined);
      const run = { ...snapshot, runId: randomUUID(), observesRunFromStart: true };
      let result = await t.coordinator().run(run);
      if (!inSuite || !miss) {
        expect(result).toMatchObject({ state: 'waiting_for_review' });
        await t.restart();
        await t.answer();
        result = await t.coordinator().run({ ...run, observesRunFromStart: false });
      } else {
        expect(t.store.list().find(row => row.blockId === 'ask')).toBeUndefined();
      }
      expect(t.sent).toEqual(inSuite ? ['cleanup', 'sibling-ran'] : ['cleanup']);
      expect(t.leaked).toEqual([]);
      const expected = { reason: 'browser_request_unanswered', reasonMessage: 'Payments · GET ' + t.address + '/missing-image' };
      if (inSuite) {
        expect(t.store.list().find(row => row.blockId === 'siblingTest')).toMatchObject({ lifecycle: 'completed' });
        expect(t.store.list().find(row => row.blockId === 'awaitedTest')).toMatchObject(miss
          ? { lifecycle: 'failed', ...expected } : { lifecycle: 'completed' });
      } else {
        expect(result).toMatchObject(miss ? { state: 'failed', ...expected } : { state: 'succeeded' });
      }
    } finally { await t.close(); }
  });

  it('refuses resumed input to a Session whose Browser lost the suite preparation', async () => {
    const t = await setup();
    try {
      const sessionId = 'b';
      const agent: WorkflowAgentLeafV1 = {
        kind: 'step', id: 'laterAgent', document: { text: 'Open the page', references: [], attachments: [] },
        input: [], result: { kind: 'text' },
        execution: { conversation: { kind: 'existing_session', sessionId, machineId: 'machine' } },
      };
      const browser = automaticBrowserActions(t);
      const suite = t.def([
        { kind: 'group', id: 'setup', purpose: 'setup', body: [browser.set] },
        { kind: 'workflow', id: 'member', workflowRef: t.childRef, input: {} },
      ], { purpose: 'suite' });
      const test = t.def([t.wait, agent], {
        purpose: 'test',
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      });
      const run = { ...await t.accept(suite, test), runId: randomUUID(), observesRunFromStart: true };
      expect((await t.coordinator().run(run)).state).toBe('waiting_for_review');
      await t.restart();
      await t.answer();
      const result = await t.coordinator().run({ ...run, observesRunFromStart: false });
      expect(result.state).toBe('failed');
      expect(t.rows()).toContainEqual(['laterAgent', 'failed', 'browser_request_rules_unsupported']);
      expect(t.leaked).toEqual([]);
    } finally { await t.close(); }
  });

  it.each([false, true])('refuses a released Browser before asking an Agent in its Session (prepared: %s)', async prepared => {
    const t = await setup();
    try {
      const sessionId = 'b';
      const agent: WorkflowAgentLeafV1 = {
        kind: 'step', id: 'agent', document: { text: 'Open the page', references: [], attachments: [] },
        input: [], result: { kind: 'text' },
        execution: { conversation: { kind: 'existing_session', sessionId, machineId: 'machine' } },
      };
      const definition = t.def([...(prepared ? [t.set] : []), t.wait, agent], {
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }, alwaysAtEnd: [t.msg('cleanup')],
      });
      const run = { ...await t.accept(definition), runId: randomUUID(), observesRunFromStart: true };
      expect((await t.coordinator().run(run)).state).toBe('waiting_for_review');
      await t.restart();
      await t.answer();
      const result = await t.coordinator().run({ ...run, observesRunFromStart: false });
      if (prepared) {
        expect({ result, asked: t.agentInputs, leaked: t.leaked, sent: t.sent }).toMatchObject({
          result: { state: 'failed', reason: 'browser_request_rules_unsupported' }, asked: [], leaked: [], sent: ['cleanup'],
        });
      } else {
        expect(t.agentInputs).toEqual([sessionId]);
        expect(t.leaked).toContain('/page');
        expect(result.state).toBe('succeeded');
      }
    } finally { await t.close(); }
  });

  const handlingCases = ['failure steps', 'continue', 'retry', 'clean'] as const;
  const handledSuites = handlingCases.flatMap(handling => [false, true].flatMap(question =>
    [false, true].map(reversed => ({ handling, question, reversed }))));
  it.each(handledSuites)('attributes $handling to its called test (question: $question, reversed: $reversed)', async ({ handling, question, reversed }) => {
    const t = await setup();
    try {
      const miss = handling !== 'clean';
      if (miss) t.missDuringNextList();
      const automaticallyAddressed = handling === 'retry';
      const automatic = automaticBrowserActions(t);
      const observed = automaticallyAddressed ? automatic.list : t.leaf('observe', 'browser.view.list', { browserSessionId: 'b' });
      if (handling === 'retry') observed.retry = { maxAttempts: 2, allowSideEffects: true };
      else if (handling !== 'clean') {
        observed.onFailure = { then: 'continue', ...(handling === 'failure steps' ? { steps: [t.msg('handleMiss')] } : {}) };
      }
      const child = t.def([...(automaticallyAddressed ? [automatic.set, automatic.open] : [t.set, t.leaf('firstOpen', 'browser.view.open', t.open())]), observed,
        ...(question ? [t.wait] : [])], { purpose: 'test', alwaysAtEnd: [t.msg('cleanup')] });
      const redRef = randomUUID();
      const red = t.def([t.msg('alwaysFailed')], { purpose: 'test' });
      const called: WorkflowNestedLeafV1[] = [
        { kind: 'workflow', id: 'checkedTest', workflowRef: t.childRef, input: {}, onFailure: { then: 'continue' } },
        { kind: 'workflow', id: 'redTest', workflowRef: redRef, input: {}, onFailure: { then: 'continue' } },
      ];
      const definition = t.def(reversed ? called.reverse() : called, { purpose: 'suite' });
      const run = { ...await t.accept(definition, child, { id: redRef, definition: red }), runId: randomUUID(), observesRunFromStart: true };
      let result = await t.coordinator().run(run);
      if (question) {
        expect(result.state).toBe('waiting_for_review');
        expect(t.store.list().find(row => row.blockId === 'ask')).toMatchObject({ lifecycle: 'waiting_for_review' });
        await t.restart();
        await t.answer();
        result = await t.coordinator().run({ ...run, observesRunFromStart: false });
      }
      const stored = async (blockId: string) => {
        const row = t.store.list().find(row => row.blockId === blockId)!;
        return (await t.store.readInvocationBindingRow(row.recordId))!;
      };
      const checked = await stored('checkedTest');
      const failed = await stored('redTest');
      expect(result).toMatchObject({ state: 'failed', reason: 'workflow_tests_failed' });
      expect(readWorkflowTestOutcomeV1([checked])).toBe(miss ? 'not_set_up' : 'passed');
      expect(readWorkflowTestOutcomeV1([failed])).toBe('failed');
      if (miss) expect(checked.progress.reason).toMatchObject({
        code: 'browser_request_unanswered', message: 'Payments · GET ' + t.address + '/missing-image',
      });
      const observedRows = t.store.list().filter(row => row.blockId === 'observe');
      if (handling === 'retry') expect(observedRows).toMatchObject([
        { attempt: 0, lifecycle: 'superseded', reason: 'browser_request_unanswered' },
        { attempt: 1, lifecycle: 'completed' },
      ]);
      else expect(observedRows).toMatchObject(miss
        ? [{ lifecycle: 'failed', reason: 'browser_request_unanswered' }] : [{ lifecycle: 'completed' }]);
      const own = handling === 'failure steps' ? ['handleMiss', 'cleanup'] : ['cleanup'];
      expect(t.sent).toEqual(reversed ? ['alwaysFailed', ...own] : [...own, 'alwaysFailed']);
      expect(t.leaked).toEqual([]);
    } finally { await t.close(); }
  });

  it('uses the next called test’s own setup when replaying past a settled test', async () => {
    const t = await setup();
    try {
      const peerRef = randomUUID();
      const first = t.def([t.set, t.leaf('firstOpen', 'browser.view.open', t.open())], { purpose: 'test' });
      const second = t.def([t.msg('secondCheck'), t.leaf('nextOpen', 'browser.view.open', { ...t.open(), browserSessionId: 'other' })], { purpose: 'test' });
      const definition = t.def([
        { kind: 'workflow', id: 'firstTest', workflowRef: t.childRef, input: {} },
        { kind: 'workflow', id: 'nextTest', workflowRef: peerRef, input: {} },
      ], { purpose: 'suite' });
      const snapshot = await t.accept(definition, first, { id: peerRef, definition: second });
      const runId = randomUUID();
      expect(await t.coordinator().run({ ...snapshot, runId, observesRunFromStart: true })).toMatchObject({ state: 'succeeded' });
      const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      const facts = await Promise.all([...new Set([rootKey, ...t.store.list().map(row => row.recordId)])].map(async id => {
        const { index, progress } = (await t.store.readInvocationBindingRow(id))!;
        const { attempt, blockKind, invocationPath, frame, container, result } = progress;
        return { index, progress: { attempt, blockKind, invocationPath, frame, container, result } };
      }));
      const start = facts.find(fact => fact.progress.invocationPath.blockId === 'nextOpen')!;
      await t.restart();
      const target = createInMemoryWorkflowCoordinatorStore();
      const replay = await t.coordinator(target).run({ ...snapshot, runId: randomUUID(), observesRunFromStart: true,
        executionSeed: { kind: 'replay', fromOccurrencePath: start.progress.invocationPath,
          source: { seededFromRunId: runId, definition, frozenChildren: snapshot.frozenChildren, inputs: {}, facts, sourceAttemptId: start.index.id } } });
      expect(replay).toMatchObject({ state: 'succeeded' });
      expect(target.list().find(row => row.blockId === 'nextOpen')).toMatchObject({ lifecycle: 'completed' });
    } finally { await t.close(); }
  });

  it.each([false, true])('pauses before open then resumes (service restarted: %s)', async restart => {
    const t = await setup();
    try {
      let pause = true;
      const store = {
        ...t.store,
        readControl: async () => pause && t.store.list().some(row => row.blockId === 'prepare' && row.lifecycle === 'completed')
          ? 'pause_requested' as const : 'running' as const,
        ensureIntent: async (intent: Parameters<typeof t.store.ensureIntent>[0]) => {
          if (pause && intent.blockId === 'open') throw new Error('Run admission refused while paused');
          return await t.store.ensureIntent(intent);
        },
      };
      const run = { ...await t.accept(t.def([t.set, t.leaf('open', 'browser.view.open', t.open())],
        { purpose: 'test', alwaysAtEnd: [t.msg('cleanup')] })), runId: randomUUID(), observesRunFromStart: true };
      expect(await t.coordinator(store).run(run)).toMatchObject({ state: 'paused' });
      expect(t.store.list().some(row => row.blockId === 'open')).toBe(false);
      if (restart) await t.restart();
      pause = false;
      const resumed = await t.coordinator(store).run({ ...run, observesRunFromStart: false });
      expect({ resumed, open: t.store.list().find(row => row.blockId === 'open')?.reason, leaked: t.leaked, sent: t.sent })
        .toMatchObject({ resumed: { state: 'failed' }, open: 'browser_request_rules_unsupported', leaked: [], sent: ['cleanup'] });
    } finally { await t.close(); }
  });

  it.each([false, true])('does not execute a seeded Set on replay (service restarted: %s)', async restart => {
    const t = await setup();
    try {
      const definition = t.def([t.set, t.leaf('open', 'browser.view.open', t.open())]);
      const snapshot = await t.accept(definition);
      const runId = randomUUID();
      expect(await t.coordinator().run({ ...snapshot, runId, observesRunFromStart: true })).toMatchObject({ state: 'succeeded' });
      expect(t.leaked).toEqual([]);
      const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      const facts = await Promise.all([...new Set([rootKey, ...t.store.list().map(row => row.recordId)])].map(async id => {
        const { index, progress } = (await t.store.readInvocationBindingRow(id))!;
        const { attempt, blockKind, invocationPath, frame, container, result } = progress;
        return { index, progress: { attempt, blockKind, invocationPath, frame, container, result } };
      }));
      if (restart) await t.restart();
      const target = createInMemoryWorkflowCoordinatorStore();
      const replay = await t.coordinator(target).run({ ...snapshot, runId: randomUUID(), observesRunFromStart: true,
        executionSeed: { kind: 'replay', fromOccurrencePath: { blockId: 'open', scope: [] },
          source: { seededFromRunId: runId, definition, frozenChildren: {}, inputs: {}, facts,
            sourceAttemptId: facts.find(fact => fact.progress.invocationPath.blockId === 'open')!.index.id } } });
      const open = target.list().find(row => row.blockId === 'open');
      if (restart && open?.lifecycle === 'completed') await t.readBody('b', 'v', 'real service');
      expect({ replay, open: open?.reason, leaked: t.leaked })
        .toMatchObject({ replay: { state: 'failed' }, open: 'browser_request_rules_unsupported', leaked: [] });
    } finally { await t.close(); }
  });
});
