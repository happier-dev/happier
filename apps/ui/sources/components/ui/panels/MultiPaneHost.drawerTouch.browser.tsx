import { StyleSheet } from 'react-native-unistyles';
import { darkTheme, lightTheme } from '@/theme';

StyleSheet.configure({ settings: { initialTheme: 'light' }, themes: { light: lightTheme, dark: darkTheme } });

import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';

import { MultiPaneHost } from './MultiPaneHost';

function DrawerFixture() {
    const [open, setOpen] = React.useState(true);
    return <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}>
        <MultiPaneHost
            main={<View testID="transcript" style={{ flex: 1 }} />}
            mirrored
            hideMain={!open}
            mainDrawerOpen={open}
            mainDockWidthPx={300}
            rightPane={null}
            detailsPane={<View style={{ flex: 1 }} />}
            layout={{ main: 'overlay', kind: 'overlayStack', right: 'hidden', details: 'docked' }}
            rightDockWidthPx={360}
            detailsDockWidthPx={390}
            onCloseMain={() => setOpen(false)}
            onCloseRight={() => {}}
            onCloseDetails={() => {}}
            onCommitRightDockWidthPx={() => {}}
            onCommitDetailsDockWidthPx={() => {}}
        />
    </View>;
}

createRoot(document.getElementById('root')!).render(<DrawerFixture />);
