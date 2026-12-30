import { createOfficePageEntry } from '../../office/createOfficePageEntry.js';
import '../../office/word.css';

export const openOffice = createOfficePageEntry('docx', async () => {
    const { createOfficeAdapter } = await import('../../../office/viewer/docx.js');
    return createOfficeAdapter;
});

if (typeof document !== 'undefined') void openOffice();
