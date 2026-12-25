import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ArtifactCoarseKindV1Schema, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { automationSubjectKeyV1, type AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { artifactReceivedCandidateArms, readArtifactCandidateAccessInTx, resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import { projectDeploymentSourceAdmission, type DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { loadDeploymentEnvironmentInTx, projectDeploymentEnvironmentHeader } from '@/app/deployments/deploymentEnvironmentService';
import { listMachineCandidatesInTx, resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import { resolveProjectSourceAccessInTx } from '@/app/projects/sources/projectSourceService';
import { resolveProjectSourceQueryScopeInTx } from '@/app/projects/sources/projectSourceQuery';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveEffectiveSessionAccessWhere } from '@/app/session/access/sessionAccessWhere';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { AutomationStoredContentReadError } from './automationStoredContentRead';

const approvalProfileStoredKinds = ArtifactCoarseKindV1Schema.options.map(kind =>
    encodeArtifactKindV1({ kind, kindHint: APPROVAL_PROFILE_ARTIFACT_KIND_V1 }));

/** Server work without a request credential has none: a running Automation goes on as admitted. */
function sessionAuthentication(authentication: DeploymentAuthentication | undefined): SessionAccessAuthentication | undefined {
    return authentication?.authenticationAuthority && { env: authentication.env ?? process.env,
        authority: authentication.authenticationAuthority, authenticationEvidence: authentication.authenticationEvidence };
}

/** The trigger writer consumes one server decision; a caller header never grants reach. */
export async function resolveAutomationActionReachInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    definition: Readonly<{ mode: 'plain'; subject?: AutomationSubjectV1 }>
        | Readonly<{ mode: 'e2ee'; subjectKind?: string | null; subjectKey?: string | null;
            claimedReachesOthers?: boolean }>;
}>): Promise<boolean> {
    const authentication = sessionAuthentication(input.authentication);
    if (input.definition.mode === 'e2ee') {
        const { subjectKind, subjectKey } = input.definition;
        if (subjectKey && subjectKind === 'machine') {
            const serverId = await readCurrentServerIdentityId(process.env, tx);
            if (serverId) {
                const candidates = await listMachineCandidatesInTx(tx, input.accountId);
                const machineId = candidates.find(machineId => automationSubjectKeyV1({ kind: 'machine', serverId, machineId }) === subjectKey);
                if (machineId && await resolveEffectiveMachineRoleInTx(tx, { actorAccountId: input.accountId, machineId }) === 'manage') return true;
            }
        }
        if (subjectKey && subjectKind === 'session' && authentication) {
            const serverId = await readCurrentServerIdentityId(process.env, tx);
            if (serverId) {
                const admitted = await resolveEffectiveSessionAccessWhere({ tx, mode: 'effective_access_v1',
                    accountId: input.accountId, capability: 'editSessionRecords', authentication });
                const sessions = await tx.session.findMany({ where: admitted.where, select: { id: true } });
                if (sessions.some(({ id: sessionId }) => automationSubjectKeyV1({ kind: 'session', serverId, sessionId }) === subjectKey)) return true;
            }
        }
        if (subjectKey && subjectKind === 'approvalProfile') {
            const serverId = await readCurrentServerIdentityId(process.env, tx);
            if (serverId) {
                const access = await readArtifactCandidateAccessInTx(tx, input.accountId);
                let profile: { id: string } | undefined;
                for (const where of [access.owned!, ...artifactReceivedCandidateArms(access, input.accountId, approvalProfileStoredKinds.length + 1)]) {
                    const rows = await tx.artifact.findMany({
                        where: { ...where, ...artifactVisibleWhere, kind: { in: approvalProfileStoredKinds } },
                        select: { id: true },
                    });
                    profile = rows.find(({ id: profileId }) => automationSubjectKeyV1({ kind: 'approvalProfile', serverId, profileId }) === subjectKey);
                    if (profile) break;
                }
                if (profile) {
                    const access = await resolveArtifactAccessInTx(tx, { actorAccountId: input.accountId, artifactId: profile.id, authentication });
                    if (access !== null && hasResourceAccessLevelV1(access.level, 'edit')) return true;
                }
            }
        }
        if (subjectKey && subjectKind === 'app') {
            const serverId = await readCurrentServerIdentityId(process.env, tx);
            if (serverId) {
                const scope = await resolveProjectSourceQueryScopeInTx(tx, { actorAccountId: input.accountId,
                    authentication: input.authentication });
                if (scope.ok) {
                    const table = prismaRuntime.raw(getDbProviderFromEnv(process.env, 'postgres') === 'mysql' ? '`ProjectSource`' : '"ProjectSource"');
                    const candidates = await tx.$queryRaw<Readonly<{ id: string }>[]>(prismaRuntime.sql`SELECT s.id FROM ${table} s WHERE ${scope.where}`);
                    const source = candidates.find(({ id: projectSourceId }) => automationSubjectKeyV1({ kind: 'app', serverId, projectSourceId }) === subjectKey);
                    if (source) {
                        const access = await resolveProjectSourceAccessInTx(tx, input.accountId, source.id, input.authentication);
                        if (access.ok && access.canManage) return true;
                    }
                }
            }
        }
        if (subjectKey && (subjectKind === 'environment' || subjectKind === 'backup')) {
            const serverId = await readCurrentServerIdentityId(process.env, tx);
            if (serverId) {
                // Retained Environments keep Source-owner management after Source removal.
                const scope = await resolveProjectSourceQueryScopeInTx(tx, { actorAccountId: input.accountId,
                    authentication: input.authentication, includeDeleted: true });
                if (scope.ok) {
                    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
                    const sources = prismaRuntime.raw(mysql ? '`ProjectSource`' : '"ProjectSource"');
                    const environments = prismaRuntime.raw(mysql ? '`DeploymentEnvironment`' : '"DeploymentEnvironment"');
                    const sourceId = prismaRuntime.raw(mysql ? 'e.`projectSourceId`' : 'e."projectSourceId"');
                    const deletedAt = prismaRuntime.raw(mysql ? 'e.`deletedAt`' : 'e."deletedAt"');
                    const candidates = await tx.$queryRaw<Readonly<{ id: string; projectSourceId: string }>[]>(prismaRuntime.sql`
                        SELECT e.id, ${sourceId} FROM ${environments} e JOIN ${sources} s ON s.id = ${sourceId}
                        WHERE ${scope.where} AND ${deletedAt} IS NULL`);
                    const environment = candidates.find(({ id: environmentId }) => automationSubjectKeyV1({ kind: subjectKind, serverId, environmentId }) === subjectKey);
                    if (environment) {
                        const access = await resolveProjectSourceAccessInTx(tx, input.accountId, environment.projectSourceId,
                            input.authentication, { includeDeleted: true });
                        if (access.ok && projectDeploymentSourceAdmission(access).canManage) return true;
                    }
                }
            }
        }
        // No server-owned full Database target census or saved-health management
        // binding exists here; finite restore operands do not supply such a census.
        // Unmatched private identities cannot acquire reach from a caller's claim.
        if (input.definition.claimedReachesOthers === true) throw new AutomationStoredContentReadError('contentInvalid');
        return false;
    }
    return resolveAutomationActionSubjectAccessInTx(tx, { accountId: input.accountId,
        authentication: input.authentication, subject: input.definition.subject, capability: 'manage' });
}

/** Subject lists and trigger writers consume the same resource-owned read/manage admission. */
export async function resolveAutomationActionSubjectAccessInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    subject?: AutomationSubjectV1;
    capability: 'read' | 'manage';
}>): Promise<boolean> {
    const subject = input.subject;
    if (!subject) return false;
    switch (subject.kind) {
        case 'plugin':
        case 'project':
        case 'healthCheck':
            // Namespaced plugin and Account-private identities have no shared management grant.
            return false;
        case 'environment':
        case 'backup':
        case 'database': {
            // Private worktree/manual bindings do not establish a shared grant.
            const target = subject.kind === 'database' ? subject.target
                : { kind: 'environment' as const, environmentId: subject.environmentId };
            if (target.kind !== 'environment') return false;
            const { environmentId } = target;
            const loaded = await loadDeploymentEnvironmentInTx(tx, input.accountId, subject.serverId,
                environmentId, input.authentication);
            return loaded.ok && (input.capability === 'read'
                || projectDeploymentEnvironmentHeader(loaded.row, subject.serverId, loaded.admission).capabilities.manage);
        }
        case 'machine': {
            if (await readCurrentServerIdentityId(process.env, tx) !== subject.serverId) return false;
            const role = await resolveEffectiveMachineRoleInTx(tx, { actorAccountId: input.accountId,
                machineId: subject.machineId });
            return role !== null && (input.capability === 'read' || role === 'manage');
        }
        case 'app': {
            if (await readCurrentServerIdentityId(process.env, tx) !== subject.serverId) return false;
            const access = await resolveProjectSourceAccessInTx(tx, input.accountId,
                subject.projectSourceId, input.authentication);
            return access.ok && (input.capability === 'read' || access.canManage);
        }
        case 'approvalProfile': {
            if (await readCurrentServerIdentityId(process.env, tx) !== subject.serverId) return false;
            const access = await resolveArtifactAccessInTx(tx, { actorAccountId: input.accountId,
                artifactId: subject.profileId, authentication: sessionAuthentication(input.authentication) });
            return access !== null && (input.capability === 'read' || hasResourceAccessLevelV1(access.level, 'edit'));
        }
        case 'session': {
            if (await readCurrentServerIdentityId(process.env, tx) !== subject.serverId) return false;
            const authentication = sessionAuthentication(input.authentication);
            if (!authentication) return false;
            const access = await resolveSessionAccessForOperation(tx, { accountId: input.accountId,
                sessionId: subject.sessionId, capability: input.capability === 'read' ? 'readTranscript' : 'editSessionRecords', authentication });
            return access.status === 'allowed';
        }
    }
}
