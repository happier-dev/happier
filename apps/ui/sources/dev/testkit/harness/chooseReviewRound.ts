import { act, type ReactTestInstance } from 'react-test-renderer';
import { expect, vi } from 'vitest';

type RoundScreen = Readonly<{
    tree: Readonly<{ root: ReactTestInstance }>;
    findHostByTestId: (testID: string) => unknown;
    pressByTestIdAsync: (testID: string) => Promise<unknown>;
}>;

/** Opens another round the way a person does. The menu opens and commits once the press before it has finished. */
export async function chooseReviewRound(screen: RoundScreen, ordinal: number): Promise<void> {
    const { ReviewRoundPicker } = await import('@/components/reviews/detail/ReviewRoundPicker');
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await screen.pressByTestIdAsync('review-detail:rounds');
    await vi.waitFor(async () => {
        await settle();
        expect(screen.findHostByTestId(`review-detail:round:${ordinal}`)).not.toBeNull();
    });
    await screen.pressByTestIdAsync(`review-detail:round:${ordinal}`);
    await vi.waitFor(async () => {
        await settle();
        expect(screen.tree.root.findByType(ReviewRoundPicker).props.selectedRound).toBe(ordinal);
    });
}
