import { describe, expect, it } from 'vitest';
import { DEPLOYMENT_SECRET_SCOPE_PURPOSES_V1, projectEnvironmentSecretBindingRequiredUsesV1,
    selectEnvironmentSecretCapturePurposesV1 } from './projectEnvironmentSecretBindingRequiredUsesV1.js';

describe('current Environment secret requirements', () => {
    const runtime = { machineId: 'runtime', installationId: 'runtime-current' };
    const builder = { machineId: 'builder', installationId: 'builder-current' };
    it('projects backup credentials to every current backup runtime recipient, excluding the builder', () => {
        const second = { machineId: 'second-runtime', installationId: 'second-current' };
        const input = { runtimeInstallations: [runtime, second], buildInstallation: builder,
            referencedSavedSecretRevisions: [{ resourceId: 'backup-secret', revision: 1,
                requiredBindings: [{ purpose: 'backupDestination' }] }] };
        expect(projectEnvironmentSecretBindingRequiredUsesV1(input)).toEqual({ status: 'complete', requiredSecretUses: [
            { resourceId: 'backup-secret', resourceRevision: 1, ...runtime, purposes: ['backupDestination'] },
            { resourceId: 'backup-secret', resourceRevision: 1, ...second, purposes: ['backupDestination'] },
        ] });
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ ...input, runtimeInstallations: null })).toEqual({
            status: 'incomplete', requiredSecretUses: [],
        });
    });
    it('routes a managed backup only to the current installation for its saved link', () => {
        const controller = { machineId: 'controller', installationId: 'current-installation' };
        const managedTargetLinkId = 'managed-postgres';
        const input = {
            runtimeInstallations: [runtime],
            buildInstallation: builder,
            managedBackupInstallations: new Map([[managedTargetLinkId, controller]]),
            referencedSavedSecretRevisions: [{ resourceId: 'backup-secret', revision: 1,
                requiredBindings: [{ purpose: 'backupDestination', role: 'repositoryPassword', managedTargetLinkId }] }],
        };
        const expectedUse = { resourceId: 'backup-secret', resourceRevision: 1, ...controller, purposes: ['backupDestination'] };
        expect(projectEnvironmentSecretBindingRequiredUsesV1(input)).toEqual({
            status: 'complete', requiredSecretUses: [expectedUse],
        });
        const dataOnly = { ...input, runtimeInstallations: [] };
        expect(projectEnvironmentSecretBindingRequiredUsesV1(dataOnly)).toEqual({
            status: 'complete', requiredSecretUses: [expectedUse],
        });
        const retired = { ...input, managedBackupInstallations: new Map<string, typeof controller>() };
        expect(projectEnvironmentSecretBindingRequiredUsesV1(retired)).toEqual({
            status: 'incomplete', requiredSecretUses: [],
        });
        expect(selectEnvironmentSecretCapturePurposesV1(input.referencedSavedSecretRevisions, ['backupDestination'])).toEqual([]);
        expect(selectEnvironmentSecretCapturePurposesV1(input.referencedSavedSecretRevisions,
            ['backupDestination'], 'other-link')).toEqual([]);
        expect(selectEnvironmentSecretCapturePurposesV1(input.referencedSavedSecretRevisions,
            ['backupDestination'], managedTargetLinkId)).toEqual(input.referencedSavedSecretRevisions);
    });
    it('keeps build-only and runtime requirements separate and emits only installed subjects', () => {
        const result = projectEnvironmentSecretBindingRequiredUsesV1({ runtimeInstallations: [runtime], buildInstallation: builder,
            referencedSavedSecretRevisions: [
                { resourceId: 'build-secret', revision: 2, requiredBindings: [{ purpose: 'variable', phase: 'build' }], oldExtra: 'ignored' },
                { resourceId: 'runtime-secret', revision: 3, requiredBindings: [{ purpose: 'variable', phase: 'runtime' }] },
            ] });
        expect(result).toEqual({ status: 'complete', requiredSecretUses: [
            { resourceId: 'build-secret', resourceRevision: 2, ...builder, purposes: ['variable'] },
            { resourceId: 'runtime-secret', resourceRevision: 3, ...runtime, purposes: ['variable'] },
        ] });
    });
    it('requires live registry relation facts and retains the existing runtime plus builder destinations', () => {
        const input = { runtimeInstallations: [runtime], buildInstallation: builder,
            referencedSavedSecretRevisions: [{ resourceId: 'registry-secret', revision: 1,
                requiredBindings: [{ purpose: 'registry', targetLinkId: 'registry', access: 'pull' }] }] };
        expect(projectEnvironmentSecretBindingRequiredUsesV1(input).status).toBe('incomplete');
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ ...input, currentRegistryTargetLinkIds: ['other'] }).status).toBe('incomplete');
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ ...input, buildInstallation: null,
            currentRegistryTargetLinkIds: ['registry'] }).status).toBe('incomplete');
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ ...input, currentRegistryTargetLinkIds: ['registry'] })).toEqual({
            status: 'complete', requiredSecretUses: [
                { resourceId: 'registry-secret', resourceRevision: 1, ...builder, purposes: ['registry'] },
                { resourceId: 'registry-secret', resourceRevision: 1, ...runtime, purposes: ['registry'] },
            ],
        });
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ ...input, runtimeInstallations: [],
            currentRegistryTargetLinkIds: ['registry'] })).toEqual({ status: 'complete', requiredSecretUses: [
            { resourceId: 'registry-secret', resourceRevision: 1, ...builder, purposes: ['registry'] },
        ] });
    });
    it('marks legacy, unavailable placement and private operational summaries incomplete', () => {
        const project = (requiredBindings?: unknown) => projectEnvironmentSecretBindingRequiredUsesV1({ runtimeInstallations: [runtime],
            referencedSavedSecretRevisions: [{ resourceId: 'secret', revision: 1,
                ...(requiredBindings ? { requiredBindings } : {}) }] });
        expect(project()).toEqual({ status: 'incomplete', requiredSecretUses: [] });
        for (const purpose of ['domainCredential', 'dataRole']) {
            expect(project([{ purpose }])).toEqual({ status: 'incomplete', requiredSecretUses: [] });
        }
        expect(project([{ purpose: 'variable', phase: 'build' }]).status).toBe('incomplete');
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ runtimeInstallations: null, buildInstallation: builder,
            referencedSavedSecretRevisions: [{ resourceId: 'secret', revision: 1,
                requiredBindings: [{ purpose: 'variable', phase: 'build' }] }] })).toEqual({ status: 'complete',
            requiredSecretUses: [{ resourceId: 'secret', resourceRevision: 1, ...builder, purposes: ['variable'] }] });
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ runtimeInstallations: null,
            referencedSavedSecretRevisions: [{ resourceId: 'secret', revision: 1,
                requiredBindings: [{ purpose: 'variable', phase: 'runtime' }] }] }).status).toBe('incomplete');
        expect(project([{ purpose: 'variable', phase: 'runtime', name: 'PRIVATE_NAME' }])).toEqual({
            status: 'incomplete', requiredSecretUses: [],
        });
    });
    it('deduplicates shared runtime/build subjects and keeps all purposes without mistaking partial facts for completeness', () => {
        expect(projectEnvironmentSecretBindingRequiredUsesV1({ runtimeInstallations: [runtime], buildInstallation: runtime,
            currentRegistryTargetLinkIds: ['registry'],
            referencedSavedSecretRevisions: [{ resourceId: 'secret', revision: 1, requiredBindings: [
                { purpose: 'variable', phase: 'build' }, { purpose: 'variable', phase: 'runtime' }, { purpose: 'registry', targetLinkId: 'registry', access: 'pull' }, { purpose: 'dataRole' },
            ] }] })).toEqual({ status: 'incomplete', requiredSecretUses: [{ resourceId: 'secret', resourceRevision: 1, ...runtime, purposes: ['registry', 'variable'] }] });
    });
    it('scopes deploy requirements to launched purposes without hiding unknown routing', () => {
        const project = (captures: unknown) => projectEnvironmentSecretBindingRequiredUsesV1({ runtimeInstallations: [runtime],
            referencedSavedSecretRevisions: selectEnvironmentSecretCapturePurposesV1(captures, DEPLOYMENT_SECRET_SCOPE_PURPOSES_V1) });
        expect(project([{ resourceId: 'secret', revision: 1, requiredBindings: [
            { purpose: 'dataRole' }, { purpose: 'domainCredential' }, { purpose: 'variable', phase: 'runtime' } ] },
        { resourceId: 'role-only', revision: 1, requiredBindings: [{ purpose: 'dataRole' }] }])).toEqual({ status: 'complete',
            requiredSecretUses: [{ resourceId: 'secret', resourceRevision: 1, ...runtime, purposes: ['variable'] }] });
        expect(project([{ resourceId: 'legacy', revision: 1 }])).toEqual({ status: 'incomplete', requiredSecretUses: [] });
        expect(project('malformed')).toEqual({ status: 'incomplete', requiredSecretUses: [] });
    });
});
