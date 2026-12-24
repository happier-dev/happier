import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { SESSION_RETENTION_COPY_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { useHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { findDirectOriginals, readDirectHomeCopies, type DirectOriginal } from '@/sync/domains/session/retention/directHomeCopies';
import { writeLeavingFootDismissal } from '@/sync/domains/session/retention/leavingFootDismissal';
import { storage } from '@/sync/domains/state/storage';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** What the sheet knows of one copy. Only `found` can be deleted: elsewhere the copy may be the only one. */
type HomeCopyState = 'checking' | DirectOriginal | 'running' | 'waiting' | 'deleting' | 'deleted' | 'failed';
type HomeCopy = Readonly<{ id: string; title: string; machine: string; state: HomeCopyState }>;
type HomeCopiesPhase = 'loading' | 'error' | 'ready';

const execute = createFrontDoorActionExecute();

function describeState({ state, machine }: HomeCopy): string {
    switch (state) {
        case 'checking':
        case 'found':
        case 'missing':
        case 'unreachable':
            return t(`keepOrLetGo.homeCopies.${state}`, { machine });
        default:
            return t(`keepOrLetGo.homeCopies.${state}`);
    }
}

function isDeletable(copy: HomeCopy): boolean {
    return copy.state === 'found' || copy.state === 'failed';
}

export type HomeCopiesReviewProps = Pick<CustomModalInjectedProps, 'setChrome' | 'onClose'> & Readonly<{
    home: string;
    phase: HomeCopiesPhase;
    copies: readonly HomeCopy[];
    onRetry: () => void;
    onDelete: (sessionIds: readonly string[]) => void;
    /** The person is finished with these copies; the notice isn't shown again. */
    onKeep: () => void;
}>;

/** The review itself, over whatever its host read: the sheet's own Home, or a specimen's samples. */
export function HomeCopiesReview(props: HomeCopiesReviewProps) {
    const { setChrome, home, phase, copies, onClose, onDelete, onKeep, onRetry } = props;
    const gutter = useFlowSheetGutterPx();
    const deletable = React.useMemo(() => copies.filter(isDeletable).map(copy => copy.id), [copies]);
    const busy = copies.some(copy => copy.state === 'checking' || copy.state === 'deleting');
    const settled = phase === 'ready' && !busy && deletable.length === 0;
    // A copy that can be deleted another day keeps the notice; otherwise there is nothing left to ask.
    const finish = copies.some(copy => ['unreachable', 'running', 'waiting'].includes(copy.state)) ? onClose : onKeep;
    const unreachable = copies.some(copy => copy.state === 'unreachable');
    const recheck = React.useMemo(() => unreachable
        ? { label: t('common.retry'), onPress: onRetry, testID: 'home-copies-retry' } : null, [onRetry, unreachable]);
    React.useEffect(() => {
        setChrome?.({
            kind: 'card', header: 'question', screenKey: phase === 'ready' ? 'copies' : 'reading',
            title: t('keepOrLetGo.homeCopies.title', { home }),
            subtitle: t('keepOrLetGo.homeCopies.subtitle'),
            footer: settled
                ? <ModalCardFooterActions noteAction={recheck}><RoundButton testID="home-copies-done" title={t('common.done')} onPress={finish} /></ModalCardFooterActions>
                : <ModalCardFooterActions noteAction={busy ? null : recheck} cancel={{ onPress: onKeep, title: t('keepOrLetGo.homeCopies.keep'), testID: 'home-copies-keep' }}>
                    {phase === 'ready' ? <RoundButton testID="home-copies-delete-all" display="destructive" disabled={busy || deletable.length === 0} loading={busy}
                        title={t('keepOrLetGo.homeCopies.deleteAll', { count: Math.max(1, deletable.length) })} onPress={() => onDelete(deletable)} /> : null}
                </ModalCardFooterActions>,
        });
    }, [busy, deletable, finish, home, onDelete, onKeep, phase, recheck, setChrome, settled]);

    return <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View testID="home-copies-sheet" style={[styles.body, { paddingHorizontal: gutter }]}>
            <Text variant="body" style={styles.effects}>{t('keepOrLetGo.homeCopies.effects')}</Text>
            {phase === 'loading' ? <SurfaceStateCard kind="loading" size="line" title={t('keepOrLetGo.homeCopies.loading')} />
                : phase === 'error' ? <SurfaceStateCard kind="error" size="line" title={t('keepOrLetGo.homeCopies.loadFailed')}
                    action={{ label: t('common.retry'), onPress: onRetry }} />
                : copies.length > 0 ? <ItemGroup header="none">
                    {copies.map((copy, index) => <Item key={copy.id} testID={`home-copies-row-${copy.id}`} mode="info" showChevron={false}
                        title={copy.title} subtitle={describeState(copy)} subtitleLines={2} showDivider={index < copies.length - 1}
                        rightElement={isDeletable(copy) ? <RoundButton testID={`home-copies-delete-${copy.id}`} size="small" display="inverted"
                            title={t('common.delete')} accessibilityLabel={`${t('keepOrLetGo.homeCopies.deleteAll', { count: 1 })}: ${copy.title}`}
                            onPress={() => onDelete([copy.id])} /> : undefined} />)}
                </ItemGroup> : null}
        </View>
    </ListPresentationProvider>;
}

/** 0.2 kept a copy of "Direct" Sessions on the Home. This sheet lets the person delete it, one by one or all at once. */
function HomeCopiesSheet(props: CustomModalInjectedProps & Readonly<{ account: ServerAccountScopeLifetime }>) {
    const { account, onClose } = props;
    const { serverId, accountId } = account.scope;
    const home = useHomeSentenceLabel(getServerProfileById(serverId));
    const [phase, setPhase] = React.useState<HomeCopiesPhase>('loading');
    const [copies, setCopies] = React.useState<readonly HomeCopy[]>([]);
    const mark = React.useCallback((id: string, state: HomeCopyState) => {
        setCopies(current => current.map(copy => copy.id === id ? { ...copy, state } : copy));
    }, []);
    const reading = React.useRef<AbortController | null>(null);
    const load = React.useCallback(() => {
        reading.current?.abort();
        const { signal } = reading.current = new AbortController();
        setPhase('loading');
        fireAndForget((async () => {
            try {
                const rows = await readDirectHomeCopies(account, signal);
                if (signal.aborted) return;
                const found = rows.map((row): HomeCopy => {
                    const machineId = row.metadata?.externalSessionV1?.machineId ?? row.metadata?.machineId ?? '';
                    return {
                        id: row.id,
                        title: getSessionName(row, serverId) || t('status.unknown'),
                        machine: getSessionMachineLabel({ machineId, machine: resolveServerScopedMachine(storage.getState(), serverId, machineId),
                            session: { machineId: row.metadata?.machineId, host: row.metadata?.host } }),
                        state: row.active ? 'running' : (row.pendingCount ?? 0) > 0 ? 'waiting' : 'checking',
                    };
                });
                setCopies(found);
                setPhase('ready');
                await findDirectOriginals({ account, signal, onResult: mark,
                    sessionIds: found.filter(copy => copy.state === 'checking').map(copy => copy.id) });
            } catch {
                if (!signal.aborted) setPhase('error');
            }
        })(), { tag: 'HomeCopiesSheet.load' });
    }, [account, mark, serverId]);
    React.useEffect(() => {
        load();
        return () => reading.current?.abort();
    }, [load]);

    const remove = React.useCallback((sessionIds: readonly string[]) => fireAndForget((async () => {
        const title = sessionIds.length === 1 ? copies.find(copy => copy.id === sessionIds[0])?.title ?? '' : '';
        const accepted = await Modal.confirm(t('keepOrLetGo.homeCopies.confirm', { count: sessionIds.length, title }),
            t('keepOrLetGo.homeCopies.cannotUndo'), { confirmText: t('common.delete'), destructive: true });
        if (!accepted || !account.isCurrent()) return;
        for (const id of sessionIds) mark(id, 'deleting');
        // Confirmed work finishes even if the sheet is closed.
        const asking = new AbortController();
        for (const sessionId of sessionIds) {
            try {
                // The Agent may have cleared the conversation away since the sheet asked.
                const answers: DirectOriginal[] = [];
                await findDirectOriginals({ account, signal: asking.signal, sessionIds: [sessionId], onResult: (_id, answer) => answers.push(answer) });
                if (answers[0] !== 'found') {
                    mark(sessionId, answers[0] ?? 'missing');
                    continue;
                }
                requireActionSuccess(await execute.confirmed(SESSION_RETENTION_COPY_DELETE_ACTION_ID_V1, { sessionId },
                    { surface: 'ui', serverId, expectedAccountId: accountId }), SESSION_RETENTION_COPY_DELETE_ACTION_ID_V1);
                mark(sessionId, 'deleted');
            } catch {
                mark(sessionId, 'failed');
            }
        }
    })(), { tag: 'HomeCopiesSheet.delete' }), [account, accountId, copies, mark, serverId]);
    const keep = React.useCallback(() => {
        writeLeavingFootDismissal(serverId, { homeCopies: true });
        onClose();
    }, [onClose, serverId]);

    return <HomeCopiesReview setChrome={props.setChrome} onClose={onClose} home={home} phase={phase} copies={copies}
        onRetry={load} onDelete={remove} onKeep={keep} />;
}

const HOME_COPIES_CHROME = { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
    dimensions: { size: 'md' }, testID: 'home-copies' } as const;

export function showHomeCopiesSheet(): void {
    const account = captureActiveServerAccountScopeLifetime();
    if (account) Modal.show({ component: HomeCopiesSheet, props: { account }, chrome: HOME_COPIES_CHROME });
}

/** Developer Mode: the sheet over sample copies in every state, with nothing read or deleted. */
export function showHomeCopiesPreview(props: Pick<HomeCopiesReviewProps, 'home' | 'phase' | 'copies'>): void {
    Modal.show({ component: HomeCopiesPreview, props, chrome: HOME_COPIES_CHROME });
}

function HomeCopiesPreview(props: CustomModalInjectedProps & Pick<HomeCopiesReviewProps, 'home' | 'phase' | 'copies'>) {
    const [copies, setCopies] = React.useState(props.copies);
    const remove = React.useCallback((ids: readonly string[]) => {
        setCopies(current => current.map(copy => ids.includes(copy.id) ? { ...copy, state: 'deleted' } : copy));
    }, []);
    return <HomeCopiesReview {...props} copies={copies} onRetry={props.onClose} onDelete={remove} onKeep={props.onClose} />;
}

const styles = StyleSheet.create((theme) => ({
    body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
    effects: { color: theme.colors.text.secondary },
}));
