import * as React from 'react';
import { resolveHomeCloudBundledAgentId } from '@happier-dev/agents/runtime/identity/routing';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedHostedCredentialListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { isHostedWorkerConsentAllowedOnE2eeAccount } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readHomeSentenceName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { randomUUID } from '@/platform/randomUUID';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { createSavedSecretResourcesWithCatalogMutation, updateSavedSecretResource, type SavedSecretAdmittedMutationExecute } from '@/sync/ops/settings/savedSecretResourceOperations';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { t, tLoose } from '@/text';
import { useConnectedAccountTestConnection } from './useConnectedAccountTestConnection';
import { isConnectedAccountSignedOut, parseDisplayableCredentialHealthStatus } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';
import type { ConnectedServiceId} from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { useQualifiedConnectedAccountQuota } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';

import { useConnectedServicesAgents } from '../model/useConnectedServicesAgents';
import { useAgentDefaultChoices } from '../defaults/useAgentDefaultChoices';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';
import { AccountDetailFactsSections, AccountDetailUsedBySection, AccountDetailWorksOnSection } from './AccountDetailSections';
import { QualifiedAccountDetailView, type QualifiedAccountDetailViewProps } from './QualifiedAccountDetailView';
import { QualifiedAccountProviderUsage } from './QualifiedAccountProviderUsage';
import { ConnectedAccountUsageReadsRows } from '../consent/ConnectedAccountUsageReadsRows';
import { projectConnectedAccountSubscriptionFacts, resolveConnectedAccountAccessMode } from '../model/resolveConnectedAccountAccessMode';

const HOME_CLOUD_SESSION_CONSENT = { service: 'always_on', purpose: 'cloud_session' } as const;

type HomeCloudConsentPin = Readonly<{ resourceId: string; revision: number }>;

function showHomeCloudConsentFailure(failure?: { code: string; actionFailure?: ActionExecuteFailure }, reason?: string) {
    const code = failure?.code ?? reason ?? null;
    if (isActionApprovalDeclinedErrorCode(code)) return;
    if (code === 'account_mode_mismatch') {
        alertActionFailure({ code, reason: t('connectedServicesSettings.homeCloudConsentEncrypted') });
        return;
    }
    alertActionFailure({
        code,
        reason: t('secrets.catalog.operationFailed'),
        requestId: failure?.actionFailure?.requestId,
        failureCause: failure?.actionFailure?.failureCause,
    });
}

function useHomeCloudConsent(serverId: string | undefined, account: QualifiedConnectedAccountRef) {
    const { agentEntries } = useConnectedServicesAgents({ agents: 'cached' });
    const presented = useLayoutPresentationActive();
    const serviceKey = buildQualifiedPluginContributionKey(account.service);
    const eligible = Boolean(serverId) && agentEntries.some(agent =>
        agent.cloudSession === true && resolveHomeCloudBundledAgentId(agent.identity) !== null
        && agent.connectedAccounts.some(purpose => purpose.materializationKinds?.includes('httpHeaders')
            && buildQualifiedPluginContributionKey(purpose.service) === serviceKey));
    const execution = useMountedActionExecution(eligible ? serverId : null);
    const { binding, executeCaptured } = execution;
    const mode = usePluginSurfaceAccountEncryptionMode({ accountLifetime: binding });
    const permitted = mode.status === 'ready' && (mode.mode === 'plain'
        || isHostedWorkerConsentAllowedOnE2eeAccount(HOME_CLOUD_SESSION_CONSENT));
    const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
    const [loaded, setLoaded] = React.useState<{
        binding: NonNullable<typeof binding>;
        account: QualifiedConnectedAccountRef;
        attempt: number;
        pins: readonly HomeCloudConsentPin[] | null;
        cloudSelection?: 'ambiguous';
    }>();
    const snapshot = loaded && loaded.binding === binding && loaded.account === account && loaded.attempt === attempt ? loaded : null;
    const signalRef = React.useRef<AbortSignal | null>(null);
    const pending = React.useRef<AbortSignal | null>(null);
    const [busy, setBusy] = React.useState<AbortSignal | null>(null);

    React.useEffect(() => {
        if (!binding || !presented || !permitted) return;
        const controller = new AbortController();
        const { signal } = controller;
        signalRef.current = signal;
        const retirement = binding.onRetire(() => controller.abort());
        void (async () => {
            const result = await executeCaptured(binding, SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1,
                { purpose: HOME_CLOUD_SESSION_CONSENT.purpose, ref: account }, { signal });
            if (!signal.aborted && binding.isCurrent()) {
                const parsed = result.ok ? SharedHostedCredentialListOutputV1Schema.safeParse(result.result) : null;
                setLoaded({ binding, account, attempt, pins: parsed?.success ? parsed.data.resources : null,
                    cloudSelection: parsed?.success ? parsed.data.cloudSelection : undefined });
            }
        })().catch(() => {
            if (!signal.aborted && binding.isCurrent()) setLoaded({ binding, account, attempt, pins: null });
        });
        return () => {
            retirement.dispose();
            controller.abort();
            if (signalRef.current === signal) signalRef.current = null;
        };
    }, [account, attempt, binding, executeCaptured, permitted, presented]);

    async function change() {
        const signal = signalRef.current;
        if (!snapshot?.pins || !binding || !signal || signal.aborted || pending.current === signal || !binding.isCurrent()) return;
        const current = () => !signal.aborted && binding.isCurrent();
        const executeAdmittedMutation: SavedSecretAdmittedMutationExecute = async params => {
            const result = await executeCaptured(binding, params.actionId, params.input, { signal });
            const outcome = classifyHomeActionOutcome(result, params.actionId);
            if (outcome.kind === 'failed') return outcome;
            if (outcome.kind === 'completed') {
                const parsed = params.outputSchema ? params.outputSchema.parse(outcome.result) : params.parse(outcome.result);
                return { kind: 'succeeded', value: parsed };
            }
            return { kind: 'failed', failure: { kind: 'invalid', code: null, retryable: false } };
        };
        pending.current = signal;
        setBusy(signal);
        try {
            if (snapshot.pins.length > 0) {
                for (const pin of snapshot.pins) {
                    const result = await updateSavedSecretResource({ scope: binding.scope, resourceId: pin.resourceId,
                        expectedRevision: pin.revision, withdrawHostedWorkerConsent: HOME_CLOUD_SESSION_CONSENT, executeAdmittedMutation });
                    if (!current()) return;
                    if (!result.ok) {
                        showHomeCloudConsentFailure(result.failure, result.reason);
                        retry();
                        return;
                    }
                }
                setLoaded({ binding, account, attempt, pins: [] });
                return;
            }

            const resource = {
                id: randomUUID(), name: t('connectedServicesSettings.homeCloudConsentTitle'), kind: 'token' as const,
                source: { kind: 'qualified-connected-account' as const, ref: account },
                hostedWorkerConsents: [HOME_CLOUD_SESSION_CONSENT],
            };
            const save = (acceptedTerms = false) => createSavedSecretResourcesWithCatalogMutation({
                scope: binding.scope, referenceScope: 'resources', resources: [resource], executeAdmittedMutation,
                ...(acceptedTerms ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
            });
            let result = await save();
            if (!current()) return;
            if (!result.ok && result.failure?.code === 'terms_acceptance_required') {
                const accepted = await requestHostedTermsAcceptance(signal, tLoose('settingsAccount.nativePassword.cloudHostedSecretTermsConsent'));
                if (!accepted || !current()) return;
                result = await save(true);
            }
            if (!current()) return;
            if (!result.ok && result.reason === 'outcome_unknown' && result.verifyOutcome) {
                result = await result.verifyOutcome();
                if (!current()) return;
            }
            if (result.ok) {
                setLoaded({ binding, account, attempt, pins: [{ resourceId: resource.id, revision: 1 }] });
                return;
            }
            if (result.reason === 'changed') {
                retry();
                return;
            }
            showHomeCloudConsentFailure(result.failure, result.reason);
            if (result.reason === 'outcome_unknown') retry();
        } catch {
            if (current()) showHomeCloudConsentFailure();
        } finally {
            if (pending.current === signal) pending.current = null;
            setBusy(previous => previous === signal ? null : previous);
        }
    }

    return {
        eligible, execution, mode, permitted, snapshot, retry, change,
        pending: busy !== null && busy === signalRef.current,
        home: binding ? readHomeSentenceName(binding.scope.serverId) : '',
    };
}

/**
 * The live account detail (lab `csvc` D1/D2): the presentational view with its identity through the one
 * privacy presenter, the plan from the account's usage record, ★ the per-agent default choices, and the
 * usage, subscription, resets, used-by and works-on sections read by their own leaves.
 */
export const QualifiedAccountDetail = React.memo(function QualifiedAccountDetail(
    props: Omit<QualifiedAccountDetailViewProps, 'planLabel' | 'agentDefaults' | 'usageSection' | 'renderUsedBy' | 'worksOnSection' | 'testConnection' | 'providerEmail' | 'providerAccountId'> & Readonly<{
        identity: Readonly<{ email: string | null; accountId: string | null }>;
        legacyServiceId: ConnectedServiceId | null;
        serverId?: string;
        testConnectionMachineId?: string;
        machineId?: string | null;
        providerUsageProfile?: Pick<QualifiedConnectedAccountProfileV4, 'ref' | 'credentialRevision' | 'configurationRevision' | 'kind'>;
    }>,
) {
    const connectionTest = useConnectedAccountTestConnection({ serverId: props.serverId, account: props.account, machineId: props.testConnectionMachineId });
    const quota = useQualifiedConnectedAccountQuota(props.account, { refreshMachineId: props.machineId });
    const subscription = quota.snapshot?.subscription ?? null;
    const accessMode = props.accessMode ?? resolveConnectedAccountAccessMode(null, subscription);
    const subscriptionFacts = projectConnectedAccountSubscriptionFacts(accessMode, {
        planLabel: quota.snapshot?.planLabel ?? null, subscription,
    });
    const target = React.useMemo<QualifiedConnectedAccountPurposeBindingTargetV1>(
        () => ({ kind: 'account', account: props.account }),
        [props.account],
    );
    const agentDefaults = useAgentDefaultChoices(target);
    const signedOut = isConnectedAccountSignedOut(parseDisplayableCredentialHealthStatus(props.status));
    const authenticationMachineName = useServerScopedMachineLabel(
        props.serverId,
        props.authenticationProvenance?.machine.machineId,
    );
    const cloud = useHomeCloudConsent(props.serverId, props.account);
    const cloudGranted = Boolean(cloud.snapshot?.pins?.length);
    const cloudReadFailed = cloud.snapshot?.pins === null || cloud.mode.status === 'unavailable';
    return (
        <>
        <ConnectedAccountActionApprovalNotice execution={agentDefaults.execution} testID="connected-account-default-approval-pending" />
        <ConnectedAccountActionApprovalNotice execution={connectionTest.execution} testID="connected-account-test-approval-pending" />
        <QualifiedAccountDetailView
            {...props}
            testConnection={connectionTest.control}
            providerEmail={props.identity.email}
            providerAccountId={props.identity.accountId}
            authenticationMachineName={authenticationMachineName}
            accessMode={accessMode}
            planLabel={subscriptionFacts.planLabel}
            agentDefaults={agentDefaults}
            onRefresh={quota.canRefresh ? () => { void quota.refresh(); } : undefined}
            refreshing={quota.refreshing}
            usageSection={(
                <>
                    <AccountDetailFactsSections
                        account={props.account}
                        accessMode={accessMode}
                        legacyServiceId={props.legacyServiceId}
                        serviceLabel={props.serviceLabel}
                        signedOut={signedOut}
                        machineId={props.machineId}
                    />
                    <ConnectedAccountUsageReadsRows account={props.account} serverId={props.serverId} />
                    {cloud.eligible && cloud.execution.binding ? (
                        <ItemGroup>
                            <Item
                                testID="qualified-account-detail:home-cloud-consent"
                                title={t('connectedServicesSettings.homeCloudConsentTitle')}
                                subtitle={cloud.mode.status === 'ready' && !cloud.permitted
                                    ? t('connectedServicesSettings.homeCloudConsentEncrypted')
                                    : cloudReadFailed || cloud.snapshot?.cloudSelection === 'ambiguous' ? t('common.unavailable')
                                        : cloudGranted ? t('connectedServicesSettings.homeCloudConsentGranted', { home: cloud.home })
                                            : t('connectedServicesSettings.homeCloudConsentDisclosure', { home: cloud.home })}
                                mode="info"
                                showChevron={false}
                                rightElement={cloudReadFailed ? (
                                    <RoundButton size="small" display="secondary" title={t('common.retry')}
                                        onPress={cloud.mode.status === 'unavailable' ? cloud.mode.retry : cloud.retry} />
                                ) : cloud.snapshot?.pins ? (
                                    <RoundButton testID={`qualified-account-detail:home-cloud-consent:${cloudGranted ? 'withdraw' : 'allow'}`}
                                        size="small" display="secondary" loading={cloud.pending} disabled={cloud.pending}
                                        title={t(cloudGranted ? 'connectedServicesSettings.homeCloudConsentWithdraw' : 'connectedServicesSettings.homeCloudConsentAllow')}
                                        onPress={() => { void cloud.change(); }} />
                                ) : undefined}
                                rightElementOutsidePressable
                            />
                            <ConnectedAccountActionApprovalNotice execution={cloud.execution} testID="connected-account-cloud-approval-pending" />
                        </ItemGroup>
                    ) : null}
                    {!signedOut && props.providerUsageProfile && props.serverId ? (
                        <QualifiedAccountProviderUsage profile={props.providerUsageProfile} machineId={props.machineId ?? null}
                            serverId={props.serverId} planLabel={quota.snapshot?.planLabel ?? null} serviceLabel={props.serviceLabel} />
                    ) : null}
                </>
            )}
            renderUsedBy={(slots) => <AccountDetailUsedBySection account={props.account} {...slots} />}
            worksOnSection={<AccountDetailWorksOnSection />}
        />
        </>
    );
});
