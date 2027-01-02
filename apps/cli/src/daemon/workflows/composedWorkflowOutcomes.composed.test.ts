import {
  accountId,
  agentTarget,
  authorization,
  configureNativeWorkflowAgent,
  createDirectRunKeyFixture,
  currentness,
  freshSessionCreationTags,
  freshSessionRecords,
  installedNativeWorkflowFixture,
  leafLabel,
  machineId,
  openRowProgress,
  projectDirectory,
  readSessionReadiness,
  retainedConversationDefaults,
  rowFor,
  sealDirectAccepted,
  sessionId,
  sessionInputBoundary,
  sessionReadiness,
  step,
  unexpectedWorkflowDefinitions,
  workflowDaemonProcess,
  writeSessionReadiness,
} from './composedWorkflowHarness.composed.testkit';
import { readWorkflowRunStepSettingsV1, workflowRunUpdateRequestDigestV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { openWorkflowRunRevisionRecordV1, sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import type { WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRevisionSubmissionV1Schema, workflowRunRevisionRecordIdV1, type WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { projectCliAccountCallerContext } from '@/session/actions/createCliActionDeps';
import { WorkflowRunStorageHttpOperationSchema } from '../../../../server/sources/app/workflows/runs/workflowRunStorageHttpOperation';
import { ArtifactAccessRecipientCensusResponseV1Schema, ArtifactCreateHttpResponseV1Schema, ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactJsonCreateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { SessionLookupByTagsRequestV2Schema, SessionLookupByTagsResponseV2Schema, V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import * as fsPromises from 'node:fs/promises';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { randomBytes, randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_START_ACTION_ID_V1, WORKFLOW_RUN_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { WorkflowDefinitionV1Schema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, getActionSpec, ActionIdSchema, WorkflowActionOutputSchemasV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import type { WaitForSessionInputReplyResult } from '@/session/services/sendSessionMessage';
import { readSessionInputRequest, readSessionInputCausalPermissionAuthorityV1, settleSessionInputRequestV2, withSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { WorkflowRunAddressedSummariesResultV1Schema, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { ScmPullRequestSummarySchema } from '@happier-dev/protocol/scm/pullRequests';
import { WORKFLOW_NOT_SET_UP, WORKFLOW_TESTS_FAILED } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { encodeWorkflowRunDefinitionRevisionV1, readWorkflowTestOutcomeV1, WORKFLOW_INVOCATION_LIFECYCLES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { collectWorkflowPullRequestTests } from '@happier-dev/protocol/workflows/workflowPullRequestReportV1';
import { createWorkflowPullRequestPublisher, workflowRunFollowUpActionExecution } from './workflowPullRequestPublisher';
import { buildWorkflowPullRequestAutomationFixture, createWorkflowPullRequestPublicationTestkit } from './workflowPullRequestPublication.testkit';
import { GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { CONFIGURED_ACCOUNT } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubMutation.test-support';
import { buildWorkflowActionContext } from './daemonRuntime';
import { readWorkflowActionPolicyAdmissionContext } from './workflowActionContext';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { type StoredCredentials } from '@/persistence';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption } from './coordinator';
import { createWorkflowInvocationRecoveryObserver } from './daemonRuntime';
import { createWorkflowRunRecoveryReader } from './recovery';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { DurableWorkflowCoordinatorStore } from './production';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { reloadConfiguration } from '@/configuration';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

type ChecksOrigin = 'fork' | 'own repository' | 'unknown' | 'unavailable';

async function pullRequestPublicationFixture(
  filmed?: Readonly<{ film: Uint8Array; pictures?: 'all' | 'failed' | 'none' }>,
  publicationPolicy: NonNullable<WorkflowDefinitionV1['pullRequests']> = { status: true },
  requesterActionsSettings?: ActionsSettingsV1,
  noMatchingTests = false,
) {
  const { createFilmedBrowser, openFilmedPage } = await import('./workflowRunFilm.testkit');
  const directory = await projectDirectory();
  runGit(directory, ['init']);
  const commit = (title: string) => {
    runGit(directory, ['-c', 'user.name=Workflow Test', '-c', 'user.email=workflow@example.test',
      'commit', '--allow-empty', '-m', title]);
    return runGit(directory, ['rev-parse', 'HEAD']);
  };
  const requester = 'qa-requester';
  const noSourceRequester = 'qa-requester-without-source';
  const kit = await createWorkflowPullRequestPublicationTestkit(requester, machineId, accountId);
  onTestFinished(kit.dispose);
  const refs = { red: randomUUID(), unready: randomUUID(), green: randomUUID(), opens: randomUUID() };
  const test = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
    version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks,
  });
  const children = {
    red: test([...(filmed ? [openFilmedPage] : []), step('check')]),
    unready: test([{ kind: 'group', id: 'setup', purpose: 'setup', body: [step('readiness')] }, step('ready')]),
    green: test([...(filmed ? [openFilmedPage] : []), step('green')]),
    opens: test([openFilmedPage]),
  };
  const { BrowserAutomationActionRequestV1Schema } = await import('@happier-dev/protocol/browser/automation/v1');
  const click = {
    v: 1, automationRequestId: 'old-save', browserSessionId: 'ledger', viewId: 'ledger',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: 'qa' },
    actionKind: 'click', timeoutMs: 1000, payload: { locator: { kind: 'css', selector: '#save' } },
  };
  const locatorTest = test([{ kind: 'action', id: 'save', actionId: 'browser.automation.click',
    input: Object.fromEntries(Object.entries(click).map(([field, value]) => [field, { kind: 'literal', value }])),
  }]);
  const definition: WorkflowDefinitionV1 = {
    version: 1, purpose: 'suite', pullRequests: { ...publicationPolicy, ...(filmed?.pictures ? { pictures: filmed.pictures } : {}) }, inputs: [],
    defaults: retainedConversationDefaults(), alwaysAtEnd: [step('cleanup')],
    blocks: Object.entries(refs).filter(([id]) => filmed || id !== 'opens').map(([id, workflowRef]) => ({
      id, kind: 'workflow', workflowRef, input: {}, onFailure: { then: 'continue' },
      ...(noMatchingTests ? { onlyWhen: {
        kind: 'compare' as const, operator: 'eq' as const, left: { kind: 'literal' as const, value: 1 },
        right: { kind: 'literal' as const, value: 2 },
      } } : {}),
    })),
  };
  const definitionId = randomUUID();
  let artifact: ReturnType<typeof ArtifactCreateHttpResponseV1Schema.parse> | undefined;
  let artifactOwner = requester;
  let savedBy = requester;
  const runStores = new Map<string, WorkflowRunStorageTestkit>();
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith(`/v1/artifacts/${definitionId}/access/recipients`)) return { status: 200, data: ArtifactAccessRecipientCensusResponseV1Schema.parse({
      artifactId: definitionId, ownerAccountId: artifactOwner, access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
    }) };
    if (url.endsWith(`/v1/artifacts/${definitionId}`)) return { status: 200, data: ArtifactHttpReadV1Schema.parse(artifact) };
    const response = await readSessionReadiness(url);
    if ('session' in response.data) V2SessionRecordSchema.parse(response.data.session);
    return response;
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, options) => {
    if (url.endsWith(WORKFLOW_RUN_STORAGE_HTTP_PATH)) {
      const operation = WorkflowRunStorageHttpOperationSchema.parse(JSON.parse(JSON.stringify(body)));
      const store = 'runId' in operation && operation.runId ? runStores.get(operation.runId) : undefined;
      if (!store) throw new Error('Unknown Workflow storage request');
      // Axios exposes a generic signal interface, while the in-process fixture uses AbortSignal.
      const signal = options?.signal instanceof AbortSignal ? options.signal : undefined;
      return { status: 200, data: await store.execute(operation, { signal }) };
    }
    if (!url.endsWith('/v1/artifacts')) {
      const response = await writeSessionReadiness(url, SessionLookupByTagsRequestV2Schema.parse(body));
      return { ...response, data: SessionLookupByTagsResponseV2Schema.parse(response.data) };
    }
    const input = ArtifactJsonCreateHttpInputV1Schema.parse(body);
    artifact = ArtifactCreateHttpResponseV1Schema.parse({ ...input, id: definitionId, ownerAccountId: artifactOwner, access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
      ...(savedBy === artifactOwner ? { bodyWrittenBy: savedBy } : {}) });
    return { status: 200, data: artifact };
  });
  const diagnostics: Array<{ runId: string; code: string }> = [];
  let onFinishing: ((publication: Promise<void>) => Promise<void>) | undefined;

  async function run(headSha: string, owner: string, passes: boolean, restart = false, author = owner, triggerAsks = false, fork = false, otherComputer?: 'full' | 'restricted', locatorFailure = false,
    checksOrigin?: ChecksOrigin) {
    const expectedState = noMatchingTests ? 'skipped' : passes ? 'succeeded' : 'failed';
    const token = `header.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: null };
    if (!artifact || artifactOwner !== owner || savedBy !== author) {
      artifactOwner = owner;
      savedBy = author;
      const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
      await store.create({ artifactId: definitionId, header: { kind: 'workflow-definition.v1', definitionId,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Pull request suite' } },
      savedBy: { kind: 'person', accountId: author }, body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) });
    }
    const runId = randomUUID();
    const { cause, triggerId: _triggerId, ...claimInputs } = buildWorkflowPullRequestAutomationFixture({
      runId, headSha, definitionId, accountId: owner, directory, scopeSessionId: sessionId, triggerAsks, fork, checksEvent: checksOrigin !== undefined,
    });
    const { automationId } = claimInputs;
    const storageFixture = createWorkflowRunStorageTestkit({ runId, machineId, accountId: owner, state: 'claimed',
      origin: { kind: 'automation', automationId, cause } });
    runStores.set(runId, storageFixture);
    const storageClient = createWorkflowRunStorageClient({
      token, machineId, serverHttpBaseUrl: 'https://workflow-home.test', createPublisherHeader: async () => null,
    });
    let uploadedFilms = 0;
    const storage = { ...storageFixture, execute: storageClient.execute,
      ...(filmed ? { writeFilm: async (_target: unknown, upload: Readonly<{ file?: unknown }>) => {
        if (upload.file) uploadedFilms++;
        return 'saved' as const;
      } } : {}) };
    // The failure lies about 3.5 s into the six seconds of film.
    const browser = filmed ? await createFilmedBrowser({ bytes: filmed.film, stoppedAtOffsetMs: 3_500 }) : undefined;
    if (browser) onTestFinished(browser.dispose);
    const sessionInput = sessionInputBoundary(passes ? {} : { check: 'failed', readiness: 'failed' }, { validateProtocol: true });
    const machineAdmission = otherComputer ? SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: owner,
      custodianAccountId: accountId, machineId, installationId: 'qa-test-installation', role: 'use', encryptionMode: 'plain' }) : undefined;
    const publisher = createWorkflowPullRequestPublisher({ restricted: otherComputer === 'restricted',
      serverId: 'server-1', webappUrl: 'https://app.example.test', prepare: kit.prepare,
      note: (runId, code) => { diagnostics.push({ runId, code }); },
      buildContext: async publication => projectCliAccountCallerContext({
        ...buildWorkflowActionContext(workflowRunFollowUpActionExecution(publication), {
          serverId: 'server-1', accountId: owner, machineId, installationId: 'qa-test-installation',
        }),
        serverId: 'server-1', serverIdentityId: 'srv_qa-home',
        executionRunTargetMachineId: machineId,
        ...(machineAdmission ? { admittedHostWorkflowRequester: machineAdmission } : {}),
        ...(owner === requester && requesterActionsSettings ? { actionsSettings: requesterActionsSettings } : {}),
      }, readAccountIdFromToken(credentials.token)),
    });
    const repairHandoffs: string[][] = [];
    let notificationSeen = false;
    let published: Promise<void> | undefined;
    const interruption = new AbortController();
    if (restart) kit.provider.observePending(() => interruption.abort(new WorkflowRuntimeInterruption()));
    const readGithubPullRequestForAdmission: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['readGithubPullRequestForAdmission']> =
      vi.fn(async ({ repository, number }) => checksOrigin === 'unavailable' ? null : ScmPullRequestSummarySchema.parse({
        provider: { kind: 'github', name: 'GitHub', baseUrl: repository.deployment, nameWithOwner: repository.repository },
        number, title: 'Pull request under test', url: `${repository.deployment}/${repository.repository}/pull/${number}`,
        baseBranch: 'main', headBranch: 'change', headSha, state: 'open',
        ...(checksOrigin === 'unknown' ? {} : { isCrossRepository: checksOrigin === 'fork' }),
      }));
    const createCoordinate = () => workflowDaemonProcess({ directory, storage, sessionInput, accountId: owner, credentials,
      ...(checksOrigin === undefined ? {} : { readGithubPullRequestForAdmission }),
      machineAdmissionTransport: async () => { throw new Error('Unexpected Machine relay for a retained Session'); },
      ...(browser ? { action: { executor: browser.executor,
        buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
        observeRun: async () => { throw new Error('Opening a page does not start a Run'); },
      } } : {}),
      ...(locatorFailure ? { action: {
        executor: createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          runtimeActionExecute: async ({ input }) => {
            const request = BrowserAutomationActionRequestV1Schema.parse(input);
            return {
              v: 1, automationRequestId: request.automationRequestId, status: 'failed', errorCode: 'selector_not_found', durationMs: 1,
              adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
              navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
            };
          },
        }),
        buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
        observeRun: async () => { throw new Error('The Browser click does not start a Run'); },
      } } : {}),
      readWorkflowDefinition: async ref => {
        if (ref.kind !== 'artifact') return null;
        const id = (Object.keys(refs) as Array<keyof typeof refs>).find(key => refs[key] === ref.artifactId);
        return id ? { sourceKey: ref.artifactId, definition: WorkflowDefinitionV1Schema.parse(id === 'red' && locatorFailure ? locatorTest : children[id]) } : null;
      },
      preparePullRequestPublication: publisher,
      onCommittedTransition: async transition => {
        const { publishPullRequest, locatorRepair } = transition;
        if (locatorFailure && locatorRepair) repairHandoffs.push([...(await locatorRepair.readOccurrences())]);
        if (transition.publicationRecovery) {
          published = publishPullRequest?.();
          return published ? { followUps: published } : undefined;
        }
        await (async () => {
          expect(storage.run(), JSON.stringify(storage.run())).toMatchObject({ state: expectedState });
          expect(sessionInput.enqueue.mock.calls.map(([input]) => leafLabel(input.text))).toEqual(
            noMatchingTests ? ['cleanup'] : locatorFailure ? ['readiness', 'green', 'cleanup']
              : passes ? ['check', 'readiness', 'ready', 'green', 'cleanup'] : ['check', 'readiness', 'green', 'cleanup'],
          );
          expect(kit.provider.statuses.get(headSha)?.state).not.toBe(passes ? 'success' : 'failure');
          notificationSeen = true;
        })();
        published = (async () => {
          if (!publishPullRequest && publicationPolicy.status === false && publicationPolicy.comment === 'off') return;
          if (!publishPullRequest) throw new Error('Expected the committed publication');
          // Model stopping after the terminal commit and notification, before dispatch.
          if (restart) return;
          const publication = publishPullRequest();
          await onFinishing?.(publication);
          await publication;
        })();
        return { followUps: published };
      },
    });
    let coordinate = createCoordinate();
    const claim = { runId, attempt: 0, expectedRevision: storage.run().revision, workflowDefinitionId: definitionId,
      ...claimInputs, accountCurrentness: currentness, automationCause: cause, ...(machineAdmission ? { machineAdmission } : {}),
    };
    const readAccepted = async () => {
      const loaded = await storage.execute({ operation: 'get', runId });
      expect(loaded).toMatchObject({ acceptedEnvelope: expect.any(String) });
      return (loaded as { acceptedEnvelope: string }).acceptedEnvelope;
    };
    const runActions = createWorkflowRunActionOwner({
      storage, resolveAccountId: async () => owner, resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    });
    const readRun = () => runActions.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false },
      context: { surface: 'ui', authority: 'present_user' } });
    if (fork) {
      await expect(coordinate(claim)).resolves.toMatchObject({ state: 'waiting_for_review' });
      expect(kit.provider.statuses.has(headSha)).toBe(false);
      const review = storage.rows().find(row => row.index.lifecycle === 'waiting_for_review')?.index;
      if (!review) throw new Error('Expected the fork admission review');
      await runActions.execute({ actionId: 'workflow.run.invocations.complete_review',
        input: { runId, invocation: { recordId: review.id }, expectedContentRevision: review.contentRevision,
          mode: 'use_result' },
        context: { surface: 'ui', authority: 'present_user' } });
      await expect(coordinate({ ...claim, expectedRevision: storage.run().revision }))
        .resolves.toMatchObject({ state: passes ? 'succeeded' : 'failed' });
    } else if (restart) {
      await expect(coordinate({ ...claim, signal: interruption.signal })).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      kit.provider.observePending(undefined);
      expect(kit.provider.statuses.get(headSha)).toMatchObject({ state: 'pending' });
      expect(storage.run().state).toBe('running');
      expect(repairHandoffs).toEqual([]);
      coordinate = createCoordinate();
      const materializationsBeforeRecovery = kit.provider.stub.materializations.length;
      await expect(coordinate({ ...claim, acceptedEnvelope: await readAccepted(), expectedRevision: storage.run().revision }))
        .resolves.toMatchObject({ state: expectedState });
      await published;
      expect(kit.provider.statuses.get(headSha)).toMatchObject({ state: 'pending' });
      await expect(coordinate({ ...claim, acceptedEnvelope: await readAccepted(), expectedRevision: storage.run().revision }))
        .resolves.toMatchObject({ state: expectedState });
      await published;
      expect(kit.provider.stub.materializations.slice(materializationsBeforeRecovery).map(value => value.account?.accountId))
        .toEqual(expect.arrayContaining([CONFIGURED_ACCOUNT.accountId]));
    } else {
      await expect(coordinate(claim)).resolves.toMatchObject(noMatchingTests
        ? { state: expectedState, reason: 'no_matching_tests' } : { state: expectedState });
    }
    if (checksOrigin !== undefined) expect(readGithubPullRequestForAdmission).toHaveBeenCalledTimes(1);
    expect(notificationSeen).toBe(true);
    await published;
    if (locatorFailure) {
      expect(storage.run()).toMatchObject({ state: 'failed', errorCode: 'workflow_tests_failed' });
      const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(await readAccepted()),
      });
      expect(accepted).toMatchObject({ kind: 'available', content: { origin: {
        actionPolicy: { approvalProfileId: triggerAsks ? 'builtin:external_restricted' : null, approvalProfileSource: 'trigger' },
      } } });
      const missingControl = rowFor(storageFixture, 'save');
      if (!missingControl) throw new Error('Expected the failed Browser click');
      expect(openRowProgress(storageFixture, missingControl)).toMatchObject({ reason: { code: 'selector_not_found' } });
      for (const occurrences of repairHandoffs) expect(occurrences).toEqual([missingControl.id]);
    }
    const readFilms = async () => ({ finished: browser?.finishedFilms(), uploaded: uploadedFilms,
      local: browser ? await fsPromises.readdir(browser.directory) : [] });
    return { runId, readRun, readFilms, repairHandoffs, replay: async () => {
      const result = await coordinate({ ...claim, expectedRevision: storage.run().revision, acceptedEnvelope: await readAccepted() });
      await published;
      return result;
    } };
  }
  return { commit, diagnostics, kit, noSourceRequester, requester, run,
    whenFinishing: (observe: typeof onFinishing) => { onFinishing = observe; } };
}

it('publishes the admitted requester’s QA suite through GitHub and edits its comment on the next commit', async () => {
  const { commit, diagnostics, kit, noSourceRequester, requester, run, whenFinishing } = await pullRequestPublicationFixture();
  expect(requester).not.toBe(accountId);
  const firstHead = commit('Failing test suite');
  kit.provider.setHead(firstHead);
  // GitHub takes the first status only after the suite has finished.
  const slowPending = Promise.withResolvers<void>();
  kit.provider.holdPending(slowPending.promise);
  whenFinishing(async publication => {
    await Promise.race([publication, new Promise(resolve => setTimeout(resolve, 1_000))]);
    slowPending.resolve();
  });
  const first = await run(firstHead, requester, false);
  whenFinishing(undefined);
  await vi.waitFor(() => expect(kit.provider.writes).toHaveLength(3));
  const committed = await first.readRun();
  expect(committed).toHaveProperty('acceptedContext');
  expect(committed).not.toHaveProperty('acceptedContext.pullRequestPublication');
  expect(kit.provider.writes.map(write => write.operation), JSON.stringify({ diagnostics, invocations: kit.invocations,
    asks: kit.asks.length, requests: kit.provider.stub.requests.map(request => request.url),
    materializations: kit.provider.stub.materializations })).toEqual(['status', 'status', 'create']);
  expect(kit.asks).toHaveLength(0);
  expect(kit.provider.statuses.get(firstHead)).toMatchObject({ state: 'failure', target_url: expect.stringContaining(first.runId) });
  expect(kit.provider.comments.get('comment-1')).toMatch(/1 of 3 failed[\s\S]*red.*failed[\s\S]*unready.*couldn’t be set up[\s\S]*1 passed/i);
  await first.replay();
  expect(kit.provider.writes).toHaveLength(3);

  const nextHead = commit('Passing test suite');
  kit.provider.setHead(nextHead);
  await run(nextHead, requester, true, true);
  expect(kit.provider.writes.slice(3).map(write => write.operation)).toEqual(['status', 'status', 'edit']);
  expect(kit.provider.writes.at(-1)).toMatchObject({ id: 'comment-1' });
  expect(kit.provider.statuses.get(nextHead)).toMatchObject({ state: 'success' });
  const moved = await run(commit('Stale event'), requester, true);
  await expect(moved.readRun()).resolves.toMatchObject({ acceptedContext: {
    pullRequestPublication: { phase: 'pending', code: 'head_advanced' },
  } });
  expect(kit.provider.writes).toHaveLength(6);

  const disconnectedHead = commit('No eligible source');
  kit.provider.setHead(disconnectedHead);
  const disconnected = await run(disconnectedHead, noSourceRequester, true);
  expect(kit.provider.writes).toHaveLength(6);
  await expect(disconnected.readRun()).resolves.toMatchObject({ acceptedContext: {
    pullRequestPublication: { phase: 'source', code: 'sourceUnavailable' },
  } });
  expect(kit.invocations.filter(call => call.accountId === noSourceRequester)).toHaveLength(1);
  await disconnected.replay();
  expect(kit.invocations.filter(call => call.accountId === noSourceRequester)).toHaveLength(1);
  expect(kit.invocations.every(call => call.accountId !== accountId)).toBe(true);
  expect(kit.provider.stub.materializations.every(value => value.account?.accountId === CONFIGURED_ACCOUNT.accountId)).toBe(true);

  const reviewHead = commit('Default Action approval policy');
  kit.provider.setHead(reviewHead);
  await run(reviewHead, requester, false, false, 'another-author');
  const { status } = GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1;
  expect(kit.asks.map(ask => ask.qualifiedActionId.split('/actions/')[1])).toEqual([status]);
  const askHead = commit('Trigger configured to ask');
  kit.provider.setHead(askHead);
  await run(askHead, requester, false, false, requester, true);
  expect(kit.asks.map(ask => ask.qualifiedActionId.split('/actions/')[1])).toEqual([status, status]);
  expect(kit.provider.writes).toHaveLength(6);

  expect(kit.asks[1]?.executionOriginV1?.accountId).toBe(requester);
  const decision = await kit.approve(1);
  expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
  expect(kit.provider.statuses.get(askHead)).toMatchObject({ state: 'failure' });
  expect(kit.provider.writes.slice(6)).toMatchObject([{ operation: 'status' }, { operation: 'edit', id: 'comment-1' }]);

  const forkHead = commit('Fork checked after admission');
  kit.provider.setHead(forkHead);
  await run(forkHead, requester, true, false, requester, false, true);
  expect(kit.asks.map(ask => ask.qualifiedActionId.split('/actions/')[1])).toEqual([status, status]);
  expect(kit.provider.statuses.get(forkHead)).toMatchObject({ state: 'success' });
}, 120_000);

it('posts a member’s suite from another person’s computer through the member’s own GitHub connection', async () => {
  const { commit, diagnostics, kit, noSourceRequester, requester, run } = await pullRequestPublicationFixture();
  const refused = { acceptedContext: { pullRequestPublication: { phase: 'source', code: 'pull_request_approval_replay_unavailable' } } };
  const head = commit('Suite on a shared computer');
  kit.provider.setHead(head);
  const red = await run(head, requester, false, false, requester, false, false, 'full');
  expect(kit.provider.writes.map(write => write.operation), JSON.stringify({ diagnostics, invocations: kit.invocations }))
    .toEqual(['status', 'status', 'create']);
  expect(kit.provider.statuses.get(head)).toMatchObject({ state: 'failure', target_url: expect.stringContaining(red.runId) });
  await expect(red.readRun()).resolves.not.toHaveProperty('acceptedContext.pullRequestPublication');

  // The first attempt ends between the settlement and the post; coordinating the settled Run again posts once.
  const restartHead = commit('Restart before the final post');
  kit.provider.setHead(restartHead);
  const restarted = await run(restartHead, requester, true, true, requester, false, false, 'full');
  expect(kit.provider.writes.slice(3)).toMatchObject([{ operation: 'status' }, { operation: 'status' }, { operation: 'edit', id: 'comment-1' }]);
  expect(kit.provider.statuses.get(restartHead)).toMatchObject({ state: 'success' });
  await restarted.replay();
  expect(kit.provider.writes).toHaveLength(6);
  expect(kit.provider.comments.size).toBe(1);

  const disconnectedHead = commit('Member without a GitHub connection');
  kit.provider.setHead(disconnectedHead);
  const disconnected = await run(disconnectedHead, noSourceRequester, true, false, noSourceRequester, false, false, 'full');
  await expect(disconnected.readRun()).resolves.toMatchObject({ acceptedContext: {
    pullRequestPublication: { phase: 'source', code: 'sourceUnavailable' },
  } });

  const askHead = commit('Trigger configured to ask');
  kit.provider.setHead(askHead);
  await expect((await run(askHead, requester, true, false, requester, true, false, 'full')).readRun()).resolves.toMatchObject({ run: { state: 'succeeded' }, ...refused });
  expect(kit.provider.statuses.has(askHead)).toBe(false);

  const invocationsBefore = kit.invocations.length;
  const restrictedHead = commit('Restricted computer');
  kit.provider.setHead(restrictedHead);
  await expect((await run(restrictedHead, requester, true, false, requester, false, false, 'restricted')).readRun()).resolves.toMatchObject({ run: { state: 'succeeded' }, ...refused });
  expect(kit.provider.statuses.has(restrictedHead)).toBe(false);
  expect(kit.invocations).toHaveLength(invocationsBefore);

  expect(kit.asks).toHaveLength(0);
  expect(kit.provider.writes).toHaveLength(6);
  expect(kit.invocations.every(call => call.accountId !== accountId)).toBe(true);
  expect(new Set(kit.provider.stub.materializations.map(value => value.account?.accountId))).toEqual(new Set([CONFIGURED_ACCOUNT.accountId]));
}, 120_000);

it('does not request approval to clear a pending status that the no-match Run never posted', async () => {
  const { commit, kit, requester, run } = await pullRequestPublicationFixture(
    undefined, { status: true, comment: 'off' }, undefined, true);
  const head = commit('No tests match');
  kit.provider.setHead(head);
  await run(head, requester, true, false, requester, true);
  expect(kit.provider.writes).toEqual([]);
  expect(kit.asks).toEqual([]);
}, 120_000);

it.each(['confirmed', 'rejected', 'response lost', 'restarted'] as const)(
  'settles a no-match Run when its pending publication was %s', async pending => {
    const { commit, diagnostics, kit, requester, run } = await pullRequestPublicationFixture(
      undefined, { status: true, comment: 'always' }, undefined, true);
    const head = commit('No tests match');
    kit.provider.setHead(head);
    if (pending === 'rejected') kit.provider.refusePending();
    if (pending === 'response lost') kit.provider.losePendingConfirmation();
    const result = await run(head, requester, true, pending === 'restarted');
    const operations = pending === 'rejected' ? ['create'] : ['status', 'status', 'create'];
    if (pending === 'rejected') {
      await expect(result.readRun()).resolves.toMatchObject({
        acceptedContext: { pullRequestPublication: { phase: 'pending', code: 'github_forbidden' } },
      });
      expect(kit.provider.statuses.has(head)).toBe(false);
    } else {
      expect(kit.provider.statuses.get(head)).toMatchObject({
        state: 'error', target_url: expect.stringContaining(result.runId),
      });
    }
    if (pending === 'response lost') {
      await expect(result.readRun()).resolves.toMatchObject({
        acceptedContext: { pullRequestPublication: { phase: 'pending', code: 'pull_request_publication_uncertain' } },
      });
    }
    expect(kit.provider.writes.map(write => write.operation), JSON.stringify(diagnostics)).toEqual(operations);
    expect(kit.provider.comments.get('comment-1')).toMatch(/no tests matched/i);
    await result.replay();
    expect(kit.provider.writes.map(write => write.operation)).toEqual(operations);
  }, 120_000);

it('posts nothing when the requester turned the GitHub posting Actions off, and keeps the reason on the Run', async () => {
  const { pluginId } = GITHUB_EVENT_SETUP_ACTIONS_V1;
  const off = Object.fromEntries(Object.values(GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1)
    .map(localId => [formatQualifiedPluginActionId({ pluginId, localId }), { disabledSurfaces: ['agent'] }]));
  const { commit, kit, requester, run } = await pullRequestPublicationFixture(
    undefined, { status: true, comment: 'always' }, normalizeActionsSettingsV1({ v: 1, actions: off }));
  const head = commit('Posting Actions off');
  kit.provider.setHead(head);
  await expect((await run(head, requester, true, false, requester, false, false, 'full')).readRun()).resolves.toMatchObject({
    run: { state: 'succeeded' }, acceptedContext: { pullRequestPublication: { phase: 'pending', code: 'plugin_action_unavailable' } },
  });
  expect(kit.asks).toEqual([]);
  expect(kit.provider.writes).toEqual([]);
}, 120_000);

it('has nothing to prepare or to report on a shared computer for a suite that posts nothing', async () => {
  const { commit, diagnostics, kit, requester, run } = await pullRequestPublicationFixture(undefined, { status: false, comment: 'off' });
  for (const access of ['full', 'restricted'] as const) {
    const head = commit(`Posting off with ${access} access`);
    kit.provider.setHead(head);
    const reopened = await (await run(head, requester, true, false, requester, false, false, access)).readRun();
    expect(reopened).toMatchObject({ run: { state: 'succeeded' } });
    expect(reopened).not.toHaveProperty('acceptedContext.pullRequestPublication');
  }
  expect(diagnostics).toEqual([]);
  expect(kit.invocations).toEqual([]);
  expect(kit.provider.writes).toEqual([]);
}, 120_000);

it.each([undefined, 'none', 'failed', 'all'] as const)('shows pictures of a suite on its pull request as far as it allows them (%s)', async pictures => {
  const { createColourFilm, readPictureColour } = await import('./workflowRunFilm.testkit');
  const film = await createColourFilm(join(await projectDirectory(), 'colours.mp4'));
  if (!film) throw new Error('The installed ffmpeg-static payload is unavailable');
  const { commit, diagnostics, kit, requester, run } = await pullRequestPublicationFixture({ film, pictures });
  const head = commit('Failing test suite');
  kit.provider.setHead(head);
  const red = await run(head, requester, false);
  expect(kit.provider.writes.map(write => write.operation)).toEqual(['status', 'status', 'create']);
  expect(kit.provider.comments.get('comment-1')).toMatch(/1 of 4 failed/);
  const shown = pictures === 'failed' ? ['red'] : pictures === 'all' ? ['red', 'green', 'opens'] : [];
  expect(kit.provider.uploads, JSON.stringify(diagnostics)).toHaveLength(shown.length);
  expect([...kit.provider.comments.get('comment-1')!.matchAll(/!\[(\w+)\]/g)].map(match => match[1])).toEqual(shown);
  // Only 'all' finishes a passed test's film, and even then that film stays off the Home.
  await vi.waitFor(async () => expect(await red.readFilms()).toEqual({ finished: pictures === 'all' ? 3 : 1, uploaded: 1, local: [] }));
  if (shown.length > 0) {
    expect(await readPictureColour(kit.provider.uploads[0]!.body!)).toBe('green');
    expect(kit.provider.comments.get('comment-1')).toMatch(/!\[red\]\(<https:\/\/github\.com\/user-attachments\/assets\/picture-1>\)/);
    expect(kit.provider.stub.materializations.every(value => value.account?.accountId === CONFIGURED_ACCOUNT.accountId)).toBe(true);
    const postedComment = kit.provider.comments.get('comment-1');
    await red.replay();
    expect(kit.provider.comments.get('comment-1')).toBe(postedComment);
    expect(kit.provider.uploads).toHaveLength(shown.length);
    // A connection that GitHub takes no pictures from leaves text and link.
    kit.provider.answerUploads(() => ({ status: 404, headers: {}, body: { message: 'Not Found' } }));
    const next = commit('Still failing');
    kit.provider.setHead(next);
    await run(next, requester, false);
    expect(diagnostics.map(({ code }) => code)).toEqual(['github_forbidden']);
    expect(kit.provider.comments.get('comment-1')).not.toContain('![');
    expect(kit.provider.writes.slice(3).map(write => write.operation)).toEqual(['status', 'status', 'edit']);
  }
}, 120_000);

it.each(['approve', 'reject'] as const)('looks for a repair once when the person answers the GitHub question with %s', async decision => {
  const { commit, kit, requester, run } = await pullRequestPublicationFixture();
  const head = commit('Missing control while GitHub waits for an answer');
  kit.provider.setHead(head);
  const red = await run(head, requester, false, false, requester, true, false, undefined, true);
  expect(kit.asks).toHaveLength(1);
  expect(kit.provider.writes).toEqual([]);
  await red.replay();
  await expect(kit.approve(0, decision)).resolves.toMatchObject({ ok: true });
  await red.replay();
  expect(red.repairHandoffs).toHaveLength(1);
  if (decision === 'reject') expect(kit.provider.writes).toEqual([]);
  else expect(kit.provider.statuses.get(head)).toMatchObject({ state: 'failure' });
}, 120_000);

it.each([
  { source: 'own pull request', searches: 1 },
  { source: 'approved fork', needsReview: true, searches: 0 },
  { source: 'checks event for a fork', checksOrigin: 'fork', searches: 0 },
  { source: 'checks event for the same repository', checksOrigin: 'own repository', searches: 1 },
  { source: 'reopened checks Run for a fork', checksOrigin: 'fork', restart: true, searches: 0 },
  { source: 'reopened checks Run for the same repository', checksOrigin: 'own repository', restart: true, searches: 1 },
  { source: 'checks event with unknown origin', checksOrigin: 'unknown', searches: 0 },
  { source: 'checks event with no readable pull request', checksOrigin: 'unavailable', searches: 0 },
] satisfies readonly { source: string; needsReview?: boolean; checksOrigin?: ChecksOrigin; restart?: boolean; searches: number }[])(
  'applies automatic locator repair policy to a $source when the trigger runs by itself',
  async ({ source, searches, needsReview = false, restart = false, checksOrigin }) => {
    const { commit, kit, requester, run } = await pullRequestPublicationFixture();
    const head = commit(`Missing control in ${source}`);
    kit.provider.setHead(head);
    const red = await run(head, requester, false, restart, requester, false, needsReview, undefined, true, checksOrigin);
    expect(kit.asks).toHaveLength(0);
    expect(red.repairHandoffs).toHaveLength(searches);
  },
);

it.each(['replacement verified', 'different control', 'Agent not installed', 'App suite', 'App test', 'App repair off',
  'unbound inline', 'App saved step changed', 'a suite continues after a failed nested suite',
  'a Workflow continues after a failed suite', 'a Workflow stops after a failed suite',
  'the search can\'t start', 'the search can\'t start and one read fails'] as const)(
  'uses the schema-checked repair transport when %s', async scenario => {
  const {
    WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1,
    WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1,
  } = await import('@happier-dev/protocol/actions/actionIds');
  const { openWorkflowProgressStoredEnvelopeV1 } = await import('@happier-dev/protocol');
  const { ExternalActionTargetV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
  const { WorkflowDefinitionGetRequestV1Schema, WorkflowDefinitionUpdateRequestV1Schema, WorkflowRunGetResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
  const { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsBrowser');
  const { createHappierActionIngressExecutor } = await import('@/agent/permissions/happierActionPermission');
  const { enqueueWorkflowSessionInput } = await import('./stepExecution');
  const {
    readWorkflowLocatorRepairSearchStepV1, workflowLocatorRepairSearchRunIdV1, workflowLocatorRepairViewIdV1,
    WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1,
  } = await import('@happier-dev/protocol/workflows/workflowLocatorRepairV1');
  const { BrowserOpenViewCommandV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
  const { BrowserAutomationActionRequestV1Schema } = await import('@happier-dev/protocol/browser/automation/v1');
  const { createBrowserAutomationDaemonService } = await import('@/daemon/browser/automation/service');
  const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
  const directory = await projectDirectory();
  const runId = randomUUID();
  const rootId = randomUUID();
  const testId = randomUUID();
  const searchRunId = workflowLocatorRepairSearchRunIdV1(runId);
  const checksControlIntent = scenario === 'replacement verified' || scenario === 'different control';
  const stepName = scenario === 'different control' ? 'Export invoice CSV' : 'Save filter';
  const sectionName = scenario === 'different control' ? 'Invoice exports' : 'Invoice filters';
  const oldLocator = checksControlIntent
    ? `role=button[name="${stepName}"][context="${sectionName}"]`
    : { kind: 'css', selector: '#save' };
  const locator = { kind: 'css', selector: '#keep' };
  const clickInput = {
    v: 1, automationRequestId: 'save', browserSessionId: sessionId, viewId: 'suite',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'suite-agent' },
    actionKind: 'click', timeoutMs: 1000, payload: { locator: oldLocator },
  };
  const target = { kind: 'externalUrl', targetId: 'test-page', url: 'http://localhost:3000/test' };
  const openInput = { browserSessionId: sessionId, viewId: 'suite', kind: 'openView', commandId: 'open-suite',
    target, platform: 'web', engineOverride: 'managed', profileId: 'saved-sign-in' };
  const test: WorkflowDefinitionV1 = {
    version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [
      { kind: 'action', id: 'open', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1,
        input: Object.fromEntries(Object.entries(openInput).map(([key, value]) => [key, { kind: 'literal', value }])) },
      { kind: 'action', id: 'save', name: stepName, actionId: 'browser.automation.click',
        input: Object.fromEntries(Object.entries(clickInput).map(([key, value]) => [key, { kind: 'literal', value }])) },
    ],
  };
  const suite: WorkflowDefinitionV1 = {
    ...test, purpose: 'suite', defaults: { agentTarget }, blocks: [{ kind: 'workflow', id: 'test', workflowRef: testId, input: {} }],
  };
  const isApp = scenario.startsWith('App') || scenario === 'unbound inline';
  const startedDefinitionId = scenario === 'App test' || scenario === 'App saved step changed' ? testId : rootId;
  // Only a suite looks by itself: the choice to turn that off belongs to suites.
  const nestedSuiteRoot = scenario === 'a suite continues after a failed nested suite';
  const workflowKeepsGoing = scenario === 'a Workflow continues after a failed suite';
  const workflowStops = scenario === 'a Workflow stops after a failed suite';
  const nested = nestedSuiteRoot || workflowKeepsGoing || workflowStops;
  const looksByItself = startedDefinitionId === rootId && scenario !== 'App repair off' && scenario !== 'unbound inline'
    && !workflowKeepsGoing && !workflowStops;
  const nestedSuiteId = randomUUID();
  const root: WorkflowDefinitionV1 = nested ? {
    version: 1, ...(nestedSuiteRoot ? { purpose: 'suite' } : {}), inputs: [], defaults: { agentTarget },
    blocks: [{ kind: 'workflow', id: 'nestedSuite', workflowRef: nestedSuiteId, input: {},
      ...(workflowStops ? {} : { onFailure: { then: 'continue' } }) }],
  } : suite;
  const definitions = new Map(([[rootId, root], [testId, test], [nestedSuiteId, suite]] as const).map(([id, definition]) => [id, {
    definitionId: id, definition, revision: { headerVersion: 1, bodyVersion: 1 },
    metadata: { title: id }, access: 'owner' as const,
  } as const]));
  const readDefinition = (id: string) => {
    const current = definitions.get(id);
    if (!current) throw Object.assign(new Error('definition_not_found'), { code: 'definition_not_found' });
    return current;
  };
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const placement = { kind: 'machine' as const, machineId, project: { machineId, directory } };
  const context = { surface: 'ui' as const, authority: 'present_user' as const,
    callerPermissionMode: 'safe-yolo' as const, externalActionTarget: placement };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: async (operation, options) => {
      const id = operation.operation === 'list' ? operation.request.runId : operation.runId;
      const storage = id ? stores.get(id) : undefined;
      if (!storage) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      return await storage.execute(operation, options);
    } },
    definitions: { get: async input => readDefinition(input.definitionId) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async leaf => scenario === 'Agent not installed'
        && leaf.blockId === WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1
        ? { code: 'target_unavailable', reason: 'agent_not_installed' } : true,
      readWorkflowDefinition: async ref => ref.kind === 'artifact'
        ? { definition: readDefinition(ref.artifactId).definition, sourceKey: ref.artifactId } : null,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const start = async (input: unknown, placementContext = context) => {
    const request = WorkflowRunStartRequestV1Schema.parse(input);
    if (!request.runId) throw new Error('test_expected_run_id');
    stores.set(request.runId, createWorkflowRunStorageTestkit({ runId: request.runId, machineId, origin: { kind: 'direct' } }));
    return await owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: request, context: placementContext });
  };
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true,
      definitions: unexpectedWorkflowDefinitions(), runs: owner }),
    // Simulate the transport to the definition store and the selected Machine.
    executeOrdinaryChildAction: async ({ actionId, input, context }) => {
      const target = ExternalActionTargetV1Schema.parse(context.externalActionTarget);
      if (target.kind !== 'machine') throw new Error('test_expected_machine_target');
      if (actionId === WORKFLOW_RUN_START_ACTION_ID_V1) {
        return { ok: true, result: await start(input, { ...context, externalActionTarget: target }) };
      }
      if (actionId === WORKFLOW_DEFINITION_GET_ACTION_ID_V1) {
        const { definitionId } = WorkflowDefinitionGetRequestV1Schema.parse(input);
        if (!definitionId) throw new Error('test_expected_saved_definition');
        return { ok: true, result: readDefinition(definitionId) };
      }
      if (actionId === WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1) {
        const request = WorkflowDefinitionUpdateRequestV1Schema.parse(input);
        const current = readDefinition(request.definitionId);
        if (request.expectedRevision.bodyVersion !== current.revision.bodyVersion) {
          return { ok: false, error: 'currentness_conflict', errorCode: 'currentness_conflict' };
        }
        const updated = { ...current, definition: WorkflowDefinitionV1Schema.parse(request.definition),
          revision: { ...current.revision, bodyVersion: current.revision.bodyVersion + 1 } };
        definitions.set(request.definitionId, updated);
        return { ok: true, result: updated };
      }
      throw new Error('test_unexpected_child_action');
    },
    runtimeActionExecute: async ({ actionId, input }) => {
      if (actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1) {
        const { commandId } = BrowserOpenViewCommandV1Schema.parse(input);
        return { v: 1, commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
      }
      const request = BrowserAutomationActionRequestV1Schema.parse(input);
      const visible = request.actionKind === 'click' && JSON.stringify(request.payload.locator) === JSON.stringify(locator);
      return {
        v: 1, automationRequestId: request.automationRequestId,
        ...(visible ? { status: 'succeeded' } : { status: 'failed', errorCode: 'selector_not_found' }),
        durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
        navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
      };
    },
  });
  const execute = async (id: string, extra?: Partial<Parameters<typeof workflowDaemonProcess>[0]>) => {
    const storage = stores.get(id)!;
    return await workflowDaemonProcess({ directory, storage, sessionInput: sessionInputBoundary(),
      action: {
        executor, buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
        observeRun: async () => { throw new Error('test_browser_click_started_a_run'); },
      }, ...extra,
    })({ runId: id, attempt: 0, expectedRevision: storage.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()! });
  };

  const saved = readDefinition(startedDefinitionId);
  await start({ runId, source: isApp
    ? { kind: 'inline', ...(scenario === 'unbound inline' ? {} : { sourceArtifactId: startedDefinitionId }),
      definition: { ...saved.definition, defaults: { agentTarget }, automaticLocatorRepair: scenario !== 'App repair off' } }
    : { kind: 'saved', definitionId: startedDefinitionId, revision: saved.revision },
    executionTarget: { kind: 'session' } });
  if (scenario === 'the search can\'t start' || scenario === 'the search can\'t start and one read fails') {
    const store = stores.get(runId)!;
    let failNextRead = false;
    await expect(execute(runId, {
      readLocatorRepairSearchRefusal: () => {
        failNextRead = scenario === 'the search can\'t start and one read fails';
        return 'encryption_material_unavailable';
      },
      storage: { ...store, execute: async (operation, options) => {
        if (failNextRead && operation.operation === 'invocations.list') {
          failNextRead = false;
          throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
        }
        return await store.execute(operation, options);
      } },
    })).resolves.toMatchObject({ state: 'failed', reason: WORKFLOW_TESTS_FAILED });
    expect(failNextRead).toBe(false);
    expect(store.run()).toMatchObject({ state: 'failed', errorCode: 'workflow_tests_failed', workflowCustodyState: 'settled' });
    const ended = await executor.execute('workflow.run.get', { runId }, context);
    expect(ended, JSON.stringify(ended)).toMatchObject({ ok: true });
    const shown = ended.ok ? WorkflowRunGetResultV1Schema.parse(ended.result).acceptedContext : undefined;
    if (scenario === 'the search can\'t start') {
      expect(shown).toMatchObject({ locatorRepairSearch: { code: 'encryption_material_unavailable' } });
    } else expect(shown).not.toHaveProperty('locatorRepairSearch');
    return;
  }
  const automatic: { occurrences?: string[]; started?: Awaited<ReturnType<typeof executor.execute>> } = {};
  await expect(execute(runId, { onCommittedTransition: async transition => {
    automatic.occurrences = await transition.locatorRepair?.readOccurrences();
    if (nested && automatic.occurrences?.length) {
      automatic.started = await executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, {
        runId, occurrences: automatic.occurrences,
      }, { ...context, actionRequestId: searchRunId, refuseOnApprovalRequired: true });
    }
  } })).resolves.toMatchObject(workflowKeepsGoing
    ? { state: 'succeeded' }
    : { state: 'failed', reason: WORKFLOW_TESTS_FAILED });
  const failure = stores.get(runId)?.rows().find(({ index, contentEnvelope }) => {
    if (index.lifecycle !== 'failed') return false;
    const progress = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
      v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
      parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt,
    }, envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope) });
    if (progress.kind !== 'available') throw new Error('Workflow progress unavailable');
    if (progress.content.invocationPath.blockId !== 'save') return false;
    expect(progress.content.reason?.code).toBe('selector_not_found');
    if (nested) expect(progress.content.invocationPath.scope).toMatchObject([
      { kind: 'workflow', blockId: 'nestedSuite' }, { kind: 'workflow', blockId: 'test' },
    ]);
    return true;
  });
  if (!failure) throw new Error('test_missing_failed_browser_step');
  if (nested) {
    expect(stores.get(runId)?.run()).toMatchObject({
      state: workflowKeepsGoing ? 'succeeded' : 'failed', workflowCustodyState: 'settled',
    });
    expect(automatic.occurrences).toEqual(nestedSuiteRoot ? [failure.index.id] : undefined);
    expect(stores.has(searchRunId)).toBe(nestedSuiteRoot);
  }
  if (scenario === 'App saved step changed') {
    const current = readDefinition(testId);
    const click = test.blocks[1]!;
    if (click.kind !== 'action') throw new Error('test_expected_click');
    definitions.set(testId, { ...current, definition: { ...test, blocks: [test.blocks[0]!, { ...click, input: {
      ...click.input, payload: { kind: 'literal', value: { locator: { kind: 'css', selector: '#another-save' } } },
    } }] }, revision: { ...current.revision, bodyVersion: current.revision.bodyVersion + 1 } });
  }
  const started = nestedSuiteRoot ? automatic.started : await executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, {
    runId, occurrences: [failure.index.id],
  }, { ...context, actionRequestId: searchRunId });
  if (scenario === 'unbound inline' || scenario === 'App saved step changed') {
    expect(started).toMatchObject({ ok: false,
      errorCode: scenario === 'unbound inline' ? 'source_unavailable' : 'currentness_conflict' });
    expect(automatic.occurrences).toBeUndefined();
    return;
  }
  if (scenario === 'Agent not installed') {
    expect(started, JSON.stringify(started)).toMatchObject({
      ok: false, errorCode: 'target_unavailable', details: { reason: 'agent_not_installed' },
    });
    expect(stores.get(searchRunId)?.acceptedEnvelope()).toBeNull();
    expect(stores.get(runId)?.run()).toMatchObject({ state: 'failed', errorCode: 'workflow_tests_failed' });
    return;
  }
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { run: { id: searchRunId } } });
  expect(automatic.occurrences).toEqual(looksByItself ? [failure.index.id] : undefined);

  await expect(executor.execute('workflow.run.list', { runId: searchRunId }, context))
    .resolves.toMatchObject({ ok: true, result: { runs: [{ id: searchRunId }] } });
  const searchStore = stores.get(searchRunId)!;
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: searchRunId },
    envelope: parseWorkflowStoredContentEnvelopeV1(searchStore.acceptedEnvelope()!),
  });
  if (opened.kind !== 'available') throw new Error('test_missing_search_snapshot');
  const search = readWorkflowLocatorRepairSearchStepV1(opened.content.authoredDefinition);
  if (!search) throw new Error('test_missing_search_step');
  if (nested) {
    expect(search.marker).toMatchObject({
      runId, occurrences: [failure.index.id],
      targets: [{ occurrence: failure.index.id, definitionRef: testId, leafId: 'save', oldLocator }],
    });
    return;
  }
  let searchSessionId = 'copied-search-session';
  let spawningRunId: string = randomUUID();
  sessionReadiness.start = raw => {
    const request = SpawnDaemonSessionRequestSchema.parse(raw);
    if (request.sessionCreationTag) freshSessionCreationTags.set(request.sessionCreationTag, searchSessionId);
    freshSessionRecords.set(searchSessionId, createSessionRecordFixture({
      id: searchSessionId, active: true, encryptionMode: 'plain', machineId,
      origin: { kind: 'run_step', runId: spawningRunId }, workDepth: 1,
      metadata: JSON.stringify({ ...buildCommittedLaunchMetadata({ options: request, directory, accountSettings: {} }),
        machineId, runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }),
    }));
    return { type: 'success', sessionId: searchSessionId, sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
    } };
  };
  const browser = createBrowserAutomationDaemonService({ adapter: {
    adapterKind: 'chromiumSidecar', getNavigationGeneration: () => 1,
    execute: async () => ({ status: 'succeeded', fidelity: 'cdp', trustedInput: true,
      resultSummary: { check: { met: true, expected: '1', observed: '1' } } }),
  } });
  onTestFinished(() => browser.dispose());
  // Anybody can write this step into a shared Workflow. Only the search the host started may use the Browser unasked.
  let copiedStepInput: { prompt: string; grant: unknown } | undefined;
  await start({ runId: spawningRunId, source: { kind: 'inline', definition: opened.content.authoredDefinition },
    inputs: opened.content.inputs, executionTarget: { kind: 'session' } });
  await execute(spawningRunId, {
    sessionInput: { ...sessionInputBoundary({}, { sessionId: searchSessionId }), enqueue: enqueueWorkflowSessionInput },
    machineAdmissionTransport: async raw => {
      const { content } = SessionPendingEnqueueByMachineRequestV1Schema.parse(raw);
      if (content.t !== 'plain') throw new Error('Expected plain Session input');
      const record = content.v as { meta: unknown; content: { text: string } };
      const admission = readSessionInputRequest(record.meta);
      copiedStepInput = { prompt: record.content.text, grant: admission?.v === 2 ? admission.reviewVerification : 'unread' };
      return { status: 'rejected', code: 'session_input_invalid' };
    },
  });
  expect(copiedStepInput?.prompt).toContain('Investigate the failed Browser locators');
  expect(copiedStepInput?.grant).toBeUndefined();
  expect(copiedStepInput?.prompt).not.toContain(`: ${BROWSER_VIEW_OPEN_ACTION_ID_V1} {`);
  stores.delete(spawningRunId);
  searchSessionId = 'repair-browser-session';
  spawningRunId = searchRunId;

  const outcomes: Record<string, Extract<WaitForSessionInputReplyResult, { ok: true }>['result']> = {};
  const answers: unknown[] = [];
  let searchPrompt = '';
  let transportFailure: unknown;
  const searchExecution = await execute(searchRunId, {
    sessionInput: { ...sessionInputBoundary(outcomes, { sessionId: searchSessionId }), enqueue: enqueueWorkflowSessionInput },
    machineAdmissionTransport: async raw => {
      try {
        const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(raw);
        expect(request.sessionId).toBe(searchSessionId);
        if (request.content.t !== 'plain') throw new Error('Expected plain Session input');
        const record = request.content.v;
        if (!record || typeof record !== 'object' || !('meta' in record) || !('content' in record)) {
          throw new Error('Expected the produced Session input');
        }
        const content = record.content;
        if (!content || typeof content !== 'object' || !('text' in content) || typeof content.text !== 'string') {
          throw new Error('Expected the repair prompt on the Session input');
        }
        const prompt = content.text;
        searchPrompt = prompt;
        const readBrowserCall = (actionId: string): unknown => {
          const start = `: ${actionId} {`;
          const call = prompt.split('\n').find(line => line.includes(start));
          if (!call) throw new Error(`Missing ${actionId} from the repair prompt`);
          return JSON.parse(call.slice(call.indexOf(start) + start.length - 1).replaceAll('<this Session ID>', searchSessionId));
        };
        const inputAdmission = readSessionInputRequest(record.meta);
        if (inputAdmission?.v !== 2) throw new Error('Expected protected Workflow input');
        const receipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const settled = settleSessionInputRequestV2({
          request: inputAdmission, inputAdmissionReceipt: receipt, currentSessionPermissionCeiling: 'default',
        });
        const causalPermissionAuthority = readSessionInputCausalPermissionAuthorityV1(
          withSessionInputAuthority(null, settled), 'stored', receipt,
        );
        const ingress = createHappierActionIngressExecutor({
          callerSession: { sessionId: searchSessionId, serverId: 'server-1' },
          readPermission: () => ({ mode: 'default', witness: { causalPermissionAuthority } }),
          executor: { execute: async (actionId, input) => {
            expect(getActionSpec(actionId).inputSchema.safeParse(input).success).toBe(true);
            if (actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1) {
              const { commandId } = BrowserOpenViewCommandV1Schema.parse(input);
              return { ok: true, result: { v: 1, commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] } };
            }
            if (actionId !== BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 && actionId !== 'browser.automation.click'
              && actionId !== 'browser.automation.snapshot') throw new Error(`Unexpected Browser Action: ${actionId}`);
            const result = await browser.execute(BrowserAutomationActionRequestV1Schema.parse(input),
              { callerSessionId: searchSessionId }, actionId);
            return { ok: true, result };
          } },
        });
        for (const [ordinal, occurrence] of search.marker.occurrences.entries()) {
          const view = { browserSessionId: searchSessionId, viewId: workflowLocatorRepairViewIdV1(ordinal) };
          expect(causalPermissionAuthority).toMatchObject({ admittedPermissionCeiling: 'read-only', reviewVerification: {
            verify: true, tryIt: {
              browserSessionId: searchSessionId, viewIds: [view.viewId], profileIdsByView: { [view.viewId]: 'saved-sign-in' },
            },
          } });
          expect(causalPermissionAuthority?.reviewVerification).not.toHaveProperty('reviewId');
          const open = BrowserOpenViewCommandV1Schema.parse(readBrowserCall(BROWSER_VIEW_OPEN_ACTION_ID_V1));
          expect(open).toMatchObject({ ...view, target, profileId: 'saved-sign-in' });
          expect(await ingress.execute(BROWSER_VIEW_OPEN_ACTION_ID_V1, open)).toMatchObject({ ok: true });
          const snapshot = BrowserAutomationActionRequestV1Schema.parse(readBrowserCall('browser.automation.snapshot'));
          const automation = { ...snapshot, navigationGeneration: 1 };
          expect(await ingress.execute('browser.automation.snapshot', { ...automation, automationRequestId: 'snapshot' }))
            .toMatchObject({ ok: true, result: { status: 'succeeded' } });
          expect(await ingress.execute('browser.automation.click', { ...automation, automationRequestId: 'replay-click',
            actionKind: 'click', payload: { locator: oldLocator } })).toMatchObject({ ok: true, result: { status: 'succeeded' } });
          // Stand in for the Agent at the Session boundary. The Browser fixture has
          // only one candidate, and its effect is to save the invoice filter.
          const evidenceLine = prompt.split('\n').find(line => line.startsWith('[{"occurrence":'));
          const [evidence] = JSON.parse(evidenceLine ?? '[]');
          const requiresSameEffect = /same purpose and effect/i.test(prompt);
          if (requiresSameEffect && evidence?.oldControl?.name === 'Export invoice CSV') {
            answers.push({ occurrence, noRepair: 'Keep filter saves a filter. It does not export a CSV.' });
            continue;
          }
          const requestId = `check-${ordinal}`;
          const suggestedCheck = BrowserAutomationActionRequestV1Schema.parse(readBrowserCall(BROWSER_AUTOMATION_CHECK_ACTION_ID_V1));
          expect(suggestedCheck.payload).toMatchObject({ expect: { kind: 'count', value: 1 } });
          const check = { ...suggestedCheck, navigationGeneration: 1, automationRequestId: requestId,
            payload: { ...suggestedCheck.payload, locator } };
          expect(await ingress.execute(BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, { ...check, viewId: 'another-view' }))
            .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
          expect(await ingress.execute(BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, check))
            .toMatchObject({ ok: true, result: { status: 'succeeded' } });
          answers.push({ occurrence, locator, reason: requiresSameEffect
            ? 'Keep filter is in Invoice filters and saves the filter, as Save filter did.'
            : 'count 1', requestId });
        }
        outcomes[request.localId] = { kind: 'final_text', text: JSON.stringify({ repairs: answers }) };
        return { status: 'accepted', localId: request.localId };
      } catch (error) {
        transportFailure = error;
        return { status: 'rejected', code: 'session_input_invalid' };
      }
    },
    readTryItView: async view => ({ recordings: [], actions: browser.readReviewActions(view) }),
  });
  if (transportFailure) throw transportFailure;
  expect(searchExecution).toMatchObject({ state: 'succeeded' });

  const searchRow = rowFor(searchStore, WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1);
  if (!searchRow) throw new Error('Missing repair search result');
  if (scenario === 'different control') {
    expect(openRowProgress(searchStore, searchRow).result).toMatchObject({
      repairs: [{ kind: 'no_repair', occurrence: failure.index.id, reason: 'no_replacement',
        explanation: 'Keep filter saves a filter. It does not export a CSV.' }],
    });
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1,
      { runId: searchRunId, occurrences: [failure.index.id] }, context)).resolves.toMatchObject({ ok: false });
    expect(readDefinition(testId).definition).toEqual(test);
    expect(stores.size).toBe(2);
  } else {
    expect(openRowProgress(searchStore, searchRow).result).toMatchObject({
      repairs: [{ kind: 'verified', locator, ...(checksControlIntent ? {
        reason: 'Keep filter is in Invoice filters and saves the filter, as Save filter did.',
      } : {}) }],
    });
  }
  if (checksControlIntent) {
    const evidence = searchPrompt.split('\n').find(line => line.startsWith('[{"occurrence":'));
    expect(JSON.parse(evidence ?? '[]')).toMatchObject([{
      occurrence: failure.index.id, oldLocator, oldControl: { role: 'button', name: stepName, context: sectionName },
      failedStep: { name: stepName, actionId: 'browser.automation.click' }, test,
    }]);
  }
  if (scenario === 'different control') return;

  const accepted = await executor.execute(WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1,
    { runId: searchRunId, occurrences: [failure.index.id] }, context);
  expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { writes: [{ definitionRef: testId, outcome: { kind: 'updated' } }],
    rerun: { admission: 'created' } } });
  const repaired = readDefinition(testId).definition;
  expect(repaired).toEqual({ ...test, blocks: test.blocks.map(block => block.kind === 'action' && block.id === 'save' ? {
    ...block, input: { ...block.input, payload: { kind: 'literal', value: { locator } } },
  } : block) });
  expect(readDefinition(rootId).definition).toEqual(suite);
  const rerun = [...stores.keys()].find(id => id !== runId && id !== searchRunId);
  expect(rerun).toBeDefined();
  await expect(execute(rerun!)).resolves.toMatchObject({ state: 'succeeded' });
  expect(stores.get(runId)?.run()).toMatchObject({ state: 'failed', errorCode: 'workflow_tests_failed' });
});

describe('W1 wrapped suite recovery', () => {
  it.each(['uninterrupted', 'reclaimed'] as const)(
    'settles a failed setup in one loop row and runs the next row (%s)', async mode => {
      const directory = await projectDirectory();
      const runId = randomUUID();
      const workflowRef = randomUUID();
      const defaults = retainedConversationDefaults();
      const child: WorkflowDefinitionV1 = {
        version: 1, purpose: 'test', inputs: [], defaults, blocks: [step('check-row')],
      };
      const definition: WorkflowDefinitionV1 = {
        version: 1, purpose: 'suite', inputs: [], defaults, blocks: [{
          kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
          body: [{
            kind: 'group', id: 'row-wrapper', body: [
              { kind: 'group', id: 'row-setup', purpose: 'setup', body: [step('prepare-row')] },
              { kind: 'workflow', id: 'row-test', workflowRef, input: {}, onFailure: { then: 'continue' } },
            ],
            always: [step('clean-row')],
          }],
        }],
      };
      const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory,
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === workflowRef
          ? { sourceKey: workflowRef, definition: child } : null,
      });
      const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
        state: 'claimed', acceptedEnvelope });
      const claim = { runId, attempt: 1, expectedRevision: storage.run().revision,
        accountCurrentness: currentness, acceptedEnvelope };
      const firstInput = sessionInputBoundary();
      firstInput.observe.mockResolvedValueOnce({ ok: true, sessionId, localId: 'prepare-row',
        result: { kind: 'failed', message: 'First row is unavailable' } });
      const replacementInput = sessionInputBoundary();
      if (mode === 'reclaimed') {
        const interruption = new AbortController();
        const lostProcessStorage: Pick<WorkflowRunStorageTestkit, 'execute'> = {
          execute: async (operation, options) => {
            interruption.signal.throwIfAborted();
            const response = await storage.execute(operation, options);
            if (operation.operation === 'invocations.fact' && operation.lifecycle === 'failed'
              && operation.invocationId === rowFor(storage, 'row-setup')?.id) {
              // Home has the terminal setup fact. Close this process before it can persist the test's row.
              interruption.abort(new WorkflowRuntimeInterruption());
            }
            return response;
          },
        };
        await expect(workflowDaemonProcess({ directory, storage: lostProcessStorage, sessionInput: firstInput })({
          ...claim, signal: interruption.signal, storageSignal: interruption.signal,
        })).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        const setup = rowFor(storage, 'row-setup')!;
        expect(setup.lifecycle).toBe('failed');
        expect(openRowProgress(storage, setup).reason?.code).toBe('workflow_not_set_up');
        expect(rowFor(storage, 'row-test')).toBeUndefined();
        expect(firstInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['prepare-row']);
        await storage.execute({ operation: 'transition', runId, expectedRevision: storage.run().revision,
          state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
      }
      const result = await workflowDaemonProcess({ directory, storage,
        sessionInput: mode === 'reclaimed' ? replacementInput : firstInput })({
        ...claim, attempt: mode === 'reclaimed' ? claim.attempt + 1 : claim.attempt, expectedRevision: storage.run().revision,
      });
      expect.soft(result).toMatchObject({ state: 'failed', reason: 'workflow_not_set_up' });
      expect.soft([...firstInput.enqueue.mock.calls, ...replacementInput.enqueue.mock.calls].map(([request]) => leafLabel(request.text)))
        .toEqual(['prepare-row', 'clean-row', 'prepare-row', 'check-row', 'clean-row']);
      const owner = createWorkflowRunActionOwner({
        resolveAccountId: async () => accountId, storage, definitions: { get: vi.fn() },
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
      });
      await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] },
        context: { surface: 'rpc', authority: 'account_automation' } }))
        .resolves.toMatchObject({ runSummaries: [{ outcome: 'not_set_up', memberResults: [
          { blockId: 'row-test', row: [{ blockId: 'matrix', index: 0 }], outcome: 'not_set_up', errorCode: 'workflow_not_set_up' },
          { blockId: 'row-test', row: [{ blockId: 'matrix', index: 1 }], outcome: 'passed' },
        ] }] });
    },
  );
});

describe('W1 wrapped suite outcomes', () => {
  it.each([
    {
      scenario: 'middle setup failure',
      outcomes: { 'before-second': 'failed' },
      expectedMembers: [['first', 'passed'], ['second', 'not_set_up'], ['third', 'passed']],
      expectedRun: { state: 'failed', reason: WORKFLOW_NOT_SET_UP },
      expectedCalls: ['before-first', 'test-first', 'after-first', 'before-second', 'after-second',
        'before-third', 'test-third', 'after-third'],
    },
    {
      scenario: 'middle setup failure and a later test failure',
      outcomes: { 'before-second': 'failed', 'test-fourth': 'failed' },
      expectedMembers: [['first', 'passed'], ['second', 'not_set_up'], ['third', 'passed'], ['fourth', 'failed']],
      expectedRun: { state: 'failed', reason: WORKFLOW_TESTS_FAILED },
      expectedCalls: ['before-first', 'test-first', 'after-first', 'before-second', 'after-second',
        'before-third', 'test-third', 'after-third', 'before-fourth', 'test-fourth', 'after-fourth'],
    },
    {
      scenario: 'first cleanup failure',
      outcomes: { 'after-first': 'failed' },
      expectedMembers: [['first', 'passed'], ['second', 'passed'], ['third', 'passed']],
      expectedRun: { state: 'succeeded', completedWithFailures: true },
      expectedCalls: ['before-first', 'test-first', 'after-first', 'before-second', 'test-second', 'after-second',
        'before-third', 'test-third', 'after-third'],
    },
    {
      scenario: 'suite-level setup failure',
      outcomes: { 'before-suite': 'failed' },
      expectedMembers: [['first', 'not_run'], ['second', 'not_run'], ['third', 'not_run']],
      expectedRun: { state: 'failed', reason: WORKFLOW_NOT_SET_UP },
      expectedCalls: ['before-suite'],
    },
  ] as const)('settles and reopens a suite with $scenario', async ({
    outcomes, expectedMembers, expectedRun, expectedCalls,
  }) => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const retryRunId = randomUUID();
    const definitionId = randomUUID();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const rootSetupFailed = 'before-suite' in outcomes;
    const children = new Map<string, WorkflowDefinitionV1>();
    const wrappers: WorkflowDefinitionV1['blocks'] = expectedMembers.map(([id]) => {
      const workflowRef = randomUUID();
      children.set(workflowRef, {
        version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks: [step(`test-${id}`)],
      });
      return {
        kind: 'group', id: `wrap-${id}`,
        body: [
          { kind: 'group', id: `setup-${id}`, purpose: 'setup', body: [step(`before-${id}`)] },
          { kind: 'workflow', id, workflowRef, input: {}, onFailure: { then: 'continue' } },
        ],
        always: [step(`after-${id}`)],
      };
    });
    const definition: WorkflowDefinitionV1 = {
      version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(),
      blocks: rootSetupFailed
        ? [{ kind: 'group', id: 'suite-setup', purpose: 'setup', body: [step('before-suite')] }, ...wrappers]
        : wrappers,
    };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const retry = createWorkflowRunStorageTestkit({ runId: retryRunId, machineId, origin: { kind: 'direct' } });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: { execute: async (operation, options) =>
        await (operation.runId === retryRunId ? retry : storage).execute(operation, options) },
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Wrapped suite' } }) },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async ref => {
          if (ref.kind !== 'artifact') return null;
          const child = children.get(ref.artifactId);
          return child ? { sourceKey: ref.artifactId, definitionId: ref.artifactId, revision, definition: child } : null;
        },
      } }),
      admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({
        ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
      }) }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    const source = { kind: 'saved', definitionId, revision } as const;
    await owner.execute({
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: WorkflowRunStartRequestV1Schema.parse({ runId, source }), context,
    });
    const sessionInput = sessionInputBoundary(outcomes);
    const run = (store: WorkflowRunStorageTestkit, boundary: ReturnType<typeof sessionInputBoundary>) =>
      workflowDaemonProcess({ directory, storage: store, sessionInput: boundary })({
        runId: store.run().id, attempt: 0, expectedRevision: store.run().revision, accountCurrentness: currentness,
        acceptedEnvelope: store.acceptedEnvelope()!,
      });
    const result = await run(storage, sessionInput);
    expect.soft(result).toMatchObject(expectedRun);
    expect.soft(storage.run()).toMatchObject({
      state: expectedRun.state, ...('reason' in expectedRun ? { errorCode: expectedRun.reason } : {}),
    });
    expect.soft(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(expectedCalls);

    const opened = storage.rows().map(({ index }) => ({ index, progress: openRowProgress(storage, index) }));
    const byBlock = (blockId: string) => opened.find(({ progress }) => progress.invocationPath.blockId === blockId);
    if (rootSetupFailed) {
      expect.soft(opened.filter(({ progress }) => progress.blockKind === 'workflow')).toEqual([]);
    }
    if ('before-second' in outcomes) {
      expect.soft(byBlock('before-second')?.progress.reason?.code).toBe('session_input_failed');
      expect.soft(byBlock('setup-second')?.progress.reason?.code).toBe(WORKFLOW_NOT_SET_UP);
      expect.soft(byBlock('second')).toMatchObject({
        index: { lifecycle: 'failed' }, progress: { reason: { code: WORKFLOW_NOT_SET_UP } },
      });
    }
    if ('after-first' in outcomes) {
      expect.soft(byBlock('after-first')).toMatchObject({
        index: { lifecycle: 'failed' }, progress: { reason: { code: 'session_input_failed' } },
      });
    }

    const listed = listWorkflowSuiteTestsV1(definition);
    expect.soft(listed.map(({ id }) => id)).toEqual(expectedMembers.map(([id]) => id));
    expect.soft(listed.map(({ id }) => [
      id,
      readWorkflowTestOutcomeV1(opened.filter(({ progress }) =>
        progress.blockKind === 'workflow' && progress.invocationPath.blockId === id)),
    ])).toEqual(expectedMembers);

    const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(storage.checkpointEnvelope()!),
    });
    if (checkpoint.kind !== 'available') throw new Error(checkpoint.kind);
    const retained = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, machineId, parentAttempt: 0, revision: storage.run().revision, storage,
      rootRecordId: checkpoint.content.rootRecordId, checkpoint: checkpoint.content,
      encryption: { witness: currentness, runCrypto: { mode: 'plain' } },
    });
    const records = await retained.listByLifecycle({ runId, lifecycles: WORKFLOW_INVOCATION_LIFECYCLES_V1 });
    expect.soft(collectWorkflowPullRequestTests(records, definition).map(({ testId, attempts }) =>
      [testId, readWorkflowTestOutcomeV1(attempts)])).toEqual(rootSetupFailed ? [] : expectedMembers);

    const summary = WorkflowRunAddressedSummariesResultV1Schema.parse(await owner.execute({
      actionId: WORKFLOW_RUN_SUMMARY_ACTION_ID_V1, input: { runIds: [runId] },
      context: { surface: 'rpc', authority: 'account_automation' },
    })).runSummaries[0];
    const memberResults = summary?.memberResults ?? null;
    expect.soft(memberResults?.map(({ blockId, outcome }) => [blockId, outcome])).toEqual(expectedMembers);
    const invocations = opened.map(({ index }) => index);
    const { projectWorkflowInvocationStructure } = await import('../../../../../apps/ui/sources/components/workflows/run/workflowInvocationStructure');
    const { projectWorkflowSuiteTests } = await import('../../../../../apps/ui/sources/components/workflows/run/workflowSuiteResult');
    const projected = projectWorkflowSuiteTests({
      definition, settled: true, memberResults, invocations,
      structure: projectWorkflowInvocationStructure({
        definition, invocations, progressByInvocationId: new Map(opened.map(({ index, progress }) => [index.id, progress])),
      }),
    });
    expect.soft(projected.map(({ blockId, status }) => [blockId, status])).toEqual(expectedMembers);
    if ('before-second' in outcomes) {
      expect.soft(projected.find(({ blockId }) => blockId === 'second')).toMatchObject({
        status: 'not_set_up', invocationId: byBlock('second')?.index.id ?? expect.any(String),
      });
    }
    if ('before-second' in outcomes && !('test-fourth' in outcomes)) {
      await expect(owner.execute({
        actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
        input: WorkflowRunStartRequestV1Schema.parse({ runId: retryRunId, source, testSelection: { kind: 'failed_in_run', runId } }),
        context,
      })).resolves.toMatchObject({ admission: 'created', testSelection: { tests: [{ blockId: 'second', scope: [] }] } });
      const retryInput = sessionInputBoundary();
      await expect(run(retry, retryInput)).resolves.toMatchObject({ state: 'succeeded' });
      expect(retryInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
        .toEqual(['before-second', 'test-second', 'after-second']);
    }
  });
});

it.each([
  { mode: 'edited replay', initialRevision: 'v1' },
  { mode: 'seeded Test Step', initialRevision: 'v1' },
  { mode: 'seeded Test Step without a Goal', initialRevision: null },
] as const)('uses the judged Goal revision in $mode', async ({ mode, initialRevision }) => {
  const directory = await projectDirectory();
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo', defaultSessionId: sessionId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const setGoalRevision = (revision: string | null) => {
    freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', machineId,
      metadata: JSON.stringify({ machineId, path: directory, claudeSessionId: 'native-session',
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
        ...(revision === null ? {} : { sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 10, primaryItemId: 'goal',
          items: [{ id: 'goal', kind: 'goal', origin: 'happier', status: 'active', title: 'Ship', revision, updatedAt: 10, createdAt: 1 }] } }),
      }),
    }));
  };
  const revisionReference = { kind: 'session_context_field', field: 'goal.revision',
    producer: { blockId: 'judge', scope: { kind: 'current' } } } as const;
  const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
  const label = 'Goal revision';
  const token = formatInlineReferenceTokenV1({ label, ref });
  const message = initialRevision === null ? {
    kind: 'text' as const,
    document: { text: `Judged revision: ${token}`, references: [{ kind: MENTION_KIND_V1.workflowInput, label, ref, token }] },
    input: [revisionReference],
  } : revisionReference;
  const makeDefinition = (title: string): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [
      step('judge', { input: [{ kind: 'session_context', recentTurns: 0 }] }),
      { kind: 'action', id: 'notify', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, input: {
        title: { kind: 'literal', value: title },
        message,
      } },
    ],
  });
  const originalDefinition = makeDefinition('Original notice');
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition: originalDefinition, metadata: { title: 'Goal revision' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
    definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const run = async (definition: WorkflowDefinitionV1, prior?: WorkflowRunStorageTestkit, reclaim?: boolean) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct', originSessionId: sessionId } });
    stores.set(runId, storage);
    const attempt = prior ? rowFor(prior, 'notify')! : undefined;
    if (attempt) expect(attempt.lifecycle).toBe('completed');
    const fromOccurrencePath = prior && attempt ? openRowProgress(prior, attempt).invocationPath : undefined;
    const selected = prior && attempt && fromOccurrencePath ? mode === 'edited replay'
      ? { replay: { intent: 'from_occurrence', runId: prior.run().id, sourceAttemptId: attempt.id, fromOccurrencePath } }
      : { testStep: { fromOccurrencePath, seed: { seededFromRunId: prior.run().id, sourceAttemptId: attempt.id } } }
      : undefined;
    const source = { kind: 'inline' as const, sourceArtifactId, definition, ...selected };
    await expect(actions({ actionId: 'workflow.run.start', input: { runId, source }, context }))
      .resolves.toMatchObject({ admission: 'created' });
    const sessionInput = sessionInputBoundary();
    const delivered: Array<{ title?: string; message: string }> = [];
    const coordinate = (transport: Pick<WorkflowRunStorageTestkit, 'execute'>) => workflowDaemonProcess({
      storage: transport, sessionInput, directory, action: {
        executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), notificationsNotifyMe: async ({ title, message }) => {
          delivered.push({ title, message });
          return { attemptedChannels: 1, deliveredChannels: 1 };
          },
        }),
        buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
        observeRun: async () => { throw new Error('A notification does not launch a Run'); },
      }
    })({ runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: storage.acceptedEnvelope()! });
    if (reclaim) {
      const disconnected = new Error('initialize receipt lost during daemon exit');
      await expect(coordinate({ execute: async (operation, options) => {
        const response = await storage.execute(operation, options);
        if (operation.operation === 'initialize') throw disconnected;
        return response;
      } })).rejects.toThrow(disconnected.message);
      expect(storage.run().state).toBe('running');
      expect(rowFor(storage, 'notify')).toBeUndefined();
    }
    const result = await coordinate(storage);
    return { storage, result, delivered, prompts: sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)) };
  };

  const expectedMessage = initialRevision ?? 'Judged revision: null';
  setGoalRevision(initialRevision);
  const original = await run(originalDefinition);
  expect(original.result).toMatchObject({ state: 'succeeded' });
  expect(original.prompts).toEqual(['judge']);
  expect(original.delivered).toEqual([{ title: 'Original notice', message: expectedMessage }]);

  setGoalRevision('v2');
  const edited = await run(makeDefinition('Edited notice'), original.storage, mode === 'edited replay');
  expect(edited.result, JSON.stringify(edited.result)).toMatchObject({ state: 'succeeded' });
  expect(edited.prompts).toEqual([]);
  expect(edited.delivered).toEqual([{ title: 'Edited notice', message: expectedMessage }]);
  if (mode === 'edited replay') {
    const replayed = await run(makeDefinition('Second edit'), edited.storage);
    expect(replayed.result).toMatchObject({ state: 'succeeded' });
    expect(replayed.prompts).toEqual([]);
    expect(replayed.delivered).toEqual([{ title: 'Second edit', message: 'v1' }]);
  }
});

it.each(['counted loop', 'for each', 'parallel', 'branch', 'saved workflow'] as const)(
  'retries a failed Code leaf inside a %s and continues the Run',
  async shape => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const body: WorkflowDefinitionV1['blocks'] = [
      { kind: 'code', id: 'check-file', input: [], code: `
        const { existsSync } = await import('node:fs');
        if (!existsSync('ready')) throw new Error('Create the ready file before retrying');
        return { ready: true };
      ` },
      step('remaining-body'),
    ];
    const childRef = randomUUID();
    const definitionFor = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
      version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks,
    });
    const container: WorkflowDefinitionV1['blocks'][number] = shape === 'counted loop'
      ? { kind: 'loop', id: 'container', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body }
      : shape === 'for each'
        ? { kind: 'loop', id: 'container', repetition: { kind: 'items', items: { kind: 'literal', value: ['first'] },
          execution: 'sequential', failurePolicy: 'fail_stop' }, body }
        : shape === 'parallel'
          ? { kind: 'parallel', id: 'container', failurePolicy: 'fail_stop', branches: [{ id: 'checks', blocks: body }] }
          : shape === 'branch'
            ? { kind: 'if', id: 'container', when: { kind: 'compare', operator: 'eq',
              left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } }, then: body, otherwise: [] }
            : { kind: 'workflow', id: 'container', workflowRef: childRef, input: {} };
    const acceptedEnvelope = await sealDirectAccepted({
      runId, directory, definition: definitionFor([step('before'), container, step('following')]),
      readWorkflowDefinition: async () => ({ sourceKey: childRef, definition: definitionFor(body) }),
    });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary();
    const action = { executor: createActionExecutor(createUnavailableActionTransportDeps()),
      buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
        ...buildWorkflowActionContext(execution), bypassApprovals: true, serverId: 'server-1', runtimeAccountId: accountId,
      }),
      observeRun: async () => { throw new Error('Code must not start a detached Run'); },
    };
    const coordinate = (attempt: number) => workflowDaemonProcess({ directory, storage, sessionInput, action })({
      runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage,
      definitions: unexpectedWorkflowDefinitions(),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
        runId, machineId, progress, credentials: { token: 'token', encryption: null },
        getRun: async () => { throw new Error('Code has no detached Run'); },
      }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;

    const first = await coordinate(0);
    const failed = rowFor(storage, 'check-file')!;
    expect(failed).toMatchObject({ attempt: '0', lifecycle: 'failed' });
    expect(openRowProgress(storage, failed).reason).toMatchObject({
      code: 'code_step_failed', message: 'Create the ready file before retrying',
    });
    expect(first).toMatchObject({ state: 'interrupted', reason: 'code_step_failed' });

    const inspected = await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: failed.id }, context,
    });
    const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(inspected).invocation.recoveryAvailability?.retry;
    expect(retry).toMatchObject({ kind: 'available', causalInvocationIds: expect.arrayContaining([failed.id]) });
    if (retry?.kind !== 'available') throw new Error('Missing Retry for the settled Code failure');

    await writeFile(join(directory, 'ready'), '');
    await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
      runId, expectedRevision: storage.run().revision, invocation: { recordId: failed.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
    } })).resolves.toMatchObject({ disposition: 'accepted', invocation: { attempt: '1' } });
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
      expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    await expect(coordinate(1)).resolves.toMatchObject({ state: 'succeeded' });
    expect(storage.run().state).toBe('succeeded');
    const retried = storage.rows().find(({ index }) => index.attempt === '1' &&
      openRowProgress(storage, index).previousAttemptRecordId === failed.id)?.index;
    expect(retried?.lifecycle).toBe('completed');
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['before', 'remaining-body', 'following']);
  },
);



type SavedEditRace = 'held-answer' | 'late-commit' | 'review' | 'interrupted' | 'answered-503' | 'aborted';

async function runSavedEditRace(mode: SavedEditRace) {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const first = step('first', mode === 'review' ? { pauseForReview: true } : {});
  const definitionAt = (nextText: string, afterTailText = 'after-tail'): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [
      first,
      step('next', { document: { text: nextText, references: [], attachments: [] } }),
      step('tail'),
      step('after-tail', { document: { text: afterTailText, references: [], attachments: [] } }),
    ],
  });
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition: definitionAt('old-settings') });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const firstEntered = Promise.withResolvers<void>();
  const tailEntered = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const releaseTail = Promise.withResolvers<void>();
  const editCommitted = Promise.withResolvers<void>();
  const editAnswer = Promise.withResolvers<void>();
  const boundaryReached = Promise.withResolvers<void>();
  const lifetime = new AbortController();
  const sessionInput = sessionInputBoundary(mode === 'interrupted' ? { first: 'failed' } : {}, { onObserve: async id => {
    if (id === 'first') {
      if (mode !== 'held-answer') firstEntered.resolve();
      await releaseFirst.promise;
    }
    if (id === 'tail') { tailEntered.resolve(); await releaseTail.promise; }
  } });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  type Operation = Parameters<typeof storage.execute>[0];
  let pendingTransition: Operation | undefined;
  let editAttempts = 0;
  let firstFactReleased = false;
  let lateCommit: Promise<unknown> | undefined;
  const refusal = mode === 'answered-503'
    ? Object.assign(new Error('Home answered 503'), { response: { status: 503 } })
    : new Error('Connection closed without an HTTP answer');
  const coordinatorStorage = {
    execute: async (...args: Parameters<typeof storage.execute>) => {
      const [operation] = args;
      if (operation.operation === 'transition' && operation.revisionRecord !== undefined) {
        editAttempts += 1;
        if (editAttempts === 1) {
          if (mode === 'late-commit') {
            pendingTransition = operation;
            throw refusal;
          }
          if (mode === 'answered-503' || mode === 'aborted') {
            if (mode === 'aborted') lifetime.abort();
            throw refusal;
          }
          const result = await storage.execute(...args);
          editCommitted.resolve();
          await editAnswer.promise;
          return result;
        }
      }
      if (lateCommit && operation.operation === 'run-revisions.read') await lateCommit;
      const isFirstFact = operation.operation === 'invocations.fact'
        && operation.invocationId === rowFor(storage, 'first')?.id;
      if (mode === 'held-answer' && !firstFactReleased && isFirstFact && operation.lifecycle === 'running') {
        firstEntered.resolve();
        await releaseFirst.promise;
        firstFactReleased = true;
      }
      const result = await storage.execute(...args);
      if (pendingTransition && operation.operation === 'get' && operation.projection === undefined) {
        const transition = pendingTransition;
        pendingTransition = undefined;
        // The reply captured the old revision. Commit on the next turn, after
        // the coordinator consumes that stale reply.
        lateCommit = new Promise<void>(resolve => setImmediate(resolve)).then(() => storage.execute(transition));
        void lateCommit.catch(() => undefined);
      }
      if (isFirstFact && operation.lifecycle === 'completed') boundaryReached.resolve();
      if (operation.operation === 'get' && (
        mode === 'review' && operation.projection === 'revision' && rowFor(storage, 'first')?.lifecycle === 'waiting_for_review'
        || mode === 'interrupted' && operation.projection === 'control' && rowFor(storage, 'first')?.lifecycle === 'failed'
      )) {
        // Let the coordinator consume the control/hold answer and reach the
        // checkpoint write while the edit answer is still held.
        setImmediate(() => boundaryReached.resolve());
      }
      return result;
    },
  };
  const claim = { runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope };
  const running = workflowDaemonProcess({ directory, storage: coordinatorStorage, sessionInput })({
    ...claim, signal: lifetime.signal, registerRunRevisionSubmission: submit => { submitRevision = submit; },
  });
  const finished = running.then(() => undefined, () => undefined);
  const reach = async (promise: Promise<void>) => {
    await Promise.race([promise, running.then(result => { throw new Error(`Run ended early as ${result.state}`); })]);
  };
  const readCheckpoint = () => openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(storage.checkpointEnvelope()!),
  });
  const submit = async (requestId: string, expectedRevision: number, definition: WorkflowDefinitionV1, blockId: string) => {
    if (!submitRevision) throw new Error('Missing coordinator endpoint');
    const block = definition.blocks.find(candidate => candidate.id === blockId);
    const settings = block && readWorkflowRunStepSettingsV1(block);
    if (!settings) throw new Error('Missing edited step settings');
    const recordId = workflowRunRevisionRecordIdV1(runId, accountId, requestId);
    const revision = expectedRevision + 1;
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
      mode: 'plain', randomBytes,
      binding: { v: 1, purpose: 'run_revision', accountId, runId, recordId, revision },
      revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision, definition }), settings: [settings], materializedLeaves: [] },
    }));
    return submitRevision({ runId, editedAtMs: 42, editorAccountId: accountId, requestId,
      revisionRecord: { id: recordId, revision, contentEnvelope } });
  };

  try {
    await reach(firstEntered.promise);
    const firstEdit = submit('first-edit', 0, definitionAt('new-settings'), 'next');
    if (mode === 'answered-503' || mode === 'aborted') {
      await expect(firstEdit).rejects.toBe(refusal);
      expect(editAttempts).toBe(1);
      return;
    }
    if (mode === 'late-commit') {
      await expect(firstEdit).resolves.toEqual({ kind: 'accepted', revision: 1 });
      releaseFirst.resolve();
    } else {
      await Promise.race([editCommitted.promise, firstEdit.then(result => {
        throw new Error(`Edit returned ${result.kind} before Home committed the transition`);
      })]);
      releaseFirst.resolve();
      if (mode === 'held-answer') await reach(boundaryReached.promise);
      else await Promise.race([boundaryReached.promise, finished]);
      editAnswer.resolve();
      await expect(firstEdit).resolves.toEqual({ kind: 'accepted', revision: 1 });
    }
    const expectedCheckpoint = { kind: 'available', content: { definitionRevision: encodeWorkflowRunDefinitionRevisionV1(1) } };
    if (mode === 'review' || mode === 'interrupted') {
      const expectedState = mode === 'review' ? 'waiting_for_review' : 'interrupted';
      await expect(running).resolves.toMatchObject({ state: expectedState });
      expect(storage.run().state).toBe(expectedState);
      expect.soft(readCheckpoint()).toMatchObject(expectedCheckpoint);

      const owner = createWorkflowRunActionOwner({
        resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(),
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        // The Session boundary delivered a terminal reply and can accept a new turn.
        observeRecovery: async ({ progress }) => progress.execution?.kind === 'session'
          && progress.execution.localInputId === 'first'
          ? { activity: 'not_active', canReattach: true, canContinueConversation: true }
          : { activity: 'unknown', canReattach: false, canContinueConversation: false },
      });
      const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
      const row = rowFor(storage, 'first')!;
      if (mode === 'review') {
        await expect(owner.execute({ actionId: 'workflow.run.invocations.complete_review', context, input: {
          runId, invocation: { recordId: row.id }, expectedContentRevision: row.contentRevision, mode: 'use_result', value: 'Accepted',
        } })).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' } });
      } else {
        const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.get', input: { runId, invocationId: row.id }, context,
        }));
        const retry = details.invocation.recoveryAvailability?.retry;
        if (retry?.kind !== 'available') throw new Error('The interrupted step must be retryable');
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
          runId, expectedRevision: storage.run().revision, invocation: { recordId: row.id },
          causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
        } })).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' } });
        vi.mocked(axios.get).mockImplementation(async url => {
          if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
            return { status: 200, data: { pending: [] } };
          }
          return readSessionReadiness(url);
        });
        vi.mocked(axios.post).mockImplementation(async (url, body) => {
          if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending/first/withdraw`) {
            return { status: 200, data: { outcome: 'already_delivered' } };
          }
          return writeSessionReadiness(url, body);
        });
      }
      await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
        expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
      const resumedInput = sessionInputBoundary();
      await expect(workflowDaemonProcess({ directory, storage, sessionInput: resumedInput })({
        ...claim, attempt: 1, expectedRevision: storage.run().revision,
      })).resolves.toMatchObject({ state: 'succeeded' });
      expect(resumedInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toContain('new-settings');
      return;
    }
    await reach(tailEntered.promise);
    expect.soft(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['first', 'new-settings', 'tail']);
    expect.soft(readCheckpoint()).toMatchObject(expectedCheckpoint);
    await expect(submit('second-edit', 1, definitionAt('new-settings', 'newer-settings'), 'after-tail'))
      .resolves.toEqual({ kind: 'accepted', revision: 2 });
    releaseTail.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['first', 'new-settings', 'tail', 'newer-settings']);
  } finally {
    editAnswer.resolve();
    try {
      await lateCommit;
    } finally {
      releaseFirst.resolve();
      releaseTail.resolve();
      await finished;
    }
  }
}

it('keeps a saved edit when its committed transition answer is delayed', async () => {
  await runSavedEditRace('held-answer');
});

it('keeps a saved edit when its transition commits after the stale re-read', async () => {
  await runSavedEditRace('late-commit');
});

it('retains the saved edit when parking for review before the edit answer arrives', async () => {
  await runSavedEditRace('review');
});

it('retains the saved edit when ending interrupted before the edit answer arrives', async () => {
  await runSavedEditRace('interrupted');
});

it('stops the saved edit after one answered 503', async () => {
  await runSavedEditRace('answered-503');
});

it('stops the saved edit when transport fails and the claim has been aborted', async () => {
  await runSavedEditRace('aborted');
});

it.each(['second-pass', 'handover', 'late-post'] as const)('uses every accepted edit of an end step while the Run is being stopped (%s)', async mode => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const definitionAt = (text: string): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')],
    alwaysAtEnd: [step('clean-a'), step('clean-b', { document: { text, references: [], attachments: [] } })],
  });
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition: definitionAt('old-settings') });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: true });
  const held = Promise.withResolvers<void>();
  const cleanEntered = Promise.withResolvers<void>();
  const releaseClean = Promise.withResolvers<void>();
  const editSent = Promise.withResolvers<void>();
  const releaseEdit = Promise.withResolvers<void>();
  const stop = new AbortController();
  onTestFinished(() => { releaseClean.resolve(); releaseEdit.resolve(); stop.abort(); });
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    if (id === 'clean-a') { cleanEntered.resolve(); await releaseClean.promise; }
  } });
  const ordinaryReply = sessionInput.observe.getMockImplementation()!;
  sessionInput.observe.mockImplementation(async request => {
    if (request.localId !== 'work') return await ordinaryReply(request);
    if (!request.signal) return { ok: true, sessionId, localId: request.localId, result: { kind: 'cancelled', message: 'stopped' } };
    await request.onInputMaterialized?.(Date.now());
    held.resolve();
    const { signal } = request;
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    return { ok: false, code: 'cancelled' };
  });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  let cancelled = false;
  let editHeld = false;
  let edit: Promise<unknown> | undefined;
  const submit = () => {
    const definition = definitionAt('new-settings');
    const settings = readWorkflowRunStepSettingsV1(definition.alwaysAtEnd![1]!)!;
    const recordId = workflowRunRevisionRecordIdV1(runId, accountId, 'edit');
    return submitRevision!({ runId, editedAtMs: 42, editorAccountId: accountId, requestId: 'edit', revisionRecord: { id: recordId, revision: 1,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
        mode: 'plain', randomBytes, binding: { v: 1, purpose: 'run_revision', accountId, runId, recordId, revision: 1 },
        revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition }), settings: [settings], materializedLeaves: [] },
      })) } }).catch((error: unknown) => ({ kind: 'threw', message: String(error) }));
  };
  const storage = { execute: async (...args: Parameters<typeof kit.execute>) => {
    const [operation] = args;
    if (mode === 'late-post' && operation.operation === 'transition' && operation.revisionRecord !== undefined && !editHeld) {
      editHeld = true; editSent.resolve(); await releaseEdit.promise;
    }
    const result = await kit.execute(...args);
    if (cancelled && mode === 'handover' && !edit && operation.operation === 'get' && operation.projection === undefined) {
      edit = submit();
    }
    // Let the edit through only after the stopped pass has read the Run once more.
    if (cancelled && operation.operation === 'get') setImmediate(() => releaseEdit.resolve());
    return result;
  } };
  const running = workflowDaemonProcess({ storage, sessionInput, directory })({ runId, attempt: 0, expectedRevision: 0,
    accountCurrentness: currentness, acceptedEnvelope, signal: stop.signal,
    registerRunRevisionSubmission: next => { submitRevision = next; } });
  await Promise.race([held.promise, running]);
  if (mode === 'late-post') { edit = submit(); await editSent.promise; }
  await kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision });
  cancelled = true;
  stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
  await Promise.race([cleanEntered.promise, running]);
  if (mode === 'second-pass') edit = submit();
  const answer = await edit;
  releaseClean.resolve();
  const result = await running.catch((error: unknown) => ({ state: 'threw', message: String(error) }));
  const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(kit.checkpointEnvelope()!) });
  expect(result).toMatchObject({ state: 'cancelled' });
  const used = mode !== 'handover';
  expect(answer).toEqual(used ? { kind: 'accepted', revision: 1 } : { kind: 'coordinator_unavailable' });
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
    .toEqual(['work', 'clean-a', used ? 'new-settings' : 'old-settings']);
  expect(checkpoint.kind === 'available' ? Number(checkpoint.content.definitionRevision ?? 0) : checkpoint.kind).toBe(used ? 1 : 0);
});

type AuthoredFixtureTurn = { text: string } | { code: string; message: string } | { cancelled: true };

async function authoredNativeWorkflowFixture(
  respond: (prompt: string, localId: string) => AuthoredFixtureTurn | Promise<AuthoredFixtureTurn>,
  localIds = ['default'],
) {
  const native = await installedNativeWorkflowFixture();
  const pluginId = 'acme.authored-workflow-example';
  const starts: Array<{ label: string; runId: string; localId: string }> = [];
  const runtime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime = { sessions: {
    open: createFixtureConversationOpener((request, context) => {
      let listener: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunConversationEventV1) => void) | undefined;
      return {
        async send({ input, inputIds, delivery }) {
          const { turnId } = delivery;
          const localId = context.contribution.id;
          starts.push({ label: leafLabel(input.text), runId: request.runId, localId });
          listener?.({ kind: 'input-accepted', inputIds, delivery });
          listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
          const answer = await respond(input.text, localId);
          if ('code' in answer) {
            listener?.({ kind: 'turn-failed', turnId, diagnostic: { ...answer, severity: 'error',
              details: { failureCause: { code: answer.code, phase: 'turn', failureReason: 'unknown',
                providerErrorMessage: answer.message } } },
            });
          } else if ('cancelled' in answer) {
            listener?.({ kind: 'turn-cancelled', turnId, cause: 'user' });
          } else {
            listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text: answer.text });
            listener?.({ kind: 'turn-complete', turnId });
          }
          return { status: 'admitted' };
        },
        async cancel({ turnId, reason }) {
          listener?.({ kind: 'turn-cancelled', turnId, cause: reason });
          return { status: 'requested', turnId };
        },
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        async dispose() {},
      };
    }),
  } };
  const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    agents: Object.fromEntries(localIds.map(localId => [localId, {
      declaration: { title: localId, runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny',
          executionRunContext: { versions: [1] } } } },
      factory: async () => runtime,
      sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
    }])) });
  const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
  const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
  const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
  const baseline = readCurrentContributionRegistry();
  const admitted = await createAuthoredAdmittedPluginRuntimeFixture({
    happyHomeDir: native.directory, controller: pluginReloadController,
    runtimeOptions: { scopedActionRuntime: { credentials: native.credentials, actionsSettingsProvider: createActionSettingsProvider() } },
    plugins: [{ manifest: plugin.manifest, files: {
      'agent.mjs': 'let create; export function configure(callback) { create = callback; } export function createRuntime() { return create(); }',
      'daemon.mjs': `import * as leaf from './agent.mjs';
        export function configure(callback) { leaf.configure(callback); return { activate }; }
        export function activate(api) {
          for (const id of ${JSON.stringify(localIds)}) api.agents.register(id, leaf.createRuntime, {
            sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } });
        }`,
    }, instantiateCommittedModule(module) {
      return configureNativeWorkflowAgent(module, runtime);
    } }],
  });
  onTestFinished(async () => {
    await admitted.dispose();
    await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry: await resolveExecutablePluginRuntimeRegistry({ contributes: baseline, pluginIds: [] }),
      changedPluginIds: [pluginId], runningSessionDisposition: 'retainRunningSessions',
    });
    vi.unstubAllEnvs();
    reloadConfiguration();
  });
  const getRun = (runId: string) => native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
    { runId, includeStructured: true }, { rpcContext: native.rpcContext });
  return { ...native, pluginId, starts, getRun, defaultLocalId: localIds[0]! };
}

function authoredNativeWorkflowRun(native: Awaited<ReturnType<typeof authoredNativeWorkflowFixture>>) {
  const { directory, machineId, accountId, credentials } = native;
  const runId = randomUUID();
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId,
    origin: { kind: 'direct', originSessionId: sessionId } });
  const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
  const owner = createWorkflowRunActionOwner({
    resolveAgentStartContext: async () => ({ caller, baseline: { machineId, directory, configuration: {
      agentTarget: { kind: 'agent', identity: { pluginId: native.pluginId, localId: native.defaultLocalId } },
      permissionMode: 'default',
    } }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'safe-yolo' }),
    resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(),
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
      runId, progress, machineId, credentials, getRun: ({ runId }) => native.getRun(runId),
    }),
  });
  const actions = createWorkflowActionExecutor({
    isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner,
  });
  const person = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
  const start = async (definition: WorkflowDefinitionV1, fromPerson = false) => {
    await expect(actions({
      actionId: 'workflow.run.start',
      input: { runId, source: { kind: 'inline', definition }, inputs: {} },
      context: { ...(fromPerson ? person : { surface: 'agent', authority: 'account_automation',
        callerPermissionMode: 'safe-yolo', actionCaller: caller, defaultSessionId: sessionId,
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 }),
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
    })).resolves.toMatchObject({ admission: 'created', run: { id: runId, sourceArtifactId: null } });
  };
  const coordinate = async (attempt = 0, overrides: Partial<Parameters<typeof workflowDaemonProcess>[0]> = {}) => {
    const acceptedEnvelope = storage.acceptedEnvelope();
    if (!acceptedEnvelope) throw new Error('Missing Action-admitted Workflow');
    if (attempt > 0 && storage.run().state === 'queued') {
      await storage.execute({ operation: 'transition', runId, parentAttempt: attempt,
        expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    }
    return await workflowDaemonProcess({
      directory, machineId, accountId, credentials, storage,
      detachedRun: { actionExecutor: native.executor,
        buildActionContext: () => ({ surface: 'agent', authority: 'account_automation',
          authenticatedLocalRootCustody: native.localRootCustody }) },
      ...overrides,
    })({ runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope });
  };
  return { runId, start, coordinate, storage, actions, person };
}

const authoredResultOf = (blockId: string) => ({
  kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path: [],
});

it('CARTS retries the failed trial, holds the remaining carts for review, then combines their real turns', async () => {
  const cartIds = Array.from({ length: 24 }, (_, i) => `cart-${i + 1}`);
  const native = await authoredNativeWorkflowFixture(prompt => {
    const label = leafLabel(prompt);
    if (label === 'cart-2') return { code: 'cart_fixture_failed', message: 'Replacement axle missing' };
    if (label === 'corrected-cart-2') return { text: 'fixed cart-2' };
    if (label === 'combined') {
      const expected = cartIds.map(id => `fixed ${id}`);
      for (const answer of expected) expect(prompt).toContain(answer);
      return { text: expected.join(', ') };
    }
    return { text: `fixed ${label}` };
  });
  const run = authoredNativeWorkflowRun(native);
  const defaults = { permissionMode: 'default' as const, agentTarget: {
    kind: 'agent' as const, identity: { pluginId: native.pluginId, localId: 'default' },
  } };
  const detached = { executionTarget: { kind: 'detached_run' as const }, conversation: { kind: 'fresh' as const } };
  const labels = () => native.starts.map(start => start.label);
  await run.start({ version: 1, inputs: [], defaults, blocks: [
    ...cartIds.map((id, index) => step(id, { execution: detached,
      ...(index === 1 ? { pauseForReview: true } : {}),
      ...(index > 1 ? { input: [authoredResultOf('cart-1'), authoredResultOf('cart-2')] } : {}),
    })),
    step('combined', { execution: detached, input: cartIds.map(authoredResultOf) }),
  ], finalOutput: authoredResultOf('combined') });

  await expect(run.coordinate()).resolves.toMatchObject({ state: 'interrupted' });
  expect(labels()).toEqual(['cart-1', 'cart-2']);
  const failed = rowFor(run.storage, 'cart-2')!;
  expect(failed.lifecycle).toBe('failed');
  expect(openRowProgress(run.storage, failed).reason).toMatchObject({ code: 'cart_fixture_failed' });

  const other = authoredNativeWorkflowRun(native);
  await other.start({ version: 1, inputs: [], defaults, blocks: [step('inventory', { execution: detached })] });
  await expect(other.coordinate()).resolves.toMatchObject({ state: 'succeeded' });
  expect(labels()).toEqual(['cart-1', 'cart-2', 'inventory']);

  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.actions({
    actionId: 'workflow.run.invocations.get', context: run.person, input: { runId: run.runId, invocationId: failed.id },
  }));
  const retry = details.invocation.recoveryAvailability?.retry;
  if (retry?.kind !== 'available') throw new Error(`Trial retry unavailable: ${JSON.stringify(retry)}`);
  const replacement = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await run.actions({
    actionId: 'workflow.run.invocations.retry', context: run.person, input: {
      runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: failed.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'replacement',
        value: { document: { text: 'corrected-cart-2', references: [], attachments: [] }, input: [] } },
    },
  }));
  await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'waiting_for_review' });
  expect(labels()).toEqual(['cart-1', 'cart-2', 'inventory', 'corrected-cart-2']);
  const held = run.storage.rowById(replacement.invocation.id)!.index;
  expect(held.lifecycle).toBe('waiting_for_review');
  await run.actions({ actionId: 'workflow.run.invocations.complete_review', context: run.person, input: {
    runId: run.runId, invocation: { recordId: held.id }, expectedContentRevision: held.contentRevision,
    mode: 'use_result', value: 'fixed cart-2',
  } });
  await expect(run.coordinate(2)).resolves.toMatchObject({
    state: 'succeeded', finalOutput: cartIds.map(id => `fixed ${id}`).join(', '),
  });
  expect(labels()).toEqual(['cart-1', 'cart-2', 'inventory', 'corrected-cart-2', ...cartIds.slice(2), 'combined']);
  expect(run.storage.run().sourceArtifactId).toBeNull();
  expect(vi.mocked(axios.request).mock.calls.filter(([request]) =>
    /\/v1\/tasks(?:[/?]|$)/u.test(request.url ?? '')
  )).toEqual([]);
});

it.each([
  { scenario: 'partial', count: 12 },
  { scenario: 'failed', count: 2 },
  { scenario: 'cancelled', count: 2 },
  { scenario: 'restarted', count: 2 },
  { scenario: 'scale', count: 2 },
  { scenario: 'scale', count: 20 },
] as const)('CARTS settles $count real awaited helper turns ($scenario)', async ({ scenario, count }) => {
  const { readActionCompletionRunObservationV1 } = await import('@happier-dev/protocol/actions/actionCompletion');
  const { ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
  const ids = Array.from({ length: count }, (_, i) => `picture-${i + 1}`);
  const issues = [
    { code: 'fixture_palette_missing', message: 'Palette is missing' },
    { code: 'fixture_canvas_invalid', message: 'Canvas dimensions are invalid' },
  ] as const;
  const failIds = ids.slice(-2);
  let retrying = false;
  const native = await authoredNativeWorkflowFixture((_prompt, id) => {
    if (scenario === 'cancelled') return { cancelled: true };
    if (!retrying && (scenario === 'failed' || scenario === 'partial' && failIds.includes(id))) {
      return failIds[0] === id ? issues[0] : issues[1];
    }
    return { text: JSON.stringify({ summary: `${id}.png`, sections: [{ title: 'Image', items: [`${id}.png`] }] }) };
  }, ids);
  const backendKey = (localId: string) => buildBackendTargetKeyV2({
    kind: 'agent', identity: { pluginId: native.pluginId, localId },
  });
  const plan = (backendTargetKeys: string[]): WorkflowDefinitionV1['blocks'][number] => ({
    kind: 'action', id: 'pictures', actionId: 'subagents.plan.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } },
      backendTargetKeys: { kind: 'literal', value: backendTargetKeys },
      instructions: { kind: 'literal', value: 'Return the picture location' },
    },
  });
  const starts: string[] = [];
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    machinesList: async () => ({ items: [] }),
    executionRunCheckProtocolV2: async () => ({ ok: true }),
    executionRunStart: async (sessionId, request, options) => {
      const result = await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START,
        { sessionId, ...request }, {
          rpcContext: native.rpcContext,
          localActionContext: { ...options?.runtimeAccountContext, bypassApprovals: true,
            authenticatedLocalRootCustody: native.localRootCustody,
            ...(options?.agentStartContext ? { agentStartContext: options.agentStartContext } : {}),
            ...(options?.workflowRunId ? { executionRunWorkflowRunId: options.workflowRunId } : {}),
            ...(options?.signal ? { signal: options.signal } : {}) },
        });
      const parsed = ExecutionRunStartResponseSchema.safeParse(result);
      if (parsed.success) starts.push(parsed.data.runId);
      return result;
    },
  });
  let lostRunId: string | undefined;
  const action: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['action']> = {
    executor,
    buildContext: async execution => ({
      ...buildWorkflowActionContext(execution),
      serverId: 'server-1', runtimeAccountId: native.accountId,
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller: { kind: 'originless', runId: execution.runId, runDepth: execution.workDepth },
        baseline: { machineId: native.machineId, directory: native.directory }, roles: {}, ledSubtreeSessionIds: [],
        workDepthLimit: 4, callerPermissionCeiling: execution.authorization.admittedPermissionCeiling },
      externalActionTarget: { kind: 'machine', machineId: native.machineId,
        project: { machineId: native.machineId, directory: native.directory } },
    }),
    observeRun: async (run, { signal }) => {
      const raw = await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT,
        { runId: run.runId }, { rpcContext: native.rpcContext, signal });
      const waited = ExecutionRunWaitResultSchema.parse(raw);
      if (!waited.ok || waited.status === 'running' || waited.result.run.runId !== run.runId) {
        throw new Error(`Fixture did not get a terminal native Run: ${JSON.stringify(waited)}`);
      }
      if (scenario === 'restarted' && run.key === backendKey('picture-2')) {
        lostRunId = run.runId;
        return { kind: 'observation_pending', code: 'execution_run_observation_unavailable' };
      }
      return readActionCompletionRunObservationV1(waited.result);
    },
  };
  const run = authoredNativeWorkflowRun(native);
  const continued = { kind: 'action' as const, id: 'continued', actionId: 'machines.list' as const, input: {} };
  await run.start({ version: 1, inputs: [], defaults: {}, blocks: [plan(ids.map(backendKey)), continued] }, true);
  const result = await run.coordinate(0, { action });
  const read = async (target: typeof run) => {
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await target.actions({
      actionId: 'workflow.run.invocations.list', context: target.person, input: { runId: target.runId, includeContent: true },
    })).invocationDetails;
    const pictures = details?.find(row => row.progress.invocationPath.blockId === 'pictures');
    if (!pictures) throw new Error('Missing awaited Action from Home');
    return pictures;
  };
  const pictures = await read(run);
  expect(new Set(starts).size).toBe(count);
  expect(native.starts.map(({ localId }) => localId).sort()).toEqual([...ids].sort());

  if (scenario === 'scale') {
    const reads = new Set(['origin-input.home', 'run-key.census', 'accepted-snapshot.resolve', 'get', 'list',
      'summaries', 'invocations.current', 'invocations.list', 'invocations.get', 'run-revisions.read', 'wait']);
    const queries = run.storage.operations().filter(op => reads.has(op));
    const queryCounts = Object.fromEntries([...new Set(queries)].map(op => [op, queries.filter(query => query === op).length]));
    console.info('CARTS fan-out counts', { count, starts: starts.length, home: queries.length, queryCounts });
    expect(queryCounts).toEqual({ get: 2, 'invocations.list': 1 });
  }

  if (scenario === 'restarted') {
    expect(result.state).toBe('interrupted');
    expect(lostRunId).toBeDefined();
    expect(pictures.progress.execution).toMatchObject({
      output: { retainedRunObservations: [{ outcome: { kind: 'completed', result: { summary: 'picture-1.png' } } }] },
    });
    await native.shutdown();
    const restarted = native.restart();
    const recoveredReads: string[] = [];
    const reconcileInvocation = createWorkflowInvocationRecoveryObserver({
      credentials: native.credentials, machineId: native.machineId, actionExecutor: restarted.executor,
      nativeActionRuns: {
        get: async runId => {
          recoveredReads.push(runId);
          // Home still has the Workflow records, but this restarted native service
          // has lost one record and the other terminal observation is already durable.
          return runId === lostRunId ? { ok: false, errorCode: 'execution_run_not_found', error: 'Run not found' }
            : restarted.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
              { runId, includeStructured: true }, { rpcContext: native.rpcContext });
        },
        wait: async () => { throw new Error('No active Run remains'); },
        stop: async () => { throw new Error('Recovery is observation only'); },
      },
    });
    await createWorkflowRunRecoveryReader({
      accountId: native.accountId, machineId: native.machineId, resolveAccountEncryption: async () => ({
        kind: 'available', witness: currentness,
      }),
      storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
        ? { candidates: [{ run: run.storage.run(), parentAttempt: 0 }] } : run.storage.execute(operation, options) },
      reconcileInvocation,
    })('startup');
    expect(recoveredReads).toContain(lostRunId);
    expect(await read(run)).toMatchObject({
      index: { lifecycle: 'outcome_uncertain' },
      progress: { result: { plans: [{ key: backendKey('picture-1'), value: { summary: 'picture-1.png' } }],
        uncertainOutcomes: [{ key: backendKey('picture-2'), runId: lostRunId, errorCode: 'execution_run_not_found' }] } },
    });
    expect(rowFor(run.storage, 'continued')).toBeUndefined();
    expect(starts).toHaveLength(count);
    return;
  }

  if (scenario === 'failed' || scenario === 'cancelled') {
    expect(pictures).toMatchObject({
      index: { lifecycle: scenario },
      progress: { result: { plans: [], perEngineOutcome: ids.map(() => ({ outcome: scenario })) } },
    });
    expect(rowFor(run.storage, 'continued')).toBeUndefined();
    return;
  }

  const succeeded = scenario === 'partial' ? ids.slice(0, -2) : ids;
  expect(result.state).toBe('succeeded');
  expect(pictures).toMatchObject({ index: { lifecycle: 'completed' }, progress: { result: {
    plans: succeeded.map(id => ({ value: { summary: `${id}.png` } })),
  } } });
  expect(rowFor(run.storage, 'continued')?.lifecycle).toBe('completed');

  if (scenario === 'scale') return;

  const pictureResult = pictures.progress.result;
  if (!pictureResult || typeof pictureResult !== 'object' || Array.isArray(pictureResult)
    || !('perEngineOutcome' in pictureResult) || !Array.isArray(pictureResult.perEngineOutcome)) {
    throw new Error('Missing per-engine outcomes');
  }
  const failed = pictureResult.perEngineOutcome.flatMap(outcome =>
    outcome && typeof outcome === 'object' && !Array.isArray(outcome)
      && outcome.outcome === 'failed' && typeof outcome.key === 'string'
      ? [{ ...outcome, key: outcome.key }] : []);
  expect(failed).toMatchObject(failIds.map((id, i) => ({
    key: backendKey(id), outcome: 'failed', errorCode: issues[i]!.code, error: issues[i]!.message,
  })));
  retrying = true;
  const retry = authoredNativeWorkflowRun(native);
  await retry.start({ version: 1, inputs: [], defaults: {}, blocks: [plan(failed.map(({ key }) => key))] }, true);
  await expect(retry.coordinate(0, { action })).resolves.toMatchObject({ state: 'succeeded' });
  expect((await read(retry)).progress.result).toMatchObject({
    plans: failIds.map(id => ({ value: { summary: `${id}.png` } })),
  });
  expect(native.starts.slice(count).map(({ localId }) => localId).sort()).toEqual([...failIds].sort());
  expect(starts).toHaveLength(count + 2);
  expect((await read(run)).progress.result).toEqual(pictures.progress.result);
});

it.each(['plain', 'e2ee'] as const)('opens a saved Action literal after coordinator restart (%s)', async mode => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const { encryption, prepare, accountSecret } = await createDirectRunKeyFixture(mode);
  const { runCrypto, keyCensus } = await prepare(runId, 3);
  const actionId = 'workflow.experiment.evaluate' as const;
  const rule = (note: string | number) => ({ phase: 'rule', objective: 'Improve', conditions: [],
    goodEnough: null, aimFor: '', measurement: '', confirmation: '', confirmationReset: '', measurementFiles: [],
    repeats: 1, misses: 0, strikes: 1, boldness: 'careful', note });
  const definitionAt = (note: string | number, url = 'https://example.test/original', gateBudget?: number,
    changedDestination?: 'skill-location' | 'connected-account'): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'loop', id: 'rounds', repetition: { kind: 'items', execution: 'sequential',
      failurePolicy: 'fail_stop', items: { kind: 'literal', value: [0, 1] } }, body: [
      { kind: 'action', id: 'what-counts-now', actionId,
        input: { ...Object.fromEntries(Object.entries(rule(note)).map(([key, value]) => [key, { kind: 'literal', value }])),
          round: { kind: 'item', field: 'index' } } },
      step('gate', { ...(gateBudget === undefined ? {} : { timeoutMs: gateBudget }), input: [{ kind: 'item', field: 'index' }] }),
      { kind: 'action', id: 'skill-location', actionId: 'skills.found.read',
        onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 2 } },
        input: { machineId: { kind: 'literal', value: changedDestination === 'skill-location' ? 'other-machine' : machineId },
          path: { kind: 'literal', value: changedDestination === 'skill-location' ? '/other/skill' : '/project/skill' } } },
      { kind: 'action', id: 'connected-account', actionId: 'connectedServices.accounts.testConnection',
        onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 2 } },
        input: { account: { kind: 'literal', value: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: changedDestination === 'connected-account' ? 'other' : 'original' } } } },
      { kind: 'action', id: 'publish', actionId: 'webhooks.call',
        onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 },
          right: { kind: 'literal', value: 2 } },
        input: { url: { kind: 'literal', value: url }, body: { kind: 'literal', value: null } } },
    ] }],
  });
  const definition = definitionAt('initial rule');
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, runCrypto,
    authorization: { ...authorization, principal: { kind: 'session', sessionId } },
    authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'server-1', accountId } },
    approvedOperation: { parent: { actionId: 'workflow.run.start', input: {} }, approvedBy: { accountId },
      steps: [0, 1].map(round => ({ actionId, input: { ...rule('initial rule'), round } })) },
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  let editorAccountId = accountId;
  const homeEditedAtMs = 42;
  let readerAccess: 'owner' | 'edit' | 'view' = 'owner';
  const editorStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
    if (operation.operation !== 'run-revisions.submit') {
      const result = await storage.execute(operation);
      if (operation.operation === 'get') {
        return { ...(result as object), keyCensus: { ...keyCensus, access: readerAccess } };
      }
      return result;
    }
    if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
    const submission = WorkflowRunRevisionSubmissionV1Schema.parse({ runId: operation.runId,
      requestId: operation.requestId, revisionRecord: operation.revisionRecord });
    return await submitRevision({ ...submission, editorAccountId, editedAtMs: homeEditedAtMs });
  } };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: editorStorage, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => encryption,
    resolveAgentStartContext: async () => ({
      caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      baseline: { machineId, directory, configuration: { agentTarget, permissionMode: 'safe-yolo' } },
      roles: {}, callerPermissionCeiling: 'safe-yolo', ledSubtreeSessionIds: [], workDepthLimit: 4,
    }),
  });
  const context = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'safe-yolo', runtimeAccountId: accountId } as const;
  const edit = (requestId: string, expectedRevision: number, definition: WorkflowDefinitionV1, actor = context as
      Parameters<typeof owner.execute>[0]['context']) => owner.execute({
    actionId: 'workflow.run.update', input: { runId, requestId, expectedRevision, definition }, context: actor,
  });
  const entered = Promise.withResolvers<void>();
  const aborted = (signal?: AbortSignal) => {
    const done = Promise.withResolvers<void>();
    signal?.throwIfAborted();
    signal?.addEventListener('abort', () => done.reject(signal.reason), { once: true });
    entered.resolve();
    return done.promise;
  };
  const released = Promise.withResolvers<void>();
  const reopened = Promise.withResolvers<void>();
  const credentials: StoredCredentials = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`,
    encryption: mode === 'plain' ? null : { type: 'legacy', secret: accountSecret },
  };
  const admissionPorts = { storage, nativeAccountId: accountId, resolveEncryption: async () => encryption };
  const readAdmission = createWorkflowActionAdmissionReader(admissionPorts);
  const readApprovedOperation = createWorkflowApprovedOperationReader(admissionPorts);
  const executor = createCliActionExecutorFromCredentials({
    credentials, serverId: 'server-1', serverIdentityId: 'server-1', serverApiUrl: 'https://home.test', machineId,
    pluginActionExecutionOwner: 'current_process',
    actionsSettingsProvider: createActionSettingsProvider(),
    readApprovedOperation: request => request.runId ? readApprovedOperation({ ...request, runId: request.runId }) : Promise.resolve(null),
  });
  const correspondence: { matches: boolean; approved: boolean }[] = [];
  const coordinate = (attempt: number, signal: AbortSignal) => workflowDaemonProcess({
    directory, storage, encryption, sessionInput: sessionInputBoundary({}, { onObserve: (_label, signal) => {
      if (attempt === 0) return aborted(signal);
      reopened.resolve();
      return released.promise;
    } }),
    action: {
      executor: { prepare: async (id, input, context) => {
        const prepared = await executor.prepare(id, input, context);
        if (id !== actionId || !context || prepared.kind !== 'ready') return prepared;
        return { ...prepared, invocation: { ...prepared.invocation, run: async () => {
          // The local experiment Action does not use signed deployment ingress.
          // Exercise its correspondence and consent readers against the same
          // sealed row and operand that the real credentialed executor receives.
          const admission = await readAdmission({ runId, context });
          const policy = admission && await readWorkflowActionPolicyAdmissionContext({ admission, actionId: id, input, context });
          const consent = await readApprovedOperation({ runId, actionId: id, input, context, phase: 'dispatch' });
          correspondence.push({ matches: policy !== null, approved: consent !== null });
          return await prepared.invocation.run();
        } } };
      } },
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1',
        serverIdentityId: 'server-1', runtimeAccountId: accountId }),
      observeRun: async () => { throw new Error('Evaluating a rule does not launch a Run'); },
    },
  })({ runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
    acceptedEnvelope, signal, registerRunRevisionSubmission: submit => { submitRevision = submit; } });
  const lifetime = new AbortController();
  const running = coordinate(0, lifetime.signal);
  void running.then(() => entered.reject(new Error('Run ended before the first gate')), entered.reject);
  const latest = 'next experiment rule';
  const reader = { ...context, surface: 'ui' as const, authority: 'present_user' as const, runtimeAccountId: 'reader' };
  const read = (actor = context as Parameters<typeof owner.execute>[0]['context']) => owner.execute({
    actionId: 'workflow.run.get', input: { runId, includeUsage: false, includeEditableSteps: true }, context: actor,
  });
  try {
    await entered.promise;
    expect.soft(await read()).toMatchObject({
      editor: { kind: 'available', steps: expect.arrayContaining([
        expect.objectContaining({ blockId: 'what-counts-now', fields: ['timeLimit', 'retryLimit', 'literalInputs'], literalInputNames: ['note'] }),
        expect.objectContaining({ blockId: 'gate', fields: ['instructions', 'engine', 'timeLimit', 'retryLimit'] }),
      ]) },
    });
    let currentRevision = 0;
    for (const destination of ['skill-location', 'connected-account'] as const) {
      const result = await edit(destination, currentRevision, definitionAt('initial rule', undefined, undefined, destination));
      expect.soft(result).toEqual({ kind: 'needs_new_start' });
      if (result.kind === 'accepted') currentRevision = result.revision;
    }
    expect(currentRevision).toBe(0);
    await expect(edit('first-edit', 0, definitionAt('first edit'))).resolves.toEqual({ kind: 'accepted', revision: 1 });
    await expect(edit('bad-value', 1, definitionAt(42))).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(edit('outside-effect', 1, definitionAt('first edit', 'https://example.test/other')))
      .resolves.toEqual({ kind: 'needs_new_start' });
    const member = { ...context, surface: 'ui' as const, authority: 'present_user' as const, runtimeAccountId: 'another-member' };
    const agent = { ...context, surface: 'agent' as const, authority: 'account_automation' as const,
      defaultSessionId: sessionId, actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: { requestRef: 'edit-as-agent', requester: { serverId: 'server-1', accountId } } };
    editorAccountId = 'another-member';
    await expect(edit('other-editor', 1, definitionAt('other edit'), member))
      .resolves.toEqual({ kind: 'needs_new_start' });
    readerAccess = 'edit';
    expect.soft(await read(member)).toMatchObject({
      editor: { kind: 'available', revision: 1, definition: definitionAt('first edit'),
        steps: expect.arrayContaining([
          expect.objectContaining({ blockId: 'what-counts-now', fields: ['timeLimit', 'retryLimit'] }),
          expect.objectContaining({ blockId: 'gate', fields: ['instructions', 'timeLimit', 'retryLimit'] }),
        ]) },
    });
    const url = 'https://example.test/original';
    await expect(edit('member-limit', 1, definitionAt('first edit', url, 60_000), member))
      .resolves.toEqual({ kind: 'accepted', revision: 2 });
    const memberRecordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, 'member-limit');
    const record = await storage.execute({ operation: 'run-revisions.read', runId, selector: { recordId: memberRecordId } });
    const stored = openWorkflowRunRevisionRecordV1({ ...runCrypto, accountId, runId,
      selector: { recordId: memberRecordId }, revisionRecord: (record as { revisionRecord?: unknown }).revisionRecord });
    if (stored.kind !== 'available') throw new Error('Missing accepted member edit');
    expect(stored.content.attribution).toEqual({ editorAccountId: 'another-member', editedAtMs: homeEditedAtMs });
    readerAccess = 'owner';
    editorAccountId = accountId;
    await expect(edit('agent-edit', 2, definitionAt(latest, url, 60_000), agent))
      .resolves.toEqual({ kind: 'accepted', revision: 3 });
    expect(storage.checkpointEnvelope()).not.toContain(latest);
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    await running.catch(() => undefined);
  }

  await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
    state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
  const restartedLifetime = new AbortController();
  const restarted = coordinate(1, restartedLifetime.signal);
  void restarted.then(() => reopened.reject(new Error('Run ended before the resumed gate')), reopened.reject);
  try {
    await reopened.promise;
    const history = [
      { revision: 1, blockIds: ['what-counts-now'], attribution: { editorAccountId: accountId, editedAtMs: expect.any(Number) } },
      { revision: 2, blockIds: ['gate'], attribution: { editorAccountId: 'another-member', editedAtMs: expect.any(Number) } },
      { revision: 3, blockIds: ['what-counts-now'], attribution: { editorAccountId: accountId, editedAtMs: expect.any(Number) } },
    ];
    await expect(read()).resolves.toMatchObject({
      authoredDefinition: definition,
      definitionRevisionHistory: history,
      editor: { kind: 'available', revision: 3, definition: definitionAt(latest, undefined, 60_000),
        steps: expect.arrayContaining([
          expect.objectContaining({ blockId: 'what-counts-now', fields: ['timeLimit', 'retryLimit', 'literalInputs'], literalInputNames: ['note'],
            lastEdit: { editorAccountId: accountId, editedAtMs: homeEditedAtMs } }),
          expect.objectContaining({ blockId: 'gate', lastEdit: { editorAccountId: 'another-member', editedAtMs: homeEditedAtMs } }),
        ]) },
    });
    readerAccess = 'view';
    const viewer = await read(reader);
    // Who may only look reads the steps as they are now, like the ones the Run started with, and can change none.
    expect(viewer).toMatchObject({ authoredDefinition: definition, revisedDefinition: definitionAt(latest, undefined, 60_000),
      definitionRevisionHistory: history });
    expect(viewer).toHaveProperty('editor', { kind: 'unavailable', reason: 'run_access_denied' });
    const historical = await owner.execute({
      actionId: 'workflow.run.invocations.list', input: { runId, includeDefinitionRevisions: true }, context: reader,
    });
    expect(historical).toMatchObject({ definitionRevisionHistory: history });
    expect(JSON.stringify(historical)).not.toContain(latest);
    released.resolve();
    await expect(restarted).resolves.toMatchObject({ state: 'succeeded' });
    readerAccess = 'owner';
    await expect(read()).resolves.toMatchObject({ editor: { kind: 'unavailable', reason: 'ineligible_state' } });
    readerAccess = 'view';
    const rules = storage.rows().map(({ index }) => openRowProgress(storage, index, runCrypto))
      .filter(progress => progress.invocationPath.blockId === 'what-counts-now');
    expect(rules).toHaveLength(2);
    expect(rules).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: expect.objectContaining({ note: 'initial rule' }), execution: expect.objectContaining({ input: expect.objectContaining({ note: 'initial rule' }) }) }),
      expect.objectContaining({ definitionRevision: encodeWorkflowRunDefinitionRevisionV1(3), result: expect.objectContaining({ note: latest }) }),
    ]));
    expect(correspondence).toEqual([{ matches: true, approved: true }, { matches: true, approved: false }]);
    expect(rules.find(progress => progress.definitionRevision === encodeWorkflowRunDefinitionRevisionV1(3))?.execution)
      .toHaveProperty('input.note', latest);
    const reads = await owner.execute({
      actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: reader,
    });
    expect(reads).toMatchObject({ invocationDetails: expect.arrayContaining([expect.objectContaining({
      progress: expect.objectContaining({ definitionRevision: encodeWorkflowRunDefinitionRevisionV1(3),
        execution: expect.objectContaining({ actionId, input: expect.objectContaining({ phase: 'rule' }) }) }),
    })]) });
    const opened = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(reads);
    const edited = opened.invocationDetails?.find(detail =>
      detail.progress.definitionRevision === encodeWorkflowRunDefinitionRevisionV1(3)
      && detail.progress.execution?.kind === 'action' && detail.progress.execution.actionId === actionId);
    if (!edited) throw new Error('Missing edited Action invocation');
    expect(edited.progress).toMatchObject({ result: { note: latest }, execution: { input: { note: latest } } });
    expect(opened.invocationDetails).toEqual(expect.arrayContaining([expect.objectContaining({
      progress: expect.objectContaining({ execution: expect.objectContaining({ input: expect.objectContaining({ note: 'initial rule' }) }) }),
    })]));
    const one = await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: edited.index.id }, context: reader,
    });
    expect(one).toMatchObject({ invocation: { index: { id: edited.index.id },
      progress: { result: { note: latest }, execution: { input: { note: latest } } } } });
  } finally {
    released.resolve();
    restartedLifetime.abort(new WorkflowRuntimeInterruption());
    await restarted.catch(() => undefined);
  }
});
