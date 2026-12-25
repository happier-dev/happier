import { act, type ReactTestInstance } from 'react-test-renderer';
import {
    buildCollectionConditionEditorLabels,
    buildCollectionConditionMenu,
    buildCollectionConditionTokens,
    resolveCollectionConditionMenuSelection,
    type CollectionConditionMenuItem,
    type CollectionFilter,
} from '@happier-dev/plugin-ui/components';

const LABELS = buildCollectionConditionEditorLabels((key, fallback) => fallback ?? key);

/**
 * A list's one filter (`CollectionFilter`) as its mounted menu trigger builds it (`…-filter-open`, the funnel, the
 * well or the +). The shared menu's drawing and opening belong to the plugin UI and its own tests; a host test drives
 * the list's filter here: the rows the menu offers, the one edit a row means, and a token's ×.
 */
export function readMountedCollectionFilter(root: ReactTestInstance, triggerTestID: string): CollectionFilter {
    const trigger = root.findAll((node) => node.props.testID === triggerTestID && typeof node.props.build === 'function')[0];
    if (!trigger) throw new Error(`No mounted filter menu with testID "${triggerTestID}"`);
    return (trigger.props.build as (labels: typeof LABELS) => CollectionFilter)(LABELS);
}

const fieldRowId = (fieldId: string) => `collection-filter:${JSON.stringify(['field', fieldId])}`;
const valueRowId = (fieldId: string, value: unknown) => `collection-filter:${JSON.stringify(['value', fieldId, JSON.stringify(value), null])}`;

/** The property row the open menu draws for a field, with its submenu; undefined when the menu does not offer it. */
export function readCollectionFilterProperty(root: ReactTestInstance, triggerTestID: string, fieldId: string): CollectionConditionMenuItem | undefined {
    const menu = buildCollectionConditionMenu(readMountedCollectionFilter(root, triggerTestID), { query: '' });
    return [...menu.items, ...menu.groups.flatMap((group) => group.items)].find((item) => item.id === fieldRowId(fieldId));
}

/** Presents a property's values, as opening its submenu does: the list's value demand starts. */
export async function presentCollectionFilterValues(root: ReactTestInstance, triggerTestID: string, fieldId: string): Promise<void> {
    const submenu = readCollectionFilterProperty(root, triggerTestID, fieldId)?.submenu;
    if (!submenu) throw new Error(`The filter menu offers no ${fieldId} values`);
    await act(async () => submenu.onOpen?.());
}

async function apply(root: ReactTestInstance, triggerTestID: string, rowId: string, what: string): Promise<void> {
    const filter = readMountedCollectionFilter(root, triggerTestID);
    const edit = resolveCollectionConditionMenuSelection(filter, rowId);
    if (edit === null) throw new Error(`The filter menu offers no ${what}`);
    await act(async () => filter.onChange(edit));
}

/** Checks (or unchecks) one value of a property: the one edit that row means. */
export function checkCollectionFilterValue(root: ReactTestInstance, triggerTestID: string, fieldId: string, value: unknown): Promise<void> {
    return apply(root, triggerTestID, valueRowId(fieldId, value), `${fieldId} value ${JSON.stringify(value)}`);
}

/** Checks a one-choice property ("Needs you") in place. */
export function checkCollectionFilterField(root: ReactTestInstance, triggerTestID: string, fieldId: string): Promise<void> {
    return apply(root, triggerTestID, fieldRowId(fieldId), `one-choice ${fieldId}`);
}

/** The token line's tokens, in order. */
export function readCollectionFilterTokens(root: ReactTestInstance, triggerTestID: string) {
    return buildCollectionConditionTokens(readMountedCollectionFilter(root, triggerTestID));
}

/** A token's ×: removes that condition through the list's filter. */
export async function removeCollectionFilterCondition(root: ReactTestInstance, triggerTestID: string, fieldId: string): Promise<void> {
    const filter = readMountedCollectionFilter(root, triggerTestID);
    const token = buildCollectionConditionTokens(filter).find((candidate) => candidate.fieldId === fieldId);
    if (!token) throw new Error(`No ${fieldId} token`);
    await act(async () => filter.onChange({ type: 'remove', rowId: token.rowId }));
}
