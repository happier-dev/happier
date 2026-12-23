import { expect, it } from 'vitest';

import { MetadataSchema, type Metadata } from '../state/metadata.js';
import { resolveToolPath } from './toolPath.js';

it('shows a path inside the Session folder relative to it', () => {
    const metadata = MetadataSchema.parse({ path: '/repo', host: 'work' });
    expect(resolveToolPath('/repo/src/a.ts', metadata)).toBe('src/a.ts');
    expect(resolveToolPath('/repository/a.ts', metadata)).toBe('/repository/a.ts');
});

it('keeps the full path for a reader who does not receive the Session folder', () => {
    const shared = { ...MetadataSchema.parse({ path: '/repo', host: 'work' }), path: undefined } as unknown as Metadata; // a public link's opened metadata
    expect(resolveToolPath('/repo/src/a.ts', shared)).toBe('/repo/src/a.ts');
});
