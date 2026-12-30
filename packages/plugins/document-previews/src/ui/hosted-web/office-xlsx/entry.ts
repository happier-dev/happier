import { createOfficePageEntry } from '../../office/createOfficePageEntry.js';

export const openOffice = createOfficePageEntry('xlsx', async () => {
    const { createOfficeAdapter } = await import('../../../office/viewer/xlsx.js');
    return createOfficeAdapter;
});

if (typeof document !== 'undefined') void openOffice();
