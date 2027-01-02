import { ACCOUNT_SETTING_DEFINITIONS, accountSettingsParse, type AccountSettingKey } from '../../account/settings/accountSettings.js';
import { SettingsDeclarationActionInputSchemasV1, SettingsDeclarationValueV1Schema, type SettingsDeclarationActionIdV1, type SettingsDeclarationOperationInputV1, type SettingsDeclarationTargetKindV1 } from '../settingsDeclarationActionFamily.js';
import {
  executeLeveledHomeSetting, executeLeveledProjectSetting,
  type LeveledSettingActionParams, type LeveledSettingRevision, type LeveledSettingTarget,
} from './leveledSettingsDeclarationAction.js';
import { executeLeveledTeamSettingDeclaration } from './leveledTeamSettingsDeclarationAction.js';
import { BUILT_IN_SETTINGS_METADATA_V1 } from './builtInSettingsMetadata.js';
import type { z } from '../../zodRuntimePolicy.js';
import type { TeamSettingBindingV1 } from './settingsOwnerActions.js';
import { readPortableAccountSettingBindingV1 } from './accountSettingBindings.js';
import { applyAtmosphereLayoutDefault, type HomeAtmosphere } from '../../account/settings/homeAtmosphere.js';
import { readCollectionSpaceDeletionApprovalV1 } from './collectionSpaceApproval.js';
import { phrase } from '../specs/approvalPhrase.js';
import type { ApprovalPresentationContext } from '../specs/definition.js';
import { getFeatureAliases, isFeatureId } from '../../features/catalog.js';
import type { SettingNumberDisplayV1 } from './settingNumberDisplay.js';
import { lazyActionSpecArray, memoizeActionSpecValue } from '../lazyActionSpecValue.js';
import { parseQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { readAppDestinationKeyboardCommandId, readCatalogActionKeyboardCommandMetadata, readSavedWorkflowKeyboardCommandId } from './keyboardCommandMetadata.js';

export * from './leveledSettingsDeclarationAction.js';
export { readLeveledSettingDeclarationV1 } from '../settingsDeclarationGetInputV1.js';

export function executeLeveledSettingAtTarget(params: LeveledSettingActionParams & Readonly<{
  target: LeveledSettingTarget;
  expectedRevision?: LeveledSettingRevision;
}>) {
  const { target } = params;
  if (target.kind === 'project') return executeLeveledProjectSetting({ ...params, target });
  const expectedRevision = typeof params.expectedRevision === 'number' ? params.expectedRevision : undefined;
  if (target.kind === 'home') return executeLeveledHomeSetting({ ...params, expectedRevision });
  return executeLeveledTeamSettingDeclaration({ ...params, target, expectedRevision });
}

export type PortableSettingStorageV1 = Readonly<{
  scope: 'account' | 'local' | 'home' | 'team' | 'project';
  kind?: string;
  key?: string;
  field?: string;
  path?: readonly string[];
  access: 'read_write' | 'read_only' | 'sensitive';
  allowedValues?: readonly (string | number | boolean | null)[];
  invertBoolean?: boolean;
  owner?: string;
  options?: readonly unknown[];
  mode?: string;
  /** This contributed Account setting has a portable write binding without client preparation. */
  nativeWrite?: true;
  /** Some settings require the answering client's platform or picture release catalog. */
  prerequisite?: 'ui_platform' | 'ui_picture_catalog' | 'ui_account_encryption_requirement';
}>;
export type PortableSettingDeclarationV1 = Readonly<{
  anchor: string;
  pageId: string;
  sectionId: string;
  titleKey: string;
  title: string;
  /** Display-only units; mutation operands retain their declared storage representation. */
  numberDisplay?: SettingNumberDisplayV1;
  descriptionKey?: string;
  description?: string;
  keywordKeys?: readonly string[];
  labelVariants?: Readonly<Record<string, Readonly<{ titleKey: string; title: string; descriptionKey?: string; description?: string; keywordKeys?: readonly string[] }>>>;
  sectionTitleKey?: string;
  featureId?: string;
  storage?: PortableSettingStorageV1;
  targetKinds: readonly SettingsDeclarationTargetKindV1[];
  sensitive: boolean;
  /** Explicit permission-policy meaning, independent of sensitive content and safety. */
  permissionChanging?: true;
  /** Host-authored safety for reversible personal preferences; omission retains danger. */
  agentSafety?: 'safe' | 'danger';
  operation?: Readonly<{ kind: 'interaction' | 'invoke'; requiresHumanInteraction: boolean; requiresApproval?: boolean; uiConfirmation?: 'direct' | 'policy'; owner?: string; options?: readonly string[];
    /** The operation inputs that change permission policy; the operation's other inputs do not. */
    permissionChangingInputKinds?: readonly SettingsDeclarationOperationInputV1['kind'][] }>;
}>;

const builtInSettingsDeclarations: readonly PortableSettingDeclarationV1[] = lazyActionSpecArray(() => BUILT_IN_SETTINGS_METADATA_V1);
/** Portable discovery excludes the mounted editor's private, null-only binding. */
export const BUILT_IN_SETTINGS_DECLARATIONS_V1: readonly PortableSettingDeclarationV1[] = lazyActionSpecArray(() => builtInSettingsDeclarations.filter(
  declaration => declaration.storage?.owner !== 'voiceSettingsEditBinding',
));
// Approval and host-intent admission still resolve the canonical private declaration.
const readDeclarationsByAnchor = memoizeActionSpecValue(() => {
  const declarationsByAnchor = new Map(builtInSettingsDeclarations.map(declaration => [declaration.anchor, declaration]));
  for (const declaration of builtInSettingsDeclarations) {
    const featureId = declaration.storage?.owner === 'featureToggle' ? declaration.storage.options?.[0] : undefined;
    if (!isFeatureId(featureId) || declaration.anchor !== `features.${featureId}`) continue;
    for (const alias of getFeatureAliases(featureId)) declarationsByAnchor.set(`features.${alias}`, declaration);
  }
  return declarationsByAnchor;
});
export function readBuiltInSettingDeclarationV1(anchor: unknown): PortableSettingDeclarationV1 | null {
  if (typeof anchor !== 'string') return null;
  const declaration = readDeclarationsByAnchor().get(anchor);
  if (declaration) return declaration;
  if (!anchor.startsWith('keyboard.')) return null;
  const prefix = 'keyboard.action:';
  const commandId = anchor.slice('keyboard.'.length);
  const savedWorkflowId = readSavedWorkflowKeyboardCommandId(commandId);
  const appDestinationId = readAppDestinationKeyboardCommandId(commandId);
  const catalogAction = readCatalogActionKeyboardCommandMetadata(commandId);
  if (!catalogAction && savedWorkflowId === null && appDestinationId === null && (!anchor.startsWith(prefix) || !parseQualifiedPluginActionId(anchor.slice(prefix.length)))) return null;
  // Shortcuts are personal preferences. Execution stays with their existing Action and Workflow owners.
  return { anchor, pageId: 'keyboard', sectionId: 'keyboard.commands.general',
    titleKey: 'settingsKeyboard.groupApp', title: catalogAction?.title ?? savedWorkflowId ?? appDestinationId ?? anchor.slice(prefix.length), sectionTitleKey: 'settingsKeyboard.groupApp',
    storage: { scope: 'account', kind: 'owner', access: 'read_write', owner: 'commandStorage', options: [commandId] },
    targetKinds: [], sensitive: false };
}

/** Use the same App requirement for Action placement and the native Settings fallback. */
export function settingsDeclarationRequiresClientV1(
  actionId: Exclude<SettingsDeclarationActionIdV1, 'settings.list' | 'settings.invoke'>,
  { storage, contribution }: Readonly<{ storage?: PortableSettingStorageV1; contribution?: unknown }>,
): boolean {
  return storage?.scope === 'local' || storage?.scope === 'project'
    || storage?.prerequisite !== undefined
    || Boolean(contribution && actionId !== 'settings.get' && !storage?.nativeWrite);
}

/** Keyed owners dispatch separately. An exact scalar Voice anchor already selects the written field. */
export function acceptsSettingsFallbackKeyV1(
  actionId: SettingsDeclarationActionIdV1,
  declaration: PortableSettingDeclarationV1 | null,
): boolean {
  if (actionId === 'settings.reset') return Boolean(readPortableAccountSettingBindingV1(declaration ?? {})?.reset);
  const storage = declaration?.storage;
  return actionId === 'settings.set' && storage?.owner === 'voiceSettingBinding'
    && storage.access === 'read_write' && storage.allowedValues !== undefined;
}

/** A declared Settings operation's approval facts, as authored by its (built-in or installed) declaration. */
export type SettingsDeclarationOperationV1 = Readonly<{
  kind: 'interaction' | 'invoke'; requiresApproval?: boolean; uiConfirmation?: 'direct' | 'policy';
}>;

/** One declaration-owned default for static and activation-owned Settings operations. */
export function resolveSettingsDeclarationOperationApprovalPolicyV1(operation: SettingsDeclarationOperationV1 | undefined, input?: unknown): Readonly<{ requiresApproval: boolean; uiConfirmationRequired: boolean }> {
  const collectionDeletion = readCollectionSpaceDeletionApprovalV1(input);
  if (collectionDeletion) return { requiresApproval: collectionDeletion.requiresApproval, uiConfirmationRequired: collectionDeletion.uiConfirmationRequired };
  const requiresApproval = operation?.kind !== 'invoke' || operation.requiresApproval !== false;
  return { requiresApproval, uiConfirmationRequired: requiresApproval && operation?.uiConfirmation !== 'direct' };
}

/** Unknown operations fail closed; Action inputs never declare their own confirmation policy. */
export function readBuiltInSettingsOperationApprovalPolicyV1(input: unknown): ReturnType<typeof resolveSettingsDeclarationOperationApprovalPolicyV1> {
  const anchor = input !== null && typeof input === 'object' && 'anchor' in input ? input.anchor : undefined;
  return resolveSettingsDeclarationOperationApprovalPolicyV1(readBuiltInSettingDeclarationV1(anchor)?.operation, input);
}

/** Action inputs select an existing declaration; they cannot supply their own safety. */
export function readBuiltInSettingsPermissionChangingV1(input: unknown, kind: 'write' | 'invoke' = 'write'): boolean {
  const request = readRecord(input);
  const declaration = readBuiltInSettingDeclarationV1(request?.anchor);
  if (kind === 'invoke') {
    const operationKind = readRecord(request?.input)?.kind;
    return declaration?.operation?.permissionChangingInputKinds?.some(changing => changing === operationKind) === true;
  }
  const canChange = (candidate: PortableSettingDeclarationV1) => candidate.permissionChanging === true
    && candidate.storage?.access === 'read_write';
  if (input === undefined) return builtInSettingsDeclarations.some(canChange);
  return declaration ? canChange(declaration) : false;
}

export const BUILT_IN_SETTINGS_WRITE_APPROVAL_POLICY_V1 = { uiConfirmation: 'direct' } as const;

/** The mode a settings invocation would convert the Account to; null for every other invocation. */
export function readAccountEncryptionConversionTargetV1(input: unknown): 'plain' | 'e2ee' | null {
  const parsed = SettingsDeclarationActionInputSchemasV1['settings.invoke'].safeParse(input);
  return parsed.success && readBuiltInSettingDeclarationV1(parsed.data.anchor)?.anchor === 'account.encryptionMode'
    && parsed.data.input?.kind === 'account_encryption_mode_convert' ? parsed.data.input.toMode : null;
}

export function isAccountEncryptionDowngradeSettingsInvocationV1(input: unknown): boolean {
  return readAccountEncryptionConversionTargetV1(input) === 'plain';
}

/** Both conversion directions name themselves and state their consequence here; presenters only resolve the keys. */
export function readAccountEncryptionConversionApprovalCopyV1(input: unknown) {
  const toMode = readAccountEncryptionConversionTargetV1(input);
  if (!toMode) return null;
  if (toMode === 'e2ee') {
    return {
      titleKey: 'settingsAccount.enableEncryptionConfirmTitle',
      summaryKey: 'settingsAccount.enableEncryptionConfirmSummary',
      summary: 'Your Account content will be encrypted. Your unencrypted Sessions stay readable to this Home and to the people you shared them with, including anything you add to them. Start a new Session to use end-to-end encryption. Keep your recovery key to open encrypted content on another device. If you paired any computers while encryption was off, you’ll need to pair them again. Connected-service usage history is deleted.',
    } as const;
  }
  return {
    titleKey: 'settingsAccount.turnOffEncryption',
    summaryKey: 'settingsAccount.turnOffEncryptionSummary',
    summary: 'Without end-to-end encryption, this Home can read your Account content and the items you own. That includes comments and reviews by other people that are stored as part of your items, even if those people no longer have access. People who could read older comments by others on your Documents or Designs only because they had access to the item will lose access to those comments. Your encrypted sessions stay encrypted and become read-only. Work already running in those sessions can’t continue in the App, and requests waiting there can’t be answered. You can still stop it. You can continue them in a new session. Workflow triggers for these sessions stop until you save them again. Scheduled workflows on cloud or Restricted computers and alerts Happier checks for you need saving again, too. Connected-service usage history is deleted.',
  } as const;
}

/** Action inputs select an existing declaration; they cannot supply their own safety. */
export function readBuiltInSettingsWriteSafetyV1(input: unknown): 'safe' | 'danger' {
  const anchor = input !== null && typeof input === 'object' && 'anchor' in input ? input.anchor : undefined;
  const declaration = readBuiltInSettingDeclarationV1(anchor);
  return declaration?.agentSafety === 'safe' && !declaration.sensitive
    && declaration.storage?.access === 'read_write' ? 'safe' : 'danger';
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/** A preset id such as `premiumDark` reads as "Premium dark" when the value carries no profile name. */
function humanizeThemeProfileId(id: string): string {
  const words = id.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : id;
}

function describeThemeModeValue(value: unknown, context?: ApprovalPresentationContext): string | null {
  const record = readRecord(value);
  const activation = readRecord(record?.activation);
  if (activation) {
    const profile = readRecord(activation.profile);
    const profileId = typeof activation.profileId === 'string' ? activation.profileId : null;
    const name = typeof profile?.name === 'string' && profile.name.trim() ? profile.name.trim()
      : profileId ? humanizeThemeProfileId(profileId) : 'Default';
    if (activation.profileMode === 'light') return phrase(context, 'Use “{name}” for light mode', { name });
    if (activation.profileMode === 'dark') return phrase(context, 'Use “{name}” for dark mode', { name });
    return phrase(context, 'Use “{name}” for light and dark mode', { name });
  }
  switch (typeof value === 'string' ? value : record?.themePreference) {
    case 'adaptive': return phrase(context, 'Follow the system appearance');
    case 'light': return phrase(context, 'Switch to light mode');
    case 'dark': return phrase(context, 'Switch to dark mode');
    default: return null;
  }
}

/**
 * A device-owned compound value (a theme selection carries profile ids, timestamps and schema versions)
 * reads as the choice it makes. Declarations whose value is already a short scalar need no description.
 */
export function describeSettingsDeclarationValueV1(declaration: PortableSettingDeclarationV1, value: unknown,
  context?: ApprovalPresentationContext): string | null {
  if (declaration.numberDisplay && typeof value === 'number') {
    // Intl formats decimal percentages without exposing binary multiplication artifacts.
    if (declaration.numberDisplay.unit === '%') {
      const percent = new Intl.NumberFormat('en', { style: 'percent', useGrouping: false, maximumFractionDigits: 20 });
      return `${percent.formatToParts(value).filter(part => part.type !== 'percentSign').map(part => part.value).join('').trim()} %`;
    }
    return `${value / declaration.numberDisplay.divisor} ${declaration.numberDisplay.unit}`;
  }
  // This host-private compound edit has no public replacement value to review.
  if (declaration.storage?.owner === 'voiceSettingsEditBinding' && value === null) {
    return phrase(context, 'Change “{setting}”', { setting: declaration.title });
  }
  return declaration.storage?.owner === 'themeModeStorageBinding' ? describeThemeModeValue(value, context) : null;
}

/** The review shows a described value in place of its raw members; other inputs pass through unchanged. */
export function projectSettingsDeclarationApprovalInputV1(actionId: SettingsDeclarationActionIdV1, input: unknown,
  readDeclaration: (anchor: string) => PortableSettingDeclarationV1 | null = readBuiltInSettingDeclarationV1,
  context?: ApprovalPresentationContext): unknown {
  const parsed = SettingsDeclarationActionInputSchemasV1[actionId].safeParse(input);
  if (!parsed.success || actionId !== 'settings.set' || !('anchor' in parsed.data) || !('value' in parsed.data)) return input;
  const declaration = readDeclaration(parsed.data.anchor);
  const described = declaration ? describeSettingsDeclarationValueV1(declaration, parsed.data.value, context) : null;
  return described === null ? input : { ...parsed.data, value: described };
}

/** Approval copy consumes the same declaration that names the setting on its page and in discovery. */
export function describeSettingsDeclarationApprovalSummaryV1(actionId: SettingsDeclarationActionIdV1, input: unknown,
  readDeclaration: (anchor: string) => PortableSettingDeclarationV1 | null = readBuiltInSettingDeclarationV1,
  context?: ApprovalPresentationContext): string | null {
  const parsed = SettingsDeclarationActionInputSchemasV1[actionId].safeParse(input);
  if (!parsed.success || !('anchor' in parsed.data)) return null;
  const declaration = readDeclaration(parsed.data.anchor);
  if (!declaration) return null;
  if (actionId === 'settings.invoke') {
    const authoredReview = readAccountEncryptionConversionApprovalCopyV1(parsed.data);
    if (authoredReview) return authoredReview.summary;
    const collectionDeletion = readCollectionSpaceDeletionApprovalV1(parsed.data);
    if (collectionDeletion) return collectionDeletion.summary;
  }
  const setting = declaration.title;
  let effect: string;
  if (actionId === 'settings.set' && 'value' in parsed.data) {
    const value = parsed.data.value;
    const described = describeSettingsDeclarationValueV1(declaration, value, context);
    if (described !== null) {
      effect = declaration.numberDisplay ? phrase(context, 'Change “{setting}” to {value}.', { setting, value: described })
        : phrase(context, '{displayValue}.', { displayValue: described });
    } else if (!declaration.sensitive && (value === null || typeof value !== 'object')) {
      effect = phrase(context, 'Change “{setting}” to {value}.', { setting, value: JSON.stringify(value) });
    } else {
      effect = phrase(context, 'Change “{setting}”.', { setting });
    }
  } else if (actionId === 'settings.reset') {
    effect = phrase(context, 'Reset “{setting}” to its default.', { setting });
  } else if (actionId === 'settings.invoke') {
    effect = phrase(context, 'Run “{setting}”.', { setting });
  } else {
    return null;
  }
  return declaration.description ? `${effect} ${declaration.description}` : effect;
}

/** No headless default: the current row's meaning depends on its observed UI platform. */
export function readPortablePlatformAccountSettingBindingV1(declaration: PortableSettingDeclarationV1, platform: 'web' | 'native' | null):
  Readonly<{ scope: 'account'; key: 'agentInputEnterToSend' | 'agentInputEnterToSendNative'; access: PortableSettingStorageV1['access'] }> | null {
  const storage = declaration.storage;
  if (storage?.scope !== 'account' || storage.owner !== 'composerEnterToSend' || (platform !== 'web' && platform !== 'native')) return null;
  const key = storage.options?.[platform === 'web' ? 0 : 1];
  if (key !== 'agentInputEnterToSend' && key !== 'agentInputEnterToSendNative') return null;
  return { scope: 'account', key, access: storage.access };
}

/** Host callbacks attach execution only; operation consent is authored in the same registry. */
export function readBuiltInSettingsOperationPolicyV1(owner: string, options: readonly string[]): PortableSettingDeclarationV1['operation'] | null {
  return BUILT_IN_SETTINGS_DECLARATIONS_V1.find(declaration => declaration.operation?.owner === owner
    && declaration.operation.options?.length === options.length
    && options.every((value, index) => declaration.operation?.options?.[index] === value))?.operation ?? null;
}

export function readPortableDomainSettingBindingV1(declaration: PortableSettingDeclarationV1):
  TeamSettingBindingV1 | Readonly<{ scope: 'home'; kind: 'homeSettings'; key: string; access: PortableSettingStorageV1['access'] }>
  | Readonly<{ scope: 'home'; kind: 'sessionAutoFollowPreferences'; field: 'assigned' | 'direct' | 'team' | 'group'
    | 'managerPolicy' | 'runReportPolicy' | 'discussionReceivePolicy'; access: PortableSettingStorageV1['access'] }> | null {
  const binding = declaration.storage;
  if (!binding) return null;
  const { access } = binding;
  if (binding.scope === 'home' && binding.kind === 'homeSettings' && binding.key) return { scope: 'home', kind: binding.kind, key: binding.key, access };
  if (binding.scope === 'home' && binding.kind === 'sessionAutoFollowPreferences'
    && (binding.field === 'assigned' || binding.field === 'direct' || binding.field === 'team' || binding.field === 'group'
      || binding.field === 'managerPolicy' || binding.field === 'runReportPolicy' || binding.field === 'discussionReceivePolicy')) return { scope: 'home', kind: binding.kind, field: binding.field, access };
  if (binding.scope !== 'team') return null;
  if (binding.kind === 'teamAdmissionMode' && (binding.mode === 'invite_only' || binding.mode === 'provisioned' || binding.mode === 'jit')) return { scope: 'team', kind: binding.kind, mode: binding.mode, access };
  if (binding.kind === 'teamAuthentication' && (binding.field === 'inherit' || binding.field === 'restricted' || binding.field === 'accepted')) return { scope: 'team', kind: binding.kind, field: binding.field, access };
  if (binding.kind === 'teamIdentityConnection' && (binding.field === 'allowedUsers' || binding.field === 'allowedEmailDomains' || binding.field === 'groupsAny' || binding.field === 'groupsAll' || binding.field === 'organizationLogin')) return { scope: 'team', kind: binding.kind, field: binding.field, access };
  return null;
}

function object(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}
function readPath(value: unknown, path: readonly string[]): unknown {
  return path.reduce((current, key) => object(current)[key], value);
}
function replacePath(value: unknown, path: readonly string[], next: unknown): unknown {
  const [key, ...rest] = path;
  if (!key) return next;
  const current = object(value);
  return { ...current, [key]: replacePath(current[key], rest, next) };
}
type AccountSettingDeclarationBindingV1 = Pick<PortableSettingDeclarationV1, 'storage' | 'sensitive'>;

function accountDefinition(declaration: AccountSettingDeclarationBindingV1) {
  const binding = declaration.storage;
  if (binding?.scope !== 'account' || !binding.key || binding.kind && binding.kind !== 'field') return null;
  return Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, binding.key)
    ? ACCOUNT_SETTING_DEFINITIONS[binding.key as AccountSettingKey] : null;
}

/** Simple Account preferences can expose the same choices their mutation schema accepts. */
export function readSettingsDeclarationChoicesV1(declaration: AccountSettingDeclarationBindingV1) {
  const { storage, sensitive } = declaration;
  if (!storage || sensitive || storage.access === 'sensitive') return undefined;
  if (storage.allowedValues) return storage.allowedValues;
  if (storage.access !== 'read_write' || storage.path || readPortableAccountSettingBindingV1(declaration)) return undefined;
  return accountDefinition(declaration)?.resolveMutationChoices();
}

/** Unbound rows remain discoverable; readers must not confuse them with an unset value. */
export function hasBuiltInAccountSettingBindingV1(declaration: AccountSettingDeclarationBindingV1): boolean {
  return declaration.storage?.scope === 'account'
    && (readPortableAccountSettingBindingV1(declaration) !== null || accountDefinition(declaration) !== null);
}

/** Strict incoming admission; stored-reader recovery defaults cannot admit malformed writes. */
export function parseBuiltInAccountSettingValueV1(declaration: AccountSettingDeclarationBindingV1, value: unknown):
  Readonly<{ success: true; value: z.infer<typeof SettingsDeclarationValueV1Schema> }> | Readonly<{ success: false }> {
  const binding = declaration.storage;
  const owner = readPortableAccountSettingBindingV1(declaration);
  if (owner) {
    if (binding?.access !== 'read_write' || declaration.sensitive) return { success: false };
    if (binding.allowedValues && !binding.allowedValues.includes(value as string | number | boolean | null)) return { success: false };
    return owner.parse(value);
  }
  const definition = accountDefinition(declaration);
  if (!binding || !definition || binding.access !== 'read_write' || declaration.sensitive) return { success: false };
  const json = SettingsDeclarationValueV1Schema.safeParse(value);
  if (!json.success || binding.allowedValues && !binding.allowedValues.includes(json.data as string | number | boolean | null)) return { success: false };
  if (binding.invertBoolean && typeof json.data !== 'boolean') return { success: false };
  const defaultValue = binding.path ? readPath(definition.default, binding.path) : definition.default;
  // Account schemas may recover legacy persisted values with coercion. Action writes are a
  // stricter boundary: a scalar intent must already have the canonical scalar type.
  const defaultType = typeof defaultValue;
  if ((defaultType === 'boolean' || defaultType === 'number' || defaultType === 'string')
    && typeof json.data !== defaultType) return { success: false };
  const stored = binding.invertBoolean ? !json.data : json.data;
  const parsed = definition.parseMutationValue(binding.path ? replacePath(definition.default, binding.path, stored) : stored);
  if (!parsed.success) return { success: false };
  const projected = binding.path ? readPath(parsed.data, binding.path) : parsed.data;
  const result = SettingsDeclarationValueV1Schema.safeParse(binding.invertBoolean ? !projected : projected);
  return result.success ? { success: true, value: result.data } : { success: false };
}

export function readBuiltInAccountSettingValueV1(declaration: AccountSettingDeclarationBindingV1, settings: Readonly<Record<string, unknown>>): unknown {
  const owner = readPortableAccountSettingBindingV1(declaration);
  if (owner) return owner.read(accountSettingsParse(settings));
  const binding = declaration.storage;
  if (!accountDefinition(declaration) || !binding?.key) return undefined;
  const value = binding.path ? readPath(settings[binding.key], binding.path) : settings[binding.key];
  return binding.invertBoolean && typeof value === 'boolean' ? !value : value;
}

/** Reset is a validated default intent, never replacement of an owning settings object. */
export function resolveBuiltInAccountSettingResetValueV1(declaration: AccountSettingDeclarationBindingV1, key?: unknown):
  ReturnType<typeof parseBuiltInAccountSettingValueV1> {
  const owner = readPortableAccountSettingBindingV1(declaration);
  if (owner?.reset) return owner.reset(key);
  return parseBuiltInAccountSettingValueV1(declaration,
    readBuiltInAccountSettingValueV1(declaration, accountSettingsParse({})));
}

/** Sparse intent rebuilt against every latest Account snapshot by the existing CAS writer. */
export function buildBuiltInAccountSettingMutationV1(declaration: AccountSettingDeclarationBindingV1, settings: Readonly<Record<string, unknown>>, value: unknown):
  Readonly<Record<string, unknown>> | null {
  const binding = declaration.storage;
  const owner = readPortableAccountSettingBindingV1(declaration);
  if (owner) {
    const admitted = parseBuiltInAccountSettingValueV1(declaration, value);
    if (!admitted.success) return null;
    return owner.mutatePersisted
      ? owner.mutatePersisted(settings, admitted.value)
      : owner.mutate(accountSettingsParse(settings), admitted.value);
  }
  const definition = accountDefinition(declaration);
  const admitted = parseBuiltInAccountSettingValueV1(declaration, value);
  if (!binding?.key || !definition || !admitted.success) return null;
  const stored = binding.invertBoolean ? !admitted.value : admitted.value;
  let current = settings[binding.key];
  let parsed = definition.parseMutationValue(binding.path ? replacePath(current, binding.path, stored) : stored);
  if (binding.path && !parsed.success) {
    // Incoming fields were strictly admitted above. Recover only their retained owner,
    // preserving opaque siblings whenever its mutation schema already accepts them.
    const opened = definition.schema.safeParse(current);
    if (!opened.success) return null;
    current = opened.data;
    parsed = definition.parseMutationValue(replacePath(current, binding.path, stored));
  }
  if (parsed.success && binding.key === 'homeAtmosphere' && binding.path?.join('.') === 'picture.layout') {
    // This key's current owner snapshot and the parsed next value are HomeAtmosphere documents.
    return { homeAtmosphere: applyAtmosphereLayoutDefault(current as HomeAtmosphere, parsed.data as HomeAtmosphere) };
  }
  return parsed.success ? { [binding.key]: parsed.data } : null;
}
