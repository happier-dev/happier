import type { NativeSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperationTypes';
import type { SessionRuntimeControls } from '@/rpc/handlers/sessionControls';
import type { ScmCommandRunner } from '@/scm/runtime';

export type {
    OnlyOwnerWorked,
    PluginRuntimePromptAcceptedHandler,
    PluginRuntimePromptDeliveryOutcome,
    SelfStartedTurnLimit,
    TurnTypedInTerminal,
    TurnWithoutCause,
    PluginRuntimeClearTerminalComposer,
    PluginRuntimeInterruptPendingInputAndRun,
    PluginRuntimeInFlightConfigApplyOutcome,
    PluginRuntimeApplyConfigDeltaInFlight,
} from '@happier-dev/agent-session-host/nativeSessionOperationTypes';

export type PluginRuntimeHookOperations = NativeSessionOperations & Readonly<{
    /** Exact current incarnation's original Exec custody, spent lazily by its presentation. */
    readNativeLaunchAuthority?: (kind: 'attach' | 'terminal' | 'presenter') => import('@/plugins/runtime/invocation/services/exec').HostAgentNativeLaunchAuthority | null;
    readSessionLaunchEnvironment?: (keys: readonly string[]) => Readonly<Record<string, string>>;
    /** Repository execution remains an operation of the CLI Session's admitted Exec owner. */
    runScmCommand?: ScmCommandRunner;
    runScmCheckpointPhase?: import('@/scm/checkpoints/repositoryCheckpointPhaseWire').RepositoryCheckpointPhaseRunner;
    readExecutionRunRolePolicy?: SessionRuntimeControls['readExecutionRunRolePolicy'];
    prepareRunTeamCredentialProviderBinding?: SessionRuntimeControls['prepareRunTeamCredentialProviderBinding'];
    managedProviderRunServices?: SessionRuntimeControls['managedProviderRunServices'];
}>;
