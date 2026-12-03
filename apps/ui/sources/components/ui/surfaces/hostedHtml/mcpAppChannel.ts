import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { McpAppJsonObjectV1Schema } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';

export const MCP_APP_PROTOCOL_VERSION = '2026-01-26';

export type McpAppDisplayMode = 'inline' | 'fullscreen';
type McpAppHostContext = Readonly<{
    displayMode: McpAppDisplayMode;
    availableDisplayModes: readonly McpAppDisplayMode[];
    theme?: 'light' | 'dark';
    containerDimensions?: Readonly<{ height: number } | { maxHeight: number }>;
    platform?: 'web' | 'desktop' | 'mobile';
}>;

type ChannelProps = Readonly<{
    input: JsonObject;
    result: JsonObject;
    context: McpAppHostContext;
    callTool: (name: string, args: JsonObject, signal: AbortSignal) => Promise<ActionExecuteResult>;
    onToolFailure?: (failure: ActionExecuteFailure) => void;
    onFailure: (code: 'mcp_app_protocol_unsupported') => void;
    onSize: (height: number) => void;
    onReady?: () => void;
    onFullscreenSupport?: (supported: boolean) => void;
}>;

export type McpAppDocumentChannel = Pick<ReturnType<typeof createMcpAppChannel>, 'attach' | 'receive'>;

function record(input: unknown): Record<string, unknown> | null {
    return input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown>
        : null;
}

/**
 * The allowed MCP Apps methods for one verified physical document. The
 * transport must bind the sender before handing it to this JSON-RPC profile.
 */
export function createMcpAppChannel(props: ChannelProps) {
    let active: Readonly<{ send: (message: unknown) => void; lifetime: AbortController }> | null = null;
    let phase: 'awaiting_initialize' | 'awaiting_initialized' | 'ready' | 'closed' = 'awaiting_initialize';
    let context = props.context;

    function attach(send: (message: unknown) => void) {
        active?.lifetime.abort();
        const lease = { send, lifetime: new AbortController() };
        active = lease;
        phase = 'awaiting_initialize';
        return () => {
            if (active !== lease) return;
            active = null;
            phase = 'closed';
            lease.lifetime.abort();
        };
    }

    function receive(message: unknown) {
        const receiver = active;
        if (!receiver || phase === 'closed') return;
        const envelope = record(message);
        if (envelope?.jsonrpc !== '2.0' || typeof envelope.method !== 'string') return;
        const { method, id } = envelope;
        const params = record(envelope.params);
        const send = (payload: object) => {
            if (active === receiver) receiver.send({ jsonrpc: '2.0', ...payload });
        };
        const notify = (event: string, value: unknown) => send({ method: event, params: value });
        if (id === undefined) {
            if (method === 'ui/notifications/initialized' && phase === 'awaiting_initialized') {
                phase = 'ready';
                notify('ui/notifications/tool-input', { arguments: props.input });
                notify('ui/notifications/tool-result', props.result);
                props.onReady?.();
            } else if (method === 'ui/notifications/size-changed' && phase === 'ready') {
                const { height } = params ?? {};
                if (typeof height === 'number' && Number.isFinite(height) && height > 0) props.onSize(height);
            }
            return;
        }
        if (typeof id !== 'string' && (typeof id !== 'number' || !Number.isFinite(id))) return;
        const ok = (result: unknown) => send({ id, result });
        const fail = (code: number, message: string, data?: Readonly<{
            code: string;
            requestId?: string;
            failureCause?: ActionExecuteFailure['failureCause'];
        }>) => send({
            id, error: { code, message, ...(data ? { data } : {}) },
        });

        if (method === 'ui/initialize' && phase === 'awaiting_initialize') {
            if (params?.protocolVersion !== MCP_APP_PROTOCOL_VERSION) {
                fail(-32602, 'Unsupported MCP Apps protocol version');
                phase = 'closed';
                props.onFailure('mcp_app_protocol_unsupported');
                return;
            }
            const info = record(params.appInfo);
            const capabilities = record(params.appCapabilities);
            if (!info || typeof info.name !== 'string' || typeof info.version !== 'string' || !capabilities) {
                fail(-32602, 'Invalid MCP App initialization');
                return;
            }
            const modes = capabilities.availableDisplayModes;
            props.onFullscreenSupport?.(modes === undefined || (Array.isArray(modes) && modes.includes('fullscreen')));
            phase = 'awaiting_initialized';
            ok({
                protocolVersion: MCP_APP_PROTOCOL_VERSION,
                hostInfo: { name: 'Happier', version: '0.3' },
                hostCapabilities: { serverTools: {} },
                hostContext: context,
            });
            return;
        }
        if (method === 'ping') {
            ok({});
            return;
        }
        if (phase !== 'ready') {
            fail(-32000, 'MCP App is not initialized');
            return;
        }
        if (method === 'ui/request-display-mode') {
            // Frame presentation changes only from the host control.
            ok({ mode: context.displayMode });
            return;
        }
        if (method !== 'tools/call') {
            fail(-32601, 'MCP App method unavailable');
            return;
        }
        const toolName = params?.name;
        const args = McpAppJsonObjectV1Schema.safeParse(params?.arguments === undefined ? {} : params.arguments);
        if (typeof toolName !== 'string' || !toolName.trim() || !args.success) {
            fail(-32602, 'Invalid MCP tool call');
            return;
        }
        void props.callTool(toolName, args.data, receiver.lifetime.signal).then((outcome) => {
            if (outcome.ok) {
                const result = McpAppJsonObjectV1Schema.safeParse(outcome.result);
                if (result.success) ok(result.data);
                else fail(-32000, 'MCP tool call unavailable', { code: 'invalid_action_output' });
                return;
            }
            const { errorCode, requestId, failureCause } = outcome;
            // Only Action-owned public codes and correlation cross into third-party HTML.
            fail(-32000, 'MCP tool call unavailable', {
                code: errorCode,
                ...(requestId ? { requestId } : {}),
                ...(failureCause ? { failureCause } : {}),
            });
            if (active === receiver) props.onToolFailure?.(outcome);
        }).catch(() => fail(-32603, 'MCP tool call failed'));
    }

    function updateContext(next: McpAppHostContext) {
        context = next;
        if (phase === 'ready') active?.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: next });
    }

    return { attach, receive, updateContext };
}
