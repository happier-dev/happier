import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CommitOnBlurField } from '@/components/ui/forms/CommitOnBlurField';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';
import { recordSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { editOwnTask } from './editOwnTask';
import { sendNoteToLead } from './sendNoteToLead';
import { useLeadAgent } from './useLeadAgent';

type Hold = Readonly<{ reason?: string }>;
type Name = Parameters<typeof recordSessionWorkEvent>[0]['helpers'][number];
type WorkHoldTarget = Readonly<{ address: TaskResourceAddressV1; named: Name }>;
type Note = Parameters<typeof sendNoteToLead>[0] & Readonly<{ localId: string }>;
type PendingNotice = Readonly<{ lifetime: ServerAccountScopeLifetime; note: Note; reason: string }>;
type NoticeRetry = Readonly<{ sessionId: string; serverId: string; reason: string; send: () => void }>;

export function useWorkHold(lifetime: ServerAccountScopeLifetime | null | undefined, leadSessionId: string | undefined) {
    const mounted = useMountedRef();
    const [active, setActive] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; leadSessionId?: string }>>();
    const [failure, setFailure] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; leadSessionId?: string; error: string | null }>>();
    const [notices, setNotices] = React.useState<readonly PendingNotice[]>([]);
    const current = lifetime?.isCurrent() === true;
    const busy = current && active?.lifetime === lifetime && active?.leadSessionId === leadSessionId;
    const pending = current ? notices.find(notice => notice.lifetime === lifetime && notice.note.sessionId === leadSessionId) : undefined;

    async function sendNotice(lifetime: ServerAccountScopeLifetime, note: Note) {
        const failed = await sendNoteToLead(note);
        if (!mounted.current || !lifetime.isCurrent()) return;
        setNotices(previous => {
            const remaining = previous.filter(item => item.lifetime === lifetime && item.note.localId !== note.localId);
            return failed && !failed.targetUnavailable ? [...remaining, { lifetime, note, reason: failed.message ?? failed.title }] : remaining;
        });
    }

    async function write(
        tasks: readonly TaskResourceAddressV1[],
        next: Hold | null,
        onApplied?: (results: readonly Awaited<ReturnType<typeof editOwnTask>>[], lifetime: ServerAccountScopeLifetime) => Promise<void> | void,
    ) {
        if (!lifetime?.isCurrent()) return false;
        const operation = { lifetime, leadSessionId };
        setActive(operation);
        try {
            const results = await Promise.all(tasks.map(address => editOwnTask(lifetime.scope, address, { fields: { hold: next } })));
            const error = results.find(result => result.error !== null)?.error ?? null;
            if (!lifetime.isCurrent()) return false;
            if (mounted.current) setFailure({ lifetime, leadSessionId, error });
            await onApplied?.(results, lifetime);
            return error === null;
        } finally {
            if (mounted.current && lifetime.isCurrent()) setActive(previous => previous === operation ? undefined : previous);
        }
    }

    const hold = (targets: readonly WorkHoldTarget[], next: Hold | null) => {
        fireAndForget(write(targets.map(target => target.address), next, (results, lifetime) => {
            if (!leadSessionId) return;
            const helpers = [...new Set(results.flatMap((result, index) => {
                // A concurrent Pause can already have held a target. Allow has a separate receipt for a cleared hold.
                const applied = next === null ? 'clearedHold' in result && result.clearedHold : result.error === null;
                return applied ? [targets[index]!.named] : [];
            }))];
            if (helpers.length === 0) return;
            if (next !== null) {
                recordSessionWorkEvent({ lifetime, leadSessionId, kind: 'paused', helpers });
                return;
            }
            return sendNotice(lifetime, {
                sessionId: leadSessionId, serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
                localId: randomUUID(), message: t('stayInCharge.allowNotice', { names: formatAgentNameListFolded(helpers.map(helper => helper.name)) }),
            });
        }), { tag: 'useWorkHold' });
    };

    const retry: NoticeRetry | undefined = pending && {
        sessionId: pending.note.sessionId,
        serverId: pending.note.serverId,
        reason: pending.reason,
        send: () => fireAndForget((async () => {
            if (!pending.lifetime.isCurrent()) return;
            const operation = { lifetime: pending.lifetime, leadSessionId: pending.note.sessionId };
            setActive(operation);
            try {
                await sendNotice(pending.lifetime, pending.note);
            } finally {
                if (mounted.current && pending.lifetime.isCurrent()) setActive(previous => previous === operation ? undefined : previous);
            }
        })(), { tag: 'useWorkHold.notifyLead' }),
    };

    return {
        busy, retry,
        error: current && failure?.lifetime === lifetime && failure?.leadSessionId === leadSessionId ? failure?.error ?? null : null,
        hold, sayWhy: (tasks: readonly TaskResourceAddressV1[], reason: string) => write(tasks, { reason: reason.trim() }),
    };
}

/** The work was allowed, yet its lead doesn't know: what kept the message away, and another try with the same one. */
export function WorkNoticeRetry({ id, retry, busy }: Readonly<{ id: string; retry: NoticeRetry; busy: boolean }>) {
    const { name } = useLeadAgent(retry.sessionId, retry.serverId);
    return <View style={[styles.why, styles.notice]}>
        <Text variant="meta" style={styles.text} accessibilityRole="alert">
            {t('stayInCharge.allowNoticeFailed', { lead: name || t('crews.lead') })}{'\n'}{retry.reason}
        </Text>
        <RoundButton testID={`session-work-notify-lead:${id}`} size="small" display="secondary" title={t('stayInCharge.notifyLead')}
            loading={busy} onPress={retry.send} />
    </View>;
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
    retry?: NoticeRetry;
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
        {props.retry ? <WorkNoticeRetry id={id} busy={props.busy} retry={props.retry} /> : null}
    </>;
}

const styles = StyleSheet.create(theme => ({
    why: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, maxWidth: '100%' },
    notice: { flexWrap: 'wrap' },
    field: { width: 160, minWidth: 0, flexShrink: 1 },
    text: { color: theme.colors.text.secondary, flexShrink: 1 },
    error: { color: theme.colors.state.danger.foreground },
}));
