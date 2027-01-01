import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({});
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native-svg', () => ({
    SvgXml: (props: any) => React.createElement('SvgXml', props),
}));

describe('FileIcon', () => {
    it('draws a line glyph tinted by the file type in trees (no filled tile)', async () => {
        const { FileIcon } = await import('./FileIcon');
        const ts = await renderScreen(<FileIcon fileName="SettingsModal.tsx" appearance="line" size={16} testID="icon" />);
        const md = await renderScreen(<FileIcon fileName="package.json" appearance="line" size={16} testID="icon" />);

        expect(ts.findAll((node) => (node.type as any) === 'SvgXml')).toHaveLength(0);
        const tsGlyph = ts.findAll((node) => node.props?.name === 'file')[0];
        const mdGlyph = md.findAll((node) => node.props?.name === 'file')[0];
        expect(tsGlyph).toBeTruthy();
        // Tinted by type: two types, two tints.
        expect(tsGlyph?.props.color).not.toBe(mdGlyph?.props.color);
    });

    it('shows a workbook, a letter and slides as what they are, in every format of their kind', async () => {
        const { FileIcon } = await import('./FileIcon');
        const glyph = async (fileName: string) => {
            const screen = await renderScreen(<FileIcon fileName={fileName} appearance="line" size={16} testID="icon" />);
            const { name, color } = screen.findAll((node) => typeof node.props?.name === 'string' && node.props.color)[0]!.props;
            return `${name} ${color}`;
        };
        const kinds: string[] = [];
        for (const [file, other] of [['Prices.xlsx', 'Prices.XLSM'], ['Letter.docx', 'Letter.docm'], ['Open day.pptx', 'Open day.pptm']] as const) {
            kinds.push(await glyph(file));
            expect(await glyph(other)).toBe(kinds.at(-1));
        }
        expect(new Set([...kinds, await glyph('notes.txt')]).size).toBe(4);
    });

    it('keeps the brand tile by default', async () => {
        const { FileIcon } = await import('./FileIcon');
        const screen = await renderScreen(<FileIcon fileName="SettingsModal.tsx" size={16} />);
        expect(screen.findAll((node) => (node.type as any) === 'SvgXml').length).toBeGreaterThan(0);
    });
});
