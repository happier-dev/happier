import * as React from 'react';
import { Platform } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { TerminalConnectRouteBody } from '@/components/terminalConnect/TerminalConnectRouteBody';
import { useTerminalConnectWebRequest } from '@/hooks/session/useTerminalConnectWebRequest';
import { TerminalScreen } from '@/components/terminalConnect/TerminalScreen';
import { markLaunchDestinationBodyMounted } from '@/boot/launchCurtain';

function WebTerminalConnectScreen() {
    const routeHash = useLocalSearchParams<{ '#': string }>()['#'];
    const { request, hashProcessed, scrubIfResumable, hasDirectInput } = useTerminalConnectWebRequest(routeHash);
    React.useLayoutEffect(() => {
        if (hashProcessed) markLaunchDestinationBodyMounted();
    }, [hashProcessed]);
    return <TerminalConnectRouteBody request={request} inputReady={hashProcessed} allowRetained={!hasDirectInput}
        allowLoopbackServerOverride onCaptured={scrubIfResumable} />;
}

export default function TerminalConnectScreen() {
    return Platform.OS === 'web' ? <WebTerminalConnectScreen /> : <TerminalScreen />;
}
