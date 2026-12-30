import * as React from 'react';
import { filterRelayAccessProviderDescriptors, parseRelayAccessConfig } from '@happier-dev/cli-common/relayAccess/catalog';
import { accessProviderRefsEqualV1, type AccessProviderSelectionV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import { deriveActionInputHints } from '@happier-dev/protocol/actions/schemaInputHints';
import { isRecord } from '@happier-dev/protocol/common/records';
import { resolveEffectiveInputFields, seedInputByFieldHints, type InputHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { MachineHomeRelayTargetV1Schema, MachineReachabilityInspectResultV1Schema, type MachineHomeRelayTargetV1 } from '@happier-dev/protocol/machines/reachability/actionsV1';
import type { RelayAccessTaskSnapshotV1 } from '@happier-dev/protocol/system/tasks/relayAccessConfigV1';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { buildHomeRelayInspectInput, inspectMachineHomeRelay } from '@/components/machines/security/network/networkActions';
import { useMachineNetworkReview } from '@/components/machines/security/network/useMachineNetworkReview';
import { useScopedActionRun } from '@/components/machines/security/useScopedActionRun';
import { relayAccessConfigStepCatalog } from '@/components/onboarding/steps/relayAccess/relayAccessConfigStepCatalog';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { buildSessionActionFieldOptionsResolver } from '@/components/sessions/actions/sessionActionFieldOptions';
import { MachineSelector } from '@/components/sessions/new/components/MachineSelector';
import { ConnectedAccountConfigurationSecretField } from '@/components/settings/connectedServices/account/ConnectedAccountConfigurationSecretField';
import { RelayAccessCredentialFields } from '@/components/settings/server/relayAccess/RelayAccessCredentialFields';
import { relayAccessProviderUiCatalog } from '@/components/settings/server/relayAccess/relayAccessUiCatalog';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { useMachineListForServer } from '@/sync/store/hooks';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolvePreferredPublicReleaseRingLabelForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

const SECTIONS = ['familiesById.accessProviders', 'familiesById.pluginUi'] as const;
const EMPTY_MACHINES = [] as const;
const configFieldOptions = buildSessionActionFieldOptionsResolver({});
const RELAY_CHANNELS: readonly Readonly<{ id: MachineHomeRelayTargetV1['channel']; title: string }>[] = [
    { id: 'stable', title: 'Stable' }, { id: 'preview', title: 'Preview' }, { id: 'dev', title: 'Dev' },
];

/** The app's own channel when a Relay can run on it. Alpha has no Relay runtime, so it starts on Stable. */
function readInitialRelayChannel(): MachineHomeRelayTargetV1['channel'] {
    const appChannel = resolvePreferredPublicReleaseRingLabelForCurrentApp();
    return RELAY_CHANNELS.find(entry => entry.id === appChannel)?.id ?? 'stable';
}

/** Pick an enrolled Machine in this Account before mounting a Relay Action consumer. */
export function HomeRelayManageSection(props: Readonly<{ serverId: string; disabled: boolean }>) {
    const machines = useMachineListForServer(props.serverId) ?? EMPTY_MACHINES;
    const [machineId, setMachineId] = React.useState<string | null>(null);
    const selected = machines.find(machine => machine.id === machineId) ?? null;
    return <ItemGroup title={t('homeGovernance.reach.relayManage')}>
        <MachineSelector presentation="dropdown" dropdownInCallerSection serverId={props.serverId} machines={machines}
            selectedMachine={selected} dropdownTitle={t('homeGovernance.reach.relayHostingMachine')}
            dropdownSubtitle={t('homeGovernance.reach.relayHostingMachineHelp')} dropdownTestID="home-relay-hosting-machine"
            disableOfflineMachines onSelect={machine => setMachineId(machine.id)} />
        {selected ? <HomeRelayMachineControls key={selected.id} serverId={props.serverId} machineId={selected.id} disabled={props.disabled} /> : null}
    </ItemGroup>;
}

function HomeRelayMachineControls(props: Readonly<{ serverId: string; machineId: string; disabled: boolean }>) {
    const target = React.useMemo(() => ({ serverId: props.serverId, machineId: props.machineId }), [props.serverId, props.machineId]);
    const router = useRouter();
    const openApproval = (approval: ActionApprovalContinuation) => router.push(buildApprovalHref(approval.artifactId, props.serverId) as never);
    const [channel, setChannel] = React.useState(readInitialRelayChannel);
    const [mode, setMode] = React.useState<'user' | 'system'>('user');
    const relay = React.useMemo(() => MachineHomeRelayTargetV1Schema.parse({ channel, mode }), [channel, mode]);
    const [snapshot, setSnapshot] = React.useState<RelayAccessTaskSnapshotV1 | null>(null);
    const [readFailure, setReadFailure] = React.useState<string | null>(null);
    const [readApproval, setReadApproval] = React.useState<ActionApprovalContinuation | null>(null);
    const { run, abort, inFlight, lifetime } = useScopedActionRun(props.serverId);
    const { review, prepare, apply, cancel } = useMachineNetworkReview(target);
    const { inputs } = useDaemonMergedProjectionInputs({ ...target, accountLifetime: lifetime, enabled: !!lifetime, sections: SECTIONS });
    const locale = usePreferredLanguage();
    const allowTailscale = useFeatureEnabled('setup.relayAccess.allowTailscale', { scopeKind: 'spawn', serverId: props.serverId });
    const allowCloudflareTunnel = useFeatureEnabled('setup.relayAccess.allowCloudflareTunnel', { scopeKind: 'spawn', serverId: props.serverId });
    const choices = React.useMemo(() => {
        const localize = createPluginLocalizedTextResolver({ locale, projection: inputs?.pluginUiProjection });
        return [
        ...filterRelayAccessProviderDescriptors({ allowTailscale, allowCloudflareTunnel })
            .filter(entry => entry.definition.targets.includes('homeRelay'))
            .map(entry => {
                const presentation = relayAccessProviderUiCatalog[entry.id];
                return { id: entry.id, provider: entry.provider, definition: entry.definition, descriptor: entry,
                    title: presentation ? t(presentation.titleKey) : entry.title,
                    // Its declared fields only: what else a saved configuration holds stays as it is.
                    inputHints: { fields: (relayAccessConfigStepCatalog[entry.id]?.fields ?? []).map(field => ({
                        path: field.id, title: field.label, widget: 'text' as const, required: true })) } satisfies InputHints };
            }),
        ...Object.values(inputs?.pluginProjectionV2?.familiesById.accessProviders?.entriesById ?? {})
            .filter(entry => entry.definition.targets.includes('homeRelay') && entry.definition.actions.configure)
            .map(entry => ({ id: entry.id, provider: { pluginId: entry.pluginId, localId: entry.definition.id },
                definition: entry.definition, descriptor: null, title: localize(entry.pluginId, entry.definition.title),
                inputHints: deriveActionInputHints(entry.definition.configSchema, undefined) })),
        ];
    }, [allowCloudflareTunnel, allowTailscale, inputs?.pluginProjectionV2, inputs?.pluginUiProjection, locale]);
    const [choiceId, setChoiceId] = React.useState<string | null>(null);
    const [configuration, setConfiguration] = React.useState<Record<string, unknown>>({});
    const [credentialRefs, setCredentialRefs] = React.useState<AccessProviderSelectionV1['credentialRefs']>([]);
    const [hostname, setHostname] = React.useState('');
    const [invalid, setInvalid] = React.useState(false);
    const choice = choices.find(entry => entry.id === choiceId);
    const current = snapshot?.selection;
    const currentTitle = current ? choices.find(entry => accessProviderRefsEqualV1(entry.provider, current.provider))?.title ?? snapshot?.providerId : undefined;
    const preparing = review.kind === 'preparing' || review.kind === 'applying';
    const busy = props.disabled || !lifetime || preparing;

    const cancelReviewOnEdit = () => {
        if (review.kind === 'review') cancel();
    };

    const refresh = React.useCallback(async () => {
        if (!lifetime || inFlight()) return;
        setReadFailure(null);
        setReadApproval(null);
        const result = await run('machines.reachability.inspect', buildHomeRelayInspectInput(target, relay),
            (signal, admitted) => inspectMachineHomeRelay(target, relay, { signal, expectedAccountId: admitted.scope.accountId }), setReadApproval);
        if (!result) return;
        setReadApproval(null);
        if (!result.ok) {
            setReadFailure(resolveActionExecutionErrorMessage(result, t('homeGovernance.reach.relayUnavailable')));
            return;
        }
        const parsed = MachineReachabilityInspectResultV1Schema.safeParse(result.result);
        if (parsed.success && parsed.data.relayAccess) setSnapshot(parsed.data.relayAccess);
        else setReadFailure(t('homeGovernance.reach.relayUnavailable'));
    }, [inFlight, lifetime, relay, run, target]);
    React.useEffect(() => {
        setSnapshot(null);
        void refresh();
        return abort;
    }, [abort, refresh]);
    React.useEffect(() => {
        if (review.kind === 'settled' && review.result.relayAccess) setSnapshot(review.result.relayAccess);
    }, [review]);

    const inspectChange = (selection: AccessProviderSelectionV1 | null, address = hostname.trim()) => {
        setInvalid(false);
        void prepare({ kind: 'homeRelay', relay, selection, ...(address && selection ? { hostname: address } : {}) });
    };
    const inspectConfiguration = () => {
        if (!choice) return;
        // Builtin fields go through the one form owner that trims them.
        const declared = choice.descriptor ? relayAccessConfigStepCatalog[choice.id]?.normalizeDraft(Object.fromEntries(
            Object.entries(configuration).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : []))) : undefined;
        const config: Record<string, unknown> = Object.fromEntries(
            Object.entries({ ...configuration, ...declared }).filter(([, value]) => value !== undefined));
        const selection = parseRelayAccessConfig({ provider: choice.provider, config, credentialRefs }, [choice]);
        // A provider that is configured with its own hostname answers there; it is not asked for twice.
        if (selection) inspectChange(selection, !current && typeof config.hostname === 'string' ? config.hostname : undefined);
        else setInvalid(true);
    };
    const approval = (review.kind === 'preparing' || review.kind === 'applying') ? review.approval : readApproval;
    const details = snapshot?.status.details;
    const approvalUrl = details && typeof details === 'object' && 'approvalUrl' in details && typeof details.approvalUrl === 'string'
        ? details.approvalUrl : null;
    const addressIsPublic = details && typeof details === 'object' && 'code' in details && details.code === 'tailscale_funnel_open';

    return <ItemGroup testID="home-relay-selected-controls" surface="none">
        <ValueFieldSelect testID="home-relay-channel" label={t('homeGovernance.reach.relayChannel')} selectedId={channel}
            items={RELAY_CHANNELS}
            onSelect={id => { const next = RELAY_CHANNELS.find(entry => entry.id === id); if (next) { cancel(); setChannel(next.id); } }} disabled={preparing} />
        <ValueFieldSelect testID="home-relay-mode" label={t('homeGovernance.reach.relayMode')} selectedId={mode}
            items={[{ id: 'user', title: t('homeGovernance.reach.relayModeUser') }, { id: 'system', title: t('homeGovernance.reach.relayModeSystem') }]}
            onSelect={id => { if (id === 'user' || id === 'system') { cancel(); setMode(id); } }} disabled={preparing} />
        {readFailure ? <SurfaceStateCard kind="error" size="line" title={readFailure} action={{ label: t('common.retry'), onPress: refresh }} /> : null}
        {!snapshot && !readFailure && !approval ? <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /> : null}
        {snapshot ? <Item title={currentTitle ?? (snapshot.status.state === 'disabled' ? t('homeGovernance.reach.relayDisabled') : t('homeGovernance.reach.accessMethod'))}
            subtitle={!addressIsPublic && snapshot.status.state !== 'enabled' && (snapshot.configured || snapshot.status.state !== 'disabled')
                ? t(`homeGovernance.reach.relayStatus.${snapshot.status.state}`) : undefined}
            detail={snapshot.status.shareUrl ?? undefined} mode="info" showChevron={false} /> : null}
        {addressIsPublic ? <SurfaceStateCard kind="error" size="line" title={t('homeGovernance.reach.relayAddressPublic')} /> : null}
        {approvalUrl ? <SectionActionButton title={t('homeGovernance.reach.relayAuthorize')}
            onPress={() => { void requestOpenExternalUrl(approvalUrl); }} /> : null}
        {approval ? <ActionApprovalPendingNotice message={t('machineDetailPage.network.approvalWaiting')} onOpenApproval={() => openApproval(approval)} /> : null}
        {snapshot ? <>
            <ValueFieldSelect testID="home-relay-provider" label={t('homeGovernance.reach.accessMethod')} selectedId={choiceId}
                items={current ? choices.filter(entry => accessProviderRefsEqualV1(entry.provider, current.provider)) : choices}
                placeholder={t('homeGovernance.reach.relayChooseProvider')}
                onSelect={id => { cancel(); setChoiceId(id); setInvalid(false);
                    const next = current && choices.find(entry => entry.id === id && accessProviderRefsEqualV1(entry.provider, current.provider));
                    setConfiguration(seedInputByFieldHints({ inputHints: choices.find(entry => entry.id === id)?.inputHints },
                        next && isRecord(current?.config) ? current.config : {}));
                    setCredentialRefs(next && current ? current.credentialRefs : []);
                }} disabled={busy} />
            {choice ? <>
                {choice.inputHints?.fields.length ? <SectionContentRow><ActionInputFields
                    fields={resolveEffectiveInputFields({ inputHints: choice.inputHints }, configuration)} input={configuration}
                    editable={!busy} resolveFieldOptions={configFieldOptions} resolveFieldTestID={field => `home-relay-config:${field.path}`}
                    onPatch={patch => {
                        cancelReviewOnEdit();
                        setConfiguration(value => ({ ...value, ...patch }));
                    }} /></SectionContentRow> : null}
                {choice.descriptor ? <RelayAccessCredentialFields key={choice.id} descriptor={choice.descriptor} value={credentialRefs}
                    accountScope={lifetime?.scope ?? null} disabled={busy} testIDPrefix="home-relay" onChange={refs => {
                        cancelReviewOnEdit();
                        setCredentialRefs(refs);
                    }} />
                    : choice.definition.credentialPurposes.map(({ purpose }) => {
                        const selected = credentialRefs.find(entry => entry.purpose === purpose)?.credentialRef;
                        const secret = selected?.kind === 'savedSecret'
                            ? { ref: selected.ref, resourceRevision: selected.resourceRevision } : null;
                        return <ConnectedAccountConfigurationSecretField key={`${choice.id}:${purpose}`} testIDPrefix="home-relay-credential"
                            fieldId={purpose} title={purpose} description="" secretRef={secret?.ref ?? null} selection={secret}
                            accountLifetime={lifetime ?? undefined} disabled={busy} invalid={false} errorId={`home-relay-credential:${purpose}:error`}
                            onChange={next => {
                                cancelReviewOnEdit();
                                setCredentialRefs(refs => [...refs.filter(entry => entry.purpose !== purpose),
                                    ...(next ? [{ purpose, credentialRef: { kind: 'savedSecret' as const, ...next } }] : [])]);
                            }} />;
                    })}
                {!current && choice.definition.https?.hostname !== 'providerAssigned' && !choice.inputHints?.fields.some(field => field.path === 'hostname') ? <FieldTextInput
                    accessibilityLabel={t('settings.relayAccess.fields.hostnameLabel')} placeholder={t('settings.relayAccess.fields.hostnameLabel')}
                    value={hostname} onChangeText={value => {
                        cancelReviewOnEdit();
                        setHostname(value);
                    }} autoCapitalize="none" editable={!busy} /> : null}
                <SectionActionButton testID="home-relay-review" title={t('homeGovernance.overviewPage.review')} onPress={inspectConfiguration} disabled={busy} />
            </> : null}
            {current ? <SectionActionButton testID="home-relay-disable" title={t('homeGovernance.reach.relayDisable')}
                onPress={() => inspectChange(null)} disabled={busy} /> : null}
        </> : null}
        {invalid ? <SurfaceStateCard kind="error" size="line" title={t('homeGovernance.reach.relayInvalidSelection')} /> : null}
        {review.kind === 'settled' && review.result.status === 'outcome_unknown'
            ? <SurfaceStateCard kind="error" size="line" title={t('homeGovernance.reach.relayStatus.unknown')}
                action={{ label: t('common.retry'), onPress: () => { cancel(); void refresh(); } }} /> : null}
        {review.kind === 'failed' ? <SurfaceStateCard kind="error" size="line" title={review.failure.errorCode === 'tailscale_root_slot_conflict'
            ? t('homeGovernance.reach.relayAddressShared')
            : review.failure.errorCode === 'tailscale_funnel_open' ? t('homeGovernance.reach.relayAddressPublic')
            : review.failure.errorCode === 'tailscale_not_running' ? t('localServices.publicPreview.temporary.tailscaleNotRunning')
            : resolveActionExecutionErrorMessage(review.failure, t('homeGovernance.reach.relayUnavailable'))} /> : null}
        {review.kind === 'review' && review.plan.basis.change.kind === 'homeRelay' ? <>
            <Item title={review.plan.basis.change.selection ? t('homeGovernance.reach.relayConfigure') : t('homeGovernance.reach.relayDisable')}
                detail={review.plan.basis.homeRelay?.route.hostname} mode="info" showChevron={false} />
            <SectionActionButton testID="home-relay-apply" title={t('common.apply')} onPress={apply} disabled={busy} />
            <SectionActionButton title={t('common.cancel')} onPress={cancel} />
        </> : null}
    </ItemGroup>;
}
