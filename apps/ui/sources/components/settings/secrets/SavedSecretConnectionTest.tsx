import * as React from 'react';
import { VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import type { SavedSecretSourceVerifyInputV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { PluginSecretSourceFailureV1Schema, PluginSecretSourceVerifyResultV1Schema, type PluginSecretSourceFailureV1, type PluginSecretSourceVerifyResultV1 } from '@happier-dev/protocol/plugins/contributions/public-types';

import { SavedSecretVaultMachineSelector, savedSecretVaultRepairCopy, useSavedSecretVaultMachineChoice } from '@/components/secrets/vault/SavedSecretVaultFields';
import { Item } from '@/components/ui/lists/Item';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import type { SavedSecretSourceOption } from '@/sync/api/account/savedSecretCatalogPresentation';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { projectSavedSecretResourceOperationError } from '@/sync/ops/settings/savedSecretResourceOperations';
import { runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';

type Status = 'checking' | (Extract<PluginSecretSourceVerifyResultV1, { ok: true }> & Readonly<{ checkedAtMs: number }>)
    | Readonly<{ ok: false; code: string; repair?: PluginSecretSourceFailureV1['repair'] }>;

function statusCopy(status: Status | null, provider: string) {
    if (status === null || status === 'checking') return undefined;
    if (status.ok) return t(status.scope === 'vault' ? 'secretsSettings.vaultAccessVerified' : 'secretsSettings.vaultAccountVerified');
    switch (status.code) {
        case 'unsupported':
        case 'unsupported_source':
            return t('secretsSettings.vaultVerifyUnsupported');
        case 'rate_limited': return t('secretsSettings.vaultVerifyRateLimited');
        case 'access_denied':
        case 'not_found':
        case 'forbidden':
        case 'reference_forbidden':
        case 'RPC_FORBIDDEN':
            return t('secretsSettings.vaultVerifyDenied');
        case 'target_unavailable':
            return t('secretsSettings.vaultVerifyOffline');
        case 'cancelled':
            return undefined;
        default:
            return savedSecretVaultRepairCopy(provider, status.repair);
    }
}

type Subject = SavedSecretSourceVerifyInputV1['subject'];
type ConnectionTestRowProps = Readonly<{
    scope: ServerAccountScope;
    testID: string;
    disabled?: boolean;
}>;

/** A connection test is issued by the row's press handler. */
export function SavedSecretConnectionTest(props: ConnectionTestRowProps & Readonly<{
    subject: Subject | null;
    source: SavedSecretSourceOption | undefined;
    /** When the surrounding vault fields already own Machine selection, use their current selection. */
    machineId?: string | null;
}>) {
    const { scope, source, subject, testID } = props;
    const { machineId, machineChoice } = useSavedSecretVaultMachineChoice(scope, source?.machineIds, props.machineId);
    const presence = useMachinePresenceSummary(scope.serverId, machineId);
    const offline = presence.reachability === 'unreachable';
    return (
        <>
            {machineChoice ? <SavedSecretVaultMachineSelector choice={machineChoice} testID={`${testID}:machine`} disabled={props.disabled} /> : null}
            {props.machineId === undefined && !machineChoice && presence.name ? <Item mode="info" title={t('secretsSettings.vaultReadOn')}
                detail={presence.name} showChevron={false} /> : null}
            {machineId && source && subject && !offline ? <MachineConnectionTest
                key={JSON.stringify([scope.serverId, scope.accountId, machineId, subject])}
                scope={scope} subject={subject} testID={testID} disabled={props.disabled}
                machineId={machineId} machineName={presence.name ?? null} provider={source.title} /> : (
                // Why it cannot be checked is the row's status, in place of the check it replaces.
                <Item testID={testID} showChevron={false} mode="info" titleLines={0}
                    title={offline ? t('secretsSettings.vaultVerifyOffline')
                        : source?.machineIds?.length ? t('secretsSettings.verifyNotChecked') : t('secretsSettings.vaultVerifyUnavailable')} />
            )}
        </>
    );
}

function MachineConnectionTest(props: ConnectionTestRowProps & Readonly<{ subject: Subject; machineId: string; machineName: string | null; provider: string }>) {
    const { scope, machineId, subject, testID, provider } = props;
    const [status, setStatus] = React.useState<Status | null>(null);
    const pending = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => pending.current?.abort(), []);

    const testConnection = async () => {
        if (pending.current) return;
        const controller = new AbortController();
        pending.current = controller;
        setStatus('checking');
        try {
            const result = await runTeamAction({
                scope, actionId: VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1,
                input: { machineId, subject },
                signal: controller.signal, parse: value => PluginSecretSourceVerifyResultV1Schema.parse(value),
            });
            if (!controller.signal.aborted) {
                if (result.kind === 'succeeded') {
                    setStatus(result.value.ok ? { ...result.value, checkedAtMs: Date.now() } : result.value);
                } else {
                    const code = result.failure.code ?? 'source_unavailable';
                    const details = result.failure.details;
                    const refusal = PluginSecretSourceFailureV1Schema.safeParse({
                        ok: false, code,
                        ...(typeof details === 'object' && details !== null && 'repair' in details ? { repair: details.repair } : {}),
                    });
                    setStatus(refusal.success ? refusal.data : { ok: false, code });
                }
            }
        } catch (error) {
            if (!controller.signal.aborted) {
                const failure = projectSavedSecretResourceOperationError(error).failure;
                setStatus({ ok: false, code: failure?.code ?? 'source_unavailable' });
            }
        } finally {
            pending.current = null;
        }
    };

    // Status first: the row says what is known (not checked, checking, verified with its time, or what failed) and
    // its one operation; the state replaces the words in place, so the row keeps its place between states. No lead
    // glyph: the section's other rows have none, and a lead would move every title in it.
    const machine = props.machineName ?? t('status.unknown');
    const failure = status !== null && status !== 'checking' && !status.ok ? statusCopy(status, provider) : undefined;
    return <Item
        testID={testID}
        title={status === null ? t('secretsSettings.verifyNotChecked')
            : status === 'checking' ? t('secretsSettings.verifyChecking', { machine })
            : status.ok ? t(status.scope === 'vault' ? 'secretsSettings.vaultAccessVerified' : 'secretsSettings.vaultAccountVerified')
            : failure ?? t('secretsSettings.verifyNotChecked')}
        titleLines={0}
        subtitle={status === null ? t('secretsSettings.verifyNotCheckedDetail', { machine })
            : status !== 'checking' && status.ok ? t('secretsSettings.verifyCheckedAt', { machine, time: formatAsOfTime(status.checkedAtMs) })
            : undefined}
        subtitleLines={0}
        detail={status === 'checking' ? undefined : status === null ? t('secretsSettings.verifyAction') : t('secretsSettings.verifyAgain')}
        showChevron={false}
        accessibilityLiveRegion="polite"
        loading={status === 'checking'}
        disabled={props.disabled || status === 'checking'}
        onPress={testConnection}
    />;
}
