import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod/v4';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, decodeBinaryUploadMetadataV1 } from '@happier-dev/transfers';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { observeSessionSocketEvents } from '../../../../apps/cli/src/session/transport/socket/sessionSocketAgentState';

import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserCommandDispatchResultV1Schema, BrowserOpenViewInProgressV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { BrowserContextItemV1Schema, BrowserContextSnapshotInteractiveElementV1Schema, BrowserScreenshotMediaReferenceV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { DaemonBrowserRecordingStartResultV1Schema, DaemonBrowserRecordingStopResultV1Schema } from '@happier-dev/protocol/browser/recording/v1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { updateAccountSettingsV2WithRetry } from '../../../../apps/cli/src/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { deriveSessionBrowserProfileId } from '../../../../apps/cli/src/daemon/browser/profiles/store';
import { readStoredSessionMediaMessageMeta } from '../../../../apps/ui/sources/sync/domains/session/media/sessionMediaMessageMeta';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startLedgerApp } from '../../src/testkit/ledgerApp';
import type { RecordedHttpProxyRequest } from '../../src/testkit/httpRequestRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent, settleReviewedSessionMcpAction, startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchMessagesPage } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { DESIGN_MIX_ATTACHMENT_ID } from '../../../plugins/design/src/actions/designAttachmentIds';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../plugins/design/src/actions/designActionIds';
import { DESIGN_BUILD_FOLLOWUP_INSTRUCTION, DESIGN_BUILD_INSTRUCTION } from '../../../plugins/design/src/actions/designBuildInstruction';
import { starterWork } from '../../../plugins/design/src/artifacts/designWorkCreation';
import { DesignBuildManifestV1Schema } from '../../../plugins/design/src/artifacts/designBuildManifestV1';
import { DesignFrameV1Schema, DesignWorkV1Schema } from '../../../plugins/design/src/artifacts/designWorkV1';

type Home = Awaited<ReturnType<typeof startProjectDaemonFixture>>;
type Owner = Awaited<ReturnType<Home['createAccount']>>;
type Machine = Awaited<ReturnType<Home['enrollDaemon']>>;
type Person = Parameters<Parameters<Owner['withPersonActionClient']>[0]>[0];
type AutomationKind = 'navigate' | 'type' | 'click' | 'waitFor' | 'semanticSnapshot';

const run = createRunDirs({ runLabel: 'aaw-built-browser-automation-producer' });

async function openLedgerView(execute: Person, machine: Machine, sessionId: string, url: string) {
  const viewId = randomUUID();
  const context = {
    defaultSessionId: sessionId,
    externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } as const,
  };
  async function action(id: Parameters<Person>[0], input: unknown): Promise<unknown> {
    const result = await execute(id, input, context);
    if (!result.ok) throw new Error(`${id}: ${JSON.stringify(result)}`);
    return result.result;
  }
  const opened = await action('browser.view.open', {
    kind: 'openView', commandId: randomUUID(), browserSessionId: sessionId, viewId,
    platform: 'web', engineOverride: 'managed', focus: false,
    target: { kind: 'externalUrl', targetId: 'ledger', url },
  });
  const provisioning = BrowserOpenViewInProgressV1Schema.safeParse(opened);
  const accepted = ActionOperationAcceptedResultSchema.safeParse(opened);
  const operationId = provisioning.success ? provisioning.data.operationId : accepted.data?.operationId;
  let dispatched = opened;
  if (operationId) {
    const receipt = ActionOperationGetV1ResponseSchema.parse(await action(ACTION_OPERATION_GET_ACTION_ID_V1, {
      serverId: machine.target.serverId, machineId: machine.target.machineId, operationId, waitForTerminal: true,
    }));
    const terminal = receipt.kind === 'found' && readActionOperationTerminalResultV1(receipt.operation);
    if (!terminal || !terminal.ok) throw new Error(`Browser open operation: ${JSON.stringify(receipt)}`);
    dispatched = terminal.result;
  }
  const result = BrowserCommandDispatchResultV1Schema.parse(dispatched);
  expect(result).toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
  if (result.status !== 'dispatched') throw new Error(result.error.code);
  let generation = result.events.findLast(event => event.kind === 'navigationStateChanged')?.navigationGeneration ?? 0;
  const profileId = deriveSessionBrowserProfileId(sessionId);
  async function automate(kind: AutomationKind, payload: Record<string, unknown> = {}) {
    const execution = BrowserAutomationActionResultV1Schema.parse(await action(`browser.automation.${kind}`, {
      v: 1, automationRequestId: randomUUID(), browserSessionId: sessionId, viewId,
      navigationGeneration: generation, requestedBy: 'user', requesterRef: { kind: 'user', id: sessionId },
      actionKind: kind, payload, timeoutMs: 15_000,
    }));
    expect(execution, execution.errorCode ? `${kind}: ${execution.errorCode}` : kind).toMatchObject({ status: 'succeeded', adapterKind: 'chromiumSidecar' });
    generation = execution.navigationGenerationAfter;
    return execution.resultSummary;
  }
  return { action, automate, viewId, profileId, get navigationGeneration() { return generation; } };
}

describe('core e2e: browser automation and recording through a real managed Chrome sidecar', () => {
  const testDir = run.testDir('ledger');
  let ledger: Awaited<ReturnType<typeof startLedgerApp>>;
  let home: Home;
  let owner: Owner;
  let machine: Machine;

  beforeAll(async () => {
    ledger = await startLedgerApp();
    home = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
      serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });
    owner = await home.createAccount('ledger-owner', { encryptionMode: 'plain' });
    machine = await home.enrollDaemon(owner, { workspaceDir: ledger.projectDir });
  });

  afterAll(async () => {
    try { await home?.stop(); }
    finally { await ledger?.stop(); }
  });

  async function withLedgerView(runView: (view: Awaited<ReturnType<typeof openLedgerView>>, sessionId: string) => Promise<void>) {
    await owner.withPersonActionClient(async executeAsPerson => {
      const session = await startSessionMcpAgent({
        testDir, directory: machine.workspaceDir, daemonState: machine.daemon.state, executeAsPerson,
      });
      const view = await openLedgerView(executeAsPerson, machine, session.sessionId, ledger.url);
      try {
        await runView(view, session.sessionId);
      } finally {
        await view.action('browser.view.close', {
          kind: 'closeView', commandId: randomUUID(), browserSessionId: session.sessionId, viewId: view.viewId,
        });
      }
    });
  }

  it('navigates, types, clicks, waits, and snapshots the Ledger through public Actions', async () => {
    await withLedgerView(async view => {
      const { automate } = view;
      await automate('navigate', { url: new URL('?visit=filter', ledger.url).href });
      expect(await automate('waitFor', { locator: '#filter-summary' })).toMatchObject({ present: true });
      const initial = await automate('semanticSnapshot');
      expect(initial).toMatchObject({ visibleText: expect.stringContaining('Lakeside (paid)'), interactiveElements: expect.any(Array) });
      const save = (Array.isArray(initial?.interactiveElements) ? initial.interactiveElements : [])
        .map(item => BrowserContextSnapshotInteractiveElementV1Schema.parse(item))
        .find(item => item.name === 'Save filter' && item.role === 'button');
      if (!save) throw new Error('Ledger snapshot did not include its Save filter button');
      await automate('type', { locator: '#invoice-status', text: 'open' });
      await automate('click', { locator: save.selector });
      const filtered = await automate('semanticSnapshot');
      expect(filtered?.visibleText).toEqual(expect.stringContaining('Saved filter: open'));
      expect(filtered?.visibleText).toEqual(expect.stringContaining('Northwind (open)'));
      expect(filtered?.visibleText).not.toEqual(expect.stringContaining('Lakeside (paid)'));

      await automate('navigate', { url: new URL('?visit=reload', ledger.url).href });
      expect(await automate('waitFor', { locator: '#filter-summary' })).toMatchObject({ present: true });
      const reloaded = await automate('semanticSnapshot');
      expect(reloaded?.visibleText).toEqual(expect.stringContaining('All invoice statuses'));
      expect(reloaded?.visibleText).toEqual(expect.stringContaining('Lakeside (paid)'));
    });
  });

  it('returns whole-page screenshot geometry through the signed-in Home Action', async () => {
    await withLedgerView(async (view, sessionId) => {
      const { viewId, action, automate } = view;
      const viewport = { width: 361, height: 300 };
      expect(await action('browser.view.setViewport', {
        kind: 'setViewport', commandId: randomUUID(), browserSessionId: sessionId, viewId,
        emulation: { kind: 'custom', ...viewport },
      })).toMatchObject({ status: 'dispatched' });
      expect(await automate('waitFor', { locator: '#filter-summary' })).toMatchObject({ present: true });
      await expect(action('browser.context.captureScreenshot', {
        browserSessionId: sessionId, viewId, navigationGeneration: view.navigationGeneration,
        contextId: randomUUID(), wholePage: true,
      })).resolves.toMatchObject({
        kind: 'browserScreenshot', lifecycleState: 'available', wholePage: true, viewport,
        scroll: { x: 0, y: 0 }, seen: { x: 0, y: 0, width: viewport.width },
        media: { width: viewport.width, height: expect.any(Number) },
      });
    });
  });

  it('finalizes a real same-view recording and reads it back through its Session media reference', async () => {
    await withLedgerView(async (view, sessionId) => {
      const messageLocalId = randomUUID();
      const started = DaemonBrowserRecordingStartResultV1Schema.parse(await view.action('browser.recording.start', {
        browserSessionId: sessionId, viewId: view.viewId, profileId: view.profileId,
        targetKind: 'externalUrl', adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface',
        captureKind: 'cdpScreencast', fidelity: 'cdp', navigationGeneration: view.navigationGeneration,
        mimeType: 'video/mp4', retentionClass: 'preSend', mediaTarget: { sessionId, messageLocalId },
      }));
      expect(started).toMatchObject({ status: 'started' });
      if (started.status !== 'started') throw new Error(JSON.stringify(started));
      await view.automate('type', { locator: '#invoice-name', text: 'Recording invoice' });
      await view.automate('click', { locator: '#add-invoice' });
      expect(await view.automate('semanticSnapshot')).toMatchObject({
        visibleText: expect.stringContaining('Recording invoice (open)'),
      });

      const stopped = DaemonBrowserRecordingStopResultV1Schema.parse(await view.action('browser.recording.stop', {
        recordingId: started.recording.recordingId, navigationGenerationEnd: view.navigationGeneration,
      }));
      expect(stopped).toMatchObject({ status: 'finalized', recording: { viewId: view.viewId, mediaRef: expect.any(Object) } });
      if (stopped.status !== 'finalized' || !stopped.recording.mediaRef) throw new Error(JSON.stringify(stopped));
      expect(stopped.recording.durationMs).toBeGreaterThan(0);

      const response = await fetch(new URL(buildSessionMessagesPath({ sessionId, scope: 'all', afterSeq: 0 }), home.server.baseUrl), {
        headers: { Authorization: `Bearer ${owner.auth.token}` },
      });
      expect(response.status).toBe(200);
      const transcript = SessionMessagesPageV1Schema.parse(await response.json());
      const message = transcript.messages.find(row => row.localId === messageLocalId);
      expect(message?.content.t).toBe('plain');
      if (message?.content.t !== 'plain') throw new Error('Recording transcript attachment was not found');
      const record = message.content.v;
      const meta = record && typeof record === 'object' && 'meta' in record ? record.meta : undefined;
      const media = readStoredSessionMediaMessageMeta(meta)?.inlineMedia.find(item => item.id === stopped.recording.mediaRef?.mediaId);
      expect(media?.mediaKind).toBe('video');
      if (media?.mediaKind !== 'video') throw new Error('Recording video was not found in the Session media');
      const bytes = await readFile(join(machine.workspaceDir, media.path));
      expect(bytes.length).toBeGreaterThan(0);
      expect(bytes.subarray(4, 8).toString('ascii')).toBe('ftyp');
    });
  });
});

it.for(['plain', 'e2ee'] as const)('freezes a Browser and Design screenshot and lets a granted %s Account reopen both with the capture computer off', async (mode, { onTestFinished }) => {
  const trace = (message: string) => process.stderr.write(`[Build journey ${mode}] ${message}\n`);
  async function stage<T>(name: string, run: () => Promise<T>): Promise<T> {
    trace(`begin ${name}`);
    try {
      const result = await run();
      trace(`end ${name}`);
      return result;
    } catch (error) {
      trace(`failed ${name}`);
      throw error;
    }
  }
  const isFramedBuild = ({ method, path, headers }: RecordedHttpProxyRequest) => method === 'POST'
    && path === ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1.replace(':id', path.split('/')[3] ?? '')
    && headers['content-type'] === ARTIFACT_UPLOAD_CONTENT_TYPE_V1;
  const isSigned = ({ body }: RecordedHttpProxyRequest) => {
    const line = body?.text.split('\n', 1)[0];
    if (!line) return false;
    const frame = decodeExternalActionHttpBodyV1(decodeBinaryUploadMetadataV1(Buffer.from(line, 'utf8')));
    return Boolean(frame?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
      && frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]);
  };
  const builtRun = createRunDirs({ runLabel: 'aaw-built-save' });
  const testDir = builtRun.testDir('original-pictures');
  const ledger = await startLedgerApp();
  onTestFinished(() => ledger.stop());
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    advertiseRequestObservationEndpoint: true,
    requestObservation: {
      captureRequestBody: isFramedBuild,
      onRequestStart(request) {
        if (isFramedBuild(request)) trace('begin framed Build upload at Home');
      },
      beforeForwardResponse(request) {
        if (isFramedBuild(request)) trace(`end framed Build upload at Home (HTTP ${request.statusCode})`);
      },
    },
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    },
  });
  onTestFinished(() => home.stop());
  const accountOptions = mode === 'plain' ? { encryptionMode: 'plain' as const } : {};
  const owner = await home.createAccount('aaw-built-save-owner', accountOptions);
  const reader = await home.createAccount('aaw-built-save-reader', accountOptions);
  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir, scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: mode === 'e2ee',
  });
  const ownerId = await fetchAccountId(home.server.baseUrl, owner.auth.token);
  const entered = await home.enrollDaemon(owner, {
    workspaceDir: ledger.projectDir, env: { HAPPIER_CLAUDE_PATH: vendor.executablePath },
  });
  let captureMachine = entered;
  if (mode === 'plain') {
    const custodian = await home.createAccount('aaw-built-save-custodian', accountOptions);
    const custodianId = await fetchAccountId(home.server.baseUrl, custodian.auth.token);
    captureMachine = await home.enrollDaemon(custodian, {
      workspaceDir: ledger.projectDir, env: { HAPPIER_CLAUDE_PATH: vendor.executablePath },
    });
    await home.claimHomeOwner(custodian);
    const team = await custodian.executeAsPerson('teams.create', {
      v: 1, name: 'Ledger team', initialOwnerAccountId: custodianId, requestKey: randomUUID(),
    });
    if (!team.ok) throw new Error(`Creating the guest Team refused: ${team.errorCode}`);
    const { id: teamId } = TeamSummaryV1Schema.parse(team.result);
    expect(await custodian.executeAsPerson('teams.members.add', {
      v: 1, teamId, accountId: ownerId, role: 'member', historyAccess: 'all_existing',
    })).toMatchObject({ ok: true });
    expect(await custodian.executeAsPerson('machines.access.grant.set', {
      // Design's Session MCP Actions use the existing action.invoke Manage policy.
      ...captureMachine.target, level: 'admin', accessClass: 'full', principal: { kind: 'account', accountId: ownerId },
    })).toMatchObject({ ok: true, result: { kind: 'saved' } });
  }
  // A headless App needs the requester's answer to the first-use disclosure on the custodian's computer.
  const restoreFirstUse = mode === 'plain' ? installPersonFirstUseAnswerBoundary() : undefined;
  const startSession = () => home.assertKnownGoodSessionControl(owner, captureMachine, {
    surface: 'person', permissionMode: 'default',
  });
  const [{ sessionId }, other] = await (async () => {
    try {
      const primary = await stage('start requester Session on capture computer', startSession);
      const foreign = await stage('start separate Session on capture computer', startSession);
      return [primary, foreign] as const;
    } finally {
      restoreFirstUse?.();
    }
  })();
  const reopened = await home.enrollDaemon(reader);
  async function design(machine: Machine, localId: string, input: unknown, targetMachine?: Machine, approvals?: Set<string>) {
    const qualified = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });
    const actionId = targetMachine ? 'action.invoke' : qualified;
    const payload = targetMachine ? { action: { pluginId: DESIGN_PLUGIN_ID, localId }, input } : input;
    const output = await runCliJson({
      testDir, cliHomeDir: machine.homeDir, serverUrl: home.server.baseUrl, webappUrl: home.server.baseUrl,
      label: localId, env: process.env, acceptedExitCodes: [1],
      echoStderrLine(line) {
        if (approvals && line.startsWith('{')) {
          try {
            const event = z.object({ data: z.object({
              kind: z.enum(['approval_request_created', 'approval_pending']), artifactId: z.string(),
            }) }).safeParse(JSON.parse(line));
            if (event.success) approvals.add(event.data.data.artifactId);
          } catch { /* Other CLI diagnostics are not approval notices. */ }
        }
        return /Error:|ERR_MODULE_NOT_FOUND|Unknown (?:option|command)/.test(line);
      },
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      args: ['actions', 'invoke', actionId, '--server-id', machine.cliServerId,
        ...(targetMachine ? ['--machine-id', targetMachine.target.machineId, '--session-id', sessionId] : []),
        '--input-json', JSON.stringify(payload), '--yes', '--json'],
    });
    if (!output.ok) {
      const failure = z.object({ code: z.string(), message: z.string().optional() }).safeParse(output.error);
      const cause = failure.success ? [failure.data.code, failure.data.message?.slice(0, 240)].filter(Boolean).join(': ') : output.kind;
      throw new Error(`Design Action ${localId} returned ${cause}`);
    }
    expect(output.kind).toBe('actions_invoke');
    return output.data;
  }

  const saved = await owner.withPersonActionClient(async execute => {
    const session = await stage('warm requester Session Agent',
      () => bindSessionMcpAgent({ sessionId, executeAsPerson: execute, logPath: vendor.logPath }));
    const original = (image: z.infer<typeof BrowserScreenshotMediaReferenceV1Schema>) => {
      if (!image.file) throw new Error('Screenshot did not retain the original PNG');
      return readFile(join(image.file.storage === 'daemon' ? captureMachine.homeDir : captureMachine.workspaceDir, image.file.path));
    };
    const captureScreenshot = async (browserSessionId: string, label: string) => {
      const view = await stage(`${label}: Browser open`, async () => {
        const opened = await openLedgerView(execute, captureMachine, browserSessionId, ledger.url);
        await opened.automate('waitFor', { locator: '#filter-summary' });
        return opened;
      });
      const capture = await stage(`${label}: Browser capture and Session media write`, async () => {
        const item = BrowserContextItemV1Schema.parse(await view.action('browser.context.captureScreenshot', {
          browserSessionId, viewId: view.viewId, navigationGeneration: view.navigationGeneration,
          contextId: randomUUID(), wholePage: false,
        }));
        if (item.kind !== 'browserScreenshot') throw new Error('Browser Action did not return a screenshot');
        return item;
      });
      const bytes = await stage(`${label}: read written Session media`, () => original(capture.media));
      return { media: capture.media, bytes };
    };
    const designAction = (localId: string, input: unknown) => design(entered, localId, input);
    const decide = (artifactId: string) => execute('approval.request.decide', { artifactId, decision: 'approve' });
    const invokeSessionDesignAction = async (localId: string, input: unknown) => {
      const invoke = () => session.execute('action.invoke', { action: { pluginId: DESIGN_PLUGIN_ID, localId }, input });
      const requestId = z.object({ requestId: z.string() }).safeParse(input).data?.requestId;
      const raw = localId === DESIGN_ACTION_IDS.builtSave && requestId
        ? await invokeReviewedSave(requestId, invoke) : await invoke();
      return settleReviewedSessionMcpAction(raw, {
        serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: owner.auth.token, execute, decide,
      });
    };
    async function invokeReviewedSave<T>(requestId: string, invoke: () => Promise<T>): Promise<T> {
      // The Account Action retains the inputs in the running call, so the person answers before the Agent can return.
      const connected = Promise.withResolvers<void>();
      const ended = Promise.withResolvers<never>();
      const qualifiedId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave });
      let answer: Promise<unknown> | undefined;
      const socket = observeSessionSocketEvents({ token: owner.auth.token, serverUrl: home.actionServerApiUrl, scope: 'user' }, {
        onConnected: connected.resolve,
        onError: ended.reject,
        onDisconnected: () => ended.reject(new Error('Requester approval socket disconnected')),
        onUpdate(value) {
          const pushed = z.object({ body: z.object({ t: z.literal('new-artifact'), artifactId: z.string() }) }).safeParse(value);
          if (!pushed.success || answer) return;
          const { artifactId } = pushed.data.body;
          void execute('approval.request.get', { artifactId }).then(async result => {
            if (!result.ok || answer) return;
            const { request } = ApprovalRequestGetResultV1Schema.parse(result.result);
            if (!request || !('kind' in request) || request.kind !== 'plugin_target_action' || request.status !== 'open'
              || request.qualifiedActionId !== qualifiedId || request.executionOriginV1?.sessionId !== sessionId
              || z.object({ requestId: z.string() }).safeParse(request.input).data?.requestId !== requestId) return;
            answer = stage('requester answers held Save Build approval', async () => {
              const decision = await decide(artifactId);
              if (!decision.ok) throw new Error(`Save Build approval refused: ${decision.errorCode}`);
            });
            await answer;
          }).catch(ended.reject);
        },
      });
      try {
        await Promise.race([connected.promise, ended.promise]);
        const result = await Promise.race([invoke(), ended.promise]);
        await answer;
        return result;
      } finally {
        await socket.dispose();
      }
    }
    const sessionDesignAction = async (localId: string, input: unknown) => {
      const result = await invokeSessionDesignAction(localId, input);
      if (!result.ok) throw new Error(`Design Session Action ${localId}: ${result.errorCode} (${result.errorCode === 'design_screenshot_output_unavailable' ? result.error : (result.failureCause ? [result.failureCause.phase, result.failureCause.errorCode].filter(Boolean).join(': ') : 'no phase')})`);
      return result.result;
    };
    if (mode === 'e2ee') await stage('stand-in builds and repairs from the receiving Agent input', async () => {
      const sessionId = session.sessionId;
      const { viewportId: _fixedViewport, frameRevision: _frameRevision, ...page } = starterWork.frames.page;
      const frameAt = (offset: number) => ({
        ...page,
        layerTree: { roots: ['save'], nodes: {
          save: { kind: 'element', namespace: 'html', tag: 'button', children: ['save-text'],
            attributes: {}, styles: { display: 'block', 'margin-left': `${offset}px` } },
          'save-text': { kind: 'text', text: 'Save filter' },
        } },
      });
      const viewports = [
        { id: 'phone', name: 'Phone', width: 390, height: 480 },
        { id: 'desktop', name: 'Desktop', width: 960, height: 700 },
      ];
      const firstDesign = z.object({ artifactId: z.string(), revision: ArtifactRevisionV1Schema })
        .parse(await designAction(DESIGN_ACTION_IDS.create, {
          title: 'Ledger comparison',
          work: DesignWorkV1Schema.parse({ ...starterWork, viewports, frames: { page: { ...frameAt(0), frameRevision: 1 } } }),
        }));
      const designRef = { serverId: home.serverId, artifactId: firstDesign.artifactId };
      const withBrowser = async <T>(url: string, use: (view: Awaited<ReturnType<typeof openLedgerView>>) => Promise<T>) => {
        const view = await openLedgerView(execute, captureMachine, sessionId, url);
        try {
          return await use(view);
        } finally {
          await view.action('browser.view.close', { kind: 'closeView', commandId: randomUUID(), browserSessionId: sessionId, viewId: view.viewId });
        }
      };
      const savedPictures = new Map<number, ReadonlyMap<string, Buffer>>();
      const withJob = async (revision: z.infer<typeof ArtifactRevisionV1Schema>, expectedLimit: number, repairStep: number) => {
        const { work } = z.object({ work: DesignWorkV1Schema })
          .parse(await designAction(DESIGN_ACTION_IDS.read, { ref: designRef, revision }));
        const frame = DesignFrameV1Schema.parse(work.frames.page);
        const jobLabel = randomUUID();
        const receipt = z.object({ kind: z.literal('sendResult'), result: z.object({ localId: z.string() }) })
          .parse(await design(entered, DESIGN_ACTION_IDS.mixHandoff, {
            destination: { ref: designRef, revision, frameId: frame.frameId, frameRevision: frame.frameRevision },
            variants: [], sessionId, idempotencyKey: randomUUID(),
            intentNotes: { states: 'reconciliation', notes: jobLabel },
          }, captureMachine)).result;
        const prompt = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(jobLabel));
        const page = await fetchMessagesPage({
          baseUrl: home.server.baseUrl, token: owner.auth.token, sessionId, afterSeq: 0, role: 'user',
        });
        const message = page.messages.find(row => row.localId === receipt.localId);
        if (!message) throw new Error('Delivered Design handoff is missing its Session transcript row');
        const transcript = await execute('session.transcript.get', {
          sessionId, messageId: message.id, scope: 'main', maxCharsPerMessage: null,
        });
        if (!transcript.ok) throw new Error(`Design handoff transcript read refused: ${transcript.errorCode}`);
        const { items } = SessionTranscriptGetSemanticSuccessSchema.parse(transcript.result);
        expect(items.map(({ role, text }) => ({ role, text })), 'the Session shows the person’s short Build message')
          .toEqual([{ role: 'user', text: 'Build the attached design in this project’s code. The design is the reference, so leave it as it is.' }]);
        const firstLine = prompt.indexOf(`attachment_plugin_id=${JSON.stringify(DESIGN_PLUGIN_ID)}\nattachment_local_id=${JSON.stringify(DESIGN_MIX_ATTACHMENT_ID)}\n`);
        expect(firstLine, 'receiving Agent gets the selected Design attachment').toBeGreaterThanOrEqual(0);
        const context = prompt.slice(firstLine).split('\n').find(line => line.startsWith('context='));
        const json = z.string().parse(JSON.parse(context?.slice('context='.length) ?? 'null'));
        const instructions = prompt.split('</happier_references>')[1];
        const maxRounds = z.coerce.number().int().positive().parse(instructions?.match(/^automaticFixRounds: (\d+)$/m)?.[1]);
        expect(maxRounds).toBe(expectedLimit);
        expect(instructions).toContain(`How to do this work, from Happier:\n${DESIGN_BUILD_INSTRUCTION}`);
        const selection = z.object({
          destination: z.object({ ref: z.object({ kind: z.literal('artifact').optional(),
            serverId: z.string(), artifactId: z.string() }), revision: ArtifactRevisionV1Schema,
            frameId: z.string(), frameRevision: z.number() }),
          selection: DesignBuildManifestV1Schema.shape.selection,
          intentNotes: z.object({ states: z.literal('reconciliation') }),
          bundle: z.object({ destination: z.object({ frame: DesignFrameV1Schema,
            viewports: z.array(z.object({ id: z.string(), width: z.number(), height: z.number() })),
            modeIds: z.array(z.string()) }) }),
        }).parse(JSON.parse(json ?? 'null'));
        expect(selection.destination).toMatchObject({ ref: designRef, revision, frameId: frame.frameId, frameRevision: frame.frameRevision });
        expect(selection.selection).toEqual({ kind: 'revision', revision });
        const target = selection.bundle.destination;
        expect(target.viewports.map(({ id, width, height }) => ({ id, width, height })))
          .toEqual(viewports.map(({ id, width, height }) => ({ id, width, height })));
        expect(target.modeIds).toHaveLength(1);
        const modeId = z.string().parse(target.modeIds[0]);
        const designButton = target.frame.layerTree?.nodes.save;
        if (designButton?.kind !== 'element') throw new Error('No Save filter button in the selected Design');
        const wantedOffset = Number.parseInt(designButton.styles?.['margin-left'] ?? '', 10);
        expect(Number.isFinite(wantedOffset)).toBe(true);
        const pictures = [];
        for (const { id, width, height } of target.viewports) {
          const { imageRef: reference } = z.object({ imageRef: BrowserScreenshotMediaReferenceV1Schema })
            .parse(await sessionDesignAction(DESIGN_ACTION_IDS.screenshot, {
              ...selection.destination, viewportId: id, modeId,
            }));
          expect(reference).toMatchObject({ width, height });
          pictures.push({ id, frameId: selection.destination.frameId, viewportId: id, modeId, width, height, reference });
        }
        const requestedState = selection.intentNotes.states;
        const unreachable = await withBrowser(new URL(requestedState, ledger.url).href, async view => {
          await view.automate('waitFor', { locator: 'h1' });
          return view.automate('semanticSnapshot');
        });
        const { visibleText } = z.object({ visibleText: z.string() }).parse(unreachable);
        const unreachableView = {
          id: requestedState, frameId: selection.destination.frameId, viewportId: z.string().parse(target.viewports[0]?.id), modeId,
          state: requestedState, missing: { reference: 'No reference for this state', built: visibleText.trim() },
        };
        expect(unreachableView).toMatchObject({ id: 'reconciliation', missing: { built: 'Reconciliation is unavailable' } });

        let offset = wantedOffset + 180;
        await ledger.editSaveButtonOffset(offset);
        const builds: number[] = [];
        const observedOffsets: number[] = [];
        for (let repairs = 0; ; repairs++) {
          const compared = [];
          for (const { width, height, ...picture } of pictures) {
            compared.push(await withBrowser(ledger.url, async view => {
              const viewport = { width, height };
              await view.action('browser.view.setViewport', {
                kind: 'setViewport', commandId: randomUUID(), browserSessionId: sessionId, viewId: view.viewId,
                emulation: { kind: 'custom', ...viewport },
              });
              await view.automate('waitFor', { locator: '#save-filter' });
              const snapshot = await view.automate('semanticSnapshot');
              const button = z.array(BrowserContextSnapshotInteractiveElementV1Schema).parse(snapshot?.interactiveElements)
                .find(item => item.name === 'Save filter');
              if (!button) throw new Error('No visible Save filter button in the built Ledger');
              const capture = BrowserContextItemV1Schema.parse(await view.action('browser.context.captureScreenshot', {
                browserSessionId: sessionId, viewId: view.viewId, navigationGeneration: view.navigationGeneration,
                contextId: randomUUID(), wholePage: false,
              }));
              if (capture.kind !== 'browserScreenshot') throw new Error('Browser Action did not return a screenshot');
              expect(capture).toMatchObject({ viewport, media: viewport, scroll: { x: 0, y: 0 },
                seen: { x: 0, y: 0, ...viewport } });
              // The stand-in compares a visible control's geometry. The fixture puts it at x=8 before its margin.
              const bytes = await original(capture.media);
              return { offset: button.rect.x - 8, bytes, view: { ...picture, built: capture.media,
                capture: { kind: 'browser' as const, viewId: view.viewId, url: ledger.url }, wholePage: capture.wholePage,
                seen: capture.seen, measuredViewport: capture.viewport } };
            }));
          }
          observedOffsets.push(...compared.map(item => item.offset - wantedOffset));
          const differences = compared.filter(item => item.offset !== wantedOffset);
          const { number } = z.object({ number: z.number().int().positive() })
            .parse(await sessionDesignAction(DESIGN_ACTION_IDS.builtSave, {
              designArtifactRef: selection.destination.ref, requestId: randomUUID(), sessionId, selection: selection.selection,
              source: { workFolder: ledger.projectDir },
              views: [...compared.map(item => item.view), unreachableView],
              observations: differences.map(({ view, offset }, i) => ({
                id: `save-button-${view.id}`, number: i + 1, viewId: view.id,
                text: `Save filter is ${offset - wantedOffset}px too far to the right`,
              })),
            }));
          builds.push(number);
          savedPictures.set(number, new Map(compared.map(({ view, bytes }) => [view.id, bytes])));
          if (!differences.length || repairs === maxRounds) break;
          offset = Math.max(wantedOffset, offset - repairStep);
          await ledger.editSaveButtonOffset(offset);
        }
        return { builds, observedOffsets, unreachableView };
      };

      const agreed = await withJob(firstDesign.revision, 3, 180);
      expect(agreed).toMatchObject({ builds: [1, 2], observedOffsets: [180, 180, 0, 0] });
      const secondDesign = z.object({ revision: ArtifactRevisionV1Schema })
        .parse(await designAction(DESIGN_ACTION_IDS.frame, {
          ref: designRef, expectedRevision: firstDesign.revision, title: 'Page', frame: frameAt(20),
        }));
      expect(secondDesign.revision.bodyVersion).toBeGreaterThan(firstDesign.revision.bodyVersion);
      await runWithServerHttpBaseUrl(home.server.baseUrl, async () => {
        expect(await updateAccountSettingsV2WithRetry({
          credentials: owner.credentials, shouldCommit: () => false,
          mutation: { operations: [{ op: 'set', key: 'automaticFixRounds', value: { maxRounds: 1 } }] },
        })).toMatchObject({ status: 'applied' });
      });
      const limited = await withJob(secondDesign.revision, 1, 60);
      expect(limited).toMatchObject({ builds: [3, 4], observedOffsets: [180, 180, 120, 120] });

      const failedLook = { title: 'Reconciliation could not open', reason: 'The site did not show that state', viewIds: [limited.unreachableView.id] };
      expect(await sessionDesignAction(DESIGN_ACTION_IDS.builtSave, {
        designArtifactRef: designRef, requestId: randomUUID(), sessionId,
        selection: { kind: 'revision', revision: secondDesign.revision },
        source: { workFolder: ledger.projectDir }, views: [limited.unreachableView], failedLook,
      })).toEqual({ number: 4, failedLook });

      const answerLabel = randomUUID();
      const answer = `Please align the saved phone button.\nAnswer ${answerLabel}`;
      const repairAt = Date.now();
      const mark = [[[0.1, 0.2], [0.2, 0.3]]];
      const savedBuild = { designArtifactRef: designRef, number: 4, viewId: 'phone', intent: 'tell_agent',
        feedback: { kind: 'drawing', side: 'built', drawing: mark, text: answer } };
      const approvals = new Set<string>();
      const handoff = await design(entered, DESIGN_ACTION_IDS.mixHandoff, {
        savedBuild, sessionId, repairAt, idempotencyKey: randomUUID(),
      }, captureMachine, approvals);
      const accepted = z.object({ status: z.literal('accepted'), localId: z.string() });
      const receipt = z.object({ result: z.union([
        accepted,
        z.object({ kind: z.literal('sendResult'), session: z.object({ sessionId: z.literal(sessionId) }), result: accepted }),
      ]) });
      expect(receipt.safeParse(handoff).success, 'the CLI confirms that the repair was accepted').toBe(true);
      expect(approvals.size, 'one CLI approval covers the repair handoff').toBe(1);
      const followup = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(answerLabel));
      const [data, afterReferences] = followup.split('</happier_references>');
      expect(afterReferences).toContain(DESIGN_BUILD_FOLLOWUP_INSTRUCTION);
      expect(afterReferences).toContain('A new answer from the person begins a new job.');
      expect(afterReferences).toContain('automaticFixRounds: 1');
      expect(afterReferences).toContain(answer);
      const followupContext = data?.split('\n').find(line => line.startsWith('context='));
      const delivered = JSON.parse(z.string().parse(JSON.parse(followupContext?.slice('context='.length) ?? 'null')));
      expect(delivered).toMatchObject({ savedBuild });
      expect(await designAction(DESIGN_ACTION_IDS.builtRead, { designArtifactRef: designRef, number: 4 })).toMatchObject({
        failedLook, repairs: [{ kind: 'repair', sessionId, at: repairAt, drawing: { viewId: 'phone', words: answer } }],
      });
      const list = z.object({ builds: z.array(z.object({ number: z.number() })) })
        .parse(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef: designRef }));
      expect(list.builds.map(item => item.number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
      const manifests = [];
      for (const { number } of list.builds.sort((a, b) => a.number - b.number)) {
        const originals = savedPictures.get(number);
        if (!originals) throw new Error(`Build ${number} was not saved by this Agent`);
        let manifest;
        for (const [viewId, bytes] of originals) {
          const reopened = z.object({
            manifest: DesignBuildManifestV1Schema,
            picture: z.object({ data: z.base64(), mime: z.literal('image/png') }),
          }).parse(await designAction(DESIGN_ACTION_IDS.builtRead, {
            designArtifactRef: designRef, number, picture: { viewId, kind: 'built' },
          }));
          expect(createHash('sha256').update(Buffer.from(reopened.picture.data, 'base64')).digest('hex'),
            `Build ${number}, ${viewId} reopens the original Browser capture`)
            .toBe(createHash('sha256').update(bytes).digest('hex'));
          manifest = reopened.manifest;
        }
        if (!manifest) throw new Error(`Build ${number} has no captured views`);
        manifests.push(manifest);
      }
      expect(manifests.map(item => item.selection)).toEqual([
        { kind: 'revision', revision: firstDesign.revision }, { kind: 'revision', revision: firstDesign.revision },
        { kind: 'revision', revision: secondDesign.revision }, { kind: 'revision', revision: secondDesign.revision },
      ]);
      for (const manifest of manifests) {
        expect(manifest.author).toMatchObject({ kind: 'agent', accountId: ownerId, sessionId });
        expect(manifest.views.map(item => item.id)).toEqual(['phone', 'desktop', 'reconciliation']);
        const unreachableView = manifest.views.find(item => item.id === 'reconciliation');
        expect(unreachableView?.missing?.built).toBe('Reconciliation is unavailable');
        expect(unreachableView?.built).toBeUndefined();
        expect(unreachableView?.reference).toBeUndefined();
      }
      expect(manifests.map(item => item.observations?.map(observation => observation.viewId)))
        .toEqual([['phone', 'desktop'], [], ['phone', 'desktop'], ['phone', 'desktop']]);
      for (const viewport of viewports) {
        const views = manifests.map(manifest => manifest.views.find(item => item.id === viewport.id));
        const [initial, agreed, changed, limited] = z.array(z.object({
          reference: z.object({ blobId: z.string(), width: z.number(), height: z.number() }),
          built: z.object({ blobId: z.string(), measuredViewport: z.object({ width: z.number(), height: z.number() }) }),
        })).length(4).parse(views);
        for (const view of [initial, agreed, changed, limited]) {
          expect(view?.reference).toMatchObject({ width: viewport.width, height: viewport.height });
          expect(view?.built.measuredViewport).toEqual({ width: viewport.width, height: viewport.height });
        }
        expect(agreed?.reference.blobId).toBe(initial?.reference.blobId);
        expect(limited?.reference.blobId).toBe(changed?.reference.blobId);
        expect(changed?.reference.blobId).not.toBe(initial?.reference.blobId);
      }
    });
    const created = z.object({ artifactId: z.string(), revision: ArtifactRevisionV1Schema })
      .parse(await designAction(DESIGN_ACTION_IDS.create, { title: 'Ledger Design', work: starterWork }));
    const designArtifactRef = { kind: 'artifact', serverId: home.serverId, artifactId: created.artifactId };
    const { work } = z.object({ work: DesignWorkV1Schema })
      .parse(await designAction(DESIGN_ACTION_IDS.read, { ref: designArtifactRef }));
    const frame = Object.values(work.frames)[0];
    if (!frame) throw new Error('Ledger Design did not retain the authored frame');
    const { media: built, bytes: builtBytes } = await captureScreenshot(session.sessionId, 'requester Session');
    const { renderTarget } = z.object({ renderTarget: z.object({
      frameId: z.string(), frameRevision: z.number(), viewportId: z.string(), modeId: z.string(),
    }).passthrough() }).parse(await designAction(DESIGN_ACTION_IDS.read, {
      ref: designArtifactRef, revision: created.revision, renderTarget: { frameId: frame.frameId },
    }));
    const screenshot = await stage('Design screenshot and Session media write',
      () => sessionDesignAction(DESIGN_ACTION_IDS.screenshot, renderTarget));
    const parsedScreenshot = z.object({ imageRef: BrowserScreenshotMediaReferenceV1Schema }).safeParse(screenshot);
    if (!parsedScreenshot.success) {
      const fields = screenshot && typeof screenshot === 'object' ? Object.keys(screenshot).join(', ') : typeof screenshot;
      throw new Error(`Design screenshot returned ${fields}`);
    }
    const { imageRef: reference } = parsedScreenshot.data;
    const referenceBytes = await stage('read written Design Session media', () => original(reference));
    expect(referenceBytes.equals(builtBytes)).toBe(false);
    const observation = { id: 'save-filter-position', number: 1, viewId: 'ledger', text: 'Save filter is too far to the right',
      continuity: { placeId: 'save-filter', conditionId: 'too-far-right' } };
    const input = {
      designArtifactRef, requestId: randomUUID(), sessionId: session.sessionId, selection: { kind: 'revision', revision: created.revision },
      observations: [observation],
      views: [{
        id: 'ledger', frameId: renderTarget.frameId, viewportId: renderTarget.viewportId, modeId: renderTarget.modeId,
        label: 'Ledger', reference, built,
      }],
    };
    const saveBuild = () => design(entered, DESIGN_ACTION_IDS.builtSave, input, captureMachine);
    if (mode === 'e2ee') {
      expect(await stage('CLI Home append', saveBuild)).toMatchObject({ number: 1 });
      expect(await stage('CLI Home append replay', saveBuild)).toMatchObject({ number: 1 });
    }
    const number = mode === 'e2ee' ? 2 : 1;
    const { media: otherPicture } = await captureScreenshot(other.sessionId, 'foreign Session');
    const observer = home.requestProxy;
    if (!observer) throw new Error('Build upload observation was not enabled');
    const beforeSessionSave = observer.entries().length;
    expect(await stage('foreign Session media refusal', () => invokeSessionDesignAction(DESIGN_ACTION_IDS.builtSave, {
      ...input, requestId: randomUUID(), views: [{ ...input.views[0], built: otherPicture }],
    }))).toMatchObject({ ok: false, errorCode: 'plugin_session_media_unavailable' });
    expect(await stage('signed Session Home append',
      () => sessionDesignAction(DESIGN_ACTION_IDS.builtSave, { ...input, requestId: randomUUID() })))
      .toMatchObject({ number });
    const uploads = observer.entries().slice(beforeSessionSave).filter(isFramedBuild);
    expect(uploads.map(request => ({ signed: isSigned(request), status: request.statusCode })))
      .toEqual([{ signed: true, status: 200 }]);
    const readBuild = async (number: number) => z.object({ manifest: DesignBuildManifestV1Schema }).parse(
      await designAction(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number }),
    ).manifest;
    await designAction(DESIGN_ACTION_IDS.builtAccept, { designArtifactRef, number, observationId: observation.id, accepted: true });
    const { builds: [latest] } = z.object({ builds: z.array(z.object({ number: z.number() })) })
      .parse(await sessionDesignAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }));
    expect(latest?.number).toBe(number);
    const signedRead = z.object({ manifest: DesignBuildManifestV1Schema, decisions: z.record(z.string(), z.unknown()) })
      .parse(await sessionDesignAction(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: latest!.number }));
    expect(signedRead.decisions).toMatchObject({ [observation.id]: { state: 'accepted', fromBuild: number } });
    const signed = signedRead.manifest;
    expect(signed.observations).toEqual([observation]);
    expect(signed.author).toMatchObject({ kind: 'agent', accountId: ownerId, sessionId });
    if (mode === 'e2ee') {
      const first = await readBuild(1);
      const selectedPictures = z.object({
        reference: z.object({ blobId: z.string() }),
        built: z.object({ blobId: z.string() }),
      });
      const firstView = selectedPictures.parse(first.views.find(item => item.id === 'ledger'));
      const signedView = selectedPictures.parse(signed.views.find(item => item.id === 'ledger'));
      expect(signedView.reference.blobId).toBe(firstView.reference.blobId);
      expect(signedView.built.blobId).not.toBe(firstView.built.blobId);
    }
    return { designArtifactRef, number, referenceBytes, builtBytes };
  });

  const readerId = await fetchAccountId(home.server.baseUrl, reader.auth.token);
  await setUsername(home.server.baseUrl, owner.auth.token, 'aaw_built_save_owner');
  await setUsername(home.server.baseUrl, reader.auth.token, 'aaw_built_save_reader');
  await addFriend(home.server.baseUrl, owner.auth.token, readerId);
  await addFriend(home.server.baseUrl, reader.auth.token, ownerId);
  expect(await owner.executeReviewed('artifact.access.grants.set', {
    artifactId: saved.designArtifactRef.artifactId, principal: { kind: 'account', accountId: readerId }, accessLevel: 'view',
  })).toMatchObject({ ok: true });
  await stage('stop capture computer', () => captureMachine.daemon.stop());

  const retained = await stage('granted Account lists Build history after shutdown', () =>
    fetch(new URL(ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1.replace(':id', saved.designArtifactRef.artifactId), home.server.baseUrl), {
      headers: { authorization: `Bearer ${reader.auth.token}` },
    }));
  expect(retained.status, 'the admitted Account can list retained Builds at Home').toBe(200);
  const numbers = mode === 'e2ee' ? [2, 1] : [1];
  expect(await retained.json()).toMatchObject({
    builds: numbers.map(number => ({ number, manifest: { t: mode === 'plain' ? 'plain' : 'encrypted' } })),
  });
  expect(await design(reopened, DESIGN_ACTION_IDS.builtList, { designArtifactRef: saved.designArtifactRef }))
    .toMatchObject({ builds: numbers.map(number => ({ number })) });
  for (const [kind, original] of [['reference', saved.referenceBytes], ['built', saved.builtBytes]] as const) {
    expect(await stage(`granted Account reopens ${kind} PNG after shutdown`, () => design(reopened, DESIGN_ACTION_IDS.builtRead, {
      designArtifactRef: saved.designArtifactRef, number: saved.number, picture: { viewId: 'ledger', kind },
    }))).toMatchObject({ number: saved.number, picture: { data: encodeBase64(original), mime: 'image/png' } });
  }
});
