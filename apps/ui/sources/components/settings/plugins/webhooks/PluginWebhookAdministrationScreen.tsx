import * as React from 'react';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappyError } from '@/utils/errors/errors';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginWebhookDeliveryMovePendingResultV1Schema, PluginWebhookEndpointCredentialConfigureResultV1Schema, PluginWebhookEndpointCredentialFinishRotationResultV1Schema, PluginWebhookEndpointCredentialRotateResultV1Schema, PluginWebhookEndpointRetargetResultV1Schema, PluginWebhookEndpointRevokeResultV1Schema, PluginWebhookEndpointReadResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import type { PluginMachineMaterializationV1 } from '@happier-dev/protocol/plugins/availability/v1';
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol/plugins/availability/materializationRefV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { allowPausedAgain } from '@/components/settings/account/standingPermissions/PausedPermissionLine';
import { readPausedList, usePausedPermissions } from '@/components/settings/account/standingPermissions/pausedPermissions';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { Modal } from '@/modal';
import {
    createPluginWebhookActionRefusal,
    createPluginWebhookAdministrationHttpClient,
    type PluginWebhookAdministrationHttpClient,
} from '@/sync/api/plugins/webhooks/endpointActions';
import { usePluginMachineExecutionOriginSelection } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import {
    isPluginMachineExecutionOriginCandidateSelectable,
    type PluginMachineReleaseClassificationV1,
    type PluginMachineExecutionOriginCandidateV1,
} from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { useActivePluginAccountAvailabilityReleaseClassifier } from '@/sync/domains/plugins/availability/projection';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1 } from '@happier-dev/protocol/plugins/webhooks/endpointActionIdsV1';
import {
    discardPrivateWebhookEnrollment,
    prepareInstalledPrivateWebhookCredential,
    readPrivateWebhookEnrollment,
    retainPrivateWebhookEnrollment,
} from '@/sync/api/plugins/webhooks/privateCredential';
import { enrollInstalledBrokerWebhookVerifier, prepareInstalledBrokerWebhookVerifierWithdrawal } from '@/sync/api/plugins/webhooks/brokerVerifier';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiWorkflowAction } from '@/sync/ops/actions/workflowActionDeps';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { usePrivateBrokerAvailable } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { resolveGithubHomeAppFailureCopy } from '@/components/plugins/homeChannelApps/githubHomeAppFailureCopy';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { PluginMachineExecutionOriginSelectorView } from '@/components/settings/machines/PluginMachineExecutionOriginSelector';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { WebhookAllowedSenders } from './WebhookAllowedSenders';
import { useGithubHomeAppReturn } from './useGithubHomeAppReturn';
import { alertWebhookOperationFailure, useCopyWebhookUrl } from './useCopyWebhookUrl';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import {
    useWebhookAdministrationStatus,
    type WebhookEndpointStatus as EndpointStatus,
    type WebhookEndpointAcknowledgement as EndpointAcknowledgement,
    type WebhookDeadLetterStatus as DeadLetterStatus,
} from './useWebhookAdministrationStatus';

function promptForProviderSigningSecret() {
    return Modal.prompt(t('settingsPlugins.webhookAdministration.privateCredentialSecret'), undefined,
        { inputType: 'secure-text' });
}

type ReleaseClassifier = (materialization: PluginMachineMaterializationV1) => PluginMachineReleaseClassificationV1;

type WebhookStatusRow = Readonly<{ kind: 'endpoint'; key: string; endpoint: EndpointStatus }>
    | Readonly<{ kind: 'delivery'; key: string; delivery: DeadLetterStatus }>;

function describeAutomationAdmissionUnresolved(delivery: DeadLetterStatus): Readonly<{
    totalCount: number;
    sample: string;
    omittedCount: number;
}> | null {
    const unresolved = delivery.automationAdmissionUnresolved;
    if (!unresolved) return null;
    const sampleEntries = unresolved.entries.slice(0, 5);
    return {
        totalCount: unresolved.totalCount,
        sample: sampleEntries.map(({ automationId, status }) => (
            `${automationId} (${status.kind}:${status.reason})`
        )).join(', '),
        // The UI deliberately retains only a five-item diagnostic sample. This
        // count includes both protocol-prefix omissions and UI-only truncation.
        omittedCount: unresolved.totalCount - sampleEntries.length,
    };
}

function createOperationIdempotencyKey(): string {
    return Array.from(getRandomBytes(16))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
}

function describeEndpoint(endpoint: EndpointStatus): string {
    return t('settingsPlugins.webhookAdministration.endpointSubtitle', {
        readiness: endpoint.readiness,
        routing: endpoint.routing,
        sourceInstanceId: endpoint.sourceInstanceId,
    });
}

function describeTarget(endpoint: EndpointStatus): string {
    return t('settingsPlugins.webhookAdministration.targetSubtitle', {
        machineId: endpoint.targetMaterialization.machineId,
        materializationId: endpoint.targetMaterialization.materializationId,
        status: endpoint.targetStatus,
    });
}

/** The one place that knows failure codes. A code without its own sentence reads as the general one, never as the code. */
function readFailureReason(code: string | null) {
    switch (code) {
        case 'gitlab.version-unavailable': return 'gitlabVersionUnavailable';
        case 'bitbucket.revision-unavailable': return 'bitbucketCommitUnavailable';
        // The connected account's own refusals, as GitLab, Bitbucket and Sentry report them.
        case 'forbidden':
        case 'not-found':
        case 'insufficient-scope':
        case 'route-not-found':
        case 'sentry-insufficient-permission':
        case 'sentry-not-found-unverified': return 'accountAccessLost';
        case 'unauthorized':
        case 'materialization-failed':
        case 'authorization-header-unavailable':
        case 'credential-invalid':
        case 'account-materialization-failed':
        case 'account-authorization-unavailable':
        case 'sentry-token-invalid':
        case 'sentry-account-materialization-failed':
        case 'sentry-authorization-header-unavailable': return 'accountUnusable';
        case 'target_offline': return 'computerOffline';
        default: return 'other';
    }
}

function describeQueue(endpoint: EndpointStatus): string {
    const { retryErrorCode, ...counts } = endpoint.queue;
    const summary = t('settingsPlugins.webhookAdministration.queueSubtitle', counts);
    return retryErrorCode === undefined ? summary : `${summary}\n${t(`settingsPlugins.webhookAdministration.retryReason.${readFailureReason(retryErrorCode)}`)}`;
}

const WebhookEndpointSection = React.memo(function WebhookEndpointSection(props: Readonly<{
    endpoint: EndpointStatus;
    scope: ServerAccountScope | null;
    privateBrokerAvailable: boolean;
    privateCredentialAction: Pick<ReturnType<typeof useMountedActionExecution>, 'binding' | 'executeValue' | 'getSignal'>;
    client: PluginWebhookAdministrationHttpClient;
    classifyRelease: ReleaseClassifier;
    statusCurrent: boolean;
    refresh: () => Promise<void>;
    onAcknowledged: (endpointId: string, acknowledgement: EndpointAcknowledgement) => void;
    onRetentionChange: (key: string, retained: boolean) => void;
}>) {
    const { endpoint } = props;
    const selection = usePluginMachineExecutionOriginSelection({
        pluginId: endpoint.contribution.pluginId,
        classifyRelease: props.classifyRelease,
    });
    const paused = usePausedPermissions();
    const keyPaused = readPausedList(paused).filter(({ permission: { subject } }) =>
        subject.kind === 'event' && subject.endpoint.endpointId === endpoint.webhookEndpointId);
    const allowable = keyPaused.length > 0 && keyPaused.every(({ confirmable }) => confirmable);
    const [operationKeys] = React.useState(() => ({ current: new Map<string, string>() }));
    const [busyAction, setBusyAction] = React.useState<string | null>(null);
    const [sendersOpen, setSendersOpen] = React.useState(false);
    const { copied, copy } = useCopyWebhookUrl(props.scope, props.client.executeAction);
    const [privateAttempt, setPrivateAttempt] = React.useState<(Awaited<ReturnType<typeof prepareInstalledPrivateWebhookCredential>> & {
        savedEnrollment: ReturnType<typeof readPrivateWebhookEnrollment>;
    }) | null>(null);
    const privateStatus = endpoint.privateCredential;
    const retired = endpoint.revokedAt !== undefined || endpoint.revocationAcknowledged === true;
    const ordinaryCredential = !privateStatus || (privateStatus.status === 'available' && !privateStatus.reEnrollment);
    const brokerEnrollment = props.privateBrokerAvailable && endpoint.brokerVerifier !== undefined;
    const providerCredential = ordinaryCredential && !brokerEnrollment && endpoint.brokerVerifier !== 'enrolled';
    const previousCredentialVersionId = endpoint.credentialRotation?.previousCredentialVersionId ?? null;
    // Keep an open editor, pending operation or retry's idempotency key alive offscreen.
    const retained = sendersOpen || busyAction !== null || privateAttempt !== null || operationKeys.current.size > 0;
    React.useEffect(() => {
        props.onRetentionChange(endpoint.webhookEndpointId, retained);
        return () => props.onRetentionChange(endpoint.webhookEndpointId, false);
    }, [props.onRetentionChange, endpoint.webhookEndpointId, retained]);

    const copyUrl = React.useCallback(async () => {
        setBusyAction('copyUrl');
        await copy(endpoint.webhookEndpointId).finally(() => setBusyAction(null));
    }, [copy, endpoint.webhookEndpointId]);

    const stableOperationKey = React.useCallback((operation: string): string => {
        const existing = operationKeys.current.get(operation);
        if (existing) return existing;
        const created = createOperationIdempotencyKey();
        operationKeys.current.set(operation, created);
        return created;
    }, []);

    const movePendingDeliveries = React.useCallback(async (params: Readonly<{
        endpointRevision: number;
        targetMaterialization: PluginMachineMaterializationRefV1;
    }>): Promise<void> => {
        let cursor: string | undefined;
        do {
            const moved = PluginWebhookDeliveryMovePendingResultV1Schema.parse(await props.client.executeAction(
                'plugin.webhook.delivery.movePending',
                {
                    webhookEndpointId: endpoint.webhookEndpointId,
                    endpointRevision: params.endpointRevision,
                    targetMaterialization: params.targetMaterialization,
                    ...(cursor ? { cursor } : {}),
                    pageSize: 500,
                },
            ));
            if ('kind' in moved) throw createPluginWebhookActionRefusal(moved.kind, 'plugin.webhook.endpoint');
            cursor = moved.nextCursor ?? undefined;
            if (moved.done) break;
        } while (cursor);
    }, [endpoint.webhookEndpointId, props.client]);

    const readBrokerVerifier = React.useCallback(async () => {
        const { binding, getSignal } = props.privateCredentialAction;
        if (!binding?.isCurrent()) return null;
        const signal = getSignal();
        const account = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
        const installed = bindUiBrokerAccount(account, signal);
        if (installed.kind !== 'bound') {
            throw createPluginWebhookActionRefusal('broker_operation_unavailable', 'webhook_verifier_account');
        }
        const read = PluginWebhookEndpointReadResultV1Schema.parse(await props.client.executeAction(
            'plugin.webhook.endpoint.read', { webhookEndpointId: endpoint.webhookEndpointId, includeBrokerVerifier: true }, { signal },
        ));
        if (!read.brokerVerifier) throw createPluginWebhookActionRefusal('broker_operation_unavailable', 'webhook_verifier_read');
        return { account: installed.broker, accountContext: account, target: read.brokerVerifier, read, signal };
    }, [props.client, props.privateCredentialAction, endpoint.webhookEndpointId]);

    const writeBrokerVerifier = React.useCallback(async (action: 'configure' | 'rotate') => {
        setBusyAction(action);
        try {
            const context = await readBrokerVerifier();
            if (!context) return;
            const { account, accountContext, target, read, signal } = context;
            if (read.revision !== endpoint.revision || Boolean(target.current) !== (action === 'rotate')) {
                fireAndForget(props.refresh());
                throw createPluginWebhookActionRefusal('idempotency_conflict', 'webhook_verifier_revision');
            }
            const result = await enrollInstalledBrokerWebhookVerifier({
                ...account,
                readCurrentVerifier: async () => {
                    const current = await readBrokerVerifier();
                    return current && { revision: current.read.revision, entryDigest: current.target.current?.entryDigest };
                },
                reconcileWebhookEndpoint: webhookEndpointId =>
                    createUiWorkflowAction({ account: accountContext }).reconcileWebhookEndpointPermissions(webhookEndpointId, signal),
            }, {
                ...target, webhookEndpointId: read.webhookEndpointId, revision: read.revision, contribution: read.contribution,
                ...(target.current?.signedEntry ? { replaces: {
                    entryDigest: target.current.entryDigest, signedEntry: target.current.signedEntry,
                } } : {}),
            });
            props.onAcknowledged(read.webhookEndpointId, { revision: result.endpointRevision });
            fireAndForget(props.refresh());
            signal?.throwIfAborted();
            await Modal.alertAsync(t('settingsPlugins.webhookAdministration.credentialSecretTitle'),
                t('settingsPlugins.webhookAdministration.credentialSecretBody', { secret: result.signingSecret }));
            if ('armingFailure' in result) await alertWebhookOperationFailure(result.armingFailure.cause);
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint.revision, props, readBrokerVerifier]);

    const revoke = React.useCallback(async () => {
        setBusyAction('revoke');
        const operation = `revoke:${endpoint.revision}`;
        try {
            let withdraw: (() => Promise<boolean>) | null = null;
            if (endpoint.brokerVerifier === 'enrolled') {
                const context = await readBrokerVerifier();
                if (context && context.read.revision !== endpoint.revision) {
                    fireAndForget(props.refresh());
                    throw createPluginWebhookActionRefusal('idempotency_conflict', 'webhook_verifier_revision');
                }
                const current = context?.target.current;
                if (context && current?.signedEntry) {
                    withdraw = await prepareInstalledBrokerWebhookVerifierWithdrawal(context.account, {
                        signedEntry: current.signedEntry, entryDigest: current.entryDigest,
                    });
                }
                if (!await withdraw?.() && !await Modal.confirm(
                    t('settingsPlugins.webhookAdministration.revokeTitle'),
                    t('settingsPlugins.webhookAdministration.revokeMissingSignerBody'),
                    { destructive: true },
                )) return;
            }
            const result = PluginWebhookEndpointRevokeResultV1Schema.parse(await props.client.executeAction(
                'plugin.webhook.endpoint.revoke',
                {
                    webhookEndpointId: endpoint.webhookEndpointId,
                    expectedRevision: endpoint.revision,
                    idempotencyKey: stableOperationKey(operation),
                },
            ));
            operationKeys.current.delete(operation);
            props.onAcknowledged(result.webhookEndpointId, { revision: result.revision, revocationAcknowledged: true });
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint.brokerVerifier, endpoint.revision, endpoint.webhookEndpointId, props, readBrokerVerifier, stableOperationKey]);

    const retarget = React.useCallback(async () => {
        const fresh = selection.resolveExecutionOrigin();
        if (!fresh || !('materializationRef' in fresh.origin)) {
            await Modal.alertAsync(
                t('common.unavailable'),
                t('settingsPlugins.webhookAdministration.retargetUnavailable'),
            );
            return;
        }
        const target = fresh.origin.materializationRef;
        if (
            arePluginMachineMaterializationRefsEqual(target, endpoint.targetMaterialization)
        ) return;
        setBusyAction('retarget');
        const operation = `retarget:${endpoint.revision}:${target.machineId}:${target.materializationId}`;
        let acknowledged = false;
        try {
            const result = PluginWebhookEndpointRetargetResultV1Schema.parse(await props.client.executeAction(
                'plugin.webhook.endpoint.retarget',
                {
                    webhookEndpointId: endpoint.webhookEndpointId,
                    expectedRevision: endpoint.revision,
                    targetMaterialization: target,
                    idempotencyKey: stableOperationKey(operation),
                },
            ));
            if (result.kind !== 'retargeted' && result.kind !== 'alreadyRetargeted') {
                throw createPluginWebhookActionRefusal(result.kind, 'plugin.webhook.endpoint');
            }
            operationKeys.current.delete(operation);
            props.onAcknowledged(result.webhookEndpointId, {
                revision: result.revision,
                targetMaterialization: result.targetMaterialization,
            });
            acknowledged = true;
            const movePending = await Modal.confirm(
                t('settingsPlugins.webhookAdministration.movePendingTitle'),
                t('settingsPlugins.webhookAdministration.movePendingBody'),
                { confirmText: t('common.continue'), cancelText: t('common.cancel') },
            );
            if (movePending) {
                await movePendingDeliveries({
                    endpointRevision: result.revision,
                    targetMaterialization: result.targetMaterialization,
                });
            }
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) {
                if (acknowledged) fireAndForget(props.refresh());
                return;
            }
            await props.refresh().catch(() => undefined);
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint, movePendingDeliveries, props, selection, stableOperationKey]);

    const resumePendingMove = React.useCallback(async () => {
        if (!endpoint.pendingTargetTransfer) return;
        setBusyAction('movePending');
        try {
            await movePendingDeliveries({
                endpointRevision: endpoint.revision,
                targetMaterialization: endpoint.targetMaterialization,
            });
            // A completed move acknowledges the operation, not a fresh queue census.
            props.onAcknowledged(endpoint.webhookEndpointId, { revision: endpoint.revision });
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await props.refresh().catch(() => undefined);
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint, movePendingDeliveries, props]);

    const writePrivateCredential = React.useCallback(async (operation: 'webhook.enroll' | 'webhook.rotate' | 'webhook.withdraw') => {
        const { binding, executeValue, getSignal } = props.privateCredentialAction;
        if (!binding?.isCurrent()) return;
        const signal = getSignal();
        setBusyAction('privateCredential');
        let attempt = privateAttempt;
        let savedEnrollment = attempt?.savedEnrollment;
        try {
            const pending = attempt?.signed.request;
            if (pending && (pending.expiresAt <= Date.now()
                || (pending.operation !== 'webhook.withdraw' && retired)
                || (pending.operation === 'webhook.enroll' && pending.endpointRevision !== endpoint.revision))) {
                setPrivateAttempt(null);
                throw new HappyError('broker_operation_outcome_uncertain', false, { code: 'broker_operation_outcome_uncertain' });
            }
            if (!attempt) {
                savedEnrollment = operation !== 'webhook.enroll'
                    ? readPrivateWebhookEnrollment(binding, endpoint.webhookEndpointId) : undefined;
                let enrollment: unknown = savedEnrollment;
                if (!enrollment) {
                    const serialized = await Modal.prompt(t('projects.deployments.platformLink.brokerPilot.package'),
                        t('projects.deployments.platformLink.brokerPilot.packageBody'));
                    if (!serialized || signal.aborted) return;
                    try { enrollment = JSON.parse(serialized); } catch { enrollment = null; }
                }
                const providerSigningSecret = operation === 'webhook.withdraw' ? undefined : await promptForProviderSigningSecret();
                if (providerSigningSecret === null || signal.aborted) return;
                const resourceRevision = privateStatus?.status === 'enrolled' ? privateStatus.resourceRevision : undefined;
                const prepared = await prepareInstalledPrivateWebhookCredential({ lifetime: binding, enrollment, operation,
                    webhookEndpointId: endpoint.webhookEndpointId, endpointRevision: endpoint.revision,
                    resourceRevision: resourceRevision === undefined || operation !== 'webhook.rotate' ? resourceRevision : resourceRevision + 1,
                    providerSigningSecret, signal });
                attempt = { ...prepared, savedEnrollment };
            }
            if (signal.aborted) return;
            setPrivateAttempt(attempt);
            await executeValue(PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1, attempt.signed, { retainInvocation: true, signal });
            savedEnrollment = undefined;
            setPrivateAttempt(null);
            fireAndForget(retainPrivateWebhookEnrollment(binding, attempt), { tag: 'webhook enrollment storage', logError: false });
            await props.refresh();
        } catch (error) {
            const code = error instanceof HappyError ? error.code : undefined;
            if (code !== 'broker_operation_outcome_uncertain') setPrivateAttempt(null);
            if (savedEnrollment && code === (attempt ? 'broker_operation_unavailable' : 'broker_scope_mismatch')) {
                fireAndForget(discardPrivateWebhookEnrollment(binding, endpoint.webhookEndpointId, savedEnrollment),
                    { tag: 'webhook enrollment storage', logError: false });
            }
            if (code && isActionApprovalDeclinedErrorCode(code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint.revision, endpoint.webhookEndpointId, privateAttempt, privateStatus, props, retired]);

    const configureCredential = React.useCallback(async () => {
        setBusyAction('configure');
        try {
            const providerSigningSecret = endpoint.providerSigningSecretRequired ? await promptForProviderSigningSecret() : undefined;
            if (providerSigningSecret === null) return;
            const result = PluginWebhookEndpointCredentialConfigureResultV1Schema.parse(
                await props.client.executeAction('plugin.webhook.endpoint.credential.configure', {
                    webhookEndpointId: endpoint.webhookEndpointId,
                    expectedRevision: endpoint.revision,
                    ...(providerSigningSecret === undefined ? {} : { providerSigningSecret }),
                }),
            );
            props.onAcknowledged(result.webhookEndpointId, { revision: result.revision });
            if (result.oneTimeGeneratedSecret) {
                await Modal.alertAsync(
                    t('settingsPlugins.webhookAdministration.credentialSecretTitle'),
                    t('settingsPlugins.webhookAdministration.credentialSecretBody', {
                        secret: result.oneTimeGeneratedSecret,
                    }),
                );
            }
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint.providerSigningSecretRequired, endpoint.revision, endpoint.webhookEndpointId, props]);

    const rotateCredential = React.useCallback(async () => {
        setBusyAction('rotate');
        try {
            const providerSigningSecret = endpoint.providerSigningSecretRequired ? await promptForProviderSigningSecret() : undefined;
            if (providerSigningSecret === null) return;
            const result = PluginWebhookEndpointCredentialRotateResultV1Schema.parse(await props.client.executeAction(
                'plugin.webhook.endpoint.credential.rotate',
                { webhookEndpointId: endpoint.webhookEndpointId, expectedRevision: endpoint.revision,
                    ...(providerSigningSecret === undefined ? {} : { providerSigningSecret }) },
            ));
            props.onAcknowledged(result.webhookEndpointId, { revision: result.revision, credentialRotation: {
                previousCredentialVersionId: result.previousCredentialVersionId,
                previousAcceptUntilMs: result.previousAcceptUntilMs,
            } });
            if (result.oneTimeGeneratedSecret) {
                await Modal.alertAsync(
                    t('settingsPlugins.webhookAdministration.credentialSecretTitle'),
                    t('settingsPlugins.webhookAdministration.credentialSecretBody', {
                        secret: result.oneTimeGeneratedSecret,
                    }),
                );
            }
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint.providerSigningSecretRequired, endpoint.revision, endpoint.webhookEndpointId, props]);

    const finishCredentialRotation = React.useCallback(async () => {
        if (!previousCredentialVersionId) return;
        setBusyAction('finishRotation');
        try {
            const result = PluginWebhookEndpointCredentialFinishRotationResultV1Schema.parse(
                await props.client.executeAction('plugin.webhook.endpoint.credential.finishRotation', {
                    webhookEndpointId: endpoint.webhookEndpointId,
                    expectedRevision: endpoint.revision,
                    expectedPreviousCredentialVersionId: previousCredentialVersionId,
                }),
            );
            if (result.kind !== 'retired' && result.kind !== 'alreadyRetired') throw createPluginWebhookActionRefusal(result.kind, 'plugin.webhook.endpoint');
            props.onAcknowledged(endpoint.webhookEndpointId, {
                revision: result.revision,
                credentialRotation: undefined,
            });
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusyAction(null);
        }
    }, [endpoint.revision, endpoint.webhookEndpointId, previousCredentialVersionId, props]);

    const { onAcknowledged, refresh } = props;
    const acknowledgeSendersRevision = React.useCallback((revision: number) => {
        onAcknowledged(endpoint.webhookEndpointId, { revision });
        fireAndForget(refresh());
    }, [endpoint.webhookEndpointId, onAcknowledged, refresh]);

    const selectedTarget = selection.state.kind === 'selected' && 'materializationRef' in selection.state.origin
        ? selection.state.origin.materializationRef
        : null;
    const selectedTargetIsCurrent = selectedTarget !== null
        && arePluginMachineMaterializationRefsEqual(selectedTarget, endpoint.targetMaterialization);
    const selectableOrigins = React.useMemo(() => selection.candidates.filter((candidate): candidate is PluginMachineExecutionOriginCandidateV1 => (
        'materialization' in candidate && isPluginMachineExecutionOriginCandidateSelectable(candidate)
    )), [selection.candidates]);
    const pinnedTargetUnavailable = selection.state.kind === 'unavailable' && selection.state.storedTarget != null;
    const targetSelection = React.useMemo(() => ({ ...selection, candidates: selectableOrigins }), [selection, selectableOrigins]);

    return (
        <ItemGroup
            title={`${endpoint.contribution.pluginId} / ${endpoint.contribution.localId}`}
            description={describeQueue(endpoint)}
        >
            <Item
                testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.status`}
                title={keyPaused.length ? t('standingPermissions.pausedTitle') : describeEndpoint(endpoint)}
                subtitle={describeTarget(endpoint)}
                {...(allowable ? { rightElement: <RoundButton testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.allowAgain`}
                    size="small" display="secondary" title={t('standingPermissions.allowAgain')} action={() => allowPausedAgain(paused, keyPaused)} /> }
                    : { detail: `${endpoint.webhookEndpointId} · ${endpoint.sourceInstanceId}` })}
                mode="info"
                showChevron={false}
            />
            <Item
                testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.copyUrl`}
                title={t('settingsPlugins.webhookAdministration.copyUrl')}
                onPress={() => { void copyUrl(); }}
                detail={copied ? t('common.copied') : undefined}
                loading={busyAction === 'copyUrl'}
                disabled={!props.statusCurrent || busyAction !== null}
                showChevron={false}
            />
            <ExpandableItem
                testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.allowedSenders`}
                expanded={sendersOpen}
                onExpandedChange={setSendersOpen}
                header={(state) => (
                    <Item
                        {...state.headerProps}
                        testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.allowedSenders.header`}
                        title={t('settingsPlugins.webhookAdministration.allowedSenders.title')}
                        subtitle={t('settingsPlugins.webhookAdministration.allowedSenders.subtitle')}
                    />
                )}
            >
                <WebhookAllowedSenders
                    webhookEndpointId={endpoint.webhookEndpointId}
                    endpointRevision={endpoint.revision}
                    client={props.client}
                    disabled={!props.statusCurrent || retired}
                    onRevision={acknowledgeSendersRevision}
                />
            </ExpandableItem>
            {(selectableOrigins.length > 1 || (selectableOrigins.length === 1 && pinnedTargetUnavailable)) ? (
                <Item
                    title={t('settingsPlugins.webhookAdministration.selectTarget')}
                    mode="info"
                    showChevron={false}
                    rightElement={(
                        <PluginMachineExecutionOriginSelectorView
                            pluginId={endpoint.contribution.pluginId}
                            selection={targetSelection}
                            presentation="chip"
                            testIDPrefix={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.target`}
                        />
                    )}
                />
            ) : null}
            <Item
                testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.retarget`}
                title={t('settingsPlugins.webhookAdministration.retarget')}
                subtitle={selection.state.kind === 'selected'
                    ? t('settingsPlugins.webhookAdministration.originSelected')
                    : t('settingsPlugins.webhookAdministration.originUnavailable')}
                onPress={() => { void retarget(); }}
                disabled={!props.statusCurrent || busyAction !== null || !selection.canExecute || selectedTargetIsCurrent}
                loading={busyAction === 'retarget'}
                showChevron={false}
            />
            {endpoint.pendingTargetTransfer ? (
                <Item
                    testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.movePending`}
                    title={t('settingsPlugins.webhookAdministration.resumePendingMove')}
                    subtitle={t('settingsPlugins.webhookAdministration.resumePendingMoveSubtitle', {
                        count: endpoint.pendingTargetTransfer.eligibleDeliveryCount,
                    })}
                    onPress={() => { void resumePendingMove(); }}
                    disabled={!props.statusCurrent || busyAction !== null || endpoint.targetStatus === 'unavailable'}
                    loading={busyAction === 'movePending'}
                    showChevron={false}
                />
            ) : null}
            {!retired && endpoint.routing === 'accountEndpoint' && (providerCredential || (brokerEnrollment && endpoint.brokerVerifier === 'available')) ? (
                <Item
                    testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.configureCredential`}
                    title={t('settingsPlugins.webhookAdministration.configureCredential')}
                    onPress={() => { void (brokerEnrollment ? writeBrokerVerifier('configure') : configureCredential()); }}
                    loading={busyAction === 'configure'}
                    disabled={!props.statusCurrent || busyAction !== null}
                    showChevron={false}
                />
            ) : null}
            {!retired && endpoint.routing === 'accountEndpoint' && (providerCredential || (brokerEnrollment && endpoint.brokerVerifier === 'enrolled')) ? (
                <Item
                    testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.rotateCredential`}
                    title={t('settingsPlugins.webhookAdministration.rotateCredential')}
                    onPress={() => { void (brokerEnrollment ? writeBrokerVerifier('rotate') : rotateCredential()); }}
                    loading={busyAction === 'rotate'}
                    disabled={!props.statusCurrent || busyAction !== null}
                    showChevron={false}
                />
            ) : null}
            {endpoint.routing === 'accountEndpoint' && providerCredential && previousCredentialVersionId ? (
                <Item
                    testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.finishRotation`}
                    title={t('settingsPlugins.webhookAdministration.finishRotation')}
                    subtitle={t('settingsPlugins.webhookAdministration.finishRotationSubtitle')}
                    onPress={() => { void finishCredentialRotation(); }}
                    loading={busyAction === 'finishRotation'}
                    disabled={!props.statusCurrent || busyAction !== null}
                    showChevron={false}
                />
            ) : null}
            {readInstalledBrokerClient() !== null && props.privateBrokerAvailable && !brokerEnrollment && privateStatus?.status === 'available' ? (
                <Item
                    testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.privateCredential`}
                    title={t('settingsPlugins.webhookAdministration.enrollPrivateCredential')}
                    onPress={() => { void writePrivateCredential('webhook.enroll'); }}
                    disabled={!props.statusCurrent || busyAction !== null}
                    loading={busyAction === 'privateCredential'}
                    showChevron={false}
                />
            ) : null}
            {readInstalledBrokerClient() !== null && privateStatus?.status === 'enrolled' ? (
                <>
                    {!retired && props.privateBrokerAvailable ? (
                        <Item
                            testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.rotatePrivateCredential`}
                            title={t('settingsPlugins.webhookAdministration.rotatePrivateCredential')}
                            onPress={() => { void writePrivateCredential('webhook.rotate'); }}
                            disabled={!props.statusCurrent || busyAction !== null || privateAttempt?.signed.request.operation === 'webhook.withdraw'}
                            showChevron={false}
                        />
                    ) : null}
                    <Item
                        testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.withdrawPrivateCredential`}
                        title={t('settingsPlugins.webhookAdministration.withdrawPrivateCredential')}
                        onPress={() => { void writePrivateCredential('webhook.withdraw'); }}
                        disabled={!props.statusCurrent || busyAction !== null || (!retired && privateAttempt?.signed.request.operation === 'webhook.rotate')}
                        destructive
                        showChevron={false}
                    />
                </>
            ) : null}
            <Item
                testID={`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.revoke`}
                title={t('settingsPlugins.webhookAdministration.revoke')}
                onPress={() => { void revoke(); }}
                loading={busyAction === 'revoke'}
                disabled={!props.statusCurrent || busyAction !== null || retired}
                destructive
                showChevron={false}
            />
        </ItemGroup>
    );
});

const WebhookDeadLetterSection = React.memo(function WebhookDeadLetterSection(props: Readonly<{
    delivery: DeadLetterStatus;
    statusCurrent: boolean;
    client: PluginWebhookAdministrationHttpClient;
    refresh: () => Promise<void>;
    onAcknowledged: (deliveryId: string) => void;
    onRetentionChange: (key: string, retained: boolean) => void;
}>) {
    const [busy, setBusy] = React.useState<'replay' | 'discard' | null>(null);
    React.useEffect(() => {
        props.onRetentionChange(props.delivery.deliveryId, busy !== null);
        return () => props.onRetentionChange(props.delivery.deliveryId, false);
    }, [props.onRetentionChange, props.delivery.deliveryId, busy]);
    const unresolved = describeAutomationAdmissionUnresolved(props.delivery);
    const replay = React.useCallback(async () => {
        setBusy('replay');
        try {
            const result = await props.client.replayDelivery({
                deliveryId: props.delivery.deliveryId,
                expectedRevision: props.delivery.revision,
            });
            if (result.kind !== 'requeued') throw createPluginWebhookActionRefusal(result.kind, 'plugin.webhook.delivery');
            props.onAcknowledged(props.delivery.deliveryId);
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusy(null);
        }
    }, [props]);
    const discard = React.useCallback(async () => {
        setBusy('discard');
        try {
            const result = await props.client.discardDelivery({
                deliveryId: props.delivery.deliveryId,
                expectedRevision: props.delivery.revision,
            });
            if (result.kind !== 'discarded') throw createPluginWebhookActionRefusal(result.kind, 'plugin.webhook.delivery');
            props.onAcknowledged(props.delivery.deliveryId);
            fireAndForget(props.refresh());
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        } finally {
            setBusy(null);
        }
    }, [props]);

    return (
        <ItemGroup title={t('settingsPlugins.webhookAdministration.deliveryTitle', {
            digest: props.delivery.deliveryIdentityDigestPrefix,
        })}>
            <Item
                title={t('settingsPlugins.webhookAdministration.deliveryStatus')}
                subtitle={t('settingsPlugins.webhookAdministration.deliverySubtitle', {
                    reason: t(`settingsPlugins.webhookAdministration.endedReason.${readFailureReason(props.delivery.errorCode)}`),
                    attempts: props.delivery.attemptCount,
                    replays: props.delivery.replayCount,
                    machineId: props.delivery.targetMaterialization.machineId,
                    materializationId: props.delivery.targetMaterialization.materializationId,
                })}
                detail={props.delivery.deliveryIdentityDigestPrefix}
                mode="info"
                showChevron={false}
            />
            {unresolved ? (
                <Item
                    testID={`settings.plugins.webhooks.delivery.${props.delivery.deliveryId}.automationAdmissionUnresolved`}
                    title={t('settingsPlugins.webhookAdministration.unresolvedAutomationAdmissionTitle', {
                        totalCount: unresolved.totalCount,
                    })}
                    subtitle={t('settingsPlugins.webhookAdministration.unresolvedAutomationAdmissionSubtitle', {
                        sample: unresolved.sample,
                        omittedCount: unresolved.omittedCount,
                    })}
                    mode="info"
                    showChevron={false}
                />
            ) : null}
            <Item
                testID={`settings.plugins.webhooks.delivery.${props.delivery.deliveryId}.replay`}
                title={t('settingsPlugins.webhookAdministration.replay')}
                onPress={() => { void replay(); }}
                loading={busy === 'replay'}
                disabled={!props.statusCurrent || busy !== null}
                showChevron={false}
            />
            <Item
                testID={`settings.plugins.webhooks.delivery.${props.delivery.deliveryId}.discard`}
                title={t('common.discard')}
                onPress={() => { void discard(); }}
                loading={busy === 'discard'}
                disabled={!props.statusCurrent || busy !== null}
                destructive
                showChevron={false}
            />
        </ItemGroup>
    );
});

export const PluginWebhookAdministrationScreen = React.memo(function PluginWebhookAdministrationScreen(props: Readonly<{
    client?: PluginWebhookAdministrationHttpClient;
}>) {
    const scope = useActiveServerAccountScope();
    const { binding, executeValue: executeAction, getSignal } = useMountedActionExecution(scope);
    const privateCredentialAction = React.useMemo(() => ({ binding, executeValue: executeAction, getSignal }),
        [binding, executeAction, getSignal]);
    const client = React.useMemo(
        () => props.client ?? createPluginWebhookAdministrationHttpClient({ executeAction }),
        [executeAction, props.client],
    );
    // The administration API this screen reads is behind the same server
    // feature as public ingress, so an unavailable server has nothing to
    // administer and the read would only surface as a load failure.
    const webhooksAvailable = useFeatureEnabled('plugins.webhooks');
    const privateBrokerAvailable = usePrivateBrokerAvailable(scope?.serverId,
        webhooksAvailable && scope !== null && readInstalledBrokerClient() !== null);
    const classifyRelease = useActivePluginAccountAvailabilityReleaseClassifier();
    const { status, loading, loadingMore, error, refresh, loadMore, acknowledgeDelivery, acknowledgeEndpoint } =
        useWebhookAdministrationStatus(client, scope, webhooksAvailable, privateBrokerAvailable);
    const githubReturn = useGithubHomeAppReturn(client.executeAction, webhooksAvailable && binding !== null, scope);
    const [retainedItemKeys, setRetainedItemKeys] = React.useState<readonly string[]>([]);
    const onRetentionChange = React.useCallback((key: string, retained: boolean) => {
        setRetainedItemKeys(current => current.includes(key) === retained ? current
            : retained ? [...current, key] : current.filter(value => value !== key));
    }, []);
    const rows = React.useMemo<readonly WebhookStatusRow[]>(() => status ? [
        ...status.endpoints.map(endpoint => ({ kind: 'endpoint' as const, key: endpoint.webhookEndpointId, endpoint })),
        ...status.deadLetters.map(delivery => ({ kind: 'delivery' as const, key: delivery.deliveryId, delivery })),
    ] : [], [status?.endpoints, status?.deadLetters]);
    const statusCurrent = !loading && !error;
    const renderRow = React.useCallback(({ item }: Readonly<{ item: WebhookStatusRow }>) => item.kind === 'endpoint' ? (
        <WebhookEndpointSection endpoint={item.endpoint} scope={scope} statusCurrent={statusCurrent}
            client={client} classifyRelease={classifyRelease} refresh={refresh} onAcknowledged={acknowledgeEndpoint}
            onRetentionChange={onRetentionChange} privateBrokerAvailable={privateBrokerAvailable} privateCredentialAction={privateCredentialAction} />
    ) : (
        <WebhookDeadLetterSection delivery={item.delivery} statusCurrent={statusCurrent}
            client={client} refresh={refresh} onAcknowledged={acknowledgeDelivery} onRetentionChange={onRetentionChange} />
    ), [scope, statusCurrent, client, classifyRelease, refresh, acknowledgeEndpoint, acknowledgeDelivery, onRetentionChange, privateBrokerAvailable, privateCredentialAction]);
    const rowExtraData = React.useMemo(() => ({ scope, statusCurrent, client, classifyRelease, privateBrokerAvailable }),
        [scope, statusCurrent, client, classifyRelease, privateBrokerAvailable]);

    if (!webhooksAvailable) {
        return (
            <ItemList style={{ paddingTop: 0 }} testID="settings.plugins.webhooks.screen">
                <SettingsPageHeader description={t('settingsPlugins.webhookAdministration.footer')} />
                <ItemGroup>
                    <Item
                        testID="settings.plugins.webhooks.unavailable"
                        title={t('settingsPlugins.webhookAdministration.unavailableTitle')}
                        subtitle={t('settingsPlugins.webhookAdministration.unavailableSubtitle')}
                        mode="info"
                        showChevron={false}
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    return (
        <VirtualizedItemList
            testID="settings.plugins.webhooks.screen"
            data={rows}
            keyExtractor={webhookStatusRowKey}
            renderItem={renderRow}
            extraData={rowExtraData}
            retainedItemKeys={retainedItemKeys}
            ListHeaderComponent={(
                <>
                    <SettingsPageHeader
                        description={t('settingsPlugins.webhookAdministration.footer')}
                        actions={(
                            <SectionActionButton
                                testID="settings.plugins.webhooks.refresh"
                                title={t('common.refresh')}
                                icon="arrows-clockwise"
                                onPress={() => { void refresh(); }}
                                loading={loading}
                            />
                        )}
                    />
                    {githubReturn ? (
                        <ItemGroup>
                            <Item
                                testID={`settings.plugins.webhooks.githubHomeApp.${githubReturn.kind}`}
                                title={t(githubReturn.kind === 'connected' ? 'settingsPlugins.eventAutomationComposer.githubHomeApp.returned'
                                    : githubReturn.kind === 'failed' ? 'settingsPlugins.eventAutomationComposer.githubHomeApp.notConnected'
                                        : githubReturn.kind === 'back' ? 'settingsPlugins.eventAutomationComposer.githubHomeApp.backFromGithub'
                                        : 'settingsPlugins.eventAutomationComposer.githubHomeApp.finishing')}
                                subtitle={githubReturn.kind === 'connected' ? t('settingsPlugins.eventAutomationComposer.githubHomeApp.returnedBody')
                                    : githubReturn.kind === 'failed' ? resolveGithubHomeAppFailureCopy(githubReturn.code) : undefined}
                                titleLines={0}
                                subtitleLines={0}
                                loading={githubReturn.kind === 'finishing'}
                                mode="info"
                                showChevron={false}
                            />
                        </ItemGroup>
                    ) : null}
                    {error && !loading ? (
                        <ItemGroup>
                            <Item
                                testID="settings.plugins.webhooks.loadError"
                                title={t('settingsPlugins.webhookAdministration.loadError')}
                                detail={t('common.retry')}
                                onPress={() => { void refresh(); }}
                                showChevron={false}
                            />
                        </ItemGroup>
                    ) : null}
                    {!loading && !error && status?.endpoints.length === 0 ? (
                        <ItemGroup title={t('settingsPlugins.webhookAdministration.endpointsTitle')}>
                            <Item
                                title={t('settingsPlugins.webhookAdministration.emptyTitle')}
                                subtitle={t('settingsPlugins.webhookAdministration.emptySubtitle')}
                                mode="info"
                                showChevron={false}
                            />
                        </ItemGroup>
                    ) : null}
                </>
            )}
            ListFooterComponent={status?.nextEndpointCursor ? (
                <ItemGroup>
                    <Item testID="settings.plugins.webhooks.loadMore" title={t('common.loadMore')}
                        onPress={() => { void loadMore(); }} loading={loadingMore}
                        disabled={loading || loadingMore} showChevron={false} />
                </ItemGroup>
            ) : null}
        />
    );
});

function webhookStatusRowKey(row: WebhookStatusRow): string {
    return row.key;
}
