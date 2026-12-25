import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import type { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { PopoverAnchor } from '@/components/ui/popover';
import { resolveWorkspaceOpenModeFromPointer, useWorkspaceOpenActions, type WorkspaceOpenActionsOptions } from './useWorkspaceOpenActions';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { isSecondaryEntityRowControl, useEntityDragDomBinding } from '@/components/ui/treeDragDrop/useEntityDragDomBinding';
import { useWorkspaceRouterFacts } from './WorkspaceNavigationContext';
import { readDestinationInstanceTitle, resolveDestinationRefFromHref } from '../destinations/compactAppDestinationCatalog';
import type { EntityDragItemV1 } from '@happier-dev/protocol/plugins/ui';
import { resolveWorkspaceDestinationEntityItem } from './workspaceEntitySource';
import { useEntityComposerMention } from '@/components/ui/treeDragDrop/useEntityComposerMention';
import { EntityDragEnclosingItemContext } from '@/components/ui/treeDragDrop/entityDragEnclosingItem';
import { t } from '@/text';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';

type WorkspaceDestinationRowProps = Readonly<{
    href: string | null;
    /** Handoff, not a copy: release this source only once the destination has opened. */
    onOpened?: () => void;
    openOptions?: WorkspaceOpenActionsOptions;
    /** Document tabs handle middle click through their own close callback. Other rows open a tab. */
    middleClickBehavior?: 'open' | 'passthrough';
    /** Host-built qualified identity for destinations that also supply context. */
    entityItem?: EntityDragItemV1 | null;
    entityTitle?: string;
    children: React.ReactNode | ((actions: ReturnType<typeof useWorkspaceOpenActions> & Readonly<{ openMenu(): void }>) => React.ReactNode);
    style?: StyleProp<ViewStyle>;
    dataSet?: ReturnType<typeof themeSurfaceDataSet>;
    /** Rows with an existing menu already include useWorkspaceOpenActions.items there. */
    existingMenu?: boolean;
    /** Opens the row's own menu, which consumes the shared open items. */
    onOpenExistingMenu?: () => void;
    /**
     * `false` when the row already is a drag source of its own (a Session row carries itself through
     * the Session list's drag), so one row never offers two competing drags. Click, modifier-click
     * and the open menu stay.
     */
    dragSource?: boolean;
    /**
     * The row's own press target takes the gestures, so this draws no element: for lists that mount rows by the
     * dozen while scrolling. The target stays mounted as long as this row does.
     */
    pressTargetRef?: React.RefObject<unknown>;
}>;

const EMPTY_WORKSPACE_CATALOG: readonly never[] = Object.freeze([]);
function canStartDestinationDrag(event: DragEvent, element: HTMLElement): boolean {
    return !isSecondaryEntityRowControl(event, element);
}

/** Destination gestures share one owner, without replacing the row's normal activation or anatomy. */
export function WorkspaceDestinationRow(props: WorkspaceDestinationRowProps) {
    if (!props.href && !props.entityItem && !props.openOptions?.windowTarget && typeof props.children !== 'function') return props.style || props.dataSet ? <View style={props.style} {...{ dataSet: props.dataSet }}>{props.children}</View> : <>{props.children}</>;
    return <WorkspaceDestinationRowDestination {...props} />;
}

function WorkspaceDestinationRowMenu(props: Readonly<{
    anchor: PopoverAnchor;
    onClose: () => void;
    actions: ReturnType<typeof useWorkspaceOpenActions>;
    item: EntityDragItemV1 | null;
    describe: () => string;
}>) {
    const mention = useEntityComposerMention();
    const items = React.useMemo(() => [
        ...props.actions.items,
        ...(props.item ? [{
            id: 'entity.mentionInComposer',
            title: t('entityDragDrop.composer.mentionInComposer'),
            icon: <Icon name="at" size={ICON_SIZE.sm} />,
        }] : []),
    ], [props.actions.items, props.item]);
    return (
        <DropdownMenu
            open
            onOpenChange={(open) => { if (!open) props.onClose(); }}
            popoverAnchor={props.anchor}
            items={items}
            onSelect={(id) => {
                if (id === 'entity.mentionInComposer') {
                    if (props.item) void mention(props.item, props.describe());
                } else {
                    props.actions.select(id);
                }
                props.onClose();
            }}
            placement="bottom"
            variant="slim"
            matchTriggerWidth={false}
            popoverPortalWebTarget="body"
            trigger={() => null}
        />
    );
}

function WorkspaceDestinationRowDestination(props: WorkspaceDestinationRowProps) {
    const workspace = useWorkspaceRouterFacts();
    const catalog = workspace?.catalog ?? EMPTY_WORKSPACE_CATALOG;
    // Parse `href` against the catalog once per row and share it between open-actions and entity-source resolution.
    const resolvedTarget = React.useMemo(
        () => props.openOptions?.resolvedTarget !== undefined
            ? props.openOptions.resolvedTarget
            : (props.href ? resolveDestinationRefFromHref(catalog, props.href) : null),
        [catalog, props.href, props.openOptions?.resolvedTarget],
    );
    const openOptions = React.useMemo<WorkspaceOpenActionsOptions>(
        () => props.openOptions
            ? { ...props.openOptions, resolvedTarget }
            : { resolvedTarget },
        [props.openOptions, resolvedTarget],
    );
    const actions = useWorkspaceOpenActions(props.href, props.onOpened, openOptions);
    const scope = useActiveServerAccountScope();
    const runtime = useEntityDragDropRuntime();
    const sourceId = React.useId();
    const [anchor, setAnchor] = React.useState<PopoverAnchor | null>(null);
    const hasOpenActions = actions.items.length > 0;
    const resolvedItem = React.useMemo<EntityDragItemV1 | null>(() => {
        if (!scope || (!props.entityItem && (!props.href || !hasOpenActions))) return null;
        return resolveWorkspaceDestinationEntityItem({
            href: props.href,
            scope,
            catalog: workspace?.catalog,
            entityItem: props.entityItem,
            resolvedRef: workspace?.catalog ? resolvedTarget : null,
        });
    }, [hasOpenActions, props.entityItem, props.href, resolvedTarget, scope, workspace?.catalog]);
    const latest = React.useRef({ actions, props, workspace, scope, resolvedItem });
    latest.current = { actions, props, workspace, scope, resolvedItem };
    const detach = React.useRef<(() => void) | null>(null);
    const host = React.useRef<HTMLElement | null>(null);
    const anchorRef = React.useRef<View | HTMLElement | null>(null);
    const getItem = (): EntityDragItemV1 | null => latest.current.resolvedItem;
    const currentGetItem = React.useRef(getItem);
    currentGetItem.current = getItem;
    // A nested source that swallows this row's gesture (a plugin entry) still opens this destination in the workspace.
    const readEnclosingItem = React.useCallback(() => currentGetItem.current(), []);
    // The carried card names the destination the way its tab will (DnD lab E1/C2).
    const describe = (): string | null => {
        const { props: current, workspace: navigation } = latest.current;
        const ref = current.href && navigation?.catalog ? resolveDestinationRefFromHref(navigation.catalog, current.href) : null;
        return current.entityTitle ?? (ref && navigation?.catalog ? readDestinationInstanceTitle(navigation.catalog, ref) : null);
    };
    const currentDescribe = React.useRef(describe);
    currentDescribe.current = describe;
    const closeMenu = React.useCallback(() => setAnchor(null), []);
    const readDescribeTitle = React.useCallback(() => currentDescribe.current() ?? '', []);
    const openMenu = React.useCallback(() => {
        if (latest.current.props.existingMenu) { latest.current.props.onOpenExistingMenu?.(); return; }
        if (!latest.current.actions.items.length && !currentGetItem.current()) return;
        setAnchor({ kind: 'view', ref: anchorRef });
    }, []);
    const dragSource = props.dragSource !== false;
    React.useEffect(() => {
        if (!scope || !dragSource) return;
        return runtime.registerSource({ id: sourceId, scope,
            getItem: () => currentGetItem.current(),
            describe: () => {
                const title = currentDescribe.current();
                return title ? { title } : null;
            },
            isCurrent: () => latest.current.scope?.serverId === scope.serverId
                && latest.current.scope.accountId === scope.accountId && currentGetItem.current() !== null,
        });
    }, [runtime, sourceId, scope?.serverId, scope?.accountId, dragSource]);
    const sourceRef = useEntityDragDomBinding({ runtime, sourceId, enabled: dragSource && resolvedItem !== null,
        describe: readDescribeTitle,
        canStart: canStartDestinationDrag });
    React.useEffect(() => () => detach.current?.(), []);
    const attach = React.useCallback((node: unknown) => {
        anchorRef.current = node as View | HTMLElement | null;
        detach.current?.();
        detach.current = null;
        host.current = null;
        sourceRef(node);
        if (Platform.OS !== 'web') return;
        const element = node as HTMLElement | null;
        if (!element?.addEventListener) return;
        host.current = element;
        // A row's secondary controls keep their own actions (disclosure, selection, pin, overflow).
        const secondaryControl = (event: Event) => isSecondaryEntityRowControl(event, element);
        const pointer = (event: MouseEvent) => {
            if (event.defaultPrevented || secondaryControl(event)) return;
            if (event.button === 1 && latest.current.props.middleClickBehavior === 'passthrough') return;
            const mode = resolveWorkspaceOpenModeFromPointer(event);
            if (mode && latest.current.actions.open(mode)) {
                event.preventDefault();
                event.stopPropagation();
            }
        };
        const context = (event: MouseEvent) => {
            const existingMenu = latest.current.props.existingMenu;
            if (event.defaultPrevented || (existingMenu ? !latest.current.props.onOpenExistingMenu
                : !latest.current.actions.items.length && !currentGetItem.current()) || secondaryControl(event)) return;
            event.preventDefault();
            event.stopPropagation();
            if (existingMenu) latest.current.props.onOpenExistingMenu?.();
            else setAnchor({ kind: 'rect', rect: { left: event.clientX, top: event.clientY, height: 1 }, coordinateSpace: 'window' });
        };
        const keydown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || secondaryControl(event)
                || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
                || (latest.current.props.existingMenu ? !latest.current.props.onOpenExistingMenu
                    : !latest.current.actions.items.length && !currentGetItem.current())) return;
            event.preventDefault();
            event.stopPropagation();
            openMenu();
        };
        element.addEventListener('click', pointer, true);
        element.addEventListener('auxclick', pointer, true);
        element.addEventListener('contextmenu', context);
        element.addEventListener('keydown', keydown);
        detach.current = () => {
            element.removeEventListener('click', pointer, true);
            element.removeEventListener('auxclick', pointer, true);
            element.removeEventListener('contextmenu', context);
            element.removeEventListener('keydown', keydown);
        };
    }, [openMenu, sourceRef]);
    const renderActions = React.useMemo(() => ({ ...actions, openMenu }), [actions, openMenu]);
    const pressTargetRef = props.pressTargetRef;
    React.useLayoutEffect(() => {
        if (!pressTargetRef) return;
        attach(pressTargetRef.current);
        return () => attach(null);
    }, [attach, pressTargetRef]);
    const content = <>
        <EntityDragEnclosingItemContext.Provider value={readEnclosingItem}>
            {typeof props.children === 'function' ? props.children(renderActions) : props.children}
        </EntityDragEnclosingItemContext.Provider>
        {!props.existingMenu && anchor !== null ? (
            <WorkspaceDestinationRowMenu
                anchor={anchor}
                onClose={closeMenu}
                actions={actions}
                item={resolvedItem}
                describe={readDescribeTitle}
            />
        ) : null}
    </>;
    return pressTargetRef ? content : <View ref={attach} style={props.style} {...{ dataSet: props.dataSet }}>{content}</View>;
}
