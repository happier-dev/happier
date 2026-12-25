import { expect, it } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { prepareNativeDomainHealthEnrollment } from '../../healthChecks/domainHealthEnrollment';
import { prepareOwnServerDomainReviewedChildren } from './ownServerDomainActions';

const actionId = 'deployments.domains.add';
const environment = createDeploymentEnvironmentDetailV1();
const link = environment.targetLinks[0].targetLink;
link.members = [{ machineId: 'server', installationId: 'installed', state: 'active' }];
link.machines = ['server'];
environment.environment.controllerMachineId = 'controller';
environment.environment.runtimeTargetLinkId = link.id;
environment.environment.ingress = { kind: 'edgeCaddy', edgeMachineId: 'server' };
environment.content.ingress = { kind: 'edgeCaddy', edgeMachineId: 'server' };
const serverId = environment.environment.serverId;
const target = { service: 'app', containerPort: 8080 };
const temporary = (id: string) => ({ hostname: null, target,
    ingress: { provider: { kind: 'builtin', id }, config: { machineId: 'server' }, credentialRefs: [] } });
const contents = {
    'private Tailscale': temporary('tailscaleServe'),
    'temporary public': temporary('cloudflareQuick'),
    'own hostname': { hostname: 'app.example.test', target: { kind: 'native', ...target } },
};
type Address = keyof typeof contents;
const addresses = Object.keys(contents) as Address[];

const input = (address: Address, edit: boolean) => ({ serverId, environmentId: environment.environment.id,
    expectedRevision: environment.environment.revision, domainId: 'domain', targetLinkId: link.id,
    expectedTargetLinkRevision: link.revision, requestKey: 'request', content: contents[address],
    ...(edit ? { expectedDomainRevision: 1 } : {}) });

const host: ActionExecutorContext = { serverId, serverIdentityId: serverId, runtimeAccountId: 'owner', actionRequestId: 'request',
    defaultSessionMachineId: 'controller', externalActionTarget: { kind: 'machine', machineId: 'controller' },
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) };

/** The controller runs the real review, admission and approval owners; storage and the native effect are its boundaries. */
async function run(address: Address, edit: boolean, caller: ActionExecutorContext) {
    const effects: string[] = [];
    let approvals = 0;
    const unexpected = async (): Promise<never> => { throw new Error('A review has no effect'); };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), actionAutomations: createEmptyActionAutomationPort(),
        resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => ({ ok: true,
            environment: environment.environment, targetLinks: environment.targetLinks.map(item => item.targetLink) })),
        prepareHostReviewedChildren: request => prepareOwnServerDomainReviewedChildren(request, {
            readEnvironment: async () => environment, storage: unexpected, open: unexpected, dispatch: unexpected,
            readReceipt: unexpected, readInstallation: unexpected,
            prepareHealthEnrollment: (domain, detail, context) => prepareNativeDomainHealthEnrollment({ domain, environment: detail,
                machineId: 'controller', readAlerts: unexpected, resolveWatcher: unexpected }, context),
        }),
        deploymentAction: async id => {
            effects.push(id);
            return { ok: true, environmentId: environment.environment.id, revision: 2, domain: { v: 1, id: 'domain',
                environmentId: environment.environment.id, targetLinkId: link.id, revision: 1, state: 'active',
                contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1,
                createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1 } };
        },
        approvalsCreate: async () => { approvals += 1; return { artifactId: 'approval' }; },
    });
    const result = await executor.execute(actionId, input(address, edit), { ...host, ...caller });
    return { result, effects, approvals };
}

/** The App's press as this Home signed it for the controller. */
function press(address: Address, edit: boolean): ActionExecutorContext {
    const machine = { kind: 'machine' as const, machineId: 'controller' };
    return { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed', binding: {
            actionId, accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
            custodianAccountId: 'owner', serverIdentityId: serverId, machineId: 'controller', installationId: 'controller-installed',
            target: machine, requestId: 'request', environmentId: environment.environment.id,
            deploymentChildRoot: true, deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, input(address, edit)),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'request', target: machine,
                input: input(address, edit) }) } }) };
}

/** What the App sends when the address form itself is the confirmation. */
function form(address: Address, edit: boolean): ActionExecutorContext {
    const { presentUserConfirmation } = bindPresentUserActionConfirmationV1(actionId, input(address, edit),
        { ...host, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    if (!presentUserConfirmation) throw new Error('The form binds no confirmation');
    return { ...press(address, edit), presentUserConfirmation };
}

it.each(addresses.flatMap(address => [[address, false], [address, true]] as const))(
    'takes the filled-in form as the whole yes (%s, edit: %s)', async (address, edit) => {
        const { result, effects, approvals } = await run(address, edit, form(address, edit));
        expect(result, JSON.stringify({ result, effects })).toMatchObject({ ok: true, result: { ok: true } });
        expect(effects).toEqual([actionId]);
        expect(approvals).toBe(0);
    });

// An agent can write a button for a Session's Board. Pressing it is the person's press, but no form showed the address.
it.each(['private Tailscale', 'temporary public'] as const)('still asks for a press that no address form confirmed (%s)', async address => {
    const { result, effects } = await run(address, false, press(address, false));
    expect(result).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    expect(effects).toEqual([]);
});

it('does not take the yes for one address as the yes for another', async () => {
    const { result, effects } = await run('temporary public', false, { ...press('temporary public', false),
        presentUserConfirmation: form('private Tailscale', false).presentUserConfirmation });
    expect(result).toMatchObject({ ok: false });
    expect(effects).toEqual([]);
});

const requestedBy = materializeActionRequestAttributionV1({ requestRef: 'person-request', requester: { serverId, accountId: 'owner' },
    persona: { serverId, sessionId: 'session' }, origin: null });
const agent = { surface: 'agent', authority: 'account_automation', defaultSessionId: 'session', actionRequestAttributionV1: requestedBy,
    actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } as const;
const others = {
    agent,
    'agent that may skip questions': { ...agent, bypassApprovals: true },
    'command by a program': { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' } },
    'Workflow run': { surface: 'cli', authority: 'account_automation', actionRequestAttributionV1: requestedBy,
        actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { admittedPermissionCeiling: 'default',
            principal: { kind: 'api', accountId: 'owner', principalId: 'principal', credentialId: 'credential' } } } },
    // A program that calls itself the App still isn't the person's signed press.
    'App context without the person': { surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'host' } },
} satisfies Record<string, ActionExecutorContext>;

it.each(Object.entries(others).flatMap(([name, caller]) => (['private Tailscale', 'temporary public'] as const)
    .map(address => [name, address, caller] as const)))('asks before an address requested by %s (%s)', async (_name, address, caller) => {
    const { result, effects, approvals } = await run(address, false, caller);
    expect(result, JSON.stringify({ result, effects, approvals })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(effects).toEqual([]);
    expect(approvals).toBe(1);
});

it('never opens an address for an API token without a question, also when it calls itself the App', async () => {
    for (const surface of ['cli', 'ui'] as const) {
        const { result, effects } = await run('private Tailscale', false, { surface, authority: 'account_automation',
            actionCaller: { kind: 'host' }, externalActionCredential: { accountId: 'owner', principalId: 'owner', credentialId: 'token',
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { ids: [actionId], families: [] } } } });
        // The request it creates needs the token's signed origin, which this direct call doesn't have.
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
        expect(effects).toEqual([]);
    }
});
