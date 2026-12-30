import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierRadioMark } from '@happier-dev/plugin-ui/presentation';
import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { t } from '@/text';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';

import type { ProjectOpenUse } from './projectOpenChoices';

/** What the Where row says about the chosen Machine, from the presence owner and the checkouts it holds. */
export type ProjectOpenWhereStatus =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'online'; platform: string; checkoutsHere: string | null }>
  | Readonly<{ kind: 'offline' }>;

/**
 * "Where" (lab `openForm` Where, `OPEN_S` cell 5): one identity row — the Machine's mark, its name
 * once, and a status line — with a quiet Change (Pick another when it is offline). On a phone the
 * row itself is the push target.
 */
export const ProjectOpenWhereRow = React.memo(function ProjectOpenWhereRow(
  props: Readonly<{
    items: readonly DropdownMenuItem[];
    selectedId: string | null;
    machineName: string | null;
    isThisComputer: boolean;
    platform: string | null;
    status: ProjectOpenWhereStatus;
    compact: boolean;
    onSelect: (machineId: string) => void;
    /** An attached workspace folder: the workspace is the place ("via" its controller) and no other Machine can hold it. */
    managedPlace?: Readonly<{ name: string; hint: string | null }> | null;
    /** What choosing this Machine means, under the section's title. */
    description?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  // An open menu keeps the order it opened with: a Machine coming online or going to sleep updates its
  // line in place and never moves the row under the pointer. The next opening takes the fresh order.
  const openedOrderRef = React.useRef<readonly string[] | null>(null);
  if (!open) openedOrderRef.current = null;
  else if (!openedOrderRef.current) openedOrderRef.current = props.items.map((item) => item.id);
  const items = React.useMemo(() => {
    const order = openedOrderRef.current;
    if (!order) return props.items;
    const rank = new Map(order.map((id, index) => [id, index]));
    return [...props.items].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
  }, [open, props.items]);
  const status = props.status;
  const subtitle =
    status.kind === 'online'
      ? [t('projects.open.online'), status.platform, status.checkoutsHere]
          .filter(Boolean)
          .join(' · ')
      : status.kind === 'offline'
        // The title already names the Machine; its status line says only the condition, like the online line.
        ? t('projects.open.offline')
        : undefined;
  const changeLabel =
    status.kind === 'offline'
      ? t('projects.open.pickAnother')
      : props.machineName
        ? t('projects.open.change')
        : t('common.choose');
  if (props.managedPlace) {
    return (
      <ItemGroup title={t('projects.open.where')} description={props.description}>
        <Item
          testID="projects.open.where.row"
          title={props.managedPlace.name}
          subtitle={props.managedPlace.hint ?? undefined}
          icon={<Icon name="terminal" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
        />
      </ItemGroup>
    );
  }
  return (
    <ItemGroup title={t('projects.open.where')} description={props.description}>
      <DropdownMenu
        testID="projects.open.where"
        open={open}
        onOpenChange={setOpen}
        items={items}
        // The canonical machine-picker rows (MachineSelector's dropdown): item rows with the chosen one checked.
        rowKind="item"
        variant="selectable"
        // The same rule as the other Machine pickers: a long inventory gets a search field.
        search={props.items.length >= 10}
        searchPlaceholder={t('newSession.machinePicker.searchPlaceholder')}
        selectedId={props.selectedId}
        onSelect={(id) => {
          setOpen(false);
          props.onSelect(id);
        }}
        trigger={({ toggle }) => (
          <Item
            testID="projects.open.where.row"
            title={props.machineName ?? t('projects.open.chooseMachine')}
            // An online Machine says so through the one inline Status (UI refinements 2026-11-15 08:57Z).
            subtitle={status.kind === 'online' && subtitle !== undefined ? <InlineStatus tone="success" label={subtitle} /> : subtitle}
            icon={
              <Icon
                name={resolveMachineKindGlyph({ isThisComputer: props.isThisComputer, platform: props.platform })}
                size={ICON_SIZE.md}
                color={theme.colors.text.secondary}
              />
            }
            onPress={toggle}
            showChevron={props.compact}
            {...(props.compact
              ? {}
              : {
                  rightElementOutsidePressable: true,
                  rightElement: (
                    <RoundButton
                      testID="projects.open.where.change"
                      size="small"
                      display="secondary"
                      title={changeLabel}
                      onPress={toggle}
                    />
                  ),
                })}
          />
        )}
      />
    </ItemGroup>
  );
});

export type ProjectOpenUseRowModel = Readonly<{
  use: ProjectOpenUse;
  title: string;
  subtitle: string | undefined;
  /** Several checkouts to start from: the selected row's quiet Change opens them (the Where row's pattern). */
  checkoutChoice?: Readonly<{
    items: readonly DropdownMenuItem[];
    selectedId: string | null;
    onSelect: (id: string) => void;
  }>;
}>;

/**
 * "Use" (lab `openForm` Use): the reachable ways to open, existing first. Two or more are a radio
 * group; exactly one is a statement, not a choice. The selected clone or copy carries its
 * destination inline with a quiet Change; a worktree names its new branch under its row. The selected
 * copy discloses only what the person decides in place, in this same sheet: its folder, then the
 * host's `copyFields` (sync mode and a folded Files row).
 */
export const ProjectOpenUseSection = React.memo(function ProjectOpenUseSection(
  props: Readonly<{
    rows: readonly ProjectOpenUseRowModel[];
    selected: ProjectOpenUse | null;
    destination: string;
    destinationPlaceholder: string;
    destinationError?: string;
    branch: string;
    onSelect: (use: ProjectOpenUse) => void;
    onChangeDestination: (path: string) => void;
    onChangeBranch: (branch: string) => void;
    /** Rows the selected copy discloses after its folder. */
    copyFields?: React.ReactNode;
  }>,
) {
  const { theme } = useUnistyles();
  const presentationTheme = usePluginUiTheme(theme);
  const [editingDestination, setEditingDestination] = React.useState(false);
  // A refused folder sits below the fold on a phone, under the button that was just pressed.
  const destinationRef = React.useRef<React.ComponentRef<typeof FieldTextInput>>(null);
  const scrollSource = usePopoverScrollSourceRef();
  const reducedMotion = useReducedMotionPreference();
  const revealDestination = useEventCallback(() => revealInScrollSource(destinationRef.current, scrollSource, { reducedMotion }));
  React.useEffect(() => {
    if (props.destinationError) revealDestination();
  }, [props.destinationError, revealDestination]);
  if (props.rows.length === 0) return null;
  const choice = props.rows.length > 1;
  return (
    <ItemGroup
      title={t('projects.open.use')}
      description={t('projects.open.noAgent')}
      {...(choice ? { accessibilityRole: 'radiogroup' as const } : {})}
    >
      {props.rows.flatMap((row, index) => {
        const selected = choice ? row.use === props.selected : true;
        const carriesDestination =
          selected && (row.use === 'clone' || row.use === 'copy');
        // Copy always names its target; a clone shows its suggested folder until Change or an empty one asks.
        const showDestination =
          carriesDestination &&
          (row.use === 'copy' ||
            editingDestination ||
            !props.destination.trim());
        const nodes: React.ReactNode[] = [
          <Item
            key={row.use}
            testID={`projects.open.use.${row.use}`}
            title={row.title}
            subtitle={row.subtitle}
            showChevron={false}
            {...(choice
              ? {
                  leftElement: (
                    <HappierRadioMark
                      selected={selected}
                      theme={presentationTheme}
                    />
                  ),
                  accessibilityRole: 'radio' as const,
                  accessibilityChecked: selected,
                  itemGroupRadioIndex: index,
                  selected,
                  onPress: () => props.onSelect(row.use),
                }
              : props.selected !== row.use
                ? {
                    // A draft retained before its only way was taken: pressing the statement takes it.
                    onPress: () => props.onSelect(row.use),
                  }
                : {})}
            {...(selected && row.checkoutChoice
              ? {
                  rightElementOutsidePressable: true,
                  rightElement: <ProjectOpenCheckoutChoice use={row.use} choice={row.checkoutChoice} />,
                }
              : {})}
            {...(row.use === 'clone' && selected && !showDestination
              ? {
                  rightElementOutsidePressable: true,
                  rightElement: (
                    <RoundButton
                      testID="projects.open.destination.change"
                      size="small"
                      display="inverted"
                      title={t('projects.open.change')}
                      onPress={() => setEditingDestination(true)}
                    />
                  ),
                }
              : {})}
          />,
        ];
        if (showDestination) {
          nodes.push(
            <FieldValueItem
              key={`${row.use}:destination`}
              testID="projects.open.destination"
              fieldTestID="projects.open.destination.field"
              fieldRef={destinationRef}
              title={t(row.use === 'clone' ? 'projects.open.cloneInto' : 'projects.open.copyInto')}
              value={props.destination}
              placeholder={props.destinationPlaceholder}
              error={props.destinationError}
              autoCapitalize="none"
              monospace
              autoFocus={editingDestination}
              onCommit={(text) => {
                props.onChangeDestination(text);
                if (text.trim()) setEditingDestination(false);
                return text;
              }}
              onDraftChange={(text) => {
                // Typing keeps the field until it commits, even when it opened because the folder was empty.
                setEditingDestination(true);
                props.onChangeDestination(text);
              }}
            />,
          );
        }
        if (selected && row.use === 'copy' && props.copyFields) {
          nodes.push(<React.Fragment key="copy:fields">{props.copyFields}</React.Fragment>);
        }
        if (selected && row.use === 'worktree') {
          nodes.push(
            <FieldValueItem
              key="worktree:branch"
              testID="projects.open.branchName"
              title={t('projects.open.branch')}
              value={props.branch}
              autoCapitalize="none"
              onCommit={(text) => {
                props.onChangeBranch(text.trim());
                return text.trim();
              }}
              onDraftChange={props.onChangeBranch}
            />,
          );
        }
        return nodes;
      })}
    </ItemGroup>
  );
});

/** The checkout a selected existing/worktree row starts from, changed through a menu like Where's. */
function ProjectOpenCheckoutChoice(props: Readonly<{ use: ProjectOpenUse; choice: NonNullable<ProjectOpenUseRowModel['checkoutChoice']> }>) {
  const [open, setOpen] = React.useState(false);
  return (
    <DropdownMenu
      testID={`projects.open.use.${props.use}.checkout`}
      open={open}
      onOpenChange={setOpen}
      items={props.choice.items}
      // The checkouts' names and folders set the menu's width, not the small Change button.
      matchTriggerWidth={false}
      rowKind="item"
      variant="selectable"
      selectedId={props.choice.selectedId}
      onSelect={(id) => {
        setOpen(false);
        props.choice.onSelect(id);
      }}
      trigger={({ toggle }) => (
        <RoundButton
          testID={`projects.open.use.${props.use}.checkout.change`}
          size="small"
          display="secondary"
          // Nothing chosen yet among several: the same menu, asking rather than changing.
          title={props.choice.selectedId ? t('projects.open.change') : t('common.choose')}
          onPress={toggle}
        />
      )}
    />
  );
}
