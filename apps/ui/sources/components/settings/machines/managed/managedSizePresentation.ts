import { describeManagedSize as describeSharedManagedSize, managedSizeDimensions as sharedManagedSizeDimensions } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { t } from '@/text';

import { cloudComputerSizeFacts } from './cloudComputerPresentation';

/** A size's processors, in the word the machine picker uses. "cores" is only for what a real computer has or has free. */
export const managedSizeCpu = (count: number): string => t('machineSummary.sizeCpu', { count });

/** What a size declares, each on its own and unbroken: "4 vCPU", "8 GiB", "80 GiB". */
export function managedSizeDimensions(size: Parameters<typeof sharedManagedSizeDimensions>[0]): string[] {
    return sharedManagedSizeDimensions(size, managedSizeCpu);
}

/** "CX32 · 4 vCPU · 8 GiB · 80 GiB": the size's name, then whichever dimensions it declares. */
export function describeManagedSize(title: string, size: Parameters<typeof describeSharedManagedSize>[1]): string {
    return describeSharedManagedSize(title, size, managedSizeCpu);
}

/** A cloud computer's size: "4 vCPU · 8 GiB". `standard` is the computer that plans, limits and prices count hours of. */
export function cloudComputerSizeText(size: HomeComputeSizeV1): string {
    return managedSizeDimensions(cloudComputerSizeFacts(size)).join(' · ');
}
