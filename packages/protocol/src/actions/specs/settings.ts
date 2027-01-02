import { sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { lazyActionSpecArray , type ActionSpecArrayConcat } from '../lazyActionSpecValue.js';
import { isPluginWorkSettingActionAnchorV1, SETTINGS_DECLARATION_ACTION_IDS_V1, SettingsDeclarationActionInputSchemasV1, SettingsDeclarationActionOutputSchemasV1 } from '../settingsDeclarationActionFamily.js';
import { SETTINGS_GET_ACTION_ID_V1, SETTINGS_LIST_ACTION_ID_V1 } from '../settingsDeclarationActionIdsV1.js';
import { ACTION_POLICY_ACTION_IDS, ActionPolicyInputSchemas, ActionPolicyOutputSchemas } from '../actionPolicyActionFamily.js';
import { BUILT_IN_SETTINGS_DECLARATIONS_V1, BUILT_IN_SETTINGS_WRITE_APPROVAL_POLICY_V1, describeSettingsDeclarationApprovalSummaryV1, isAccountEncryptionDowngradeSettingsInvocationV1, projectSettingsDeclarationApprovalInputV1, readBuiltInSettingDeclarationV1, readBuiltInSettingsOperationApprovalPolicyV1, readBuiltInSettingsWriteSafetyV1, readBuiltInSettingsPermissionChangingV1, settingsDeclarationRequiresClientV1 } from '../settings/settingsDeclarations.js';
import type { PreNormalizedActionSpec } from './definition.js';

const policyTargetVisibleWhen = { op: 'not', predicate: { op: 'or', any: [
  { op: 'truthy', path: 'profileChange' }, { op: 'truthy', path: 'profiles' },
] } } as const;

export const ACTION_POLICY_SPECS = lazyActionSpecArray(() => Object.freeze([
  ...(ACTION_POLICY_ACTION_IDS.map((id): PreNormalizedActionSpec => ({
    id, title: id === 'actions.policy.get' ? 'Read Action policy' : id === 'actions.policy.reset' ? 'Reset Action policy' : 'Change Action policy',
    description: 'Read or change one exact Action policy preference. Default and reset restore inherited audience policy; unrelated preferences remain intact. Policy changes require human authority. With session {sessionId}, read or change that Session\'s own "allow for this Session" rows (optionally on one Machine or Environment scope); {session} alone lists them. Approval-rule changes always ask inside a Session.',
    approval: { result: 'required' }, originalExecution: { terminalRoot: 'host' },
    ...(id !== 'actions.policy.get' ? { permissionChanging: true as const, approvalPolicy: { uiConfirmation: 'direct' as const } }
      // Account policy and approval-profile reads open the requester's own Account content; Session rows do not.
      : { retrySafe: true, requesterAccountContentDemandForInput: (input: unknown) =>
        typeof input === 'object' && input !== null && !('session' in input) }),
    safety: id === 'actions.policy.get' ? 'safe' : 'danger', sideEffectClass: id === 'actions.policy.get' ? 'read' : 'write', changesAccount: id !== 'actions.policy.get',
    requiredAuthority: id === 'actions.policy.get' ? 'account_automation' : 'present_user',
    executionPlacement: 'account', placements: [],
    ...(id === 'actions.policy.get' ? { returnsContent: 'none' as const } : {}),
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: true },
    bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_'), voiceClientToolName: id.replaceAll('.', '_') },
    inputSchema: ActionPolicyInputSchemas[id], outputSchema: ActionPolicyOutputSchemas[id],
    inputHints: { description: id === 'actions.policy.get' ? 'See the current approval rule for an Action.' : undefined, fields: [
      { path: 'actionId', title: 'Action id', widget: 'text', required: true, visibleWhen: policyTargetVisibleWhen },
      { path: 'audience', title: 'Audience', widget: 'text', required: id !== 'actions.policy.set', visibleWhen: policyTargetVisibleWhen },
      ...(id === 'actions.policy.get' ? [{ path: 'profiles', title: 'Approval profiles', widget: 'boolean' as const }] : []),
      ...(id === 'actions.policy.set' ? [
        { path: 'mode', title: 'Audience policy', widget: 'text' as const },
        { path: 'change', title: 'Policy change', widget: 'json' as const },
        { path: 'profileChange', title: 'Approval profile change', widget: 'json' as const },
      ] : []),
    ] },
    cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
  })) satisfies readonly PreNormalizedActionSpec[]),
] as const));


const settingsExecutionPlacementForInput = (id: typeof SETTINGS_DECLARATION_ACTION_IDS_V1[number], input: unknown) => {
  if (id === 'settings.list') return 'account';
  if (id === 'settings.invoke') return 'client';
  if (typeof input !== 'object' || input === null || !('anchor' in input)) return 'client';
  if ('target' in input && typeof input.target === 'object' && input.target !== null
    && 'kind' in input.target && input.target.kind === 'public_profile_draft') return 'client';
  if (isPluginWorkSettingActionAnchorV1(input.anchor)) return 'account';
  const declaration = readBuiltInSettingDeclarationV1(input.anchor);
  if (!declaration?.storage || settingsDeclarationRequiresClientV1(id, declaration)) return 'client';
  // Voice Agent options belong to the answering client's selected computer.
  // The existing no-client fallback still serves headless catalog choices.
  if (id === 'settings.set' && declaration?.storage?.owner === 'voiceAgentSelectionBinding') return 'client';
  return 'account';
};

export const SETTINGS_ADMINISTRATION_ACTION_SPECS: ActionSpecArrayConcat<readonly [
  PreNormalizedActionSpec[],
]> = lazyActionSpecArray(() => Object.freeze([
  ...(SETTINGS_DECLARATION_ACTION_IDS_V1.map((id): PreNormalizedActionSpec => ({
    id, approval: { result: 'required' }, originalExecution: { terminalRoot: 'host' },
    // An Account-scoped read opens the requester's own Account settings; writes keep the Account credential.
    ...(id === 'settings.get' ? { requesterAccountContentDemandForInput: (input: unknown) =>
      settingsExecutionPlacementForInput(id, input) === 'account' && typeof input === 'object' && input !== null && 'anchor' in input
        && (isPluginWorkSettingActionAnchorV1(input.anchor)
          || readBuiltInSettingDeclarationV1(input.anchor)?.storage?.scope === 'account') } : {}),
    // Keep preference discovery and reads directly available. Writes use the
    // existing Action discovery and invocation path with the same approval.
    prompting: {
      voiceHotPath: id === SETTINGS_LIST_ACTION_ID_V1 || id === SETTINGS_GET_ACTION_ID_V1,
    },
    // Personal preferences carry their safety at the declaration; security and unknown anchors retain danger.
    ...(id === 'settings.set' || id === 'settings.reset' ? {
      approvalPolicy: BUILT_IN_SETTINGS_WRITE_APPROVAL_POLICY_V1, safetyForInput: readBuiltInSettingsWriteSafetyV1,
      permissionChangingForInput: readBuiltInSettingsPermissionChangingV1,
    } : {}),
    ...(id === 'settings.invoke' ? { permissionChangingForInput: (input: unknown) => readBuiltInSettingsPermissionChangingV1(input, 'invoke'), approvalPolicy: {
      uiConfirmation: 'direct' as const,
      requesterAppReview: isAccountEncryptionDowngradeSettingsInvocationV1,
      uiConfirmationForInput: (input: unknown) => readBuiltInSettingsOperationApprovalPolicyV1(input).uiConfirmationRequired,
    }, safetyForInput: (input: unknown): 'danger' | 'safe' => readBuiltInSettingsOperationApprovalPolicyV1(input).requiresApproval ? 'danger' : 'safe' } : {}),
    title: id === 'settings.list' ? 'List settings' : id === 'settings.get' ? 'Read a setting' : id === 'settings.reset' ? 'Reset a setting' : id === 'settings.invoke' ? 'Run a settings operation' : 'Change a setting',
    description: id === 'settings.list'
      ? 'Find a preference by its displayed title, keywords or description in the app or headlessly. Use query with the words the person used for the setting. Optionally narrow by pageId. Use the returned anchor with settings.get or settings.set and check its access and allowed values.'
      : id === 'settings.set'
        ? 'Change the requested app or Voice preference directly using an anchor returned by settings.list. For a scalar preference, send the anchor and value and omit key. Use key only when the setting owner requires one. Settings retain their existing approval. Local preferences belong to the answering client.'
        : 'Read or reset a setting, or request a settings operation through its owner. Operations retain their human interaction and credential trust requirements. Local preferences belong to the answering client.',
    safety: id === 'settings.set' || id === 'settings.reset' ? 'danger' : 'safe',
    returnsContent: 'none',
    sideEffectClass: id === 'settings.set' || id === 'settings.reset' || id === 'settings.invoke' ? 'write' : 'read', changesAccount: id === 'settings.set' || id === 'settings.reset',
    requiredAuthority: 'account_automation', executionPlacement: id === 'settings.invoke' ? 'client' : 'account', placements: [],
    executionPlacements: id === 'settings.list' ? ['account'] : id === 'settings.invoke' ? ['client'] : ['account', 'client'],
    executionPlacementForInput: (input: unknown) => settingsExecutionPlacementForInput(id, input),
    bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_'), voiceClientToolName: id.replaceAll('.', '_') },
    surfaces: { ui: true, cli: true, rpc: true, agent: true, mcp: true, voice: true },
    ...(id === SETTINGS_GET_ACTION_ID_V1 ? { surfaceBindings: { voice: {
      inputSchema: SettingsDeclarationActionInputSchemasV1[id],
      toolDescription: 'Read a setting by its discovered anchor. Local preferences belong to the answering client.',
    } } } : {}),
    inputSchema: SettingsDeclarationActionInputSchemasV1[id], outputSchema: SettingsDeclarationActionOutputSchemasV1[id],
    ...(id === 'settings.set' || id === 'settings.reset' ? {
      sessionAllowedOutcome: sessionAllowedReceipt(SettingsDeclarationActionOutputSchemasV1[id], receipt =>
        'value' in receipt || 'unset' in receipt ? 'done' : undefined),
    } : {}),
    approvalPresentation: { summary: (input, context) => describeSettingsDeclarationApprovalSummaryV1(id, input, context?.readSettingDeclaration, context),
      projectInput: (input, context) => projectSettingsDeclarationApprovalInputV1(id, input, context?.readSettingDeclaration, context),
      // The conversion review explains the result; its operands stay in Technical details.
      ...(id === 'settings.invoke' ? { technicalInputPaths: ['input.kind', 'input.toMode'].map(path =>
        ({ path, when: { path: 'input.kind', equals: 'account_encryption_mode_convert' } })) } : {}) },
    inputHints: {
      description: {
        'settings.list': 'Find app and Voice preferences by title, description or keyword.',
        'settings.get': 'Read the current value of the chosen setting.',
        'settings.set': 'Change the chosen app or Voice preference.',
        'settings.reset': 'Restore the inherited or default value for the chosen preference.',
        'settings.invoke': 'Run the chosen settings operation. The operation keeps its usual interaction and approval requirements.',
      }[id],
      fields: id === 'settings.list'
      ? [{ path: 'pageId', title: 'Settings page', widget: 'text',
        description: 'Optional exact page id from settings discovery, not a display name. Omit to list all settings and discover their page ids, displayed titles, anchors and allowed values. Built-in page ids: '
          + [...new Set(BUILT_IN_SETTINGS_DECLARATIONS_V1.map(setting => setting.pageId))].join(', '),
      }, { path: 'query', title: 'Search settings', widget: 'text',
        description: 'Search settings by displayed title, keywords or description. Use the words the person used.' },
      { path: 'maxBytes', title: 'Result byte budget', widget: 'number',
        description: 'Optional UTF-8 JSON result budget supplied by the delivery caller. Full declarations are paged, never truncated. Omit for the complete catalog.' },
      { path: 'cursor', title: 'Discovery continuation', widget: 'number',
        description: 'Continue with nextCursor from the previous result, keeping the same pageId, query and byte budget. total counts all matching declarations; absent nextCursor means discovery is complete.' }]
      : [
        { path: 'anchor', title: 'Setting', widget: 'text', required: true },
        { path: 'target', title: 'Settings target', widget: 'json',
          description: 'Optional qualified target. For the mounted Public profile draft background or Look (planet, picture and atmosphere), use {kind:"public_profile_draft",serverId} with an appearance anchor from settings.list. This requires the answering client\'s captured draft and does not Publish or Apply. This target covers only atmosphere settings, not bio, links, period or field consent.' },
        ...(id === 'settings.set' ? [{ path: 'value', title: 'New value', widget: 'json' as const, required: true,
          description: 'Use the setting owner’s accepted value. For voiceConversations.agent, use the exact backendTargetKey from agents.backends.list (for example "agent:happier.agent.opencode/opencode"). A legacy agentId is accepted only when it identifies one enabled catalog entry.' }] : []),
        ...(id === 'settings.invoke' ? [{ path: 'input', title: 'Operation input', widget: 'json' as const, description: 'The declared settings operation’s structured intent.' }] : []),
      ] },
    cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
  })) satisfies readonly PreNormalizedActionSpec[]),
] as const));
