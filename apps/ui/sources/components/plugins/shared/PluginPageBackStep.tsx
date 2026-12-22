import * as React from 'react';

import type { PluginPageLocationOwner } from '@/components/plugins/pages/pluginPageLocation';

const PluginPageBackStepContext = React.createContext<Readonly<{
    armed: boolean;
    readBackLocation?: () => string | undefined;
}>>({ armed: false });

/**
 * Whether the page declares a detail source in the navigation's own history
 * (`pluginPageLocation`). The page's chrome reads it so a pushed detail does not
 * draw a second Back beside the one the header already answers.
 */
export function PluginPageBackStepProvider(props: Readonly<{
    owner: Pick<PluginPageLocationOwner, 'hasBackStep' | 'subscribe'>;
    readBackLocation?: () => string | undefined;
    children: React.ReactNode;
}>): React.ReactElement {
    const armed = React.useSyncExternalStore(props.owner.subscribe, props.owner.hasBackStep, props.owner.hasBackStep);
    const { readBackLocation } = props;
    const value = React.useMemo(() => ({ armed, readBackLocation }), [armed, readBackLocation]);
    return <PluginPageBackStepContext.Provider value={value}>{props.children}</PluginPageBackStepContext.Provider>;
}

export function usePluginPageBackStep() {
    return React.useContext(PluginPageBackStepContext);
}
