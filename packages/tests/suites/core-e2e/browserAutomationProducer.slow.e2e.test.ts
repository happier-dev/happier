import { WorkflowInvocationGetResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod/v4';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import {
  ARTIFACT_DESIGN_BUILD_ADMISSION_PATH_V1, ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1, REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1,
  ReviewedArtifactDesignBuildAudienceV1Schema,
} from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, decodeBinaryUploadMetadataV1 } from '@happier-dev/transfers';
import { observeSessionSocketEvents } from '../../../../apps/cli/src/session/transport/socket/sessionSocketAgentState';

import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { waitForApi } from '../../src/testkit/timing';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { ApprovalQueueListResultV1Schema, ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { TARGET_ACTION_APPROVAL_LIMITS_V1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserCommandDispatchResultV1Schema, BrowserOpenViewInProgressV1Schema, DaemonBrowserViewListResponseV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { BrowserContextItemV1Schema, BrowserContextSnapshotInteractiveElementV1Schema, BrowserScreenshotMediaReferenceV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { DaemonBrowserRecordingStartResultV1Schema, DaemonBrowserRecordingStopResultV1Schema } from '@happier-dev/protocol/browser/recording/v1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { updateAccountSettingsV2WithRetry } from '../../../../apps/cli/src/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { deriveSessionBrowserProfileId } from '../../../../apps/cli/src/daemon/browser/profiles/store';
import { readStoredSessionMediaMessageMeta } from '../../../../apps/ui/sources/sync/domains/session/media/sessionMediaMessageMeta';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';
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
  const workflowFeatures = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  let dropCommittedUpload = false;
  let droppedUploads = 0;
  let olderHome = false;
  let answeredBuildApprovals = 0;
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
        if (!isFramedBuild(request)) return;
        trace(`end framed Build upload at Home (HTTP ${request.statusCode})`);
        if (dropCommittedUpload && request.statusCode === 200) {
          dropCommittedUpload = false;
          droppedUploads += 1;
          throw new Error('test dropped committed Build reply');
        }
      },
      rewriteResponseBody: {
        when: ({ method, path }) => olderHome && method === 'POST'
          && path === ARTIFACT_DESIGN_BUILD_ADMISSION_PATH_V1.replace(':id', path.split('/')[3] ?? ''),
        rewrite: () => JSON.stringify({ readers: [] }),
      },
    },
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      ...workflowFeatures,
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
  let captureCustodian: typeof owner | undefined;
  if (mode === 'plain') {
    const custodian = await home.createAccount('aaw-built-save-custodian', accountOptions);
    captureCustodian = custodian;
    const custodianId = await fetchAccountId(home.server.baseUrl, custodian.auth.token);
    captureMachine = await home.enrollDaemon(custodian, {
      workspaceDir: ledger.projectDir, env: { ...workflowFeatures, HAPPIER_CLAUDE_PATH: vendor.executablePath },
    });
    await home.claimHomeOwner(custodian);
    const team = await custodian.executeAsPerson('teams.create', {
      v: 1, name: 'Ledger team', initialOwnerAccountId: custodianId, requestKey: randomUUID(),
    });
    if (!team.ok) throw new Error(`Creating the guest Team refused: ${team.errorCode}`);
    const { id: teamId } = TeamCreationResultV1Schema.parse(team.result);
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
    const originalPath = (image: z.infer<typeof BrowserScreenshotMediaReferenceV1Schema>) => {
      if (!image.file) throw new Error('Screenshot did not retain the original PNG');
      return join(image.file.storage === 'daemon' ? captureMachine.homeDir : captureMachine.workspaceDir, image.file.path);
    };
    const original = (image: z.infer<typeof BrowserScreenshotMediaReferenceV1Schema>) => readFile(originalPath(image));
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
            answeredBuildApprovals += 1;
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
    const observer = home.requestProxy;
    if (!observer) throw new Error('Build upload observation was not enabled');
    if (mode === 'e2ee') {
      dropCommittedUpload = true;
      expect(await stage('Agent loses the committed Home reply', () =>
        invokeSessionDesignAction(DESIGN_ACTION_IDS.builtSave, input))).toMatchObject({ ok: false });
      expect(droppedUploads).toBe(1);

      const uploadBytesSince = (start: number) => observer.entries().slice(start).filter(isFramedBuild)
        .reduce((bytes, request) => bytes + (request.body?.byteLength ?? 0), 0);
      const beforeReplay = observer.entries().length;
      const approvalsBeforeReplay = answeredBuildApprovals;
      expect(await stage('Agent retries the same Build request', () =>
        sessionDesignAction(DESIGN_ACTION_IDS.builtSave, input))).toEqual({ number: 1 });
      const replayBytes = uploadBytesSince(beforeReplay);
      trace(`same-request replay upload bytes: ${replayBytes}`);
      expect(replayBytes).toBe(0);
      expect(answeredBuildApprovals).toBe(approvalsBeforeReplay);

      // Move only the test's input PNGs. A replay that prepares either picture cannot succeed.
      const sourcePaths = [originalPath(reference), originalPath(built)];
      const moved: string[] = [];
      try {
        for (const path of sourcePaths) {
          await rename(path, `${path}.resend-test`);
          moved.push(path);
        }
        expect(await stage('Agent retries without the source PNGs', () =>
          sessionDesignAction(DESIGN_ACTION_IDS.builtSave, input))).toEqual({ number: 1 });
        expect(uploadBytesSince(beforeReplay)).toBe(0);
      } finally {
        for (const path of moved) await rename(`${path}.resend-test`, path);
      }

      const beforeOlderHome = observer.entries().length;
      olderHome = true;
      try {
        expect(await stage('Agent retries against an older Home response', () =>
          sessionDesignAction(DESIGN_ACTION_IDS.builtSave, input))).toEqual({ number: 1 });
      } finally {
        olderHome = false;
      }
      const legacyBytes = uploadBytesSince(beforeOlderHome);
      trace(`older Home replay upload bytes: ${legacyBytes}`);
      expect(legacyBytes).toBeGreaterThan(0);
      expect(await sessionDesignAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
        .toMatchObject({ builds: [{ number: 1 }] });
    }
    const number = mode === 'e2ee' ? 2 : 1;
    const { media: otherPicture } = await captureScreenshot(other.sessionId, 'foreign Session');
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
    return { designArtifactRef, number, referenceBytes, builtBytes, workflowInput: input };
  });

  const readerId = await fetchAccountId(home.server.baseUrl, reader.auth.token);
  await setUsername(home.server.baseUrl, owner.auth.token, 'aaw_built_save_owner');
  await setUsername(home.server.baseUrl, reader.auth.token, 'aaw_built_save_reader');
  await addFriend(home.server.baseUrl, owner.auth.token, readerId);
  await addFriend(home.server.baseUrl, reader.auth.token, ownerId);
  expect(await owner.executeReviewed('artifact.access.grants.set', {
    artifactId: saved.designArtifactRef.artifactId, principal: { kind: 'account', accountId: readerId }, accessLevel: 'view',
  })).toMatchObject({ ok: true });
  if (mode === 'plain') await stage('shared-Machine Workflow asks and replays for its requester', async () => {
    expect(captureMachine.target.machineId).not.toBe(entered.target.machineId);
    if (!captureCustodian) throw new Error('The plain Session must run on another person’s Machine');
    const runId = randomUUID();
    const placement = { externalActionTarget: { kind: 'machine' as const, machineId: captureMachine.target.machineId } };
    const artifactId = await owner.withPersonActionClient(async execute => {
      const session = await bindSessionMcpAgent({ sessionId, executeAsPerson: execute, logPath: vendor.logPath, alreadyWarmed: true });
      const workflowInput = { ...saved.workflowInput, requestId: randomUUID() };
      const saveAction = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave });
      const workflow = await session.execute('workflow.run.start', {
        runId, executionTarget: { kind: 'session' },
        source: { kind: 'inline', definition: { version: 1, blocks: [{
          kind: 'action', id: 'keep-pictures', actionId: saveAction,
          input: Object.fromEntries(Object.entries(workflowInput).map(([name, value]) => [name, { kind: 'literal', value }])),
        }] } },
      });
      const started = await settleReviewedSessionMcpAction(workflow, {
        serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: owner.auth.token, execute,
        decide: artifactId => execute('approval.request.decide', { artifactId, decision: 'approve' }),
      });
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { run: { id: runId } } });

      let questionId: string | undefined;
      await waitForApi(async () => {
        const queued = await execute('approval.request.list', {
          actionId: 'action.invoke', status: 'open', includeRequests: true,
        });
        if (!queued.ok) throw new Error(`The requester could not list their questions: ${queued.errorCode}`);
        questionId = ApprovalQueueListResultV1Schema.parse(queued.result).items
          .find(item => item.sessionId === sessionId)?.artifactId;
        if (questionId) return true;
        const current = await execute('workflow.run.get', { runId }, placement);
        if (!current.ok) throw new Error(`The requester could not read their Workflow: ${current.errorCode}`);
        const { run } = WorkflowRunGetResultV1Schema.parse(current.result);
        if (run.errorCode) throw new Error(`The Workflow did not ask: ${run.state}, ${run.errorCode}`);
        return false;
      }, { context: 'the shared-Machine Workflow asks the original requester', timeoutMs: 30_000, failFast: true });
      if (!questionId) throw new Error('The shared-Machine Workflow question was absent');
      const question = await execute('approval.request.get', { artifactId: questionId });
      if (!question.ok) throw new Error(`The requester could not read their question: ${question.errorCode}`);
      expect(ApprovalRequestGetResultV1Schema.parse(question.result).request).toMatchObject({
        qualifiedActionId: saveAction,
        executionOriginV1: { accountId: ownerId, sessionId, caller: { kind: 'workflowRun', runId } },
        input: { designArtifactRef: saved.designArtifactRef, sessionId },
      });
      return questionId;
    });
    const refused = await captureCustodian.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
    expect(refused).toMatchObject({ ok: false });
    await owner.withPersonActionClient(async execute => {
      const answer = await execute('approval.request.decide', { artifactId, decision: 'approve' });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const completed = await execute('workflow.run.wait', { runId, conditions: ['terminal'], timeoutSeconds: 30 }, placement);
      expect(completed, JSON.stringify(completed)).toMatchObject({ ok: true, result: { run: { state: 'succeeded' } } });
    });
    const manifest = z.object({ manifest: DesignBuildManifestV1Schema }).parse(await design(entered,
      DESIGN_ACTION_IDS.builtRead, { designArtifactRef: saved.designArtifactRef, number: saved.number + 1 })).manifest;
    expect(manifest).toMatchObject({ design: saved.designArtifactRef, sessionId, author: { accountId: ownerId } });
  });
  await stage('stop capture computer', () => captureMachine.daemon.stop());

  const retained = await stage('granted Account lists Build history after shutdown', () =>
    fetch(new URL(ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1.replace(':id', saved.designArtifactRef.artifactId), home.server.baseUrl), {
      headers: { authorization: `Bearer ${reader.auth.token}` },
    }));
  expect(retained.status, 'the admitted Account can list retained Builds at Home').toBe(200);
  const numbers = [2, 1];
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

it.for([
  { title: 'asks the Session requester before keeping pictures for a Team', teamGrantCount: 0 },
  { title: 'replays the editor’s approval for concealed Design readers', teamGrantCount: 0, concealReaders: true },
  { title: 'asks about 150 Team grants before keeping pictures', teamGrantCount: 150 },
  { title: 'refuses when a Design approval exceeds the byte limit', teamGrantCount: 1236 },
])('$title', async ({ teamGrantCount, concealReaders }, { onTestFinished }) => {
  const builtRun = createRunDirs({ runLabel: 'aaw-built-ask' });
  const testDir = builtRun.testDir('original-pictures');
  const ledger = await startLedgerApp();
  onTestFinished(() => ledger.stop());
  const workflowFeatures = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    serverEnv: {
      ...workflowFeatures,
      HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    },
  });
  onTestFinished(() => home.stop());
  const accountOptions = { encryptionMode: 'plain' as const };
  const owner = await home.createAccount('aaw-built-save-owner', accountOptions);
  const reader = await home.createAccount('aaw-built-save-reader', accountOptions);
  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir, scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false,
  });
  const ownerId = await fetchAccountId(home.server.baseUrl, owner.auth.token);
  const entered = await home.enrollDaemon(owner, {
    workspaceDir: ledger.projectDir, env: { ...workflowFeatures, HAPPIER_CLAUDE_PATH: vendor.executablePath },
  });
  await home.claimHomeOwner(owner);
  const readerId = await fetchAccountId(home.server.baseUrl, reader.auth.token);
  const { sessionId } = await home.assertKnownGoodSessionControl(owner, entered, {
    surface: 'person', permissionMode: 'default',
  });
  async function design(machine: Machine, localId: string, input: unknown) {
    const qualified = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });
    const output = await runCliJson({
      testDir, cliHomeDir: machine.homeDir, serverUrl: home.server.baseUrl, webappUrl: home.server.baseUrl,
      label: localId, env: process.env, acceptedExitCodes: [1],
      echoStderrLine: line => /Error:|ERR_MODULE_NOT_FOUND|Unknown (?:option|command)/.test(line),
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      args: ['actions', 'invoke', qualified, '--server-id', machine.cliServerId,
        '--input-json', JSON.stringify(input), '--yes', '--json'],
    });
    if (!output.ok) {
      const failure = z.object({ code: z.string(), message: z.string().optional() }).safeParse(output.error);
      const cause = failure.success ? [failure.data.code, failure.data.message?.slice(0, 240)].filter(Boolean).join(': ') : output.kind;
      throw new Error(`Design Action ${localId} returned ${cause}`);
    }
    expect(output.kind).toBe('actions_invoke');
    return output.data;
  }

  await owner.withPersonActionClient(async execute => {
    const session = await bindSessionMcpAgent({ sessionId, executeAsPerson: execute, logPath: vendor.logPath });
    const captureScreenshot = async (browserSessionId: string) => {
      const view = await openLedgerView(execute, entered, browserSessionId, ledger.url);
      const readNavigation = async () => {
        const listed = DaemonBrowserViewListResponseV1Schema.parse(await view.action('browser.view.list', { browserSessionId }));
        return listed.views.find(entry => entry.viewId === view.viewId)?.events
          .findLast(event => event.kind === 'navigationStateChanged');
      };
      await expect.poll(readNavigation, { timeout: 15_000 }).toMatchObject({ currentUrl: ledger.url, loadingState: 'ready' });
      const capture = BrowserContextItemV1Schema.parse(await view.action('browser.context.captureScreenshot', {
        browserSessionId, viewId: view.viewId, navigationGeneration: (await readNavigation())?.navigationGeneration,
        contextId: randomUUID(), wholePage: false,
      }));
      if (capture.kind !== 'browserScreenshot') throw new Error('Browser Action did not return a screenshot');
      return capture.media;
    };
    const built = await captureScreenshot(session.sessionId);
    const designAction = (localId: string, input: unknown) => design(entered, localId, input);
    const invokeSessionDesignAction = async (localId: string, input: unknown) => {
      const raw = await session.execute('action.invoke', { action: { pluginId: DESIGN_PLUGIN_ID, localId }, input });
      return settleReviewedSessionMcpAction(raw, {
        serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: owner.auth.token, execute,
        decide: artifactId => execute('approval.request.decide', { artifactId, decision: 'approve' }),
      });
    };
    const sessionDesignAction = async (localId: string, input: unknown) => {
      const result = await invokeSessionDesignAction(localId, input);
      if (!result.ok) throw new Error(`Design Session Action ${localId}: ${result.errorCode} (${result.errorCode === 'design_screenshot_output_unavailable' ? result.error : result.failureCause?.phase ?? 'no phase'})`);
      return result.result;
    };
    const privateAudience = concealReaders ? await (async () => {
      const manager = await home.createAccount('aaw-build-manager', accountOptions);
      const managerId = await fetchAccountId(home.server.baseUrl, manager.auth.token);
      const later = await home.createAccount('aaw-build-later-reader', accountOptions);
      const laterId = await fetchAccountId(home.server.baseUrl, later.auth.token);
      await setUsername(home.server.baseUrl, reader.auth.token, 'concealed_build_reader');
      await setUsername(home.server.baseUrl, later.auth.token, 'concealed_later_reader');
      const visibleTeam = { id: randomUUID(), name: 'Build editors' };
      const privateTeam = { id: randomUUID(), name: 'Concealed Design readers' };
      if (!home.server.databaseUrl) throw new Error('The editor fixture needs an isolated SQLite database');
      const database = await createServerLightDatabaseClient('sqlite', home.server.databaseUrl);
      onTestFinished(() => database.$disconnect());
      await database.$transaction(async tx => {
        for (const [team, teamOwner, member] of [[visibleTeam, ownerId, managerId], [privateTeam, managerId, readerId]] as const) {
          await tx.$executeRawUnsafe('INSERT INTO Team (id, name, updatedAt) VALUES (?, ?, CURRENT_TIMESTAMP)', team.id, team.name);
          await tx.$executeRawUnsafe(
            "INSERT INTO TeamMembership (id, teamId, accountId, role) VALUES (?, ?, ?, 'owner'), (?, ?, ?, 'member')",
            randomUUID(), team.id, teamOwner, randomUUID(), team.id, member,
          );
        }
      });
      return { database, managerId, laterId, visibleTeam, privateTeam };
    })() : undefined;
    const created = z.object({ artifactId: z.string(), revision: ArtifactRevisionV1Schema })
      .parse(await designAction(DESIGN_ACTION_IDS.create, {
        title: 'Ledger Design', work: starterWork,
        ...(privateAudience ? { owner: { kind: 'team', teamId: privateAudience.visibleTeam.id } } : {}),
      }));
    if (privateAudience) {
      const { database, managerId, visibleTeam, privateTeam } = privateAudience;
      await database.$transaction(async tx => {
        await tx.$executeRawUnsafe(
          "UPDATE TeamMembership SET role = CASE WHEN accountId = ? THEN 'owner' ELSE 'member' END WHERE teamId = ?",
          managerId, visibleTeam.id,
        );
        await tx.$executeRawUnsafe(
          "INSERT INTO ArtifactGrant (id, artifactId, principalKind, accountId, accessLevel, createdByAccountId) VALUES (?, ?, 'account', ?, 'edit', ?), (?, ?, 'account', ?, 'view', ?)",
          randomUUID(), created.artifactId, ownerId, managerId, randomUUID(), created.artifactId, readerId, managerId,
        );
        await tx.$executeRawUnsafe(
          "INSERT INTO ArtifactGrant (id, artifactId, principalKind, teamId, accessLevel, createdByAccountId) VALUES (?, ?, 'team', ?, 'view', ?)",
          randomUUID(), created.artifactId, privateTeam.id, managerId,
        );
      });
    }
    const designArtifactRef = { kind: 'artifact', serverId: home.serverId, artifactId: created.artifactId };
    const { work } = z.object({ work: DesignWorkV1Schema })
      .parse(await designAction(DESIGN_ACTION_IDS.read, { ref: designArtifactRef }));
    const frame = Object.values(work.frames)[0];
    if (!frame) throw new Error('Ledger Design did not retain the authored frame');
    const { renderTarget } = z.object({ renderTarget: z.object({
      frameId: z.string(), frameRevision: z.number(), viewportId: z.string(), modeId: z.string(),
    }).passthrough() }).parse(await designAction(DESIGN_ACTION_IDS.read, {
      ref: designArtifactRef, revision: created.revision, renderTarget: { frameId: frame.frameId },
    }));
    const screenshot = await sessionDesignAction(DESIGN_ACTION_IDS.screenshot, renderTarget);
    const parsedScreenshot = z.object({ imageRef: BrowserScreenshotMediaReferenceV1Schema }).safeParse(screenshot);
    if (!parsedScreenshot.success) {
      const fields = screenshot && typeof screenshot === 'object' ? Object.keys(screenshot).join(', ') : typeof screenshot;
      throw new Error(`Design screenshot returned ${fields}`);
    }
    const { imageRef: reference } = parsedScreenshot.data;
    const input = {
      designArtifactRef, requestId: randomUUID(), sessionId: session.sessionId, selection: { kind: 'revision', revision: created.revision },
      views: [{
        id: 'ledger', frameId: renderTarget.frameId, viewportId: renderTarget.viewportId, modeId: renderTarget.modeId,
        label: 'Desktop', reference, built,
      }],
    };
    const qualifiedActionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave });
    async function readQuestion(artifactId: string) {
      const approval = await execute('approval.request.get', { artifactId });
      if (!approval.ok) throw new Error(`Reading the Keep pictures question refused: ${approval.errorCode}`);
      return ApprovalRequestGetResultV1Schema.parse(approval.result).request;
    }

    async function findOpenQuestion() {
      const queued = await execute('approval.request.list', {
        actionId: 'action.invoke', status: 'open', includeRequests: true,
      });
      if (!queued.ok) throw new Error(`Listing the Keep pictures question refused: ${queued.errorCode}`);
      return ApprovalQueueListResultV1Schema.parse(queued.result).items
        .find(item => item.sessionId === session.sessionId)?.artifactId;
    }

    async function openQuestion(saveInput: typeof input) {
      let toolOutcome: Awaited<ReturnType<typeof session.execute>> | undefined;
      let toolError: unknown;
      const invoked = session.execute('action.invoke', {
        action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave },
        input: saveInput,
      }, async message => {
        const sent = await execute('session.message.send', { sessionId: session.sessionId, message, reply: 'none' });
        if (!sent.ok) throw new Error(`The Session could not start keeping pictures: ${sent.errorCode}`);
      }).then(result => (toolOutcome = result), error => { toolError = error; return undefined; });
      let artifactId: string | undefined;
      await waitForApi(async () => {
        if (toolError) throw toolError;
        if (toolOutcome && !toolOutcome.ok) throw new Error(`The Session could not keep pictures: ${toolOutcome.errorCode}`);
        artifactId = await findOpenQuestion();
        return artifactId !== undefined;
      }, { context: 'the Session asks the requester who can see the saved pictures', failFast: true });
      if (!artifactId) throw new Error('The Keep pictures question was absent');
      return { artifactId, finish: async (decision: Awaited<ReturnType<typeof execute>>) => {
        const raw = await invoked;
        if (!raw) throw toolError;
        return settleReviewedSessionMcpAction(raw, {
          serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: owner.auth.token, execute,
          decide: async () => decision,
        });
      } };
    }

    async function addDesignReaderTeam(name: string) {
      const team = await execute('teams.create', {
        v: 1, name, initialOwnerAccountId: ownerId, requestKey: randomUUID(),
      });
      if (!team.ok) throw new Error(`Creating ${name} refused: ${team.errorCode}`);
      const { id: teamId } = TeamCreationResultV1Schema.parse(team.result);
      const membership = await execute('teams.members.add', {
        v: 1, teamId, accountId: readerId, role: 'member', historyAccess: 'all_existing',
      });
      if (!membership.ok) throw new Error(`Admitting the reader to ${name} refused: ${membership.errorCode}`);
      const grant = await execute('artifact.access.grants.set', {
        artifactId: created.artifactId, principal: { kind: 'team', teamId }, accessLevel: 'view',
      });
      if (!grant.ok) throw new Error(`Sharing the Design with ${name} refused: ${grant.errorCode}`);
      return teamId;
    }

    if (privateAudience) {
      const { database, managerId, laterId, visibleTeam, privateTeam } = privateAudience;
      const identities = [readerId, 'concealed_build_reader', privateTeam.id, privateTeam.name, laterId, 'concealed_later_reader'];
      const expectConcealed = (value: unknown) => {
        for (const identity of identities) expect(JSON.stringify(value)).not.toContain(identity);
      };
      const question = await openQuestion(input);
      const request = await readQuestion(question.artifactId);
      expectConcealed(request);
      if (!('kind' in request) || request.kind !== 'plugin_target_action') throw new Error('Expected a Design Action approval');
      const scope = z.object({
        [REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1]: ReviewedArtifactDesignBuildAudienceV1Schema,
      }).parse(request.input)[REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1];
      const opaque = { kind: 'opaque', key: expect.stringMatching(/^[0-9a-f]{64}$/) };
      expect(scope.principals).toHaveLength(3);
      expect(scope.principals).toEqual(expect.arrayContaining([{ kind: 'team', teamId: visibleTeam.id }]));
      expect(scope.principals.filter(principal => principal.kind === 'opaque')).toEqual([opaque, opaque]);
      expect(request.designBuildReview).toMatchObject({ readers: expect.arrayContaining([
        { kind: 'person', name: null, memberCount: 1 },
        { kind: 'team', name: null, memberCount: 2 },
        { kind: 'team', name: visibleTeam.name, memberCount: 2 },
      ]) });

      await database.$transaction(async tx => {
        await tx.$executeRawUnsafe(
          "INSERT INTO ArtifactGrant (id, artifactId, principalKind, accountId, accessLevel, createdByAccountId) VALUES (?, ?, 'account', ?, 'view', ?)",
          randomUUID(), created.artifactId, laterId, managerId,
        );
      });
      const decide = (artifactId: string) => execute('approval.request.decide', { artifactId, decision: 'approve' });
      const refused = await question.finish(await decide(question.artifactId));
      expectConcealed(refused);
      expectConcealed(await readQuestion(question.artifactId));
      expect(refused).toMatchObject({ ok: false, errorCode: 'artifact_design_build_audience_widened', effectAttempted: false });
      const retry = await openQuestion(input);
      expectConcealed(await readQuestion(retry.artifactId));
      expect(await retry.finish(await decide(retry.artifactId))).toMatchObject({ ok: true, result: { number: 1 } });
      const retained = z.array(z.object({ audienceApproval: z.unknown() })).parse(await database.$queryRawUnsafe(
        'SELECT audienceApproval FROM ArtifactDesignBuild WHERE artifactId = ? AND number = 1', created.artifactId,
      ));
      const stored = retained[0]?.audienceApproval;
      expect(typeof stored === 'string' ? JSON.parse(stored) : stored).toMatchObject({
        principals: expect.arrayContaining([
          { kind: 'account', accountId: readerId }, { kind: 'account', accountId: laterId },
          { kind: 'team', teamId: privateTeam.id },
        ]),
      });
      return;
    }

    if (teamGrantCount > 0) {
      const databaseUrl = home.server.databaseUrl;
      if (!databaseUrl) throw new Error('The large audience needs its isolated SQLite database');
      const oversized = teamGrantCount === 1236;
      const teams = Array.from({ length: teamGrantCount + (oversized ? 0 : 1) }, (_, index) => ({
        id: oversized ? `c${String(index).padStart(24, '0')}` : randomUUID(),
        name: oversized ? `Team ${index}` : `Team ${String(index).padStart(3, '0')} ${'東'.repeat(71)}`,
      }));
      const laterTeamId = teams[teamGrantCount]?.id;
      const database = await createServerLightDatabaseClient('sqlite', databaseUrl);
      try {
        // Seed the existing grants. The question and changes to that audience use real Actions.
        await database.$transaction(async tx => {
          for (const { id, name } of teams) {
            await tx.$executeRawUnsafe('INSERT INTO Team (id, name, updatedAt) VALUES (?, ?, CURRENT_TIMESTAMP)', id, name);
            await tx.$executeRawUnsafe(
              "INSERT INTO TeamMembership (id, teamId, accountId, role) VALUES (?, ?, ?, 'owner'), (?, ?, ?, 'member')",
              randomUUID(), id, ownerId, randomUUID(), id, readerId,
            );
            if (id !== laterTeamId) {
              await tx.$executeRawUnsafe(
                "INSERT INTO ArtifactGrant (id, artifactId, principalKind, teamId, accessLevel, createdByAccountId) VALUES (?, ?, 'team', ?, 'view', ?)",
                randomUUID(), created.artifactId, id, ownerId,
              );
            }
          }
        });
      } finally {
        await database.$disconnect();
      }
      if (oversized) {
        const principals = teams.map(({ id }) => ({ kind: 'team', teamId: id }));
        expect(new TextEncoder().encode(JSON.stringify(principals)).byteLength)
          .toBeLessThan(TARGET_ACTION_APPROVAL_LIMITS_V1.artifactJsonBytes);
        const raw = await session.execute('action.invoke', {
          action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }, input,
        });
        const result = await settleReviewedSessionMcpAction(raw, {
          serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: owner.auth.token, execute,
          async decide() { throw new Error('The oversized audience must not publish an approval'); },
        });
        expect(result).toMatchObject({
          ok: false, errorCode: 'artifact_design_build_audience_too_large', effectAttempted: false,
          error: expect.stringMatching(/Too many separate shares.*Team/),
        });
        expect(await findOpenQuestion()).toBeUndefined();
        expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef })).toMatchObject({ builds: [] });
        return;
      }
      if (!laterTeamId) throw new Error('The later reader Team was not seeded');
      const question = await openQuestion(input);
      const request = await readQuestion(question.artifactId);
      if (!('kind' in request) || request.kind !== 'plugin_target_action') throw new Error('Expected a Design Action approval');
      const prepared = z.object({
        [REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1]: ReviewedArtifactDesignBuildAudienceV1Schema,
      }).parse(request.input)[REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1];
      const reviewedTeams = new Map<string, string>(teams.slice(0, 150).map(({ id, name }) => [id, name]));
      expect(prepared.principals).toHaveLength(150);
      expect(prepared.principals).toEqual(expect.arrayContaining(
        [...reviewedTeams.keys()].map(teamId => ({ kind: 'team', teamId })),
      ));
      expect(request.designBuildReview).toMatchObject({
        readerCount: 20 + 130 * 2,
        readers: prepared.principals.slice(0, 20).map(principal => ({
          kind: 'team', memberCount: 2, name: principal.kind === 'team' ? reviewedTeams.get(principal.teamId) : undefined,
        })),
      });

      const added = await execute('artifact.access.grants.set', {
        artifactId: created.artifactId, principal: { kind: 'team', teamId: laterTeamId }, accessLevel: 'view',
      });
      expect(added.ok).toBe(true);
      const decision = await execute('approval.request.decide', { artifactId: question.artifactId, decision: 'approve' });
      const attempted = await question.finish(decision);
      expect(attempted, attempted.ok ? undefined : `${attempted.errorCode}: ${attempted.error}`).toMatchObject({
        ok: false, errorCode: 'artifact_design_build_audience_widened',
      });
      expect(await readQuestion(question.artifactId)).toMatchObject({
        status: 'failed', execution: { effectAttempted: false },
      });
      expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef })).toMatchObject({ builds: [] });

      const removed = await execute('artifact.access.grants.remove', {
        artifactId: created.artifactId, principal: { kind: 'team', teamId: laterTeamId },
      });
      expect(removed.ok).toBe(true);
      const retry = await openQuestion(input);
      const approval = await execute('approval.request.decide', { artifactId: retry.artifactId, decision: 'approve' });
      expect(await retry.finish(approval)).toMatchObject({ ok: true, result: { number: 1 } });
      expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef })).toMatchObject({ builds: [{ number: 1 }] });
      return;
    }

    await addDesignReaderTeam('Ledger team');
    const question = await openQuestion(input);
    let rejection: Awaited<ReturnType<typeof execute>>;
    try {
      const request = await readQuestion(question.artifactId);
      expect(request).toMatchObject({ qualifiedActionId });
      expect(request).toMatchObject({
        designBuildReview: {
          designTitle: 'Ledger Design', buildNumber: 1, pictureCount: 2, sizeNames: ['Desktop'],
          readers: [{ kind: 'team', name: 'Ledger team', memberCount: 2 }],
        },
      });
      expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
        .toMatchObject({ builds: [] });
    } finally {
      rejection = await execute('approval.request.decide', { artifactId: question.artifactId, decision: 'reject' });
    }
    expect(rejection.ok).toBe(true);
    expect(await question.finish(rejection)).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
    expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
      .toMatchObject({ builds: [] });

    const approvedInput = { ...input, requestId: randomUUID() };
    const keepQuestion = await openQuestion(approvedInput);
    const keep = await execute('approval.request.decide', { artifactId: keepQuestion.artifactId, decision: 'approve' });
    const kept = await keepQuestion.finish(keep);
    expect(kept, JSON.stringify(kept)).toMatchObject({ ok: true, result: { number: 1 } });

    async function settleWithoutQuestion(result: Awaited<ReturnType<typeof session.execute>>) {
      return settleReviewedSessionMcpAction(result, {
        serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: owner.auth.token, execute,
        async decide() { throw new Error('Already covered readers prompted another question'); },
      });
    }

    for (const [requestId, number] of [[approvedInput.requestId, 1], [randomUUID(), 2]] as const) {
      const result = await session.execute('action.invoke', {
        action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave },
        input: { ...input, requestId },
      });
      expect(await settleWithoutQuestion(result)).toMatchObject({ ok: true, result: { number } });
    }
    expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
      .toMatchObject({ builds: [{ number: 2 }, { number: 1 }] });

    await addDesignReaderTeam('Audit team');
    const failedLook = { title: 'Ledger did not open', reason: 'The site did not show that state', viewIds: ['ledger'] };
    const failedLookResult = await session.execute('action.invoke', {
      action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave },
      input: { ...input, requestId: randomUUID(), failedLook, views: [{
        id: 'ledger', frameId: renderTarget.frameId, viewportId: renderTarget.viewportId, modeId: renderTarget.modeId,
        label: 'Desktop', missing: { reference: 'Design did not open', built: 'Site did not open' },
      }] },
    });
    const recordedLook = await settleWithoutQuestion(failedLookResult);
    expect(recordedLook, JSON.stringify(recordedLook)).toMatchObject({ ok: true, result: { number: 2, failedLook } });
    expect(await findOpenQuestion()).toBeUndefined();

    const changedInput = { ...input, requestId: randomUUID() };
    const pending = await openQuestion(changedInput);
    const auditQuestion = await readQuestion(pending.artifactId);
    expect(auditQuestion).toMatchObject({ designBuildReview: { readers: [
      { kind: 'team', name: 'Audit team', memberCount: 2 },
    ] } });
    await addDesignReaderTeam('Review team');

    const decision = await execute('approval.request.decide', { artifactId: pending.artifactId, decision: 'approve' });
    expect(await pending.finish(decision)).toMatchObject({
      ok: false, errorCode: 'artifact_design_build_audience_widened',
    });
    expect(await readQuestion(pending.artifactId)).toMatchObject({
      status: 'failed', execution: { ok: false, effectAttempted: false, error: expect.stringContaining('same requestId') },
    });
    expect(await findOpenQuestion()).toBeUndefined();
    expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
      .toMatchObject({ builds: [{ number: 2 }, { number: 1 }] });
    const retry = await openQuestion(changedInput);
    expect(retry.artifactId).not.toBe(pending.artifactId);
    expect(await readQuestion(retry.artifactId)).toMatchObject({ designBuildReview: { readers: expect.arrayContaining([
      { kind: 'team', name: 'Audit team', memberCount: 2 },
      { kind: 'team', name: 'Review team', memberCount: 2 },
    ]) } });
    const retried = await execute('approval.request.decide', { artifactId: retry.artifactId, decision: 'approve' });
    expect(await retry.finish(retried)).toMatchObject({ ok: true, result: { number: 3 } });

    await addDesignReaderTeam('Workflow readers');
    const workflowId = randomUUID();
    const workflowInput = { ...input, requestId: randomUUID() };
    const workflow = await session.execute('workflow.run.start', {
      runId: workflowId, executionTarget: { kind: 'session' },
      source: { kind: 'inline', definition: { version: 1, blocks: [{
        kind: 'action', id: 'keep-pictures', actionId: qualifiedActionId,
        input: Object.fromEntries(Object.entries(workflowInput).map(([name, value]) => [name, { kind: 'literal', value }])),
      }] } },
    });
    const started = await settleReviewedSessionMcpAction(workflow, {
      serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: owner.auth.token, execute,
      decide: artifactId => execute('approval.request.decide', { artifactId, decision: 'approve' }),
    });
    expect(started).toMatchObject({ ok: true, result: { run: { id: workflowId } } });
    const workflowPlacement = { externalActionTarget: { kind: 'machine' as const, machineId: entered.target.machineId } };
    let workflowQuestions: ReturnType<typeof ApprovalQueueListResultV1Schema.parse>['items'] = [];
    async function readWorkflowQuestionQueue() {
      const queued = await execute('approval.request.list', {
        actionId: 'action.invoke', status: 'open', includeRequests: true,
      });
      if (!queued.ok) throw new Error(`The Workflow question could not be read: ${queued.errorCode}`);
      return ApprovalQueueListResultV1Schema.parse(queued.result).items;
    }
    await waitForApi(async () => {
      workflowQuestions = await readWorkflowQuestionQueue();
      return workflowQuestions.length === 1;
    }, { context: 'the Workflow asks the Session requester', timeoutMs: 30_000, failFast: true });
    const workflowQuestion = workflowQuestions[0];
    if (!workflowQuestion) throw new Error('The Workflow did not ask about its readers');
    const workflowReview = await readQuestion(workflowQuestion.artifactId);
    expect(workflowReview).toMatchObject({ designBuildReview: { readers: [
      { kind: 'team', name: 'Workflow readers', memberCount: 2 },
    ] } });
    expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
      .toMatchObject({ builds: [{ number: 3 }, { number: 2 }, { number: 1 }] });
    await addDesignReaderTeam('Later Workflow readers');
    await execute('approval.request.decide', { artifactId: workflowQuestion.artifactId, decision: 'approve' });
    expect(await readQuestion(workflowQuestion.artifactId)).toMatchObject({
      status: 'failed', execution: { ok: false, errorCode: 'artifact_design_build_audience_widened', effectAttempted: false,
        error: expect.stringContaining('same requestId') },
    });
    const waitForWorkflow = () => execute('workflow.run.wait', {
      runId: workflowId, conditions: ['terminal'], timeoutSeconds: 30,
    }, workflowPlacement);
    await waitForApi(async () => {
      const current = await execute('workflow.run.get', { runId: workflowId }, workflowPlacement);
      if (!current.ok) throw new Error(`The Workflow could not be read: ${current.errorCode}`);
      const { run } = WorkflowRunGetResultV1Schema.parse(current.result);
      if (run.state !== 'interrupted') return false;
      expect(run).toMatchObject({ errorCode: 'artifact_design_build_audience_widened' });
      return true;
    }, { context: 'the Workflow stops on the typed no-effect answer', timeoutMs: 30_000, failFast: true });
    expect(await readWorkflowQuestionQueue()).toHaveLength(0);
    expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
      .toMatchObject({ builds: [{ number: 3 }, { number: 2 }, { number: 1 }] });
    const history = await execute('workflow.run.invocations.list', { runId: workflowId, includeContent: true }, workflowPlacement);
    if (!history.ok) throw new Error(`The Workflow history could not be read: ${history.errorCode}`);
    const invocations = WorkflowInvocationListResultV1Schema.parse(history.result);
    const step = invocations.invocationDetails?.find(item =>
      item.progress.invocationPath.blockId === 'keep-pictures' && item.index.lifecycle === 'failed');
    if (!step) throw new Error(`The failed save is absent from Workflow history: ${JSON.stringify(invocations)}`);
    const detail = await execute('workflow.run.invocations.get', { runId: workflowId, invocationId: step.index.id }, workflowPlacement);
    if (!detail.ok) throw new Error(`The failed save could not be opened: ${detail.errorCode}`);
    const { invocation } = WorkflowInvocationGetResultV1Schema.parse(detail.result);
    expect(invocation.progress.reason).toMatchObject({ code: 'artifact_design_build_audience_widened' });
    const retryPlan = invocation.recoveryAvailability?.retry;
    if (retryPlan?.kind !== 'available') throw new Error(`The failed save could not be retried: ${JSON.stringify(retryPlan)}`);
    const workflowRetry = await execute('workflow.run.invocations.retry', {
      runId: workflowId, expectedRevision: invocations.parentRevision, invocation: { recordId: step.index.id },
      causalInvocationIds: retryPlan.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
    }, workflowPlacement);
    expect(workflowRetry, JSON.stringify(workflowRetry)).toMatchObject({ ok: true, result: { disposition: 'accepted' } });
    await waitForApi(async () => {
      workflowQuestions = await readWorkflowQuestionQueue();
      return workflowQuestions.length === 1;
    }, { context: 'the retried Workflow save asks for its current readers', timeoutMs: 30_000, failFast: true });
    const retryQuestion = workflowQuestions[0];
    if (!retryQuestion) throw new Error('The retried Workflow did not ask about its readers');
    expect(retryQuestion.artifactId).not.toBe(workflowQuestion.artifactId);
    expect(await readQuestion(retryQuestion.artifactId)).toMatchObject({ designBuildReview: { readers: expect.arrayContaining([
      { kind: 'team', name: 'Later Workflow readers', memberCount: 2 },
    ]) } });
    const workflowApproved = await execute('approval.request.decide', { artifactId: retryQuestion.artifactId, decision: 'approve' });
    if (!workflowApproved.ok) throw new Error(`The retried Workflow save failed: ${JSON.stringify(workflowApproved)}`);
    const workflowCompleted = await waitForWorkflow();
    expect(workflowCompleted, JSON.stringify(workflowCompleted))
      .toMatchObject({ ok: true, result: { observation: 'terminal', run: { id: workflowId, state: 'succeeded' } } });
    expect(await designAction(DESIGN_ACTION_IDS.builtList, { designArtifactRef }))
      .toMatchObject({ builds: [{ number: 4 }, { number: 3 }, { number: 2 }, { number: 1 }] });


  });
});
