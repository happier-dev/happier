import * as React from 'react';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents/session/state/bindings/publishField';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionSelector } from '@/sync/store/hooks';
import { useDeviceType } from '@/utils/platform/responsive';

import { readOwnedBotMetadata } from './BotSetupInConversation';

const Count = React.lazy(() => import('./BotForLaterInHeadBody'));

type Props = Readonly<{ sessionId: string; serverId: string | null; onPress: () => void }>;

/**
 * "2 for later" in a Bot's head (lab agents-at-work-1227, story 5): the way to the list on its page. A phone's head has
 * no room for it. Nothing is read until something was put off.
 */
export const BotForLaterInHead = React.memo(function BotForLaterInHead(props: Props) {
    const presented = useLayoutPresentationActive();
    const isPhone = useDeviceType() === 'phone';
    const metadata = useSessionSelector(props.sessionId, props.serverId, readOwnedBotMetadata);
    const stepPutOff = React.useMemo(() => Boolean(metadata
        && readSessionStateFieldFromMetadata(metadata, 'intent.templateInstance')?.deferredSetupSteps?.length), [metadata]);
    const questionPutOff = useSessionSelector(props.sessionId, props.serverId,
        session => Object.values(session?.agentState?.requests ?? {}).some(request => request.deferred === true));
    return presented && !isPhone && metadata && props.serverId && (stepPutOff || questionPutOff)
        ? <React.Suspense fallback={null}><Count {...props} serverId={props.serverId} /></React.Suspense> : null;
});
