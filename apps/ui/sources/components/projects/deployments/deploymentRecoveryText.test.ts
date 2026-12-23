import { afterEach, describe, expect, it } from 'vitest';
import { DEPLOYMENT_RECOVERY_SENTENCES_V1, projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/text/_all';
import * as i18n from '@/text/i18n';
import { readDeploymentRefusalRecovery } from './deploymentPresentation';
import { readDeploymentFailureRecoveryText } from './deploymentRecoveryText';

const languages = Object.keys(SUPPORTED_LANGUAGES) as SupportedLanguage[];
const ids = Object.keys(DEPLOYMENT_RECOVERY_SENTENCES_V1) as (keyof typeof DEPLOYMENT_RECOVERY_SENTENCES_V1)[];
const speak = async (language: SupportedLanguage) => {
    await i18n.preloadTranslationsForSettings(language);
    i18n.setPreferredLanguageFromSettings(language);
};
afterEach(() => speak('en'));

const unreadableCompose = [{ failureCause: { phase: 'deployment.compose.parse', errorClass: 'YAMLParseError' } }] as const;

describe('deployment refusals in the App language', () => {
    it('says why a Compose file was refused, and the way to fix it, in German', async () => {
        await speak('de');
        expect(readDeploymentRefusalRecovery('invalid_request', ...unreadableCompose)).toMatchObject({
            remedy: 'Happier kann diese Compose-Datei nicht lesen. Prüfe das YAML und versuch es dann erneut.',
            nextAction: { destination: 'review', label: 'Compose-Datei korrigieren' },
        });
    });

    it('translates a sentence a receipt stored, and leaves words written elsewhere as they are', async () => {
        const stored = projectDeploymentFailureRecoveryV1({}, 'deployment_disk_full');
        await speak('de');
        expect(readDeploymentFailureRecoveryText('deployment_failed', stored).remedy).toMatch(/^Auf dem ausführenden Rechner/);
        expect(readDeploymentFailureRecoveryText('deployment_failed', { remedy: 'Ask Vercel support to lift the limit.' }).remedy)
            .toBe('Ask Vercel support to lift the limit.');
    });

    it('places the file, the image and the Machine it names', async () => {
        await speak('de');
        expect(readDeploymentFailureRecoveryText('deployment_source_unavailable',
            { kind: 'deploymentSourceFileUnavailable', reason: 'absent', path: 'deploy/compose.yaml' }).remedy).toContain('deploy/compose.yaml');
        expect(readDeploymentFailureRecoveryText('machine_admin_access_required',
            { step: 'native_execution', machineId: 'machine-7' }).remedy).toContain('machine-7');
    });

    it('gives a readable general sentence for a code it does not know', async () => {
        await speak('de');
        expect(readDeploymentFailureRecoveryText('a_code_from_next_year').remedy).toMatch(/^Happier konnte diese Änderung nicht abschließen/);
        expect(readDeploymentRefusalRecovery('a_code_from_next_year')).toBeNull();
    });

    it('keeps the English words those of the recovery owner', async () => {
        await speak('en');
        for (const id of ids) {
            expect([i18n.t(`deploymentRecovery.remedy.${id}`), i18n.t(`deploymentRecovery.action.${id}`)], id)
                .toEqual([DEPLOYMENT_RECOVERY_SENTENCES_V1[id].remedy, DEPLOYMENT_RECOVERY_SENTENCES_V1[id].nextAction.label]);
        }
        expect(new Set(ids.map(id => DEPLOYMENT_RECOVERY_SENTENCES_V1[id].remedy)).size, 'a stored sentence names one id').toBe(ids.length);
        const image = { kind: 'deploymentImageResolutionFailure', reason: 'deployment_image_not_found', service: 'web', reference: 'ghcr.io/acme/web:2' };
        expect(readDeploymentFailureRecoveryText('deployment_image_not_found', image).remedy)
            .toBe('The registry could not find image ghcr.io/acme/web:2 for service web. Check the image reference in the Compose file.');
    });

    it.each(languages.filter(language => language !== 'en'))('says every sentence in %s', async language => {
        await speak(language);
        const english = ids.filter(id => i18n.t(`deploymentRecovery.remedy.${id}`) === DEPLOYMENT_RECOVERY_SENTENCES_V1[id].remedy);
        expect(english).toEqual([]);
    });
});
