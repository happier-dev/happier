import { describe, expect, it } from 'vitest';

import {
    listUiFeatureToggleDefinitions,
    resolveUiFeatureToggleEnabled,
} from './uiFeatureToggles';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';

const promotedToggleFeatureIds = [
    // Graduated with the Workflows destination (FIN 04 §3.1): the switch governs triggers.
    'workflows',
    // Docs and Markdown fields open in the rich editor; the switch remains the person's own off switch.
    'files.markdownRichEditor',
    'files.reviewComments',
    'files.syntaxHighlighting.advanced',
    'scm.writeOperations',
    'sessions.direct',
    'terminal.embeddedPty',
    // Voice Experience (plan r1 VE-04/VE-06): the composer mark, presence and "Set up voice" are the
    // product's Voice entry; the Settings → Features switch remains the person's own off switch.
    'voice',
] satisfies FeatureId[];

describe('UI promoted feature registry', () => {
    it('registers promoted features as standard enabled-by-default settings toggles', () => {
        const definitionsById = new Map(
            listUiFeatureToggleDefinitions().map((definition) => [definition.featureId, definition]),
        );

        for (const featureId of promotedToggleFeatureIds) {
            expect(definitionsById.get(featureId)).toMatchObject({
                featureId,
                isExperimental: false,
                defaultEnabled: true,
            });
        }
        expect(definitionsById.has('automations')).toBe(false);
        expect(definitionsById.has('sessions.folders')).toBe(false);
    });

    it('enables promoted features without the experiments master switch', () => {
        for (const featureId of [...promotedToggleFeatureIds, 'automations', 'sessions.folders'] as const) {
            expect(resolveUiFeatureToggleEnabled({
                experiments: false,
                featureToggles: {},
            }, featureId)).toBe(true);
        }
    });

    it('preserves an explicit Voice off choice over its standard default', () => {
        expect(resolveUiFeatureToggleEnabled({
            experiments: false,
            featureToggles: { voice: false },
        }, 'voice')).toBe(false);
    });

    it('preserves an explicit rich markdown editor off choice over its standard default', () => {
        expect(resolveUiFeatureToggleEnabled({
            experiments: false,
            featureToggles: { 'files.markdownRichEditor': false },
        }, 'files.markdownRichEditor')).toBe(false);
    });

    it('preserves an explicit source-control read-only choice over its standard default', () => {
        expect(resolveUiFeatureToggleEnabled({
            experiments: false,
            featureToggles: { 'scm.writeOperations': false },
        }, 'scm.writeOperations')).toBe(false);
    });
});
