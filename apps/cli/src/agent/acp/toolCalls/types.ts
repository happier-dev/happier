import type { ToolCallMessage } from '@/agent/core/AgentMessage';
import type { McpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';

export type AcpToolAutoReview = Readonly<{ decision: 'approved' | 'escalated'; mode?: string; trigger?: string }>;

export type AcpToolMetadata = Readonly<{
    mcp?: McpToolIdentityV1;
    internal?: boolean;
    nativeSubagent?: ToolCallMessage['nativeSubagent'];
    /** The Agent's own automatic review verdict for this call (auto-approved or asked the user). */
    autoReview?: AcpToolAutoReview;
}>;

export type AcpToolObservationSource =
    | 'tool_call'
    | 'tool_call_update'
    | 'permission'
    | 'terminalize_turn';

export type AcpToolLifecycleStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export type AcpToolObservationPatch = Readonly<{
    name?: string | null;
    toolMetadata?: AcpToolMetadata;
    title?: string | null;
    kind?: string | null;
    status?: string | null;
    rawInput?: unknown;
    rawOutput?: unknown;
    content?: readonly unknown[] | null;
    locations?: readonly unknown[] | null;
    error?: unknown;
}>;

export type AcpToolObservation = Readonly<{
    sessionId: string;
    turnId: string;
    sidechainId: string | null;
    toolCallId: string;
    revision: number;
    observedAtMs: number;
    source: AcpToolObservationSource;
    patch: AcpToolObservationPatch;
    semanticName?: string | null;
}>;

export type { AcpToolIdentity } from '@happier-dev/agent-session-host/acpToolIdentity';

export type MergedAcpToolCall = Readonly<{
    sessionId: string;
    turnId: string;
    sidechainId: string | null;
    toolCallId: string;
    localId: string;
    resultLocalId: string;
    toolName: string;
    name?: string;
    toolMetadata?: AcpToolMetadata;
    title?: string;
    kind?: string;
    status: AcpToolLifecycleStatus;
    rawInput?: unknown;
    content?: readonly unknown[];
    contentReportedWhilePending?: true;
    locations?: readonly unknown[];
    observedAtMs: number;
}>;

export type MergedAcpToolResult = Readonly<{
    sessionId: string;
    turnId: string;
    sidechainId: string | null;
    toolCallId: string;
    localId: string;
    callLocalId: string;
    toolName: string;
    status: Extract<AcpToolLifecycleStatus, 'completed' | 'failed' | 'cancelled'>;
    rawOutput?: unknown;
    /** ACP command output blocks can carry text absent from rawOutput. */
    commandContent?: readonly unknown[];
    error?: unknown;
    isError: boolean;
    observedAtMs: number;
}>;

export type AcpToolAccumulatorEmission =
    | Readonly<{ kind: 'progress'; call: MergedAcpToolCall; revision: number }>
    | Readonly<{
        kind: 'terminal';
        call: MergedAcpToolCall;
        result: MergedAcpToolResult | null;
        /** True when this emission owns the first result publication or a material stable-ID revision. */
        publishResult: boolean;
        revision: number;
    }>
    | Readonly<{
        kind: 'late-enrichment';
        call: MergedAcpToolCall;
        result: MergedAcpToolResult | null;
        /** True for a first result or a materially changed stable-ID result revision. */
        publishResult: boolean;
        revision: number;
    }>
    | Readonly<{ kind: 'ignored'; reason: 'duplicate' | 'stale' | 'closed-beyond-tombstone' }>;

export type TerminalizeAcpToolTurnInput = Readonly<{
    retainToolCallIds?: readonly string[];
    sessionId: string;
    turnId: string;
    sidechainId?: string | null;
    status: Extract<AcpToolLifecycleStatus, 'completed' | 'failed' | 'cancelled'>;
    revision: number;
    observedAtMs: number;
}>;
