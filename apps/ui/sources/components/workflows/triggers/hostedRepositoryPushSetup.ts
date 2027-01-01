import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    createHostedRepositoryWebhookSealContextV1, HOME_HOSTED_REPOSITORY_WEBHOOK_REGISTER_PATH_V1,
    HOME_HOSTED_REPOSITORY_WEBHOOK_RETIRE_PATH_V1, HOME_HOSTED_REPOSITORY_WEBHOOK_STAGE_PATH_V1,
    HostedRepositoryWebhookStageResultV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { GITHUB_REGISTER_PUSH_WEBHOOK_ACTION_ID } from '@happier-dev/plugins-scm-github/hosted-webhook-action-ids';
import { GITLAB_READ_PUSH_WEBHOOK_SIGNING_ACTION_ID, GITLAB_REGISTER_PUSH_WEBHOOK_ACTION_ID } from '@happier-dev/plugins-scm-gitlab/hosted-webhook-action-ids';

import { enrollInstalledBrokerWebhookVerifier } from '@/sync/api/plugins/webhooks/brokerVerifier';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { prepareInstalledBrokerPress, sealInstalledBrokerOperand } from '@/sync/ops/actions/actionAccountAutomationArming';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccount, brokerJobAnswer, connectedAccountBrokerFailure, createBoundUiConnectedAccountBroker } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import type { DeploymentPushSetupConfig } from './deploymentPushSetup';
import type { PluginEventTriggerInput } from './sessionTriggerForm';

type HostedSetup = Extract<DeploymentPushSetupConfig, { hosted: true }>;
type StagedHostedRepositoryPush = {
    source: PluginEventTriggerInput;
    askOnly: boolean;
    register(): Promise<void>;
    discard(): Promise<void>;
    retryAsAsk?: () => Promise<StagedHostedRepositoryPush>;
};
type Bound = Extract<ReturnType<typeof bindUiBrokerAccount>, { kind: 'bound' }>['broker'];

async function withBroker<T>(lifetime: ServerAccountScopeLifetime, signal: AbortSignal | undefined,
    run: (broker: Bound) => Promise<T>,
): Promise<T> {
    if (!lifetime.isCurrent()) return connectedAccountBrokerFailure('action_account_scope_changed');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const binding = bindUiBrokerAccount(account, signal);
        if (binding.kind !== 'bound') return connectedAccountBrokerFailure('broker_operation_unavailable');
        return await run(binding.broker);
    } finally {
        account.dispose();
    }
}

export async function stageHostedRepositoryPush(config: Pick<HostedSetup, 'repository' | 'repositoryId' | 'provider'>,
    credential: QualifiedConnectedAccountRef, lifetime: ServerAccountScopeLifetime, signal: AbortSignal, forceHomeToken?: true,
): Promise<StagedHostedRepositoryPush> {
    const { repository, repositoryId, provider } = config;
    const actionId = provider ? GITLAB_REGISTER_PUSH_WEBHOOK_ACTION_ID : GITHUB_REGISTER_PUSH_WEBHOOK_ACTION_ID;
    const origin = provider ? { repositoryOrigin: provider.baseUrl } : {};
    const { staged, askOnly } = await withBroker(lifetime, signal, async broker => {
        const snapshot = await broker.persistence.readBrokerCredentialSnapshot(credential);
        if (!snapshot) return connectedAccountBrokerFailure('broker_credential_unavailable');
        let askOnly = forceHomeToken === true;
        if (provider && !askOnly) {
            const entry = await broker.persistence.openBrokerCredential(snapshot);
            const result = await createBoundUiConnectedAccountBroker(broker).press(entry, { actionId: GITLAB_READ_PUSH_WEBHOOK_SIGNING_ACTION_ID, input: provider.baseUrl });
            if (!result || typeof result !== 'object' || !('supportsSigning' in result) || typeof result.supportsSigning !== 'boolean') {
                return connectedAccountBrokerFailure('broker_operation_unavailable');
            }
            askOnly = !result.supportsSigning;
        }
        const staged = HostedRepositoryWebhookStageResultV1Schema.parse(
            await broker.post(HOME_HOSTED_REPOSITORY_WEBHOOK_STAGE_PATH_V1, {
                actionId, repositoryId, ...(askOnly ? { homeToken: true } : {}),
            }));
        return { staged, askOnly };
    });
    const verification = askOnly ? { homeToken: true as const } : {};
    const { webhookEndpointId, publicUrl } = staged;
    const source: PluginEventTriggerInput = {
        kind: 'pluginEvent', enabled: true, sourceContractVersion: 1, sourceInstanceId: staged.sourceInstanceId,
        sourceConfig: { repositoryId }, displayLabel: repository, filter: null, maximumObservationAgeMs: null,
        eventRef: staged.event,
        observationTransport: { kind: 'durablePush', webhookEndpointId, webhookRoutingSourceInstanceId: staged.sourceInstanceId },
    };
    let setupJob: BrokerJobV1 | null = null;
    let homeVerificationToken: string | undefined;
    return {
        source,
        askOnly,
        retryAsAsk: provider && !askOnly ? () => stageHostedRepositoryPush(config, credential, lifetime, signal, true) : undefined,
        register: () => withBroker(lifetime, signal, async broker => {
            if (!setupJob) {
                const snapshot = await broker.persistence.readBrokerCredentialSnapshot(credential);
                if (!snapshot) return connectedAccountBrokerFailure('broker_credential_unavailable');
                const entry = await broker.persistence.openBrokerCredential(snapshot);
                const { signingSecret } = await enrollInstalledBrokerWebhookVerifier(broker, { ...staged, ...origin, ...verification });
                if (askOnly) homeVerificationToken = signingSecret;
                const { wrappingKey, brokerId, proofLifetimeMs } = broker.pin;
                const seal = await sealInstalledBrokerOperand(wrappingKey, createHostedRepositoryWebhookSealContextV1({
                    keyId: wrappingKey.keyId, actionId, repositoryId, publicUrl, ...origin, ...verification,
                }), signingSecret);
                if (!seal) return connectedAccountBrokerFailure('broker_signer_unavailable');
                const input: Record<string, JsonValue> = { repositoryId, publicUrl, signingSecret: seal };
                if (provider) input.repositoryOrigin = provider.baseUrl;
                if (askOnly) input.homeToken = true;
                setupJob = await prepareInstalledBrokerPress(await broker.authority(), {
                    actionId, brokerId, proofLifetimeMs, entries: [entry], input,
                });
            }
            if (!setupJob) return connectedAccountBrokerFailure('broker_signer_unavailable');
            const receipt = brokerJobAnswer.safeParse(await broker.post(HOME_HOSTED_REPOSITORY_WEBHOOK_REGISTER_PATH_V1,
                { webhookEndpointId, job: setupJob, ...(homeVerificationToken ? { homeVerificationToken } : {}) })).data;
            if (!receipt || !receipt.result || typeof receipt.result !== 'object'
                || !('registrationRef' in receipt.result) || receipt.result.registrationRef !== setupJob.press.request.operationId) {
                return connectedAccountBrokerFailure('broker_operation_outcome_uncertain');
            }
        }),
        discard: () => withBroker(lifetime, undefined, async broker => {
            await broker.post(HOME_HOSTED_REPOSITORY_WEBHOOK_RETIRE_PATH_V1, { webhookEndpointId });
        }),
    };
}
