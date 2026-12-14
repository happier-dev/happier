import { it } from 'vitest';
import { assertPluginTranslationCoverage } from '../../../../scripts/testing/assertPluginTranslationCoverage.js';
import { PLUGIN_MANIFEST } from './manifest.js';

it('packages a translation for every static Telemetry message in every supported locale', () => {
    assertPluginTranslationCoverage(new URL('../', import.meta.url), PLUGIN_MANIFEST, [
        { sourceRoot: new URL('./', import.meta.url), prefix: 'plugins.telemetry.' },
    ]);
});
