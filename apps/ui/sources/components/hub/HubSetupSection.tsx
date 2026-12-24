import { HOME_SETUP_STEP_TITLES } from '@/components/hub/setup/homeSetupStepTitles';
import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useAuth } from '@/auth/context/AuthContext';
import { useRecoveryKeyReminder } from '@/components/account/useRecoveryKeyReminder';
import { useHomesJourneySetupItems } from '@/components/homes/journeys/useHomesJourneySetupItems';
import { useConnectServicesSetupItem } from '@/components/settings/connectedServices/home/useConnectServicesSetupItem';
import { HOME_CONNECT_INVITATION_STEP_ID } from '@/components/settings/connectedServices/home/selectHomeConnectInvitations';
import { FIRST_AGENT_SETUP_STEP_ID, useFirstAgentSetupItem } from '@/components/machines/agents/useFirstAgentSetupItem';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { usePluginAdministrationSummary } from '@/components/settings/plugins/model/pluginAdministrationSummary';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useScannedAuthUrlProcessor } from '@/hooks/auth/useScannedAuthUrlProcessor';
import { useConnectTerminal } from '@/hooks/session/useConnectTerminal';
import { Modal } from '@/modal';
import { useAllMachines, useIsActiveMachineListSettled } from '@/sync/domains/state/storage';
import { t } from '@/text';

import type { HubSectionProps } from './hubSectionProps';
import { useHomeSetupDismissals } from './layout/useHomeSetupDismissals';
import { useHasHomeArrived } from './homeArrival';
import { useHomeHubBuiltinWidgetShown } from './layout/useHomeHubArtifactLayout';
import { homeHasMachine } from '@/components/machines/add/machineAddPaths';
import { resolveMachineStartStep, useMachineStartStepPresentation, type MachineStartStep } from '@/components/machines/add/machineStartStep';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { useSetupDevice } from './setup/useSetupDevice';
import { PERSONALIZE_SETUP_ENTRY_ID } from '@/components/onboarding/personalize/personalizeFlowModel';
import { usePersonalizeSetupItem } from '@/components/onboarding/personalize/usePersonalizeSetupItem';
import { ADD_NAME_SETUP_STEP_ID, useAddNameSetupItem } from '@/components/account/useAddNameSetupItem';
import { useAskHappierOfferVisible } from '@/components/sessions/bots/useAskHappierOffer';
import { useAskHappierSetupItem } from '@/components/sessions/bots/useAskHappierSetupItem';
import { useTeamSetupItems } from './setup/useTeamSetupItems';
import { SetupBlockGrid, type SetupBlockItem } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { SetupBlockTile } from '@/components/ui/setupBlocks/SetupBlockTile';

const selectHomeHasMachine = (machines: Parameters<typeof homeHasMachine>[0]) => homeHasMachine(machines) === true;

/** What a button does. */
type SetupActionId = 'recoveryKey' | 'addMachine' | 'showAddPhonePage' | 'scanTerminal' | 'enterTerminalUrl' | 'browsePlugins' | 'startFromTemplate';

/**
 * One "Get set up" item. The id is also the step id a dismissal stores on the Account layout
 * (`setup:<id>`), so it must stay stable.
 */
type SetupEntryId = 'recoveryKey' | 'addPhone' | 'addMachine' | 'connectComputer' | 'browsePlugins' | 'startFromTemplate';

type SetupEntryAction = Readonly<{ id: SetupActionId; label: string; testID: string }>;

/** What an entry grows into on Home, in place of its action there. */
type SetupEntryPanel = 'pairPhone' | 'scanComputer' | 'addMachine';

/** One thing to set up: one row (or tile), counted once, with its action and at most one alternative. */
type SetupEntry = Readonly<{
    id: SetupEntryId;
    testID: string;
    icon: IconName;
    title: string;
    subtitle: string;
    /** What pressing its button does in the Settings checklist (and on Home when it has no panel). */
    action: SetupEntryAction;
    /** Another way to complete the same step, as a second button on the row ("Paste link"). */
    alternative?: SetupEntryAction;
    /** On Home, the button grows the tile into this panel instead (the setup becomes the setup itself). */
    panel?: SetupEntryPanel;
    /** `step`: it has a done state this device can see and counts toward progress. `action`: it never does. */
    kind: 'step' | 'action';
    disabled?: boolean;
}>;

type SetupStep = Readonly<{ id: SetupEntryId; done: boolean }>;
type SetupPresentation = 'tiles' | 'checklist';

const TERMINAL_AUTH_URL_PROCESSOR_OPTIONS = { allowedUrlKind: 'terminal' } as const;
const PROGRESS_METER_WIDTH = 72;

/**
 * What is left to set up. Steps are the things whose completion this device can truthfully see —
 * a first machine (once the Home's machine list is known) and the recovery key (saved or dismissed
 * counts as done), plus Add your phone once its launched pairing flow succeeds or is dismissed.
 * Each disappears once done. Connecting a computer and browsing plugins remain actions.
 *
 * `tiles` (Home) leads with Add a machine, then shows, on a computer, Add your phone;
 * on a phone, Connect a computer (lab I1/I1p). Every tile has a dismiss that the
 * Account layout keeps (Customize → Hidden setup steps brings them back), and the section leaves
 * when nothing is left. `checklist` (the Settings Overview) lists the steps and the ways to connect a
 * device as rows under a meter counting the done steps out of those plus the rows this device shows.
 */
export const HubSetupSection = React.memo(function HubSetupSection(props: HubSectionProps & Readonly<{
    presentation?: SetupPresentation;
    /** Home knows computers but none is running: the machine step says what that computer still needs. */
    machineStopped?: boolean;
    /** Nothing has been started on this Home yet: a ready-made starter is one way to begin. */
    noSessionsYet?: boolean;
}>) {
    return props.presentation === 'checklist'
        ? <HubSetupChecklist menu={props.menu} />
        : <HubSetupTiles menu={props.menu} machineStopped={props.machineStopped} noSessionsYet={props.noSessionsYet} />;
});

/** The entries this device shows, from the canonical owners of each step's truth. */
function useSetupEntries(presentation: SetupPresentation, openPanelId: string | null = null, isConnectingTerminal = false, noSessionsYet = false) {
    const router = useRouter();
    const auth = useAuth();
    const { settled, hidden, dismiss } = useHomeSetupDismissals();
    const { isComputer, isPhone, tileLayout } = useSetupDevice();
    // Only a machine known to have no installed plugins is an invitation; unknown shows nothing.
    const plugins = usePluginAdministrationSummary({ enabled: presentation === 'checklist' || (settled && !hidden.has('browsePlugins')) });
    const suggestPlugins = plugins.known && plugins.userInstalled === 0;
    const recoveryKey = useRecoveryKeyReminder({ surface: 'hubTile' });
    // "The Home has a machine" is the add-machine owner's one rule (revoked machines don't count).
    // One boolean from the list, so Machine publications do not redraw the Home tile.
    const hasMachine = useAllMachines(selectHomeHasMachine);
    const machineListSettled = useIsActiveMachineListSettled();
    const tiles = presentation === 'tiles';
    // Get set up keeps only what no widget covers (owner 10-31; 58d AF1): while Home shows the Machines
    // widget, its empty state is the ways to add a machine, so Home's tiles drop their machine steps.
    const machinesWidgetCarriesSetup = useHomeHubBuiltinWidgetShown('machine_fleet') && tiles && !hasMachine;

    const steps: SetupStep[] = [
        ...(isComputer && auth.isAuthenticated ? [{ id: 'addPhone' as const, done: hidden.has('addPhone') }] : []),
        ...(machineListSettled ? [{ id: 'addMachine' as const, done: hasMachine }] : []),
        ...(recoveryKey.step !== null ? [{ id: 'recoveryKey' as const, done: recoveryKey.step === 'done' }] : []),
    ];
    const open = new Set(steps.filter((step) => !step.done).map((step) => step.id));

    // The closed first-machine invitation leaves once the list confirms it. Its open flow stays
    // mounted through arrival so the person can use the success card's next step, then close it.
    const addMachine: SetupEntry | null = (tiles && openPanelId === 'addMachine')
        || (!machinesWidgetCarriesSetup && ((tiles && !machineListSettled) || open.has('addMachine'))) ? {
        id: 'addMachine',
        testID: 'hub-setup.addMachine',
        icon: 'hard-drives',
        title: t(HOME_SETUP_STEP_TITLES.addMachine),
        subtitle: !tiles
            ? t('settingsOverview.addMachineSubtitle')
            : isPhone ? t('homeSetup.phoneAddMachineSubtitle') : t('homeSetup.addMachineSubtitle'),
        action: {
            id: 'addMachine',
            label: tiles && isPhone ? t('homeSetup.phoneAddMachineAction') : t('settingsOverview.setupActionAddMachine'),
            testID: 'hub-setup.addMachine.action',
        },
        // On Home the ways to add a machine open in place; the checklist leads to their page.
        ...(tiles ? { panel: 'addMachine' as const } : {}),
        kind: open.has('addMachine') ? 'step' : 'action',
    } : null;

    const entries: SetupEntry[] = [
        ...(open.has('recoveryKey') ? [{
            id: 'recoveryKey' as const,
            testID: 'hub-setup.recoveryKey',
            icon: 'key' as const,
            title: t(HOME_SETUP_STEP_TITLES.recoveryKey),
            subtitle: t('settingsOverview.saveRecoveryKeySubtitle'),
            action: { id: 'recoveryKey' as const, label: t('settingsOverview.setupActionSaveKey'), testID: 'hub-setup.recoveryKey.action' },
            kind: 'step' as const,
        }] : []),
        ...(open.has('addPhone') ? [{
            id: 'addPhone' as const,
            testID: 'settings-add-your-phone-shortcut',
            icon: 'device-mobile' as const,
            title: t(HOME_SETUP_STEP_TITLES.addPhone),
            subtitle: tiles ? t('homeSetup.addPhoneSubtitle') : t('settings.addYourPhoneSubtitle'),
            action: {
                id: 'showAddPhonePage' as const,
                label: tiles ? t('homeSetup.addPhoneAction') : t('settingsOverview.setupActionShowQr'),
                testID: 'settings-add-your-phone-shortcut.action',
            },
            panel: 'pairPhone' as const,
            kind: 'step' as const,
        }] : []),
        // Connecting a computer from a phone is one step with two ways to do it: scan the code its
        // terminal shows, or paste its link. On Home the scan opens the camera in place.
        ...(isPhone && !machinesWidgetCarriesSetup ? [{
            id: 'connectComputer' as const,
            testID: 'hub-setup.connectComputer',
            icon: 'laptop' as const,
            title: t(HOME_SETUP_STEP_TITLES.connectComputer),
            subtitle: isConnectingTerminal ? t('common.scanning') : t('homeSetup.connectComputerSubtitle'),
            action: {
                id: 'scanTerminal' as const,
                label: t('settingsOverview.setupActionScan'),
                testID: tiles ? 'hub-setup.connectComputer.action' : 'settings-connect-terminal-scan',
            },
            ...(tiles ? { panel: 'scanComputer' as const } : {
                alternative: { id: 'enterTerminalUrl' as const, label: t('settingsOverview.setupActionPasteLink'), testID: 'settings-connect-terminal-enter-url' },
            }),
            kind: 'action' as const,
            disabled: isConnectingTerminal,
        }] : []),
        ...(addMachine ? [addMachine] : []),
        ...(tiles && noSessionsYet && hasMachine ? [{
            id: 'startFromTemplate' as const,
            testID: 'hub-setup.startFromTemplate',
            icon: 'rocket-launch' as const,
            title: t(HOME_SETUP_STEP_TITLES.startFromTemplate),
            subtitle: t('newApp.homeStartersSubtitle'),
            action: { id: 'startFromTemplate' as const, label: t('settingsOverview.setupActionBrowse'), testID: 'hub-setup.startFromTemplate.action' },
            kind: 'action' as const,
        }] : []),
        ...(suggestPlugins ? [{
            id: 'browsePlugins' as const,
            testID: 'settings-overview-browse-plugins',
            icon: 'squares-four' as const,
            title: t(HOME_SETUP_STEP_TITLES.browsePlugins),
            subtitle: t('settingsOverview.browsePluginsSubtitle'),
            action: { id: 'browsePlugins' as const, label: t('settingsOverview.setupActionBrowse'), testID: 'settings-overview-browse-plugins.action' },
            kind: 'action' as const,
        }] : []),
    ];

    const saveRecoveryKey = recoveryKey.save;
    const runAction = React.useCallback(async (id: SetupActionId) => {
        if (id === 'recoveryKey') {
            await saveRecoveryKey();
            return;
        }
        if (id === 'addMachine') {
            router.push(SETTINGS_ROUTES.machinesAdd as never);
            return;
        }
        if (id === 'showAddPhonePage') {
            router.push('/settings/add-phone?setupStep=addPhone');
            return;
        }
        if (id === 'browsePlugins') {
            router.push('/settings/plugins');
            return;
        }
        if (id === 'startFromTemplate') {
            router.push(buildPluginsHomeRoute('app', { view: 'kind', kind: 'starter' }));
            return;
        }
    }, [router, saveRecoveryKey]);

    return { entries, steps, open, runAction, tileLayout, settled, hidden, dismiss };
}

/**
 * One identity per key whose body is the latest closure. A tile's handler then keeps its identity while
 * the host's hooks settle (so the memoized tile is not re-rendered for a closure it would call the same way).
 */
function useKeyedLatestCallbacks(): (key: string, run: () => void) => () => void {
    const slots = React.useRef(new Map<string, { run: () => void; call: () => void }>());
    return React.useCallback((key, run) => {
        let slot = slots.current.get(key);
        if (!slot) {
            const created = { run, call: () => created.run() };
            slots.current.set(key, created);
            slot = created;
        }
        slot.run = run;
        return slot.call;
    }, []);
}

/** Home's Get set up: tiles on a computer, rows on a phone; each grows in place when it can. */
function HubSetupTiles(props: HubSectionProps & Readonly<{ machineStopped?: boolean; noSessionsYet?: boolean }>) {
    const [openPanelId, setOpenPanelId] = React.useState<string | null>(null);
    const { entries, runAction, tileLayout, settled, hidden, dismiss } = useSetupEntries('tiles', openPanelId, false, props.noSessionsYet);
    const stable = useKeyedLatestCallbacks();
    const phone = tileLayout === 'row';
    // A retained pairing or setup form still belongs to the Home that opened it.
    // Its panel survives a focus change while the next Home's layout settles.
    const canShow = (id: string) => (settled || openPanelId === id) && !hidden.has(id);
    // The Homes journeys' steps lead the row (lab order: J6 laptop nudge, J2 reconcile, K1 "Already
    // use Happier?"); they share this row's morph and its dismissed-steps store.
    const journeyItems = useHomesJourneySetupItems({ onDismiss: dismiss, layout: tileLayout, canShow });
    const capacityWidgetShown = useHomeHubBuiltinWidgetShown('usage_capacity');
    const thisComputerMachineId = useThisComputerMachineId();
    const selectStartStep = React.useCallback((machines: Parameters<typeof resolveMachineStartStep>[0]) =>
        resolveMachineStartStep(machines, thisComputerMachineId), [thisComputerMachineId]);
    const startStep = useAllMachines(selectStartStep);
    // The Machines widget says it itself, and an open Add a machine follows its own computer to the end.
    const machinesWidgetShown = useHomeHubBuiltinWidgetShown('machine_fleet');
    const machineStep = props.machineStopped && !machinesWidgetShown && openPanelId !== 'addMachine' ? startStep : null;
    const voice = useHostedSetupBlock();
    const personalize = useHostedSetupBlock();
    const firstAgent = useHostedSetupBlock();
    const services = useHostedSetupBlock();
    const askHappier = useHostedSetupBlock();
    const addName = useHostedSetupBlock();
    // "Set up for {team}" (lab team-setup L4): one block per Team with a setup this person has not hidden; it leads the row.
    const teamSetupItems = useTeamSetupItems({ layout: tileLayout });
    const visible = entries.filter((entry) => !hidden.has(entry.id));

    const items: SetupBlockItem[] = visible.map((entry) => ({
        id: entry.id,
        renderTile: ({ open }) => (
            <SetupBlockTile
                testID={entry.testID}
                layout={tileLayout}
                icon={entry.icon}
                title={entry.title}
                subtitle={entry.subtitle}
                disabled={entry.disabled}
                action={{
                    label: entry.action.label,
                    testID: entry.action.testID,
                    onPress: stable(`action:${entry.id}`, entry.panel ? open : () => { void runAction(entry.action.id); }),
                }}
                dismiss={{
                    label: t('homeSetup.dismiss', { title: entry.title }),
                    tooltip: t('homeSetup.dismissTooltip'),
                    onPress: stable(`dismiss:${entry.id}`, () => dismiss(entry.id)),
                }}
            />
        ),
        ...(entry.panel ? { renderPanel: ({ close }: Readonly<{ close: () => void }>) => renderSetupPanel(entry.panel!, close, () => dismiss('addPhone')) } : {}),
    }));
    // Nothing runs before there is a computer, so adding one leads.
    const addMachineItem = items.filter((item) => item.id === 'addMachine');

    const allItems: SetupBlockItem[] = [
        ...(machineStep ? [{ id: 'startMachine', renderTile: () => <StartMachineTile step={machineStep} layout={tileLayout} /> }] : []),
        ...addMachineItem,
        ...teamSetupItems,
        ...(personalize.item && phone ? [personalize.item] : []),
        ...(firstAgent.item ? [firstAgent.item] : []),
        ...journeyItems,
        ...(addName.item ? [addName.item] : []),
        ...(voice.item ? [voice.item] : []),
        ...items.filter((item) => item.id !== 'addMachine'),
        ...(personalize.item && !phone ? [personalize.item] : []),
        ...(services.item ? [services.item] : []),
        ...(askHappier.item ? [askHappier.item] : []),
    ];
    return (
        <>
            <VoiceSetupBlockHost layout={tileLayout} store={voice.store} />
            {canShow(PERSONALIZE_SETUP_ENTRY_ID) ? (
                <PersonalizeSetupBlockHost store={personalize.store} onDismiss={dismiss} />
            ) : null}
            {canShow(FIRST_AGENT_SETUP_STEP_ID) ? (
                <FirstAgentSetupBlockHost store={firstAgent.store} phone={phone} />
            ) : null}
            {!capacityWidgetShown && canShow(HOME_CONNECT_INVITATION_STEP_ID) ? (
                <ConnectServicesSetupBlockHost store={services.store} layout={tileLayout} />
            ) : null}
            <AskHappierSetupBlockHost store={askHappier.store} layout={tileLayout} />
            {canShow(ADD_NAME_SETUP_STEP_ID) ? (
                <AddNameSetupBlockHost store={addName.store} layout={tileLayout} hidden={hidden} onDismiss={dismiss} />
            ) : null}
            {allItems.length > 0 ? (
                <HubSetupGridView items={allItems} phone={phone} menu={props.menu} onOpenChange={setOpenPanelId} />
            ) : null}
        </>
    );
}

/** The machine step while no known computer runs. It leaves by itself once one does, so it has no dismissal. */
function StartMachineTile(props: Readonly<{ step: MachineStartStep; layout: SetupBlockLayout }>) {
    const { title, reason, action } = useMachineStartStepPresentation(props.step);
    return <SetupBlockTile testID="hub-setup.startMachine" layout={props.layout} icon="hard-drives" title={title} subtitle={reason}
        action={{ ...action, testID: 'hub-setup.startMachine.action' }} />;
}

type HostedSetupBlockStore = Readonly<{
    get(): SetupBlockItem | null;
    set(item: SetupBlockItem | null): void;
    subscribe(listener: () => void): () => void;
}>;

function createHostedSetupBlockStore(): HostedSetupBlockStore {
    let item: SetupBlockItem | null = null;
    const listeners = new Set<() => void>();
    return {
        get: () => item,
        set(next) {
            if (next === item) return;
            item = next;
            for (const listener of listeners) listener();
        },
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}

/**
 * The row's view of a block owned by its own host: a stable grid item that changes only when the
 * block appears, leaves, changes span or gains/loses a panel. The tile and panel read the host's
 * latest block themselves.
 */
function useHostedSetupBlock(): Readonly<{ store: HostedSetupBlockStore; item: SetupBlockItem | null }> {
    const [store] = React.useState(createHostedSetupBlockStore);
    const readShape = React.useCallback(() => {
        const item = store.get();
        return item ? `${item.id}\u0000${item.span ?? ''}\u0000${item.renderPanel ? 1 : 0}${item.registerPresentation ? 1 : 0}${item.requestClose ? 1 : 0}` : '';
    }, [store]);
    const shape = React.useSyncExternalStore(store.subscribe, readShape, readShape);
    const item = React.useMemo((): SetupBlockItem | null => {
        const current = store.get();
        if (!shape || !current) return null;
        return {
            id: current.id,
            ...(current.span !== undefined ? { span: current.span } : {}),
            renderTile: (controls) => <HostedSetupBlockTile store={store} controls={controls} />,
            ...(current.renderPanel ? { renderPanel: (controls: Readonly<{ close: () => void }>) => <HostedSetupBlockPanel store={store} controls={controls} /> } : {}),
            // Presentation and dismissal enter the host's latest block, never a captured one.
            ...(current.registerPresentation ? { registerPresentation: (controls: Parameters<NonNullable<SetupBlockItem['registerPresentation']>>[0]) =>
                store.get()?.registerPresentation?.(controls) ?? (() => {}) } : {}),
            ...(current.requestClose ? { requestClose: () => store.get()?.requestClose?.() } : {}),
        };
    }, [shape, store]);
    return { store, item };
}

const VoiceSetupBlock = retryableLazy(async () => ({
    default: (await import('@/voice/settings/setup/VoiceSetupItem')).VoiceSetupBlockProjection,
}));

function VoiceSetupBlockHost(props: Readonly<{
    layout: 'card' | 'row' | 'wide';
    store: HostedSetupBlockStore;
}>) {
    const admitted = useHasHomeArrived();

    // A focus change after arrival retains the open setup panel and its local state.
    return admitted ? <React.Suspense fallback={null}>
        <VoiceSetupBlock layout={props.layout} publish={props.store.set} />
    </React.Suspense> : null;
}

type SetupBlockHost = Readonly<{ store: HostedSetupBlockStore }>;
type SetupBlockLayout = 'card' | 'row';

function HostedSetupBlockPublication({ store, item }: SetupBlockHost & Readonly<{ item: SetupBlockItem | null }>) {
    React.useLayoutEffect(() => { store.set(item); }, [item, store]);
    React.useLayoutEffect(() => () => store.set(null), [store]);
    return null;
}

const PersonalizeSetupBlockHost = React.memo(function PersonalizeSetupBlockHost(
    props: SetupBlockHost & Readonly<{ onDismiss: (id: string) => void }>,
) {
    const item = usePersonalizeSetupItem({ onDismiss: props.onDismiss });
    return <HostedSetupBlockPublication store={props.store} item={item} />;
});

const FirstAgentSetupBlockHost = React.memo(function FirstAgentSetupBlockHost(
    props: SetupBlockHost & Readonly<{ phone: boolean }>,
) {
    const item = useFirstAgentSetupItem({ phone: props.phone });
    return <HostedSetupBlockPublication store={props.store} item={item} />;
});

const ConnectServicesSetupBlockHost = React.memo(function ConnectServicesSetupBlockHost(
    props: SetupBlockHost & Readonly<{ layout: SetupBlockLayout }>,
) {
    const item = useConnectServicesSetupItem({ layout: props.layout });
    return <HostedSetupBlockPublication store={props.store} item={item} />;
});

const AskHappierSetupBlockHost = React.memo(function AskHappierSetupBlockHost(
    props: SetupBlockHost & Readonly<{ layout: SetupBlockLayout }>,
) {
    return useAskHappierOfferVisible() ? <AskHappierSetupBlockContent {...props} /> : null;
});

function AskHappierSetupBlockContent(props: SetupBlockHost & Readonly<{ layout: SetupBlockLayout }>) {
    const item = useAskHappierSetupItem({ layout: props.layout });
    return <HostedSetupBlockPublication store={props.store} item={item} />;
}

const AddNameSetupBlockHost = React.memo(function AddNameSetupBlockHost(
    props: SetupBlockHost & Parameters<typeof useAddNameSetupItem>[0],
) {
    const item = useAddNameSetupItem(props);
    return <HostedSetupBlockPublication store={props.store} item={item} />;
});

function useHostedSetupBlockItem(store: HostedSetupBlockStore): SetupBlockItem | null {
    return React.useSyncExternalStore(store.subscribe, store.get, store.get);
}

function HostedSetupBlockTile(props: Readonly<{ store: HostedSetupBlockStore; controls: Parameters<SetupBlockItem['renderTile']>[0] }>) {
    const item = useHostedSetupBlockItem(props.store);
    return <>{item ? item.renderTile(props.controls) : null}</>;
}

function HostedSetupBlockPanel(props: Readonly<{ store: HostedSetupBlockStore; controls: Readonly<{ close: () => void }> }>) {
    const item = useHostedSetupBlockItem(props.store);
    return <>{item?.renderPanel ? item.renderPanel(props.controls) : null}</>;
}

/** "Get set up" as drawn: the title, ⋯, and the set-up blocks (the `/dev/home` fixture draws it too). */
export function HubSetupGridView(props: Readonly<{
    items: readonly SetupBlockItem[];
    phone: boolean;
    menu?: React.ReactNode;
    /** Dev fixtures only: a block drawn already open (the live Home lets the grid own opening). */
    openId?: string | null;
    onOpenChange?: (id: string | null) => void;
}>) {
    return (
        <ItemGroup title={t('settingsOverview.setupTitle')} surface="none" action={props.menu}>
            <SetupBlockGrid testID="hub-setup.grid" items={props.items} columns={props.phone ? 1 : 3} openId={props.openId} onOpenChange={props.onOpenChange} />
        </ItemGroup>
    );
}

const LazyConnectComputerPanel = retryableLazy(async () => ({
    default: (await import('./setup/ConnectComputerPanel')).ConnectComputerPanel,
}));
const LazyAddMachinePanel = retryableLazy(async () => ({
    default: (await import('./setup/AddMachinePanel')).AddMachinePanel,
}));
const LazyHomePairingPanel = retryableLazy(async () => ({
    default: (await import('@/components/auth/pairing/HomePairingPanel')).HomePairingPanel,
}));

function renderSetupPanel(panel: SetupEntryPanel, close: () => void, onPhoneCompleted: () => void): React.ReactNode {
    if (panel === 'scanComputer') {
        return (
            <React.Suspense fallback={null}>
                <LazyConnectComputerPanel testIDPrefix="hub-setup.connect-computer" close={close} />
            </React.Suspense>
        );
    }
    if (panel === 'addMachine') {
        return (
            <React.Suspense fallback={null}>
                <LazyAddMachinePanel testIDPrefix="hub-setup.add-machine" close={close} />
            </React.Suspense>
        );
    }
    return (
        <React.Suspense fallback={null}>
            <LazyHomePairingPanel
                purpose="phone"
                layout="inline"
                testIDPrefix="hub-setup.pairing"
                onClose={close}
                onCompleted={onPhoneCompleted}
            />
        </React.Suspense>
    );
}

/** The Settings Overview checklist: rows with their action under the progress meter. */
function HubSetupChecklist(props: HubSectionProps) {
    const { connectTerminal, isLoading } = useConnectTerminal();
    const { processAuthUrl } = useScannedAuthUrlProcessor(TERMINAL_AUTH_URL_PROCESSOR_OPTIONS);
    const { entries, steps, open, runAction } = useSetupEntries('checklist', null, isLoading);
    const runChecklistAction = React.useCallback(async (id: SetupActionId) => {
        if (id === 'scanTerminal') {
            await connectTerminal();
            return;
        }
        if (id !== 'enterTerminalUrl') {
            await runAction(id);
            return;
        }
        const url = await Modal.prompt(
            t('modals.authenticateTerminal'),
            t('modals.pasteUrlFromTerminal'),
            {
                placeholder: t('connect.terminalUrlPlaceholder'),
                confirmText: t('common.authenticate'),
            },
        );
        if (url?.trim()) await processAuthUrl(url.trim());
    }, [connectTerminal, processAuthUrl, runAction]);
    if (entries.length === 0) return null;
    // The meter counts what this device's list is made of: the steps already done (their rows
    // have left) plus every row it shows, so "1 of 3" always matches the rows on screen.
    const done = steps.length - open.size;
    return (
        <ItemGroup
            title={t('settingsOverview.setupTitle')}
            action={(
                <View style={stylesheet.headerActions}>
                    <SetupProgress done={done} total={done + entries.length} />
                    {props.menu}
                </View>
            )}
        >
            {entries.map((entry) => (
                <SetupRow key={entry.id} entry={entry} onAction={runChecklistAction} />
            ))}
        </ItemGroup>
    );
}

/** "1 of 2" with a short meter: how many of the visible steps are done. */
function SetupProgress(props: Readonly<{ done: number; total: number }>) {
    const label = t('settingsOverview.setupProgress', { done: props.done, total: props.total });
    return (
        <View testID="hub-setup.progress" style={stylesheet.progress}>
            <MeterBar
                style={stylesheet.progressMeter}
                tone="neutral"
                fillFraction={props.total > 0 ? props.done / props.total : 0}
                progressAccessibilityLabel={t('settingsOverview.setupTitle')}
            />
            <Text style={stylesheet.progressLabel}>{label}</Text>
        </View>
    );
}

/**
 * One open step (an empty check mark) or action (its glyph). The whole row takes the action, and its
 * button names it; the button is its own control beside the row rather than nested in it.
 */
function SetupRow(props: Readonly<{ entry: SetupEntry; onAction: (id: SetupActionId) => Promise<void> }>) {
    const { theme } = useUnistyles();
    const { entry, onAction } = props;
    const act = React.useCallback(() => { void onAction(entry.action.id); }, [entry.action.id, onAction]);
    const alternative = entry.alternative;
    return (
        <Item
            testID={entry.testID}
            title={entry.title}
            subtitle={entry.subtitle}
            // The description is a sentence: it wraps on a phone rather than being cut.
            subtitleLines={0}
            // A step not done yet reads as an empty check mark; an action shows its glyph. Both sit in
            // the rows' leading column so the titles line up.
            icon={entry.kind === 'step'
                ? <Icon name="circle" color={theme.colors.text.tertiary} />
                : <Icon name={entry.icon} color={theme.colors.text.secondary} />}
            showChevron={false}
            disabled={entry.disabled}
            onPress={act}
            rightElementOutsidePressable
            // Two buttons are wider than a phone row can spare beside the label: they move beneath it
            // there (phones recompose rather than cut the title).
            accessoryLayout="adaptive"
            rightElement={(
                <View style={stylesheet.rowActions}>
                    {alternative ? (
                        <RoundButton
                            testID={alternative.testID}
                            size="small"
                            display="secondary"
                            title={alternative.label}
                            disabled={entry.disabled}
                            onPress={() => { void onAction(alternative.id); }}
                        />
                    ) : null}
                    <RoundButton
                        testID={entry.action.testID}
                        size="small"
                        display="secondary"
                        title={entry.action.label}
                        disabled={entry.disabled}
                        onPress={act}
                    />
                </View>
            )}
        />
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    rowActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    progress: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    progressMeter: {
        width: PROGRESS_METER_WIDTH,
    },
    progressLabel: {
        color: theme.colors.text.secondary,
        ...Typography.variant('meta'),
        fontVariant: ['tabular-nums'],
    },
}));
