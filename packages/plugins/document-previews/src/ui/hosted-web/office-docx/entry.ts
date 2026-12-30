import { createOfficePageEntry } from '../../office/createOfficePageEntry.js';
import '../../office/word.css';

export const openOffice = createOfficePageEntry('docx', async () => {
    const { createOfficeAdapter } = await import('../../../office/viewer/docx.js');
    return createOfficeAdapter;
}, async (input, options) => {
    const { makeTrackedCopy } = await import('../../../office/loadTrackedCopy.js');
    return makeTrackedCopy(input, options);
});

if (typeof document !== 'undefined') void openOffice();
