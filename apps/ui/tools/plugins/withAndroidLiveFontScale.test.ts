import { join } from 'node:path';
import { getConfig } from '@expo/config';
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const plugin = require('../../plugins/withAndroidLiveFontScale.js');
const { applyLiveFontScale } = plugin;

const TEMPLATE_CHANGES = 'keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize|assetsPaths';

function manifestWith(configChanges?: string) {
    return { manifest: { application: [{ $: {}, activity: [{
        $: { 'android:name': '.MainActivity', ...(configChanges ? { 'android:configChanges': configChanges } : {}) },
        'intent-filter': [{
            action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
            category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
        }],
    }] }] } };
}

function declaredChanges(manifest: ReturnType<typeof manifestWith>): string[] {
    return manifest.manifest.application[0]!.activity[0]!.$['android:configChanges']!.split('|');
}

describe('withAndroidLiveFontScale', () => {
    it('keeps the running Activity through a text-size change without dropping the other declared changes', () => {
        const once = applyLiveFontScale(manifestWith(TEMPLATE_CHANGES));
        expect(declaredChanges(once)).toEqual([...TEMPLATE_CHANGES.split('|'), 'fontScale']);
        expect(declaredChanges(applyLiveFontScale(once))).toEqual(declaredChanges(once));
    });

    it('is applied by the app config', () => {
        const { plugins } = getConfig(join(__dirname, '../..'), { skipSDKVersionRequirement: true }).exp;
        expect(plugins).toContain('withAndroidLiveFontScale');
    });
});
