import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { listRegisteredManagedBrowserViews } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServerSelection } from '@/sync/store/hooks';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    getGlobalVoiceVisualAttemptId, getRegisteredVoiceVisualFeature, subscribeToVoiceSessionSnapshot,
} from '@/voice/session/voiceSessionStore';
import { readVoiceVisualPreferences } from '@/voice/visual/readVoiceVisualPreferences';
import type { VoiceVisualAccess, VoiceVisualFeatureRegistration, VoiceVisualSelection } from '@/voice/visual/registerVoiceVisualFeature';
import { resolveVoiceRunWatchMessage } from '@/voice/visual/resolveVoiceRunWatchMessage';

type Feature = Extract<VoiceVisualFeatureRegistration, { available: true }>;
type Choice = Readonly<{ item: DropdownMenuItem; share(): Promise<void> }>;
const readNoComputerShare = () => null;
const noSubscription = () => () => {};
const EMPTY_CHOICES: ReadonlyMap<string, Choice> = new Map();
const execute = createFrontDoorActionExecute();
const styles = StyleSheet.create(theme => ({
    column: { gap: theme.space.s8 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));

type VisualControlsProps = Readonly<{ canUseBrowserTools: boolean; processor: string }>;
const selectMachines = (machines: readonly Machine[]) => machines;

export function VoiceVisualControls({ canUseBrowserTools, processor }: VisualControlsProps) {
    const scope = useStorage(state => state.profileScope);
    const readAttempt = () => getGlobalVoiceVisualAttemptId(scope ?? null);
    const attemptId = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readAttempt, readAttempt);
    return attemptId ? <AttemptVisualControls key={attemptId} attemptId={attemptId} scope={scope ?? null}
        canUseBrowserTools={canUseBrowserTools} processor={processor} /> : null;
}

function AttemptVisualControls({ attemptId, scope, canUseBrowserTools, processor }: VisualControlsProps & Readonly<{ attemptId: string; scope: Parameters<typeof readVoiceVisualPreferences>[0] | null }>) {
    const [mounted, setMounted] = React.useState<{ feature: Feature; signal: AbortSignal } | null>(null);
    React.useEffect(() => {
        const registration = getRegisteredVoiceVisualFeature(attemptId);
        if (!registration) return;
        const mount = new AbortController();
        fireAndForget(registration.then(feature => {
            if (feature?.available && !mount.signal.aborted) setMounted({ feature, signal: mount.signal });
        }), { tag: 'VoiceBrowser.register' });
        return () => mount.abort();
    }, [attemptId]);
    const readShare = mounted?.feature.readComputerShare ?? readNoComputerShare;
    const computerShare = React.useSyncExternalStore(
        mounted?.feature.subscribeComputerShare ?? noSubscription, readShare, readShare,
    );
    if (computerShare) {
        const status = t('computerUse.request.shared', { target: t('computerUse.presentation.tabFallback') });
        return <View style={styles.column}>
            <Text variant="meta">{status}</Text>
            <PoliteAccessibilityStatus statusTestID="voice-computer-share-announcement" transitionKey="computer-shared" announcement={status} />
            <RoundButton size="small" display="secondary" testID="voice-glance-computer-stop"
                title={t('computerUse.picker.stopSharing')} onPress={computerShare.release} />
        </View>;
    }
    if (!mounted) return null;
    const summonShare = scope ? readVoiceVisualPreferences(scope).summonShare : 'none';
    if (summonShare === 'front_window' || summonShare === 'whole_display') {
        return <ComputerSummon serverId={scope?.serverId ?? null} />;
    }
    return canUseBrowserTools ? <BrowserSharing {...mounted} attemptId={attemptId} processor={processor} /> : null;
}

/** Global Voice hands Computer selection to the Machine page's existing picker and share disclosure. */
function ComputerSummon({ serverId }: Readonly<{ serverId: string | null }>) {
    const router = useRouter();
    const machines = useMachineListForServerSelection(serverId, selectMachines);
    const [open, setOpen] = React.useState(true);
    const rows = machines.map(machine => ({
        id: machine.id,
        title: machine.metadata?.host?.trim() || machine.id,
    }));
    return <DropdownMenu
        testID="voice-computer-summon-picker"
        open={open}
        onOpenChange={setOpen}
        matchTriggerWidth={false}
        items={rows}
        emptyLabel={t('accountPopover.noMachines')}
        onSelect={machineId => {
            if (!serverId || !machines.some(machine => machine.id === machineId)) return;
            setOpen(false);
            const href = machinePageHref({ door: 'rail', target: { machineId, serverId }, page: 'computer' });
            router.push(`${href}${href.includes('?') ? '&' : '?'}voiceSummon=1` as never);
        }}
        trigger={({ toggle }) => <RoundButton size="small" display="secondary"
            title={t('computerUse.picker.titleMachine')} onPress={toggle} />}
    />;
}

function BrowserSharing({ feature, signal, attemptId, processor }: Readonly<{
    feature: Feature; signal: AbortSignal; attemptId: string; processor: string;
}>) {
    const [selection, setSelection] = React.useState(() => feature.readVoiceVisualSelection(attemptId));
    const [choices, setChoices] = React.useState<ReadonlyMap<string, Choice>>(EMPTY_CHOICES);
    const [open, setOpen] = React.useState(false);
    const [sharing, setSharing] = React.useState(false);
    const [shareUnavailable, setShareUnavailable] = React.useState(false);
    React.useEffect(() => {
        if (!selection) return;
        const clear = () => setSelection(current => current === selection ? null : current);
        if (selection.signal.aborted) clear();
        else selection.signal.addEventListener('abort', clear, { once: true });
        return () => selection.signal.removeEventListener('abort', clear);
    }, [selection]);

    const openPicker = React.useCallback((next: boolean) => {
        setOpen(next);
        if (!next) return;
        setShareUnavailable(false);
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) {
            setChoices(EMPTY_CHOICES);
            return;
        }
        const preferred = readVoiceVisualPreferences(accountLifetime.scope).defaultAccess;
        const accessChoices = [preferred, preferred === 'see' ? 'use' : 'see'] as const;
        const nextChoices = new Map<string, Choice>();
        for (const { row, read, machineId } of listRegisteredManagedBrowserViews(accountLifetime.scope)) {
            const picker = feature.mountVoiceBrowserPicker({
                accountLifetime, machineId, processingDestination: processor,
                listViews: () => [row], readView: read,
            }, signal);
            if (!picker) continue;
            const title = row.title || row.url || t('computerUse.presentation.sourceBrowser');
            for (const access of accessChoices) {
                const id = JSON.stringify([row.key, access]);
                const accessLabel = browserAccessLabel(access);
                nextChoices.set(id, {
                    item: { id, title, subtitle: [accessLabel, row.url].filter(Boolean).join(' · ') },
                    async share() {
                        const review = picker.disclose({ key: row.key, access });
                        if (!review) {
                            setShareUnavailable(true);
                            return;
                        }
                        setSharing(true);
                        try {
                            const confirmed = await Modal.confirm(title, t('voicePresence.browser.shareDetails', {
                                processor: review.disclosure.processingDestination,
                            }), { signal, confirmText: accessLabel });
                            if (signal.aborted) return;
                            if (confirmed && review.share()) setSelection(feature.readVoiceVisualSelection(attemptId));
                            else if (confirmed) setShareUnavailable(true);
                        } finally {
                            picker.cancelDisclosure();
                            if (!signal.aborted) setSharing(false);
                        }
                    },
                });
            }
        }
        setChoices(nextChoices);
    }, [attemptId, feature, processor, signal]);

    const stagedSummon = React.useRef(false);
    React.useEffect(() => {
        if (stagedSummon.current) return;
        stagedSummon.current = true;
        const home = captureActiveServerAccountScopeLifetime();
        if (!feature.readVoiceVisualSelection(attemptId) && home
            && readVoiceVisualPreferences(home.scope).summonShare === 'active_browser_tab') {
            openPicker(true);
        }
    }, [attemptId, feature, openPicker]);

    const runWatchState = React.useSyncExternalStore(feature.runWatch.subscribe, feature.runWatch.read, feature.runWatch.read);
    const runWatchMessage = resolveVoiceRunWatchMessage(runWatchState);
    return <View style={styles.column}>
        {runWatchMessage ? <Text variant="meta" testID="voice-run-watch-result">{runWatchMessage}</Text> : null}
        <View style={styles.row}>
            <DropdownMenu
                testID="voice-browser-picker"
                open={open}
                onOpenChange={openPicker}
                // The chooser hangs from a small button: it takes its rows' width, not the button's.
                matchTriggerWidth={false}
                items={Array.from(choices.values(), choice => choice.item)}
                emptyLabel={t('voicePresence.browser.noTabs')}
                onSelect={id => {
                    const choice = choices.get(id);
                    setChoices(EMPTY_CHOICES);
                    if (choice) fireAndForget(choice.share(), { tag: 'VoiceBrowser.share' });
                }}
                trigger={({ toggle }) => <RoundButton size="small" display="secondary" disabled={sharing}
                    title={t('voicePresence.browser.chooseTab')} onPress={toggle} />}
            />
            {selection && <RoundButton size="small" display="secondary"
                title={t('computerUse.picker.stopSharing')} onPress={() => feature.clearVoiceVisualTarget(selection)} />}
        </View>
        {selection && <Text variant="meta">
            {[selection.source?.title || selection.source?.url || t('computerUse.presentation.sourceBrowser'),
                browserAccessLabel(selection.access)].join(' · ')}
        </Text>}
        {shareUnavailable && <Text variant="meta">{t('voicePresence.browser.shareUnavailable')}</Text>}
        {selection && <BrowserConditionWatch key={JSON.stringify([selection.target, selection.access])}
            feature={feature} selection={selection} />}
    </View>;
}

function browserAccessLabel(access: VoiceVisualAccess): string {
    return t(access === 'see' ? 'computerUse.picker.accessSee' : 'computerUse.picker.accessValue');
}

function BrowserConditionWatch({ feature, selection }: Readonly<{
    feature: Feature; selection: VoiceVisualSelection;
}>) {
    const [editing, setEditing] = React.useState(false);
    const [locator, setLocator] = React.useState('');
    const [seconds, setSeconds] = React.useState('');
    const watch = feature.browserWatch;
    const read = () => watch.read(selection);
    const state = React.useSyncExternalStore(watch.subscribe, read, read);
    const timeoutMs = Number(seconds) * 1000;
    const locatorValue = locator.trim();
    const message = state?.status === 'matched' ? t('voicePresence.browser.matched')
        : state?.status === 'unavailable' ? resolveActionExecutionFailureMessage(
            state.cause ?? { ok: false, errorCode: state.code }, t('voicePresence.browser.watchUnavailable'),
        ) ?? t('voicePresence.browser.watchUnavailable') : '';
    return <View style={styles.column}>
        {state?.status === 'watching' ? <RoundButton size="small" display="secondary"
            title={t('voicePresence.browser.stopWatch')} onPress={() => watch.stop(selection)} />
            : editing ? <>
                <FieldTextInput value={locator} onChangeText={setLocator} autoCapitalize="none" monospace
                    accessibilityLabel={t('voicePresence.browser.selector')} placeholder={t('voicePresence.browser.selector')} />
                <FieldTextInput value={seconds} onChangeText={setSeconds} inputMode="decimal"
                    accessibilityLabel={t('voicePresence.browser.waitSeconds')} placeholder={t('voicePresence.browser.waitSeconds')} />
                <RoundButton size="small" display="secondary" title={t('voicePresence.browser.watch')}
                    disabled={!locatorValue || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0}
                    onPress={() => {
                        setEditing(false);
                        watch.start(selection, { payload: { locator: locatorValue }, timeoutMs }, randomUUID(), execute);
                    }} />
            </> : <RoundButton size="small" display="secondary"
                title={t('voicePresence.browser.watch')} onPress={() => setEditing(true)} />}
        {message ? <Text variant="meta">{message}</Text> : null}
        <PoliteAccessibilityStatus statusTestID="voice-browser-watch-announcement"
            transitionKey={state?.status ?? 'idle'} announcement={message} />
    </View>;
}
