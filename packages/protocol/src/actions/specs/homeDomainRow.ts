import type { z } from '../../zodRuntimePolicy.js';
import type { ActionServerTransport } from './definition.js';
import { HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_ID_SET_V1 } from '../../home/governance/actionIdsV1.js';

import type { ActionInputFieldHint, PreNormalizedActionSpec } from '../actionSpecs.js';

type ApprovalReferenceForField = NonNullable<NonNullable<PreNormalizedActionSpec['approvalPresentation']>['referenceForField']>;

export function homeAccountApprovalReferenceForField(accountPath: string): ApprovalReferenceForField {
  return (path, value) => path === accountPath && typeof value === 'string' && value.trim()
    ? { kind: 'homeAccount', id: value.trim() }
    : undefined;
}

export function homeDomainApprovalField(
  path: string,
  title: string,
  options: Partial<Pick<ActionInputFieldHint, 'widget' | 'required' | 'listSeparator' | 'options' | 'visibleWhen'>> = {},
): ActionInputFieldHint {
  return { path, title, widget: options.widget ?? 'text', ...options };
}

/**
 * The one row shape for the Home family.
 *
 * Each row is the single declaration of its intent: the path it travels, the
 * strict input it accepts and the strict result it returns. Hosts derive their
 * lookup from the registered rows rather than from a parallel table, so a path
 * or codec can never disagree with the catalog.
 *
 * This base row leaves `mcp` off. External MCP exposure needs its own
 * supported authority and approval contract; the in-session Agent surface is the
 * exposure the Home family is actually admitted on today, and adding a tool name
 * would enable the external bridge before that contract exists. Explicit
 * organization-resource rows override this default through their consumed
 * Home transport and the canonical Action authority/approval policy.
 */
type HomeDomainActionRowInput<
  TActionId extends PreNormalizedActionSpec['id'],
  TInputSchema extends z.ZodMiniType,
  TOutputSchema extends z.ZodMiniType,
> = Readonly<{
  id: TActionId;
  approval: PreNormalizedActionSpec['approval'];
  approvalPolicy?: PreNormalizedActionSpec['approvalPolicy'];
  safetyForInput?: PreNormalizedActionSpec['safetyForInput'];
  permissionChangingForInput?: PreNormalizedActionSpec['permissionChangingForInput'];
  approvalPresentation?: PreNormalizedActionSpec['approvalPresentation'];
  title: string;
  titleKey?: PreNormalizedActionSpec['titleKey'];
  confirmVerb?: PreNormalizedActionSpec['confirmVerb'];
  irreversible?: PreNormalizedActionSpec['irreversible'];
  description: string;
  safety: 'safe' | 'danger';
  sideEffectClass: 'read' | 'write' | 'external' | 'danger';
  changesAccount?: PreNormalizedActionSpec['changesAccount'];
  returnsContent?: PreNormalizedActionSpec['returnsContent'];
  cliPath?: readonly string[];
  cliUsesActiveHome?: true;
  inputSchema: TInputSchema;
  /** Sealed effect grammar when the Action input describes authored plaintext. */
  wireInputSchema?: z.ZodMiniType;
  outputSchema: TOutputSchema;
  outputFailures?: PreNormalizedActionSpec['outputFailures'];
  sessionAllowedOutcome?: PreNormalizedActionSpec['sessionAllowedOutcome'];
  /**
   * The REST verb this row travels on. POST is the default because the Home
   * families are intent-shaped; the directory family is resource-shaped and
   * declares its own verb per row.
   */
  method?: ActionServerTransport['method'];
  preservePathFieldsInBody?: true;
  path: string;
  /**
   * The generated-SDK method path, when the derived one would nest under a
   * sibling Action. An id that is the exact prefix of another id — `…remove`
   * beside `…remove.preview` — cannot be both a callable method and a
   * namespace, so the shorter one takes an explicit verb leaf. This changes the
   * generated SDK shape only: the Action id, its route and its authorization
   * are untouched.
   */
  sdkMethod?: string;
  /**
   * Whether an autonomous Agent may invoke the Action directly. Human UI/CLI,
   * public API and trusted-plugin exposure remain independently derived.
   */
  agent?: boolean;
  mcp?: boolean;
  api?: false;
  /** null keeps the MCP Action surface available by Action ID without a named tool. */
  mcpToolName?: string | null;
  voiceClientToolName?: string;
  inputHints?: PreNormalizedActionSpec['inputHints'];
  projectObservationInput?: PreNormalizedActionSpec['projectObservationInput'];
  projectObservationOutput?: PreNormalizedActionSpec['projectObservationOutput'];
  approvalInputCustody?: PreNormalizedActionSpec['approvalInputCustody'];
  approvalResultCustody?: PreNormalizedActionSpec['approvalResultCustody'];
  accountAuthorityRetirementStatuses?: PreNormalizedActionSpec['accountAuthorityRetirementStatuses'];
}>;

export type HomeDomainActionRow<
  TActionId extends PreNormalizedActionSpec['id'],
  TInputSchema extends z.ZodMiniType,
  TOutputSchema extends z.ZodMiniType,
  TRequiredAuthority extends NonNullable<PreNormalizedActionSpec['requiredAuthority']> = 'account_automation',
> = Omit<PreNormalizedActionSpec, 'id' | 'inputSchema' | 'outputSchema' | 'requiredAuthority' | 'executionPlacement'> & Readonly<{
  id: TActionId;
  inputSchema: TInputSchema;
  outputSchema: TOutputSchema;
  requiredAuthority: TRequiredAuthority;
  executionPlacement: 'account';
}>;

// Preserve an explicit API exclusion for the public Action ID type as well as the runtime catalog.
export function homeDomainActionRow<
  const TActionId extends PreNormalizedActionSpec['id'],
  const TInputSchema extends z.ZodMiniType,
  const TOutputSchema extends z.ZodMiniType,
>(spec: HomeDomainActionRowInput<TActionId, TInputSchema, TOutputSchema> & Readonly<{ api: false }>):
  HomeDomainActionRow<TActionId, TInputSchema, TOutputSchema> & Readonly<{ surfaces: Readonly<{ api: false }> }>;
export function homeDomainActionRow<
  const TActionId extends PreNormalizedActionSpec['id'],
  const TInputSchema extends z.ZodMiniType,
  const TOutputSchema extends z.ZodMiniType,
>(spec: HomeDomainActionRowInput<TActionId, TInputSchema, TOutputSchema>): HomeDomainActionRow<TActionId, TInputSchema, TOutputSchema>;
export function homeDomainActionRow<
  const TActionId extends PreNormalizedActionSpec['id'],
  const TInputSchema extends z.ZodMiniType,
  const TOutputSchema extends z.ZodMiniType,
>(spec: HomeDomainActionRowInput<TActionId, TInputSchema, TOutputSchema>): HomeDomainActionRow<
  TActionId,
  TInputSchema,
  TOutputSchema,
  'account_automation'
> {
  const isExternalMcpRead = spec.safety === 'safe' && spec.sideEffectClass === 'read'
    && HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_ID_SET_V1.has(spec.id);
  const mcpToolName = spec.mcp === false || spec.mcpToolName === null ? undefined
    : spec.mcpToolName ?? (spec.mcp === true || isExternalMcpRead ? spec.id.replaceAll('.', '_') : undefined);
  // Authored fields describe the domain's safe approval reading. Schema
  // completion is input grammar, not a demand to disclose bearers, versions,
  // pagination or retry keys in that reading.
  const review = spec.approvalPresentation;
  const authoredHints = spec.inputHints;
  const approvalPresentation = authoredHints?.fields.length && !review?.inputHints && !review?.inputSchema && !review?.projectInput
    ? {
      summary: () => null,
      ...review,
      inputHints: { ...authoredHints, fields: authoredHints.fields.filter(field => field.widget !== 'secret') },
    }
    : review;
  return {
    id: spec.id, approval: spec.approval,
    ...(spec.approvalPolicy ? { approvalPolicy: spec.approvalPolicy } : {}),
    ...(spec.safetyForInput ? { safetyForInput: spec.safetyForInput } : {}),
    ...(spec.permissionChangingForInput ? { permissionChangingForInput: spec.permissionChangingForInput } : {}),
    ...(approvalPresentation ? { approvalPresentation } : {}),
    title: spec.title,
    ...(spec.titleKey === undefined ? {} : { titleKey: spec.titleKey }),
    ...(spec.confirmVerb === undefined ? {} : { confirmVerb: spec.confirmVerb }),
    ...(spec.irreversible === undefined ? {} : { irreversible: spec.irreversible }),
    description: spec.description,
    safety: spec.safety,
    // The Home transaction rechecks the actual principal's capabilities; this
    // floor only says the operation is Account-scoped automation, never that a
    // holder of an Account bearer may perform it.
    requiredAuthority: 'account_automation',
    executionPlacement: 'account',
    ...(spec.cliPath ? { cli: {
      commands: [{ path: [...spec.cliPath], visibility: 'canonical' }],
      acceptsServerId: true,
      ...(spec.cliUsesActiveHome ? {} : { requiresServerId: true as const }),
    } } : {}),
    ...(spec.sdkMethod || spec.voiceClientToolName || mcpToolName ? { bindings: {
      ...(spec.sdkMethod ? { sdkMethod: spec.sdkMethod } : {}),
      ...(spec.voiceClientToolName ? { voiceClientToolName: spec.voiceClientToolName } : {}),
      ...(mcpToolName ? { mcpToolName } : {}),
    } } : {}),
    placements: [],
    surfaces: {
      ui: true,
      voice: Boolean(spec.voiceClientToolName),
      agent: spec.agent ?? true,
      mcp: spec.mcp ?? (mcpToolName !== undefined),
      cli: spec.cliPath !== undefined,
      rpc: false,
      ...(spec.api === false ? { api: false as const } : {}),
    },
    sideEffectClass: spec.sideEffectClass,
    ...(spec.changesAccount === undefined ? {} : { changesAccount: spec.changesAccount }),
    ...(spec.returnsContent === undefined ? {} : { returnsContent: spec.returnsContent }),
    inputHints: spec.inputHints ?? { fields: [] },
    inputSchema: spec.inputSchema,
    outputSchema: spec.outputSchema,
    ...(spec.sessionAllowedOutcome === undefined ? {} : { sessionAllowedOutcome: spec.sessionAllowedOutcome }),
    ...(spec.outputFailures ? { outputFailures: spec.outputFailures } : {}),
    ...(spec.projectObservationInput ? { projectObservationInput: spec.projectObservationInput } : {}),
    ...(spec.projectObservationOutput ? { projectObservationOutput: spec.projectObservationOutput } : {}),
    ...(spec.approvalInputCustody ? { approvalInputCustody: spec.approvalInputCustody } : {}),
    ...(spec.approvalResultCustody ? { approvalResultCustody: spec.approvalResultCustody } : {}),
    ...(spec.accountAuthorityRetirementStatuses ? { accountAuthorityRetirementStatuses: spec.accountAuthorityRetirementStatuses } : {}),
    serverTransport: { method: spec.method ?? 'POST', path: spec.path,
      ...(spec.wireInputSchema ? { inputSchema: spec.wireInputSchema } : {}),
      ...(spec.preservePathFieldsInBody ? { preservePathFieldsInBody: true as const } : {}) },
  };
}
