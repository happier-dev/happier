import type { ExecutionRunLaunchOrigin} from '@happier-dev/protocol/execution/runs/startRequest';
import type { ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import type { SessionSubagentStatusSourceV1 } from '@happier-dev/protocol/sessions/work/agentActivity/adapters/fromSubagentStatus';

export type SessionSubagentKind = 'execution_run' | 'agent_team_member' | 'subagent_sidechain';
export type SessionSubagentStatus = SessionSubagentStatusSourceV1;

export type SessionSubagentRunRef = Readonly<{
    runId: string;
    resultRecipientSessionId?: string;
    resultOutstanding?: boolean;
    resultReturnedAt?: number;
    resultHostMachineId?: string;
    /** Parsed at the canonical transcript boundary; display provenance only, never authority. */
    launchOrigin?: ExecutionRunLaunchOrigin | null;
    backendId?: string | null;
    intent?: string | null;
    runClass?: string | null;
    ioMode?: string | null;
}>;

export type SessionSubagent = Readonly<{
    id: string;
    kind: SessionSubagentKind;
    status: SessionSubagentStatus;
    /** Current work, separate from a retained execution-run handle's lifecycle. */
    isActive?: boolean;
    /** The Run has not begun its work: a person still has to answer the Project's setup question. */
    waitingFor?: 'project_setup_answer';
    display: Readonly<{
        title: string;
        subtitle?: string;
        accentName?: string;
        providerLabel?: string;
        groupKey?: string;
        groupLabel?: string;
    }>;
    transcript: Readonly<{
        sidechainId?: string;
        toolMessageRouteId?: string;
        toolId?: string;
        /** Opaque runtime address for the native child control Action. */
        nativeControlToolId?: string;
    }>;
    runRef?: SessionSubagentRunRef;
    recipient: ParticipantRecipientV1 | null;
    capabilities: Readonly<{
        canOpen: boolean;
        canSend: boolean;
        canStop: boolean;
        canLaunchChild: boolean;
        canDelete: boolean;
        canOpenAdvancedRun: boolean;
    }>;
    timestamps: Readonly<{
        startedAtMs?: number;
        updatedAtMs?: number;
        finishedAtMs?: number;
    }>;
}>;

export type SessionSubagentActiveExecutionRunState = Readonly<{
    runId: string;
    status?: string | null;
    runClass?: string | null;
    turnInFlight?: boolean | null;
    intent?: string | null;
    promoted?: boolean;
    waitingFor?: 'project_setup_answer';
}>;
