import { ACTION_INVOKE_ACTION_ID_V1 } from './actionIds.js';
import type { ActionDefinitionSummaryV1 } from './actionDefinitionV1.js';
import { isBuiltInReadOnlyProfileActionId } from './actionReadOnlyProfileIds.generated.js';
import type { ApprovalProfileV1 } from './approvalProfiles.js';
import { readLoadedActionSpecLookup } from './lazyActionSpecValue.js';
import { requiresPresentUserExecutionAuthorityForActionInputV1 } from './presentUserApprovalAuthority.js';
import type { ActionSpec } from './specs/definition.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';

export type ReadOnlyActionDefinitionV1 = Pick<ActionDefinitionSummaryV1, 'id'>
  & Partial<Pick<ActionDefinitionSummaryV1, 'safety' | 'sideEffectClass' | 'returnsContent'>>;

export function isReadOnlyProfileActionDefinitionV1(definition: ReadOnlyActionDefinitionV1, builtIn: boolean): boolean {
  return definition.safety === 'safe'
    && (definition.sideEffectClass === 'none' || definition.sideEffectClass === 'read')
    && (definition.returnsContent === 'none' || (builtIn && definition.returnsContent === undefined));
}

export function isBuiltInReadOnlyProfileActionDefinitionV1(
  spec: Pick<ActionSpec, 'id' | 'safety' | 'sideEffectClass' | 'returnsContent' | 'requiredAuthority'>,
): boolean {
  return isReadOnlyProfileActionDefinitionV1(spec, true) && !requiresPresentUserExecutionAuthorityForActionInputV1(spec);
}

export type ApprovalProfileActionDefaultV1 = Readonly<Pick<ApprovalProfileV1, 'actions' | 'unlistedDefault'> & {
  readOnly?: true;
}>;

export function isActionAllowedByProfileDefaultV1(profile: ApprovalProfileActionDefaultV1, id: string,
  contributedDefinition?: ReadOnlyActionDefinitionV1 | null): boolean {
  // The receiving host applies the lookup to the qualified Action.
  if (id === ACTION_INVOKE_ACTION_ID_V1) return true;
  const row = profile.actions && Object.hasOwn(profile.actions, id) ? profile.actions[id] : undefined;
  if (row !== undefined) return row.enabled !== false;
  if (profile.unlistedDefault !== 'off') return true;
  if (!profile.readOnly) return false;
  if (contributedDefinition?.id === id && parseQualifiedPluginActionId(id) !== null) {
    return isReadOnlyProfileActionDefinitionV1(contributedDefinition, false);
  }
  const findSpec = readLoadedActionSpecLookup();
  if (!findSpec) return isBuiltInReadOnlyProfileActionId(id);
  const spec = findSpec(id);
  return spec !== undefined && isBuiltInReadOnlyProfileActionDefinitionV1(spec);
}
