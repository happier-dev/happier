import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const { resolveApprovalPromptTrayMaxHeight, shareApprovalPromptRoom } = await import('./ApprovalPromptChrome');

describe('shareApprovalPromptRoom', () => {
    it('shows a short request whole and lets the long one scroll its facts', () => {
        const bounds = shareApprovalPromptRoom(300, new Map([
            ['permission', { natural: 157, minimum: 129 }],
            ['terminal', { natural: 560, minimum: 101 }],
        ]));
        expect(bounds.get('permission')).toBe(157);
        expect(bounds.get('terminal')).toBe(143);
    });

    it('gives every request its full height when they all fit', () => {
        const bounds = shareApprovalPromptRoom(300, new Map([['a', { natural: 100, minimum: 80 }], ['b', { natural: 120, minimum: 90 }]]));
        expect([bounds.get('a'), bounds.get('b')]).toEqual([100, 120]);
    });

    it('keeps every request readable when their decisions cannot all fit: the tray scrolls between them', () => {
        const bounds = shareApprovalPromptRoom(196, new Map([
            ['failed', { natural: 76, minimum: 76 }],
            ['navigate', { natural: 130, minimum: 105 }],
            ['choose-window', { natural: 178, minimum: 95 }],
            ['long', { natural: 560, minimum: 95 }],
        ]));
        expect([bounds.get('failed'), bounds.get('navigate'), bounds.get('choose-window'), bounds.get('long')]).toEqual([76, 130, 178, 196]);
    });

    it('keeps a long request\'s decision whole when its kept first fact is taller than the tray: the fact scrolls (J12 Team defaults)', () => {
        // A Team defaults request's lead (the whole permission group) made its minimum 900 in a 600 px tray: the
        // decision sat below the tray. Its head and decision (floor 140) fit, so the card takes the tray and scrolls.
        const lone = shareApprovalPromptRoom(600, new Map([['team', { natural: 1400, minimum: 900, floor: 140 }]]));
        expect(lone.get('team')).toBe(600);
        const shared = shareApprovalPromptRoom(600, new Map([['team', { natural: 1400, minimum: 900, floor: 140 }],
            ['short', { natural: 120, minimum: 120, floor: 120 }]]));
        expect(shared.get('short')).toBe(120);
        expect(shared.get('team')).toBe(480);
    });

    it('never gives a request less than its head and decision, nor more than the tray can show', () => {
        const bounds = shareApprovalPromptRoom(150, new Map([['a', { natural: 400, minimum: 110 }], ['b', { natural: 500, minimum: 110 }]]));
        expect([bounds.get('a'), bounds.get('b')]).toEqual([150, 150]);
    });
});

describe('resolveApprovalPromptTrayMaxHeight', () => {
    it('grows a phone tray so the shown card keeps its whole decision above the input (R144-A: 70 px rule, Stop under the composer)', () => {
        // The tray's usual share is 160; the card's head and three actions need 230; the composer leaves 420.
        expect(resolveApprovalPromptTrayMaxHeight({ preferredPx: 160, decisionsPx: 230, ceilingPx: 420 })).toBe(230);
    });
    it('keeps its usual share when the decisions already fit', () => {
        expect(resolveApprovalPromptTrayMaxHeight({ preferredPx: 160, decisionsPx: 120, ceilingPx: 420 })).toBe(160);
    });
    it('never grows past the room the composer leaves; the tray scrolls instead', () => {
        expect(resolveApprovalPromptTrayMaxHeight({ preferredPx: 160, decisionsPx: 500, ceilingPx: 300 })).toBe(300);
    });
    it('stays at its share until the cards and the composer are measured', () => {
        expect(resolveApprovalPromptTrayMaxHeight({ preferredPx: 160, decisionsPx: null, ceilingPx: 420 })).toBe(160);
        expect(resolveApprovalPromptTrayMaxHeight({ preferredPx: 160, decisionsPx: 230, ceilingPx: null })).toBe(160);
    });
});
