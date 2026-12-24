import { expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { readableDesignMessage, refusalText, sayRefusedDesignActions } from './designMessages.js';

it('keeps sentences for a person and drops codes and the browser\'s own words for a lost connection', () => {
    expect(readableDesignMessage('Your Home cannot be reached.')).toBe('Your Home cannot be reached.');
    for (const raw of ['Failed to fetch', 'TypeError: Load failed', 'NetworkError when attempting to fetch resource.', 'access_denied']) {
        expect(readableDesignMessage(raw)).toBeUndefined();
    }
});

it('says a refused Action in the words the host has for it, without holding up the refusal itself', async () => {
    const refusal = new PluginError({ code: 'forbidden', message: 'The Artifact is view-only.' });
    const words = Promise.withResolvers<string>();
    const executeAction = sayRefusedDesignActions(async () => { throw refusal; }, () => words.promise, new AbortController().signal);
    const caught = await executeAction('artifact.update', {}).catch((error: unknown) => error);
    expect(caught).toBe(refusal);
    words.resolve('Diese Design-Arbeit ist schreibgeschützt.');
    expect(await refusalText(caught, 'Not saved.')).toBe('Diese Design-Arbeit ist schreibgeschützt.');
});
