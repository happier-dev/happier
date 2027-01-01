import { expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { errorMessage, failureText, presentDesignActionFailure, readableDesignMessage, refusalText, sayRefusedDesignActions } from './designMessages.js';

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

it('tells the host that the Home never answered, so its words are about the connection', async () => {
    const asked: string[] = [];
    const host = { version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }), presentActionFailure: async (failure: { errorCode: string }) => {
        asked.push(failure.errorCode);
        return { reason: 'x', nextStep: null, technicalDetails: [] };
    } } as unknown as Parameters<typeof presentDesignActionFailure>[0];
    const signal = new AbortController().signal;
    await presentDesignActionFailure(host, new PluginError({ code: 'action_failed', message: 'Failed to fetch' }), signal);
    await presentDesignActionFailure(host, new PluginError({ code: 'action_failed', message: 'The picture is too large.' }), signal);
    expect(asked).toEqual(['network_error', 'action_failed']);
});

it('uses the Home connection sentence for an unreachable Account KV transport without a host', async () => {
    const error = new PluginError({ code: 'plugin_account_storage_unavailable',
        retryable: true, message: 'Plugin Account KV transport is unavailable' });
    const sentence = 'This Home didn’t answer. Check that it’s running and reachable from this device.';
    expect(errorMessage(error, 'Could not load preferences.')).toBe(sentence);
    expect(await refusalText(error, 'Could not load preferences.')).toBe(sentence);
    expect(await failureText(error, 'Could not load preferences.', undefined, new AbortController().signal)).toBe(sentence);
    expect(errorMessage(new PluginError({ code: error.code, message: 'Preferences are unavailable for this Account.' }), '')).
        toBe('Preferences are unavailable for this Account.');
});

it.each(['en', 'ca', 'de', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'])('names the button that posts the comment again in %s', async language => {
    const words = (await import(`../i18n/${language}.json`, { with: { type: 'json' } })).default as Record<string, string>;
    expect(words['plugins.design.ui.commentPostingNotConfirmed']).toContain('{button}');
});

it('names the button of the place the comment was written in', async () => {
    const lost = new PluginError({ code: 'action_outcome_unknown', message: 'The response was lost.' });
    const signal = new AbortController().signal;
    expect(await failureText(lost, 'Not posted.', undefined, signal, 'comment')).toContain('“Post comment”');
    expect(await failureText(lost, 'Not posted.', undefined, signal, 'comment', 'Send')).toContain('“Send”');
});
