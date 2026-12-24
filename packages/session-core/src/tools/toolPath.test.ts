import { expect, it } from 'vitest';

import { MetadataSchema, type Metadata } from '../state/metadata.js';
import { resolveToolPath } from './toolPath.js';
import { createToolTitleCatalog } from './toolTitleCatalog.js';
import type { ToolCall } from '../messages/index.js';

it('shows a path inside the Session folder relative to it', () => {
    const metadata = MetadataSchema.parse({ path: '/repo', host: 'work' });
    expect(resolveToolPath('/repo/src/a.ts', metadata)).toBe('src/a.ts');
    expect(resolveToolPath('/repository/a.ts', metadata)).toBe('/repository/a.ts');
});

it('keeps the full path for a reader who does not receive the Session folder', () => {
    const shared = { ...MetadataSchema.parse({ path: '/repo', host: 'work' }), path: undefined } as unknown as Metadata; // a public link's opened metadata
    expect(resolveToolPath('/repo/src/a.ts', shared)).toBe('/repo/src/a.ts');
});

it('names the file in a title for a reader who does not receive the Session folder', () => {
    const tool = (path: string) => ({ name: 'Write', state: 'completed', input: { file_path: path } }) as unknown as ToolCall;
    const { Write } = createToolTitleCatalog();
    expect(Write({ tool: tool('/home/alex/work/shop/notes.md'), metadata: null })).toBe('notes.md');
    expect(Write({ tool: tool('C:\\work\\shop\\notes.md'), metadata: null })).toBe('notes.md');
    expect(Write({ tool: tool('/home/alex/work/shop/notes.md'), metadata: MetadataSchema.parse({ path: '/home/alex/work', host: 'work' }) }))
        .toBe('shop/notes.md');
});
