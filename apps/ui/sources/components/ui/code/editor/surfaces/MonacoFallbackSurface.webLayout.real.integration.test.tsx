// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { lightTheme } from '@/theme';
import { resolveCodeEditorFontMetrics } from '../codeEditorFontMetrics';
import { resolveCodeEditorTheme } from '../editorTheme';
import { MonacoFallbackSurface } from './MonacoFallbackSurface.web';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const source = [
    '-- Open invoices that the dunning job should chase in production',
    'SELECT number',
    'FROM invoices',
    'WHERE customer_id = $1',
    'ORDER BY due_at;',
].join('\n');

it.each([
    { name: 'wrapped SQL line', width: 356, source, wrapLines: true, visualRows: [0, 2, 3, 4, 5] },
    { name: 'text file with wrapping disabled', width: 356, source, wrapLines: false, visualRows: [0, 1, 2, 3, 4] },
])('aligns source numbers in the fallback for $name', async ({ width, source, wrapLines, visualRows }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const fontMetrics = resolveCodeEditorFontMetrics({ uiFontScale: 1 });
    try {
        await act(async () => { root.render(
            <View style={{ width, height: 190 }}>
                <MonacoFallbackSurface value={source} onChangeText={() => undefined} editable
                    theme={resolveCodeEditorTheme(lightTheme)} fontMetrics={fontMetrics} insetLeft={0}
                    paddingVertical={0} showLineNumbers wrapLines={wrapLines} lineNumberDigits={1} reviewLaneWidth={0} bare={false} />
            </View>,
        ); });
        const numbers = ['1', '2', '3', '4', '5'];
        const combined = numbers.join('\n');
        const layout = await measureWebLayout(host, { viewport: { width: width + 34, height: 844 }, texts: [combined, ...numbers] });
        const rows = layout.textRects(combined)[0]?.textFragments?.filter(rect => rect.width > 0)
            ?? numbers.flatMap(number => layout.textRects(number));
        expect(rows).toHaveLength(5);
        const first = rows[0]!.top;
        expect(rows.map(row => Math.round(row.top - first))).toEqual(visualRows.map(row => row * fontMetrics.lineHeight));
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}, 300_000);
