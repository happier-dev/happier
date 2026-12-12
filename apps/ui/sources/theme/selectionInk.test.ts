import Color from 'color';
import { describe, expect, it } from 'vitest';

import { deriveTabInk } from './selectionInk';

describe('deriveTabInk', () => {
    it('lifts the open tab to white on a light bar, and the hovered one half as far', () => {
        const ink = deriveTabInk('#1b1b1f', '#ffffff', false);
        expect(Color(ink.open).hexa()).toBe(Color('rgba(255, 255, 255, 0.7)').hexa());
        expect(Color(ink.hover).hexa()).toBe(Color('rgba(255, 255, 255, 0.38)').hexa());
    });
    it('only gets lighter on a dark bar: the text ink at 4% for the open tab, less for the hovered one', () => {
        const ink = deriveTabInk('#ffffff', '#212120', true);
        expect(Color(ink.open).hexa()).toBe(Color('rgba(255, 255, 255, 0.04)').hexa());
        expect(Color(ink.hover).alpha()).toBeLessThan(Color(ink.open).alpha());
        expect(Color(ink.hover).red()).toBe(255);
    });
});
