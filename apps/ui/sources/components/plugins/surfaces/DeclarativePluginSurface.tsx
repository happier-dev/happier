import * as React from 'react';
import { resolvePluginSurfaceStatePresentation } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import type { DeclarativeTablePaging } from '@happier-dev/plugin-ui/declarative';
import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSurfaceStateCardSize } from '@/components/ui/surfaces/surfaceStateSize';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
    HappierFormActions,
    HappierPressable,
    HappierScreen,
    HappierScrollArea,
    HappierSelect,
    HappierText,
    HappierTextField,
    HappierToggle,
    HappierValidationMessage,
    type HappierSelectOption,
} from '@happier-dev/plugin-ui/presentation';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { DragSource, DropTarget } from '@happier-dev/plugin-ui/components';
import {
    HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE,
    HappierUiEnvironmentProvider,
    resolveHappierUiPresentationTheme,
    type HappierUiAccessibility,
    type HappierUiEnvironment,
} from '@happier-dev/plugin-ui/environment';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { buildQualifiedPluginContributionKey, PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginDeclarativeComposerApplyEffectV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import { PluginJsonValueV2Schema, type PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { PluginSettingFieldSchemaV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import { normalizeStrictJsonValue, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { ComposerTransactionV1 } from '@happier-dev/protocol/plugins/ui/composer';
import { composerRefV1Key } from '@happier-dev/protocol/plugins/ui/composerRef';
import {
    PluginUiJsonValueV1Schema,
    type PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

import { PluginSurfaceInteractionBoundary } from '@/components/plugins/shared/PluginSurfaceInteractionBoundary';
import {
    PluginSettingDaemonSecretField,
    presentAccountPluginSecretCleanupWarning,
} from '@/components/settings/plugins/detail/PluginDetailGenericSettingsSection';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { isSegmentedChoiceOptionCount, SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SchemaFieldRow } from '@/components/settings/schemaFields/SchemaFieldRow';
import {
    DECLARATIVE_BUTTON_GEOMETRY,
    createDeclarativeTextResolver,
    readDeclarativeRecord as record,
    renderDeclarativeNode,
    type DeclarativeActionAffordance,
    type DeclarativeNodeRenderContext,
    type DeclarativeTextResolver,
} from '@/components/plugins/shared/declarativeNodes';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useMountedPluginSettingsActionAdapter } from '@/components/settings/plugins/model/useMountedPluginSettingsActionAdapter';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import {
    type ScopedPluginSettingsDaemonTarget,
    type ScopedPluginSettingsField,
    type ScopedPluginSettingsRecordMutation,
    type ScopedPluginSettingsScope,
    resolveScopedPluginSettingsTarget,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsAdapter';
import {
    projectScopedPluginSettingsField,
    useScopedPluginSettingsProjection,
    type ScopedPluginSettingsFieldModel,
    type ScopedPluginSettingsProjectionState,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsProjection';
import type {
    PluginProjectionEditableSettingField,
    ResolvedPluginProjectionEditableSettingField,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import {
    resolveScopedPluginSettingsServerIdentity,
    scopedPluginAccountSecretSettingsAdapter,
    scopedPluginSettingsAdapter,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import type { BoundPluginSurfaceController } from './boundPluginSurfaceController';
import { readPluginSurfaceActionFailure } from './actionFailure';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import {
    DeclarativeCollectionList,
    type DeclarativeCollectionRowCommandAffordance,
    type DeclarativeCollectionRowCommandContext,
    type DeclarativeCollectionRowCommands,
} from './DeclarativeCollectionList';
import { resolvePluginUiIconName } from './iconToken/resolvePluginUiIconToken';
import {
    resolvePluginSurfaceDestinationDisabledReason,
    resolvePluginSurfaceDestinationIcon,
    resolvePluginSurfaceDestinationLabel,
} from './pluginSurfaceDestinations';
import { usePluginUiTheme } from './pluginUiThemeProjection';
import { getPreferredLanguage, t } from '@/text';
import { presentPluginSettingSaveFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import {
    type PluginUiProjectedActionResolver,
    isPluginProjectedActionExecutable,
    type PluginUiProjectionModel,
    type PluginUiDestinationProjection,
} from '@/sync/domains/plugins/ui/projection';
import type { PluginUiPolicyEvaluationContext } from '@/sync/domains/plugins/ui/policy';
import { matchesPluginUiDestination, selectPluginSurfacePlacementsByDestination } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { resolvePluginSettingsPageDestinationPresentation } from '@/components/settings/catalog/runtime/pluginSettingsPageCatalog';
import type { PluginSurfaceStatePresentation } from '@/sync/domains/surfaces/copy';
import {
    admitDeclarativeStaticModel,
    type AdmittedDeclarativeAction,
    type AdmittedDeclarativeDestination,
    type AdmittedDeclarativeSetting,
} from './declarativeStaticModel';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { freezePluginDeclarativeDataNodeV1, type PluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { useDeclarativeWidgetSnapshotCapture, type WidgetSnapshotCapture } from '@/components/widgets/definitions/widgetSnapshotCapture';

/** Private presentation projection; the public environment ABI stays author-safe. */
const HappierUiEnvironmentProviderWithPresentationActivity: React.ComponentType<
    React.ComponentProps<typeof HappierUiEnvironmentProvider> & Readonly<{ presentationActive: boolean }>
> = HappierUiEnvironmentProvider;

/**
 * The declarative node vocabulary itself is rendered by the single owner in
 * `@/components/plugins/shared/declarativeNodes`. This module owns only what is
 * specific to a *mounted* surface: settings reads/writes, action dispatch,
 * currentness fencing and the editable field controls.
 */
export {
    DECLARATIVE_ACTION_VARIANT_COLORS,
    DECLARATIVE_STATE_PRESENTATION,
    DECLARATIVE_TONE_ACCESSIBILITY_LABELS,
    DECLARATIVE_TONE_TO_HAPPIER_TONE,
} from '@/components/plugins/shared/declarativeNodes';

type RecordValue = Readonly<Record<string, unknown>>;

type DeclarativeSettingScopeKind = 'account' | 'daemon';

type DeclarativeSettingBinding = Readonly<{
    id: string;
    scope: DeclarativeSettingScopeKind;
    secret: boolean;
}>;

type DeclarativeSettingsInventory = Readonly<{
    account: readonly ScopedPluginSettingsField[];
    accountDeclaredFields: readonly PluginProjectionEditableSettingField[];
    accountSecrets: readonly ScopedPluginSettingsField[];
    daemon: readonly ScopedPluginSettingsField[];
    daemonDeclaredFields: readonly PluginProjectionEditableSettingField[];
}>;

type DeclarativeSettingsFieldBuckets = {
    account: ScopedPluginSettingsField[];
    accountDeclaredFields: PluginProjectionEditableSettingField[];
    accountSecrets: ScopedPluginSettingsField[];
    daemon: ScopedPluginSettingsField[];
    daemonDeclaredFields: PluginProjectionEditableSettingField[];
};

/**
 * A nested declarative target has no B→C bridge in the initial composition
 * contract. Report that committed fallback through the B mount's existing
 * diagnostic path, never as a render-time side effect.
 */
function UnsupportedNestedTargetedSurfaceFallback(props: Readonly<{
    fallback: React.ReactNode;
    reportUnsupportedNestedTargetedSurface: () => void;
}>): React.ReactElement {
    React.useEffect(() => {
        props.reportUnsupportedNestedTargetedSurface();
    }, [props.reportUnsupportedNestedTargetedSurface]);
    return <>{props.fallback}</>;
}

const ACCOUNT_SETTINGS_SCOPE: ScopedPluginSettingsScope = Object.freeze({ kind: 'account' });
const DAEMON_SETTINGS_SCOPE: ScopedPluginSettingsScope = Object.freeze({ kind: 'daemon' });
const EMPTY_DECLARATIVE_SETTINGS_FIELDS: readonly ScopedPluginSettingsField[] = Object.freeze([]);

/**
 * A declarative field has an explicit model scope. The retired `pluginLocal`
 * descriptor is deliberately not inferred: it has no record owner in the
 * current host contract and therefore remains unavailable.
 */
function readDeclarativeSettingBinding(node: RecordValue): DeclarativeSettingBinding | null {
    const control = record(node.control);
    const setting = record(node.setting);
    const descriptor = record(setting?.descriptor);
    const id = typeof setting?.id === 'string' ? setting.id : null;
    const controlSettingId = typeof control?.settingId === 'string' ? control.settingId : null;
    const scope = descriptor?.scope;
    if (
        !id
        || id !== controlSettingId
        || (scope !== 'account' && scope !== 'daemon')
    ) {
        return null;
    }
    return {
        id,
        scope,
        secret: control?.kind === 'secret' || descriptor?.secret === true,
    };
}

function declarativeControlKind(
    control: RecordValue,
): PluginProjectionEditableSettingField['control'] | null {
    switch (control.kind) {
        case 'text': return 'text';
        case 'number': return 'number';
        case 'toggle': return 'switch';
        case 'select': return 'select';
        case 'secret': return 'password';
        default: return null;
    }
}

/**
 * Reattaches the normalized declarative field to the same declaration model
 * consumed by generic Settings. Protocol has already admitted control/schema
 * compatibility; this adapter only preserves those facts in the UI owner.
 */
function projectDeclarativeDeclaredField(
    node: RecordValue,
    binding: DeclarativeSettingBinding,
    localized: DeclarativeTextResolver,
): ResolvedPluginProjectionEditableSettingField | null {
    const control = record(node.control);
    const setting = record(node.setting);
    const descriptor = record(setting?.descriptor);
    if (!control || !descriptor) return null;
    const projectedControl = declarativeControlKind(control);
    const schema = PluginSettingFieldSchemaV2Schema.safeParse(descriptor.schema);
    if (!projectedControl || !schema.success) return null;
    const schemaType = schema.data.type;
    const valueType: PluginProjectionEditableSettingField['valueType'] = (
        schemaType === 'string'
        || schemaType === 'boolean'
        || schemaType === 'number'
        || schemaType === 'integer'
        || schemaType === 'object'
        || schemaType === 'array'
        || schemaType === 'null'
    ) ? schemaType : projectedControl === 'switch'
        ? 'boolean'
        : projectedControl === 'number'
            ? 'number'
            : 'string';
    const parsedDefault = PluginJsonValueV2Schema.safeParse(descriptor.default);
    const title = localized(node.label);
    const subtitle = localized(node.description);
    return Object.freeze({
        key: binding.id,
        control: projectedControl,
        secretCustody: binding.secret ? binding.scope : null,
        valueType,
        valueSchema: schema.data,
        title,
        ...(subtitle ? { subtitle } : {}),
        redaction: binding.secret ? 'secret' : 'none',
        clearWhenEmpty: binding.secret ? 'omit' : 'persist',
        ...(projectedControl === 'switch' && typeof descriptor.default === 'boolean'
            ? { defaultBooleanValue: descriptor.default }
            : {}),
        ...(!binding.secret && parsedDefault.success
            ? { defaultValue: parsedDefault.data }
            : {}),
    });
}

type DeclarativeSettingsSeenBuckets = Readonly<{
    account: Set<string>;
    accountDeclaredFields: Set<string>;
    accountSecrets: Set<string>;
    daemon: Set<string>;
    daemonDeclaredFields: Set<string>;
}>;

function collectDeclarativeSettingsFields(
    nodeValue: unknown,
    fields: DeclarativeSettingsFieldBuckets,
    seen: DeclarativeSettingsSeenBuckets,
    localized: DeclarativeTextResolver,
    admittedSettings: ReadonlyMap<string, AdmittedDeclarativeSetting>,
): void {
    const node = record(nodeValue);
    if (!node) return;
    if (node.kind === 'field') {
        const binding = readDeclarativeSettingBinding(node);
        const setting = binding ? record(node.setting) : null;
        const qualifiedId = typeof setting?.qualifiedId === 'string' ? setting.qualifiedId : null;
        const admittedSetting = qualifiedId ? admittedSettings.get(qualifiedId) : undefined;
        if (
            binding
            && setting
            && admittedSetting
            && admittedSetting.inventory.id === binding.id
            && (setting === admittedSetting.setting || sameStrictJsonValue(setting, admittedSetting.setting))
        ) {
            const declaredField = projectDeclarativeDeclaredField(node, binding, localized);
            if (declaredField) {
                const bucket = binding.scope === 'account' && binding.secret
                    ? 'accountSecrets'
                    : binding.scope;
                if (!(binding.scope === 'daemon' && binding.secret)
                    && !seen[bucket].has(binding.id)) {
                    seen[bucket].add(binding.id);
                    fields[bucket].push(projectScopedPluginSettingsField(declaredField));
                }
                if (!binding.secret) {
                    const declaredBucketKey = binding.scope === 'account'
                        ? 'accountDeclaredFields'
                        : 'daemonDeclaredFields';
                    if (!seen[declaredBucketKey].has(binding.id)) {
                        seen[declaredBucketKey].add(binding.id);
                        fields[declaredBucketKey].push(declaredField);
                    }
                }
            }
        }
    }
    if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i += 1) {
            collectDeclarativeSettingsFields(node.children[i], fields, seen, localized, admittedSettings);
        }
    }
}

function collectDeclarativeSettingsInventory(
    root: RecordValue | null,
    localized: DeclarativeTextResolver,
    admittedSettings: ReadonlyMap<string, AdmittedDeclarativeSetting>,
): DeclarativeSettingsInventory {
    const fields: DeclarativeSettingsFieldBuckets = {
        account: [],
        accountDeclaredFields: [],
        accountSecrets: [],
        daemon: [],
        daemonDeclaredFields: [],
    };
    if (root) {
        const seen: DeclarativeSettingsSeenBuckets = {
            account: new Set<string>(),
            accountDeclaredFields: new Set<string>(),
            accountSecrets: new Set<string>(),
            daemon: new Set<string>(),
            daemonDeclaredFields: new Set<string>(),
        };
        collectDeclarativeSettingsFields(root, fields, seen, localized, admittedSettings);
    }
    return Object.freeze({
        account: Object.freeze(fields.account),
        accountDeclaredFields: Object.freeze(fields.accountDeclaredFields),
        accountSecrets: Object.freeze(fields.accountSecrets),
        daemon: Object.freeze(fields.daemon),
        daemonDeclaredFields: Object.freeze(fields.daemonDeclaredFields),
    });
}

const EMPTY_DECLARATIVE_SCOPED_SETTINGS_STATE: ScopedPluginSettingsProjectionState = Object.freeze({
    scopeKey: 'unavailable',
    values: Object.freeze({}),
    secretStates: Object.freeze({}),
    drafts: Object.freeze({}),
    revision: null,
    ready: false,
    settled: false,
    loading: false,
    writePending: false,
    error: null,
});

function readFieldValue(
    drafts: Readonly<Record<string, unknown>>,
    values: Readonly<Record<string, unknown>>,
    fieldId: string,
): unknown {
    return Object.prototype.hasOwnProperty.call(drafts, fieldId) ? drafts[fieldId] : values[fieldId];
}

type DeclarativeActionBinding = Readonly<{
    identity: Parameters<BoundPluginSurfaceController['dispatchAction']>[0];
    qualifiedActionId: string;
    input?: PluginUiJsonValueV1;
}>;

type DeclarativeComposerApplyBinding = Readonly<{
    transaction: ComposerTransactionV1;
}>;

function readActionBinding(
    node: RecordValue,
    occurrenceId: string | null,
    bindPortableActions: boolean | undefined,
): DeclarativeActionBinding | null {
    const input = Object.prototype.hasOwnProperty.call(node, 'input')
        ? PluginUiJsonValueV1Schema.safeParse(node.input)
        : null;
    if (input !== null && !input.success) return null;
    if (node.hostAction !== undefined) {
        if (!occurrenceId) return null;
        const hostAction = ActionIdSchema.safeParse(node.hostAction);
        if (!hostAction.success || node.action !== undefined || node.effect !== undefined) return null;
        return {
            identity: hostAction.data,
            qualifiedActionId: hostAction.data,
            ...(input === null ? {} : { input: input.data }),
        };
    }
    const action = readDeclarativeQualifiedReference({
        value: node.action,
        occurrenceId,
        allowUnbound: bindPortableActions,
    });
    if (!action) return null;
    return {
        identity: action.identity,
        qualifiedActionId: action.qualifiedId,
        ...(input === null ? {} : { input: input.data }),
    };
}

function readComposerApplyBinding(node: RecordValue): DeclarativeComposerApplyBinding | null {
    const parsed = PluginDeclarativeComposerApplyEffectV1Schema.safeParse(node.effect);
    if (!parsed.success) return null;
    return Object.freeze({
        transaction: normalizeStrictJsonValue({
            expectedRevision: parsed.data.expectedRevision,
            operations: parsed.data.operations,
        }) as ComposerTransactionV1,
    });
}

type DeclarativeQualifiedReference = Readonly<{
    identity: PluginContributionIdentityV1;
    qualifiedId: string;
}>;

type DeclarativeCollectionRowCommand =
    | Readonly<{ kind: 'action'; action: DeclarativeQualifiedReference }>
    | Readonly<{ kind: 'openSurface'; destination: DeclarativeQualifiedReference }>;

type DeclarativeActionCatalogEntry = AdmittedDeclarativeAction;

type DeclarativeDestinationCatalogEntry = AdmittedDeclarativeDestination;

type DeclarativeCollectionCommandCatalog = Readonly<{
    actions: ReadonlyMap<string, DeclarativeActionCatalogEntry>;
    destinations: ReadonlyMap<string, DeclarativeDestinationCatalogEntry>;
}>;

const EMPTY_DECLARATIVE_COLLECTION_COMMAND_CATALOG: DeclarativeCollectionCommandCatalog = Object.freeze({
    actions: new Map(),
    destinations: new Map(),
});

function readNonemptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Resolves a projected reference within its static model. Portable Action
 * references have no occurrence until the mounted host resolves their target.
 */
function readDeclarativeQualifiedReference(input: Readonly<{
    value: unknown;
    pluginId?: string;
    occurrenceId: string | null;
    allowUnbound?: boolean;
}>): DeclarativeQualifiedReference | null {
    const value = record(input.value);
    const identity = PluginContributionIdentityV1Schema.safeParse(value?.identity);
    const qualifiedId = value?.qualifiedId;
    if (
        (!input.occurrenceId && !input.allowUnbound)
        || !identity.success
        || (input.pluginId !== undefined && identity.data.pluginId !== input.pluginId)
        || value?.occurrenceId !== (input.occurrenceId ?? undefined)
        || qualifiedId !== buildQualifiedPluginContributionKey(identity.data)
    ) {
        return null;
    }
    return Object.freeze({ identity: identity.data, qualifiedId });
}

function readDeclarativeCollectionRowCommand(input: Readonly<{
    value: unknown;
    pluginId: string;
    occurrenceId: string | null;
    bindPortableActions?: boolean;
}>): DeclarativeCollectionRowCommand | null {
    const command = record(input.value);
    if (command?.kind === 'action') {
        const action = readDeclarativeQualifiedReference({
            value: command.action,
            pluginId: input.pluginId,
            occurrenceId: input.occurrenceId,
            allowUnbound: input.bindPortableActions,
        });
        return action ? Object.freeze({ kind: 'action', action }) : null;
    }
    if (command?.kind === 'openSurface') {
        const destination = readDeclarativeQualifiedReference({
            value: command.destination,
            occurrenceId: input.occurrenceId,
        });
        return destination ? Object.freeze({ kind: 'openSurface', destination }) : null;
    }
    return null;
}

function findCurrentDestinationPlacement(input: Readonly<{
    projection: PluginUiProjectionModel;
    destination: PluginContributionIdentityV1;
}>): PluginUiDestinationProjection | null {
    const matches = [
        ...selectPluginSurfacePlacementsByDestination(input.projection, input.destination),
        ...Object.values(input.projection.settingsPagesById).filter((entry) => matchesPluginUiDestination(entry, input.destination)),
    ];
    return matches.length === 1 ? matches[0]! : null;
}

function createFixedCollectionRowActionInput(
    context: DeclarativeCollectionRowCommandContext,
): PluginUiJsonValueV1 {
    return Object.freeze({
        collection: Object.freeze({
            pluginId: context.collection.pluginId,
            collectionId: context.collection.collectionId,
        }),
        rowId: context.rowId,
        revision: context.revision,
    });
}

function rowCommandPendingKey(
    action: DeclarativeQualifiedReference,
    context: DeclarativeCollectionRowCommandContext,
): string {
    return JSON.stringify([
        action.qualifiedId,
        context.collection.pluginId,
        context.collection.collectionId,
        context.rowId,
        context.revision,
    ]);
}

/**
 * The row renderer needs a narrow invalidation fact for pending Actions, while
 * the mounted surface remains the sole action/pending owner. This uses the
 * same admitted command parser and catalog as command resolution; it does not
 * retain rows or create a second pending-state registry.
 */
function readCollectionRowCommandPendingState(input: Readonly<{
    node: RecordValue;
    context: DeclarativeCollectionRowCommandContext;
    pluginId: string;
    occurrenceId: string | null;
    bindPortableActions?: boolean;
    actions: ReadonlyMap<string, DeclarativeActionCatalogEntry>;
    pendingActions: ReadonlySet<string>;
}>): string | null {
    const commandValues = [
        input.node.primaryCommand,
        ...(Array.isArray(input.node.secondaryCommands) ? input.node.secondaryCommands : []),
    ];
    const pendingActionIds: string[] = [];
    for (const commandValue of commandValues) {
        const command = readDeclarativeCollectionRowCommand({
            value: commandValue,
            pluginId: input.pluginId,
            occurrenceId: input.occurrenceId,
            bindPortableActions: input.bindPortableActions,
        });
        if (command?.kind !== 'action') continue;
        const action = input.actions.get(command.action.qualifiedId);
        if (action && input.pendingActions.has(rowCommandPendingKey(action, input.context))) {
            pendingActionIds.push(action.qualifiedId);
        }
    }
    return pendingActionIds.length > 0 ? pendingActionIds.join('\u0000') : null;
}

function DeclarativeSettingSelect(props: Readonly<{
    optionValues: unknown;
    nodePath: string;
    fieldTestID: string;
    row: Readonly<{ testID: string; title: string; hint?: string }>;
    localized: DeclarativeTextResolver;
    value: unknown;
    disabled: boolean;
    theme: ReturnType<typeof resolveHappierUiPresentationTheme>;
    onChange: (value: PluginJsonValueV2) => void;
}>) {
    const options = React.useMemo(() => (Array.isArray(props.optionValues) ? props.optionValues : [])
        .flatMap((optionValue, index): (HappierSelectOption<PluginJsonValueV2> & Readonly<{ id: string }>)[] => {
            const option = record(optionValue);
            const parsedValue = PluginJsonValueV2Schema.safeParse(option?.value);
            if (!option || !parsedValue.success) return [];
            return [{
                id: String(index),
                value: parsedValue.data,
                label: props.localized(option.label),
                testID: `${props.fieldTestID}:option:${index}`,
            }];
        }), [props.localized, props.optionValues, props.fieldTestID]);
    const parsedValue = PluginJsonValueV2Schema.safeParse(props.value);
    const selectOption = useEventCallback((id: string) => {
        const option = options.find((candidate) => candidate.id === id);
        if (option && !props.disabled) props.onChange(option.value);
    });
    // Two to four short options are one segmented choice beside the label, like every
    // Happier setting; more stay a list of choices beneath it.
    if (isSegmentedChoiceOptionCount(options.length)) {
        const selected = parsedValue.success
            ? options.find((option) => sameStrictJsonValue(option.value, parsedValue.data))
            : undefined;
        return (
            <SegmentedChoiceItem<string>
                testID={props.row.testID}
                title={props.row.title}
                subtitle={props.row.hint}
                options={options}
                value={selected?.id ?? ''}
                disabled={props.disabled}
                testIDPrefix={`${props.fieldTestID}:option`}
                onChange={selectOption}
            />
        );
    }

    return (
        <SchemaFieldRow {...props.row} layout="stacked" disabled={props.disabled} control={(
            <HappierSelect<PluginJsonValueV2>
                testID={props.fieldTestID}
                label={props.row.title}
                options={options}
                value={parsedValue.success ? parsedValue.data : undefined}
                disabled={props.disabled}
                theme={props.theme}
                isEqual={sameStrictJsonValue}
                keyForOption={(_option, index) => `${props.nodePath}:${index}`}
                onChange={value => {
                    const chosen = PluginJsonValueV2Schema.safeParse(value);
                    if (chosen.success) props.onChange(chosen.data);
                }}
            />
        )} />
    );
}

export function DeclarativePluginSurface(props: Readonly<{
    /** Complete mounted environment shared by every declarative root family. */
    environment?: HappierUiEnvironment;
    /** Only dynamic document mounts have the host activity provider. */
    useSharedSpinner?: boolean;
    pluginId: string;
    model: unknown;
    machineId?: string | null;
    serverId?: string | null;
    /** Settings routes may supply the exact Administration target; null is fail-closed. */
    daemonSettingsTarget?: ScopedPluginSettingsDaemonTarget | null;
    /** Portable selected-server identity for Account perActiveServer bindings. */
    perActiveServerIdentityId?: string | null;
    isDaemonSettingsTargetCurrent?: (target: ScopedPluginSettingsDaemonTarget) => boolean;
    /** Settings routes can keep Account and daemon field availability independent. */
    settingsScopesEnabled?: Readonly<{ account: boolean; daemon: boolean }>;
    /**
     * Account-local presentation admission. This controls the shared surface
     * boundary and therefore needs the mounted Account lifetime, not daemon
     * reachability: Account settings, Data and local navigation can remain
     * usable while the selected daemon reconnects.
     */
    interactionEnabled: boolean;
    /** Outer physical mount's retained-pane eligibility, independent of availability. */
    focusEligible?: boolean;
    /**
     * Admission for daemon-owned effects only. The controller is still the
     * factual handler owner; this prevents the declarative renderer from
     * treating a locally interactive Account surface as an action-capable one.
     */
    daemonInteractionEnabled: boolean;
    /** The mounted controller's canonical host facade, never a local dispatcher. */
    dispatchAction: BoundPluginSurfaceController['dispatchAction'];
    /** The same scoped Action publication captured by the mounted controller. */
    resolveContributedAction?: PluginUiProjectedActionResolver;
    /** A portable Account declaration gets its Action availability from the mounted publication. */
    bindPortableActions?: boolean;
    /** Its factual installation result, after capability/origin/currentness admission. */
    actionAvailable: boolean;
    actionsReadOnly?: boolean;
    /** Host-private Composer scope supplied only by an exact Composer mount. */
    composerRef?: ComposerRefV1;
    /** The mounted controller's canonical Composer mutation facade. */
    applyComposer?: BoundPluginSurfaceController['applyComposer'];
    /** Its factual installation result; absent Composer scope remains inert. */
    composerApplyAvailable?: boolean;
    /** Current projection consumed only for destination presentation/availability. */
    pluginUiProjection?: PluginUiProjectionModel | null;
    /** The mounted host's resolved policy context, never a local policy engine. */
    policyContext?: PluginUiPolicyEvaluationContext;
    /** The mounted controller's canonical destination facade. */
    openSurface: BoundPluginSurfaceController['openSurface'];
    /** Its factual installation result; local navigation may remain available offline. */
    openSurfaceAvailable: boolean;
    /** Exact numeric catalog or opaque mounted-source generation; used as identity only. */
    /** Opaque shared lifetime fencing mounted Account and daemon Settings UI state. */
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    /** The host-created Data client for this same captured Account lifetime. */
    dataClient?: PluginUiDataClient | null;
    /**
     * The dynamic document adapter keeps its last-known-good model mounted;
     * this only supplies bounded feedback and a canonical Resource retry.
     */
    documentSourcePresentation?: Readonly<{
        presentation: PluginSurfaceStatePresentation;
        action?: SurfaceStateAction;
    }> | null;
    /** The whole-document Resource's facts for the exact rendered model. */
    readTablePage?: DeclarativeTablePaging['read'];
    documentSourceSnapshot?: Readonly<{ current: boolean; readIdentity: object; readAuthorized: boolean; pending?: boolean; digest?: string; refresh: () => Promise<void> }>;
    /** Recheck the mounted authority when capture is requested, before disclosure. */
    captureIsCurrent?: () => boolean;
    /**
     * The one live target-local presentation bridge. A destination parent
     * supplies it; an embedded child intentionally does not, so initial
     * composition remains one level deep.
     */
    /**
     * The physical target bridge receives renderer-owned fallback output so it
     * can preserve it when an exact B mount later becomes unavailable.
     */
    renderTargetedSurface?: (node: RecordValue, fallback: React.ReactNode) => React.ReactNode;
    /**
     * The mounted page's declared widget areas (`widgetArea` nodes), drawn by the host's one area owner
     * through this mount's area facade. Absent where the mount has none: the node renders nothing.
     */
    renderWidgetArea?: (input: Readonly<{ area: string; context: Readonly<Record<string, unknown>>; testID: string }>) => React.ReactNode;
    /** B's deliberately unsupported nested target reports through B's mount. */
    reportUnsupportedNestedTargetedSurface?: () => void;
    /** `content` stays inside its parent's existing document scroll owner. */
    embeddedPresentation?: 'content' | 'fill';
    /** Resolved host contrast fact; this renderer never owns preference policy. */
    contrast?: HappierUiAccessibility['contrast'];
}>) {
    const { theme } = useUnistyles();
    const hostActivelyViewed = useHostActivelyViewed();
    const widgetPresentation = useWidgetPresentation();
    const activeServer = useActiveServerSnapshot();
    const projectedPresentationTheme = usePluginUiTheme(theme);
    const presentationTheme = React.useMemo(
        () => resolveHappierUiPresentationTheme(projectedPresentationTheme, props.contrast ?? 'normal'),
        [projectedPresentationTheme, props.contrast],
    );
    // A mounted document is live UI, so its declared keys resolve against the
    // surface environment's admitted bundle for the current locale. The author's
    // fallback still answers every key that bundle does not define.
    const localized = React.useMemo(
        () => createDeclarativeTextResolver(props.environment?.localization.translate),
        [props.environment],
    );
    const pluginLocale = getPreferredLanguage();
    const localizePluginText = usePluginLocalizedTextResolver({
            projection: props.pluginUiProjection,
            locale: pluginLocale,
    });
    const model = record(props.model);
    const admittedModel = React.useMemo(() => admitDeclarativeStaticModel({
        model,
        expectedPluginId: props.pluginId,
    }), [model, props.pluginId]);
    const root = admittedModel?.root ?? null;
    const rootChildren = root?.kind === 'stack' && Array.isArray(root.children) ? root.children : undefined;
    const firstNode = rootChildren ? record(rootChildren[0]) : root;
    // A live document can carry repair actions even when it could not read its data.
    const documentError = props.documentSourcePresentation && firstNode?.kind === 'state' && firstNode.state === 'error'
        ? firstNode : null;
    const occurrenceId = admittedModel?.occurrenceId ?? null;
    const qualifiedId = admittedModel?.qualifiedId ?? props.pluginId;
    const visible = admittedModel !== null;
    const staticReadIdentity = React.useMemo(() => ({}), [qualifiedId, occurrenceId, props.accountLifetime]);
    const shownTables = React.useMemo(() => new Map<string, () => PluginDeclarativeDataNodeV1>(), [root, props.readTablePage]);
    const registerShownTable = React.useCallback((path: string, read: () => PluginDeclarativeDataNodeV1) => {
        shownTables.set(path, read);
        return () => { shownTables.delete(path); };
    }, [shownTables]);
    const readSnapshot = React.useMemo(() => root ? (): WidgetSnapshotCapture => ({
        document: { version: 1, root },
        frozenByPath: new Map([...shownTables].map(([path, read]) => {
            const table = read();
            return [path, freezePluginDeclarativeDataNodeV1(table, undefined)];
        })),
        documentSourcePending: props.documentSourceSnapshot?.pending,
        digests: props.documentSourceSnapshot?.digest ? [props.documentSourceSnapshot.digest] : [],
        readIdentity: props.documentSourceSnapshot?.readIdentity ?? staticReadIdentity,
        readAuthorized: props.accountLifetime?.isCurrent() === true && props.captureIsCurrent?.() !== false
            && (props.documentSourceSnapshot?.readAuthorized ?? true),
        current: !documentError && props.interactionEnabled && props.accountLifetime?.isCurrent() === true
            && props.captureIsCurrent?.() !== false
            && (props.documentSourceSnapshot?.current ?? true),
        refresh: async () => { await props.documentSourceSnapshot?.refresh(); },
    }) : null, [root, documentError, props.interactionEnabled, props.accountLifetime, props.documentSourceSnapshot, props.captureIsCurrent, staticReadIdentity, shownTables]);
    useDeclarativeWidgetSnapshotCapture(readSnapshot);
    const collectionCommandCatalog: DeclarativeCollectionCommandCatalog = admittedModel
        ? admittedModel
        : EMPTY_DECLARATIVE_COLLECTION_COMMAND_CATALOG;
    const [pendingActions, setPendingActions] = React.useState<ReadonlySet<string>>(new Set());
    const settingsInventory = React.useMemo(
        () => collectDeclarativeSettingsInventory(
            root,
            localized,
            admittedModel?.settingsByQualifiedId ?? new Map(),
        ),
        [admittedModel, localized, root],
    );
    const settingsSourceLifetimeIdentity = `${qualifiedId}:${occurrenceId ?? 'unavailable'}`;
    const accountServerIdentityId = React.useMemo(
        () => resolveScopedPluginSettingsServerIdentity(activeServer.serverId),
        [activeServer.serverId],
    );
    const daemonServerIdentityId = React.useMemo(
        () => resolveScopedPluginSettingsServerIdentity(props.serverId),
        [props.serverId],
    );
    const accountTarget = React.useMemo(() => resolveScopedPluginSettingsTarget({
        scope: ACCOUNT_SETTINGS_SCOPE,
        serverIdentityId: accountServerIdentityId,
    }), [accountServerIdentityId]);
    const originDaemonTarget = React.useMemo(() => resolveScopedPluginSettingsTarget({
        scope: DAEMON_SETTINGS_SCOPE,
        machineId: props.machineId,
        serverId: props.serverId,
        serverIdentityId: daemonServerIdentityId,
    }), [daemonServerIdentityId, props.machineId, props.serverId]);
    // Generic Settings routes explicitly pass null when Administration has no
    // executable exact target. That must not fall back to an app/session origin.
    const daemonTarget = props.daemonSettingsTarget === undefined
        ? originDaemonTarget
        : props.daemonSettingsTarget;
    // The target selection belongs to Administration/UI. Account record
    // custody remains active-server-only; an Account per-server binding reads
    // this separate portable identity when a declaration supports one.
    const perActiveServerIdentityId = props.perActiveServerIdentityId === undefined
        ? daemonTarget?.serverIdentityId ?? null
        : props.perActiveServerIdentityId;
    const accountSettingsEnabled = props.settingsScopesEnabled?.account ?? props.interactionEnabled;
    const daemonSettingsEnabled = props.settingsScopesEnabled?.daemon ?? props.daemonInteractionEnabled;
    const accountSettings = useScopedPluginSettingsProjection({
        pluginId: props.pluginId,
        scope: ACCOUNT_SETTINGS_SCOPE,
        target: accountTarget,
        accountLifetime: props.accountLifetime ?? null,
        fields: settingsInventory.account,
        declaredFields: settingsInventory.accountDeclaredFields,
        sourceLifetimeIdentity: settingsSourceLifetimeIdentity,
        perActiveServerIdentityId,
        enabled: visible && accountSettingsEnabled,
        adapter: scopedPluginSettingsAdapter,
    });
    const mountedAccountSecretAdapter = useMountedPluginSettingsActionAdapter({ adapter: scopedPluginAccountSecretSettingsAdapter,
        accountLifetime: props.accountLifetime ?? null, target: accountTarget });
    const accountSecretSettings = useScopedPluginSettingsProjection({
        pluginId: props.pluginId,
        scope: ACCOUNT_SETTINGS_SCOPE,
        target: accountTarget,
        accountLifetime: props.accountLifetime ?? null,
        fields: settingsInventory.accountSecrets,
        sourceLifetimeIdentity: settingsSourceLifetimeIdentity,
        perActiveServerIdentityId: null,
        enabled: visible && accountSettingsEnabled,
        adapter: mountedAccountSecretAdapter,
    });
    const daemonSettings = useScopedPluginSettingsProjection({
        pluginId: props.pluginId,
        scope: DAEMON_SETTINGS_SCOPE,
        target: daemonTarget,
        accountLifetime: props.accountLifetime ?? null,
        fields: settingsInventory.daemon,
        declaredFields: settingsInventory.daemonDeclaredFields,
        sourceLifetimeIdentity: settingsSourceLifetimeIdentity,
        perActiveServerIdentityId,
        enabled: visible && daemonSettingsEnabled,
        adapter: scopedPluginSettingsAdapter,
    });
    const settingsError = accountSettings.state.error
        ?? accountSecretSettings.state.error
        ?? daemonSettings.state.error;
    const accountFieldModelsByKey = React.useMemo(
        () => new Map(accountSettings.fieldModels.map((fieldModel) => [fieldModel.field.key, fieldModel])),
        [accountSettings.fieldModels],
    );
    const daemonFieldModelsByKey = React.useMemo(
        () => new Map(daemonSettings.fieldModels.map((fieldModel) => [fieldModel.field.key, fieldModel])),
        [daemonSettings.fieldModels],
    );
    const scopeSequenceRef = React.useRef(0);
    const [pendingActionIdsSet] = React.useState(() => new Set<string>());
    const pendingActionIdsRef = React.useRef(pendingActionIdsSet);
    // The smallest DRAWN row of a plugin surface: the WCAG pointer floor under every pointer, so a phone
    // draws the rows a desktop draws. Buttons draw at the control height (DECLARATIVE_BUTTON_GEOMETRY) and
    // fields draw their own chrome; a finger's 44 is the hit area the shared pressables reach for themselves.
    const minimumTouchTarget = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;
    // A line container (an Info section) draws a `state` node as one line among its rows.
    const stateLine = useSurfaceStateCardSize() === 'line';
    const composerScopeKey = props.composerRef === undefined
        ? 'unavailable'
        : composerRefV1Key(props.composerRef);

    React.useEffect(() => {
        scopeSequenceRef.current += 1;
        pendingActionIdsRef.current.clear();
        setPendingActions(new Set());
    }, [
        occurrenceId,
        composerScopeKey,
        props.applyComposer,
        props.composerApplyAvailable,
        props.daemonInteractionEnabled,
        props.interactionEnabled,
        props.machineId,
        props.pluginId,
        props.serverId,
        visible,
    ]);

    const settlePendingAction = React.useCallback((
        pendingKey: string,
        scopeSequence: number,
        operation: Promise<unknown>,
    ): Promise<void> => Promise.resolve(operation)
        // The shared pressable observes the returned thenable and owns its
        // per-control pending/focus lifecycle. Overflow commands intentionally
        // ignore it, so convert rejection to a settled result here as well.
        .then((result) => result, () => undefined)
        .then((result) => {
            if (scopeSequenceRef.current !== scopeSequence) return;
            const failure = readPluginSurfaceActionFailure(result);
            // The person's own No needs no notice; every other refusal of their press does.
            if (failure && !failure.diagnostics?.includes(PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE)) {
                void import('@/sync/ops/actions/alertActionExecutionFailure')
                    .then(({ alertActionExecutionFailure }) => alertActionExecutionFailure(failure, { pluginId: props.pluginId }));
            }
            pendingActionIdsRef.current.delete(pendingKey);
            setPendingActions((current) => {
                const next = new Set(current);
                next.delete(pendingKey);
                return next;
            });
        }), [props.pluginId]);

    const canInvokeAction = React.useCallback((
        identity: DeclarativeActionBinding['identity'],
        declaredEnabled: boolean,
    ) => {
        if (!props.actionAvailable) return false;
        const projected = typeof identity === 'string' ? null : props.resolveContributedAction?.(identity);
        if (projected && (props.bindPortableActions || projected.execution.target !== 'daemon')) {
            const interactionEnabled = projected.execution.target === 'daemon'
                ? props.daemonInteractionEnabled
                : props.interactionEnabled;
            return interactionEnabled && isPluginProjectedActionExecutable(projected) && projected.surfaces.includes('ui');
        }
        return !props.bindPortableActions && declaredEnabled && props.daemonInteractionEnabled;
    }, [props.actionAvailable, props.bindPortableActions, props.daemonInteractionEnabled,
        props.interactionEnabled, props.resolveContributedAction]);

    const runAction = React.useCallback((
        binding: DeclarativeActionBinding,
        enabled: boolean,
        pendingKey = binding.qualifiedActionId,
    ) => {
        if (!enabled || pendingActionIdsRef.current.has(pendingKey)) {
            return;
        }
        const scopeSequence = scopeSequenceRef.current;
        pendingActionIdsRef.current.add(pendingKey);
        setPendingActions((current) => new Set(current).add(pendingKey));
        // Declarative nodes are a host renderer, not an authority boundary. The
        // bound controller stamps caller/origin/currentness and invokes the one
        // canonical action dispatcher through its mounted host facade.
        return settlePendingAction(
            pendingKey,
            scopeSequence,
            props.dispatchAction(binding.identity, binding.input),
        );
    }, [props.dispatchAction, settlePendingAction]);

    const runComposerApply = React.useCallback((
        binding: DeclarativeComposerApplyBinding,
        enabled: boolean,
        pendingKey: string,
    ) => {
        const composerRef = props.composerRef;
        const applyComposer = props.applyComposer;
        if (
            !props.interactionEnabled
            || !enabled
            || !props.composerApplyAvailable
            || !composerRef
            || !applyComposer
            || pendingActionIdsRef.current.has(pendingKey)
        ) {
            return;
        }
        const scopeSequence = scopeSequenceRef.current;
        pendingActionIdsRef.current.add(pendingKey);
        setPendingActions((current) => new Set(current).add(pendingKey));
        // The declarative effect has no authored Composer target. The mounted
        // facade supplies the exact host-owned ref and forwards the same
        // canonical CAS transaction as every SDK renderer.
        return settlePendingAction(
            pendingKey,
            scopeSequence,
            applyComposer(composerRef, binding.transaction),
        );
    }, [props.applyComposer, props.composerApplyAvailable, props.composerRef, props.interactionEnabled, settlePendingAction]);

    /**
     * The mounted surface's action affordance. A node whose binding does not
     * agree with the current occurrenceId stays visible but inert, so a stale
     * projection cannot dispatch.
     */
    const resolveAction = React.useCallback((node: RecordValue): DeclarativeActionAffordance | null => {
        const composerApply = readComposerApplyBinding(node);
        if (composerApply !== null) {
            const key = `composerApply:${typeof node.path === 'string' ? node.path : 'invalid'}`;
            const busy = pendingActions.has(key);
            const disabled = node.enabled !== true
                || !props.interactionEnabled
                || !props.composerApplyAvailable
                || !props.composerRef
                || !props.applyComposer
                || busy;
            return {
                key,
                disabled,
                busy,
                onPress: () => runComposerApply(composerApply, true, key),
            };
        }
        if (props.actionsReadOnly) return null;
        const binding = readActionBinding(node, occurrenceId, props.bindPortableActions);
        const key = binding?.qualifiedActionId ?? `invalid:${String(node.path)}`;
        const busy = binding !== null && pendingActions.has(binding.qualifiedActionId);
        const enabled = binding !== null && canInvokeAction(binding.identity, node.enabled === true);
        return {
            key,
            disabled: !enabled || busy,
            busy,
            ...(binding ? { onPress: () => runAction(binding, enabled) } : {}),
        };
    }, [
        canInvokeAction,
        occurrenceId,
        pendingActions,
        props.actionsReadOnly,
        props.bindPortableActions,
        props.applyComposer,
        props.composerApplyAvailable,
        props.composerRef,
        props.interactionEnabled,
        runComposerApply,
        runAction,
    ]);

    /**
     * Row commands are projected by the neutral document normalizer, then
     * rebound here to the current Action/destination catalogs. Data contributes
     * only its fixed row context; the list supplies its static normalized node.
     */
    const resolveCollectionRowCommands = React.useCallback((
        context: DeclarativeCollectionRowCommandContext,
        node: RecordValue,
    ): DeclarativeCollectionRowCommands | null => {
        const resolveCommand = (
            commandValue: unknown,
            commandIndex: number,
        ): DeclarativeCollectionRowCommandAffordance | null => {
            const command = readDeclarativeCollectionRowCommand({
                value: commandValue,
                pluginId: props.pluginId,
                occurrenceId,
                bindPortableActions: props.bindPortableActions,
            });
            if (!command) return null;

            if (command.kind === 'action') {
                if (props.actionsReadOnly) return null;
                const action = collectionCommandCatalog.actions.get(command.action.qualifiedId);
                if (!action?.title) return null;
                const pendingKey = rowCommandPendingKey(action, context);
                const busy = pendingActionIdsRef.current.has(pendingKey);
                const enabled = canInvokeAction(action.identity, action.enabled);
                const binding: DeclarativeActionBinding = Object.freeze({
                    identity: action.identity,
                    qualifiedActionId: action.qualifiedId,
                    input: createFixedCollectionRowActionInput(context),
                });
                return Object.freeze({
                    id: `action:${action.qualifiedId}:${commandIndex}`,
                    label: action.title,
                    ...(action.icon ? {
                        icon: <Icon name={resolvePluginUiIconName(action.icon, props.environment?.localization.direction)} size={ICON_SIZE.sm} />,
                    } : {}),
                    disabled: !enabled || busy,
                    busy,
                    onPress: () => runAction(binding, enabled, pendingKey),
                });
            }

            const destination = collectionCommandCatalog.destinations.get(command.destination.qualifiedId);
            if (!destination || !props.pluginUiProjection) return null;
            const placement = findCurrentDestinationPlacement({
                projection: props.pluginUiProjection,
                destination: destination.identity,
            });
            if (!placement) return null;
            const direction = props.environment?.localization.direction;
            const presentation = placement.contributionKind === 'settingsPage'
                ? resolvePluginSettingsPageDestinationPresentation({
                    projection: props.pluginUiProjection,
                    entry: placement,
                    locale: pluginLocale,
                    localize: localizePluginText,
                })
                : { title: resolvePluginSurfaceDestinationLabel(placement, localizePluginText) };
            if (!presentation) return null;
            const icon = placement.contributionKind === 'settingsPage'
                ? resolvePluginUiIconName('settings', direction)
                : resolvePluginSurfaceDestinationIcon(placement, direction);
            const disabled = !props.openSurfaceAvailable
                || resolvePluginSurfaceDestinationDisabledReason(placement, props.policyContext) !== null;
            return Object.freeze({
                id: `destination:${destination.qualifiedId}:${commandIndex}`,
                label: presentation.title,
                icon: <Icon name={icon} size={ICON_SIZE.sm} />,
                disabled,
                onPress: () => { void props.openSurface(destination.identity); },
            });
        };

        const primary = node.primaryCommand === undefined
            ? undefined
            : resolveCommand(node.primaryCommand, 0) ?? undefined;
        const secondary = Array.isArray(node.secondaryCommands)
            ? Object.freeze(node.secondaryCommands.flatMap((command, index) => {
                const affordance = resolveCommand(command, index + 1);
                return affordance ? [affordance] : [];
            }))
            : Object.freeze([]);
        return primary || secondary.length > 0
            ? Object.freeze({ ...(primary ? { primary } : {}), secondary })
            : null;
    }, [
        canInvokeAction,
        collectionCommandCatalog.actions,
        collectionCommandCatalog.destinations,
        occurrenceId,
        props.actionsReadOnly,
        props.bindPortableActions,
        props.openSurface,
        props.openSurfaceAvailable,
        props.pluginId,
        props.pluginUiProjection,
        props.policyContext,
        localizePluginText,
        pluginLocale,
        runAction,
    ]);
    const getCollectionRowCommandState = React.useCallback((
        context: DeclarativeCollectionRowCommandContext,
        node: RecordValue,
    ): string | null => readCollectionRowCommandPendingState({
        node,
        context,
        pluginId: props.pluginId,
        occurrenceId,
        bindPortableActions: props.bindPortableActions,
        actions: collectionCommandCatalog.actions,
        pendingActions,
    }), [collectionCommandCatalog.actions, occurrenceId, pendingActions, props.bindPortableActions, props.pluginId]);

    const renderField = (node: RecordValue): React.ReactNode => {
        const nodePath = typeof node.path === 'string' ? node.path : 'field';
        const fieldTestID = `plugin-declarative-field:${nodePath}`;
        const control = record(node.control);
        const setting = record(node.setting);
        const settingId = typeof setting?.id === 'string' ? setting.id : null;
        const controlSettingId = typeof control?.settingId === 'string' ? control.settingId : null;
        if (!settingId || settingId !== controlSettingId) return null;

        const fieldId = settingId;
        const binding = readDeclarativeSettingBinding(node);
        const scopedSettings = binding?.scope === 'account'
            ? binding.secret
                ? accountSecretSettings
                : accountSettings
            : binding?.scope === 'daemon'
                ? daemonSettings
                : null;
        const fieldModel: ScopedPluginSettingsFieldModel | null = !binding?.secret
            ? binding?.scope === 'account'
                ? accountFieldModelsByKey.get(fieldId) ?? null
                : binding?.scope === 'daemon'
                    ? daemonFieldModelsByKey.get(fieldId) ?? null
                    : null
            : null;
        const writeCurrentness = binding?.scope === 'daemon'
            && daemonTarget?.kind === 'daemon'
            && props.isDaemonSettingsTargetCurrent
            ? () => props.isDaemonSettingsTargetCurrent!(daemonTarget)
            : undefined;
        const commitSetting = (mutation: ScopedPluginSettingsRecordMutation) => {
            void scopedSettings?.commit({
                fieldId,
                mutation,
                ...(writeCurrentness ? { isCurrent: writeCurrentness } : {}),
            }).then((result) => {
                if (props.accountLifetime?.isCurrent()) presentAccountPluginSecretCleanupWarning(result);
            });
        };
        const settingsState = scopedSettings?.state ?? EMPTY_DECLARATIVE_SCOPED_SETTINGS_STATE;
        const label = localized(node.label);
        // What the setting does is declared once, on the setting; the field may restate it.
        const declaredDescription = record(setting?.descriptor)?.description;
        const description = localized(node.description)
            || (typeof declaredDescription === 'string' ? declaredDescription : '')
            || undefined;
        const value = binding?.secret
            ? readFieldValue(settingsState.drafts, settingsState.values, fieldId)
            : fieldModel?.draft;
        const scopeEnabled = binding?.scope === 'account'
            ? accountSettingsEnabled
            : binding?.scope === 'daemon'
                ? daemonSettingsEnabled
                : false;
        const disabled = !scopeEnabled
            || !binding
            || !settingsState.ready
            || settingsState.writePending
            || (!binding.secret && fieldModel === null);
        // Every declared setting is one Happier settings row: label and description at the start,
        // the control at the end (a switch) or beneath (a field with its actions).
        const settingRowProps = {
            testID: `${fieldTestID}:container`,
            title: label,
            hint: description,
        } as const;
        const stackedControlStyle = { gap: presentationTheme.spacing.small } as const;

        if (binding?.scope === 'daemon' && binding.secret) {
            const declaredField = projectDeclarativeDeclaredField(node, binding, localized);
            if (!declaredField) return null;
            return (
                <PluginSettingDaemonSecretField
                    key={nodePath}
                    pluginId={props.pluginId}
                    field={declaredField}
                    target={daemonTarget?.kind === 'daemon' ? daemonTarget : null}
                    enabled={visible && daemonSettingsEnabled}
                    accountLifetime={props.accountLifetime ?? null}
                    isDaemonTargetCurrent={props.isDaemonSettingsTargetCurrent}
                    lifetimeIdentity={settingsSourceLifetimeIdentity}
                    renderField={(secret) => {
                        const secretDisabled = secret.disabled || secret.saving;
                        const buttonStyle = (state: { disabled?: boolean; pressed?: boolean }) => ({
                            ...DECLARATIVE_BUTTON_GEOMETRY,
                            paddingHorizontal: presentationTheme.spacing.medium,
                            borderRadius: presentationTheme.radii.control,
                            backgroundColor: presentationTheme.colors.accent,
                            opacity: state.disabled ? 0.5 : state.pressed ? motionTokens.press.opacitySubtle : 1,
                        });
                        return (
                            <SchemaFieldRow {...settingRowProps} layout="stacked" disabled={secretDisabled} control={(
                            <View style={stackedControlStyle}>
                                <HappierTextField
                                    testID={fieldTestID}
                                    label={label}
                                    value={secret.value}
                                    disabled={secretDisabled}
                                    secure
                                    theme={presentationTheme}
                                    onChangeText={secret.onChangeText}
                                />
                                <HappierFormActions testID={`${fieldTestID}:actions`}>
                                    {secret.onDelete ? (
                                        <HappierPressable
                                            testID={`plugin-declarative-field-delete:${nodePath}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={`${t('settingsPlugins.secretFieldActions.delete')}: ${label}`}
                                            disabled={secretDisabled}
                                            onPress={secret.onDelete}
                                            style={buttonStyle}
                                        >
                                            <HappierText style={{ color: presentationTheme.colors.onAccent }}>
                                                {t('common.delete')}
                                            </HappierText>
                                        </HappierPressable>
                                    ) : null}
                                    <HappierPressable
                                        testID={`plugin-declarative-field-save:${nodePath}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`${t('common.save')}: ${label}`}
                                        disabled={secretDisabled || !secret.dirty}
                                        onPress={secret.onCommit}
                                        style={buttonStyle}
                                    >
                                        <HappierText style={{ color: presentationTheme.colors.onAccent }}>
                                            {t('common.save')}
                                        </HappierText>
                                    </HappierPressable>
                                </HappierFormActions>
                                {secret.saveErrorMessage ? (
                                    <HappierValidationMessage
                                        testID={`${fieldTestID}:error`}
                                        message={secret.saveErrorMessage}
                                        accessibilityLiveRegion="polite"
                                        theme={presentationTheme}
                                    />
                                ) : null}
                            </View>
                            )} />
                        );
                    }}
                />
            );
        }

        if (control?.kind === 'toggle') {
            return (
                <SchemaFieldRow
                    key={nodePath}
                    {...settingRowProps}
                    layout="inline"
                    disabled={disabled}
                    onPress={disabled ? undefined : () => {
                        void fieldModel?.commit({
                            draft: value !== true,
                            ...(writeCurrentness ? { isCurrent: writeCurrentness } : {}),
                        });
                    }}
                    control={(
                    <HappierToggle
                        testID={fieldTestID}
                        label={label}
                        value={value === true}
                        disabled={disabled}
                        theme={presentationTheme}
                        onChange={(next) => {
                            void fieldModel?.commit({
                                draft: next,
                                ...(writeCurrentness ? { isCurrent: writeCurrentness } : {}),
                            });
                        }}
                    />
                    )}
                />
            );
        }

        if (control?.kind === 'select') {
            return (
                <DeclarativeSettingSelect
                    key={nodePath}
                    optionValues={control.options}
                    nodePath={nodePath}
                    fieldTestID={fieldTestID}
                    row={settingRowProps}
                    localized={localized}
                    value={value}
                    disabled={disabled}
                    theme={presentationTheme}
                    onChange={(draft) => {
                        void fieldModel?.commit({
                            draft,
                            ...(writeCurrentness ? { isCurrent: writeCurrentness } : {}),
                        });
                    }}
                />
            );
        }

        if (control?.kind !== 'text' && control?.kind !== 'number' && control?.kind !== 'secret') {
            return null;
        }

        const hasExplicitDraft = binding?.secret === true
            ? Object.prototype.hasOwnProperty.call(settingsState.drafts, fieldId)
            : fieldModel?.dirty === true;
        const draftValue = binding?.secret === true
            ? hasExplicitDraft ? settingsState.drafts[fieldId] : ''
            : fieldModel?.draft ?? '';
        const numberValue = control.kind === 'number'
            && typeof draftValue === 'string'
            && draftValue.trim().length > 0
            ? Number(draftValue)
            : null;
        const isAccountSecret = binding?.scope === 'account' && binding.secret;
        const canSave = !disabled
            && (binding?.secret === true ? (!isAccountSecret || hasExplicitDraft) : fieldModel?.dirty === true)
            && (control.kind !== 'number' || (numberValue !== null && Number.isFinite(numberValue)));
        const canDelete = isAccountSecret
            && settingsState.secretStates[fieldId] === 'configured'
            && !disabled;
        const fieldSaveError = fieldModel?.error === 'outcomeUnknown'
            ? t('settingsProviders.errors.mutationOutcomeUnknownDescription')
            : fieldModel?.error === 'failed' ? presentPluginSettingSaveFailure(fieldModel.errorCode) : null;
        const committedValue = control.kind === 'number'
            ? numberValue
            : binding?.secret === true
                ? hasExplicitDraft
                    ? settingsState.drafts[fieldId]
                    : readFieldValue(settingsState.drafts, settingsState.values, fieldId) ?? ''
                : fieldModel?.draft ?? '';
        return (
            <SchemaFieldRow key={nodePath} {...settingRowProps} layout="stacked" disabled={disabled} control={(
            <View style={stackedControlStyle}>
                <HappierTextField
                    testID={fieldTestID}
                    label={label}
                    value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
                    disabled={disabled}
                    keyboardType={control.kind === 'number' ? 'numeric' : 'default'}
                    secure={control.kind === 'secret'}
                    theme={presentationTheme}
                    onChangeText={(next) => {
                        if (binding?.secret === true) {
                            scopedSettings?.setDraft(fieldId, next);
                        } else {
                            fieldModel?.setDraft(next);
                        }
                    }}
                />
                {fieldSaveError ? (
                    <HappierValidationMessage
                        testID={`${fieldTestID}:error`}
                        message={fieldSaveError}
                        accessibilityLiveRegion="polite"
                        theme={presentationTheme}
                    />
                ) : null}
                <HappierFormActions testID={`${fieldTestID}:actions`}>
                    {canDelete ? (
                        <HappierPressable
                            testID={`plugin-declarative-field-delete:${nodePath}`}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('settingsPlugins.secretFieldActions.delete')}: ${label}`}
                            disabled={disabled}
                            onPress={() => commitSetting({ kind: 'delete' })}
                            style={(state) => ({
                                ...DECLARATIVE_BUTTON_GEOMETRY,
                                paddingHorizontal: presentationTheme.spacing.medium,
                                borderRadius: presentationTheme.radii.control,
                                backgroundColor: presentationTheme.colors.accent,
                                opacity: state.disabled ? 0.5 : state.pressed ? motionTokens.press.opacitySubtle : 1,
                            })}
                        >
                            <HappierText style={{ color: presentationTheme.colors.onAccent }}>
                                {t('common.delete')}
                            </HappierText>
                        </HappierPressable>
                    ) : null}
                    <HappierPressable
                        testID={`plugin-declarative-field-save:${nodePath}`}
                        accessibilityRole="button"
                        accessibilityLabel={`${t('common.save')}: ${label}`}
                        disabled={!canSave}
                        onPress={() => {
                            if (
                                control.kind === 'number'
                                && (committedValue === null || !Number.isFinite(committedValue))
                            ) {
                                return;
                            }
                            const parsedCommittedValue = PluginJsonValueV2Schema.safeParse(committedValue);
                            if (!parsedCommittedValue.success) return;
                            if (binding?.secret === true) {
                                commitSetting({ kind: 'set', value: parsedCommittedValue.data });
                            } else {
                                void fieldModel?.commit({
                                    ...(writeCurrentness ? { isCurrent: writeCurrentness } : {}),
                                });
                            }
                        }}
                        style={(state) => ({
                            ...DECLARATIVE_BUTTON_GEOMETRY,
                            paddingHorizontal: presentationTheme.spacing.medium,
                            borderRadius: presentationTheme.radii.control,
                            backgroundColor: presentationTheme.colors.accent,
                            opacity: state.disabled ? 0.5 : state.pressed ? motionTokens.press.opacitySubtle : 1,
                        })}
                    >
                        <HappierText style={{ color: presentationTheme.colors.onAccent }}>
                            {t('common.save')}
                        </HappierText>
                    </HappierPressable>
                </HappierFormActions>
            </View>
            )} />
        );
    };

    const rootCollectionListOwnsScrollViewport = props.embeddedPresentation !== 'content'
        && root?.kind === 'collectionList';
    const renderCollectionList = (node: RecordValue): React.ReactNode => {
        const accessibilityLabel = localized(node.label);
        // A portable model has a declared identity without a daemon occurrence.
        return (
            <DeclarativeCollectionList
                key={typeof node.path === 'string' ? node.path : 'root'}
                pluginId={props.pluginId}
                modelGeneration={occurrenceId ?? qualifiedId}
                node={node}
                accountLifetime={props.accountLifetime ?? null}
                dataClient={props.dataClient ?? null}
                presentationTheme={presentationTheme}
                minimumTouchTarget={minimumTouchTarget}
                {...(accessibilityLabel ? { accessibilityLabel } : {})}
                ownsScrollViewport={rootCollectionListOwnsScrollViewport && node === root}
                resolveRowCommands={resolveCollectionRowCommands}
                getRowCommandState={getCollectionRowCommandState}
            />
        );
    };

    let renderContext!: DeclarativeNodeRenderContext;
    const renderTargetedSurface = (node: RecordValue): React.ReactNode => {
        const fallback = record(node.fallback);
        const fallbackNode = fallback
            ? renderDeclarativeNode(fallback, { ...renderContext, renderTargetedSurface: undefined })
            : null;
        const mounted = props.renderTargetedSurface?.(node, fallbackNode);
        if (mounted !== null && mounted !== undefined) {
            return mounted;
        }
        // An embedded child, unavailable exact mount, or unsupported renderer
        // has no active target bridge. Its source still gets the declared state
        // fallback without creating an ancestry registry or resolving another
        // current contributor from immutable document bytes.
        if (props.reportUnsupportedNestedTargetedSurface) {
            return (
                <UnsupportedNestedTargetedSurfaceFallback
                    fallback={fallbackNode}
                    reportUnsupportedNestedTargetedSurface={props.reportUnsupportedNestedTargetedSurface}
                />
            );
        }
        return fallbackNode;
    };
    renderContext = {
        registerShownTable,
        colors: theme.colors,
        presentationTheme,
        widgetPresentation,
        localize: localized,
        direction: props.environment?.localization.direction,
        contrast: props.contrast,
        minimumTouchTarget,
        useSharedSpinner: props.useSharedSpinner,
        stateLine,
        ...(props.interactionEnabled && props.readTablePage ? { tablePaging: {
            read: props.readTablePage,
            more: t('widgetDefinition.moreInSource'),
            loadMore: t('common.loadMore'),
            failed: error => {
                const failure = resolvePluginSurfaceStatePresentation({
                    state: 'failedRetry',
                    reasonCode: error.code,
                    diagnostics: error.diagnostics,
                    failureCause: error.failureCause,
                });
                return failure.card?.reason ?? failure.card?.title ?? t('common.error');
            },
        } } : {}),
        resolveAction,
        renderField,
        renderFieldGroup: ({ key, title, description, children }) => (
            <ItemGroup key={key} testID={`plugin-declarative-settings-section:${key}`} title={title} description={description}>
                {children}
            </ItemGroup>
        ),
        renderCollectionList,
        renderTargetedSurface,
        renderWidgetArea(node) {
            const area = typeof node.area === 'string' ? node.area : null;
            const context = record(node.context) ?? {};
            if (!area || !props.renderWidgetArea) return null;
            return <React.Fragment key={String(node.path)}>{props.renderWidgetArea({ area, context, testID: `plugin-declarative-widget-area:${String(node.path)}` })}</React.Fragment>;
        },
        renderDragNode(node, children) {
            const reference = record(node.kind === 'dragSource' ? node.source : node.target);
            const identity = PluginContributionIdentityV1Schema.safeParse(reference?.identity);
            if (!identity.success || reference?.occurrenceId !== occurrenceId || identity.data.pluginId !== props.pluginId
                || reference?.qualifiedId !== buildQualifiedPluginContributionKey(identity.data)) return children;
            const key = buildQualifiedPluginContributionKey(identity.data);
            if (node.kind === 'dragSource') {
                const value = PluginJsonValueV2Schema.safeParse(node.reference);
                return value.success && admittedModel?.dragSources.has(key)
                    ? <DragSource key={String(node.path)} sourceId={identity.data.localId} reference={value.data} organizing={node.organizing === true} testID={`plugin-declarative-drag-source:${String(node.path)}`}>{children}</DragSource>
                    : children;
            }
            const value = node.input === undefined ? undefined : PluginJsonValueV2Schema.safeParse(node.input);
            return admittedModel?.dropTargets.has(key) && (value === undefined || value.success)
                ? <DropTarget key={String(node.path)} targetId={identity.data.localId} input={value?.success ? value.data : undefined} testID={`plugin-declarative-drop-target:${String(node.path)}`}>{children}</DropTarget>
                : children;
        },
    };
    const renderNode = (nodeValue: unknown) => renderDeclarativeNode(nodeValue, renderContext);

    const rootTargetedSurface = root?.kind === 'targetedSurface'
        ? record(root.surface)
        : null;
    const rootOwnsFlexViewport = rootCollectionListOwnsScrollViewport
        || rootTargetedSurface?.presentation === 'fill';
    const rootOwnsScroll = props.embeddedPresentation !== 'content'
        && rootTargetedSurface?.presentation !== 'fill'
        && !rootCollectionListOwnsScrollViewport;

    if (!visible || !root) return null;
    const documentSourceState = props.documentSourcePresentation?.presentation.state;
    // A refresh keeps the last body and says nothing; only a failed or stale source speaks.
    const documentSourceNotice = documentSourceState === 'refreshing'
        ? null
        : props.documentSourcePresentation?.presentation.contentNotice ?? null;
    const documentSourceAction = props.documentSourcePresentation?.action;
    const recovery = documentSourceAction && { ...documentSourceAction, testID: 'plugin-declarative-document-source-retry' };
    const body = (
        <>
            {settingsError ? (
                <HappierValidationMessage
                    testID="plugin-declarative-settings-error"
                    message={t(
                        settingsError === 'outcomeUnknown'
                            ? 'settingsProviders.errors.mutationOutcomeUnknownDescription'
                            : settingsError === 'unavailable'
                                ? 'common.unavailable'
                                : 'common.error',
                    )}
                    accessibilityLiveRegion="polite"
                    theme={presentationTheme}
                />
            ) : null}
            {documentSourceNotice ? (
                <View testID={`plugin-declarative-document-source-status:${documentSourceState}`}>
                    {documentSourceState === 'failedRetry' || documentSourceState === 'unavailable' ? (
                        <SurfaceStateCard
                            testID={documentSourceState === 'failedRetry' ? 'plugin-declarative-document-source-error' : undefined}
                            kind={documentSourceState === 'failedRetry' ? 'error' : 'unavailable'}
                            accessibilitySemantics={documentSourceState === 'failedRetry' ? 'alert' : 'status'}
                            size="line"
                            title={documentSourceNotice.title}
                            reason={documentSourceNotice.reason}
                            action={recovery}
                        />
                    ) : (
                        <SurfaceFreshnessLine
                            reason={documentSourceNotice.reason}
                            busy={documentSourceState === 'loading'}
                            action={documentSourceState === 'loading' ? undefined : recovery}
                        />
                    )}
                </View>
            ) : null}
            {documentError && !documentSourceNotice && recovery ? (
                <>
                    <SurfaceStateCard kind="error" size="line" accessibilitySemantics="alert"
                        title={localized(documentError.title)} reason={localized(documentError.description) || undefined}
                        action={recovery} />
                    {rootChildren ? renderNode({ ...root, children: rootChildren.slice(1) }) : null}
                </>
            ) : renderNode(root)}
        </>
    );
    const renderedSurface = (
        <PluginSurfaceInteractionBoundary
            surfaceId={`declarative:${props.pluginId}:${qualifiedId}`}
            snapshotTitle={localized(root.title) || qualifiedId}
            enabled={props.interactionEnabled}
            focusEligible={props.focusEligible}
        >
            {props.embeddedPresentation === 'content' ? (
                <View testID="plugin-declarative-surface-embedded-content">
                    {body}
                </View>
            ) : (
                <HappierScreen testID="plugin-declarative-surface">
                    {rootOwnsScroll ? (
                        <HappierScrollArea contentContainerStyle={{ gap: theme.space.s12 }}>
                            {body}
                        </HappierScrollArea>
                    ) : (
                        <View
                            testID="plugin-declarative-surface-fill"
                            style={rootOwnsFlexViewport ? { flex: 1, minWidth: 0 } : undefined}
                        >
                            {body}
                        </View>
                    )}
                </HappierScreen>
            )}
        </PluginSurfaceInteractionBoundary>
    );
    return props.environment
        ? <HappierUiEnvironmentProviderWithPresentationActivity
            environment={props.environment}
            presentationActive={hostActivelyViewed && props.interactionEnabled && props.focusEligible !== false}
        >
            {renderedSurface}
        </HappierUiEnvironmentProviderWithPresentationActivity>
        : renderedSurface;
}
