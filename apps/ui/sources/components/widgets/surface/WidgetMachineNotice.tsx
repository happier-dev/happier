import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { View, type LayoutChangeEvent } from 'react-native';
import { useRouter } from 'expo-router';
import { PluginUiSurfaceNoticeContext } from '@happier-dev/plugin-ui/advanced';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useClaimableSurfaceNotice } from '@/components/ui/surfaces/claimableSurfaceNotice';
import { WidgetFrameBodyNoticeContext, type WidgetFrameBodyNoticeSource } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { buildPluginDetailRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useAddMachineAction } from '@/components/settings/machines/collection/useAddMachineAction';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

/**
 * Says once that the Machine a widget runs on cannot be reached — naming it and the way out — once the
 * mounted body has been refused a Machine-owned call, and keeps the rest of the body usable. The mount
 * that refused lends how to word it (`useBoundPluginSurfaceController`); the wording is read again
 * whenever the stores change, so the Machine's name fills in and the notice leaves when the Machine
 * answers. A plugin's own failure state for that part (plugin-ui `ErrorState`, a failed `SurfaceState`)
 * claims the sentence and says it in its own place with its own action, so only the part that needed
 * the Machine changes; while nothing claims it (an optional part failed quietly), the host says it as
 * one line above the body, with one action, Retry, which asks the body afresh. With no Machine, the
 * replacement body explains the prerequisite and links to Add a machine.
 */
/** The surrounding surface already presents the Machines card's add recovery. */
export const WidgetMachineAddRecoveryContext = React.createContext(false);

export function WidgetMachineNoticeBoundary(props: Readonly<{
    testID: string;
    serverId?: string;
    /** A body that reports its own height does so through the function it is given. */
    children: React.ReactNode | ((reportBodyHeight: ((height: number) => void) | undefined) => React.ReactNode);
    missingMachineReason?: string;
    /** This body runs on a Machine and the Home has none: say so now instead of mounting it to be refused. */
    machineMissing?: boolean;
    /** The room the body asks for, with this boundary's line above it included. */
    onIntrinsicHeightChange?: (height: number) => void;
}>): React.ReactElement {
    const surroundingAddRecovery = React.useContext(WidgetMachineAddRecoveryContext);
    const [source, setSource] = React.useState<WidgetFrameBodyNoticeSource | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const lend = React.useCallback((next: WidgetFrameBodyNoticeSource | null) => setSource(() => next), []);
    const retry = React.useCallback(() => {
        setSource(null);
        setAttempt((current) => current + 1);
    }, []);
    const router = useRouter();
    const addMachineAction = useAddMachineAction(router, props.serverId);
    // Healthy widgets (source === null) hold zero machine/settings subscriptions; active notices evaluate source once per update.
    const refused = useStorage(
        useShallow(() => {
            const current = source?.();
            if (!current) return NO_MACHINE_NOTICE;
            return {
                sentence: current.sentence ?? null,
                addMachine: current.addMachine === true,
                managePluginId: current.managePluginId ?? null,
            };
        }),
        source === null ? EMPTY_MACHINE_NOTICE_SCOPE : MACHINE_NOTICE_INPUTS,
    );
    const { managePluginId } = refused;
    const machineMissing = props.machineMissing === true && props.missingMachineReason !== undefined;
    const sentence = machineMissing ? props.missingMachineReason! : refused.sentence;
    const addMachine = machineMissing || refused.addMachine;
    const suppressedAdd = addMachine && surroundingAddRecovery && props.missingMachineReason === undefined;
    const action = React.useMemo(() => suppressedAdd ? null : addMachine
        ? addMachineAction
        : managePluginId
            ? { label: t('settingsPlugins.managePlugin'), onPress: () => { runGuardedNavigation(() => router.push(buildPluginDetailRoute('settings', managePluginId) as never)); } }
            : undefined, [suppressedAdd, addMachine, addMachineAction, managePluginId, router]);
    const needsMachineTitle = t('widgetGlances.needsMachineTitle');
    const replacement = React.useMemo(() => addMachine && sentence !== null ? (
        <SurfaceStateCard
            kind="unavailable"
            replacesContent
            ownsWidgetAction
            scene="noMachines"
            testID={`${props.testID}-machine-required`}
            title={needsMachineTitle}
            reason={props.missingMachineReason ?? sentence}
            action={action ? { ...action, testID: `${props.testID}-machine-required-action` } : undefined}
        />
    ) : null, [action, addMachine, needsMachineTitle, props.missingMachineReason, props.testID, sentence]);
    // A failure state that claims the notice renders it in its own place.
    const content = React.useMemo(() => sentence === null ? null : {
        sentence: replacement ? needsMachineTitle : sentence,
        ...(action !== undefined ? { action } : {}),
        ...(replacement ? { replacement } : {}),
    }, [sentence, action, needsMachineTitle, replacement]);
    const { notice: surfaceNotice, claimed } = useClaimableSurfaceNotice(content);
    const recovery = action ?? { label: t('common.retry'), onPress: retry };
    const commands = useCurrentUiContextLocalCommands(sentence !== null && !claimed && !suppressedAdd
        ? [{ key: 'recovery', title: recovery.label, invoke: recovery.onPress }] : [],
    { contextKey: props.testID, unbound: 'local' });
    // The line stands above the body, so a frame sized to the body's own height would cut the body's foot by the line's.
    const { onIntrinsicHeightChange } = props;
    const bodyHeight = React.useRef<number | null>(null);
    const lineHeight = React.useRef(0);
    const reportBodyHeight = React.useCallback((height: number) => {
        bodyHeight.current = height;
        onIntrinsicHeightChange?.(height + lineHeight.current);
    }, [onIntrinsicHeightChange]);
    const setLineHeight = React.useCallback((height: number) => {
        if (lineHeight.current === height) return;
        lineHeight.current = height;
        if (bodyHeight.current !== null) onIntrinsicHeightChange?.(bodyHeight.current + height);
    }, [onIntrinsicHeightChange]);
    const showsLine = sentence !== null && !claimed && !replacement;
    React.useEffect(() => { if (!showsLine) setLineHeight(0); }, [showsLine, setLineHeight]);
    return (
        <WidgetFrameBodyNoticeContext.Provider value={lend}>
            {sentence === null || claimed ? null : replacement ?? (
                <View testID={`${props.testID}-machine-notice-room`}
                    onLayout={(event: LayoutChangeEvent) => setLineHeight(event.nativeEvent.layout.height)}>
                <SurfaceStateCard
                    testID={`${props.testID}-machine-notice`}
                    kind="unavailable"
                    size="line"
                    title={sentence}
                    action={suppressedAdd ? undefined : { ...recovery, onPress: () => { void commands.invoke('recovery'); } }}
                    accessibilitySemantics="status"
                />
                </View>
            )}
            {machineMissing ? null : <PluginUiSurfaceNoticeContext.Provider value={surfaceNotice}>
                <View testID={`${props.testID}-body`} style={bodyStyle}>
                    <React.Fragment key={attempt}>{typeof props.children === 'function'
                        ? props.children(onIntrinsicHeightChange ? reportBodyHeight : undefined) : props.children}</React.Fragment>
                </View>
            </PluginUiSurfaceNoticeContext.Provider>}
        </WidgetFrameBodyNoticeContext.Provider>
    );
}

// The body lends a live controller query whose inputs can be held in refs.
const MACHINE_NOTICE_INPUTS = {
    machines: true, machineListByServerId: true, machineListStatusByServerId: true,
    profileScope: true,
} satisfies StorageSubscriptionScope;
const EMPTY_MACHINE_NOTICE_SCOPE: StorageSubscriptionScope = Object.freeze({});
const NO_MACHINE_NOTICE = Object.freeze({
    sentence: null as string | null,
    addMachine: false,
    managePluginId: null as string | null,
});
const bodyStyle = { flexGrow: 1, minWidth: 0 } as const;
