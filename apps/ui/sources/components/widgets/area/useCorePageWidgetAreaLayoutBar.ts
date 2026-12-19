import * as React from 'react';
import type { WidgetAreaLayoutSummaryV1 } from '@happier-dev/protocol/widgets';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

import { useWidgetAreaLayouts } from '@/components/projects/overview/useProjectDashboards';
import { Modal } from '@/modal';
import { t } from '@/text';

import type { useCorePageWidgetAreaBinding } from './useCorePageWidgetAreaBinding';
import type { WidgetAreaLayout } from './useWidgetAreaLayout';
import type {
  WidgetAreaLayoutActions,
  WidgetAreaLayoutOption,
} from './WidgetAreaLayoutBar';
import type { WidgetSurfaceContext } from '@/components/widgets/surface/widgetSurfaceSetup';
import { useCurrentUiContextCommandBridge, useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { projectActionResultForCurrentUiCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';

type CorePageBinding = Pick<
  ReturnType<typeof useCorePageWidgetAreaBinding>,
  'surface' | 'executeLayoutAction'
>;

type ListedLayout = WidgetAreaLayoutOption &
  Readonly<{ isPreset: boolean; summary: WidgetAreaLayoutSummaryV1 | null }>;

/**
 * A core page's named layouts as `WidgetAreaLayoutBar` draws them (AR-4): the page's presets and the viewer's
 * own layouts, with New view, Rename, Move and Delete on the selected one, through the core-page binding's
 * canonical layout Actions. A preset is the page's stock composition: it resets (the page's preset line) rather
 * than going away. Until the inventory answers, the presets hold the bar's place so it never appears late.
 */
export function useCorePageWidgetAreaLayoutBar(
  input: Readonly<{
    binding: CorePageBinding;
    area: WidgetAreaLayout<WidgetSurfaceContext>;
    /** The page's presets in order (the first is the page's default), with the names the page gives them. */
    presets: readonly Readonly<{ id: string; name: string }>[];
    /** Optional sentence under the New view prompt's title. */
    newLayoutBody?: string;
    newLayoutConfirmText?: string;
    /** Pages with published context commands route selection through that same command. */
    selectLayout?: (layoutId: string, callerContext?: ActionExecutorContext) => Promise<unknown>;
  }>,
): Readonly<{
  layouts: readonly ListedLayout[];
  selectedId: string;
  selectedName: string | null;
  onSelect: (layoutId: string) => void;
  onCreate: (() => void) | null;
  /** The creation intent, for pages that retain Create while the area read settles. */
  create: () => Promise<void>;
  inventoryStatus: ReturnType<typeof useWidgetAreaLayouts>['state']['status'];
  readFailure: ReturnType<typeof useWidgetAreaLayouts>['readFailure'];
  actions: WidgetAreaLayoutActions | null;
  /** Personal-view menus leave presets to their existing Reset/Undo controls. */
  personalActions: WidgetAreaLayoutActions | null;
}> {
  const { binding, presets } = input;
  const ready = input.area.state.status === 'ready' ? input.area.state : null;
  const owner = binding.surface?.owner ?? ready?.surface.owner ?? null;
  const base = binding.surface;
  const areaSurface = React.useMemo(
    () =>
      base && base.owner.kind === 'corePage'
        ? {
            serverId: base.serverId,
            accountId: base.accountId,
            owner: {
              kind: 'corePage' as const,
              pageId: base.owner.pageId,
              area: base.owner.area,
            },
          }
        : null,
    [
      base?.serverId,
      base?.accountId,
      base?.owner.kind === 'corePage' ? base.owner.pageId : null,
      base?.owner.kind === 'corePage' ? base.owner.area : null,
    ],
  );
  const layouts = useWidgetAreaLayouts({
    surface: areaSurface,
    execute: binding.executeLayoutAction,
  });
  const defaultId = presets[0]?.id ?? '';
  // An unnamed area starts from the first preset, as the binding reads it.
  const selectedId =
    (owner?.kind === 'corePage' ? owner.layoutId : undefined) ?? defaultId;
  const listed = layouts.state.dashboards;
  const options = React.useMemo((): readonly ListedLayout[] => {
    const presetNames = new Map(
      presets.map((preset) => [preset.id, preset.name]),
    );
    const rows = listed.map((row): ListedLayout => {
      const layoutId =
        row.surface.owner.kind === 'corePage'
          ? (row.surface.owner.layoutId ?? defaultId)
          : row.artifactId;
      return {
        id: layoutId,
        // A null revision is the owner's untouched fallback. A materialized preset may have a personal name.
        name: row.isPreset && row.revision === null ? (presetNames.get(layoutId) ?? row.name) : row.name,
        isPreset: row.isPreset,
        edited: row.isEdited,
        summary: row,
      };
    });
    return rows.length
      ? rows
      : presets.map((preset) => ({
          id: preset.id,
          name: preset.name,
          isPreset: true,
          edited: false,
          summary: null,
        }));
  }, [defaultId, listed, presets]);
  const pageSelect = input.selectLayout;
  // The page's published command already owns its outcome; other selections use the inventory owner.
  const select = React.useCallback(async (layoutId: string, callerContext?: ActionExecutorContext) => {
    if (pageSelect) return pageSelect(layoutId, callerContext);
    const surface = binding.surface;
    if (!surface || surface.owner.kind !== 'corePage') return;
    return layouts.select({ surface: { ...surface, owner: { ...surface.owner, layoutId } } }, callerContext);
  }, [binding.surface, layouts.select, pageSelect]);
  const newLayoutBody = input.newLayoutBody;
  const newLayoutConfirmText = input.newLayoutConfirmText ?? t('common.create');
  const source = ready?.surface ?? binding.surface;
  const commandBridge = useCurrentUiContextCommandBridge();
  const createNamedView = React.useCallback((callerContext: ActionExecutorContext) => {
    if (!source) return false;
    void Modal.prompt(t('usage.board.page.newViewTitle'), newLayoutBody, {
      commandBridge,
      placeholder: t('usage.board.page.newViewPlaceholder'),
      confirmText: newLayoutConfirmText,
      onAnswer: async (value, confirmedContext = callerContext) => {
        if (value === null) return { ok: false, code: 'cancelled', errorCode: 'cancelled' };
        const name = value.trim();
        if (!name) return { ok: true, result: { status: 'unchanged' } };
        const created = await layouts.create(name, source, undefined, confirmedContext);
        if (!created.ok) return projectActionResultForCurrentUiCommand(created);
        if (created.approvalPending) return { ok: true, result: { status: 'pending' } };
        if (!created.dashboard) return { ok: false, code: 'invalid_action_output', errorCode: 'invalid_action_output' };
        // The confirmation already admitted the intent. Select the saved address before the page publishes its command.
        const selected = await layouts.select(created.dashboard, confirmedContext);
        if (!selected.ok) return projectActionResultForCurrentUiCommand(selected);
        return { ok: true, result: { status: 'changed' } };
      },
    });
    return { ok: true, result: { status: 'opened' } } as const;
  }, [commandBridge, layouts, newLayoutBody, newLayoutConfirmText, source]);
  const selected = options.find((option) => option.id === selectedId) ?? null;
  const renameNamedView = React.useCallback((callerContext: ActionExecutorContext) => {
    const summary = selected?.summary;
    if (!selected || !summary) return false;
    void Modal.prompt(t('usage.board.page.renameViewTitle'), undefined, {
      commandBridge,
      defaultValue: selected.name,
      confirmText: t('common.save'),
      onAnswer: async (value, confirmedContext = callerContext) => {
        if (value === null) return { ok: false, code: 'cancelled', errorCode: 'cancelled' };
        const name = value.trim();
        if (!name || name === selected.name) return { ok: true, result: { status: 'unchanged' } };
        const renamed = await layouts.rename(summary, name, undefined, confirmedContext);
        if (!renamed.ok) return projectActionResultForCurrentUiCommand(renamed);
        return { ok: true, result: { status: renamed.approvalPending ? 'pending' : 'changed' } };
      },
    });
    return { ok: true, result: { status: 'opened' } } as const;
  }, [commandBridge, layouts, selected]);
  const commands = useCurrentUiContextLocalCommands([
    ...(ready?.canEdit ? [{ key: 'create', title: t('usage.board.page.newViewTitle'),
      invoke: (_input: unknown, context: ActionExecutorContext) => createNamedView(context) }] : []),
    ...(ready?.canEdit && selected?.summary ? [{ key: 'rename', title: t('usage.board.page.renameViewTitle'),
      invoke: (_input: unknown, context: ActionExecutorContext) => renameNamedView(context) }] : []),
  ], { unbound: 'local' });
  const create = React.useCallback(async () => { await commands.invoke('create'); }, [commands.invoke]);
  const rename = React.useCallback(async () => { await commands.invoke('rename'); }, [commands.invoke]);
  const menus = React.useMemo(() => {
    const buildActions = (neighbors: readonly ListedLayout[]): WidgetAreaLayoutActions | null => {
      const summary = selected?.summary;
      if (!selected || !summary) return null;
      const index = neighbors.findIndex((option) => option.id === selected.id);
      const before = neighbors[index - 1];
      const after = neighbors[index + 1];
      return {
        rename,
        ...(before?.summary
          ? {
              moveBefore: {
                name: before.name,
                onPress: () => {
                  void layouts.reorder(summary, {
                    anchorId: before.summary!.artifactId,
                    placement: 'before',
                  });
                },
              },
            }
          : {}),
        ...(after?.summary
          ? {
              moveAfter: {
                name: after.name,
                onPress: () => {
                  void layouts.reorder(summary, {
                    anchorId: after.summary!.artifactId,
                    placement: 'after',
                  });
                },
              },
            }
          : {}),
        delete: summary.isPreset
          ? { disabledReason: t('projects.dashboard.defaultProtected') }
          : {
              onPress: async () => {
                const removed = await layouts.remove(summary);
                if (removed.ok && !removed.approvalPending)
                  await select(defaultId);
              },
            },
      };
    };
    return {
      actions: ready?.canEdit ? buildActions(options) : null,
      personalActions: selected?.isPreset ? null : buildActions(options.filter(option => !option.isPreset)),
    };
  }, [defaultId, layouts, options, ready?.canEdit, rename, selected, select]);
  const onSelect = React.useCallback(
    (layoutId: string) => {
      void select(layoutId);
    },
    [select],
  );
  const onCreate = React.useMemo(
    () =>
      ready?.canEdit
        ? () => {
            void create();
          }
        : null,
    [create, ready?.canEdit],
  );
  return {
    layouts: options,
    selectedId,
    selectedName: selected?.name ?? null,
    onSelect,
    onCreate,
    create,
    inventoryStatus: layouts.state.status,
    readFailure: layouts.readFailure,
    ...menus,
  };
}
