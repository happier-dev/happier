import { afterEach, describe, expect, it } from 'vitest';
import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import { DeploymentFailureRecoveryV1Schema, DEPLOYMENT_RECOVERY_SENTENCES_V1, projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/text/_all';
import * as i18n from '@/text/i18n';
import { readDeploymentRefusalRecovery } from './deploymentPresentation';
import { readDeploymentFailureRecoveryText } from './deploymentRecoveryText';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';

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
            remedy: 'Happier kann diese Compose-Datei nicht lesen. Prüfe das YAML und versuche es dann erneut.',
            nextAction: { destination: 'review', label: 'Compose-Datei korrigieren' },
        });
    });

    it('offers another computer in words when the owner has to share this one again', () => {
        expect(readDeploymentRefusalRecovery('target_unavailable', undefined, undefined, undefined,
            { failureCause: { phase: 'rpc.admission', errorClass: 'RpcError', errorCode: MACHINE_OWNER_SHARE_REQUIRED, httpStatus: 409 } })).toMatchObject({
            nextAction: { destination: 'machines', label: 'Choose a machine' },
        });
    });

    it('says an unnamed failure of the computer in German, in the reason and in its details', async () => {
        const details = projectDeploymentFailureRecoveryV1({}, 'action_failed');
        await speak('de');
        const outcome = presentActionFailureOutcome({ errorCode: 'action_failed', error: 'action_failed', details }, 'deployment');
        expect(outcome.reason).toMatch(/^Happier konnte diese Änderung nicht abschließen/);
        expect(outcome.technicalDetails.map(line => line.value)).not.toContain(details.remedy);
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

    it('names the computer or person secrets were not sent to, after the Action result kept only its closed facts', async () => {
        const refused = (code: string, secretRecipient?: string) => readDeploymentRefusalRecovery(code,
            DeploymentFailureRecoveryV1Schema.parse(projectDeploymentFailureRecoveryV1(secretRecipient ? { secretRecipient } : {}, code)));
        await speak('de');
        expect(refused('installation_key_unbound', 'build-01')).toMatchObject({ nextAction: { destination: 'machines' },
            remedy: expect.stringMatching(/build-01.*Wiederherstellungsschlüssel.*kopple/) });
        expect(refused('secret_recipient_review_required', 'Ada')).toMatchObject({ nextAction: { destination: 'variables' },
            remedy: 'Damit würden Secrets an einen Rechner von Ada gesendet. Es wurde nichts gesendet. Speichere die Variablen selbst, um das zu erlauben.' });
        expect(refused('secret_recipient_review_required')?.remedy).toMatch(/^Damit würden Secrets an den Rechner einer anderen Person/);
    });

    it('names the folder’s computer after the Action result keeps only its closed facts', async () => {
        const code = 'deployment_folder_source_other_machine';
        const details = DeploymentFailureRecoveryV1Schema.parse(projectDeploymentFailureRecoveryV1({ sourceMachineName: 'Studio' }, code));
        await speak('de');
        expect(readDeploymentRefusalRecovery(code, details)).toMatchObject({
            remedy: 'Die Dateien dieser App liegen nur auf Studio. Baue die App auf Studio oder verwende ein Repository.',
            nextAction: { destination: 'settings', label: 'Einstellungen öffnen' },
        });
        expect(readDeploymentRefusalRecovery(code)?.remedy)
            .toBe('Die Dateien dieser App liegen auf einem anderen Rechner. Baue die App auf dem Rechner mit dem Ordner oder verwende ein Repository.');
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
        const untranslated = ids.filter(id => {
            const key = `deploymentRecovery.remedy.${id}` as const;
            const remedy = i18n.t(key);
            return remedy === key || remedy === DEPLOYMENT_RECOVERY_SENTENCES_V1[id].remedy;
        });
        expect(untranslated).toEqual([]);

        // A shared key's refusals name the person who can settle them, each in its own words.
        const shared = (['broker_credential_withdrawn', 'broker_credential_replaced', 'share_again_required', 'access_removed',
            'broker_credential_owner_required', 'broker_signer_unavailable'] as const)
            .map(code => readDeploymentRefusalRecovery(code));
        expect(new Set(shared.map(refusal => refusal?.remedy)).size).toBe(6);
        // Nothing waits for this person's review and another try can't help: the way on is the key in Settings.
        expect(shared.map(refusal => refusal?.nextAction.destination)).toEqual(Array(6).fill('settings'));
    });
});
