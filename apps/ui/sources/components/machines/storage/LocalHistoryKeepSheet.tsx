import * as React from 'react';
import type { LocalHistorySessionRowV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { KEEP_OR_LET_GO_CHROME, KeepOrLetGoAllSet, KeepOrLetGoFrame, KeepOrLetGoPreviewLine } from '@/components/sessions/keepOrLetGo/KeepOrLetGoSheet';
import { formatLeavingDate } from '@/components/sessions/keepOrLetGo/keepOrLetGoCopy';
import { KeepStack, type KeepStackItem, type KeepStackOutcome } from '@/components/sessions/keepOrLetGo/KeepStack';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { MachineStorageResult } from '@/sync/domains/machines/storage/machineRpc';
import type { useLocalHistoryDue, useMachineLocalHistory } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { machineExternalSessionTranscriptPage } from '@/sync/ops/machineExternalSessions';
import { normalizeExternalSessionTranscriptMessages } from '@/sync/runtime/external/normalizeExternalSessionTranscriptMessages';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    describeLocalHistoryCard, describeLocalHistoryReviewResult, describeNeverRetention, formatLocalHistoryDays, isLocalHistoryKeptOpenEnded, localHistoryFailureMessage,
    localHistorySourceKey, readLocalHistoryKeepDays, readLocalHistoryReviewAgent, readNeverRetentionChoice, type LocalHistorySourceStatus,
} from './localHistoryPresentation';

export function localHistoryRowKey(row: LocalHistorySessionRowV1): string {
    return JSON.stringify([localHistorySourceKey(row.source), row.remoteSessionId]);
}

type SheetProps = Readonly<{
    rows: readonly LocalHistorySessionRowV1[];
    sources?: readonly LocalHistorySourceStatus[];
    target: Pick<ReturnType<typeof useMachineLocalHistory>, 'key' | 'keep' | 'letGo' | 'setNever'>;
    beginDueReview: ReturnType<typeof useLocalHistoryDue>['beginReview'];
    onChanged?: () => void;
    /** Set for the review of kept logs whose date has come near: the computer they leave (lab `lhKeep`). */
    dueOnMachine?: string | null;
}>;

export function showLocalHistoryKeepSheet(props: SheetProps): void {
    if (props.rows.length > 0) Modal.show({ component: LocalHistoryKeepSheet, props, chrome: KEEP_OR_LET_GO_CHROME });
}

function LocalHistoryKeepSheet(props: SheetProps & CustomModalInjectedProps) {
    const [done, setDone] = React.useState<KeepStackOutcome | null>(null);
    const [decided, setDecided] = React.useState(0);
    const [savingRetention, setSavingRetention] = React.useState(false);
    const [reads] = React.useState(() => ({ current: new Map<string, Promise<string | null>>() }));
    const lifetime = React.useRef<AbortController | null>(null);
    const changes = React.useRef({ pending: 0, changed: false, finished: false });
    const settleDueReview = React.useRef<((changed: boolean) => void) | null>(null);
    const { beginDueReview, onChanged } = props;
    const closeDuplicate = React.useEffectEvent(() => props.onClose());
    const flush = React.useCallback(() => {
        const batch = changes.current;
        if (!batch.finished || batch.pending > 0 || !settleDueReview.current) return;
        settleDueReview.current(batch.changed);
        settleDueReview.current = null;
        if (batch.changed) onChanged?.();
        batch.changed = false;
    }, [onChanged]);
    const finish = React.useCallback(() => {
        changes.current.finished = true;
        flush();
    }, [flush]);
    React.useLayoutEffect(() => {
        changes.current.finished = false;
        settleDueReview.current = beginDueReview();
        if (!settleDueReview.current) closeDuplicate();
        return finish;
    }, [beginDueReview, finish]);
    React.useEffect(() => () => {
        lifetime.current?.abort();
        lifetime.current = null;
        reads.current.clear();
    }, []);
    const rows = React.useMemo(() => new Map(props.rows.map(row => [localHistoryRowKey(row), row])), [props.rows]);
    const sources = React.useMemo(() => new Map(props.sources?.map(source => [localHistorySourceKey(source.source), source])), [props.sources]);
    const { key } = props.target;
    const readTail = React.useCallback((id: string) => {
        const existing = reads.current.get(id);
        if (existing) return existing;
        const row = rows.get(id);
        if (!row?.externalSource) return null;
        const controller = lifetime.current ??= new AbortController();
        const pending = machineExternalSessionTranscriptPage({
            machineId: key.machineId, agentId: row.source.agentId, remoteSessionId: row.remoteSessionId,
            source: row.externalSource, direction: 'older',
        }, {
            serverId: key.serverId ?? undefined, accountId: key.expectedAccountId ?? undefined, signal: controller.signal,
        }).then(page => {
            if (!page.ok || controller.signal.aborted) return null;
            const messages = normalizeExternalSessionTranscriptMessages(page.items);
            for (let index = messages.length - 1; index >= 0; index--) {
                const message = messages[index];
                if (message?.role !== 'agent' || message.sidechainId) continue;
                const text = message.content.flatMap(block => block.type === 'text' ? block.text : []).join('\n').trim();
                if (text) return text;
            }
            return null;
        }).catch(() => null);
        reads.current.set(id, pending);
        return pending;
    }, [key, rows]);
    const reviewAgent = React.useMemo(() => props.dueOnMachine ? readLocalHistoryReviewAgent(props.rows, sources) : null,
        [props.dueOnMachine, props.rows, sources]);
    const phone = useDeviceType() === 'phone';
    const openEnded = props.rows.every(isLocalHistoryKeptOpenEnded);
    const items = React.useMemo(() => props.rows.map(row => {
        const sourceKey = localHistorySourceKey(row.source);
        const source = sources.get(sourceKey);
        const days = readLocalHistoryKeepDays(row, source);
        const card = describeLocalHistoryCard(row, source);
        const lastActive = props.dueOnMachine && `${props.dueOnMachine} · ${t('keepOrLetGo.cardLastActive', { date: formatLeavingDate(row.updatedAtMs, Date.now()) })}`;
        return {
            id: localHistoryRowKey(row),
            title: row.title || row.remoteSessionId,
            agentId: row.source.agentId,
            // A phone's due card is the name, the quote and two facts (lab `lhKeep` phone); its list still says the rest.
            subtitle: lastActive ? phone ? null : lastActive : row.project ?? source?.label ?? null,
            rowSubtitle: lastActive || undefined,
            ...card,
            ...(phone && props.dueOnMachine ? { facts: card.facts.slice(0, 2) } : {}),
            keepLabel: days === null ? undefined : t(row.kept ? 'machineStorage.localHistory.keepAgain' : 'machineStorage.localHistory.keepCard', { days: formatLocalHistoryDays(days) }),
            keepHint: t(days === null ? 'machineStorage.localHistory.keepOpenEndedHint' : 'machineStorage.localHistory.keepHint'),
        };
    }), [phone, props.dueOnMachine, props.rows, sources]);

    async function writeChange<T>(write: () => Promise<MachineStorageResult<T>>, changed: (value: T) => boolean) {
        const batch = changes.current;
        batch.pending += 1;
        try {
            const result = await write();
            if (result.ok && changed(result.value)) batch.changed = true;
            return result;
        } finally {
            batch.pending -= 1;
            // A dismissed sheet still owns the outcome of every write it started.
            flush();
        }
    }

    async function decide(items: readonly KeepStackItem[], choice: 'keep' | 'letGo') {
        const selected = items.flatMap(item => {
            const row = rows.get(item.id);
            // Kept without a date is already what Keep would make it.
            return row && (choice === 'keep' ? !isLocalHistoryKeptOpenEnded(row) : row.kept)
                ? [{ source: row.source, remoteSessionId: row.remoteSessionId }] : [];
        });
        if (selected.length === 0) return { ok: true as const };
        const result = await writeChange(
            () => props.target[choice](selected),
            value => value.changed > 0,
        );
        if (!result.ok) return { ok: false as const, message: localHistoryFailureMessage(result) };
        return { ok: true as const };
    }

    function renderRetentionChoice(item: KeepStackItem) {
        const row = rows.get(item.id);
        const source = row && sources.get(localHistorySourceKey(row.source));
        const choice = readNeverRetentionChoice(source?.retention ?? null);
        if (reviewAgent) return retentionFooter(t('machineStorage.localHistory.letGoOnItsDate', { label: reviewAgent.label }), source && choice ? source : null);
        return source && choice ? retentionFooter(describeNeverRetention(source.label, choice.neverDays), source) : null;
    }

    function retentionFooter(note: string, neverFor: LocalHistorySourceStatus | null) {
        async function setNever({ source: sourceRef }: LocalHistorySourceStatus) {
            setSavingRetention(true);
            try {
                const result = await writeChange(() => props.target.setNever(sourceRef), () => true);
                if (!result.ok) {
                    Modal.alert(t('machineStorage.localHistory.changeFailed'), localHistoryFailureMessage(result));
                    return;
                }
                finish();
                props.onClose();
            } finally {
                setSavingRetention(false);
            }
        }

        return <View style={styles.retentionFooter}>
            <Text style={styles.retentionNote}>{note}</Text>
            {neverFor ? <TextLinkButton label={t('machineStorage.localHistory.keepNever')} size="meta" testID="local-history-keep-never" disabled={savingRetention}
                onPress={() => fireAndForget(setNever(neverFor), { tag: 'LocalHistoryKeepSheet.setNever' })} /> : null}
        </View>;
    }

    return (
        <KeepOrLetGoFrame testID="local-history-keep-sheet" setChrome={props.setChrome}
            title={done ? undefined : openEnded ? t('machineStorage.localHistory.keptTitle')
                : reviewAgent && props.dueOnMachine ? t('machineStorage.localHistory.dueTitle', { count: items.length, machine: props.dueOnMachine })
                    : t('machineStorage.localHistory.keepTitle', { count: items.length })}
            subtitle={done || !reviewAgent ? undefined : t('machineStorage.localHistory.dueExplained', reviewAgent)}
            progress={done ? undefined : { decided, total: items.length }}>
            {done ? <KeepOrLetGoAllSet summary={reviewAgent
                ? describeLocalHistoryReviewResult(done.kept.length, reviewAgent.keepDays, done.letGo.flatMap(item => rows.get(item.id)?.leavesAtMs ?? []))
                : t('machineStorage.localHistory.keepFinished')} onDone={props.onClose} />
                : <KeepStack items={items} onKeep={item => decide([item], 'keep')} onLetGo={items => decide(items, 'letGo')}
                    renderPreview={item => <LocalHistoryKeepTail id={item.id} read={readTail} />}
                    renderDeckFooter={renderRetentionChoice}
                    onComplete={outcome => { finish(); setDone(outcome); }} onProgress={setDecided}
                    keepIcon={null} letGoHint={openEnded ? undefined : t('machineStorage.localHistory.letGoHint')} testID="local-history-keep-stack" />}
        </KeepOrLetGoFrame>
    );
}

const styles = StyleSheet.create((theme) => ({
    // One line where both fit (lab `lhKeep`); a phone puts the link under the note.
    retentionFooter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 16, rowGap: 4 },
    retentionNote: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexGrow: 1, flexShrink: 1, flexBasis: 280 },
}));

function LocalHistoryKeepTail(props: Readonly<{ id: string; read: (id: string) => Promise<string | null> | null }>) {
    const [text, setText] = React.useState<string | null>(null);
    React.useEffect(() => {
        let visible = true;
        void props.read(props.id)?.then(value => { if (visible) setText(value); });
        return () => { visible = false; };
    }, [props.id, props.read]);
    return <KeepOrLetGoPreviewLine text={text} />;
}
