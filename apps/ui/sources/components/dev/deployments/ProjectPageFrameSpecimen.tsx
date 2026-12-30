import { Stack } from 'expo-router';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Header, NavigationHeaderTitle } from '@/components/navigation/Header';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { useDeviceType } from '@/utils/platform/responsive';

/** Stands around a specimen as a Project's page does: a phone's bar takes the page's Back and name, a wide page keeps both. */
export function ProjectPageFrameSpecimen({ children }: Readonly<{ children: React.ReactNode }>) {
    const phone = useDeviceType() === 'phone';
    const { theme } = useUnistyles();
    const [back, setBack] = React.useState<React.ReactNode>(null);
    const [title, setTitle] = React.useState<string | null | undefined>(undefined);
    const publisher = React.useMemo(() => ({ setBack, setTitle }), []);
    return (
        <>
            <Stack.Screen options={{ headerShown: false }} />
            <NavigationTitleChromeProvider showsTitle={phone} showsBack={false} publisher={publisher}>
                {phone ? <Header title={title ? <NavigationHeaderTitle title={title} tintColor={theme.colors.chrome.header.foreground} /> : null} headerLeft={back ? () => back : undefined} /> : null}
                {children}
            </NavigationTitleChromeProvider>
        </>
    );
}
