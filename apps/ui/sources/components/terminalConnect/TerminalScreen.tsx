import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { TerminalConnectRouteBody } from '@/components/terminalConnect/TerminalConnectRouteBody';
import { parseTerminalConnectRouteParams, type TerminalConnectRouteParams } from '@/utils/path/terminalConnectUrl';

function TerminalLinkScreen(props: Readonly<{ routeParamsJson: string }>) {
    const request = React.useMemo(() => parseTerminalConnectRouteParams(
        JSON.parse(props.routeParamsJson) as TerminalConnectRouteParams,
    ), [props.routeParamsJson]);
    return <TerminalConnectRouteBody request={request} source="native" />;
}

export function TerminalScreen() {
    const params = useLocalSearchParams();
    if (Object.keys(params).length === 0) return <TerminalConnectRouteBody />;
    const routeParamsJson = JSON.stringify(params);
    // The next link opened on this page is a new question, whatever was answered before.
    return <TerminalLinkScreen key={routeParamsJson} routeParamsJson={routeParamsJson} />;
}
