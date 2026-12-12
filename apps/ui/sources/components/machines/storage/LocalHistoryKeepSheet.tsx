import * as React from 'react';
import type { LocalHistorySessionRowV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import { KEEP_OR_LET_GO_CHROME, KeepOrLetGoAllSet, KeepOrLetGoFrame, KeepOrLetGoPreviewLine } from '@/components/sessions/keepOrLetGo/KeepOrLetGoSheet';
import { KeepStack, type KeepStackItem } from '@/components/sessions/keepOrLetGo/KeepStack';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { useMachineLocalHistory } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { machineExternalSessionTranscriptPage } from '@/sync/ops/machineExternalSessions';
import { normalizeExternalSessionTranscriptMessages } from '@/sync/runtime/external/normalizeExternalSessionTranscriptMessages';
import { t } from '@/text';

import { formatStorageDay } from './storageCategoryText';
import { formatLocalHistoryDays, localHistoryFailureMessage, localHistorySourceKey, type LocalHistorySourceStatus } from './localHistoryPresentation';

export function localHistoryRowKey(row: LocalHistorySessionRowV1): string {
    return JSON.stringify([localHistorySourceKey(row.source), row.remoteSessionId]);
}

type SheetProps = Readonly<{
    rows: readonly LocalHistorySessionRowV1[];
    sources?: readonly LocalHistorySourceStatus[];
    target: Pick<ReturnType<typeof useMachineLocalHistory>, 'key' | 'keep' | 'letGo'>;
    onChanged?: () => void;
}>;

export function showLocalHistoryKeepSheet(props: SheetProps): void {
    if (props.rows.length > 0) Modal.show({ component: LocalHistoryKeepSheet, props, chrome: KEEP_OR_LET_GO_CHROME });
}

function LocalHistoryKeepSheet(props: SheetProps & CustomModalInjectedProps) {
    const [done, setDone] = React.useState(false);
    const [decided, setDecided] = React.useState(0);
    const [reads] = React.useState(() => ({ current: new Map<string, Promise<string | null>>() }));
    const lifetime = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => {
        lifetime.current?.abort();
        lifetime.current = null;
        reads.current.clear();
    }, []);
    const rows = React.useMemo(() => new Map(props.rows.map(row => [localHistoryRowKey(row), row])), [props.rows]);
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
    const items = React.useMemo(() => props.rows.map(row => {
        const sourceKey = localHistorySourceKey(row.source);
        const source = props.sources?.find(entry => localHistorySourceKey(entry.source) === sourceKey);
        const days = source?.retention?.currentDays ?? source?.retention?.defaultDays ?? source?.olderThanDays;
        return {
            id: localHistoryRowKey(row),
            title: row.title || row.remoteSessionId,
            subtitle: row.project ?? source?.label ?? null,
            meta: row.leavesAtMs === null ? null : t('machineStorage.localHistory.leavesOn', { date: formatStorageDay(row.leavesAtMs) }),
            keepLabel: days == null ? undefined : t('machineStorage.localHistory.keepCard', { days: formatLocalHistoryDays(days) }),
        };
    }), [props.rows, props.sources]);

    async function decide(item: KeepStackItem, choice: 'keep' | 'letGo') {
        const row = rows.get(item.id);
        if (!row || (choice === 'letGo' && !row.kept)) return { ok: true as const };
        const result = await props.target[choice]([{ source: row.source, remoteSessionId: row.remoteSessionId }]);
        if (!result.ok) return { ok: false as const, message: localHistoryFailureMessage(result) };
        props.onChanged?.();
        return { ok: true as const };
    }

    return (
        <KeepOrLetGoFrame testID="local-history-keep-sheet" setChrome={props.setChrome}
            title={done ? undefined : t('keepOrLetGo.leavingSessionsCount', { count: items.length })}
            progress={done ? undefined : { decided, total: items.length }}>
            {done ? <KeepOrLetGoAllSet summary={t('machineStorage.localHistory.keepFinished')} onDone={props.onClose} />
                : <KeepStack items={items} onKeep={item => decide(item, 'keep')} onLetGo={item => decide(item, 'letGo')}
                    renderPreview={item => <LocalHistoryKeepTail id={item.id} read={readTail} />}
                    onComplete={() => setDone(true)} onProgress={setDecided} keepHint={t('machineStorage.localHistory.keepHint')}
                    letGoHint={t('machineStorage.localHistory.letGoHint')} testID="local-history-keep-stack" />}
        </KeepOrLetGoFrame>
    );
}

function LocalHistoryKeepTail(props: Readonly<{ id: string; read: (id: string) => Promise<string | null> | null }>) {
    const [text, setText] = React.useState<string | null>(null);
    React.useEffect(() => {
        let visible = true;
        void props.read(props.id)?.then(value => { if (visible) setText(value); });
        return () => { visible = false; };
    }, [props.id, props.read]);
    return <KeepOrLetGoPreviewLine text={text} />;
}
