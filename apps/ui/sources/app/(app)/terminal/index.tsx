import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { Platform } from 'react-native';
import { hasTerminalConnectRouteHandoff } from '@/auth/terminal/terminalConnectContinuation';
import { TerminalConnectNativeOpenRecovery, TerminalConnectRouteBody } from '@/components/terminalConnect/TerminalConnectRouteBody';
import { usePendingTerminalConnect } from '@/hooks/session/usePendingTerminalConnect';
import { parseTerminalConnectRouteParams, type TerminalConnectRouteParams } from '@/utils/path/terminalConnectUrl';

function TerminalResumeScreen() {
    const pending = usePendingTerminalConnect();
    const [hasHandoff] = React.useState(hasTerminalConnectRouteHandoff);
    if (Platform.OS !== 'web' && !pending && !hasHandoff) return <TerminalConnectNativeOpenRecovery />;
    return <TerminalConnectRouteBody request={pending} allowRetained />;
}

function WebTerminalScreen(props: Readonly<{ routeParamsJson: string }>) {
    const request = React.useMemo(() => parseTerminalConnectRouteParams(
        JSON.parse(props.routeParamsJson) as TerminalConnectRouteParams,
    ), [props.routeParamsJson]);
    return <TerminalConnectRouteBody request={request} />;
}

export default function TerminalScreen() {
    const params = useLocalSearchParams();
    if (Object.keys(params).length === 0) return <TerminalResumeScreen />;
    if (Platform.OS !== 'web') return <TerminalConnectNativeOpenRecovery />;
    return <WebTerminalScreen routeParamsJson={JSON.stringify(params)} />;
}
