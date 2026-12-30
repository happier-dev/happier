import { seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { resolveDeploymentCreateSourceMethod } from '@happier-dev/deployment-protocol/v1';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import type { DeploymentRuntimeTargetV1, DeploymentSourceMethodV1 } from '@happier-dev/deployments/contracts/v1';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { EffectiveActionInputField } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { patchHappierActionInputPath, readHappierActionInputPath } from '@happier-dev/plugin-ui/presentation';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
  readDeploymentTargetGitCreateReviewV1,
  type DeploymentTargetContributionV1,
  type DeploymentTargetLinkProviderContentV1,
} from '@happier-dev/protocol/plugins/contributions/v2';
import { resolveDeploymentTargetPlansTextV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { ConnectedAccountActionFormOwnOrTeamSelectionV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { AgentConnectedAccountPurposeTeamResourceDefault } from '@happier-dev/protocol/account/settings/connected-services';
import type { DeploymentTargetCredentialPrincipalV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import type { DeploymentTargetHostedCheckInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { DeploymentTargetCheckResultV1, DeploymentTargetLinkCreateIntentInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploySuggestionCatalogV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import { listDeploymentTargetsFromManifestsV1, readDeploymentTargetDisplayNameV1, readPlatformResourceName, readPluginActionCredentialPurposeV1 } from '@happier-dev/deployments';
import { normalizePluginActionInputHintsV2, type PluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

import { t } from '@/text';
import type { InputFieldOptionsState } from '@/components/sessions/actions/inputFieldOptionsStore';
import { readDeploymentActionError, readDeploymentRefusal, type DeploymentActionOutcome } from './deploymentActionOutcome';
import type { createDeploymentActions } from './deploymentActions';

/**
 * One runtime platform a person can link (Vercel, Cloudflare Workers, Cloudflare Pages), read from the plugin's
 * own `deploymentTargets` descriptor, its declared inspect Action and that Action's credential purpose. The UI
 * holds no catalog of its own: every fact here is the descriptor's.
 */
type DeclaredCreateResourceField = NonNullable<Extract<DeploymentTargetContributionV1, { role: 'runtime' }>['createResourceField']>;
type CreateResourceField = Readonly<Omit<DeclaredCreateResourceField, 'label' | 'nameRule' | 'parent'> & {
  label: string;
  nameRule?: Readonly<Omit<NonNullable<DeclaredCreateResourceField['nameRule']>, 'description'> & { description: string }> | undefined;
  parent?: Readonly<Omit<NonNullable<DeclaredCreateResourceField['parent']>, 'label' | 'scopeLabel'> & {
    label: string;
    scopeLabel: string;
  }> | undefined;
}>;

export type DeploymentPlatformTarget = Readonly<{
  key: string;
  pluginId: string;
  targetId: string;
  title: string;
  description?: string;
  targetKind: string;
  inspectLocalId: string;
  inspectActionId: string;
  inspectInputSchema: NonNullable<PluginPortableReleaseManifestV1['contributes']['actions']>[number]['inputSchema'];
  purpose: string;
  service: Readonly<{ pluginId: string; localId: string }>;
  fields: readonly EffectiveActionInputField[];
  sourceMethods: readonly DeploymentSourceMethodV1[];
  declaredInputTypes?: Readonly<{
    pluginId: string;
    definitions: NonNullable<PluginPortableReleaseManifestV1['contributes']['inputTypes']>;
  }>;
  sources?: DeploymentRuntimeTargetV1['sources'];
  accepts?: DeploySuggestionCatalogV1['targets'][number]['accepts'];
  needs?: DeploySuggestionCatalogV1['targets'][number]['needs'];
  /** The plugin's dated plan facts, printed as declared (Protocol DeploymentTargetPlanV1). */
  plans?: DeploymentRuntimeTargetV1['plans'];
  runtimeLogs?: true;
  findPreview?: true;
  logFollow?: false;
  generatedDomains?: true;
  gitSource?: DeploymentRuntimeTargetV1['gitSource'];
  teardown?: true;
  promote?: Readonly<{ consequence: string | null }>;
  rollback?: true;
  /** The provider's own words for what its teardown deletes ("Delete this Vercel project and its deployments?"). */
  teardownConsequence?: string;
  create?: Readonly<{
    localId: string;
    actionId: string;
    purpose: string;
    service: Readonly<{ pluginId: string; localId: string }>;
    fields: readonly EffectiveActionInputField[];
    resourceField?: CreateResourceField;
  }>;
}>;

type Declaration = Readonly<{ manifest: PluginPortableReleaseManifestV1 }>;
type UnknownRecord = Record<string, unknown>;

/**
 * The variables an Environment saved before this link go to the platform by the same bindings Save as the editor's, with
 * nothing changed: that Save sends every applicable one. Its new revisions feed any Deploy from this same press.
 */
export async function sendSavedPlatformVariables(
  setBindings: ReturnType<typeof createDeploymentActions>['setBindings'],
  linked: Readonly<{ environmentId: string; revision: number }>,
  onApproval: (artifactId: string) => void,
): Promise<Readonly<{ allSent: boolean; revision?: number; targetLinkRevision?: number }>> {
  try {
    const result = await setBindings({ environmentId: linked.environmentId, expectedRevision: linked.revision, set: [], remove: [] },
      { confirmed: true });
    return result.ok ? { allSent: !result.providerVariables?.failures.length, revision: result.revision,
      targetLinkRevision: result.targetLinkRevision } : { allSent: false };
  } catch (error) {
    const outcome = readDeploymentActionError(error);
    if (outcome.kind !== 'approval') return { allSent: false };
    onApproval(outcome.artifactId);
    return { allSent: true };
  }
}
const record = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

function readPlatformActionConsequence(actions: readonly unknown[], localId: string): string | null {
  const action = actions.find(entry => record(entry) && entry.id === localId);
  const title = record(action) && record(action.confirmation) ? action.confirmation.title : undefined;
  return title === undefined ? null : resolvePluginLocalizedStringV2Text(title) || null;
}

/** A delete Action's declared confirmation names what the provider deletes with the resource (runtime and data targets). */
export function readTeardownConsequence(actions: readonly unknown[], localId: string) {
  const consequence = readPlatformActionConsequence(actions, localId);
  return consequence ? { teardownConsequence: consequence } : {};
}

export { readPlatformResourceName } from '@happier-dev/deployments';

/** Field titles, choices and names arrive as the author's localized words; `localize` answers them in the App's language. */
export function readDeploymentPlatformTargets(
  declarations: readonly Declaration[],
  localize: (pluginId: string, value: unknown) => string = (_pluginId, value) => resolvePluginLocalizedStringV2Text(value),
): readonly DeploymentPlatformTarget[] {
  return declarations.flatMap(({ manifest }) => {
    const words = (value: unknown) => localize(manifest.id, value);
    const readFields = (action: Readonly<Record<string, unknown>>) => (record(action.inputHints)
      ? normalizePluginActionInputHintsV2(action.inputHints as PluginActionInputHintsV2, undefined, words)?.fields ?? []
      : []) as readonly EffectiveActionInputField[];
    const normalizedTargets = listDeploymentTargetsFromManifestsV1([{ manifest }]);
    const declaredInputTypes = manifest.contributes.inputTypes?.length
      ? { pluginId: manifest.id, definitions: manifest.contributes.inputTypes } : undefined;
    const targets = normalizedTargets.flatMap(target => {
      if (target.source.kind !== 'plugin' || target.role !== 'runtime') return [];
      const localId = target.source.contribution.localId;
      return (manifest.contributes.deploymentTargets ?? []).filter(declaration => declaration.id === localId);
    });
    const actions = manifest.contributes.actions ?? [];
    return targets.flatMap((target): DeploymentPlatformTarget[] => {
      if (
        !record(target) ||
        target.role !== 'runtime' ||
        !text(target.id) ||
        !text(target.title) ||
        !text(target.targetKind)
      )
        return [];
      const sourceMethods: DeploymentSourceMethodV1[] = [];
      if (record(target.actions) && text(target.actions.deploy)) sourceMethods.push('gitIntegration');
      if (record(target.actions) && text(target.actions.uploadDeploy)) sourceMethods.push('upload');
      const inspect = record(target.actions)
        ? target.actions.inspect
        : undefined;
      if (!text(inspect)) return [];
      const action = actions.find(
        (entry) => record(entry) && entry.id === inspect,
      );
      if (!record(action)) return [];
      const credential = readPluginActionCredentialPurposeV1(manifest, inspect);
      if (!credential) return [];
      const { purpose, service } = credential;
      const createId = record(target.actions) ? target.actions.create : undefined;
      const createAction = text(createId) ? actions.find(entry => record(entry) && entry.id === createId) : undefined;
      const createCredential = text(createId) && createAction ? readPluginActionCredentialPurposeV1(manifest, createId) : null;
      const resourceField = target.createResourceField;
      const parent = resourceField?.parent;
      const nameRule = resourceField?.nameRule;
      const create = text(createId) && record(createAction) && createCredential ? {
        localId: createId,
        actionId: formatQualifiedPluginActionId({ pluginId: manifest.id, localId: createId }),
        ...createCredential,
        ...(resourceField ? { resourceField: { ...resourceField, label: words(resourceField.label),
          nameRule: nameRule ? { ...nameRule, description: words(nameRule.description) } : undefined,
          parent: parent ? { ...parent, label: words(parent.label),
            scopeLabel: words(parent.scopeLabel) } : undefined } } : {}),
        fields: readFields(createAction),
      } : undefined;
      return [
        {
          key: `${manifest.id}/${target.id}`,
          pluginId: manifest.id,
          targetId: target.id,
          title: readDeploymentTargetDisplayNameV1({ title: target.title }),
          ...(text(target.description)
            ? { description: target.description }
            : {}),
          targetKind: target.targetKind,
          inspectLocalId: inspect,
          inspectActionId: formatQualifiedPluginActionId({
            pluginId: manifest.id,
            localId: inspect,
          }),
          inspectInputSchema: action.inputSchema,
          purpose,
          service: { pluginId: service.pluginId, localId: service.localId },
          fields: readFields(action),
          sourceMethods,
          ...(declaredInputTypes ? { declaredInputTypes } : {}),
          ...(() => {
            const normalized = normalizedTargets.find(candidate => candidate.source.kind === 'plugin'
              && candidate.source.contribution.localId === target.id);
            const promoteRole = normalized?.role === 'runtime' ? normalized.actions.promote : undefined;
            const promoteAction = promoteRole?.kind === 'plugin' ? parseQualifiedPluginActionId(promoteRole.actionId) : null;
            return normalized?.role === 'runtime' ? {
              ...(normalized.accepts === undefined ? {} : { accepts: normalized.accepts }),
              ...(normalized.sources === undefined ? {} : { sources: normalized.sources }),
              ...(normalized.needs === undefined ? {} : { needs: normalized.needs }),
              ...(target.plans?.length ? { plans: resolveDeploymentTargetPlansTextV1(target.plans, words) } : {}),
              ...(promoteAction ? { promote: { consequence: readPlatformActionConsequence(actions, promoteAction.localId) } } : {}),
              ...(normalized.gitSource ? { gitSource: normalized.gitSource } : {}),
              ...(normalized.generatedDomains ? { generatedDomains: true as const } : {}),
              ...(normalized.logFollow === false ? { logFollow: false as const } : {}),
              ...(normalized.actions.rollback ? { rollback: true as const } : {}),
              ...(normalized.actions.findPreview ? { findPreview: true as const } : {}),
            } : {};
          })(),
          ...(record(target.actions) && text(target.actions.teardown) ? { teardown: true as const,
            ...readTeardownConsequence(actions, target.actions.teardown) } : {}),
          ...(record(target.actions) && record(target.actions.logs) && text(target.actions.logs.runtime)
            ? { runtimeLogs: true as const } : {}),
          ...(create ? { create } : {}),
        },
      ];
    });
  });
}

export function seedPlatformTargetDraftValues(
  fields: readonly EffectiveActionInputField[] | undefined,
  values: Readonly<Record<string, unknown>>,
  repository: ScmHostingRepositoryIdentityV1 | null,
): Readonly<Record<string, unknown>> {
  if (!fields) return values;
  const seeded = seedInputByFieldHints({ inputHints: { fields: [...fields] } }, values);
  if (seeded.sourceMethod !== undefined || !fields.some(field => field.path === 'sourceMethod')) return seeded;
  return { ...seeded, sourceMethod: resolveDeploymentCreateSourceMethod({ repository: repository ?? undefined }) };
}

export function platformTargetCredentialRef(
  account: QualifiedConnectedAccountRef | null,
  teamResource: AgentConnectedAccountPurposeTeamResourceDefault | null,
): ConnectedAccountActionFormOwnOrTeamSelectionV1 | null {
  if (account) return account;
  if (!teamResource) return null;
  return teamResource.selection.deliveryMode === 'direct'
    ? teamResource.selection.disclosedMember
    : { teamId: teamResource.teamId, selection: teamResource.selection };
}

/** The person's consented saved token the Home uses for a machine-free platform target, pinned to its revision. */
export type DeploymentHostedCredentialPin = DeploymentTargetHostedCheckInputV1['hostedCredential'];

/**
 * The options resolver and Inspect share this draft; saved Environments include their revision. On the Home (no
 * controller Machine) the person's consented saved token is the credential, so the draft names it and no connection.
 */
export function buildPlatformTargetDraft(
  input: Readonly<{
    target: Pick<DeploymentPlatformTarget, 'pluginId' | 'inspectLocalId' | 'purpose'> & Partial<Pick<DeploymentPlatformTarget, 'fields'>>;
    ownerAccountId: string;
    serverId: string;
    environment: Readonly<{ id?: string; revision?: number }>;
    account?: QualifiedConnectedAccountRef | null;
    teamResource?: AgentConnectedAccountPurposeTeamResourceDefault | null;
    hostedCredential?: DeploymentHostedCredentialPin | null;
    repository: ScmHostingRepositoryIdentityV1 | null;
    values: Readonly<Record<string, unknown>>;
    sourceMethod?: DeploymentSourceMethodV1;
  }>,
): Record<string, unknown> & { credentialPrincipal: DeploymentTargetCredentialPrincipalV1 } {
  const purpose = {
    consumer: {
      pluginId: input.target.pluginId,
      localId: input.target.inspectLocalId,
    },
    purpose: input.target.purpose,
  };
  const hostedCredential = input.hostedCredential ?? null;
  const credentialRef = hostedCredential ? null : platformTargetCredentialRef(input.account ?? null, input.teamResource ?? null);
  const credentialPrincipal: DeploymentTargetCredentialPrincipalV1 = hostedCredential
    ? { kind: 'account', accountId: input.ownerAccountId, purpose, target: { kind: 'hosted', hostedCredential } }
    : input.teamResource
    ? {
        kind: 'team',
        teamId: input.teamResource.teamId,
        purpose,
        selection: input.teamResource.selection,
      }
    : {
        kind: 'account',
        accountId: input.ownerAccountId,
        purpose,
        target: { kind: 'account', account: input.account! },
      };
  return {
    v: 1,
    serverId: input.serverId,
    ...(input.environment.id ? { environmentId: input.environment.id } : {}),
    ...(input.environment.revision !== undefined ? { expectedRevision: input.environment.revision } : {}),
    ...(hostedCredential ? {} : { credentialRef }),
    credentialPrincipal,
    ...(input.repository ? { repository: input.repository } : {}),
    ...seedPlatformTargetDraftValues(input.target.fields, input.values, input.repository),
    ...(input.sourceMethod ? { sourceMethod: input.sourceMethod } : {}),
  };
}

/** Link spends exactly the inspected provider content; the host Action authors and associates it. */
/**
 * A platform target chosen before its Environment exists (the new-Environment draft): an inspected existing resource,
 * or a reviewed create intent with its own retry key. The draft links it once Create has made the Environment.
 */
export type PreparedPlatformTargetLink =
  | Readonly<{ kind: 'existing'; provider: DeploymentTargetLinkProviderContentV1; reviewNotice: string | null }>
  | Readonly<{ kind: 'create'; requestKey: string; providerCreate: PlatformTargetProviderCreate; reviewNotice: string | null;
      reviewRuntime?: PlatformTargetReviewRuntime & Readonly<{ machineName: string }> }>;

export function readPreparedPlatformResourceName(prepared: PreparedPlatformTargetLink | null, providerName: string): string | null {
  if (!prepared) return null;
  if (prepared.kind === 'existing') {
    return readPlatformResourceName(prepared.provider, providerName);
  }
  const name = prepared.providerCreate.resourceName;
  return text(name) ? name : null;
}

/**
 * What Setup's one press does with the prepared link, said once for its heading, press and result line: it creates a
 * resource, configures the Git build of an existing one (the Protocol `existingResource` Create), or deploys to one
 * that is ready. Resources are named by their name, never by a field label used as a noun (R3 D1, D7).
 */
export function describePreparedPlatformSetup(
  prepared: PreparedPlatformTargetLink | null,
  input: Readonly<{ platform: string; what: string; creating?: boolean }>,
): Readonly<{ kind: 'create' | 'addBuild' | 'deploy'; heading: string | null; primary: string; result: string | null }> {
  const resource = readPreparedPlatformResourceName(prepared, input.platform) ?? input.platform;
  if (prepared?.kind === 'create' && prepared.providerCreate.existingResource === true) return {
    kind: 'addBuild', heading: t('newApp.deploy.setupTitleAddBuild', { resource }),
    primary: t('newApp.deploy.addBuildAndDeploy'), result: t('newApp.deploy.resultAddBuild', { resource, what: input.what }),
  };
  if (prepared?.kind === 'create') return {
    kind: 'create', heading: null, primary: t('newApp.deploy.createAndDeploy'),
    result: t('newApp.deploy.resultCreate', { resource, platform: input.platform, what: input.what }),
  };
  // A new resource whose name is not ready yet still creates when pressed: the press keeps its name (R6 D7).
  if (!prepared && input.creating) return { kind: 'create', heading: null, primary: t('newApp.deploy.createAndDeploy'), result: null };
  return { kind: 'deploy', heading: null, primary: t('newApp.deploy.deploy'),
    result: prepared ? t('newApp.deploy.resultExisting', { resource, what: input.what }) : null };
}

/** How a prepared platform draft delivers code (Git integration or Upload), when it says; its deploy uses the same. */
export function readPreparedPlatformSourceMethod(prepared: PreparedPlatformTargetLink | null): DeploymentSourceMethodV1 | undefined {
  if (!prepared) return undefined;
  const method = prepared.kind === 'existing' ? prepared.provider.sourceMethod
    : prepared.providerCreate.sourceMethod;
  return method === 'gitIntegration' || method === 'upload' ? method : undefined;
}

/**
 * The consented saved token a prepared platform resource was checked with on the Home, when it was. The checked
 * provider content is the one owner of that fact: Link, Deploy and Setup read it here instead of carrying a copy.
 */
export function readPreparedPlatformHostedCredential(prepared: PreparedPlatformTargetLink | null): DeploymentHostedCredentialPin | null {
  const principal = prepared?.kind === 'existing' ? prepared.provider.credentialPrincipal : null;
  return principal?.kind === 'account' && principal.target.kind === 'hosted' ? principal.target.hostedCredential : null;
}

/** The connected account a prepared platform draft acts through, when it names one Account-held account. */
export function readPreparedPlatformAccount(prepared: PreparedPlatformTargetLink | null): QualifiedConnectedAccountRef | null {
  if (!prepared) return null;
  const principal = prepared.kind === 'existing' ? prepared.provider.credentialPrincipal : prepared.providerCreate.credentialPrincipal;
  const target = 'target' in principal ? principal.target : null;
  return target && target.kind === 'account' ? target.account : null;
}

/**
 * The platform's own Review notice (`preparedNative.reviewNotice`), from its inspect reply: an inspected resource, or
 * a draft before Create, which asks for the consequences without naming a resource.
 */
export function readPlatformReviewNotice(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('preparedNative' in value)) return null;
  const prepared = value.preparedNative;
  return typeof prepared === 'object' && prepared !== null && 'reviewNotice' in prepared
    && typeof prepared.reviewNotice === 'string' ? prepared.reviewNotice : null;
}

/** The declaration owns Git creation semantics; the draft supplies the user-reviewed operands. */
export function readPlatformGitCreateReview(target: DeploymentPlatformTarget, draft: PlatformTargetProviderCreate): string | null {
  const { resourceName, repository, productionBranch, sourceMethod } = draft;
  const review = readDeploymentTargetGitCreateReviewV1(target.gitSource, {
    ...(text(resourceName) ? { resourceName } : {}),
    ...(record(repository) && text(repository.repository) ? { repository: repository.repository } : {}),
    ...(text(productionBranch) ? { productionBranch } : {}),
    ...(sourceMethod === 'upload' || sourceMethod === 'gitIntegration' ? { sourceMethod } : {}),
  });
  if (!review) return null;
  const { pushesDeployProduction, ...operands } = review;
  return pushesDeployProduction
    ? t('projects.deployments.platformLink.gitCreateProductionPush', operands)
    : t('projects.deployments.platformLink.gitCreateFollowsBranch', { ...operands, platform: target.title });
}

type PlatformTargetReviewRuntime = Readonly<{
  name: string;
  version: string;
  pin: string;
  tool: string;
  toolVersion: string;
}>;

/** Preserve the provider's exact runtime pin for technical review. */
export function readPlatformReviewRuntime(value: unknown): PlatformTargetReviewRuntime | null {
  const runtime = record(value) && record(value.preparedNative) ? value.preparedNative.buildRuntime : null;
  if (!record(runtime)) return null;
  const { name, version, pin, tool, toolVersion } = runtime;
  if (!text(name) || !text(version) || !text(pin) || !text(tool) || !text(toolVersion)) return null;
  return { name, version, pin, tool, toolVersion };
}

/**
 * A reviewed platform draft's provider part: what a create intent asks the platform to make. Named as the record plus
 * its principal, since Omit over the draft's string index would erase the declared principal.
 */
export type PlatformTargetProviderCreate = Record<string, unknown> & Pick<ReturnType<typeof buildPlatformTargetDraft>, 'credentialPrincipal'>;
export function readProviderCreate(draft: ReturnType<typeof buildPlatformTargetDraft>): PlatformTargetProviderCreate {
  const { v: _v, serverId: _serverId, environmentId: _environmentId, expectedRevision: _revision, ...providerCreate } = draft;
  return providerCreate;
}

/**
 * The link Action's create intent: the platform makes the resource and links it to this Environment in one Action
 * (the editor's Create new, and the draft's Create once its Environment exists). Null when the intent is not admitted.
 */
export async function buildPlatformTargetCreateLinkInput(
  input: Readonly<{
    serverId: string;
    target: Pick<DeploymentPlatformTarget, 'targetId' | 'pluginId' | 'targetKind'>;
    environment: Readonly<{ id: string; revision: number }>;
    requestKey: string;
    providerCreate: PlatformTargetProviderCreate;
  }>,
): Promise<DeploymentTargetLinkCreateIntentInputV1 | null> {
  const { DeploymentTargetLinkCreateIntentInputV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
  const parsed = DeploymentTargetLinkCreateIntentInputV1Schema.safeParse({
    serverId: input.serverId, environmentId: input.environment.id, expectedRevision: input.environment.revision,
    requestKey: input.requestKey, targetId: input.target.targetId, role: 'runtime', targetKind: input.target.targetKind,
    machines: [], source: { kind: 'plugin', contribution: { pluginId: input.target.pluginId, localId: input.target.targetId } },
    providerCreate: input.providerCreate,
  });
  return parsed.success ? parsed.data : null;
}

export function platformTargetAssociation(target: Pick<DeploymentPlatformTarget, 'pluginId' | 'targetId' | 'targetKind'>) {
  return {
    targetKind: target.targetKind,
    source: { kind: 'plugin' as const, contribution: { pluginId: target.pluginId, localId: target.targetId } },
  };
}

/**
 * Link spends exactly the checked provider content. A resource checked on the Home (a hosted credential principal)
 * links as that disclosed plain content, which the Home stores for its machine-free Environment; any other is authored
 * by its Machine's host Action.
 */
export function buildPlatformTargetLinkInput(
  input: Readonly<{
    target: Pick<DeploymentPlatformTarget, 'targetId' | 'pluginId' | 'targetKind'>;
    environment: Readonly<{ id: string; revision: number }>;
    provider: DeploymentTargetLinkProviderContentV1;
    title?: string;
    role?: 'runtime' | 'data';
  }>,
) {
  const role = input.role ?? 'runtime';
  const hosted = readPreparedPlatformHostedCredential({ kind: 'existing', provider: input.provider, reviewNotice: null }) !== null;
  const link = {
    environmentId: input.environment.id,
    expectedRevision: input.environment.revision,
    ...(input.title ? { title: input.title } : {}),
    targetId: input.target.targetId,
    ...platformTargetAssociation(input.target),
    machines: [],
  };
  // The Home keeps a hosted runtime only; a data resource is always linked by its Machine's host.
  return hosted && role === 'runtime'
    ? { ...link, role, hostedProvider: { t: 'plain' as const, v: input.provider } }
    : { ...link, role, provider: input.provider };
}

export type PlatformInspectOutcome =
  | Exclude<DeploymentTargetCheckResultV1, { kind: 'alreadyLinked' }>
  | Extract<DeploymentActionOutcome, { kind: 'refused' }>;

export function readPlatformInspectOutcome(
  result: Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false; code: string }>,
): PlatformInspectOutcome {
  if (!result.ok) return readDeploymentRefusal(result.code);
  const inspection = readDeploymentTargetInspectionV1(result.value);
  return 'kind' in inspection ? inspection : readDeploymentRefusal(inspection.errorCode);
}

/**
 * The provider's choices a person can make now: each one is drawn once every required choice above it is made,
 * because its options are read from those answers. An optional choice never holds back the ones after it.
 */
export function disclosePlatformFields(
  fields: readonly EffectiveActionInputField[],
  values: Readonly<Record<string, unknown>>,
): readonly EffectiveActionInputField[] {
  const disclosed: EffectiveActionInputField[] = [];
  for (const field of fields) {
    if (!field.visible) continue;
    disclosed.push(field);
    if (field.required && readHappierActionInputPath(values as Record<string, unknown>, field.path) === undefined) break;
  }
  return disclosed.length === fields.length ? fields : disclosed;
}

/**
 * The place's own rows that wait on a choice above them (ORCH-TOP R6 D6): before an account is chosen, every row read
 * through it; after, the rows a required choice above holds back. They keep their place, closed, and say what to choose
 * first, so the card is never empty and never grows as the person answers. The connection's own scope (a Vercel team
 * read from the account) is answered or read for the person, so nothing waits on it by name; More settings never waits.
 */
export function readWaitingPlatformFields(
  effective: readonly EffectiveActionInputField[],
  disclosed: readonly EffectiveActionInputField[],
  values: Readonly<Record<string, unknown>>,
  accountChosen: boolean,
  /** The place's own resource (Vercel's Project): only a choice above it can be the connection's scope. */
  resourcePath?: string,
): Readonly<{ fields: readonly EffectiveActionInputField[]; waitsOn: 'account' | EffectiveActionInputField }> | null {
  const resourceIndex = resourcePath === undefined ? -1 : effective.findIndex((field) => field.path === resourcePath);
  const isScope = (field: EffectiveActionInputField) => isPlatformConnectionScopeField(field)
    && (resourceIndex < 0 || effective.indexOf(field) < resourceIndex);
  const primary = effective.filter((field) => field.visible && field.visibleWhenContextSlot !== 'moreSettings' && !isScope(field));
  if (!accountChosen) return primary.length > 0 ? { fields: primary, waitsOn: 'account' } : null;
  const parent = disclosed.at(-1);
  if (!parent || !parent.required || isScope(parent)
    || readHappierActionInputPath(values as Record<string, unknown>, parent.path) !== undefined) return null;
  const fields = primary.filter((field) => !disclosed.includes(field));
  return fields.length > 0 ? { fields, waitsOn: parent } : null;
}

type PlatformFieldChoices = Readonly<Pick<InputFieldOptionsState, 'status' | 'errorCode' | 'diagnostic' | 'nextCursor'> & {
  options: readonly unknown[];
}>;

export function isPlatformConnectionScopeField(field: EffectiveActionInputField): boolean {
  return field.required && field.widget === 'select' && !field.allowCustomValue && !field.options?.length
    && field.optionsDraftDependencies !== undefined && field.optionsDraftDependencies.length === 0;
}

/**
 * The disclosed choices the sheet draws, and the one failed read it says once. A failed read stops the list: the
 * choices after it are read from its answer, and repeating the same failure under each row says one cause six
 * times. An optional choice the target has nothing for (a Worker's Pages project) is left out; a required or
 * answered one, one still loading or one being paged through always stays.
 */
export function drawPlatformFields<Field extends EffectiveActionInputField>(
  fields: readonly Field[],
  values: Readonly<Record<string, unknown>>,
  choicesOf: (field: Field) => PlatformFieldChoices,
  paged: (field: Field) => boolean,
  hasChoiceAction: (field: Field) => boolean = () => false,
  autoSelectedPath?: string,
): Readonly<{ fields: readonly Field[]; failure: Readonly<{ code: string; field: Field; diagnostic?: InputFieldOptionsState['diagnostic'] }> | null; canCheck: boolean }> {
  const drawn: Field[] = [];
  // Check reads the provider for the chosen project: a failed choices read or no choice at all can only fail again.
  const answered = fields.length === 0
    || fields.some((field) => readHappierActionInputPath(values as Record<string, unknown>, field.path) !== undefined);
  for (const field of fields) {
    const choices = choicesOf(field);
    if (choices.status === 'failed') return { fields: drawn, failure: {
      code: choices.errorCode ?? 'unknown_error', field, ...(choices.diagnostic ? { diagnostic: choices.diagnostic } : {}),
    }, canCheck: false };
    if (hasChoiceAction(field)) {
      drawn.push(field);
      continue;
    }
    const value = readHappierActionInputPath(values as Record<string, unknown>, field.path);
    // The account behind the connection: a required provider choice read from the connection alone (no draft input it
    // depends on, no declared options). With one option it is answered for the person and draws no row (below), so
    // while it is read it draws none either: a loading row would stand beside the connection's own account field and
    // then vanish (WIZARD-OWNER-FIX-1201 #9). Read with several options it is a real choice and draws.
    const connectionScope = isPlatformConnectionScopeField(field);
    if (connectionScope && ((choices.status === 'loading' && !paged(field))
      || (autoSelectedPath === field.path && choices.options.length === 1))) continue;
    if (field.required && !field.allowCustomValue && (field.widget === 'select' || field.widget === 'multiselect')
      && value === undefined && choices.status === 'ready' && choices.options.length === 0
      && choices.nextCursor === undefined && !paged(field)) {
      // A selected scope can have no children yet. Keep the field's existing empty state.
      if (answered) {
        drawn.push(field);
        return { fields: drawn, failure: null, canCheck: false };
      }
      return { fields: drawn, failure: { code: 'provider_options_empty', field }, canCheck: false };
    }
    // An answered choice that offers nothing else is not a row: it would repeat the value beside it (the sole
    // Cloudflare account under its connection, the Worker under its name) (PAGE-ACCEPT-176 R8-D4, R10-D6).
    // Only a provider-resolved choice: a declared static option (Vercel's Production) is part of the form's shape.
    const answeredSole = value !== undefined && !field.options?.length && !field.allowCustomValue
      && field.widget === 'select' && choices.status === 'ready'
      && choices.nextCursor === undefined && !paged(field) && choices.options.length === 1
      && JSON.stringify((choices.options[0] as Readonly<{ value?: unknown }>).value) === JSON.stringify(value);
    if (answeredSole) continue;
    if (field.required || value !== undefined
      || choices.status !== 'ready' || choices.options.length > 0 || paged(field)) drawn.push(field);
  }
  return { fields: drawn, failure: null, canCheck: answered };
}

/** A changed choice clears the ones after it: they were read for the old answer. `changedIndex` is -1 when nothing changed. */
export function applyPlatformFieldPatch(
  fields: readonly EffectiveActionInputField[],
  values: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
): Readonly<{ values: Record<string, unknown>; changedIndex: number }> {
  const merged: Record<string, unknown> = { ...values, ...next };
  const changedIndex = fields.findIndex(
    (field) => readHappierActionInputPath(merged, field.path) !== readHappierActionInputPath(values as Record<string, unknown>, field.path),
  );
  if (changedIndex === -1) return { values: merged, changedIndex };
  let kept: Record<string, unknown> = {};
  for (const field of fields.slice(0, changedIndex + 1)) {
    const value = readHappierActionInputPath(merged, field.path);
    if (value !== undefined) kept = { ...kept, ...patchHappierActionInputPath(kept, field.path, value) };
  }
  return { values: seedInputByFieldHints({ inputHints: { fields: [...fields.slice(changedIndex + 1)] } }, kept), changedIndex };
}
