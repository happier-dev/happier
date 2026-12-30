import * as React from 'react';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { usePaneHeaderSlotContent, type PaneHeaderSlotContent } from '@/components/appShell/panes/paneHeaderSlot';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { buildDiscussionStorageRouteHref } from '@/components/discussions/discussionRoutes';
import {
  DiscussionStoragePane,
  DiscussionStorageRow,
  useDiscussionStorageRead,
  type DiscussionStorageSource,
} from '@/components/storage/discussion/DiscussionStorage';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { t } from '@/text';

const NO_HEADER: PaneHeaderSlotContent = {};
const STORAGE_DISCUSSION_OPEN_COMMAND = 'storage.discussion.open';

/** The optional agent a message without a name goes to. */
export type DiscussionDefaultResponderSetting = Readonly<{
  selectedId: string | null;
  choices: readonly Readonly<{ id: string; title: string; icon?: React.ReactNode }>[];
  disabled: boolean;
  onOpen(): void;
  onSelect(sessionId: string | null): void;
}>;
const RESPONDER_OFF = 'off';

function DefaultResponderRow(props: DiscussionDefaultResponderSetting): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const { choices, selectedId } = props;
  const gone = selectedId !== null && !choices.some((choice) => choice.id === selectedId);
  const items = [
    { id: RESPONDER_OFF, title: t('common.off') },
    ...choices,
    ...(gone ? [{ id: selectedId, title: t('session.collaboration.discussion.controls.defaultResponderGone'), disabled: true }] : []),
  ];
  return (
    <DropdownMenu
      testID="discussion-default-responder"
      open={open && !props.disabled}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) props.onOpen();
      }}
      items={items}
      selectedId={selectedId ?? RESPONDER_OFF}
      onSelect={(id) => props.onSelect(id === RESPONDER_OFF ? null : id)}
      variant="selectable"
      search={false}
      rowKind="item"
      itemTrigger={{
        title: t('session.collaboration.discussion.controls.defaultResponder'),
        subtitle: t('session.collaboration.discussion.controls.defaultResponderHint'),
        itemProps: { testID: 'discussion-default-responder-row', disabled: props.disabled },
      }}
    />
  );
}

/**
 * The Discussion page's Details tab. What came back and the linked work stand first. Then the same operations the header's ⋯ menu lists on a phone, as rows.
 * A toggled policy (the check-in) is a switch saying what applies now; the rest are operations, in the
 * menu's own order, so one owner decides what a Discussion offers. Between them, Storage says what the
 * Discussion's files hold (storage-view lab scene 5 A): in the pane it opens the scoped Storage view in place,
 * under a band that leads back to Details; on a phone it pushes that view's page.
 */
export function DiscussionDetailsPanel(
  props: Readonly<{ actions: readonly PageHeaderMenuAction[]; storage: DiscussionStorageSource; defaultResponder?: DiscussionDefaultResponderSetting; work?: React.ReactNode }>,
): React.ReactElement {
  const phone = useSurfaceStateSize() === 'phone';
  const router = useRouter();
  const { scope, discussionId } = props.storage;
  // The pane reuses this item page. The separate phone page loads items when opened.
  const read = useDiscussionStorageRead(scope, discussionId, phone ? 'summary' : 'items');
  const [storageOpen, setStorageOpen] = React.useState(false);
  const closeStorage = React.useCallback(() => setStorageOpen(false), []);
  const inPane = storageOpen && !phone;
  const header = React.useMemo<PaneHeaderSlotContent>(() => inPane
    ? { subpage: { title: t('artifacts.browser.storageView.title'), onBack: closeStorage } } : NO_HEADER, [closeStorage, inPane]);
  usePaneHeaderSlotContent(header);
  const openStorage = React.useCallback(() => {
    if (phone) router.push(buildDiscussionStorageRouteHref({ serverId: scope.serverId, discussionId, fromDetails: true }) as Href);
    else setStorageOpen(true);
  }, [discussionId, phone, router, scope.serverId]);
  // An agent opens the same Storage the row's press opens (the pane, or the phone's page) through the current UI.
  useCurrentUiContextLocalCommands(React.useMemo(() => [{
    key: STORAGE_DISCUSSION_OPEN_COMMAND,
    title: t('artifacts.browser.storageView.title'),
    description: "Open this Discussion's Storage: its files and their sizes, in the Details pane or as its own page on a phone.",
    invoke: openStorage,
  }], [openStorage]));
  if (inPane) return <DiscussionStoragePane source={props.storage} read={read} />;
  const settings = props.actions.filter(
    (action) => action.checked !== undefined || action.category !== undefined,
  );
  const operations = props.actions.filter(
    (action) => action.checked === undefined && action.category === undefined,
  );
  return (
    <ItemList testID="discussion-details-tab">
      {props.work}
      {settings.length > 0 || props.defaultResponder ? (
        <ItemGroup>
          {props.defaultResponder ? <DefaultResponderRow {...props.defaultResponder} /> : null}
          {settings.map((action) => (
            <Item
              key={action.id}
              testID={action.testID ? `${action.testID}-row` : undefined}
              title={action.title}
              subtitle={action.subtitle}
              disabled={action.disabled}
              loading={action.loading}
              rightElement={
                action.checked === undefined ? undefined : (
                  <Switch
                    testID={action.testID}
                    value={action.checked}
                    disabled={action.disabled}
                    accessibilityLabel={action.title}
                    onValueChange={() => void action.onSelect()}
                  />
                )
              }
              onPress={
                action.checked === undefined
                  ? () => void action.onSelect()
                  : undefined
              }
              showChevron={false}
            />
          ))}
        </ItemGroup>
      ) : null}
      <DiscussionStorageRow read={read} onPress={openStorage} />
      {operations.length > 0 ? (
        <ItemGroup>
          {operations.map((action) => (
            <Item
              key={action.id}
              testID={action.testID}
              title={action.title}
              subtitle={action.subtitle}
              disabled={action.disabled}
              loading={action.loading}
              destructive={action.destructive}
              onPress={() => void action.onSelect()}
              showChevron={false}
            />
          ))}
        </ItemGroup>
      ) : null}
    </ItemList>
  );
}
