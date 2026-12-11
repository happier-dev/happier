import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('opens both Voice preference Action schemas in a hosted browser without compiling provider settings', async () => {
    const bundle = await build({
        stdin: {
            resolveDir: import.meta.dirname,
            contents: `
                import { SessionVoicePreferenceSetInputV1Schema } from './sessionStateFieldActions.ts';
                import { VoiceConversationInUseVoiceSchema } from './voiceConversationActionFamily.ts';

                const preference = {
                    providerContributionId: 'happier.voice.builtin/local-neural',
                    settingFieldPath: 'voiceId',
                    value: 'sample',
                };
                const input = {
                    serverId: 'home',
                    sessionId: 'session',
                    expectedMetadataRevision: 1,
                    preference,
                };
                globalThis.voicePreferenceResult = {
                    actionAccepted: SessionVoicePreferenceSetInputV1Schema.safeParse(input).success,
                    invalidRevisionAccepted: SessionVoicePreferenceSetInputV1Schema.safeParse({
                        ...input, expectedMetadataRevision: -1,
                    }).success,
                    projectionAccepted: VoiceConversationInUseVoiceSchema.safeParse({
                        ...preference, displayName: 'Sample',
                    }).success,
                };
            `,
        },
        bundle: true,
        platform: 'browser',
        format: 'iife',
        write: false,
        logLevel: 'silent',
    });
    const browser = { URL, TextEncoder, TextDecoder, voicePreferenceResult: undefined };
    runInNewContext(bundle.outputFiles[0].text, browser, {
        contextCodeGeneration: { strings: false, wasm: false },
    });
    expect(browser.voicePreferenceResult).toEqual({
        actionAccepted: true,
        invalidRevisionAccepted: false,
        projectionAccepted: true,
    });
});
