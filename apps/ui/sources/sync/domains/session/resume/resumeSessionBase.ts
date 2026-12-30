import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ResumeSessionOptions } from '@/sync/ops';
import type { ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import {
    canResumeOrContinueSessionWithOptions,
    getAgentVendorResumeId,
    resolveConfiguredAcpBackendId,
    resolveSessionResumeEligibility,
} from '@/agents/runtime/resumeCapabilities';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import type { PermissionModeOverrideForSpawn } from '@/sync/domains/permissions/permissionModeOverride';
import type { ModelOverrideForSpawn } from '@/sync/domains/models/modelOverride';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { normalizeOptionalNumber, normalizeSessionAuthoringConnectedServices } from '@/sync/domains/sessionAuthoring/sessionAuthoringNormalization';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionActionDefaultBackend } from '@/sync/domains/session/resolveSessionActionDefaultBackend';

export type ResumeSessionBaseOptions = ResumeSessionOptions;

type ResumeSessionTargetOverride = Readonly<{
    machineId?: string | null;
    directory?: string | null;
}>;

function normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function buildResumeSessionBaseOptionsFromSession(opts: {
    sessionId: string;
    session: Session;
    resumeCapabilityOptions: ResumeCapabilityOptions;
    resumeTargetOverride?: ResumeSessionTargetOverride | null;
    permissionOverride?: PermissionModeOverrideForSpawn | null;
    modelOverride?: ModelOverrideForSpawn | null;
    deferUnknownResumeToMachine?: boolean;
}): ResumeSessionBaseOptions | null {
    const { sessionId, session, resumeCapabilityOptions, resumeTargetOverride, permissionOverride, modelOverride } = opts;
    const metadata = readSessionOwnerMetadataView(session);

    const reachableTarget = readMachineControlTargetForSession(
        session.serverId ? { serverId: session.serverId, sessionId } : sessionId,
    );
    const machineId = normalizeNonEmptyString(resumeTargetOverride?.machineId)
        ?? normalizeNonEmptyString(reachableTarget?.machineId);
    const directory = readWorkspacePathSpellingV1(resumeTargetOverride?.directory)
        ?? readWorkspacePathSpellingV1(reachableTarget?.basePath);
    if (!machineId || !directory) return null;

    // One owner decides which configured ACP backend a Session names, so this
    // request can never target a different backend than the resume gate allowed.
    const configuredAcpBackendId = resolveConfiguredAcpBackendId({ metadata });
    const connectedServices = normalizeSessionAuthoringConnectedServices(metadata?.connectedServices);
    const connectedServicesUpdatedAt = normalizeOptionalNumber(metadata?.connectedServicesUpdatedAt);

    // Note: vendor resume IDs can be missing even for otherwise-resumable sessions.
    // Wake/resume still needs to work (e.g. pending-queue wake) and should attach the vendor id only when present.
    // A provider session that never started (no vendor resume id persisted) is still
    // continuable by a fresh spawn against the same Happier session (QA A-F5).
    const eligibility = opts.deferUnknownResumeToMachine
        ? resolveSessionResumeEligibility(metadata, resumeCapabilityOptions)
        : canResumeOrContinueSessionWithOptions(metadata, resumeCapabilityOptions) ? 'eligible' : 'ineligible';
    if (eligibility === 'ineligible') return null;

    if (configuredAcpBackendId !== null) {
        return {
            sessionId,
            machineId,
            directory,
            sessionEncryptionMode: session.encryptionMode,
            backendTarget: { kind: 'configuredAcpBackend', backendId: configuredAcpBackendId },
            ...(connectedServices ? { connectedServices } : {}),
            ...(connectedServices && connectedServicesUpdatedAt !== null ? { connectedServicesUpdatedAt } : {}),
            ...(permissionOverride ? permissionOverride : {}),
            ...(modelOverride ? modelOverride : {}),
        };
    }

    const defaultTarget = resolveSessionActionDefaultBackend({ session });
    const agentId = defaultTarget?.defaultAgentId ?? null;
    const agentTarget = defaultTarget?.agentTarget ?? null;
    if (!agentId || !agentTarget) return null;

    const resume = eligibility === 'unknown'
        ? resolveVendorResumeIdFromSessionMetadata(agentId, metadata)
        : getAgentVendorResumeId(metadata, agentId, resumeCapabilityOptions);
    const runtimeDescriptorV1 = readRuntimeDescriptorV1FromMetadata(metadata);

    return {
        sessionId,
        machineId,
        directory,
        sessionEncryptionMode: session.encryptionMode,
        agentTarget,
        ...(resume ? { resume } : {}),
        ...(connectedServices ? { connectedServices } : {}),
        ...(connectedServices && connectedServicesUpdatedAt !== null ? { connectedServicesUpdatedAt } : {}),
        ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
        ...(permissionOverride ? permissionOverride : {}),
        ...(modelOverride ? modelOverride : {}),
    };
}
