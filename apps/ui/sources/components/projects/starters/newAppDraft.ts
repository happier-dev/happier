import { DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1, type ProjectStarterCreateInputV1, type ProjectStarterCreateOutputV1, type ProjectStarterCreateResumeV1 } from '@happier-dev/protocol/projects/starters/createV1';
import { WorkspaceAddressV1Schema, type WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectCheckoutParentPath } from '../activation/projectOpenChoices';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import { ScmOperationErrorCodeSchema, ScmOperationOutcomeSchema, SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';

/**
 * The New app flow's typed boundary to `projects.starters.create` (Plan 60 §3.2, contract posted by
 * STARTER-ACTION-1110 "For UI lanes"). The Action owns every effect; this module only assembles the
 * reviewed operands and reads its result into one state with one next step.
 */
export type StarterCreateInput = Readonly<ProjectStarterCreateInputV1>;

export type StarterSessionHandoff = Readonly<Extract<ProjectStarterCreateOutputV1, { kind: 'created' }>['sessionHandoff']>;

export type StarterCreateOutcome =
  | Readonly<{
      kind: 'created';
      projectId: string;
      workspace: WorkspaceAddressV1;
      reviewedSetup?: string;
      repositoryUrl: string | null;
      handoff: StarterSessionHandoff;
    }>
  | Readonly<{ kind: 'needsScmAccount' }>
  /** The repository name is taken; only another name creates one. */
  | Readonly<{ kind: 'needsAnotherName' }>
  | Readonly<{ kind: 'outcomeUnknown'; repositoryUrl: string | null; directory?: string; resume?: ProjectStarterCreateResumeV1 }>
  | Readonly<{
      kind: 'failed';
      phase: string | null;
      code: string;
      repositoryCreated: boolean;
      remediation: string | null;
      resume?: ProjectStarterCreateResumeV1;
    }>;

export type NewAppDraft = Readonly<{
  starterId: string | null;
  starterSourceId?: string;
  starterVersion?: string;
  scratch?: boolean;
  description: string;
  name: string;
  machineId: string | null;
}>;

/** "Rye & Co. orders" → "rye-co-orders": the name a person would give the repository themselves. */
export function deriveRepositoryName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

/** The exact operands the review shows, or null while one of them is still missing. */
/** What Create still needs, the first missing thing first: the button and its footer note read this one answer. */
export type StarterCreateNeed = 'starter' | 'description' | 'name' | 'machine' | 'codeOwner';
export function starterCreateNeed(
  draft: NewAppDraft,
  facts: Readonly<{ homeDir: string | null; owner: string | null }>,
): StarterCreateNeed | null {
  if (!draft.starterId && !draft.scratch) return 'starter';
  if (!draft.description.trim()) return 'description';
  if (!deriveRepositoryName(draft.name)) return 'name';
  // A Machine that has not answered with its home folder can't build yet: it is the same need as choosing one.
  if (!draft.machineId || !facts.homeDir) return 'machine';
  if (!facts.owner) return 'codeOwner';
  return null;
}

export function buildStarterCreateInput(
  draft: NewAppDraft,
  facts: Readonly<{
    serverId: string;
    homeDir: string | null;
    owner: string | null;
    providerKind?: StarterCreateInput['repository']['providerKind'] | null;
    provider?: Readonly<{ id: string; baseUrl?: string }> | null;
    requestKey: string;
  }>,
): StarterCreateInput | null {
  if (starterCreateNeed(draft, facts) !== null) return null;
  // starterCreateNeed settled every fact below as present.
  const name = deriveRepositoryName(draft.name);
  const machineId = draft.machineId!;
  const homeDir = facts.homeDir!;
  const owner = facts.owner!;
  const source = draft.scratch ? { source: { kind: 'scratch' as const } }
    : draft.starterSourceId || draft.starterVersion ? { source: { kind: 'starter' as const, starterId: draft.starterId!,
      ...(draft.starterSourceId ? { sourceId: draft.starterSourceId } : {}),
      ...(draft.starterVersion ? { version: draft.starterVersion } : {}) } }
    : { starterId: draft.starterId! };
  return {
    serverId: facts.serverId,
    machineId,
    requestKey: facts.requestKey,
    ...source,
    description: draft.description,
    destinationParentPath: projectCheckoutParentPath(homeDir),
    destinationDirectoryName: name,
    repository: {
      providerKind: facts.providerKind ?? DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1,
      ...(facts.provider ? { providerId: facts.provider.id, providerBaseUrl: facts.provider.baseUrl } : {}),
      owner, name, visibility: 'private',
    },
  };
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

export function readStarterCreateOutcome(
  result: unknown,
  previousResume?: ProjectStarterCreateResumeV1,
): StarterCreateOutcome {
  const value = (result && typeof result === 'object' ? result : {}) as Record<
    string,
    unknown
  >;
  if (value.kind === 'created') {
    const handoff = (
      value.sessionHandoff && typeof value.sessionHandoff === 'object'
        ? value.sessionHandoff
        : {}
    ) as Record<string, unknown>;
    const machineId = text(handoff.machineId);
    const directory = text(handoff.directory);
    const initialMessage = text(handoff.initialMessage);
    const starterBuildGoal = text(handoff.starterBuildGoal);
    const projectId = text(value.projectId);
    const workspace = WorkspaceAddressV1Schema.safeParse(value.workspace);
    if (machineId && directory && initialMessage && projectId && workspace.success) {
      return {
        kind: 'created',
        projectId,
        workspace: workspace.data,
        repositoryUrl: text(value.repositoryUrl),
        handoff: { machineId, directory, initialMessage, ...(starterBuildGoal ? { starterBuildGoal } : {}) },
      };
    }
  }
  if (value.kind === 'failed' || value.kind === 'partial') {
    // The Action executor already parsed this optional field; a transport failure cannot withdraw acknowledged effects.
    const resume = (value.resume as ProjectStarterCreateResumeV1 | undefined) ?? previousResume;
    const code = text(value.code) ?? 'starter_create_failed';
    if (code === 'scm_account_required') return { kind: 'needsScmAccount' };
    if (code === SCM_OPERATION_ERROR_CODES.REMOTE_ALREADY_EXISTS && !resume) return { kind: 'needsAnotherName' };
    const outcome = ScmOperationOutcomeSchema.safeParse(value.outcome);
    const outcomeUnknown = (outcome.success && outcome.data.kind === 'outcome_unknown')
      || isActionOutcomeUnknownErrorCodeV1(code) || code === SCM_OPERATION_ERROR_CODES.COMMAND_OUTCOME_UNKNOWN;
    // Keep uncertain effects visible and carry a confirmed checkout into a retry.
    if (outcomeUnknown && (!resume || resume.publishPending || value.phase === 'publish')) {
      const directory = text(value.directory);
      return {
        kind: 'outcomeUnknown',
        repositoryUrl: text(value.repositoryUrl) ?? resume?.repositoryUrl ?? null,
        ...(directory ? { directory } : {}),
        ...(resume ? { resume } : {}),
      };
    }
    return {
      kind: 'failed',
      phase: text(value.phase),
      code,
      repositoryCreated: text(value.repositoryUrl) !== null || resume?.repositoryUrl !== undefined,
      ...(resume ? { resume } : {}),
      // The SCM owner's remediation carries its own label (Choose another name, Connect GitHub…).
      remediation: (() => {
        const carried = value.remediation && typeof value.remediation === 'object'
          ? text((value.remediation as Record<string, unknown>).label)
          : null;
        if (carried) return carried;
        const parsedCode = ScmOperationErrorCodeSchema.safeParse(code);
        return parsedCode.success
          ? getScmUserFacingError({ errorCode: parsedCode.data, fallback: code })
          : null;
      })(),
    };
  }
  return {
    kind: 'failed',
    phase: null,
    code: 'invalid_result',
    repositoryCreated: false,
    remediation: null,
  };
}

/**
 * One create intent per reviewed draft: the same review retried reuses its key (the Action's owners
 * then never create twice); any reviewed operand that changes is a new intent with a new key.
 */
export function createStarterIntentKeys(mint: () => string) {
  let current: Readonly<{ signature: string; key: string }> | null = null;
  return (reviewed: Readonly<Record<string, unknown>>): string => {
    const signature = JSON.stringify(Object.keys(reviewed).sort().map((name) => [name, reviewed[name]]));
    if (current?.signature !== signature) current = { signature, key: mint() };
    return current.key;
  };
}
