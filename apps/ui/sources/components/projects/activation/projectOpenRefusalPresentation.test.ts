import { describe, expect, it } from 'vitest';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { t } from '@/text';
import { OpenProjectResultV1Schema, projectOpenProjectRefusalV1, type OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { INSTALLATION_KEY_REFUSAL_CODES_V1 } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { projectOpenRefusalPresentation, readProjectOpenPrivateDestinationReview } from './projectOpenRefusalPresentation';

describe('Project Open refusal presentation', () => {
    it('names the refused nested repository in Project Open and its Action result', () => {
        const code = 'workspace_file_unsupported';
        const message = 'packages/inner is a separate Git repository inside this folder. Copy it separately.';
        const refusal = OpenProjectResultV1Schema.parse({ kind: 'refused', code, message });
        if (refusal.kind !== 'refused') throw new Error('Expected Project Open to refuse');
        expect(projectOpenRefusalPresentation(code, null, undefined, null, undefined, null, undefined, refusal.message))
            .toMatchObject({ title: message, details: [code] });
        expect(projectOpenProjectRefusalV1(refusal)).toMatchObject({ errorCode: code, error: message });
    });

    it('explains why Git files were refused and how to choose All files', () => {
        expect(projectOpenRefusalPresentation('git_selection_unavailable', null)).toEqual({
            title: t('workspaceSync.error.gitPreparationFailed'), details: ['git_selection_unavailable'],
        });
    });
    it.each(INSTALLATION_KEY_REFUSAL_CODES_V1)('shows computer key recovery for %s', code => {
        expect(projectOpenRefusalPresentation(code, null)).toEqual({
            title: t('deploymentRecovery.remedy.installation_key_unbound'), details: [code],
        });
    });
    it('asks the person to pair the computer again when its Account key is outdated', () => {
        expect(projectOpenRefusalPresentation(PAIRING_CONTENT_RELINK_REQUIRED, null)).toEqual({
            title: t('errors.ownMachineKeysOutdated'), details: [PAIRING_CONTENT_RELINK_REQUIRED],
        });
    });
    it.each([
        ['ssh://git@gitlab.com:22/acme/app.git', 'gitlab.com', 'ssh -T git@gitlab.com'],
        ['git@forge.example:acme/app.git', 'forge.example', 'ssh -T git@forge.example'],
        ['ssh://git@forge.example:2222/acme/app.git', 'forge.example', 'ssh -T -p 2222 git@forge.example'],
    ])('names the unverified Git host and a terminal command for %s', (url, host, command) => {
        const cause = { phase: 'scm.repository_auth.git', errorClass: 'Error', errorCode: null,
            httpStatus: null, nativeErrorReason: 'ssh_host_key_unverified' } as const;
        const shown = projectOpenRefusalPresentation('COMMAND_FAILED', null, undefined, 'acme/app', cause,
            undefined, undefined, undefined, url);
        expect(shown.title).toContain(host);
        expect(shown.description).toContain(command);
        expect(shown.description).toMatch(/HTTPS/u);
    });

    it('directs a changed host key to verification and keeps SSH key rejection on the sign-in path', () => {
        const cause = { phase: 'scm.repository_auth.git', errorClass: 'Error', errorCode: null, httpStatus: null } as const;
        const changed = projectOpenRefusalPresentation('COMMAND_FAILED', null, undefined, null,
            { ...cause, nativeErrorReason: 'ssh_host_key_changed' }, undefined, undefined, undefined, 'git@gitlab.com:acme/app');
        expect(changed.title).toContain('gitlab.com');
        expect(changed.description).toMatch(/check|verify/iu);
        expect(changed.description).not.toContain('ssh -T');

        const denied = projectOpenRefusalPresentation('REMOTE_AUTH_REQUIRED', null, undefined, 'gitlab.com/acme/app',
            { ...cause, nativeErrorReason: 'native_ssh_key_authentication_failed' });
        expect(denied.title).toBe(t('projects.open.gitDenied', { repository: 'gitlab.com/acme/app' }));
        expect(denied.description).toMatch(/SSH key/u);
        expect(denied.description).not.toMatch(/GitHub/u);
    });
    it('shows the credential repair supplied by the owning clone failure', () => {
        expect(projectOpenRefusalPresentation('REMOTE_AUTH_REQUIRED', null, {
            kind: 'auth_required', label: 'Sign in on the selected machine.',
        })).toMatchObject({ title: t('errors.authenticationFailed'), description: 'Sign in on the selected machine.' });
    });
    it('names the repository the Git account could not read, keeping the owner\'s repair beneath it', () => {
        expect(projectOpenRefusalPresentation('REMOTE_AUTH_REQUIRED', null, {
            kind: 'auth_required', label: 'Sign in on the selected machine.',
        }, 'github.com/acme/app')).toMatchObject({
            title: t('projects.open.gitDenied', { repository: 'github.com/acme/app' }),
            description: 'Sign in on the selected machine.',
        });
    });
    it('tells a person without access to the repository which account helps, for an App\'s refusal too', () => {
        expect(projectOpenRefusalPresentation('github_account_access_required', null, undefined, 'github.com/acme/app')).toMatchObject({
            title: t('projects.open.gitDenied', { repository: 'github.com/acme/app' }),
            description: t('projects.open.githubAccountNeeded'),
        });
    });
    it('distinguishes missing clone support from an unavailable Source hosting provider', () => {
        expect(projectOpenRefusalPresentation('FEATURE_UNSUPPORTED', null).title).toBe(t('projects.open.cloneUnsupported'));
        expect(projectOpenRefusalPresentation('BACKEND_UNAVAILABLE', null).title).toBe(t('projects.open.hostingProviderUnavailable'));
    });
    it('offers target recovery without claiming the machine is offline or incapable', () => {
        expect(projectOpenRefusalPresentation('target_mismatch', null)).toMatchObject({
            title: t('projects.open.targetMismatch'), description: t('projects.open.targetMismatchHint'),
        });
    });
    it('guides the user to update a Machine that lacks Project Open', () => {
        expect(projectOpenRefusalPresentation(RPC_ERROR_CODES.UPDATE_REQUIRED, null)).toMatchObject({
            title: t('errors.machineActionUnsupported'), details: [RPC_ERROR_CODES.UPDATE_REQUIRED],
        });
    });
    it('retains distinct Source and transport refusals', () => {
        expect(projectOpenRefusalPresentation('source_changed', null).title).toBe(t('projects.open.sourceChanged'));
        expect(projectOpenRefusalPresentation('machine_unreachable', null).title).toBe(t('workspaceSync.start.blocked.targetMachineOffline'));
    });
    it('names the computer identified by the availability refusal', () => {
        expect(projectOpenRefusalPresentation('target_unavailable', null, undefined, null, undefined, null,
            { reason: 'machine_offline', name: 'Source laptop' }))
            .toMatchObject({ title: t('errors.machineNotAnsweringNamed', { machine: 'Source laptop' }), details: ['target_unavailable'] });
    });
    it.each([
        ['machine_offline', 'errors.machineNotAnswering'],
        ['machine_stopped', 'errors.machineStopped'],
        ['machine_suspended', 'errors.machineSuspended'],
    ] as const)('says the Machine owner\'s %s reason in the Machines sentence, code behind Details', (code, sentence) => {
        expect(projectOpenRefusalPresentation(code, 'main')).toEqual({ title: t(sentence), details: [code] });
    });
    it('gives every typed refusal a cause and a next step, never its code', () => {
        const typed = ['REMOTE_AUTH_REQUIRED', 'REMOTE_RATE_LIMITED', 'FEATURE_UNSUPPORTED', 'BACKEND_UNAVAILABLE', 'target_mismatch',
            'machine_offline', 'machine_stopped', 'machine_suspended', 'ref_not_found', 'invalid_folder', 'source_changed', 'source_unavailable',
            'requester_authority_unavailable', 'requester_account_unavailable', 'session_requester_unavailable',
            'machine_admission_unavailable', 'machine_access_denied', 'invalid_input'];
        for (const code of typed) {
            const shown = projectOpenRefusalPresentation(code, 'main');
            expect(shown.title, code).not.toBe(t('projects.open.failed'));
            expect(shown.title, code).not.toBe(t('projects.open.unsupported'));
            // These titles already say what to do next ("Try again in a few minutes", "Choose a folder…", "Review it, then open again").
            if (!['REMOTE_RATE_LIMITED', 'invalid_folder', 'source_changed', 'machine_offline', 'machine_stopped', 'machine_suspended'].includes(code)) {
                expect(shown.description, code).toBeTruthy();
            }
            expect([shown.title, shown.description], code).not.toContain(code);
            expect(`${shown.title} ${shown.description ?? ''}`, code).not.toMatch(/projects\.open\.|[a-z]+_[a-z_]+/);
        }
    });
    it.each(['invalid_directory', 'INVALID_PATH'])('names an unusable folder and keeps %s behind Details (Projects D2)', code => {
        const shown = projectOpenRefusalPresentation(code, null);
        expect(shown.title).not.toBe(t('projects.open.failed'));
        expect(shown.description).toBeTruthy();
        expect(`${shown.title} ${shown.description}`).not.toContain(code);
        expect(shown.details).toEqual([code]);
    });
    it('names Machine access separately from a failed access check', () => {
        expect(projectOpenRefusalPresentation('machine_access_denied', null).title)
            .not.toBe(projectOpenRefusalPresentation('requester_authority_unavailable', null).title);
    });
    it('says the computer joined another Home when the selected profile no longer matches, retaining the phase for support', () => {
        expect(projectOpenRefusalPresentation('project_open_unavailable', null, undefined, null,
            { phase: 'projects.open.target_profile', errorClass: 'Error', errorCode: 'project_open_unavailable', httpStatus: null }))
            .toEqual({ title: t('newApp.machineHomeMismatch'),
                details: ['project_open_unavailable', 'projects.open.target_profile'] });
    });
    it('asks the person to choose the Machine again when its selected target is no longer current, retaining the phase for support', () => {
        expect(projectOpenRefusalPresentation('project_open_unavailable', null, undefined, null,
            { phase: 'projects.open.target_currentness', errorClass: 'Error', errorCode: 'project_open_unavailable', httpStatus: null }))
            .toEqual({ title: t('projects.open.targetMismatch'), description: t('projects.open.targetMismatchHint'),
                details: ['project_open_unavailable', 'projects.open.target_currentness'] });
    });
    it('says an unclassified failure honestly and keeps what failed behind Details, never the Action id', () => {
        const cause: ActionFailureCauseV1 = { phase: 'projects.open', errorClass: 'TypeError', errorCode: null, httpStatus: null };
        const shown = projectOpenRefusalPresentation('project_open_unavailable', null, undefined, null, cause);
        expect(shown.title).toBe(t('projects.open.failed'));
        expect(shown.description).toBe(t('projects.open.failedHint'));
        expect(shown.details).toEqual(['project_open_unavailable', 'TypeError']);
    });
    it('says a Machine admission refused for its owner only needs the owner, with both codes kept', () => {
        const presentation = projectOpenRefusalPresentation('RPC_FORBIDDEN', null, undefined, null,
            { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 });
        expect(presentation).toEqual({ title: t('errors.custodianOnly'), description: t('projects.open.accessDeniedHint'),
            details: ['RPC_FORBIDDEN', 'custodian_only'] });
    });
    it('names a subfolder the repository lacks and says what to fix, with the code behind Details (TL-A 11-08)', () => {
        const shown = projectOpenRefusalPresentation('repository_subfolder_missing', null, undefined, 'owner/repo', undefined, 'packages/missing');
        expect(shown.title).toBe(t('projects.open.subfolderMissing'));
        expect(shown.description).toBe(t('projects.open.subfolderMissingHint', { subfolder: 'packages/missing' }));
        expect(shown.details).toEqual(['repository_subfolder_missing']);
    });
});

describe('Project Open private destination review', () => {
    // The refusal a member's first Keep updated into an isolated guest returns (ce4efb5cc13).
    const refused = (review?: Partial<NonNullable<Extract<OpenProjectResultV1, { kind: 'refused' }>['destinationReview']>>) => ({
        kind: 'refused' as const, code: 'workspace_private_checkout_review_required', effectAttempted: false,
        ...(review === undefined ? {} : { destinationReview: { accountId: 'member', serverId: 'home', machineId: 'guest-machine',
            destinationParentPath: '/home/member/.happier/projects', destinationDirectoryName: 'app', ...review } }),
    });
    const draft = { serverId: 'home', machineId: 'guest-machine', machineHomeDir: '/home/member' };

    it('reads the proposed private folder as a review for the Machine the person chose, never as an error', () => {
        expect(readProjectOpenPrivateDestinationReview(refused({}), draft)).toEqual({
            destination: '/home/member/.happier/projects/app',
            title: t('projects.open.privateDestinationTitle'),
            description: t('projects.open.privateDestinationReview', { folder: '~/.happier/projects/app' }),
            details: ['workspace_private_checkout_review_required'],
        });
    });

    it('offers no review for another Machine or Home, or when the refusal carries no destination', () => {
        expect(readProjectOpenPrivateDestinationReview(refused({ machineId: 'other' }), draft)).toBeNull();
        expect(readProjectOpenPrivateDestinationReview(refused({ serverId: 'other-home' }), draft)).toBeNull();
        expect(readProjectOpenPrivateDestinationReview(refused(), draft)).toBeNull();
        expect(readProjectOpenPrivateDestinationReview({ ...refused({}), code: 'workspace_private_checkout_required' }, draft)).toBeNull();
    });
});
