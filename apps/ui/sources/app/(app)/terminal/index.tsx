import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { TerminalConnectRouteBody } from '@/components/terminalConnect/TerminalConnectRouteBody';
import { usePendingTerminalConnect } from '@/hooks/session/usePendingTerminalConnect';
import { parseTerminalConnectRouteParams, type TerminalConnectRouteParams } from '@/utils/path/terminalConnectUrl';

function TerminalResumeScreen() {
    const pending = usePendingTerminalConnect();
    return <TerminalConnectRouteBody request={pending} allowRetained />;
}

function TerminalLinkScreen(props: Readonly<{ routeParamsJson: string }>) {
    const request = React.useMemo(() => parseTerminalConnectRouteParams(
        JSON.parse(props.routeParamsJson) as TerminalConnectRouteParams,
    ), [props.routeParamsJson]);
    return <TerminalConnectRouteBody request={request} />;
}

export default function TerminalScreen() {
    const params = useLocalSearchParams();
    if (Object.keys(params).length === 0) return <TerminalResumeScreen />;
    const routeParamsJson = JSON.stringify(params);
    // The next link opened on this page is a new question, whatever was answered before.
    return <TerminalLinkScreen key={routeParamsJson} routeParamsJson={routeParamsJson} />;
}
