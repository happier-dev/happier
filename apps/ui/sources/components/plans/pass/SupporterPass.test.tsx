import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

// The QR renderer draws through Skia on native: a platform canvas boundary. The pass's contract
// is what it encodes, so the stub records the data it was given.
vi.mock('@/components/qr', () => ({
    QRCode: (props: { data: string }) => React.createElement('QRCode', props),
}));

// Reanimated runs on the native UI thread; the testkit engine settles each timing at once and calls
// its completion, which is where the pass's turn swaps faces.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ settleTimingCallbacks: true });
});

describe('SupporterPass', () => {
    it('draws no code before joining and encodes the supporter page once the pass has a number', async () => {
        const { SupporterPass } = await import('./SupporterPass');

        const blank = await renderScreen(<SupporterPass editionLabel="Supporter" identity={null} width={240} />);
        expect(blank.root.findAll((node) => (node.type as unknown) === 'QRCode')).toHaveLength(0);
        const blankImage = blank.root.find((node) => node.props.accessibilityRole === 'image');
        expect(blankImage.props.accessibilityLabel).toBeTruthy();

        const joined = await renderScreen(
            <SupporterPass
                editionLabel="Plus"
                identity={{ number: 42, name: 'Leeroy Brun', sinceMs: Date.UTC(2026, 10, 3) }}
                width={240}
            />,
        );
        const codes = joined.root.findAll((node) => (node.type as unknown) === 'QRCode');
        expect(codes.map((node) => node.props.data)).toEqual(['https://happier.dev/s/0042']);
        const image = joined.root.find((node) => node.props.accessibilityRole === 'image');
        expect(image.props.accessibilityLabel).toContain('0042');
    });

    it('previews the next Supporter number on the unowned pass, without a code for a page that does not exist yet', async () => {
        const { SupporterPass } = await import('./SupporterPass');
        const printed = (root: { findAll: (predicate: (node: { type: unknown }) => boolean) => Array<{ props: { children?: unknown } }> }) =>
            root.findAll((node) => (node.type as unknown) === 'Text').map((node) => node.props.children).flat().join(' | ');

        const preview = await renderScreen(<SupporterPass editionLabel="Supporter" identity={null} previewNumber={4} width={240} />);
        expect(printed(preview.root as never)).toContain('Supporter No.');
        expect(printed(preview.root as never)).toContain('0004');
        expect(preview.root.findAll((node) => (node.type as unknown) === 'QRCode')).toHaveLength(0);

        const blank = await renderScreen(<SupporterPass editionLabel="Supporter" identity={null} width={240} />);
        expect(printed(blank.root as never)).toContain('····');
    });

    it('prints a Contributor card with its own number line and the contributors page', async () => {
        const { SupporterPass } = await import('./SupporterPass');
        const card = await renderScreen(
            <SupporterPass card="contributor" editionLabel="Contributor" identity={{ number: 1, name: null, sinceMs: null }} width={240} />,
        );
        expect(card.root.findAll((node) => (node.type as unknown) === 'QRCode').map((node) => node.props.data)).toEqual(['https://happier.dev/contributors']);
        const printed = card.root.findAll((node) => (node.type as unknown) === 'Text').map((node) => node.props.children).flat().join(' | ');
        expect(printed).toContain('Contributor No.');
        expect(printed).toContain('happier.dev/contributors');
        expect(printed).not.toContain('Supporter No.');
        expect(card.root.find((node) => node.props.accessibilityRole === 'image').props.accessibilityLabel).toContain('0001');
    });

    it('turns over to the number when it arrives while the pass is on screen', async () => {
        const { SupporterPass } = await import('./SupporterPass');
        function Joining() {
            const [identity, setIdentity] = React.useState<null | { number: number; name: string | null; sinceMs: number | null }>(null);
            React.useEffect(() => {
                const arrive = setTimeout(() => setIdentity({ number: 42, name: null, sinceMs: null }), 100);
                return () => clearTimeout(arrive);
            }, []);
            return <SupporterPass editionLabel="Supporter" identity={identity} width={240} />;
        }
        const screen = await renderScreen(<Joining />);
        const label = () => screen.root.find((node) => node.props.accessibilityRole === 'image').props.accessibilityLabel as string;
        expect(label()).not.toContain('0042');

        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 250));
        });
        expect(label()).toContain('0042');
    });
});
