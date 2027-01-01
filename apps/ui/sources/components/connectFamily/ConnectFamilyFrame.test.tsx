import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { ConnectFamilyFrame } from './ConnectFamilyFrame';

describe('ConnectFamilyFrame (signed in)', () => {
    it('draws a problem\'s heading as the sheet\'s question title, in one style for every state (FO-VISUAL-C item 9)', async () => {
        const frame = (problem: boolean) => (
            <ConnectFamilyFrame
                signedIn
                end="phone"
                phase={problem ? 'problem' : 'ready'}
                testID="approve"
                problem={problem}
                title={problem ? 'This code has expired' : 'Add the new device?'}
                subtitle={problem ? 'Ask for a new code on the new device.' : 'It signs in to your Account on this Home.'}
                primary={{ label: problem ? 'Scan again' : 'Add phone', onPress: vi.fn(), testID: 'approve-primary' }}
            />
        );
        const screen = await renderScreen(frame(false));
        const titleStyle = () => flattenTestStyle(screen.findHostByTestId('approve-title')!.props.style);
        const subtitleStyle = () => flattenTestStyle(screen.findHostByTestId('approve-subtitle')!.props.style);
        const question = { title: titleStyle(), subtitle: subtitleStyle() };

        await screen.update(frame(true));

        expect(screen.findHostByTestId('approve-title')!.props.children).toBe('This code has expired');
        expect(titleStyle()).toEqual(question.title);
        expect(subtitleStyle()).toEqual(question.subtitle);
    });

    it('ends a problem with nothing else to do in Go to Home, which leaves as its Close does', async () => {
        const leave = vi.fn();
        const screen = await renderScreen(
            <ConnectFamilyFrame signedIn end="team" phase="problem" problem testID="refused" title="This invitation has expired"
                onBack={leave} leave={{ testID: 'refused-leave' }} />,
        );

        expect(screen.getTextContent()).toContain(t('terminal.goToHome'));
        await screen.pressByTestIdAsync('refused-leave');

        expect(leave).toHaveBeenCalledOnce();
    });
});
