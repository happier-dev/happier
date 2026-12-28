import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import { NativeCloudControllerReadiness } from '@/components/sessions/new/placement/NativeCloudControllerReadiness';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readControllerConnectedAccountReadiness } from '@/sync/ops/connectedAccounts/readControllerConnectedAccountReadiness';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import type { AgentCloudControllerProps, AgentCloudCredentialReadiness } from './agentCloudDeclarationPresentation';
import { readCloudCredential, type TranslateCloudLabel } from './agentCloudDeclarationPresentation';

/** The Where body resolves Account readiness only while its selected Cloud option is mounted. */
export function AgentCloudReadiness({ declaration, controllerProps, payerLabel, translate, unavailableLabel }: Readonly<{
    declaration: AgentUiCloudDeclarationV1 | undefined;
    controllerProps: AgentCloudControllerProps;
    payerLabel?: string;
    unavailableLabel?: string;
    translate: TranslateCloudLabel;
}>) {
    const { scope, machineId, targetKey, controller, awaitingWake, awaitingPreparation } = controllerProps;
    const readiness = declaration?.readiness;
    const credential = readCloudCredential(declaration);
    const purpose = credential?.purpose;
    const router = useRouter();
    const [settled, setSettled] = React.useState<{ key: string; readiness: AgentCloudCredentialReadiness }>();
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const target = serverId && accountId && machineId && purpose
        && !awaitingWake && !awaitingPreparation && (controller === 'ready' || controller === 'unknown')
        ? JSON.stringify([serverId, accountId, machineId, targetKey, purpose.consumer, purpose.purpose])
        : null;

    React.useEffect(() => {
        if (!serverId || !accountId || !machineId || !purpose || !target) return;
        const lifetime = new AbortController();
        const signal = lifetime.signal;
        const settle = (readiness: AgentCloudCredentialReadiness) => {
            if (!signal.aborted) setSettled({ key: target, readiness });
        };
        void (async () => {
            const account = await captureLazyActionAccountContext(serverId, signal, undefined, { serverId, accountId });
            try {
                const machine = resolveServerScopedMachine(storage.getState(), serverId, machineId);
                const fact = await readControllerConnectedAccountReadiness({
                    account, machineId, machineAccess: machine?.access ?? null, purpose, signal,
                });
                account.assertCurrent();
                settle(fact ? { status: 'observed', fact } : { status: 'unavailable' });
            } finally {
                account.dispose();
            }
        })().catch(() => settle({ status: 'unavailable' }));
        return () => lifetime.abort();
    }, [accountId, machineId, purpose, serverId, target]);

    if (!readiness) return unavailableLabel ? <View style={styles.section}>
        <Text variant="meta" style={styles.copy}>{unavailableLabel}</Text>
    </View> : null;
    const outcome = target !== null && settled?.key === target ? settled.readiness : null;
    const unselected = outcome?.status === 'observed' && outcome.fact.kind === 'unselected';
    const personal = outcome?.status === 'observed' && outcome.fact.kind === 'personal' ? outcome.fact : null;
    const usesConnectedAccount = personal?.usable === true;
    if (readiness.kind === 'native' && (!credential || unselected || usesConnectedAccount)) {
        const scopes = usesConnectedAccount ? undefined : declaration?.payer.scopes;
        const readyLabelKey = usesConnectedAccount ? credential?.readyKey ?? readiness.readyKey : readiness.readyKey;
        return <NativeCloudControllerReadiness {...controllerProps}
            testID={readiness.testId}
            readyLabel={translate(readyLabelKey)}
            installLabel={translate(readiness.installKey)}
            updateLabel={translate(readiness.updateKey)}
            signInLabel={translate(readiness.signInKey)}
            payerLabel={usesConnectedAccount ? undefined : payerLabel}
            payerScopeLabel={scopes ? scope => translate(scope === 'personal' ? scopes.personal
                : scope === 'organization' ? scopes.organization : scopes.unavailable) : undefined}
        />;
    }

    if (controllerProps.hostedByHome) return payerLabel ? <View style={styles.section}>
        <Text variant="meta" style={styles.copy}>{payerLabel}</Text>
    </View> : null;
    if (!credential || awaitingPreparation || awaitingWake) return null;
    if (controller === 'missing') return <View style={styles.section}>
        <Text variant="meta" style={styles.copy}>{t('newSession.cloudWhere.controllerRequired')}</Text>
    </View>;
    const credentialPayerLabel = readiness.kind === 'credential' ? payerLabel : undefined;
    const key = personal?.usable === true ? credential.readyKey
        : personal?.usable === false ? credential.missingKey
            : target !== null && (outcome === null || outcome.status === 'checking') ? credential.checkingKey
                : credential.unavailableKey;
    const label = unselected ? t('connectedServices.purposeTargets.requiredPrompt') : key ? translate(key) : undefined;
    return label || credentialPayerLabel ? <View style={styles.section} testID={readiness.testId}>
        {label ? <Text variant="meta" style={styles.copy} accessibilityLiveRegion="polite">{label}</Text> : null}
        {credentialPayerLabel ? <Text variant="meta" style={styles.copy}>{credentialPayerLabel}</Text> : null}
        {(personal?.usable === false || unselected) && credential.recovery === 'connectedAccounts' ? (
            <RoundButton size="small" display="inverted" title={t('settings.connectedServices')}
                onPress={() => router.push(SETTINGS_ROUTES.connectedServices as never)} />
        ) : null}
    </View> : null;
}

const styles = StyleSheet.create(theme => ({
    copy: { color: theme.colors.text.secondary },
    section: { gap: theme.space.s8, alignItems: 'flex-start' },
}));
