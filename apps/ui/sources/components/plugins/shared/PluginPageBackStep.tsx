import * as React from 'react';

import type { HappierDetailPlaceItem } from '@happier-dev/plugin-ui/presentation';
import type { PluginPageLocationOwner } from '@/components/plugins/pages/pluginPageLocation';

type RegisterDetailBack = (close: () => void) => () => void;

const PluginPageBackStepContext = React.createContext<Readonly<{
    armed: boolean;
    registerDetailBack?: RegisterDetailBack | undefined;
    readBackLocation?: () => string | undefined;
    publishPlace?: (place: readonly HappierDetailPlaceItem[] | null) => void;
    publishTitle?: (title: string | undefined) => void;
}>>({ armed: false });

/**
 * Whether the page declares a detail source in the navigation's own history
 * (`pluginPageLocation`). The page's chrome reads it so a pushed detail does not
 * draw a second Back beside the one the header already answers. A local detail
 * can also supply its visible close action to the page for Android Back.
 */
export function PluginPageBackStepProvider(props: Readonly<{
    owner: Pick<PluginPageLocationOwner, 'hasBackStep' | 'subscribe'>;
    registerDetailBack?: RegisterDetailBack | undefined;
    readBackLocation?: () => string | undefined;
    /** Tells the page's own Back what the open item stands inside, for when that Back leads the bar. */
    publishPlace?: (place: readonly HappierDetailPlaceItem[] | null) => void;
    /** Names the page in the bar a phone's own stack draws from its screen options, which takes no title from the page itself. */
    publishTitle?: (title: string | undefined) => void;
    children: React.ReactNode;
}>): React.ReactElement {
    const armed = React.useSyncExternalStore(props.owner.subscribe, props.owner.hasBackStep, props.owner.hasBackStep);
    const { readBackLocation, publishPlace, publishTitle, registerDetailBack } = props;
    const value = React.useMemo(() => ({ armed, readBackLocation, publishPlace, publishTitle, registerDetailBack }), [armed, publishPlace, publishTitle, readBackLocation, registerDetailBack]);
    return <PluginPageBackStepContext.Provider value={value}>{props.children}</PluginPageBackStepContext.Provider>;
}

export function usePluginPageBackStep() {
    return React.useContext(PluginPageBackStepContext);
}
