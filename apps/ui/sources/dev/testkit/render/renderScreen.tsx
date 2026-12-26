import * as React from 'react';
import { act } from 'react-test-renderer';
import type {
    ReactTestInstance,
    ReactTestRenderer,
    ReactTestRendererJSON,
} from 'react-test-renderer';

import {
    renderWithAppProviders,
    type RenderWithAppProvidersOptions,
} from './renderWithAppProviders';

declare module 'react-test-renderer' {
    interface ReactTestRenderer {
        subscribe(notify: () => void): () => void;
        findByType(type: unknown): ReactTestInstance;
        findAllByType(type: unknown): ReactTestInstance[];
        findByProps(props: Record<string, unknown>): ReactTestInstance;
        findAllByProps(props: Record<string, unknown>): ReactTestInstance[];
        find(predicate: (node: ReactTestInstance) => boolean): ReactTestInstance;
        findAll(predicate: (node: ReactTestInstance) => boolean): ReactTestInstance[];
        findByTestId(testID: string): ReactTestInstance | null;
        findAllByTestId(testID: string): ReactTestInstance[];
        findHostByTestId(testID: string): ReactTestInstance | null;
        findAllHostsByTestId(testID: string): ReactTestInstance[];
        pressByTestId(testID: string): void;
        pressByTestIdAsync(testID: string): Promise<void>;
        changeTextByTestId(testID: string, value: string): void;
    }
}

function nodeMatchesTestId(node: Pick<ReactTestInstance, 'props'>, testID: string): boolean {
    return node.props?.testID === testID || node.props?.['data-testid'] === testID;
}

type HostTestInstance = Omit<ReactTestInstance, 'type'> & Readonly<{ type: string }>;

export function findAllHostTestInstances(
    scope: Pick<ReactTestInstance, 'findAll'>,
    predicate: (node: HostTestInstance) => boolean,
): ReactTestInstance[] {
    // The renderer SDK's ElementType excludes Native host names; the actual boundary is guarded here.
    return scope.findAll((node) => typeof node.type === 'string' && predicate(node as HostTestInstance));
}

function findAllByTestId(root: ReactTestInstance, testID: string): ReactTestInstance[] {
    return root.findAll((node) => nodeMatchesTestId(node, testID));
}

/**
 * The same query restricted to HOST instances — the nodes that actually painted.
 *
 * `findAllByTestId` walks composites too, so a component that forwards `testID` and then renders
 * `null` still matches. That makes `expect(findAllByTestId(id)).toHaveLength(0)` pass for the wrong
 * reason, and it makes `findByTestId(...).props.style` read the composite's unresolved `style` PROP
 * rather than the style the host resolved. Use these when the assertion is about what was rendered.
 */
function findAllHostsByTestId(root: ReactTestInstance, testID: string): ReactTestInstance[] {
    return findAllHostTestInstances(root, (node) => nodeMatchesTestId(node, testID));
}

function isInHiddenSubtree(node: ReactTestInstance): boolean {
    for (let current: ReactTestInstance | null = node; current !== null; current = current.parent) {
        if (typeof current.type === 'string' && current.props?.visible === false) return true;
    }
    return false;
}

function resolvePreferredTestIdMatch(root: ReactTestInstance, testID: string): ReactTestInstance | null {
    const matches = findAllByTestId(root, testID);
    if (matches.length === 0) {
        return null;
    }

    const actionableMatch = [...matches].reverse().find((node) => (
        !isInHiddenSubtree(node)
        && (typeof node.props?.onPress === 'function' || typeof node.props?.onClick === 'function')
    ));
    if (actionableMatch) {
        return actionableMatch;
    }

    const hostMatch = [...matches].reverse().find((node) => typeof node.type === 'string');
    return hostMatch ?? matches[matches.length - 1] ?? null;
}

function resolveRequiredTestIdTarget(root: ReactTestInstance, testID: string): ReactTestInstance {
    const target = resolvePreferredTestIdMatch(root, testID);
    if (!target) {
        throw new Error(`Unable to find node with testID "${testID}"`);
    }
    return target;
}

function invokePress(target: ReactTestInstance, testID: string): void {
    if (isInHiddenSubtree(target)) throw new Error(`Node "${testID}" is hidden`);
    const handler = target.props?.onPress ?? target.props?.onClick;
    if (typeof handler !== 'function') {
        throw new Error(`Node "${testID}" does not expose onPress/onClick`);
    }
    handler();
}

function resolveRequiredInstance(
    target: ReactTestInstance | null | undefined,
    label: string,
): ReactTestInstance {
    if (!target) {
        throw new Error(`Unable to find ${label}`);
    }
    return target;
}

async function invokePressAsync(target: ReactTestInstance, testID: string): Promise<void> {
    if (isInHiddenSubtree(target)) throw new Error(`Node "${testID}" is hidden`);
    const handler = target.props?.onPress ?? target.props?.onClick;
    if (typeof handler !== 'function') {
        throw new Error(`Node "${testID}" does not expose onPress/onClick`);
    }

    await act(async () => {
        await handler();
    });
}

export function pressTestInstance(target: ReactTestInstance | null | undefined, label = 'test instance'): void {
    invokePress(resolveRequiredInstance(target, label), label);
}

export async function pressTestInstanceAsync(target: ReactTestInstance | null | undefined, label = 'test instance'): Promise<void> {
    await invokePressAsync(resolveRequiredInstance(target, label), label);
}

/**
 * Opens the shared Details disclosure found under one testID, whichever density it took from its container:
 * a section's expandable row (`onExpandedChange`) or the inline toggle inside a card or row (its press).
 */
export async function expandDisclosureAsync(nodes: readonly ReactTestInstance[], label = 'disclosure'): Promise<void> {
    const row = nodes.find((node) => typeof node.props?.onExpandedChange === 'function');
    if (row) {
        await act(async () => { row.props.onExpandedChange(true); });
        return;
    }
    const toggle = nodes.find((node) => typeof node.props?.onPress === 'function');
    if (!toggle) throw new Error(`Disclosure "${label}" was not found`);
    if (toggle.props.expanded !== true && toggle.props.accessibilityState?.expanded !== true) await invokePressAsync(toggle, label);
}

export function invokeTestInstanceHandler(
    target: ReactTestInstance | null | undefined,
    handlerName: string,
    payload?: unknown,
    label = 'test instance',
): void {
    const handler = resolveRequiredInstance(target, label).props?.[handlerName];
    if (typeof handler !== 'function') {
        throw new Error(`Node "${label}" does not expose ${handlerName}`);
    }
    handler(payload);
}

export function changeTextTestInstance(
    target: ReactTestInstance | null | undefined,
    value: string,
    label = 'test instance',
): void {
    invokeChangeText(resolveRequiredInstance(target, label), label, value);
}

function invokeChangeText(target: ReactTestInstance, testID: string, value: string): void {
    const changeText = target.props?.onChangeText;
    if (typeof changeText === 'function') {
        changeText(value);
        return;
    }
    // React Native's TextInput reports every edit through both `onChangeText` and
    // `onChange`. A control that needs the host event — IME composition state
    // travels on it — legitimately wires only `onChange`, so drive that shape the
    // way the host does instead of forcing every such control to keep a second
    // handler alive for tests.
    const change = target.props?.onComposerChange ?? target.props?.onChange;
    if (typeof change === 'function') {
        // The Composer editor's event also carries the caret, the edit count and its inline references.
        change({ nativeEvent: { text: value, selection: { start: value.length, end: value.length }, eventCount: 1, references: [] } });
        return;
    }
    throw new Error(`Node "${testID}" does not expose onChangeText or onChange`);
}

/** A `<wbr>` only offers a line break: the text on both sides reads as one word, as it does in the DOM. */
const WORD_BREAK_OPPORTUNITY = '\u0000wbr';

function collectTextContent(value: unknown, parts: string[]): void {
    if (typeof value === 'string' || typeof value === 'number') {
        if (parts.at(-1) === WORD_BREAK_OPPORTUNITY) {
            parts.pop();
            parts.push(`${parts.pop() ?? ''}${String(value).trimEnd()}`);
            return;
        }
        const text = String(value).trim();
        if (text.length > 0) {
            parts.push(text);
        }
        return;
    }
    if (value && typeof value === 'object' && (value as { type?: unknown }).type === 'wbr') {
        if (parts.length > 0) parts.push(WORD_BREAK_OPPORTUNITY);
        return;
    }
    if (Array.isArray(value)) {
        for (const entry of value) {
            collectTextContent(entry, parts);
        }
        return;
    }
    if (value && typeof value === 'object') {
        if ('children' in value) {
            const children = (value as { children?: unknown }).children;
            if (Array.isArray(children)) {
                for (const child of children) {
                    collectTextContent(child, parts);
                }
                return;
            }
        }
        if ('props' in value) {
            collectTextContent((value as { props?: { children?: unknown } }).props?.children, parts);
        }
    }
}

function textMatcherIncludes(text: string, matcher: string | readonly string[]): boolean {
    if (typeof matcher !== 'string') {
        return matcher.some((candidate) => text.includes(candidate));
    }
    return text.includes(matcher);
}

export function findTestInstanceByTypeContainingText(
    scope: Pick<ReactTestRenderer | ReactTestInstance, 'findAllByType'>,
    type: unknown,
    matcher: string | readonly string[],
): ReactTestInstance | undefined {
    return scope.findAllByType(type as never).find((node) => {
        const parts: string[] = [];
        collectTextContent(node, parts);
        return textMatcherIncludes(parts.join('\n'), matcher);
    });
}

export function findTestInstanceByTypeWithProps(
    scope: Pick<ReactTestRenderer | ReactTestInstance, 'findAllByType'>,
    type: unknown,
    props: Record<string, unknown>,
): ReactTestInstance | undefined {
    const entries = Object.entries(props);
    return scope.findAllByType(type as never).find((node) => (
        entries.every(([key, value]) => node.props?.[key] === value)
    ));
}

type RenderScreenQueryHelpers = Readonly<{
    root: ReactTestInstance;
    findByType: ReactTestRenderer['findByType'];
    findAllByType: ReactTestRenderer['findAllByType'];
    findByProps: (props: Record<string, unknown>) => ReactTestInstance;
    findAllByProps: (props: Record<string, unknown>) => ReactTestInstance[];
    find: (predicate: (node: ReactTestInstance) => boolean) => ReactTestInstance;
    findByTestId: (testID: string) => ReactTestInstance | null;
    findAllByTestId: (testID: string) => ReactTestInstance[];
    findHostByTestId: (testID: string) => ReactTestInstance | null;
    findAllHostsByTestId: (testID: string) => ReactTestInstance[];
    findAll: (predicate: (node: ReactTestInstance) => boolean) => ReactTestInstance[];
    getTextContent: (scope?: ReactTestInstance) => string;
    pressByTestId: (testID: string) => void;
    pressByTestIdAsync: (testID: string) => Promise<void>;
    changeTextByTestId: (testID: string, value: string) => void;
}>;

export type RenderScreenTree = ReactTestRenderer;

export type RenderScreenResult = Omit<Awaited<ReturnType<typeof renderWithAppProviders>>, 'tree'> & Readonly<{
    tree: RenderScreenTree;
}> & RenderScreenQueryHelpers;

export type UnexpectedRawTextNode = Readonly<{
    parent: string | null;
    value: string;
}>;

export function collectUnexpectedRawTextNodes(
    node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null,
    allowedParentTypes: readonly string[] = ['Text'],
): UnexpectedRawTextNode[] {
    const allowedParents = new Set(allowedParentTypes);
    const findings: UnexpectedRawTextNode[] = [];

    function walk(value: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null, parentType: string | null): void {
        if (value == null) return;
        if (typeof value === 'string') {
            if (!allowedParents.has(parentType ?? '')) {
                findings.push({
                    parent: parentType,
                    value,
                });
            }
            return;
        }
        if (Array.isArray(value)) {
            for (const child of value) {
                walk(child, parentType);
            }
            return;
        }

        for (const child of value.children ?? []) {
            walk(child as ReactTestRendererJSON | string | null, value.type);
        }
    }

    walk(node, null);
    return findings;
}

export async function renderScreen(
    element: React.ReactElement,
    options: RenderWithAppProvidersOptions = {},
): Promise<RenderScreenResult> {
    const rendered = await renderWithAppProviders(element, options);

    const getTree = () => rendered.tree as RenderScreenTree;
    const getRoot = () => getTree().root;
    const resolveComponentQueryType = (type: unknown): unknown => {
        // Preserve exact SDK matches: custom memo wrappers can have their own fiber.
        if (getRoot().findAllByType(type as never).length > 0) return type;
        // React collapses a simple memo wrapper to its inner component fiber.
        return type !== null && typeof type === 'object'
            && '$$typeof' in type && type.$$typeof === Symbol.for('react.memo')
            && 'type' in type
            ? type.type
            : type;
    };
    const helpers: RenderScreenQueryHelpers = {
        get root() {
            return getRoot();
        },
        // The SDK erases props; explicit component queries narrow only this genuine renderer boundary.
        findByType: ((type: unknown) => getRoot().findByType(resolveComponentQueryType(type) as never)) as ReactTestRenderer['findByType'],
        findAllByType: ((type: unknown) => getRoot().findAllByType(resolveComponentQueryType(type) as never)) as ReactTestRenderer['findAllByType'],
        findByProps: (props) => getRoot().findByProps(props),
        findAllByProps: (props) => getRoot().findAllByProps(props),
        find: (predicate) => getRoot().find(predicate),
        findByTestId: (testID) => resolvePreferredTestIdMatch(getRoot(), testID),
        findAllByTestId: (testID) => findAllByTestId(getRoot(), testID),
        findHostByTestId: (testID) => findAllHostsByTestId(getRoot(), testID).at(-1) ?? null,
        findAllHostsByTestId: (testID) => findAllHostsByTestId(getRoot(), testID),
        findAll: (predicate) => getRoot().findAll(predicate),
        getTextContent: (scope = getRoot()) => {
            const parts: string[] = [];
            collectTextContent(scope, parts);
            return parts.join(' ');
        },
        pressByTestId: (testID) => {
            invokePress(resolveRequiredTestIdTarget(getRoot(), testID), testID);
        },
        pressByTestIdAsync: async (testID) => {
            await invokePressAsync(resolveRequiredTestIdTarget(getRoot(), testID), testID);
        },
        changeTextByTestId: (testID, value) => {
            invokeChangeText(resolveRequiredTestIdTarget(getRoot(), testID), testID, value);
        },
    };
    const treeHelpers = {
        subscribe: rendered.subscribe,
        findByType: helpers.findByType,
        findAllByType: helpers.findAllByType,
        findByProps: helpers.findByProps,
        findAllByProps: helpers.findAllByProps,
        find: helpers.find,
        findAll: (predicate: (node: ReactTestInstance) => boolean) => getRoot().findAll(predicate),
        findByTestId: helpers.findByTestId,
        findAllByTestId: helpers.findAllByTestId,
        findHostByTestId: helpers.findHostByTestId,
        findAllHostsByTestId: helpers.findAllHostsByTestId,
        pressByTestId: helpers.pressByTestId,
        pressByTestIdAsync: helpers.pressByTestIdAsync,
        changeTextByTestId: helpers.changeTextByTestId,
    } satisfies Pick<
        ReactTestRenderer,
        | 'subscribe'
        | 'findByType'
        | 'findAllByType'
        | 'findByProps'
        | 'findAllByProps'
        | 'find'
        | 'findAll'
        | 'findByTestId'
        | 'findAllByTestId'
        | 'findHostByTestId'
        | 'findAllHostsByTestId'
        | 'pressByTestId'
        | 'pressByTestIdAsync'
        | 'changeTextByTestId'
    >;
    Object.assign(rendered.tree, treeHelpers);

    const screen = {
        ...rendered,
        tree: getTree(),
        findByType: helpers.findByType,
        findAllByType: helpers.findAllByType,
        findByProps: helpers.findByProps,
        findAllByProps: helpers.findAllByProps,
        find: helpers.find,
        findByTestId: helpers.findByTestId,
        findAllByTestId: helpers.findAllByTestId,
        findHostByTestId: helpers.findHostByTestId,
        findAllHostsByTestId: helpers.findAllHostsByTestId,
        findAll: helpers.findAll,
        getTextContent: helpers.getTextContent,
        pressByTestId: helpers.pressByTestId,
        pressByTestIdAsync: helpers.pressByTestIdAsync,
        changeTextByTestId: helpers.changeTextByTestId,
    } satisfies Omit<RenderScreenResult, 'root'>;

    Object.defineProperty(screen, 'root', {
        configurable: true,
        enumerable: true,
        get: () => getRoot(),
    });

    return screen as RenderScreenResult;
}
