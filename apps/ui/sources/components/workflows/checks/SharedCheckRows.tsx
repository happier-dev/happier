import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AutomationSharedChartCheckV1 } from '@happier-dev/protocol/automations/automationApiV3';

import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';

import { readSharedViewChecks, type SharedViewChecks } from './sharedViewChecks';
import { sharedCheckProblemText, useSharedCheckConsent } from './useSharedCheckConsent';

/** The checks other people keep on this chart. They are read apart, so that nothing of the person's own waits for them. */
export function useSharedViewChecks(artifactId: string, scope: ServerAccountScope | null, demanded = true) {
    const reading = useScopedSharingRead(demanded && scope ? JSON.stringify([artifactId, scope.accountId]) : null, scope?.serverId ?? null,
        (_scope, _signal, _isCurrent, lifetime) => readSharedViewChecks(artifactId, lifetime));
    return { shared: reading.value, status: !demanded || reading.value ? 'ready' as const : reading.failure ? 'failed' as const : 'loading' as const, retry: reading.retry };
}

type SharedChecksPlaceProps = Readonly<{
    others: ReturnType<typeof useSharedViewChecks>;
    name: string;
    scope: ServerAccountScope | null;
    /** The person has none of their own yet, so the place says whether they can. */
    offersOwn?: boolean;
    onMakeOwn?: () => void;
}>;

/** Where other people's checks stand beside the person's own: their rows, or one line when they couldn't be read. */
export function SharedChecksPlace({ others, ...props }: SharedChecksPlaceProps) {
    if (others.status === 'failed') return <SurfaceStateCard testID="shared-checks.failed" kind="error" size="line" title={t('sharedChecks.othersFailed')}
        action={{ testID: 'shared-checks.retry', label: t('common.retry'), onPress: others.retry }} />;
    return others.shared?.checks.length ? <SharedCheckRows {...props} shared={others.shared} /> : null;
}

/** The same beneath a check on its own page. */
export function SharedChecksOfChart(props: Readonly<{ artifactId: string; name: string; scope: ServerAccountScope }>) {
    return <SharedChecksPlace others={useSharedViewChecks(props.artifactId, props.scope)} name={props.name} scope={props.scope} />;
}

type OwnCheckAccess = 'offered' | 'view_only' | 'reading' | 'failed';

/** Whether this Account can read the numbers itself, asked once for the chart however many checks it has. */
function useOwnCheckAccess(shared: SharedViewChecks, scope: ServerAccountScope | null, asked: boolean) {
    const [check] = shared.checks;
    const reading = useScopedSharingRead(asked && check && scope ? JSON.stringify([check.chartRef.artifactId, scope.accountId]) : null, scope?.serverId ?? null,
        async (_scope, signal): Promise<OwnCheckAccess> => {
            if (!check) return 'view_only';
            try {
                return (await shared.readAccess(check, signal)).kind === 'runnable' ? 'offered' : 'view_only';
            } catch (error) {
                // The chart was changed since this check was made. One of your own reads the chart as it is now.
                if (error instanceof WorkflowActionError && error.code === 'analytics_view_revision_conflict') return 'offered';
                throw error;
            }
        });
    return { access: reading.value ?? (reading.failure ? 'failed' as const : 'reading' as const), retry: reading.retry };
}

/** "From Sam": whose check it is, being told by it, and one of your own. */
function SharedCheckRows(props: Omit<SharedChecksPlaceProps, 'others'> & Readonly<{ shared: SharedViewChecks }>) {
    const { checks } = props.shared;
    const { access, retry } = useOwnCheckAccess(props.shared, props.scope, props.offersOwn === true);
    return <>{checks.map((check, index) => <SharedCheckRow key={check.checkRef.triggerId} check={check} name={props.name} scope={props.scope}
        {...(props.offersOwn && index === checks.length - 1 ? { access, onMakeOwn: props.onMakeOwn, onReadAccess: retry } : {})} />)}</>;
}

type SharedCheckRowProps = Readonly<{
    check: AutomationSharedChartCheckV1;
    name: string;
    scope: ServerAccountScope | null;
    /** Only on the last check: it is about the chart. */
    access?: OwnCheckAccess;
    onMakeOwn?: () => void;
    onReadAccess?: () => void;
}>;

function SharedCheckRow(props: SharedCheckRowProps) {
    return <SharedCheckRowView {...props} consent={useSharedCheckConsent(props.check.checkRef, props.scope)} />;
}

/** The row itself, on what somebody else read. */
export function SharedCheckRowView(props: SharedCheckRowProps & Readonly<{ consent: ReturnType<typeof useSharedCheckConsent> }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { check, scope, access } = props;
    const owner = { name: check.checkOwner?.displayName ?? null };
    const { consent, gone, failed, change, pending, problem, retry } = props.consent;
    const mine = consent === null ? null : consent.kind === 'viewer' ? consent.myConsent
        : consent.recipients.find(entry => entry.accountId === scope?.accountId) ?? null;
    const testID = `shared-check.${check.checkRef.triggerId}`;
    const line = gone ? sharedCheckProblemText('check_not_found') : failed ? t('sharedChecks.failed') : consent === null ? t('common.loading')
        : mine === null ? t('sharedChecks.tellsOnly', owner) : t(mine.state === 'asked' ? 'sharedChecks.asked' : 'sharedChecks.tellsYou', owner);
    const press = mine === null ? { kind: 'ask' as const, title: t('sharedChecks.ask') }
        : { kind: 'stop' as const, title: t(mine.state === 'asked' ? 'sharedChecks.takeBack' : 'sharedChecks.stop') };
    // Being asked costs nothing to explain while nobody asked yet; afterwards the row says it.
    const words = [gone ? null : t('sharedChecks.onlyOwner', owner), !gone && consent !== null && mine === null ? t('sharedChecks.whatYouGet') : null,
        access === 'view_only' ? t('sharedChecks.viewOnly') : access === 'failed' ? t('sharedChecks.accessFailed') : null].filter(Boolean).join(' ');
    return <ItemGroup title={t('sharedChecks.from', owner)} testID={testID}>
        <Item testID={`${testID}.row`} mode="info" title={props.name} subtitle={line} subtitleLines={0} showDivider={false}
            leftElement={<Icon name="bell" size={18} color={theme.colors.text.secondary} />} />
        <View style={styles.foot}>
            {words ? <Text testID={`${testID}.words`} variant="meta" style={styles.quiet}>{words}</Text> : null}
            {problem && !gone ? <Text testID={`${testID}.problem`} variant="meta" accessibilityLiveRegion="polite" style={styles.wrong}>{sharedCheckProblemText(problem)}</Text> : null}
            <View style={styles.buttons}>
                {gone || failed ? null : <RoundButton testID={`${testID}.${press.kind}`} size="small" display="secondary" title={press.title} disabled={consent === null || pending !== null}
                        loading={pending !== null} onPress={() => { void change(press.kind, { kind: press.kind }); }} />}
                {props.onMakeOwn && (access === 'offered' || access === 'reading') ? <RoundButton testID={`${testID}.make-own`} size="small" display="secondary" title={t('sharedChecks.makeOwn')}
                    disabled={access === 'reading'} onPress={props.onMakeOwn} /> : null}
                {(failed && !gone) || access === 'failed' ? <RoundButton testID={`${testID}.retry`} size="small" display="secondary" title={t('common.retry')} onPress={() => {
                    if (failed) retry();
                    if (access === 'failed') props.onReadAccess?.();
                }} /> : null}
            </View>
        </View>
    </ItemGroup>;
}

const stylesheet = StyleSheet.create(theme => ({
    foot: { gap: theme.space.s12, paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx, paddingTop: theme.space.s4, paddingBottom: theme.space.s12 },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
    wrong: { color: theme.colors.state.danger.textForeground },
}));
