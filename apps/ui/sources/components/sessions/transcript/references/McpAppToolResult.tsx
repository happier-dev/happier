import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    MCP_APP_RESOURCE_READ_ACTION_ID_V1,
    MCP_APP_TOOL_CALL_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
    MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1,
    McpAppResourceReadOutputV1Schema,
    type McpAppResourceReadOutputV1,
} from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';

import { useSessionResumeAction } from '@/components/sessions/model/SessionResumeContext';
import { CodeView } from '@/components/ui/media/CodeView';
import { McpAppFrameLoading } from '@/components/ui/surfaces/hostedHtml/HostedHtmlMcpAppSurface';
import { HostedHtmlSurfaceAdapter } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useRetainedActivityEffect } from '@/components/ui/presentation/RetainedActivity';
import { useSessionCockpitComposerChromeTop } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import {
    useServerCredentialAccountScopeBinding,
    type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

const execute = createFrontDoorActionExecute();
const TEST_ID = 'transcript-mcp-app';

type Props = Readonly<{
    serverId: string;
    sessionId: string;
    appRef: string;
    title: string;
    input: JsonObject;
    result: JsonObject;
    contentDemand: boolean;
}>;

function OrdinaryMcpResult({ result }: Readonly<{ result: JsonObject }>) {
    const text = Array.isArray(result.content) ? result.content.flatMap((block) => (
        block && typeof block === 'object' && 'type' in block && block.type === 'text' && typeof block.text === 'string'
            ? [block.text] : []
    )).join('\n') : '';
    return <CodeView code={text || JSON.stringify(result.structuredContent ?? result, null, 2)} />;
}

export default function McpAppToolResult(props: Props): React.ReactElement {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
    const presented = useLayoutPresentationActive();
    const [expandedKey, setExpandedKey] = React.useState<string | null>(null);
    const mountKey = binding ? JSON.stringify([binding.serverId, binding.accountId, binding.revision, props.sessionId, props.appRef]) : null;
    const onFullscreenChange = React.useCallback((fullscreen: boolean) => {
        setExpandedKey(current => fullscreen ? mountKey : current === mountKey ? null : current);
    }, [mountKey]);
    const fallback = <OrdinaryMcpResult result={props.result} />;
    return <View style={styles.root}>
        {binding && presented && (props.contentDemand || (mountKey !== null && expandedKey === mountKey)) ? (
            <MountedMcpApp key={mountKey} {...props} binding={binding} fallback={fallback}
                onFullscreenChange={onFullscreenChange} />
        ) : <>
            {fallback}
            {props.contentDemand && presented && resolution.kind !== 'resolving' && !binding ? (
                <SurfaceStateCard testID={`${TEST_ID}-unavailable`} kind="unavailable" size="line"
                    title={t('common.unavailable')} diagnosticCode={resolution.kind} />
            ) : null}
        </>}
    </View>;
}

type ResourceState =
    | Readonly<{ kind: 'ready'; resource: McpAppResourceReadOutputV1 }>
    | Readonly<{ kind: 'unavailable'; failure: ActionExecuteFailure; recovery: 'resume' | 'rerun' | 'retry' }>;

function unavailableResource(failure: ActionExecuteFailure): Extract<ResourceState, { kind: 'unavailable' }> {
    switch (failure.errorCode) {
        case MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1:
            return { kind: 'unavailable', failure, recovery: 'rerun' };
        case 'target_unavailable':
            return { kind: 'unavailable', failure, recovery: 'resume' };
        default:
            return { kind: 'unavailable', failure, recovery: 'retry' };
    }
}

function MountedMcpApp({ appRef, sessionId, title, input, result, binding, fallback, onFullscreenChange }: Props & Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    fallback: React.ReactNode;
    onFullscreenChange: (fullscreen: boolean) => void;
}>) {
    const [attempt, setAttempt] = React.useState(0);
    const [settled, setSettled] = React.useState<ResourceState | null>(null);
    const { serverId, accountId } = binding;
    const composerInset = useSessionCockpitComposerChromeTop();
    const retryResource = React.useCallback(() => {
        setSettled(null);
        setAttempt((value) => value + 1);
    }, []);
    useRetainedActivityEffect(() => {
        const request = new AbortController();
        const subscription = binding.onRetire(() => request.abort());
        const signal = request.signal;
        void execute(MCP_APP_RESOURCE_READ_ACTION_ID_V1, { sessionId, appRef }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId, expectedAccountId: accountId, signal,
        }).then((response) => {
            if (signal.aborted) return;
            if (!response.ok) {
                setSettled(unavailableResource(response));
                return;
            }
            const parsed = McpAppResourceReadOutputV1Schema.safeParse(response.result);
            setSettled(parsed.success ? { kind: 'ready', resource: parsed.data }
                : unavailableResource({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' }));
        }).catch(() => {
            if (!signal.aborted) setSettled(unavailableResource({
                ok: false, errorCode: 'mcp_app_resource_unavailable', error: 'mcp_app_resource_unavailable',
            }));
        });
        return () => { subscription.dispose(); request.abort(); };
    }, [accountId, appRef, attempt, binding, serverId, sessionId]);

    const callTool = React.useCallback((toolName: string, args: JsonObject, signal: AbortSignal) =>
        execute(MCP_APP_TOOL_CALL_ACTION_ID_V1, { sessionId, appRef, toolName, arguments: args }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId, expectedAccountId: accountId, signal,
        }), [accountId, appRef, serverId, sessionId]);
    const onToolFailure = React.useCallback((failure: ActionExecuteFailure) => {
        const unavailable = unavailableResource(failure);
        if (unavailable.recovery !== 'retry') setSettled(unavailable);
    }, []);

    if (settled?.kind === 'ready') {
        const resource = settled.resource;
        return <HostedHtmlSurfaceAdapter title={title} testID={TEST_ID} fallback={fallback} onToolFailure={onToolFailure}
            fullscreenBottomInset={composerInset} onFullscreenChange={onFullscreenChange}
            mcpApp={{ mountKey: appRef, html: resource.html, csp: resource, input, result, callTool }} />;
    }
    // While the App's resource is read, only its reserved card shows, so the App replaces it in place; the
    // ordinary result returns, under the failure, only when the App cannot be shown.
    return settled ? <>
        <McpAppResourceFailure state={settled} retry={retryResource} />
        {fallback}
    </> : <McpAppFrameLoading testID={`${TEST_ID}-resource`} />;
}

function McpAppResourceFailure({ state, retry }: Readonly<{
    state: Extract<ResourceState, { kind: 'unavailable' }>;
    retry: () => void;
}>) {
    const resume = useSessionResumeAction();
    const { failure, recovery } = state;
    const reason = recovery === 'retry'
        ? resolveActionExecutionFailureMessage(failure, t('common.requestFailed'), { closedCodesOnly: true })
        : t('session.mcpAppRerun');
    const action = recovery === 'retry' ? { label: t('common.retry'), onPress: retry }
        : recovery === 'resume' && resume ? { label: t('sessionGitPane.paused.resume'), onPress: resume }
        : undefined;
    return <SurfaceStateCard testID={`${TEST_ID}-unavailable`} kind="unavailable" size="line"
        title={t('common.unavailable')} reason={reason} diagnosticCode={failure.errorCode}
        diagnosticDetail={failure.requestId} action={action} />;
}

const styles = StyleSheet.create((theme) => ({ root: { paddingTop: theme.space.s8 } }));
