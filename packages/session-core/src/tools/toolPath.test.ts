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

it.each([
    ['C:\\Work\\Shop', 'c:\\work\\shop\\src\\a.ts', 'src\\a.ts'],
    ['C:\\Work\\Shop\\', 'C:/Work/Shop/src\\a.ts', 'src\\a.ts'],
    ['C:/Work/Shop', 'C:\\Work\\Shop\\src/a.ts', 'src/a.ts'],
    ['\\\\server\\share\\shop', '\\\\server\\share\\shop\\a.ts', 'a.ts'],
    ['C:\\', 'C:\\a.ts', 'a.ts'],
    ['C:\\Work\\Shop', 'C:\\Work\\Shop\\', '<root>'],
    ['C:\\Work\\Shop\\', 'C:\\Work\\Shop', '<root>'],
    ['C:\\Work\\Shop', 'C:\\Work\\Shop2\\a.ts', 'C:\\Work\\Shop2\\a.ts'],
    ['/work/shop', '/work/shop\\a.ts', '/work/shop\\a.ts'],
])('shortens a path in the Session folder %s: %s', (path, file, expected) => {
    const metadata = MetadataSchema.parse({ path, host: 'work' });
    const tool = (name: string) => ({ name, state: 'completed', input: { file_path: file } }) as unknown as ToolCall;
    const titles = createToolTitleCatalog();
    expect(resolveToolPath(file, metadata)).toBe(expected);
    expect(titles.Edit({ tool: tool('Edit'), metadata })).toBe(expected);
    expect(titles.Write({ tool: tool('Write'), metadata })).toBe(expected);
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
