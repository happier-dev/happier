import * as React from 'react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierText } from '../text/Text.js';
import { HappierTextLinkButton } from './TextLinkButton.js';

describe('a link among the words of a sentence', () => {
    it('breaks across lines with them and still opens by press and by Enter', async () => {
        let opened = 0;
        const mounted = mountThroughReactNativeWeb(<HappierText testID="sentence">{'\u201c'}<HappierTextLinkButton presentation="prose" testID="link"
            label="Prepare the kitchen for the weekend" Text={HappierText} labelStyle={{ lineHeight: 20 }} hoverColor="black" focusColor="blue"
            onPress={() => { opened++; }} />{'\u201d has no branch.'}</HappierText>);
        try {
            const link = mounted.container.querySelector<HTMLElement>('[data-testid="link"]')!;
            expect(link.getAttribute('role')).toBe('link');
            // One box anywhere between the sentence and its words keeps the whole name on lines of its own.
            for (const part of [link, ...link.querySelectorAll<HTMLElement>('*')]) expect(getComputedStyle(part).display).toBe('inline');
            await act(async () => link.click());
            await act(async () => { link.focus(); link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
            expect(opened).toBe(2);
        } finally { mounted.unmount(); }
    });
});
