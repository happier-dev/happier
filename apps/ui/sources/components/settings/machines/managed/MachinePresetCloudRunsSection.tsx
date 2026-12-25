import * as React from 'react';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { readHomeSentenceName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { allowHostedWorkerAccount, useHostedWorkerSecretChoice, type HostedWorkerSecretGrant } from '@/components/secrets/useHostedWorkerSecretChoice';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSignInNeedingDevices } from '@/hooks/server/connectedServices/useSignInNeedingDevices';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { CLOUD_RUNS_CONSENT, isCloudRunsKeyListed } from './machinePresetCloudRuns';
import { ManagedFlowSwitchLine } from './ManagedFlowSwitchLine';
import { useCloudRunsEndedByEncryption } from './usePresetsWithoutCloudRuns';

const NOTHING_CHOSEN = () => undefined;

/** The permission a form's switch asked for, made when that form is saved. `keep` is the one its preset already names. */
export function allowMachinePresetCloudRuns(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    account: QualifiedConnectedAccountRef;
    accountName: string;
    keep: HostedWorkerSecretPinV1 | null;
    shouldContinue: () => boolean;
}>): Promise<HostedWorkerSecretGrant> {
    const { accountName, ...request } = input;
    return allowHostedWorkerAccount({ ...request, consent: CLOUD_RUNS_CONSENT, name: t('machinePresets.cloudRunsSecretName', { account: accountName }) });
}

/**
 * "Allow cloud runs": whether the person's Home may use the provider account this preset names to create and start its
 * machines while their devices are off. The Saved Secret owner keeps the permission; the preset keeps which one.
 */
export function MachinePresetCloudRunsSection(props: Readonly<{
    testID: string;
    lifetime: ServerAccountScopeLifetime;
    account: QualifiedConnectedAccountRef;
    /** What the person calls that account, or its provider. */
    accountName: string;
    value: HostedWorkerSecretPinV1 | null;
    /** The person no longer has that account connected, so the Home has no key to use, whatever permission is still saved. */
    accountGone?: boolean;
    disabled?: boolean;
    /** Leads to choosing the account: another one when this is gone, or an API token when the Home can't renew the sign-in. */
    onUseToken: () => void;
    /** On a creation step it is one switch line under "Also save as a preset"; the preset's own page gives it a section. */
    presentation?: 'flow';
}> & (Readonly<{
    /** The press itself gives the permission. */
    onChange: (next: HostedWorkerSecretPinV1 | null) => void;
    atSave?: never;
}> | Readonly<{
    onChange?: never;
    /** In a form the switch only remembers the wish; its Save gives the permission (`allowMachinePresetCloudRuns`). */
    atSave: Readonly<{ wanted: boolean; failed: string | null; onChange: (wanted: boolean) => void }>;
}>)) {
    const { value, atSave } = props;
    const { read, retry, allow, saving, saveFailed, sessionsEndToEndEncrypted } = useHostedWorkerSecretChoice({
        lifetime: props.lifetime, consent: CLOUD_RUNS_CONSENT, account: props.account, value, onChange: props.onChange ?? NOTHING_CHOSEN,
        discloseSessionEncryption: true,
    });
    const { binding } = useServerCredentialAccountScopeBinding(props.lifetime.scope.serverId);
    const signInEnds = useSignInNeedingDevices(binding, sessionsEndToEndEncrypted ? props.account : null);
    const lost = value !== null && read.status === 'ready' && !isCloudRunsKeyListed(value, read.choices);
    const accountGone = props.accountGone === true;
    const allowed = (atSave ? atSave.wanted : value !== null) && !lost && !accountGone;
    const endedByEncryption = useCloudRunsEndedByEncryption(props.lifetime.scope, lost ? value : null);
    const title = t('machinePresets.cloudRuns');
    const help = t('machinePresets.cloudRunsHelp', { home: readHomeSentenceName(props.lifetime.scope.serverId), account: props.accountName });
    const disabled = props.disabled === true || accountGone || saving || !allowed && (read.status !== 'ready' || signInEnds !== null);
    const change = (next: boolean) => {
        if (atSave) atSave.onChange(next);
        else if (next) void allow(t('machinePresets.cloudRunsSecretName', { account: props.accountName }));
        else props.onChange?.(null);
    };
    const failure = accountGone ? <SurfaceStateCard testID={`${props.testID}.accountGone`} size="line" kind="unavailable"
        title={t('machinePresets.accountGone', { provider: props.accountName })}
        action={{ label: t('projects.sources.chooseAccount'), onPress: props.onUseToken }} /> : <>
        {signInEnds !== null ? <SurfaceStateCard testID={`${props.testID}.signInEnds`} size="line" kind="unavailable"
            title={t('machinePresets.cloudRunsSignInEnds', { account: signInEnds })}
            action={{ label: t('machinePresets.cloudRunsUseToken'), onPress: props.onUseToken }} /> : null}
        {lost && !saving ? <SurfaceStateCard testID={`${props.testID}.lost`} size="line" kind="unavailable"
            {...(endedByEncryption ? { title: t('machinePresets.cloudRunsEndedByEncryption'),
                ...(disabled ? {} : { action: { label: title, onPress: () => change(true) } }) }
                : { title: t('session.startFailure.cause.credential_unavailable'), diagnosticCode: 'credential_unavailable' })} /> : null}
        <CloudRunsFailure testID={props.testID} unavailable={read.status === 'failed' ? read.code : null} failed={atSave ? atSave.failed : saveFailed} retry={retry} />
    </>;
    if (props.presentation === 'flow') return <>
        <ManagedFlowSwitchLine testID={`${props.testID}.switch`} label={title} description={help} value={allowed || saving} disabled={disabled} onChange={change} />
        {failure}
    </>;
    return <ItemGroup testID={props.testID} title={t('machinePresets.cloudRunsSection')}>
        <Item testID={`${props.testID}.row`} title={title} mode="info" showChevron={false} subtitleLines={0} subtitle={help}
            rightElement={<Switch testID={`${props.testID}.switch`} accessibilityLabel={title} value={allowed || saving}
                disabled={disabled} onValueChange={change} />} />
        {failure}
    </ItemGroup>;
}

function CloudRunsFailure(props: Readonly<{ testID: string; unavailable: string | null; failed: string | null; retry: () => void }>) {
    return props.unavailable ? <SurfaceStateCard testID={`${props.testID}.unavailable`} size="line" kind="unavailable"
        title={t('machinePresets.cloudRunsUnavailable')} diagnosticCode={props.unavailable} action={{ label: t('common.retry'), onPress: props.retry }} />
        : props.failed ? <SurfaceStateCard testID={`${props.testID}.failed`} size="line" kind="error"
            title={t('machinePresets.cloudRunsFailed')} diagnosticCode={props.failed} /> : null;
}

/** The same permission as the one step before a start that waits for it: `children` draw the button, its reason and what failed. */
export function MachinePresetCloudRunsStart(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    account: QualifiedConnectedAccountRef;
    accountName: string;
    /** The start goes on with the permission the person just gave. */
    onAllowed: (pin: HostedWorkerSecretPinV1) => void;
    children: (step: Readonly<{ label: string; help: string; disabled: boolean; saving: boolean; allow: () => void; failure: React.ReactNode }>) => React.ReactNode;
}>) {
    const { read, retry, allow, saving, saveFailed } = useHostedWorkerSecretChoice({
        lifetime: props.lifetime, consent: CLOUD_RUNS_CONSENT, account: props.account, value: null, onChange: props.onAllowed,
    });
    return props.children({
        label: t('machinePresets.cloudRuns'),
        help: t('machinePresets.cloudRunsHelp', { home: readHomeSentenceName(props.lifetime.scope.serverId), account: props.accountName }),
        disabled: read.status !== 'ready', saving,
        allow: () => { void allow(t('machinePresets.cloudRunsSecretName', { account: props.accountName })); },
        failure: read.status === 'failed' || saveFailed ? <ItemGroup><CloudRunsFailure testID="managed-config.cloudRuns"
            unavailable={read.status === 'failed' ? read.code : null} failed={saveFailed} retry={retry} /></ItemGroup> : null,
    });
}
