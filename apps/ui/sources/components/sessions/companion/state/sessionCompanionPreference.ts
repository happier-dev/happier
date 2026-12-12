import { SessionCompanionPresentationItemRefV1Schema, SessionCompanionPresentationItemRefV1StoredSchema, SESSION_COMPANION_BUILTIN_ITEM_IDS, type SessionCompanionPresentationItemRefV1 } from '@happier-dev/protocol/sessions/presentation/currentSessionPresentationV1';
import { z } from 'zod/mini';
import type { WidgetExpectedPresentationV1, WidgetInputBindingsV1, WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { UiSurfaceNetworkRequestV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';

/**
 * Session Companion is a viewer/device-local presentation preference: which
 * Session items this person keeps beside Chat, in what order, on which logical
 * edge, at which density.
 *
 * Board references retain shared content authority. Direct instances store their
 * own non-secret inputs locally, never grants, credentials, plugin generation,
 * Session facts or render state — canonical Session,
 * pane and plugin owners remain the content authorities, and removing a
 * Companion reference never removes shared content.
 */
/**
 * First-party items the Companion composes from Session facts it can already read:
 * Summary, the agent's Plan, Changes and Local services. They are references like
 * any other, so people add, reorder and remove them the same way.
 */
export { SESSION_COMPANION_BUILTIN_ITEM_IDS };
export type SessionCompanionBuiltinItemId = (typeof SESSION_COMPANION_BUILTIN_ITEM_IDS)[number];

export type SessionCompanionItemRefV1 = Readonly<SessionCompanionPresentationItemRefV1>;
export type SessionCompanionFrameStyle = NonNullable<SessionCompanionItemRefV1['frameStyle']>;

export type SessionCompanionRemovalGuard = Readonly<{
    expectedInstance: WidgetInstanceV1;
    expectedPresentation?: WidgetExpectedPresentationV1;
}>;

export type SessionCompanionEdge = 'leading' | 'trailing';
export type SessionCompanionDensity = 'compact' | 'comfortable';

export type SessionCompanionPreferenceV1 = Readonly<{
    v: 1;
    visible: boolean;
    collapsed: boolean;
    edge: SessionCompanionEdge;
    density: SessionCompanionDensity;
    items: readonly SessionCompanionItemRefV1[];
}>;

/**
 * The implicit preference for a Session with no stored entry, and the value a
 * stored entry this client cannot read resolves to. Merely opening a Session
 * never writes it.
 */
export const HIDDEN_SESSION_COMPANION_PREFERENCE_V1: SessionCompanionPreferenceV1 = Object.freeze({
    v: 1,
    visible: false,
    collapsed: false,
    edge: 'trailing',
    density: 'compact',
    items: Object.freeze([]) as readonly SessionCompanionItemRefV1[],
});

export const SESSION_SUMMARY_COMPANION_ITEM: SessionCompanionItemRefV1 = Object.freeze({
    kind: 'builtin',
    id: 'session_summary',
});

export const AGENT_PLAN_COMPANION_ITEM: SessionCompanionItemRefV1 = Object.freeze({
    kind: 'builtin',
    id: 'agent_plan',
});

const sessionCompanionItemRefSchema = SessionCompanionPresentationItemRefV1StoredSchema;

const sessionCompanionPreferenceV1Schema = z.object({
    v: z.literal(1),
    visible: z._default(z.boolean(), false),
    collapsed: z._default(z.boolean(), false),
    edge: z.enum(['leading', 'trailing']),
    density: z.enum(['compact', 'comfortable']),
    items: z.array(sessionCompanionItemRefSchema),
});

const sessionCompanionAuthoredPreferenceV1Schema = z.omit(sessionCompanionPreferenceV1Schema, { visible: true, collapsed: true });

/**
 * Entries are admitted independently. One corrupt Session preference must not
 * discard every other Session's preference, and a malformed root must not fail
 * the whole local-settings parse and reset unrelated settings.
 */
type SessionCompanionAuthoredPreferenceV1 = z.infer<typeof sessionCompanionAuthoredPreferenceV1Schema>;

export const SessionCompanionPreferencesV1Schema = z.catch(z.transform((value): Record<string, SessionCompanionAuthoredPreferenceV1> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const admitted: Record<string, SessionCompanionAuthoredPreferenceV1> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        const parsed = sessionCompanionAuthoredPreferenceV1Schema.safeParse(entry);
        if (parsed.success) {
            if (key === '__proto__') {
                Object.defineProperty(admitted, key, {
                    value: parsed.data,
                    enumerable: true,
                    configurable: true,
                    writable: true,
                });
            } else {
                admitted[key] = parsed.data;
            }
        }
    }
    return admitted;
}), {});

export type SessionCompanionPreferencesV1 = z.infer<typeof SessionCompanionPreferencesV1Schema>;

export function sessionCompanionItemKey(item: SessionCompanionItemRefV1): string {
    switch (item.kind) {
        case 'builtin': return `builtin:${item.id}`;
        case 'widget': return `widget:${item.widgetId}`;
        case 'pane': return `pane:${item.paneId}`;
        case 'instance': return `instance:${item.instance.id}`;
    }
}

export function areSessionCompanionItemsEqual(
    first: SessionCompanionItemRefV1,
    second: SessionCompanionItemRefV1,
): boolean {
    return sessionCompanionItemKey(first) === sessionCompanionItemKey(second);
}

const normalizedPreferences = new WeakSet<SessionCompanionPreferenceV1>();
const normalizedByFrozenInput = new WeakMap<object, SessionCompanionPreferenceV1>();
normalizedPreferences.add(HIDDEN_SESSION_COMPANION_PREFERENCE_V1);

function freezeDeep(value: unknown): void {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) freezeDeep(value[i]);
    } else {
        for (const child of Object.values(value)) freezeDeep(child);
    }
    Object.freeze(value);
}

function isDeeplyFrozen(value: unknown): boolean {
    if (!value || typeof value !== 'object') return true;
    if (!Object.isFrozen(value)) return false;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
            if (!isDeeplyFrozen(value[i])) return false;
        }
        return true;
    }
    for (const child of Object.values(value)) {
        if (!isDeeplyFrozen(child)) return false;
    }
    return true;
}

function freezeItems(
    items: readonly SessionCompanionItemRefV1[],
    previousItems: readonly SessionCompanionItemRefV1[] = [],
    alreadyValidated = false,
): readonly SessionCompanionItemRefV1[] {
    const reusable = previousItems.length > 0 ? new Set(previousItems) : null;
    return Object.freeze(items.map((item) => {
        if (reusable?.has(item) && Object.isFrozen(item)) return item;
        if (item.kind === 'instance') {
            if (alreadyValidated) {
                freezeDeep(item.instance);
                return Object.freeze({ ...item });
            }
            return Object.freeze({ ...item, instance: freezeInstance(item.instance) });
        }
        return Object.freeze({ ...item });
    }));
}

function freezeInstance(instance: WidgetInstanceV1): WidgetInstanceV1 {
    // Parse creates an independent canonical JSON graph before freezing it.
    const parsed = SessionCompanionPresentationItemRefV1Schema.parse({ kind: 'instance', instance });
    if (parsed.kind !== 'instance') throw new Error('Expected a Companion widget instance');
    freezeDeep(parsed.instance);
    return parsed.instance;
}

export function areSessionCompanionItemContentsEqual(first: SessionCompanionItemRefV1, second: SessionCompanionItemRefV1): boolean {
    return areSessionCompanionItemsEqual(first, second) && first.frameStyle === second.frameStyle
        && (first.kind !== 'instance' || (second.kind === 'instance' && sameStrictJsonValue(first.instance, second.instance)));
}

/**
 * Resolves one stored entry to the preference this client can act on. An absent,
 * unreadable or newer-version entry resolves to the hidden implicit default.
 * Duplicate references keep their first occurrence so a stale write cannot
 * silently reorder the list.
 */
export function normalizeSessionCompanionPreference(
    stored: unknown,
): SessionCompanionPreferenceV1 {
    if (stored && typeof stored === 'object') {
        if (normalizedPreferences.has(stored as SessionCompanionPreferenceV1)) {
            return stored as SessionCompanionPreferenceV1;
        }
        const cached = normalizedByFrozenInput.get(stored);
        if (cached) return cached;
    }

    const parsed = sessionCompanionPreferenceV1Schema.safeParse(stored);
    if (!parsed.success) return HIDDEN_SESSION_COMPANION_PREFERENCE_V1;

    const seen = new Set<string>();
    const items: SessionCompanionItemRefV1[] = [];
    for (const item of parsed.data.items as readonly SessionCompanionItemRefV1[]) {
        const key = sessionCompanionItemKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(item);
    }

    const normalized: SessionCompanionPreferenceV1 = Object.freeze({
        v: 1,
        visible: parsed.data.visible,
        collapsed: parsed.data.collapsed,
        edge: parsed.data.edge,
        density: parsed.data.density,
        items: freezeItems(items, undefined, true),
    });
    normalizedPreferences.add(normalized);
    if (stored && typeof stored === 'object' && isDeeplyFrozen(stored)) {
        normalizedByFrozenInput.set(stored, normalized);
    }
    return normalized;
}

/** True when this client cannot read a stored entry it must not overwrite on read. */
export function isUnreadableSessionCompanionPreference(stored: unknown): boolean {
    if (stored === undefined) return false;
    if (stored && typeof stored === 'object') {
        if (normalizedPreferences.has(stored as SessionCompanionPreferenceV1) || normalizedByFrozenInput.has(stored)) {
            return false;
        }
    }
    return !sessionCompanionPreferenceV1Schema.safeParse(stored).success;
}

function withItems(
    preference: SessionCompanionPreferenceV1,
    items: readonly SessionCompanionItemRefV1[],
): SessionCompanionPreferenceV1 {
    return Object.freeze({ ...preference, items: freezeItems(items, preference.items) });
}

/**
 * Show the Companion. An explicitly requested item is added when absent; a bare
 * `show()` seeds the default composition only when nothing is selected yet.
 */
export function showSessionCompanion(
    preference: SessionCompanionPreferenceV1,
    item?: SessionCompanionItemRefV1,
): SessionCompanionPreferenceV1 {
    const base = Object.freeze({ ...preference, visible: true, collapsed: false });
    if (item) return addSessionCompanionItem(base, item);
    if (base.items.length > 0) return base;
    return withItems(base, DEFAULT_SHOWN_COMPANION_ITEMS);
}

/**
 * What a bare Show reveals (lab crows B, owner 2026-11-08): the status block, then the row sections. Each is
 * a built-in Companion widget, hideable and reorderable like any other; widgets the person adds follow.
 */
const DEFAULT_SHOWN_COMPANION_ITEMS: readonly SessionCompanionItemRefV1[] = Object.freeze([
    SESSION_SUMMARY_COMPANION_ITEM,
    ...(['environment', 'running', 'usage', 'links'] as const).map((id): SessionCompanionItemRefV1 => Object.freeze({ kind: 'builtin', id })),
]);

/** The header previews the same default content a bare Show will reveal. */
export function resolveSessionCompanionItemCount(input: Readonly<{ visible: boolean; itemCount: number }>): number {
    return !input.visible && input.itemCount === 0 ? DEFAULT_SHOWN_COMPANION_ITEMS.length : input.itemCount;
}

/** Hiding preserves items, order, collapse, density and edge for quick restoration. */
export function hideSessionCompanion(
    preference: SessionCompanionPreferenceV1,
): SessionCompanionPreferenceV1 {
    return Object.freeze({ ...preference, visible: false });
}

export function setSessionCompanionCollapsed(
    preference: SessionCompanionPreferenceV1,
    collapsed: boolean,
): SessionCompanionPreferenceV1 {
    return Object.freeze({ ...preference, collapsed });
}

export function setSessionCompanionEdge(
    preference: SessionCompanionPreferenceV1,
    edge: SessionCompanionEdge,
): SessionCompanionPreferenceV1 {
    return Object.freeze({ ...preference, edge });
}

export function setSessionCompanionDensity(
    preference: SessionCompanionPreferenceV1,
    density: SessionCompanionDensity,
): SessionCompanionPreferenceV1 {
    return Object.freeze({ ...preference, density });
}

function clampInsertIndex(length: number, index: number | undefined): number {
    if (index === undefined || !Number.isFinite(index)) return length;
    return Math.min(Math.max(Math.trunc(index), 0), length);
}

export function addSessionCompanionItem(
    preference: SessionCompanionPreferenceV1,
    item: SessionCompanionItemRefV1,
    index?: number,
): SessionCompanionPreferenceV1 {
    if (preference.items.some((candidate) => areSessionCompanionItemsEqual(candidate, item))) {
        return preference;
    }
    const next = [...preference.items];
    next.splice(clampInsertIndex(next.length, index), 0, item);
    return withItems(preference, next);
}

/**
 * Removing the last item leaves a deliberate empty customization state and hides
 * the card immediately. It never deletes shared content.
 */
export function removeSessionCompanionItem(
    preference: SessionCompanionPreferenceV1,
    item: SessionCompanionItemRefV1,
    guard?: SessionCompanionRemovalGuard,
): SessionCompanionPreferenceV1 {
    if (guard) {
        const nativeIndex = preference.items.findIndex(candidate => areSessionCompanionItemsEqual(candidate, item));
        const current = preference.items[nativeIndex];
        const presentation = guard.expectedPresentation;
        if (item.kind !== 'instance' || current?.kind !== 'instance'
            || !sameStrictJsonValue(current.instance, guard.expectedInstance)
            || (presentation && (presentation.size !== undefined || presentation.tabId !== undefined || presentation.hidden !== undefined
                || presentation.nativeIndex !== nativeIndex
                || presentation.frameStyle !== (current.frameStyle ?? null)))) return preference;
    }
    const next = preference.items.filter((candidate) => !areSessionCompanionItemsEqual(candidate, item));
    if (next.length === preference.items.length) return preference;
    const withRemoved = withItems(preference, next);
    return next.length === 0 ? hideSessionCompanion(withRemoved) : withRemoved;
}

export function moveSessionCompanionItem(
    preference: SessionCompanionPreferenceV1,
    item: SessionCompanionItemRefV1,
    toIndex: number,
): SessionCompanionPreferenceV1 {
    const fromIndex = preference.items.findIndex((candidate) => areSessionCompanionItemsEqual(candidate, item));
    if (fromIndex < 0) return preference;
    const next = [...preference.items];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return preference;
    next.splice(clampInsertIndex(next.length, toIndex), 0, moved);
    return withItems(preference, next);
}

export function areSessionCompanionPreferencesEqual(
    first: SessionCompanionPreferenceV1,
    second: SessionCompanionPreferenceV1,
): boolean {
    if (
        first.visible !== second.visible
        || first.collapsed !== second.collapsed
        || first.edge !== second.edge
        || first.density !== second.density
        || first.items.length !== second.items.length
    ) {
        return false;
    }
    return first.items.every((item, index) => {
        const other = second.items[index];
        return other !== undefined && areSessionCompanionItemContentsEqual(item, other);
    });
}

export function setSessionCompanionInstanceInputs(preference: SessionCompanionPreferenceV1, instanceId: string, bindings: WidgetInputBindingsV1): SessionCompanionPreferenceV1 {
    return updateSessionCompanionInstance(preference, instanceId, (instance) => ({ ...instance, bindings }));
}

export function setSessionCompanionInstanceNetwork(preference: SessionCompanionPreferenceV1, instanceId: string, network: UiSurfaceNetworkRequestV1): SessionCompanionPreferenceV1 {
    return updateSessionCompanionInstance(preference, instanceId, (instance) => ({ ...instance, networkOverride: network }));
}

export function renameSessionCompanionInstance(preference: SessionCompanionPreferenceV1, instanceId: string, displayName: string | null): SessionCompanionPreferenceV1 {
    return updateSessionCompanionInstance(preference, instanceId, (instance) => {
        const { displayName: _previous, ...rest } = instance;
        return displayName === null ? rest : { ...rest, displayName };
    });
}

function updateSessionCompanionInstance(preference: SessionCompanionPreferenceV1, instanceId: string, update: (instance: WidgetInstanceV1) => WidgetInstanceV1): SessionCompanionPreferenceV1 {
    const index = preference.items.findIndex((item) => item.kind === 'instance' && item.instance.id === instanceId);
    const item = preference.items[index];
    if (!item || item.kind !== 'instance') return preference;
    const instance = freezeInstance(update(item.instance));
    if (sameStrictJsonValue(item.instance, instance)) return preference;
    const next = [...preference.items];
    next[index] = { ...item, instance };
    return withItems(preference, next);
}

export function setSessionCompanionItemFrameStyle(
    preference: SessionCompanionPreferenceV1,
    item: SessionCompanionItemRefV1,
    frameStyle: SessionCompanionFrameStyle | null,
): SessionCompanionPreferenceV1 {
    const index = preference.items.findIndex((candidate) => areSessionCompanionItemsEqual(candidate, item));
    const current = preference.items[index];
    if (!current || current.frameStyle === (frameStyle ?? undefined)) return preference;
    const { frameStyle: _previous, ...reference } = current;
    const next = [...preference.items];
    next[index] = frameStyle === null ? reference : { ...reference, frameStyle };
    return withItems(preference, next);
}
