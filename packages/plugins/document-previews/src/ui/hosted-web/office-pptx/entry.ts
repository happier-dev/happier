import { createOfficePageEntry } from '../../office/createOfficePageEntry.js';
import '../../office/deck.css';

export const openOffice = createOfficePageEntry('pptx', async () => {
    const { createOfficeAdapter } = await import('../../../office/viewer/pptx.js');
    return createOfficeAdapter;
});

if (typeof document !== 'undefined') void openOffice();
