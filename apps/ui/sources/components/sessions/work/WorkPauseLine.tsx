import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CommitOnBlurField } from '@/components/ui/forms/CommitOnBlurField';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { recordSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { editOwnTask } from './editOwnTask';

type Hold = Readonly<{ reason?: string }>;
type Named = Parameters<typeof recordSessionWorkEvent>[0]['helpers'];

/** Holds new work of these Tasks, or allows it again. What was refused, or never answered, stays as `error`. */
export function useWorkHold(lifetime: ServerAccountScopeLifetime | null | undefined, leadSessionId: string | undefined, named: Named) {
    const mounted = useMountedRef();
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const write = async (tasks: readonly TaskResourceAddressV1[], hold: Hold | null): Promise<boolean> => {
        if (!lifetime?.isCurrent()) return false;
        setBusy(true);
        const failures = await Promise.all(tasks.map(task => editOwnTask(lifetime.scope, task, { fields: { hold } })));
        const reason = failures.find(value => value !== null) ?? null;
        if (mounted.current && lifetime.isCurrent()) {
            setBusy(false);
            setError(reason);
        }
        return reason === null;
    };
    /** New work held or allowed: the lead's chat says so once it was accepted. */
    const hold = (tasks: readonly TaskResourceAddressV1[], next: Hold | null) => fireAndForget((async () => {
        if (!await write(tasks, next) || !lifetime || leadSessionId === undefined) return;
        recordSessionWorkEvent({ lifetime, leadSessionId, kind: next ? 'paused' : 'allowed', helpers: named });
    })(), { tag: 'useWorkHold' });
    return { busy, error, hold, sayWhy: (tasks: readonly TaskResourceAddressV1[], reason: string) => write(tasks, { reason: reason.trim() }) };
}

/** Why new work is paused, and the way back; under it, why the last press didn't count. */
export function WorkPauseLine(props: Readonly<{
    id: string;
    paused: boolean;
    reason: string;
    /** Whoever paused it says why; anybody who may change these Tasks can allow it. */
    onSayWhy?: (reason: string) => Promise<boolean>;
    onAllow: () => void;
    busy: boolean;
    error: string | null;
}>) {
    const { id, reason } = props;
    const { theme } = useUnistyles();
    return <>
        {props.paused ? <View style={styles.why}>
            <Icon name="pause" size={14} color={theme.colors.text.secondary} />
            {props.onSayWhy ? <View style={styles.field}>
                <HappierFieldBoxHeightScope heightPx={HAPPIER_PAGE_METRICS.smallControlHeightPx}>
                    <CommitOnBlurField testID={`session-work-pause-reason:${id}`} value={reason} placeholder={t('stepIn.pause.sayWhy')}
                        accessibilityLabel={t('stepIn.pause.why')} onCommit={props.onSayWhy} />
                </HappierFieldBoxHeightScope>
            </View> : reason ? <Text variant="meta" style={styles.text}>{reason}</Text> : null}
            <RoundButton testID={`session-work-allow:${id}`} size="small" display="secondary" title={t('stayInCharge.allowNew')}
                loading={props.busy} onPress={props.onAllow} />
        </View> : null}
        {props.error ? <Text variant="meta" style={styles.error} accessibilityRole="alert">{props.error}</Text> : null}
    </>;
}

const styles = StyleSheet.create(theme => ({
    why: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, maxWidth: '100%' },
    field: { width: 160, minWidth: 0, flexShrink: 1 },
    text: { color: theme.colors.text.secondary, flexShrink: 1 },
    error: { color: theme.colors.state.danger.foreground },
}));
