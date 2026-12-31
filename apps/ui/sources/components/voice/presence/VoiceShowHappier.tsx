import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ComputerGrantStatusV1, ComputerTargetV1 } from '@happier-dev/protocol/computer/v1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ComputerTargetNotice, ComputerTargetPicker, computerTargetKey, resolveComputerShareTitle, type ComputerTargetEntry } from '@/components/computer/ComputerTargetPicker';
import { useComputerDriverRepair } from '@/components/computer/useComputerDriverRepair';
import { useComputerTargetPicker } from '@/components/computer/useComputerTargetPicker';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import type { PopoverAnchor } from '@/components/ui/popover';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import { ModalBackButton } from '@/modal/components/card/ModalBackButton';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { listRegisteredManagedBrowserViews, subscribeRegisteredBrowserViews } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell';
import { createComputerControlClient, subscribeToComputerSourceRetirement, type ComputerMachinePersonScope } from '@/sync/domains/computer/computerControlClient';
import { groupComputerTargets, needsComputerPermission } from '@/sync/domains/computer/targets';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useMachineListForServerSelection } from '@/sync/store/hooks';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { describeMachinePresenceLine } from '@/utils/sessions/machinePresenceLine';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readLocalVoicePictureDestination } from '@/voice/local/localVoiceSessionPicture';
import { getLocalVoiceVisualSessionAddress, getVoiceSessionAttemptId, readVoiceSharePictureDelivery, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { readVoiceVisualPreferences } from '@/voice/visual/readVoiceVisualPreferences';
import type { VoiceVisualAccess, VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

type Feature = Extract<VoiceVisualFeatureRegistration, { available: true }>;
type TargetKind = ComputerTargetV1['kind'];
export type VoiceShowHappierTab = 'browser' | TargetKind;
type Request = Readonly<{
    feature: Feature;
    attemptId: string;
    /** The service Voice runs on, named when the call has no destination of its own for pictures. */
    processor: string;
    canUseBrowserTools: boolean;
    initialTab?: VoiceShowHappierTab;
}>;
/** What the listed Machine offers; no grants when it could not say. It outlives its rows: the display question replaces them and still needs it. */
type Listing = Readonly<{ machineId: string; targets: readonly ComputerTargetEntry[]; grants: ComputerGrantStatusV1 | null }>;
type Pick = Readonly<{ machineId: string; key: string }>;
type Notice = Readonly<{ code: string; failure?: ActionExecuteFailure }>;

const TEST_ID = 'voice-show-happier';
/** The name the picker's sentences use for Voice, as everywhere in this card. */
const AGENT = 'Happier';
const execute = createFrontDoorActionExecute();
const selectMachines = (machines: readonly Machine[]) => machines;
const ignore = () => {};
/** Where this App last shared from, so the card starts there again. */
let lastShared: Readonly<{ scope: ServerAccountScope; machineId: string }> | null = null;
const readActiveAccount = () => captureActiveServerAccountScopeLifetime();

/**
 * The one card that shows Voice something (lab `see:picker`): a Browser tab, a window or a whole display. It hangs from
 * the control that opened it; a phone gets the sheet.
 */
export function showVoiceShowHappier(request: Request & Readonly<{ anchor?: PopoverAnchor }>): void {
    const { anchor, ...props } = request;
    Modal.show({
        component: VoiceShowHappierCard,
        props,
        accessibilityLabel: t('voicePresence.showHappier'),
        chrome: {
            ...createAnchoredSheetChrome({ title: t('voicePresence.showHappier'), testID: `${TEST_ID}-modal`, anchor }),
            bodyScroll: 'auto',
            closeWhenAnchored: true,
            closeButtonTestID: `${TEST_ID}-close`,
            dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.9, size: 'md' },
        },
        closeOnBackdrop: true,
    });
}

function VoiceShowHappierCard(props: CustomModalInjectedProps & Request): React.ReactElement | null {
    const { attemptId, onClose } = props;
    // The share belongs to this call and this Account: once either is gone, so is the question.
    const [account] = React.useState(readActiveAccount);
    const current = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, getVoiceSessionAttemptId, getVoiceSessionAttemptId);
    const live = account !== null && current === attemptId;
    React.useEffect(() => { if (!live) onClose(); }, [live, onClose]);
    React.useEffect(() => account?.onRetire(onClose).dispose, [account, onClose]);
    return account && live ? <ShowHappierSources {...props} account={account} /> : null;
}

function ShowHappierSources(props: CustomModalInjectedProps & Request & Readonly<{ account: ServerAccountScopeLifetime }>): React.ReactElement {
    const { feature, account, processor, canUseBrowserTools, onClose, setChrome } = props;
    const { theme } = useUnistyles();
    const router = useRouter();
    const serverId = account.scope.serverId;
    // A Local call answers through its Session's own Agent, which only looks.
    const [session] = React.useState(() => {
        const address = getLocalVoiceVisualSessionAddress();
        return address && readLocalVoicePictureDestination(address);
    });
    const offersBrowser = canUseBrowserTools || session !== null;
    const [tab, setTab] = React.useState<VoiceShowHappierTab>(() =>
        props.initialTab && (props.initialTab !== 'browser' || offersBrowser) ? props.initialTab : offersBrowser ? 'browser' : 'window');
    const kind: TargetKind | null = tab === 'browser' ? null : tab;
    const [refresh, bumpRefresh] = React.useReducer((value: number) => value + 1, 0);

    const lifetime = React.useRef<AbortController | null>(null);
    React.useLayoutEffect(() => {
        const mount = new AbortController();
        lifetime.current = mount;
        return () => mount.abort();
    }, []);
    const [delivery, setDelivery] = React.useState<Awaited<ReturnType<typeof readVoiceSharePictureDelivery>>>(null);
    React.useEffect(() => {
        const mount = lifetime.current!;
        fireAndForget(readVoiceSharePictureDelivery().then(next => {
            if (mount.signal.aborted) return;
            if (next) setDelivery(next);
            else onClose();
        }), { tag: 'VoiceShowHappier.delivery' });
    }, [onClose]);
    const destination = session?.title ?? delivery?.destination ?? processor;
    const imageDestination = session ? undefined : delivery?.destination;

    const [preferred] = React.useState<VoiceVisualAccess>(() => session ? 'see' : readVoiceVisualPreferences(account.scope).defaultAccess);
    /** What the person chose here; until then sharing starts as their preference says. */
    const [chosenAccess, setChosenAccess] = React.useState<VoiceVisualAccess | null>(null);
    const [notice, setNotice] = React.useState<Notice | null>(null);
    const [sharing, setSharing] = React.useState(false);

    // Browser: the tabs Happier runs, as they are now.
    const [views, setViews] = React.useState(() => listRegisteredManagedBrowserViews(account.scope));
    React.useEffect(() => {
        const read = () => setViews(listRegisteredManagedBrowserViews(account.scope));
        read();
        return subscribeRegisteredBrowserViews(read);
    }, [account]);
    const [pickedView, setPickedView] = React.useState<string | null>(null);
    // A choice that went away is asked again, never replaced with a guess.
    const view = pickedView === null ? views[0] ?? null : views.find(({ row }) => row.key === pickedView) ?? null;

    // Window and display: one Machine's own list at a time, because listing starts that computer's driver.
    const machines = useMachineListForServerSelection(serverId, selectMachines);
    const online = machines.filter(machine => isMachineOnline(machine) !== false);
    const thisComputer = useThisComputerMachineId();
    const [openedMachine, setOpenedMachine] = React.useState<string | null>(null);
    const [previousMachine] = React.useState(() => feature.readComputerShare()?.source.machineId
        ?? (lastShared && areServerAccountScopesEqual(lastShared.scope, account.scope) ? lastShared.machineId : null));
    const machine = [openedMachine, previousMachine, thisComputer].reduce<Machine | undefined>((found, id) =>
        found ?? online.find(candidate => candidate.id === id), undefined) ?? online[0];
    const [listing, setListing] = React.useState<Listing | null>(null);
    const [picks, setPicks] = React.useState<Readonly<Partial<Record<TargetKind, Pick>>>>({});
    const chosen = kind && machine && listing?.machineId === machine.id ? resolveChosen(kind, listing, picks[kind]) : null;
    const [confirming, setConfirming] = React.useState(false);
    const asks = confirming && kind === 'display' && chosen !== null;

    const inputDenied = chosen?.grants.input === 'denied';
    const allowsUse = !session && (kind === null ? canUseBrowserTools : !inputDenied);
    // The preference widens nothing by itself where the computer has not granted input; the person's own choice asks there.
    const access: VoiceVisualAccess = !allowsUse ? 'see'
        : chosenAccess ?? (preferred === 'use' && (!chosen || chosen.grants.input === 'granted') ? 'use' : 'see');
    const [display, setDisplay] = React.useState({ viewing: true, input: false });
    const displayName = chosen ? readTargetName(chosen.entry) : '';
    const source = kind ? displayName : view ? readViewName(view.row) : '';

    async function shareView(sharedAccess: VoiceVisualAccess, signal: AbortSignal): Promise<Notice | null> {
        const picker = view && feature.mountVoiceBrowserPicker({
            accountLifetime: account, machineId: view.machineId, processingDestination: destination,
            allowUse: canUseBrowserTools && !session,
            ...(imageDestination ? { imageDestination } : {}),
            listViews: () => [view.row], readView: view.read,
        }, signal);
        if (picker?.disclose({ key: view!.row.key, access: sharedAccess })?.share()) return null;
        return { code: 'browser_changed' };
    }

    async function shareTarget(sharedAccess: VoiceVisualAccess, signal: AbortSignal): Promise<Notice | null> {
        if (!chosen) return null;
        const { machineId, entry, grants } = chosen;
        const scope: ComputerMachinePersonScope = { serverId, machineId, source: { kind: 'machine-person', personId: account.scope.accountId } };
        // The Machine is allowed what this person could still allow Voice, so a later "Allow control" needs no second choice.
        const allowUse = !session && grants.input === 'granted';
        const selected = await createComputerControlClient(scope, execute, account).consentToTarget({ target: entry.target }, allowUse ? 'use' : 'see', signal);
        if (!selected.ok) return { code: selected.code, failure: selected.actionFailure };
        const { selectedTarget, provider, sourceId } = selected.value;
        if (!selectedTarget || !provider || !sourceId) return { code: 'computer_target_not_available' };
        if (signal.aborted) return null;
        const title = readTargetName(entry);
        const shared = await feature.reviewComputerShare({
            source: { machineId, target: selectedTarget, provider }, access: allowUse ? sharedAccess : 'see', processingDestination: destination,
            ...(imageDestination ? { imageDestination } : {}), title,
        }, {
            sourceId, accountLifetime: readServerAccountScopeOwnerLifetime(account), signal, allowUse,
            onShared: next => subscribeToComputerSourceRetirement(scope, next.sourceId, next.signal,
                reason => feature.retireComputerShare(next, reason)),
        }).share();
        if (!('marks' in shared)) return { code: shared.errorCode };
        lastShared = { scope: account.scope, machineId };
        // The Machine's page holds the live picture and its marks.
        router.push(machinePageHref({ door: 'rail', target: { machineId, serverId }, page: 'computer' }) as never);
        return null;
    }

    async function share() {
        const signal = lifetime.current?.signal;
        if (!signal || signal.aborted || sharing) return;
        const sharedAccess = asks ? (display.input ? 'use' : 'see') : access;
        setNotice(null);
        // Sharing starts as See only: letting Voice click and type is its own yes, unless the person said so in Settings or on the display's page.
        if (!asks && sharedAccess === 'use' && preferred !== 'use') {
            const allowed = await Modal.confirm(t('voicePresence.allowControlTitle', { name: source }),
                [t('settingsVoice.visual.useNote'), t('computerUse.picker.goesTo', { destination })].join('\n\n'),
                { signal, confirmText: t('voicePresence.allowControl'), cancelText: t('voicePresence.keepSeeOnly') });
            if (signal.aborted) return;
            if (!allowed) { setChosenAccess('see'); return; }
        }
        setSharing(true);
        try {
            const refused = await (kind ? shareTarget(sharedAccess, signal) : shareView(sharedAccess, signal));
            if (signal.aborted) return;
            if (!refused) { onClose(); return; }
            setNotice(refused);
            setConfirming(false);
            if (refused.code === 'computer_target_not_available') bumpRefresh();
        } finally {
            if (!signal.aborted) setSharing(false);
        }
    }
    const pressShare = React.useRef(share);
    pressShare.current = share;

    const ready = delivery !== null && (kind === null ? view !== null
        : chosen !== null && !needsComputerPermission(chosen.grants, kind === 'display' ? 'see' : access));
    const shareTitle = kind === null ? t('computerUse.picker.shareTab')
        : kind === 'display' ? t('computerUse.picker.shareWholeDisplay') : resolveComputerShareTitle(chosen?.entry ?? null);
    const goesTo = delivery === null ? null
        : session && !session.acceptsPictures ? t('common.imageInputUnsupported', { agent: destination })
        : !session && !delivery.seesPictures ? t('computerUse.picker.voiceShareTextOnly', { agent: destination })
        : t('computerUse.picker.goesTo', { destination });
    React.useEffect(() => {
        if (asks) {
            const back = () => setConfirming(false);
            setChrome?.({
                kind: 'card', screenKey: 'display', title: '',
                leading: <ModalBackButton presentation="flow" onPress={back} disabled={sharing} testID={`${TEST_ID}-back`} />,
                footer: <ModalCardFooterActions phoneCancel cancel={{ onPress: back, disabled: sharing, testID: `${TEST_ID}-cancel` }}>
                    <RoundButton title={t('computerUse.picker.shareDisplay')} disabled={!display.viewing} loading={sharing}
                        onPress={() => void pressShare.current()} testID={`${TEST_ID}-share-display`} />
                </ModalCardFooterActions>,
            });
            return;
        }
        // Each tab is a screen of its own, so the card fits it instead of keeping the height of a taller one.
        setChrome?.({
            kind: 'card', screenKey: `sources:${tab}`, title: t('voicePresence.showHappier'), leading: null,
            footer: <ModalCardFooterActions lead={goesTo ? <View style={styles.destination}>
                <Icon name="lock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text variant="meta" style={styles.quiet} testID={`${TEST_ID}-destination`}>{goesTo}</Text>
            </View> : undefined}>
                <RoundButton title={shareTitle} disabled={!ready} loading={sharing}
                    onPress={() => {
                        if (kind !== 'display') { void pressShare.current(); return; }
                        setNotice(null);
                        setDisplay({ viewing: true, input: allowsUse && preferred === 'use' && chosen?.grants.input === 'granted' });
                        setConfirming(true);
                    }} testID={`${TEST_ID}-share`} />
            </ModalCardFooterActions>,
        });
    }, [allowsUse, asks, chosen?.grants.input, display.viewing, goesTo, kind, preferred, ready, setChrome, shareTitle, sharing, tab, theme]);

    if (asks) {
        const inputGranted = chosen.grants.input === 'granted';
        return <View style={styles.root}>
            <View style={styles.question} testID={`${TEST_ID}-display-question`}>
                <Icon name="desktop" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />
                <Text variant="heading" style={styles.centered}>{t('computerUse.picker.wholeDisplayTitle')}</Text>
                <Text variant="meta" style={[styles.quiet, styles.centered]}>{t('computerUse.picker.wholeDisplayBody', { display: displayName })}</Text>
            </View>
            <ItemGroup>
                <Item title={t('computerUse.picker.allowViewing')} showChevron={false} testID={`${TEST_ID}-allow-viewing`}
                    rightElement={<Switch value={display.viewing} disabled={sharing}
                        onValueChange={viewing => setDisplay(current => ({ viewing, input: viewing && current.input }))} />} />
                {session ? null : <Item title={t('computerUse.picker.allowInput')} showChevron={false} testID={`${TEST_ID}-allow-input`}
                    subtitle={inputGranted ? t('settingsVoice.visual.useNote')
                        : `${t('computerUse.permission.input')}: ${t(inputDenied ? 'computerUse.permission.denied' : 'computerUse.permission.unknown')}`}
                    subtitleLines={0}
                    rightElement={<Switch value={display.input} disabled={sharing || !display.viewing || !inputGranted}
                        onValueChange={input => setDisplay(current => ({ ...current, input }))} />} />}
            </ItemGroup>
        </View>;
    }
    const tabs = [
        ...(offersBrowser ? [{ id: 'browser' as const, label: t('computerUse.picker.tabBrowser') }] : []),
        { id: 'window' as const, label: t('computerUse.picker.tabWindow') },
        { id: 'display' as const, label: t('settingsVoice.visual.whole_display') },
    ];
    return <View style={styles.root} testID={TEST_ID}>
        <View style={styles.head}>
            <SegmentedTabBar<VoiceShowHappierTab> tabs={tabs} activeTabId={tab} testIDPrefix={`${TEST_ID}-tab`}
                accessibilityLabel={t('voicePresence.showHappier')}
                onSelectTab={next => { setTab(next); setNotice(null); }} />
            <View style={styles.line}>
                <Text variant="body" style={[styles.quiet, styles.grow]}>
                    {t(tab === 'browser' ? 'computerUse.picker.tabBrowserLine' : tab === 'window' ? 'computerUse.picker.tabWindowLine' : 'computerUse.picker.tabDisplayLine')}
                </Text>
                {kind && online.length > 0 ? <IconButton variant="plain" iconName="arrows-clockwise" accessibilityLabel={t('computerUse.picker.refresh')}
                    tooltip={t('computerUse.picker.refresh')} onPress={() => { setNotice(null); bumpRefresh(); }} testID={`${TEST_ID}-refresh`} /> : null}
            </View>
        </View>
        {kind === null
            ? views.length === 0 ? <SurfaceStateCard kind="empty" iconName="globe" title={t('voicePresence.browser.noTabs')} testID={`${TEST_ID}-no-tabs`} />
                : <ItemGroup accessibilityRole="radiogroup" accessibilityLabel={t('computerUse.picker.tabBrowser')}>
                    {views.map(({ row }) => {
                        const selected = row.key === view?.row.key;
                        return <Item key={row.key} testID={`${TEST_ID}-browser-tab`} title={readViewName(row)}
                            subtitle={row.title && row.url ? formatBrowserDisplayUrl(row.url) : undefined}
                            icon={<Icon name="globe" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                            accessibilityRole="radio" webRole="radio" selected={selected} showChevron={false}
                            rightElement={selected ? <Icon name="check" size={ICON_SIZE.md} color={theme.colors.text.primary} /> : undefined}
                            onPress={() => { setPickedView(row.key); setNotice(null); }} />;
                    })}
                </ItemGroup>
            : !machine && machines.length > 0 ? <ItemGroup>
                {/* None of them can be asked now: each says so in the machine picker's own words. */}
                {machines.map(offline => <Item key={offline.id} testID={`${TEST_ID}-machine:${offline.id}`} showChevron={false}
                    title={getMachineDisplayName(offline, machines)}
                    subtitle={describeMachinePresenceLine(offline, undefined, null, account.scope).label}
                    icon={<Icon name="laptop" size={ICON_SIZE.md} color={theme.colors.text.secondary} />} />)}
            </ItemGroup>
            : !machine ? <SurfaceStateCard kind="empty" iconName="laptop" title={t('accountPopover.noMachines')} testID={`${TEST_ID}-no-machines`} />
            : <>
                <MachineTargets key={machine.id} machineId={machine.id} serverId={serverId} account={account}
                    machineName={getMachineDisplayName(machine, machines)} titled={online.length > 1} kind={kind} refresh={refresh}
                    access={kind === 'window' && chosen ? access : 'see'}
                    selectedKey={chosen ? computerTargetKey(chosen.entry.target) : null}
                    onSelect={key => { setPicks(current => ({ ...current, [kind]: { machineId: machine.id, key } })); setNotice(null); }}
                    onListed={setListing} />
                {online.length > 1 ? <ItemGroup>
                    {online.filter(other => other !== machine).map(other => <Item key={other.id} testID={`${TEST_ID}-machine:${other.id}`}
                        title={getMachineDisplayName(other, machines)}
                        icon={<Icon name="laptop" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                        onPress={() => { setOpenedMachine(other.id); setNotice(null); }} />)}
                </ItemGroup> : null}
            </>}
        {notice ? notice.code === 'browser_changed'
            ? <Text variant="meta" style={styles.inset} accessibilityLiveRegion="polite" testID={`${TEST_ID}-notice`}>{t('voicePresence.browser.shareUnavailable')}</Text>
            : <ComputerTargetNotice code={notice.code} failure={notice.failure} testID={`${TEST_ID}-notice`} /> : null}
        {kind === 'display' ? <View style={[styles.inset, styles.warning]} testID={`${TEST_ID}-display-exposure`}>
            <Icon name="warning" size={ICON_SIZE.sm} color={theme.colors.state.warning.foreground} />
            <Text variant="body" style={styles.grow}>{t('computerUse.picker.displayExposure')}</Text>
        </View> : <View style={styles.inset}>
            {session || (kind === null && !canUseBrowserTools)
                ? <Text variant="meta" style={styles.quiet}>{t('computerUse.picker.accessSeeOnly', { agent: AGENT })}</Text>
                : <SegmentedChoiceItem<VoiceVisualAccess> presentation="flow" title={t('computerUse.picker.access', { agent: AGENT })}
                    value={access} onChange={setChosenAccess} disabled={sharing}
                    testID={`${TEST_ID}-access`} testIDPrefix={`${TEST_ID}-access`}
                    options={[
                        { id: 'see', label: t('computerUse.picker.accessSeeShort'), description: t('computerUse.picker.accessSeeOnly', { agent: AGENT }) },
                        { id: 'use', label: t('settingsVoice.visual.use'), description: t('settingsVoice.visual.useNote'),
                            unavailableReason: kind && inputDenied ? `${t('computerUse.permission.input')}: ${t('computerUse.permission.denied')}` : undefined },
                    ]} />}
        </View>}
    </View>;
}

/** One Machine's windows or displays, with that Machine's own waits, permissions and repairs in their place. */
const MachineTargets = React.memo(function MachineTargets(props: Readonly<{
    machineId: string;
    machineName: string;
    serverId: string;
    account: ServerAccountScopeLifetime;
    titled: boolean;
    kind: TargetKind;
    access: VoiceVisualAccess;
    selectedKey: string | null;
    refresh: number;
    onSelect(key: string): void;
    onListed(listing: Listing | null): void;
}>) {
    const { machineId, serverId, account, refresh, onListed } = props;
    const scope = React.useMemo<ComputerMachinePersonScope>(() => ({
        serverId, machineId, source: { kind: 'machine-person', personId: account.scope.accountId },
    }), [account, machineId, serverId]);
    const picker = useComputerTargetPicker({ scope, execute, accountLifetime: account, onSelected: ignore, onClose: ignore });
    const repair = useComputerDriverRepair(scope, account, picker.retry, picker.recovery);
    const { retry, state } = picker;
    const readAt = React.useRef(refresh);
    React.useEffect(() => {
        if (readAt.current === refresh) return;
        readAt.current = refresh;
        retry();
    }, [refresh, retry]);
    React.useEffect(() => {
        onListed(state.kind === 'loading' ? null
            : state.kind === 'ready' ? { machineId, targets: state.targets, grants: state.grants } : { machineId, targets: [], grants: null });
    }, [machineId, onListed, state]);
    return <ComputerTargetPicker density="source" targetKind={props.kind} machineTitled={props.titled} machineName={props.machineName}
        state={state} selectedKey={props.selectedKey} onSelect={props.onSelect}
        access={props.access} onAccessChange={ignore} sharing={false} noticeCode={null}
        canStopSharing={false} onShare={ignore} onStopSharing={ignore} onCancel={ignore}
        onRetry={retry} onRepairDriver={repair.repair} repairingDriver={repair.repairing}
        onOpenSettings={picker.requestSettings} openSettings={picker.openSettings} openSettingsFailure={picker.openSettingsFailure}
        agentName={AGENT} policy={NO_POLICY} testID={`${TEST_ID}-computer`} />;
});
const NO_POLICY = { asksBeforeScreenshots: false, asksBeforeInput: false } as const;

/** The person's pick on this Machine, or the first one offered. A pick that went away is asked again. */
function resolveChosen(kind: TargetKind, { machineId, targets, grants }: Listing, pick: Pick | undefined) {
    const groups = groupComputerTargets(targets);
    const entries = kind === 'display' ? groups.displays : groups.windows;
    const entry = pick?.machineId === machineId ? entries.find(({ target }) => computerTargetKey(target) === pick.key) : entries[0];
    return entry && grants?.capture === 'granted' ? { machineId, entry, grants } : null;
}

/** A window's own title says which of an app's windows it is, once it is shared. */
function readTargetName(entry: ComputerTargetEntry): string {
    return (entry.target.kind === 'display' ? entry.label?.trim() || entry.title?.trim() : entry.title?.trim() || entry.appName?.trim())
        || t('computerUse.presentation.tabFallback');
}

function readViewName(row: Readonly<{ title?: string | null; url?: string | null }>): string {
    return row.title?.trim() || (row.url ? formatBrowserDisplayUrl(row.url) : '') || t('computerUse.presentation.sourceBrowser');
}

const styles = StyleSheet.create(theme => ({
    root: { gap: theme.space.s12, paddingBottom: theme.space.s4 },
    head: { gap: theme.space.s8, paddingHorizontal: theme.space.s16 },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    grow: { flex: 1, minWidth: 0 },
    inset: { marginHorizontal: theme.space.s16 },
    warning: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
    destination: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    question: { alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s24 },
    centered: { textAlign: 'center' },
}));
