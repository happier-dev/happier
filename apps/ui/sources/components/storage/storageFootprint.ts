import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';

/** Present the Home's stored attachment bytes, which include the storage envelope. */
export function presentStorageFootprint(storedBytes: number) {
    const size = formatHappierDataBytes(storedBytes, { kind: 'storage' });
    return {
        size,
        label: t('artifacts.browser.storageView.footprint.size', { size }),
        overhead: t('artifacts.browser.storageView.footprint.overhead'),
    };
}
