import { expect, it } from 'vitest';
import { readProjectReadmePath } from './projectReadmePath';

it('opens the actual root README file and never treats a README directory or nested file as the document', () => {
    expect(readProjectReadmePath([
        { name: 'README.md', type: 'directory' },
        { name: 'ReadMe.MdX', type: 'file' },
        { name: 'docs/README.md', type: 'file' },
    ])).toBe('ReadMe.MdX');
    expect(readProjectReadmePath([{ name: 'package.json', type: 'file' }])).toBeNull();
    expect(readProjectReadmePath([{ name: 'README.MDOWN', type: 'file' }])).toBe('README.MDOWN');
});
