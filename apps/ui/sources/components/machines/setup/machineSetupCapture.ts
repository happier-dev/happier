import type { MachinePresetItemV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { MachinePresetCaptureInputV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { projectMachineSetupSavedSourceReferenceV1, type MachineSetupSourceEntryV1, type MachineSetupSourceV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';

export type MachineSetupCaptureRow = Readonly<{ key: string; item: MachinePresetItemV1; source: MachineSetupSourceEntryV1 }>;

/**
 * Preview the selected retained Setup and build the references the capture Action will resolve.
 */
export function projectMachineSetupCapture(
  all: MachineSetupSourceV1,
  unticked: ReadonlySet<string>,
) {
  const rows: MachineSetupCaptureRow[] = [];
  const sources: MachineSetupSourceV1 = [];
  const references: MachinePresetCaptureInputV1['capture']['sources'] = [];
  const omittedItems: NonNullable<MachinePresetCaptureInputV1['capture']['omittedItems']> = [];
  all.forEach((source, sourceIndex) => {
    const { items, ...rest } = source.setup;
    (items ?? []).forEach((item, itemIndex) => rows.push({ key: `${sourceIndex}.${itemIndex}`, item, source }));
    const kept = (items ?? []).filter((_, itemIndex) => {
      if (!unticked.has(`${sourceIndex}.${itemIndex}`)) return true;
      omittedItems.push({ sourceIndex, itemIndex });
      return false;
    });
    references.push(projectMachineSetupSavedSourceReferenceV1(source));
    sources.push({ ...source, setup: kept.length > 0 ? { ...rest, items: kept } : rest });
  });
  return { rows, sources, references, omittedItems };
}
