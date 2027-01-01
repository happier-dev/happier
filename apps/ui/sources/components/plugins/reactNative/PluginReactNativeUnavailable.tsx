import * as React from 'react';

import { PluginSurfaceFallback, resolvePluginSurfaceStateAction } from '@/components/sessions/panes/PluginSurfaceFallback';
import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { PLUGIN_CODE_FROM_OTHER_COMPUTER } from '@/sync/domains/plugins/availability/artifactLease';
import { isPluginSurfaceCauseOutsidePlugin, isPluginSurfaceCodeUnreachable, resolvePluginSurfaceStatePresentation } from '@/sync/domains/surfaces/copy';
import { useClaimedHostFailureNotice } from '@/components/ui/surfaces/claimableSurfaceNotice';
import { useSurfaceStateQuietActions } from '@/components/ui/surfaces/surfaceStateSize';
import { t } from '@/text';

import { PluginSurfaceMachineRecoveryContext, useOfflineSurfaceNotice } from '../shared/pluginSurfaceInteractionAvailability';
import { PluginSurfaceFailureSummaryContext, usePublishPluginSurfaceStateTitle } from '../shared/pluginSurfaceStateTitle';

type PluginReactNativeUnavailableProps = Readonly<{
    diagnostics?: readonly string[];
    statePresentation?: 'control';
    /** Retries only the caller's current ephemeral mount attempt. */
    onRetry?: () => void;
    /** Route-owned recovery callback; the shared presentation owner supplies its semantic label. */
    recoveryAction?: SurfaceStateAction;
    /** Opens the place where the person can install the plugin themselves. */
    onInstall?: () => void;
    /** While retrying, the canonical card owns the pending affordance. */
    retrying?: boolean;
    /** Respects the selected surface's reduced-motion fact for the loading glyph. */
    animationEnabled?: boolean;
    /** The plugin's display name, so a whole-page card says which plugin failed. */
    subjectName?: string;
    /**
     * The surface's runtime is not reachable (its machine is offline or a chosen source has not answered), so
     * nothing could load. The card then says that cause, through the one cold-state owner, instead of a generic
     * "couldn't open".
     */
    offline?: boolean;
}>;

export function PluginReactNativeUnavailable(props: PluginReactNativeUnavailableProps): React.ReactElement {
    const diagnostics = [...new Set(
        (props.diagnostics ?? []).filter((diagnostic) => diagnostic.trim().length > 0),
    )];
    const pending = props.retrying === true;
    const summaryTitle = React.useContext(PluginSurfaceFailureSummaryContext);
    const offlineNotice = useOfflineSurfaceNotice(false, props.subjectName ?? '');
    // The host's Machine recovery: an offline card that says "choose another machine" offers that choice.
    const machineRecovery = React.useContext(PluginSurfaceMachineRecoveryContext);
    const presentation = resolvePluginSurfaceStatePresentation({
        state: pending
            ? 'loading'
            : props.onRetry
                ? 'failedRetry'
                : 'unavailable',
        reasonCode: diagnostics[0],
        subjectName: props.subjectName,
        ...(pending ? {} : { title: t('pluginReactNative.unavailable') }),
    });
    const card = presentation.card;
    if (!card) {
        throw new Error('plugin_react_native_unavailable_presentation_missing_card');
    }
    const action = pending
        ? undefined
        : resolvePluginSurfaceStateAction({
            recoveryAction: presentation.recoveryAction,
            onRetry: props.onRetry,
            manageAction: props.recoveryAction,
            onInstall: props.onInstall,
        });
    // A page that needs no computer to draw still gets its code from one: with that one off, the card names it.
    const codeOnOfflineMachine = machineRecovery?.machineSentence !== undefined && isPluginSurfaceCodeUnreachable(diagnostics[0]);
    // Reaching the computer would not change whose plugin it is.
    const offline = (props.offline === true || codeOnOfflineMachine) && !pending && diagnostics[0] !== PLUGIN_CODE_FROM_OTHER_COMPUTER;
    // The host's line about this body (its widget's Machine notice) and this failure are one failure, said once.
    const hostNotice = useClaimedHostFailureNotice(!pending, isPluginSurfaceCauseOutsidePlugin(diagnostics[0]));
    const inWidget = useSurfaceStateQuietActions();
    const claimedSentence = hostNotice?.sentence ?? null;
    const title = claimedSentence ?? (offline ? offlineNotice.title : card.title);
    usePublishPluginSurfaceStateTitle(pending ? null : title);
    if (props.statePresentation === 'control') return <PluginSurfaceFallback
        testID="plugin-rn-ui-unavailable" reasonCode={diagnostics[0]}
        state={pending ? 'loading' : 'unavailable'} statePresentation="control" />;
    if (hostNotice?.replacement) return <>{hostNotice.replacement}</>;
    return (
        <SurfaceStateCard
            testID="plugin-rn-ui-unavailable"
            replacesContent
            kind={claimedSentence !== null ? 'unavailable' : offline ? offlineNotice.kind : card.kind}
            title={title}
            summaryTitle={summaryTitle}
            {...(claimedSentence !== null ? { size: inWidget ? undefined : 'line' as const }
                : { reason: offline ? offlineNotice.reason : card.reason })}
            action={claimedSentence !== null && hostNotice?.action !== undefined ? hostNotice.action ?? undefined
                : action ?? (offline ? machineRecovery?.primary : undefined)}
            secondaryAction={claimedSentence === null && offline ? machineRecovery?.chooseMachine : undefined}
            accessibilitySemantics={card.accessibilitySemantics}
            animationEnabled={props.animationEnabled}
            // Details exposes the diagnostic codes separately from the recovery copy.
            diagnosticCode={diagnostics.length > 0
                ? diagnostics.slice(0, 3).join('|')
                : presentation.diagnosticCode}
        />
    );
}
