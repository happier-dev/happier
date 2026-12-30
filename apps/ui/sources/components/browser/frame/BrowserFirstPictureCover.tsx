import * as React from 'react';
import { Animated, Platform, StyleSheet as RNStyleSheet } from 'react-native';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { BrowserControlViewState } from '@/sync/domains/browser/control/state';

import { BrowserFrameLoading } from './BrowserFrameLoading';
import { useWebIframeFramability } from './engines/useWebIframeFramability';
import { browserFrameStyles } from './styles';

type FirstPictureProps = Readonly<{
    testID: string;
    /** What is being opened: the page's address, or the service's name. */
    host: string;
    url: string;
    /** The page has nothing to show yet. Once it had, this cover never comes back: its next pages load in view. */
    pending: boolean;
}>;

/**
 * A page this device loads itself opens on the host's name, over the frame that is loading, and fades to the page
 * once there is a picture. A slow page may be painting already without anybody saying so (one hanging file holds its
 * load), so it shows as soon as the page counts as slow. The frame stays mounted beneath it. Reduced motion: the page simply shows.
 */
export function BrowserFirstPictureCover(props: FirstPictureProps & Readonly<{ view?: BrowserControlViewState | null }>): React.ReactElement {
    const { view, ...cover } = props;
    return <FirstPicture key={view ? browserViewKey(view) : undefined} {...cover} />;
}

/** The host of a web address, for the card's title. */
export function readFirstPictureHost(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return '';
    }
}

function FirstPicture(props: FirstPictureProps): React.ReactElement | null {
    const slow = useWebIframeFramability({ url: props.pending ? props.url : null }).verdict === 'slow';
    const pending = props.pending && !slow;
    const reducedMotion = useReducedMotionPreference();
    const [opacity] = React.useState(() => new Animated.Value(1));
    const [present, setPresent] = React.useState(pending);
    // A page that starts over before its cover has gone keeps the fade it began.
    const [leaving, setLeaving] = React.useState(!pending);
    if (!pending && !leaving) setLeaving(true);
    React.useEffect(() => {
        if (!leaving || !present) return;
        if (reducedMotion) {
            setPresent(false);
            return;
        }
        const animation = Animated.timing(opacity, {
            toValue: 0,
            duration: motionTokens.durationMs.base,
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        animation.start(({ finished }) => { if (finished) setPresent(false); });
        return () => animation.stop();
    }, [leaving, opacity, present, reducedMotion]);
    if (!present || (leaving && reducedMotion)) return null;
    return (
        <Animated.View
            testID={`${props.testID}-first-picture`}
            pointerEvents={leaving ? 'none' : 'auto'}
            style={[browserFrameStyles.root, RNStyleSheet.absoluteFill, { opacity }]}
        >
            <BrowserFrameLoading testID={props.testID} host={props.host} />
        </Animated.View>
    );
}
