import * as React from 'react';
import { View } from 'react-native';
import { HappierColumnEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { ContainedPageScopeProvider, ListPresentationProvider } from '@/components/ui/lists/listPresentation';

/**
 * A core section the host draws for a plugin (Automations) takes its anatomy from the pane edge: sheet on the sheet
 * inset, title on the content inset. Inside the plugin's column, which already pads its content by the gutter, it
 * reaches back across that gutter and fills the plugin's column like the plugin's own sections do. Outside a plugin
 * column (no gutter) the surrounding scope already decides its presentation.
 */
export function PluginPageHostSection(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    const gutter = React.useContext(HappierColumnEdgeContext);
    if (gutter === 0) return <>{props.children}</>;
    return (
        <ContainedPageScopeProvider>
            <ListPresentationProvider value="page">
                <View style={{ marginHorizontal: -gutter }}>{props.children}</View>
            </ListPresentationProvider>
        </ContainedPageScopeProvider>
    );
}
