import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { SESSION_MODEL_SET_ACTION_ID_V1, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 } from '../actions/actionIds.js';
import { parseSessionModelCatalogV1 } from '../sessions/metadata/sessionModelCatalogV1.js';
import { SessionOwnerMetadataV1Schema } from '../sessions/metadata/sessionMetadataSchemasV1.js';
import { isApiTokenGrantActionAllowedV1, type ApiTokenGrantV1 } from '../auth/apiTokenGrant.js';
import { SessionModelSetResultV1Schema } from '../sessions/control/modelTransitionV1.js';
import { parseSessionPermissionModeAlias } from '../sessions/metadata/sessionPermissionModes.js';

/** The input consumed by the existing Session model/config-option readers, never a complete owner view. */
export const ComposerOptionsInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.pick(SessionOwnerMetadataV1Schema.shape.runtime._zod.def.innerType, {
    sessionModelsV1: true,
    acpSessionModelsV1: true,
    modelSelectionIntentV1: true,
    modelSelectionIntentV2: true,
    modelOverrideV1: true,
    sessionConfigOptionOverridesV1: true,
    acpConfigOptionOverridesV1: true,
    sessionConfigOptionsV1: true,
    acpConfigOptionsV1: true,
    permissionMode: true,
    permissionModeUpdatedAt: true,
})));

export type ComposerOptionsInputV1 = z.infer<typeof ComposerOptionsInputV1Schema>;

export const SESSION_COMPOSER_OPTIONS_SOURCE_ID_V1 = 'sessions.composer.available';

export function isSessionComposerOptionsRequestV1(input: { actionId?: unknown; fieldPath?: unknown; optionsSourceId?: unknown }): boolean {
    return input.optionsSourceId === SESSION_COMPOSER_OPTIONS_SOURCE_ID_V1
        && ((input.actionId === SESSION_MODEL_SET_ACTION_ID_V1 && input.fieldPath === 'modelId')
            || (input.actionId === SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 && input.fieldPath === 'permissionMode'));
}

/** Some Agents offer their models as an ordinary option. It belongs to the model choice, and so does what was picked in it. */
function omitModelConfigOptions(options: ComposerOptionsInputV1): ComposerOptionsInputV1 {
    const { sessionConfigOptionsV1, acpConfigOptionsV1, sessionConfigOptionOverridesV1, acpConfigOptionOverridesV1, ...rest } = options;
    const modelIds = new Set(['model']);
    for (const catalog of [sessionConfigOptionsV1, acpConfigOptionsV1]) for (const { id, name, category } of catalog?.configOptions ?? []) {
        if (id === catalog?.modelConfigOptionId || category === 'model' || id.toLowerCase() === 'model' || name.toLowerCase() === 'model') modelIds.add(id);
    }
    const withoutModel = ({ modelConfigOptionId: _model, ...catalog }: NonNullable<typeof sessionConfigOptionsV1>) =>
        ({ ...catalog, configOptions: catalog.configOptions.filter(({ id }) => !modelIds.has(id)) });
    const withoutPick = (saved: NonNullable<typeof sessionConfigOptionOverridesV1>) =>
        ({ ...saved, overrides: Object.fromEntries(Object.entries(saved.overrides).filter(([id]) => !modelIds.has(id))) });
    return { ...rest,
        ...(sessionConfigOptionsV1 && { sessionConfigOptionsV1: withoutModel(sessionConfigOptionsV1) }),
        ...(acpConfigOptionsV1 && { acpConfigOptionsV1: withoutModel(acpConfigOptionsV1) }),
        ...(sessionConfigOptionOverridesV1 && { sessionConfigOptionOverridesV1: withoutPick(sessionConfigOptionOverridesV1) }),
        ...(acpConfigOptionOverridesV1 && { acpConfigOptionOverridesV1: withoutPick(acpConfigOptionOverridesV1) }),
    };
}

/** Select before parsing: unrelated owner metadata never enters the transported projection. */
export function projectComposerOptionsInputV1(metadata: unknown, grant?: ApiTokenGrantV1 | null): ComposerOptionsInputV1 {
    const record = metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata)
        ? metadata as Record<string, unknown>
        : {};
    const projected: Record<string, unknown> = {};
    for (const key of Object.keys(ComposerOptionsInputV1Schema.shape)) {
        if (grant !== undefined) {
            const control = key === 'permissionMode' || key === 'permissionModeUpdatedAt' ? 'session.permission_mode.set'
                : key === 'modelOverrideV1' || key === 'modelSelectionIntentV1' || key === 'modelSelectionIntentV2' || key === 'sessionModelsV1' || key === 'acpSessionModelsV1'
                    ? 'session.model.set' : null;
            if (control && (!grant || !isApiTokenGrantActionAllowedV1(grant, control))) continue;
        }
        const value = key === 'sessionModelsV1' || key === 'acpSessionModelsV1'
            ? parseSessionModelCatalogV1(record[key]) ?? undefined
            : record[key];
        if (value !== undefined) projected[key] = value;
    }
    const options = ComposerOptionsInputV1Schema.parse(projected);
    return grant === undefined || (grant && isApiTokenGrantActionAllowedV1(grant, 'session.model.set')) ? options : omitModelConfigOptions(options);
}

/** Acknowledged control facts replace only this bound Session's in-memory projection. */
export function applyComposerControlAcknowledgementV1(input: Readonly<{
    sessionId: string;
    options: ComposerOptionsInputV1;
    actionId: string;
    result: unknown;
}>): ComposerOptionsInputV1 {
    const result = input.result !== null && typeof input.result === 'object' && !Array.isArray(input.result)
        ? input.result as Record<string, unknown> : null;
    if (result?.ok !== true || result.sessionId !== input.sessionId) return input.options;
    if (input.actionId === 'session.permission_mode.set') {
        const mode = typeof result.permissionMode === 'string' ? parseSessionPermissionModeAlias(result.permissionMode) : null;
        if (!mode || typeof result.updatedAt !== 'number' || !Number.isFinite(result.updatedAt) || result.updatedAt < 0) return input.options;
        return ComposerOptionsInputV1Schema.parse({ ...input.options, permissionMode: mode, permissionModeUpdatedAt: result.updatedAt });
    }
    if (input.actionId !== 'session.model.set') return input.options;
    const parsed = SessionModelSetResultV1Schema.safeParse(result);
    if (!parsed.success) return input.options;
    const model = parsed.data;
    if (model.status === 'intent_updated' && 'ref' in model.selection) {
        const { modelOverrideV1: _legacyOverride, modelSelectionIntentV1: _previousIntent, ...options } = input.options;
        return ComposerOptionsInputV1Schema.parse({ ...options, modelSelectionIntentV2: model.selection });
    }
    // Applied V1 tuples do not identify a Team resource. The pushed owner
    // projection supplies current source identity; this acknowledgement cannot replace it.
    if (model.status !== 'intent_updated' && input.options.modelSelectionIntentV2) return input.options;
    const selection = model.status === 'intent_updated'
        ? model.selection
        : model.activeSelection;
    if (!selection) return input.options;
    // Active acknowledgements have no intent clock. Retain the existing clock rather
    // than inventing a local timestamp; an armed result reports the still-active model.
    const updatedAt = model.status === 'intent_updated' ? model.updatedAt
        : input.options.modelSelectionIntentV1?.updatedAt ?? input.options.modelOverrideV1?.updatedAt ?? 0;
    const { modelOverrideV1: _legacyOverride, modelSelectionIntentV2: _previousIntent, ...options } = input.options;
    return ComposerOptionsInputV1Schema.parse({ ...options, modelSelectionIntentV1: { v: 1, selection, updatedAt } });
}
