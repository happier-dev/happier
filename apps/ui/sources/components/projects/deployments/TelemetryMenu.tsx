import * as React from 'react';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

export type TelemetryMenuMove = Readonly<{
  id: string;
  title: string;
  icon?: React.ReactNode;
  destructive?: boolean;
  onPress: () => void;
}>;

/**
 * The one "…" of a capture view, on an Environment's Telemetry tab and a checkout's Dev servers page: its rare
 * moves (settings, retrying after a gap, turning capture off) and Clear, the destructive one, last.
 */
export function TelemetryMenu({ onOpenSettings = null, onAddTelemetry = null, openingSetup = false, onRetry = null,
  onRestart = null, restarting = false, onTurnOff = null,
  onClear, moves = [], disabled = false,
  testID = 'project-deployments.telemetry.menu' }: Readonly<{
  onOpenSettings?: (() => void) | null;
  onAddTelemetry?: (() => void) | null;
  openingSetup?: boolean;
  onRetry?: (() => Promise<void>) | null;
  onRestart?: (() => void) | null;
  restarting?: boolean;
  onTurnOff?: (() => Promise<void>) | null;
  onClear: (() => Promise<void>) | null;
  /** The moves of the view the menu stands on. They stand before Clear. */
  moves?: readonly TelemetryMenuMove[];
  disabled?: boolean;
  testID?: string;
}>) {
  const [open, setOpen] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const [turningOff, setTurningOff] = React.useState(false);
  const [retrying, setRetrying] = React.useState(false);
  const items: DropdownMenuItem[] = [
    ...(onOpenSettings ? [{ id: 'settings', testID: `${testID}.settings`,
      title: t('deploymentTelemetry.menu.settings') }] : []),
    ...(onAddTelemetry ? [{ id: 'add-telemetry', testID: `${testID}.add-telemetry`,
      title: t('deploymentTelemetry.menu.addTelemetry'), disabled: openingSetup }] : []),
    ...(onRetry ? [{ id: 'retry', testID: `${testID}.retry`,
      title: t('deploymentTelemetry.local.retry'), disabled: retrying }] : []),
    ...(onRestart ? [{ id: 'restart', testID: `${testID}.restart`,
      title: t('localServices.actions.restartTitle'), disabled: restarting }] : []),
    ...(onTurnOff ? [{ id: 'turn-off', testID: `${testID}.turn-off`,
      title: t('deploymentTelemetry.local.turnOff'), disabled: turningOff }] : []),
    ...moves.map(({ onPress: _onPress, ...item }) => ({ ...item, testID: `${testID}.${item.id}` })),
    ...(onClear ? [{ id: 'clear', testID: `${testID}.clear`,
      title: t('deploymentTelemetry.menu.clear'), destructive: true, disabled: clearing }] : []),
  ];
  if (items.length === 0) return null;
  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      items={items}
      matchTriggerWidth={false}
      placement="bottom"
      popoverAccessibilityLabel={t('common.more')}
      onSelect={id => {
        setOpen(false);
        moves.find(move => move.id === id)?.onPress();
        if (id === 'settings') onOpenSettings?.();
        if (id === 'add-telemetry') onAddTelemetry?.();
        if (id === 'restart') onRestart?.();
        if (id === 'retry' && onRetry && !retrying) {
          setRetrying(true);
          void onRetry().finally(() => setRetrying(false));
        }
        if (id === 'turn-off' && onTurnOff && !turningOff) {
          setTurningOff(true);
          void onTurnOff().finally(() => setTurningOff(false));
        }
        if (id === 'clear' && onClear && !clearing) {
          setClearing(true);
          void onClear().finally(() => setClearing(false));
        }
      }}
      trigger={({ toggle }) => (
        <IconButton testID={testID} iconName="dots-three" variant="plain"
          accessibilityLabel={t('common.more')} disabled={disabled} onPress={toggle} />
      )}
    />
  );
}
