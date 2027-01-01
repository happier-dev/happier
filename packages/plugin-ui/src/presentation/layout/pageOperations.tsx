import * as React from 'react';

/** An operation's presentation facts; its caller retains admission and execution authority. */
export type HappierPageOperation = Readonly<{
  id: string;
  title: string;
  testID?: string;
  destructive?: boolean;
  /** The page's one filled action (Save, Review changes): on a phone it stays in the header, unfolded. */
  primary?: boolean;
  disabled?: boolean;
  pending?: boolean;
  /** An icon button: a bar with room keeps it as it is instead of folding it into a menu row. */
  iconOnly?: boolean;
  onPress: () => unknown;
}>;

export type HappierPageOperationTextResolver = (value: string | undefined, key: string | undefined) => string | undefined;

/**
 * Semantic component metadata survives separate plugin bundles; host chrome must not compare a
 * plugin's component identity with its own copy. Only operation presentation is read here.
 */
export function readHappierPageOperation(
  node: React.ReactElement,
  resolveText?: HappierPageOperationTextResolver,
): HappierPageOperation | null {
  const component = node.type;
  if ((typeof component !== 'function' && typeof component !== 'object') || component === null
    || !('happierPageOperation' in component) || typeof component.happierPageOperation !== 'function') return null;
  const read = component.happierPageOperation as (
    props: unknown, resolveText?: HappierPageOperationTextResolver,
  ) => HappierPageOperation | null;
  return read(node.props, resolveText);
}

function NormalizedPageOperation(props: Readonly<{ operation: HappierPageOperation; children: React.ReactNode }>) {
  return <>{props.children}</>;
}
NormalizedPageOperation.happierPageOperation = (props: Readonly<{ operation: HappierPageOperation }>) => props.operation;

/**
 * Resolve author text before actions leave their surface's localization scope. Generic controls
 * retain their components and context; responsive placement and folding remain with host chrome.
 */
export function normalizeHappierPageOperations(
  nodes: React.ReactNode,
  resolveText: HappierPageOperationTextResolver,
): React.ReactNode {
  return React.Children.map(nodes, node => {
    if (!React.isValidElement(node)) return node;
    const operation = readHappierPageOperation(node, resolveText);
    if (operation) return <NormalizedPageOperation operation={operation}>{node}</NormalizedPageOperation>;
    const element = node as React.ReactElement<{ children?: React.ReactNode }>;
    return element.props.children === undefined ? node
      : React.cloneElement(element, undefined, normalizeHappierPageOperations(element.props.children, resolveText));
  });
}

/**
 * Takes a page's one primary operation out of its actions, so phone chrome can keep it on the header's
 * trailing side while the remaining actions fold into the overflow. Only the first primary is taken.
 */
export function splitHappierPagePrimaryOperation(
  nodes: React.ReactNode,
  resolveText?: HappierPageOperationTextResolver,
): Readonly<{ primary: HappierPageOperation | null; rest: React.ReactNode }> {
  let primary: HappierPageOperation | null = null;
  const take = (current: React.ReactNode): React.ReactNode => React.Children.map(current, node => {
    if (primary !== null || !React.isValidElement(node)) return node;
    const operation = readHappierPageOperation(node, resolveText);
    if (operation) {
      if (operation.primary !== true) return node;
      primary = operation;
      return null;
    }
    const element = node as React.ReactElement<{ children?: React.ReactNode }>;
    return element.props.children === undefined ? node : React.cloneElement(element, undefined, take(element.props.children));
  });
  const rest = take(nodes);
  return { primary, rest };
}

/**
 * Parts a pushed detail's actions for the bar beside its Back: its text buttons fold into the overflow, and everything
 * else (icon buttons, a component that draws its own controls) stands there as the detail draws it.
 */
export function splitHappierPageTextOperations(
  nodes: React.ReactNode,
): Readonly<{ text: React.ReactNode; rest: React.ReactNode }> {
  const text: React.ReactNode[] = [];
  const take = (current: React.ReactNode): React.ReactNode => React.Children.map(current, node => {
    if (!React.isValidElement(node)) return node;
    const operation = readHappierPageOperation(node);
    if (operation) {
      if (operation.iconOnly === true) return node;
      text.push(node);
      return null;
    }
    const element = node as React.ReactElement<{ children?: React.ReactNode }>;
    return element.props.children === undefined ? node : React.cloneElement(element, undefined, take(element.props.children));
  });
  const rest = take(nodes);
  return { text: text.length === 0 ? null : React.Children.toArray(text), rest: React.Children.count(rest) === 0 ? null : rest };
}

function hasComponentMark(node: React.ReactElement, mark: 'happierPageMenuRow' | 'happierControlRow'): boolean {
  const component = node.type as unknown;
  return typeof component === 'function' && (component as { [key in typeof mark]?: unknown })[mark] === true;
}

/** A control row of the page, standing in a menu: one control under the other, each as wide as the menu. */
const MENU_ROWS_STYLE = Object.freeze({ flexDirection: 'column' as const, alignItems: 'stretch' as const, gap: 0 });

/**
 * Parts what a phone's ⋯ cannot fold into data. A host-drawn control (`Action.Control`) owns a mounted registration, so
 * it stays an element, in its own context, and becomes a row of the menu; everything else keeps its own look there.
 * Only layout is looked through: a component that holds such a control in its own way (a popover) stays whole.
 */
export function splitHappierPageMenuRows(
  nodes: React.ReactNode,
): Readonly<{ rows: React.ReactNode; rest: React.ReactNode }> {
  /** The wanted part, or `null` where there is none: a layout box never stands empty. */
  const take = (current: React.ReactNode, wanted: 'rows' | 'rest'): React.ReactNode => {
    const taken = React.Children.toArray(React.Children.map(current, node => {
      if (!React.isValidElement<{ children?: React.ReactNode; style?: unknown }>(node)) return wanted === 'rest' ? node : null;
      const controlRow = hasComponentMark(node, 'happierControlRow');
      if (node.props.children === undefined || (typeof node.type === 'function' && !controlRow)) {
        return hasComponentMark(node, 'happierPageMenuRow') === (wanted === 'rows') ? node : null;
      }
      const children = take(node.props.children, wanted);
      if (children === null) return null;
      return React.cloneElement(node, wanted === 'rows' && controlRow
        ? { style: [node.props.style, MENU_ROWS_STYLE] } : undefined, children);
    }));
    return taken.length === 0 ? null : taken;
  };
  return { rows: take(nodes, 'rows'), rest: take(nodes, 'rest') };
}
