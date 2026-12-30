import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { supportsSessionListCheckoutWorkspaceSelectionV1 } from '@happier-dev/protocol/sessions/listing/query';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { normalizeWorkspaceRootPathV1, resolveSessionProjectKeyV1, resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import type { Metadata } from '@/api/types';
import type { StoredCredentials } from '@/persistence';
import { inspectWorkspaceLocationWithScmWorkspace } from '@/scm/workspace/workspaceLocationInspection';
import { materializeWorkspaceRefForMachineRoot } from '@/workspaces/workspaceRefsV1';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { publishAcceptedSessionProject, publishSessionCheckoutWorkspaceId, publishSessionWithoutProject } from '@/session/metadata/publishAcceptedSessionProject';
import { createProjectAccountSnapshotMutation, readProjectAccountRows, type ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';

import type { AdmittedSessionOwnerRead } from '@/daemon/agentIsolation/agentIsolationAccountCustody';

export type AcceptedSessionWorkspaceBirthRead = Omit<AdmittedSessionOwnerRead, 'session'> & Readonly<{ session: RawSessionRecord }>;

export type AcceptedSessionWorkspaceCustody = Pick<AdmittedRequesterSessionBootstrap,
  'credentials' | 'attribution' | 'serverHttpBaseUrl' | 'getBoundSessionId' | 'isCurrent'> & Readonly<{ release(): Promise<void> }>;

const pendingBySessionId = new Map<string, Promise<void>>();

/** Wait for this process's current registration before reading the accepted rows. */
export function waitForPendingAcceptedSessionWorkspace(sessionId: string, signal?: AbortSignal): Promise<void> | undefined {
  const pending = pendingBySessionId.get(sessionId);
  if (!pending) return undefined;
  // The writer owns failure reporting. The reader consumes the rows after settlement.
  const settled = pending.then(() => undefined, () => undefined);
  if (!signal) return settled;
  return new Promise<void>((resolve, reject) => {
    const abort = addAbortListener(signal, () => reject(signal.reason));
    void settled.then(() => {
      abort[Symbol.dispose]();
      resolve();
    });
  });
}

/** Accepted Session facts enrich the private checkout library through its existing row writer. */
export function createAcceptedSessionWorkspaceRegistration(input: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  machineId: string;
  signal?: AbortSignal;
  inspectLocation?: typeof inspectWorkspaceLocationWithScmWorkspace;
  requesterSessionCustody?: Readonly<{
    resolve(sessionId: string): Promise<AcceptedSessionWorkspaceCustody | null>;
  }>;
  resolveServerFeaturesSnapshot?: () => Pick<FeaturesResponse, 'features' | 'capabilities'> | null | undefined;
}>): (metadata: Metadata, sessionId: string, birth?: AcceptedSessionWorkspaceBirthRead) => Promise<void> {
  const register = async (metadata: Metadata, sessionId: string, birth?: AcceptedSessionWorkspaceBirthRead): Promise<void> => {
    // Managed folders stay private unless the accepted recipe retained an exact Project checkout, copy or sync.
    const managed = readSessionDirectoryKind(metadata) === 'managed';
    const observedPlacement = { ...metadata, machineId: input.machineId };
    const serverId = await resolveServerProfileHomeIdentityId(input.serverId);
    if (!serverId) throw Object.assign(new Error('workspace_registration_home_unavailable'), { code: 'workspace_registration_home_unavailable' });
    const features = input.resolveServerFeaturesSnapshot?.();
    const checkoutSelectionSupported = features ? supportsSessionListCheckoutWorkspaceSelectionV1(features) : false;
    const custody = await input.requesterSessionCustody?.resolve(sessionId) ?? null;
    try {
      if (custody && (custody.getBoundSessionId() !== sessionId || custody.attribution.serverId !== input.serverId
        || custody.attribution.machineId !== input.machineId || !await custody.isCurrent())) {
        throw Object.assign(new Error('workspace_registration_requester_channel_unavailable'), { code: 'workspace_registration_requester_channel_unavailable' });
      }
      const credentials = custody?.credentials ?? input.credentials;
      const serverHttpBaseUrl = custody?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
      const matchingBirth = !custody && birth?.session.id === sessionId && birth.token === credentials.token
        && birth.serverHttpBaseUrl === normalizeServerHttpBaseUrl(serverHttpBaseUrl);
      const session = matchingBirth ? birth.session : await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => fetchSessionByIdCompat({ reason: 'session-control',
        token: credentials.token, sessionId, signal: input.signal,
      }));
      // Custodian credentials cannot register a foreign Session. Admitted
      // requester custody must still prove ownership on its own Account channel.
      const role = session?.id === sessionId && (session.effectiveAccess !== undefined || session.share !== undefined)
        ? readSessionAccessProjectionRoleV1(session) : 'unavailable';
      if (!session || role !== 'owner' || custody && !await custody.isCurrent()) {
        const code = custody || role === 'recipient' ? 'workspace_registration_requester_channel_unavailable' : 'workspace_registration_owner_unavailable';
        throw Object.assign(new Error(code), { code });
      }
      const authority: ProjectAccountRowsInput = { credentials, serverId: input.serverId,
        ...(custody ? { sessionCustody: { serverId: custody.attribution.serverId, accountId: custody.attribution.accountId,
          serverHttpBaseUrl: custody.serverHttpBaseUrl, isCurrent: custody.isCurrent } } : {}) };
      const currentness = { signal: input.signal, ...(custody ? { verifyCurrent: custody.isCurrent } : {}) };
      // An unkeyed Session the canonical resolver proves is in no Project is published as such once,
      // so Project selections stop paging it as a candidate.
      const publishWithoutProject = (workspaceRefs: Parameters<typeof publishSessionWithoutProject>[0]['workspaceRefs'], checkoutWorkspaceId: string | null = null) =>
        runWithServerHttpBaseUrl(serverHttpBaseUrl, () => publishSessionWithoutProject({
          credentials, sessionId, rawSession: session, observedMetadata: observedPlacement, serverId, workspaceRefs, currentness,
          ...(checkoutSelectionSupported ? { checkoutWorkspaceId } : {}),
        }));
      const publishUnclassifiedCheckoutHint = async (checkoutWorkspaceId: string | null): Promise<void> => {
        if (!checkoutSelectionSupported || session.workspaceId === checkoutWorkspaceId) return;
        await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => publishSessionCheckoutWorkspaceId({
          credentials, sessionId, rawSession: session, observedMetadata: observedPlacement,
          workspaceId: checkoutWorkspaceId, currentness,
        }));
      };
      const recipe = managed ? readSessionCreationCorrespondence(metadata)?.recipe : undefined;
      const inPlaceWorkspace = recipe?.inPlaceWorkspace;
      const copiedWorkspace = recipe?.projectFilesOrigin?.targetWorkspace;
      const currentRoot = resolveSessionWorkspaceRootForMachine({ metadata, machineId: input.machineId,
        candidatePath: metadata.path }).machinePath;
      const retainedWorkspace = inPlaceWorkspace?.controller.machineId === input.machineId
        ? inPlaceWorkspace
        : copiedWorkspace && copiedWorkspace.kind !== 'managed' && copiedWorkspace.machineId === input.machineId
          ? copiedWorkspace
          // The sync link's own row names this exact folder; the recipe says the files are kept in sync.
          : recipe?.projectFiles?.kind === 'sync' ? { serverId, machineId: input.machineId, rootPath: currentRoot } : undefined;
      if (retainedWorkspace) {
        const snapshot = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRows({
          ...authority, selection: { kinds: ['workspace-ref'], serverId },
        }));
        const accepted = resolveWorkspaceRefV1(snapshot.workspaceRefs, retainedWorkspace);
        if (accepted.kind === 'resolved') {
          await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => publishAcceptedSessionProject({
            credentials, sessionId, rawSession: session, observedMetadata: observedPlacement,
            serverId, workspaceRefs: snapshot.workspaceRefs, workspaceId: accepted.ref.id, currentness,
            publishCheckoutWorkspaceId: checkoutSelectionSupported, homeFeatures: features,
          }));
          return;
        }
      }
      const checkout = recipe?.managedGitCheckout;
      if (checkout) {
        let checkoutWorkspaceId: string | null = null;
        if (normalizeWorkspaceRootPathV1(currentRoot) === normalizeWorkspaceRootPathV1(checkout.checkoutPath)
          && normalizeWorkspaceRootPathV1(checkout.targetWorkspace.rootPath) === normalizeWorkspaceRootPathV1(checkout.checkoutPath)) {
          const snapshot = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRows({
            ...authority, selection: { kinds: ['workspace-ref'], serverId },
          }));
          const accepted = resolveWorkspaceRefV1(snapshot.workspaceRefs, checkout.targetWorkspace);
          if (accepted.kind !== 'resolved' || accepted.ref.rootPath !== checkout.checkoutPath
            || !accepted.ref.repositoryIdentity || !sameScmHostingRepositoryIdentity(accepted.ref.repositoryIdentity, checkout.repository)) {
            throw Object.assign(new Error('workspace_registration_checkout_unavailable'), { code: 'workspace_registration_checkout_unavailable' });
          }
          checkoutWorkspaceId = accepted.ref.id;
          await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => publishAcceptedSessionProject({
            credentials, sessionId, rawSession: session, observedMetadata: observedPlacement,
            serverId, workspaceRefs: snapshot.workspaceRefs, workspaceId: accepted.ref.id, currentness,
            publishCheckoutWorkspaceId: checkoutSelectionSupported, homeFeatures: features,
          }));
          return;
        }
        const classified = await publishWithoutProject([], checkoutWorkspaceId);
        if (!classified) await publishUnclassifiedCheckoutHint(checkoutWorkspaceId);
        return;
      }
      if (managed) {
        const classified = await publishWithoutProject([]);
        if (!classified) await publishUnclassifiedCheckoutHint(null);
        return;
      }
      const mutate = createProjectAccountSnapshotMutation(authority);
      const inspected = await (input.inspectLocation ?? inspectWorkspaceLocationWithScmWorkspace)({
        candidatePath: currentRoot,
        includeRepositoryIdentity: true, signal: input.signal,
      });
      // Automatic Projects come from positive SCM evidence, not arbitrary folders.
      // An already accepted exact checkout also remains authoritative without SCM.
      for (;;) {
        let acceptedWorkspaceId: string | null = null;
        const result = await mutate(snapshot => {
          acceptedWorkspaceId = null;
          if (metadata.workspaceId != null) {
            const existing = resolveSessionProjectKeyV1(metadata, serverId, snapshot.workspaceRefs);
            if (existing.kind !== 'resolved' || !existing.ref) return snapshot;
            acceptedWorkspaceId = existing.ref.id;
            // Only enrich an existing checkout with SCM facts observed at that exact placement.
            if (!inspected || resolveWorkspaceRefV1([existing.ref], { serverId, machineId: input.machineId,
              rootPath: inspected.inspection.rootPath }).kind !== 'resolved') return snapshot;
          }
          if (!inspected) {
            const existing = resolveSessionProjectKeyV1(observedPlacement, serverId, snapshot.workspaceRefs);
            if (existing.kind === 'resolved' && existing.ref) acceptedWorkspaceId = existing.ref.id;
            return snapshot;
          }
          const accepted = materializeWorkspaceRefForMachineRoot(snapshot.workspaceRefs, {
            serverId,
            machineId: input.machineId,
            rootPath: inspected.inspection.rootPath,
            ...(inspected.repositoryIdentity ? { repositoryIdentity: inspected.repositoryIdentity } : {}),
            ...(inspected.parentRootPath ? { parentRootPath: inspected.parentRootPath } : {}),
            nowMs: Date.now(),
            createId: randomUUID,
          });
          acceptedWorkspaceId = accepted.workspaceRef.id;
          return { ...snapshot, workspaceRefs: accepted.workspaceRefs };
        }, input.signal);
        if (result.status === 'applied' || result.status === 'unchanged') {
          // Assigned inside the mutation callback, so read it once as its declared type.
          const workspaceId = acceptedWorkspaceId as string | null;
          if (!workspaceId) {
            const classified = await publishWithoutProject(result.snapshot.workspaceRefs);
            if (!classified) await publishUnclassifiedCheckoutHint(null);
            return;
          }
          await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => publishAcceptedSessionProject({
            credentials, sessionId, rawSession: session, observedMetadata: observedPlacement,
            serverId, workspaceRefs: result.snapshot.workspaceRefs, workspaceId, currentness,
            publishCheckoutWorkspaceId: checkoutSelectionSupported, homeFeatures: features,
          }));
          return;
        }
        // Re-admit a conflicting acceptance against the mutator's next census.
        if (result.status === 'conflict') continue;
        const code = `workspace_registration_${result.status}`;
        throw Object.assign(new Error(code), { code });
      }
    } finally { await custody?.release(); }
  };
  return (metadata, sessionId, birth) => {
    const pending = register(metadata, sessionId, birth).finally(() => {
      if (pendingBySessionId.get(sessionId) === pending) pendingBySessionId.delete(sessionId);
    });
    pendingBySessionId.set(sessionId, pending);
    return pending;
  };
}
