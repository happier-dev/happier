import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { join, relative } from 'node:path';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkspaceActivationRequestV1, OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { readAgentIsolationMemberWorkspaceRoot } from '@/daemon/agentIsolation/agentIsolationNativeIdentity';

type MemberRoot = Awaited<ReturnType<typeof readAgentIsolationMemberWorkspaceRoot>>;
type DestinationReview = NonNullable<Extract<OpenProjectResultV1, { kind: 'refused' }>['destinationReview']>;

export type PrivateProjectCheckoutRefusalReason = 'workspace_private_checkout_required'
  | 'workspace_private_checkout_review_required' | 'workspace_git_metadata_shared' | 'workspace_private_checkout_retired';

/** One private checkout refusal vocabulary; outer owners log its non-content
 * diagnostic without widening Open's strict public result. */
export function privateProjectCheckoutRefusal(reason: PrivateProjectCheckoutRefusalReason = 'workspace_private_checkout_required', destinationReview?: DestinationReview): PluginError {
  return new PluginError({ code: reason === 'workspace_private_checkout_review_required' ? reason : 'workspace_private_checkout_required',
    message: 'Private checkout is unavailable', retryable: false,
    details: { reason, phase: 'native_execution_admission', ...(destinationReview ? { destinationReview } : {}) } });
}

export type PrivateProjectCheckout = Readonly<{
  workspaceRefId: string;
  rootPath: string;
  destinationParentPath: string;
  destinationDirectoryName: string;
}>;

export type PreparePrivateProjectCheckoutInput = Readonly<{
  requesterIdentity: HostRequesterExecutionIdentity;
  memberRoot: MemberRoot;
  workspaceRefs: readonly WorkspaceRefV1[];
  workspaceRefId?: string;
  destinationDirectoryName?: string;
  createId(): string;
}>;

function isPrivateCheckoutDirectoryName(name: string): boolean {
  return Boolean(name) && name.trim() === name && !/[\\/\0]/u.test(name) && name !== '.' && name !== '..';
}

/** Private checkouts occupy one direct child of the member root. */
export function resolvePrivateProjectCheckoutRoot(workspaceRoot: string, directoryName: string): string {
  if (!isPrivateCheckoutDirectoryName(directoryName)) throw privateProjectCheckoutRefusal();
  return join(workspaceRoot, directoryName);
}

export function isPrivateProjectCheckoutRoot(workspaceRoot: string, rootPath: string): boolean {
  const directoryName = relative(workspaceRoot, rootPath);
  return isPrivateCheckoutDirectoryName(directoryName) && join(workspaceRoot, directoryName) === rootPath;
}

/** Reserve the existing WorkspaceRef identity before destination review. No
 * Account row, filesystem grant or checkout effect is created by preparation. */
export function preparePrivateProjectCheckout(input: PreparePrivateProjectCheckoutInput): PrivateProjectCheckout {
  const unavailable = (): never => {
    throw privateProjectCheckoutRefusal();
  };
  const selected = input.requesterIdentity;
  const native = input.memberRoot.identity;
  // The native operation owner already qualified this Home. A Workspace ref
  // and the selector's saved-profile handle cannot create that authority.
  const home = native.homeServerIdentityId;
  if (selected.kind !== 'isolated' || !home
    || native.requester.serverId !== selected.requester.serverId
    || native.requester.accountId !== selected.requester.accountId
    || native.requester.machineId !== selected.requester.machineId
    || native.requester.installationId !== selected.requester.installationId
    || input.memberRoot.workspaceRoot !== native.workspaceRoot) return unavailable();
  return prepareProjectCheckoutWithinRoot({ ...input, workspaceRoot: input.memberRoot.workspaceRoot,
    serverId: home, machineId: selected.requester.machineId });
}

export function prepareProjectCheckoutWithinRoot(input: Pick<PreparePrivateProjectCheckoutInput,
  'workspaceRefs' | 'workspaceRefId' | 'destinationDirectoryName' | 'createId'> & Readonly<{
    workspaceRoot: string;
    serverId: string;
    machineId: string;
  }>): PrivateProjectCheckout {
  const { workspaceRoot, serverId: home, machineId } = input;
  const unavailable = (): never => { throw privateProjectCheckoutRefusal(); };
  const workspaceRefId = input.workspaceRefId ?? input.createId();
  const existing = resolveWorkspaceRefV1(input.workspaceRefs, { serverId: home, id: workspaceRefId });
  if (existing.kind !== 'missing' && existing.kind !== 'resolved'
    || input.workspaceRefId !== undefined && existing.kind !== 'resolved') return unavailable();
  const saved = input.workspaceRefId !== undefined && existing.kind === 'resolved' ? existing.ref : undefined;
  const destinationDirectoryName = input.destinationDirectoryName
    ?? (saved ? relative(workspaceRoot, saved.rootPath) : workspaceRefId);
  const rootPath = resolvePrivateProjectCheckoutRoot(workspaceRoot, destinationDirectoryName);
  const existingRoot = resolveWorkspaceRefV1(input.workspaceRefs, {
    serverId: home, machineId, rootPath,
  });
  if (existingRoot.kind !== 'missing' && (existingRoot.kind !== 'resolved' || existingRoot.ref.id !== workspaceRefId)) return unavailable();
  if (existing.kind === 'resolved' && (existing.ref.machineId !== machineId
    || existing.ref.rootPath !== rootPath)) return unavailable();
  return { workspaceRefId, rootPath, destinationParentPath: workspaceRoot, destinationDirectoryName };
}

/** The reviewed destination must already be the host-prepared own path. */
export function admitPrivateProjectCheckoutDestination(input: Readonly<{
  prepared: PrivateProjectCheckout;
  materialization: WorkspaceActivationRequestV1;
  reviewIdentity?: Pick<DestinationReview, 'accountId' | 'serverId' | 'machineId'>;
}>): void {
  const choice = input.materialization;
  const matches = choice.kind === 'sync' || choice.kind === 'worktree'
    ? choice.targetPath === input.prepared.rootPath
    : choice.kind === 'clone' && choice.destinationParentPath === input.prepared.destinationParentPath
      && choice.destinationDirectoryName === input.prepared.destinationDirectoryName;
  if (!matches) {
    const destinationReview = (choice.kind === 'clone' || choice.kind === 'sync') && input.reviewIdentity
      ? { ...input.reviewIdentity, destinationParentPath: input.prepared.destinationParentPath,
        destinationDirectoryName: input.prepared.destinationDirectoryName } : undefined;
    throw privateProjectCheckoutRefusal('workspace_private_checkout_review_required', destinationReview);
  }
}
