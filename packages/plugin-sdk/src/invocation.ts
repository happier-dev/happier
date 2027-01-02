/** @moduleRealm daemon */
import { PluginMachineMaterializationRefV1Schema as canonicalPluginMachineMaterializationRefV1Schema } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import type { PluginSourceCustodyV1 as ProtocolPluginSourceCustodyV1 } from '@happier-dev/protocol';
import type { PluginAutomationRunCause } from './automations.js';
import type { PluginServices } from './services/index.js';
import type { PresentationService } from './interactions.js';
import type { ActionResolvedSessionTargetsV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import type {
    JsonValue,
    PluginIdentity,
    PluginInvocationContributionIdentity,
} from './identity.js';
import type {
    PluginMachineExecutionOriginV1,
    PluginMachineMaterializationRefV1,
} from './executionOrigin.js';
/** Canonical durable plugin-source custody projected from Protocol. */
export type PluginSourceCustodyV1 = ProtocolPluginSourceCustodyV1;

/**
 * Runtime Protocol parser projected through the SDK's portable materialization
 * DTO. The structural annotation deliberately keeps the author declaration
 * free of Protocol and Zod implementation types.
 */
export const PluginMachineMaterializationRefV1Schema: Readonly<{
    parse(value: unknown): PluginMachineMaterializationRefV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: PluginMachineMaterializationRefV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalPluginMachineMaterializationRefV1Schema;
export type {
    PluginMachineExecutionOriginV1,
    PluginMachineMaterializationRefV1,
};

/** Least-disclosure snapshot made available to a whole-message Action. */
export type MessageActionAvailableSnapshotV1 = Readonly<{
    sessionId: string;
    messageId: string;
    observedRevision: string;
    role: 'user' | 'agent' | 'event' | 'unknown';
    contentCategory: 'text' | 'structured';
    seq: number;
    visibleText: string | null;
    structuredPresentationSummary: string | null;
    provenanceCategory:
        | 'owner'
        | 'collaborator'
        | 'plugin'
        | 'external_human'
        | 'automation'
        | 'voice'
        | 'terminal'
        | 'recovered_history'
        | 'unknown';
}>;

/**
 * The surface executing the current invocation. Plugin-to-plugin calls always
 * receive the target `plugin` surface; an origin is diagnostic caller data,
 * never a way to inherit the caller's authority.
 */
export type PluginInvocationSurface = 'cli' | 'mcp' | 'agent' | 'ui' | 'voice' | 'background' | 'api' | 'plugin';

export type PluginInvocationOriginSurface = Exclude<PluginInvocationSurface, 'plugin'>;

/**
 * Portable SDK projection of immutable Automation admission provenance. The
 * canonical Protocol run-cause union is the sole cause owner; the public SDK
 * projection is re-exported from the Automations owner so this declaration
 * stays closed over SDK-local types.
 */
export type { PluginAutomationRunCause } from './automations.js';

/**
 * Host-stamped provenance for an invocation. Plugins receive this data but do
 * not supply it, so a nested call gets a fresh caller for its immediate edge.
 */
export type PluginInvocationCaller =
    | Readonly<{
        kind: 'plugin';
        pluginId: string;
        contribution: PluginInvocationContributionIdentity;
        /** Process-local identity of the immediate caller's admitted occurrence. */
        occurrenceId: string;
        /** Durable source custody used only when a host owner freezes provenance. */
        sourceCustody: PluginSourceCustodyV1;
        /** Current host-stamped materialization when the caller has Account-release custody. */
        materialization?: PluginMachineMaterializationRefV1;
        /** Exact source or materialized Machine origin, resolved and stamped by the host. */
        executionOrigin?: PluginMachineExecutionOriginV1;
        originSurface?: PluginInvocationOriginSurface;
    }>
    | Readonly<{
        kind: 'host';
        domain: 'ingress';
        originSurface: 'webhook';
        contribution: PluginInvocationContributionIdentity;
    }>
    | Readonly<{
        kind: 'automationRun';
        runId: string;
        automationId: string;
        /** Exact immutable cause frozen by canonical Automation admission. */
        cause: PluginAutomationRunCause;
    }>;

export type PluginActionOperationProgressUpdateV1 = Readonly<{
    label?: string;
    phase?: string;
    current?: number;
    total?: number;
    review?: Readonly<{ title: string; destination: string }>;
}>;

/** Invocation-scoped reporter. Handler settlement remains host-owned. */
export type PluginActionOperationContextV1 = Readonly<{
    update(progress: PluginActionOperationProgressUpdateV1): void;
    /**
     * Answer the original App request with a schema-valid value while the Action keeps running.
     * Available for a declared long operation invoked by the present person in the App.
     * Further calls and calls after the operation ends have no effect.
     */
    accept?(result: JsonValue): void;
    /** Bound by the daemon to the presenting requester's admitted operation. */
    documentListener?: Readonly<{
        isRequesterCurrent(signal: AbortSignal): Promise<boolean>;
        publish(input: Readonly<{ port: number }>): Promise<Readonly<{
            url: string; expiresAt: number; signal: AbortSignal; close(): Promise<void>;
        }>>;
    }>;
}>;

export interface PluginInvocationContext {
    readonly plugin: PluginIdentity;
    readonly contribution: PluginInvocationContributionIdentity;
    readonly surface: PluginInvocationSurface;
    /** Host clock captured once when this invocation context is admitted. */
    readonly invokedAtMs: number;
    /**
     * Host-owned daemon Action identity, suitable as an external idempotency key.
     * An approved operation uses its durable approval-request identity across
     * replay; independent Actions receive distinct identities. Absent for other
     * callback kinds. This identity grants no authority or permission to replay.
     */
    readonly invocationId?: string;
    /** Originating host request identity for diagnostics only; absent when none was issued. */
    readonly requestId?: string;
    /** Task start chosen by the Task owner for this invocation. */
    readonly admittedTaskStart?: import('@happier-dev/protocol/actions').ActionExecutorContext['admittedTaskStart'];
    readonly caller?: PluginInvocationCaller;
    /** Read one field of the qualifying Event retained by the executing Workflow step's host admission. */
    readonly readAcceptedWorkflowTriggerEventValue?: (path: readonly (string | number)[]) => JsonValue | undefined;
    /** Authenticated host requester, independent of Action operands. */
    readonly requesterAccount?: Readonly<{ accountId: string; displayName?: string | null }>;
    /** Composer dispatch knows that the admitted Session cannot use the requester’s Account sign-in. */
    readonly requesterAccountSignInUnavailable?: true;
    /** Calling Session authenticated by the Action host, independent of invocation focus. */
    readonly requesterSessionId?: string;
    /** Admitted Turn of that calling Session, including when its Action resumes after approval. */
    readonly requesterTurnId?: string;
    /** Private operands captured before review, or at dispatch for an already allowed Action. */
    readonly actionPreparation?: JsonValue;
    /** Wording from the calling Session when its Allow admitted this conversation answer. */
    readonly sessionAnswerConsentSentence?: string;
    /** Exact executing Machine and installation captured by the host. */
    readonly chosenMachine?: Readonly<{
        machineId: string;
        installationId: string;
        serverIdentityId?: string;
        /** The signed Account admission names this installation and its requester as custodian. */
        requesterOwned?: true;
    }>;
    /** Canonical executor caller facts; these do not classify Automation policy. */
    readonly agentCaller?: boolean;
    readonly authority?: ActionRequiredAuthority;
    readonly session?: Readonly<{ id: string }>;
    /** Exact declared Session operands admitted by the host Action executor. */
    readonly sessionTargetsV1?: ActionResolvedSessionTargetsV1;
    /**
     * A bounded, host-stamped snapshot resolved immediately before a
     * whole-message Action dispatch. It is never Action input and absent for
     * ordinary invocations.
    */
    readonly messageAction?: MessageActionAvailableSnapshotV1;
    readonly operation?: PluginActionOperationContextV1;
    readonly signal: AbortSignal;
    /**
     * Operation-scoped capabilities for this invocation. They do not own or
     * mirror native Agent-session custody; that exact-session surface is
     * available only through `AgentSessionRuntimeContext.session.services`.
     */
    readonly services: PluginServices;
    readonly ui?: PresentationService;
}

/** Exact host-stamped execution custody for run-capable invocation contracts. */
export type PluginExecutionScopeV1 =
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'execution_run'; executionRunId: string }>;

/**
 * Additive run-capable context. The incumbent PluginInvocationContext remains
 * unchanged for V1 callbacks; this type prevents detached Runs from exposing
 * a fabricated `context.session`.
 */
export type PluginScopedInvocationContextV1 =
    | (PluginInvocationContext & Readonly<{
        scope: Extract<PluginExecutionScopeV1, Readonly<{ kind: 'session' }>>;
        session: Readonly<{ id: string }>;
    }>)
    | (Omit<PluginInvocationContext, 'session'> & Readonly<{
        scope: Extract<PluginExecutionScopeV1, Readonly<{ kind: 'execution_run' }>>;
        session?: never;
    }>);

export interface AgentRuntimeFactoryContext {
    readonly plugin: PluginIdentity;
    readonly agent: Readonly<{ id: string }>;
    readonly signal: AbortSignal;
}
