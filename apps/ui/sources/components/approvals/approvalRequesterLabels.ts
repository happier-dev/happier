import { isSessionSpawnNewActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { resolveHomeDisplayName, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

/**
 * How an approval names who asked, for every approval surface (the Inbox row, the page's "Requested
 * by" section and its Details rows). A request stores hosts, surface enums and ids; a person reads
 * the Home's name, the way the request arrived, and a session by its name or, when this device does
 * not have that session, by where it lives.
 */

/** The Home's own name as the app says it everywhere; never its address. */
export function resolveApprovalHomeName(
  serverId: string | null | undefined,
): string | null {
  const id = serverId?.trim();
  return id ? resolveHomeDisplayName(getServerProfileById(id)) : null;
}

/**
 * The Home as a sentence names it: its own name, else "this Home" for the Home in front that was never
 * named and the address for another one, else null for a Home this device has no profile for.
 */
export function resolveApprovalHomeSentenceName(
  serverId: string | null | undefined,
): string | null {
  const id = serverId?.trim();
  if (!id) return null;
  const profile = getServerProfileById(id);
  return profile ? resolveHomeSentenceLabel(profile, id) : null;
}

/**
 * A session this device cannot name: it says where the session lives instead of showing its id. Only
 * a Home this device has no profile for is "not on this device".
 */
export function describeUnnamedApprovalSession(
  homeName: string | null | undefined,
): string {
  const home = homeName?.trim();
  return home
    ? t('detailPages.approval.sessionOnHome', { home })
    : t('detailPages.approval.sessionElsewhere');
}

/**
 * The surface a request arrived through, read once for every approval surface. A signed external
 * MCP request can replay with a UI origin, so its requested surface names the requester. A Workflow
 * Run's recorded caller takes precedence in both request families.
 */
export function readApprovalRequesterSurface(
  request: Readonly<{
    v?: number;
    createdBy: Readonly<{ surface?: string }>;
    requestedSurface?: string;
    executionOriginV1?: Readonly<{ authority?: string; surface?: string; caller?: Readonly<{ kind?: string }> }>;
  }> | null,
  builtIn: boolean,
): string {
  if (!request) return '';
  // The immutable caller decides first: a contributed Action a Workflow dispatched is the Run's (R21-D2).
  const origin = request.executionOriginV1;
  if (origin?.caller?.kind === 'workflowRun') return 'workflow_run';
  if (!builtIn) {
    // A mounted plugin can dispatch on the UI surface without a person's press.
    if (origin?.caller?.kind === 'plugin') return 'plugin';
    const surface = request.requestedSurface;
    if (surface === 'ui') return origin?.authority === 'present_user' && origin.caller?.kind === 'host' ? 'ui' : '';
    if (surface === 'api' || surface === 'plugin' || surface === 'voice') return surface;
    return request.createdBy.surface ?? '';
  }
  if (request.v !== 2) return request.requestedSurface ?? '';
  return request.requestedSurface === 'mcp' ? 'mcp' : origin?.surface ?? '';
}

/**
 * Happier Guard asked: its Left behind Ask is created by the daemon's host on the system surface (no plugin, no
 * agent). It may still name the Session whose work it concerns; that Session did not ask.
 */
export function isHappierGuardApproval(
  request: ApprovalRequest | Readonly<{ createdBy: Readonly<{ surface?: string }> }> | null,
  builtIn: boolean,
): boolean {
  if (!request || !builtIn) return false;
  const approval = request as ApprovalRequest;
  return approval.v === 2 && approval.createdBy.surface === 'system' && !approval.createdBy.pluginId
    && approval.actionId === 'machines.processes.leftBehind.cleanUp'
    && approval.executionOriginV1.caller.kind === 'host';
}

/**
 * The requester line for a session this device cannot name. A request the person made themselves
 * from the app is theirs, so it reads as "You" rather than as a session they did not ask through.
 */
export function describeUnnamedApprovalRequester(
  surface: string | null | undefined,
  homeName: string | null | undefined,
): string {
  return surface?.trim() === 'ui'
    ? t('detailPages.approval.requesterYou')
    // A tool client's own connection is no Session of this Home.
    : (surface?.trim() === 'mcp' ? describeApprovalOrigin('mcp') : null) ?? describeUnnamedApprovalSession(homeName);
}

/**
 * Only a direct request made by a person has a requester who can withdraw it. An Agent
 * requesting under that same Account still asks the person to decide.
 */
export function readDirectApprovalRequesterAccountId(
  request: Readonly<{
    createdBy: Readonly<{ agentId?: string | null }>;
    executionOriginV1?: Readonly<{ accountId?: string | null }>;
  }> | null,
  surface: string,
): string | null {
  if ((surface !== 'ui' && surface !== 'cli') || request?.createdBy.agentId?.trim()) return null;
  return request?.executionOriginV1?.accountId || null;
}

/** The person whose input prompted the request, in the approval's own Home. */
export function readApprovalCausingAccountId(
  origin: Extract<ApprovalRequest, { v: 2 }>['executionOriginV1'] | undefined,
): string | null {
  if (!origin?.accountId) return null;
  const requester = origin.actionRequestAttributionV1?.requester;
  return requester && requester.accountId !== origin.accountId
    && requester.serverId === origin.serverIdentityId ? requester.accountId : null;
}

/** A Session start the person's own command line asks their App for: they read all of it, then approve or decline. */
export function isSessionStartForOwnAnswer(request: ApprovalRequest): boolean {
  return request.v === 2 && request.deciderRequirement === 'person' && request.executionOriginV1.caller.kind === 'host'
    && isSessionSpawnNewActionIdV1(request.actionId);
}

/** The same viewer-relative answer and pending status for the Inbox and the approval page. */
export function readApprovalRequestViewerDecision(
  requesterAccountId: string | null,
  viewerAccountId: string | null | undefined,
  /** The request needs this person's own answer in the App, so they decline it rather than take it back. */
  needsOwnAnswer = false,
) {
  const statusLabel = t('inbox.work.rows.approvalNeeded');
  if (!needsOwnAnswer && requesterAccountId && requesterAccountId === viewerAccountId) {
    return {
      decision: 'cancel',
      label: t('approvals.cancelRequest'),
      accessibilityHint: t('approvals.dismissHint'),
      statusLabel,
    } as const;
  }
  return {
    decision: 'reject',
    label: t('common.decline'),
    statusLabel,
  } as const;
}

/** A Workflow Run is the requester even when its host carries an Agent identity. */
export function isApprovalAgentRequester(surface: string, agentId?: string | null): boolean {
  return surface !== 'workflow_run' && (surface === 'agent' || surface === 'session_agent' || Boolean(agentId?.trim()));
}

const ORIGIN_LABEL_KEYS = {
  voice: 'detailPages.approval.origin.voice',
  agent: 'detailPages.approval.origin.agent',
  session_agent: 'detailPages.approval.origin.agent',
  mcp: 'detailPages.approval.origin.mcp',
  cli: 'detailPages.approval.origin.cli',
  ui: 'detailPages.approval.origin.ui',
  api: 'detailPages.approval.origin.api',
  plugin: 'detailPages.approval.origin.plugin',
  workflow_run: 'detailPages.approval.origin.workflowRun',
  system: 'detailPages.approval.origin.system',
} as const;

/**
 * Origins that can lead the requester section when no Session or Agent is named.
 * The recorded MCP and API channels identify tool requests when no individual requester is available.
 */
const ORIGINS_NAMING_REQUESTER: ReadonlySet<string> = new Set(['system', 'agent', 'session_agent', 'mcp', 'api', 'plugin', 'voice', 'workflow_run']);

export function approvalOriginNamesRequester(surface: string | null | undefined): boolean {
  return ORIGINS_NAMING_REQUESTER.has(surface?.trim() ?? '');
}

/** How the request arrived, in words; an origin this build does not know says nothing. */
export function describeApprovalOrigin(
  surface: string | null | undefined,
): string | null {
  const key =
    ORIGIN_LABEL_KEYS[
      (surface?.trim() ?? '') as keyof typeof ORIGIN_LABEL_KEYS
    ];
  return key ? t(key) : null;
}

/** The agent that asked, by its product name. */
export function describeApprovalAgent(
  agentId: string | null | undefined,
): string | null {
  const id = agentId?.trim();
  if (!id) return null;
  return formatAgentLikeIdForDisplay(id);
}
