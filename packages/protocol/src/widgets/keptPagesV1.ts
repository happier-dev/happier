import { lazyZodSchema } from '../lazyZodSchema.js';
import { SessionSurfaceItemIdSchema } from '../sessions/board/ids.js';
import { VoiceTrackedSessionAddressV1Schema } from '../sessions/follow/voiceTrackedSessionAddressV1.js';
import { z } from '../zodRuntimePolicy.js';
import type { WidgetInputDescriptorV1 } from './widgetInputAdmissionV1.js';
import { WidgetSurfaceRefV1Schema, type WidgetInputBindingsV1, type WidgetInstanceV1, type WidgetSurfaceRefV1 } from './widgetInstanceV1.js';
import { flattenWidgetLayoutWidgetsV1, type WidgetLayoutItemV1 } from './widgetLayoutItemV1.js';
import { WIDGET_SIZE_POLICY_V1 } from './widgetPresentationV1.js';

const keptPagesOwner = { kind: 'corePage', pageId: 'overview', area: 'kept' } as const;

export function isKeptPagesSurfaceV1({ owner }: WidgetSurfaceRefV1): boolean {
    return owner.kind === keptPagesOwner.kind && owner.pageId === keptPagesOwner.pageId && owner.area === keptPagesOwner.area;
}

const keptPageDefinition = { kind: 'builtin', id: 'session_page' } as const;
const instanceIdPrefix = `${keptPageDefinition.id}:`;
export const KEPT_PAGE_VISIBILITY_PATH_V1 = 'kept';
export const KEPT_PAGE_ARRANGEMENT_PATH_V1 = 'arrangement';

const KeptPageArrangementV1Schema = lazyZodSchema(() => z.strictObject({
    order: z.array(z.string().check(z.minLength(1))),
    takenOut: z.array(z.string().check(z.minLength(1))),
}));
export type KeptPageArrangementV1 = Readonly<{
    order: readonly string[];
    takenOut: readonly string[];
}>;

const KeptPageAddressSchema = lazyZodSchema(() => z.tuple([
    VoiceTrackedSessionAddressV1Schema.shape.serverId,
    VoiceTrackedSessionAddressV1Schema.shape.sessionId,
    SessionSurfaceItemIdSchema,
]));
type KeptPageAddressV1 = Readonly<{ serverId: string; sessionId: string; itemId: string }>;
export type KeptPageEntryV1 = KeptPageAddressV1 & Readonly<{ id: string; kept: boolean; arrangement?: KeptPageArrangementV1 }>;

export function buildKeptPagesSurfaceV1(scope: Readonly<{ serverId: string; accountId: string }>): WidgetSurfaceRefV1 {
    return WidgetSurfaceRefV1Schema.parse({ serverId: scope.serverId, accountId: scope.accountId, owner: keptPagesOwner });
}

export function keptPageVisibilityBindingsV1(kept: boolean): WidgetInputBindingsV1 {
    return { [KEPT_PAGE_VISIBILITY_PATH_V1]: { kind: 'value', value: kept } };
}

export function keptPageArrangementBindingsV1(arrangement: KeptPageArrangementV1 | null): WidgetInputBindingsV1 {
    return { [KEPT_PAGE_ARRANGEMENT_PATH_V1]: { kind: 'value', value: arrangement
        ? { order: [...arrangement.order], takenOut: [...arrangement.takenOut] } : null } };
}

export function buildKeptPageInstanceV1(address: KeptPageAddressV1, kept = true): WidgetInstanceV1 | null {
    const parsed = KeptPageAddressSchema.safeParse([address.serverId, address.sessionId, address.itemId]);
    if (!parsed.success) return null;
    return { v: 1, id: instanceIdPrefix + JSON.stringify(parsed.data), definition: keptPageDefinition, bindings: keptPageVisibilityBindingsV1(kept) };
}

function readKeptPageAddress(instance: WidgetInstanceV1, surface: WidgetSurfaceRefV1): KeptPageAddressV1 | null {
    if (instance.definition.kind !== keptPageDefinition.kind || instance.definition.id !== keptPageDefinition.id
        || !instance.id.startsWith(instanceIdPrefix)) return null;
    const encoded = instance.id.slice(instanceIdPrefix.length);
    let value: unknown;
    try { value = JSON.parse(encoded); } catch { return null; }
    const parsed = KeptPageAddressSchema.safeParse(value);
    if (!parsed.success || parsed.data[0] !== surface.serverId || JSON.stringify(parsed.data) !== encoded) return null;
    const [serverId, sessionId, itemId] = parsed.data;
    return { serverId, sessionId, itemId };
}

/** Read the stored layout's projection in its own order, skipping entries this client cannot interpret. */
export function readKeptPageEntriesV1({ surface, items }: Readonly<{
    surface: WidgetSurfaceRefV1;
    items: readonly WidgetLayoutItemV1[];
}>): readonly KeptPageEntryV1[] {
    if (!isKeptPagesSurfaceV1(surface)) return [];
    return flattenWidgetLayoutWidgetsV1(items).flatMap(({ instance }) => {
        const address = readKeptPageAddress(instance, surface);
        const kept = instance.bindings[KEPT_PAGE_VISIBILITY_PATH_V1];
        if (!address || kept?.kind !== 'value' || typeof kept.value !== 'boolean') return [];
        const arrangement = instance.bindings[KEPT_PAGE_ARRANGEMENT_PATH_V1];
        const parsed = KeptPageArrangementV1Schema.safeParse(arrangement?.kind === 'value' ? arrangement.value : undefined);
        return [{ ...address, id: instance.id, kept: kept.value, ...(parsed.success ? { arrangement: parsed.data } : {}) }];
    });
}

const keptPagePlacement: WidgetInputDescriptorV1 = {
    sizeDeclaration: { sizes: [...WIDGET_SIZE_POLICY_V1.corePage.sizes], defaultSize: WIDGET_SIZE_POLICY_V1.corePage.defaultSize },
    inputs: { fields: [
        { path: KEPT_PAGE_VISIBILITY_PATH_V1, title: KEPT_PAGE_VISIBILITY_PATH_V1, widget: 'boolean', contextMode: 'own', required: true },
        { path: KEPT_PAGE_ARRANGEMENT_PATH_V1, title: KEPT_PAGE_ARRANGEMENT_PATH_V1, widget: 'json', contextMode: 'own' },
    ] },
    inputSchema: {
        type: 'object',
        required: [KEPT_PAGE_VISIBILITY_PATH_V1],
        properties: {
            [KEPT_PAGE_VISIBILITY_PATH_V1]: { type: 'boolean' },
            [KEPT_PAGE_ARRANGEMENT_PATH_V1]: { anyOf: [{ type: 'null' }, {
                type: 'object', additionalProperties: false, required: ['order', 'takenOut'],
                properties: {
                    order: { type: 'array', items: { type: 'string', minLength: 1 } },
                    takenOut: { type: 'array', items: { type: 'string', minLength: 1 } },
                },
            }] },
        },
    },
};

/** This placement-only definition is reachable through the personal layout's existing Actions. */
export function readKeptPagePlacementDescriptorV1(surface: WidgetSurfaceRefV1, instance: WidgetInstanceV1): WidgetInputDescriptorV1 | null {
    return isKeptPagesSurfaceV1(surface) && readKeptPageAddress(instance, surface) ? keptPagePlacement : null;
}
