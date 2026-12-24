import { expect, it } from 'vitest';
import { readableDesignMessage } from './designMessages.js';

it('keeps sentences for a person and drops codes and the browser\'s own words for a lost connection', () => {
    expect(readableDesignMessage('Your Home cannot be reached.')).toBe('Your Home cannot be reached.');
    for (const raw of ['Failed to fetch', 'TypeError: Load failed', 'NetworkError when attempting to fetch resource.', 'access_denied']) {
        expect(readableDesignMessage(raw)).toBeUndefined();
    }
});
