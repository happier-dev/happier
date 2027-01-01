import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';

/**
 * Facts that belong to one launch only: admission hooks and contexts that close over that
 * operation's requester (retired when it settles), single-use handles (held-Agent token,
 * takeover admission, credential file), and one-shot birth/delivery intents. Durable tracked
 * spawn options (replayed by crash, auth and planned respawns) never carry them; each later
 * launch re-admits and supplies its own. The one owner of this list.
 */
export function omitLaunchScopedSpawnOptions(options: SpawnSessionOptions): SpawnSessionOptions {
    const {
        initialTranscriptAfterSeq: _initialTranscriptAfterSeq,
        // The next runner opens Home again; this wake admitted only the retiring runner's snapshot.
        admittedPendingSessionAttach: _admittedPendingSessionAttach,
        initialGoal: _initialGoal,
        initialAccess: _initialAccess,
        manager: _manager,
        tellLeadWhenQuietAfterMs: _tellLeadWhenQuietAfterMs,
        sessionMessageCollect: _sessionMessageCollect,
        initialWorkCapacityLimit: _initialWorkCapacityLimit,
        initialSessionRolesV1: _initialSessionRolesV1,
        startProvenance: _startProvenance,
        startSettingsApplied: _startSettingsApplied,
        authoringOrigin: _authoringOrigin,
        multiProviderPoolLaunchAdmission: _multiProviderPoolLaunchAdmission,
        freshSessionCreation: _freshSessionCreation,
        nativeForkSource: _nativeForkSource,
        managedDirectorySeed: _managedDirectorySeed,
        primaryTeamId: _primaryTeamId,
        persistedTakeoverAdmission: _persistedTakeoverAdmission,
        creationAuthorization: _creationAuthorization,
        callerInputConstraints: _callerInputConstraints,
        verifyRequesterMachineAdmissionCurrent: _verifyRequesterMachineAdmissionCurrent,
        beforeSessionRunnerLaunch: _beforeSessionRunnerLaunch,
        resumeActionContext: _resumeActionContext,
        spawnActionContext: _spawnActionContext,
        projectSetupOperation: _projectSetupOperation,
        requesterSessionCredentialFile: _requesterSessionCredentialFile,
        requesterSessionBootstrap: _requesterSessionBootstrap,
        requesterSessionRuntimeContext: _requesterSessionRuntimeContext,
        observedRespawnVendorResumeId: _observedRespawnVendorResumeId,
        // Single-use: a launch consumes the held Agent; a later respawn gets its own token.
        adoptSessionHolder: _adoptSessionHolder,
        ...durable
    } = options;
    return durable;
}
