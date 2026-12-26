import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import { t } from '@/text';

/** Present the Home's stored attachment bytes, which include the storage envelope. */
export function presentStorageFootprint(storedBytes: number) {
    const size = formatAppDataBytes(storedBytes, { kind: 'storage' });
    return {
        size,
        label: t('artifacts.browser.storageView.footprint.size', { size }),
        overhead: t('artifacts.browser.storageView.footprint.overhead'),
    };
}
