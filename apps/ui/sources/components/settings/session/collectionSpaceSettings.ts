import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { log } from '@/log';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { COLLECTION_ENTITY_KINDS_V1, CollectionSpaceSelectionValueV1Schema, getDefaultCollectionSpaceIdV1, reduceCollectionSpacesV1, resolveCollectionSpacesV1, resolveCollectionSpaceSelectionV1,
    type CollectionEntityKindV1, type CollectionSpacesV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { accountSettingsScopeKeySuffix } from '@/sync/domains/settings/scope/accountSettingsScope';
import { builtInSettingUiDeclaration, SETTING_VALUE_UNAVAILABLE,
    type SettingDeclaration, type SettingOperationContext, type SettingsPageDeclaration, type SettingRef } from '@/components/settings/catalog/settingDeclarations';
import { readCollectionSpaceId, readCollectionSpaceSelection, selectCollectionSpace } from '@/sync/domains/session/listing/sessionListSpaces';
import { readBuiltInSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { readCollectionSpaceDefaultV1 } from './collectionSpaceDefaults';
import { COLLECTION_SPACE_KIND_PRESENTATION } from './collectionSpaceKindPresentation';

class SpaceMutationRejected extends Error {}

/** The settings Action and mounted controls submit the same intent to the existing scoped CAS writer. */
export async function invokeCollectionSpaceSetting(entityKind: CollectionEntityKindV1, context: SettingOperationContext) {
    const operation = context.input;
    if (!context.accountScope || !context.isCurrent()) return { status: 'unavailable' as const, reason: 'setting_not_bound' };
    if (operation?.kind !== 'collection_space' || operation.entityKind !== entityKind) return { status: 'unavailable' as const, reason: 'space_entity_mismatch' };
    const mutation = operation.mutation;
    const changesSelection = mutation.op === 'create' || mutation.op === 'delete';
    const defaultId = getDefaultCollectionSpaceIdV1(entityKind);
    const needsDefault = mutation.op === 'resetDefault' || mutation.op === 'edit' && mutation.spaceId === defaultId
        || mutation.op === 'reorder' && (mutation.spaceId === defaultId || mutation.beforeSpaceId === defaultId);
    const defaultSpace = needsDefault
        ? readCollectionSpaceDefaultV1(entityKind, await context.readSettings()) : undefined;
    let accepted: { catalog: CollectionSpacesV1; changed: boolean } | undefined;
    let reason = 'space_not_found';
    try {
        await context.mutateSettings(settings => {
            const reduced = reduceCollectionSpacesV1(settings.collectionSpacesV1, operation, defaultSpace ? { [entityKind]: defaultSpace } : {});
            if (!reduced.ok) {
                if (mutation.op === 'delete' && reduced.reason === 'space_not_found') {
                    // The Home already has the requested state. Its no-op result also refreshes this client.
                    accepted = { catalog: settings.collectionSpacesV1, changed: false };
                    return {};
                }
                reason = reduced.reason;
                throw new SpaceMutationRejected();
            }
            accepted = { catalog: reduced.value, changed: true };
            // The reducer is typed readonly; the catalog's admitted JSON value carries the same shape.
            return { collectionSpacesV1: reduced.value as typeof settings.collectionSpacesV1 };
        }, { rebaseOnConflict: true });
    } catch (error) {
        if (error instanceof SpaceMutationRejected) return { status: 'unavailable' as const, reason };
        throw error;
    }
    if (changesSelection && accepted) {
        const selectedId = readCollectionSpaceId(accountSettingsScopeKeySuffix(context.accountScope), entityKind);
        const nextId = mutation.op === 'create' ? mutation.space.id
            : mutation.op === 'delete' && selectedId === mutation.spaceId ? defaultId : undefined;
        if (nextId !== undefined) {
            // Definition acceptance is the navigation boundary. Never select before CAS or on another device.
            selectCollectionSpace(context.accountScope, entityKind, nextId);
        }
    }
    // Once the definition is gone, its memberships are invisible. Cleanup cannot undo the deletion.
    const execute = context.services?.executeSettingsOwnerAction;
    if (accepted?.changed && entityKind === 'review' && mutation.op === 'delete' && execute && context.actionContext) {
        try {
            const cleanup = await execute({ actionId: 'collection.space.membership.set', input: {
                resourceKind: 'artifact', operation: 'delete_space', spaceId: mutation.spaceId,
            }, context: context.actionContext });
            if (!cleanup.ok) log.log(`Review space membership cleanup failed: ${cleanup.errorCode}`);
            else if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(cleanup.result).success) {
                log.log('Review space membership cleanup is pending approval.');
            }
        } catch {
            log.log('Review space membership cleanup failed.');
        }
    }
    return accepted ? { status: 'completed' as const, value: accepted.catalog as CollectionSpacesV1 & import('@/components/settings/catalog/settingDeclarations').SettingValue }
        : { status: 'unavailable' as const, reason: 'setting_not_bound' };
}

function selectedSpaceDeclaration(entityKind: CollectionEntityKindV1): SettingDeclaration {
    return { storage: { scope: 'local', kind: 'localOwner', access: 'read_write', requiresAccountScope: true,
        read: async (_local, context) => {
            if (!context?.accountScope) return SETTING_VALUE_UNAVAILABLE;
            const settings = await context.readSettings?.();
            const scopeKey = accountSettingsScopeKeySuffix(context.accountScope);
            return { spaceId: resolveCollectionSpaceSelectionV1(readCollectionSpaceSelection(scopeKey, entityKind), scopeKey,
                entityKind, settings ? resolveCollectionSpacesV1(settings.collectionSpacesV1, entityKind) : [], { authoritative: Boolean(settings) }) };
        },
        parse: value => {
            const parsed = CollectionSpaceSelectionValueV1Schema.safeParse(value);
            return parsed.success ? { success: true, value: parsed.data } : { success: false };
        },
        commit: async (_local, value, _write, context) => {
            const selection = CollectionSpaceSelectionValueV1Schema.parse(value);
            if (!context?.accountScope || !context.isCurrent() || !context.readSettings) return SETTING_VALUE_UNAVAILABLE;
            const settings = await context.readSettings();
            if (!resolveCollectionSpacesV1(settings.collectionSpacesV1, entityKind).some(space => space.id === selection.spaceId)) return SETTING_VALUE_UNAVAILABLE;
            selectCollectionSpace(context.accountScope, entityKind, selection.spaceId);
        },
    } };
}
function definitionsDeclaration(entityKind: CollectionEntityKindV1): SettingDeclaration {
    return { operation: { kind: 'invoke', requiresHumanInteraction: false, requiresApproval: false,
        invoke: context => invokeCollectionSpaceSetting(entityKind, context) } };
}

/** Header/settings compositions consume these same refs; no second persistence or Action registry. */
export function collectionSpaceSettingRefs(entityKind: CollectionEntityKindV1): Readonly<{
    spaces: SettingRef; selectedSpace: SettingRef; enabled: SettingRef; masterEnabled: SettingRef; filters: SettingRef;
}> {
    const prefix = entityKind === 'sessionWork' ? 'session' : entityKind;
    const ref = (suffix: string, declaration: SettingDeclaration): SettingRef => {
        const anchor = `${prefix}.list.${suffix}`;
        const metadata = readBuiltInSettingDeclarationV1(anchor)!;
        return { ...builtInSettingUiDeclaration(anchor), ...declaration, anchor, sectionId: metadata.sectionId };
    };
    const filters = ref('filters', { operation: { kind: 'invoke', requiresHumanInteraction: false, requiresApproval: false,
        invoke: async context => context.isCurrent() && await context.openMountedControl?.(`${prefix}.list.filters`)
            ? { status: 'interaction_opened' } : { status: 'unavailable', reason: 'current_ui_command_unavailable' } } });
    return { filters, spaces: ref('spaces', definitionsDeclaration(entityKind)), selectedSpace: ref('selectedSpace', selectedSpaceDeclaration(entityKind)),
        enabled: ref('spacesEnabled', {}), masterEnabled: { ...builtInSettingUiDeclaration('spaces.enabled'),
            anchor: 'spaces.enabled', sectionId: readBuiltInSettingDeclarationV1('spaces.enabled')!.sectionId } };
}
export function collectionSpaceManagementSection(entityKind: CollectionEntityKindV1) {
    const settings = collectionSpaceSettingRefs(entityKind);
    const pageSettings = { spaces: settings.spaces, enabled: settings.enabled,
        ...(entityKind === 'sessionWork' ? { masterEnabled: settings.masterEnabled } : {}) };
    const section = { id: settings.spaces.sectionId, settingAnchors: Object.values(pageSettings).map(setting => setting.anchor) };
    return { settings, pageSettings, section };
}

export const COLLECTION_SPACE_SETTINGS: readonly SettingsPageDeclaration[] = COLLECTION_ENTITY_KINDS_V1.flatMap((entityKind): SettingsPageDeclaration[] => {
    const { settings, pageSettings, section } = collectionSpaceManagementSection(entityKind);
    // Manage spaces is the rows' home: search and the title menu open that entity's page at the same anchors.
    const presentation = COLLECTION_SPACE_KIND_PRESENTATION[entityKind];
    const subpage = { id: 'spaces', route: collectionSpacesManageHref(entityKind), anchors: 'page' as const, titleKey: presentation.manageTitleKey };
    const pageId = presentation.settingsPageId;
    return [{ pageId, subpage, sections: {
        list: { titleKey: 'sessionsList.spacesTitle', settings: pageSettings },
    }, sectionRefs: { list: section },
        settings: { ...pageSettings, selectedSpace: settings.selectedSpace } },
    { pageId, subpage: { id: 'filters', route: presentation.listRoute, titleKey: presentation.listTitleKey, anchors: 'page' },
        sections: { list: { settings: { filters: settings.filters } } },
        sectionRefs: { list: { id: settings.filters.sectionId, settingAnchors: [settings.filters.anchor] } }, settings: { filters: settings.filters } }];
});

/** Manage spaces for one entity (Settings → Sessions → Spaces); every list's title menu opens it. */
export function collectionSpacesManageHref(entityKind: CollectionEntityKindV1): `${typeof SETTINGS_ROUTES.sessionSpaces}?entity=${CollectionEntityKindV1}` {
    return `${SETTINGS_ROUTES.sessionSpaces}?entity=${entityKind}`;
}
