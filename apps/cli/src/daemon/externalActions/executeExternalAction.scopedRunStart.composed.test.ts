import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';

import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { loadScopedRunManagedDefaultsV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { applyExecutionRunModelPickerSelection } from '../../../../ui/sources/components/sessions/runs/launcher/executionRunChildChoice';
import { resolveRowlessExecutionRunStartOptions } from '../../../../ui/sources/components/sessions/runs/launcher/resolveRowlessExecutionRunStartOptions';
import { installationKeyPairFixture, installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import axios from '@/api/client/credentialAxios';
import { resolveExecutionRunRuntimeBackendTarget } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { readExecutionRunErrorCode, readExecutionRunErrorMessage } from '@/agent/runtime/bridges/executionRun/errors';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { createCapabilitiesService } from '@/capabilities/service';
import { resolveDetachedRunManagedDefaults } from '@/agent/runtime/bridges/executionRun/resolveDetachedRunManagedDefaults';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import * as installationStore from '@/daemon/identity/store';
import { readScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';

import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';

afterEach(() => { vi.restoreAllMocks(); });

const choice = {
    backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
    targetKey: 'agent:happier.agent.opencode/opencode',
    backendId: 'opencode',
    agentId: 'opencode',
    title: 'OpenCode',
    disabled: false,
} as const;
const selectedModel = {
    agentTargetKey: choice.targetKey,
    providerConnectionId: ProviderConnectionIdSchema.parse('pc_guest'),
    modelId: 'fixture-model',
};
const tokenFor = (accountId: string) => ['fixture', Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url'), 'signature'].join('.');

it.each([
    { name: 'App background draft', surface: 'ui', mode: 'e2ee' },
    { name: 'CLI-surface control', surface: 'cli', mode: 'e2ee' },
    { name: 'plain App background draft', surface: 'ui', mode: 'plain' },
] as const)('starts $name using the requester’s selected Provider model and defaults', async ({ surface, mode }) => {
    const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
    const accountId = 'guest';
    const custodianAccountId = 'owner';
    const installationId = 'installation';
    const serverId = 'profile';
    const serverIdentityId = 'srv_home';
    const serverHttpBaseUrl = 'https://guest-run-home.test';
    const target = { kind: 'machine', machineId: 'shared-computer' } as const;
    const requestId = 'guest-background-start';
    const authentication = { kind: 'account', tokenEpoch: 1 } as const;
    const credentials = { token: tokenFor(custodianAccountId), encryption: null };
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(axios, 'post').mockImplementation(async url => {
        if (url.endsWith('/verify')) return { status: 200, data: { ok: true } };
        throw new Error('Unexpected Home write');
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        if (String(url) !== `${serverHttpBaseUrl}/v1/features`) throw new Error('Unexpected Home feature request');
        return Response.json(FeaturesResponseSchema.parse({ features: {} }));
    });

    const conversation = { sessionId: null, text: 'Use the fixture model.', localInputId: 'draft-input' };
    const authored = resolveRowlessExecutionRunStartOptions({ choice, conversation,
        input: applyExecutionRunModelPickerSelection({ permissionMode: 'read_only' }, choice.targetKey, selectedModel) });
    if (!authored.ok) throw new Error('The App could not build the start');
    const input = { ...authored.options, sessionId: conversation.sessionId, cwd: '/guest-project' };
    const managedDefaults = await loadScopedRunManagedDefaultsV1({ projectContext: undefined, memberDefaults: {} }, {
        readHome: async () => ({ homeDefaults: null }),
        readTeam: async () => { throw new Error('No Team selected'); },
        readSource: async () => { throw new Error('No Source selected'); },
    });
    const envelopeBinding = { serverIdentityId, accountId, authentication, actionId, requestId, target };
    const material = { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) } as const;
    const envelope = ExternalActionRequestEnvelopeSchema.parse(mode === 'e2ee'
        ? sealExternalActionRequestV2({
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: envelopeBinding, material, input, randomBytes: tweetnacl.randomBytes,
        })
        : { v: 1, requestId, target, input, runManagedDefaults: managedDefaults });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-run-root', binding: {
        ...envelopeBinding, custodianAccountId, accountEncryptionMode: mode, machineId: target.machineId,
        installationId, restrictedTarget: true, admittedMachineRole: 'use',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
    const authorization = mode === 'e2ee' ? sealManagedControllerActionCodecV1({
        authorization: root, material, ...installationRecipientFixture(installation),
        invocation: { caller: { kind: 'host' }, surface, authority: 'present_user' },
        runSignIns: { accounts: [], defaultsByAgentTargetKey: {}, managedDefaults },
        guestWorkKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes,
    }) : root;

    const started = { runId: 'fixture-run', callId: 'call', sidechainId: 'sidechain' };
    const standIn = vi.fn(async (_defaults: Awaited<ReturnType<typeof resolveDetachedRunManagedDefaults>>) => started);
    const reached = { haveDefaults: false, requester: '', resolverCode: undefined as string | undefined };
    const capabilities = createCapabilitiesService({
        capabilities: [executionRunsCapability],
        checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
        buildContext: async () => { throw new Error('Capability description must not discover native capabilities'); },
    });
    const executor = createCliActionExecutor({ credentials, token: credentials.token, mode: 'plain', ctx: null,
        sessionId: 'cli-global', serverId, serverIdentityId, serverHttpBaseUrl,
        externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: installation.secretKey,
        pluginActionExecutionOwner: 'current_process',
        runActionOperation: createHostActionOperationRuntime({ serverId, machineId: target.machineId,
            resolveAccountId: async () => custodianAccountId }).runActionOperation,
        machineActionDirectTargetTransport: {
            machineId: target.machineId,
            invoke: async (method, request, options) => {
                if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
                if (method !== SESSION_RPC_METHODS.EXECUTION_RUN_START) throw new Error('Unexpected machine RPC');
                const admitted = options?.rpcContext?.callerInputAuthorization;
                reached.haveDefaults = Boolean(readScopedRunSignIns(admitted)?.managedDefaults);
                reached.requester = admitted?.binding.accountId ?? '';
                const received = ExecutionRunStartRequestSchema.parse(request);
                const backendTarget = resolveExecutionRunRuntimeBackendTarget(received.backendTarget);
                if (!backendTarget) throw new Error('The receiving runtime could not route the requested Agent');
                try {
                    const resolved = await resolveDetachedRunManagedDefaults({
                        ...received, backendTarget, sessionId: null, requesterExecutionAuthorization: admitted,
                    }, { machineId: target.machineId });
                    return { ok: true, ...await standIn(resolved) };
                } catch (error) {
                    const code = readExecutionRunErrorCode(error);
                    if (!code) throw error;
                    reached.resolverCode = code;
                    return { ok: false, errorCode: code, error: readExecutionRunErrorMessage(error) };
                }
            },
        },
    });
    const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope,
        principal: { accountId, authority: 'present_user', authentication }, surface,
        currentMachineId: target.machineId, currentAccountId: custodianAccountId,
        currentServerId: serverId, currentServerHttpBaseUrl: serverHttpBaseUrl, currentInstallationId: installationId,
        executionAuthorization: authorization, externalActionMachineRequestPrivateKey: installation.secretKey,
        verifyExecutionAuthorization: async () => true,
        // Home's RPC relay stamps these facts before the daemon opens the request.
        machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId: target.machineId,
            installationId, role: 'use', encryptionMode: mode },
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
    });
    if (result.kind !== 'response') throw new Error(JSON.stringify({ kind: result.kind, code: result.errorCode }));
    const outcome = envelope.v === 2 ? openExternalActionResponseV2({ envelope: result.response,
        request: envelope, binding: envelopeBinding, material }) : 'execution' in result.response ? result.response.execution : null;
    const cause = outcome && !outcome.ok ? readActionFailureCauseV1(outcome.failureCause) : null;
    expect(outcome, JSON.stringify({ ...reached, code: outcome && !outcome.ok ? outcome.errorCode : undefined,
        phase: cause?.phase, cause: cause?.errorCode })).toMatchObject({ ok: true, result: started });
    expect(reached).toEqual({ haveDefaults: true, requester: accountId, resolverCode: undefined });
    expect(standIn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ modelSelection: selectedModel }));
});
