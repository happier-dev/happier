import * as React from 'react';
import { Platform } from 'react-native';
import { WebView } from 'react-native-webview';

import type { ConnectedEditorFrameProps } from './connectedEditorFrameTypes';

/**
 * On a phone the editor is the web view's own page, so it sends no frame messages.
 * Only a failed load is known here; a finished one says nothing about the document.
 */
export function ConnectedEditorFrame(props: ConnectedEditorFrameProps): React.ReactElement {
    const { launch, onEvent } = props;
    const origin = new URL(launch.editorUrl).origin;
    const source = React.useMemo(() => ({
        uri: launch.editorUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(launch.form).toString(),
    }), [launch]);
    const fail = () => onEvent({ kind: 'failed', origin });
    return (
        <WebView
            source={source}
            originWhitelist={[origin]}
            // On Android this would delete the cookies of every web view of the App.
            incognito={Platform.OS === 'ios'}
            setSupportMultipleWindows={false}
            accessibilityLabel={props.title}
            testID={props.testID}
            onLoadEnd={props.onShown}
            onError={fail}
            onHttpError={fail}
        />
    );
}
