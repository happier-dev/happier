import type { LeveledSettingDescriptorV1, LeveledSettingTargetV1 } from '../../../teams/leveledSettingsV1.js';
import { PluginContributionLocalIdSchema } from '../../contributionIdentity.js';
import { PluginIdSchema } from '../../pluginId.js';
import { PluginJsonSchemaV2Schema } from '../jsonSchema.js';
import {
    PluginSettingFieldIdV2Schema,
    PluginSettingsContributionV2Schema,
    PluginSettingsScopeV1Schema,
    type PluginSettingFieldV2,
    type PluginSettingsContributionV2,
} from '../settings.js';
import { cloneStrictPluginJsonValue } from '../../actions/protocolComposableSchema.js';
import { PluginJsonValueV2Schema, resolvePluginLocalizedStringV2Text, type PluginJsonValueV2 } from '../publicTypes.js';
import type { PluginDeclarativeProjectedSettingsFieldV1 } from './declarativeProjectedModelV1.js';

export class PluginUiDeclarationProjectionErrorV1 extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
    }
}
export type StablePluginSettingsIdentity = Readonly<{
    pluginId: string;
    qualifiedId: string;
}>;
type ProjectedSettingsFieldDescriptorV1 = PluginDeclarativeProjectedSettingsFieldV1['descriptor'];
export type PluginUiSettingsFieldDescriptorV1 = Omit<ProjectedSettingsFieldDescriptorV1, 'secret' | 'default' | 'levels' | 'options'> & (
    (Readonly<{ secret?: false }> & Pick<ProjectedSettingsFieldDescriptorV1, 'default' | 'levels' | 'options'>)
    | Readonly<{ secret: true; default?: never; levels?: never; options?: never }>
);
export type StablePluginSettingsField = Omit<PluginDeclarativeProjectedSettingsFieldV1, 'descriptor'> & Readonly<{
    descriptor: PluginUiSettingsFieldDescriptorV1;
}>;
export type StablePluginSettingsScope = PluginSettingsContributionV2['scope'];
export type StablePluginSettingsModel = Readonly<{
    identity: StablePluginSettingsIdentity;
    scope: StablePluginSettingsScope;
    descriptors: readonly PluginUiSettingsFieldDescriptorV1[];
    fields: readonly StablePluginSettingsField[];
}>;
function projectionError(code: string, message: string): PluginUiDeclarationProjectionErrorV1 {
    return new PluginUiDeclarationProjectionErrorV1(code, message);
}
function clonePlainData<T>(value: T, path = 'value'): T {
    try {
        return cloneStrictPluginJsonValue(value, path) as T;
    } catch (error) {
        throw projectionError('plugin_settings_invalid_plain_data', error instanceof Error ? error.message : path);
    }
}

function localizedText(value: string | Readonly<{ key: string; fallback: string }>): string {
    return resolvePluginLocalizedStringV2Text(value);
}

function normalizeTarget(
    pluginId: string,
    target: PluginSettingsContributionV2['target'],
): PluginDeclarativeProjectedSettingsFieldV1['descriptor']['target'] {
    if (target.kind === 'plugin') return Object.freeze({ kind: 'plugin' });
    const agent = typeof target.agent === 'string'
        ? { pluginId, localId: target.agent }
        : target.agent;
    return Object.freeze({
        kind: 'agent',
        agent: Object.freeze({ pluginId: agent.pluginId, localId: agent.localId }),
    });
}

function descriptorForField(
    contribution: PluginSettingsContributionV2,
    field: PluginSettingFieldV2,
    pluginId: string,
): PluginUiSettingsFieldDescriptorV1 {
    const schema = PluginJsonSchemaV2Schema.parse(clonePlainData(field.schema));
    const base = {
        id: field.id,
        title: localizedText(field.title),
        ...(field.description ? { description: localizedText(field.description) } : {}),
        target: normalizeTarget(pluginId, contribution.target),
        scope: contribution.scope,
        schema,
    };
    if (isSecretSettingField(field)) return Object.freeze({ ...base, secret: true as const });
    const options = field.levels && field.presentation?.options?.map(option => Object.freeze({
        value: clonePlainData(option.value),
        title: localizedText(option.title),
        ...(option.description ? { description: localizedText(option.description) } : {}),
    }));
    if (field.levels) {
        Object.freeze(field.levels.places);
        Object.freeze(field.levels);
    }
    return Object.freeze({
        ...base,
        ...(field.default === undefined ? {} : { default: clonePlainData(field.default) }),
        ...(field.levels ? { levels: field.levels } : {}),
        ...(options ? { options: Object.freeze(options) } : {}),
    });
}

function isSecretSettingField(field: PluginSettingFieldV2): boolean {
    return field.secret === true || (field.secret !== undefined && field.secret !== false);
}

function qualifiedSettingsId(pluginId: string, scope: StablePluginSettingsScope): string {
    return `${pluginId}/settings/${scope}`;
}

export function buildPluginSettingsFieldQualifiedId(params: Readonly<{
    pluginId: string; scope: StablePluginSettingsScope; contributionId: string; fieldId: string;
}>): string {
    const root = qualifiedSettingsId(params.pluginId, params.scope);
    return `${root}/${encodeURIComponent(params.contributionId)}/fields/${encodeURIComponent(params.fieldId)}`;
}

export function parsePluginSettingsFieldQualifiedId(id: string): Readonly<{
    pluginId: string; scope: StablePluginSettingsScope; contributionId: string; fieldId: string;
}> | null {
    const parts = id.split('/');
    const [pluginId, settings, scope, contribution, fields, field] = parts;
    if (parts.length !== 6 || !pluginId || settings !== 'settings' || fields !== 'fields' || !contribution || !field
        || !PluginIdSchema.safeParse(pluginId).success) return null;
    const parsedScope = PluginSettingsScopeV1Schema.safeParse(scope);
    if (!parsedScope.success) return null;
    try {
        const contributionId = decodeURIComponent(contribution);
        const fieldId = decodeURIComponent(field);
        const parts = { pluginId, scope: parsedScope.data, contributionId, fieldId };
        if (!PluginContributionLocalIdSchema.safeParse(contributionId).success
            || !PluginSettingFieldIdV2Schema.safeParse(fieldId).success
            || id !== buildPluginSettingsFieldQualifiedId(parts)) return null;
        return parts;
    } catch {
        return null;
    }
}

/** Project only declared work settings, using the value compiler of the consuming boundary. */
export function projectPluginLeveledSettingDescriptorV1(
    field: Readonly<{ descriptor: Pick<StablePluginSettingsField['descriptor'], 'levels' | 'schema' | 'default'> }>,
    compile: (schema: object) => (value: unknown) => boolean,
): LeveledSettingDescriptorV1<PluginJsonValueV2 | undefined> | undefined {
    const { default: defaultValue, levels, schema } = field.descriptor;
    if (!levels) return undefined;
    try {
        const validate = compile(schema);
        if (defaultValue !== undefined && !validate(defaultValue)) return undefined;
        const settingsTargets: LeveledSettingTargetV1[] = [];
        for (const place of levels.places) {
            if (place !== 'preset') settingsTargets.push(place);
        }
        return {
            scope: levels.scope,
            settingsTargets,
            ...(levels.scope === 'agent' && levels.places.includes('preset') ? { sessionStartTargets: ['preset'] as const } : {}),
            defaultValue,
            read(value) {
                const parsed = PluginJsonValueV2Schema.safeParse(value);
                return parsed.success && validate(parsed.data) ? { ok: true, value: parsed.data } : { ok: false };
            },
        };
    } catch {
        return undefined;
    }
}

export function createStablePluginSettingsModel(params: Readonly<{
    pluginId: string;
    contribution?: PluginSettingsContributionV2;
    contributions?: readonly PluginSettingsContributionV2[];
}>): StablePluginSettingsModel {
    const pluginId = PluginIdSchema.parse(params.pluginId);
    if ((params.contribution === undefined) === (params.contributions === undefined)) {
        throw projectionError(
            'plugin_settings_declaration_invalid',
            `Plugin settings declarations for '${pluginId}' are invalid`,
        );
    }
    const inputContributions = params.contributions ?? [params.contribution!];
    if (inputContributions.length === 0) {
        throw projectionError('plugin_settings_declaration_invalid', `Plugin settings declarations for '${pluginId}' are empty`);
    }
    const contributions = inputContributions.map((input, index) => {
        const plainContribution = clonePlainData(input, `contributions[${index}]`);
        if (!PluginSettingsContributionV2Schema.safeParse(plainContribution).success) {
            throw projectionError(
                'plugin_settings_declaration_invalid',
                `Plugin settings declaration for '${pluginId}' is invalid`,
            );
        }
        // Keep the accessor-free clone rather than Zod's reconstructed objects so JSON keys such
        // as `__proto__` retain exact own-property semantics after validation.
        return plainContribution;
    });
    const scope = contributions[0]!.scope;
    if (contributions.some((contribution) => contribution.scope !== scope)) {
        throw projectionError(
            'plugin_settings_scope_mixed',
            `Plugin settings declarations for '${pluginId}' span multiple persistence scopes`,
        );
    }
    const identity = Object.freeze({
        pluginId,
        qualifiedId: qualifiedSettingsId(pluginId, scope),
    });
    const fieldIds = new Set<string>();
    const fields = contributions.flatMap((contribution) => contribution.fields.map((field): StablePluginSettingsField => {
        const qualifiedId = buildPluginSettingsFieldQualifiedId({ pluginId, scope, contributionId: contribution.id, fieldId: field.id });
        if (fieldIds.has(field.id)) {
            throw projectionError(
                'plugin_settings_field_id_conflict',
                `Plugin setting '${field.id}' is declared by multiple settings contributions for '${pluginId}'`,
            );
        }
        fieldIds.add(field.id);
        return Object.freeze({
            id: field.id,
            contributionId: contribution.id,
            qualifiedId,
            descriptor: descriptorForField(contribution, field, pluginId),
        });
    }));
    const model: StablePluginSettingsModel = Object.freeze({
        identity,
        scope,
        descriptors: Object.freeze(fields.map((field) => field.descriptor)),
        fields: Object.freeze(fields),
    });
    return model;
}

/**
 * Builds one independent model per natural Settings scope.  This is the
 * canonical partition point: callers cannot flatten Account and daemon
 * values into one revision, record, or watch stream.
 */
export function createStablePluginSettingsModels(params: Readonly<{
    pluginId: string;
    contributions: readonly PluginSettingsContributionV2[];
}>): ReadonlyMap<StablePluginSettingsScope, StablePluginSettingsModel> {
    const pluginId = PluginIdSchema.parse(params.pluginId);
    const byScope = new Map<StablePluginSettingsScope, PluginSettingsContributionV2[]>();

    for (const contribution of params.contributions) {
        const group = byScope.get(contribution.scope) ?? [];
        group.push(contribution);
        byScope.set(contribution.scope, group);
    }

    return new Map(
        [...byScope.entries()].map(([scope, contributions]) => [
            scope,
            createStablePluginSettingsModel({ pluginId, contributions }),
        ]),
    );
}
