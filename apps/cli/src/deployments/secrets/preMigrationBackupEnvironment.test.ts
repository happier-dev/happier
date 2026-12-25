import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { expect, it } from 'vitest';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import type { MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { withTempDir } from '@/testkit/fs/tempDir';
import { sealMachineSecretGrant } from './machineSecretGrant';
import { consumeDeploymentExecEnvForHost, prepareDeploymentBackupEnvironmentForHost } from './deploymentExecEnvPort';
import * as backupEnvironment from './deploymentExecEnvPort';
import { machineSecretGrantTestIssuer, machineSecretGrantTestKeys } from '@/deployments/secrets/machineSecretGrant.testkit';

it.each(['POSTGRES_DB', 'AWS_ACCESS_KEY_ID', 'RESTIC_PASSWORD_FILE'])('resolves both selected database bindings with one retained destination loan when primary is %s', async databaseName => {
    await withTempDir('pre-migration-operands-', async root => {
        const seed = new Uint8Array(32).fill(67);
        const installationXWingPublicKey = (await machineSecretGrantTestKeys(seed)).xWingPublicKey;
        const subject = { v: 1 as const, environmentId: 'environment', machineId: 'machine', installationId: 'installed' };
        const database: Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }> = {
            purpose: 'variable', phase: 'runtime', name: databaseName, grantRef: randomUUID(), source: { kind: 'value', value: 'reviewed database' },
        };
        const secondDatabase: typeof database = {
            purpose: 'variable', phase: 'runtime', name: 'SECOND_DATABASE', grantRef: randomUUID(), source: { kind: 'value', value: 'second reviewed database' },
        };
        const databases = [database, secondDatabase];
        const unselectedVariables = ['APP_SECRET', 'DATABASE_ADMIN_TOKEN'].map((name): typeof database => ({
            purpose: 'variable', phase: 'runtime', name,
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(name), resourceRevision: 1 },
        }));
        const roles = ['repositoryPassword', 'accessKeyId', 'secretAccessKey'] as const;
        const uses = roles.map((role): Extract<EnvironmentSecretBindingV1, { purpose: 'backupDestination' }> => ({
            purpose: 'backupDestination', configKey: 'destination', role,
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(role), resourceRevision: 1 },
        }));
        const grants: MachineSecretGrantV1[] = await Promise.all(roles.map(async role => sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { ...subject, kind: 'secret', resourceId: role,
            resourceRevision: 1 }, installationXWingPublicKey, content: { kind: 'secret', value: `credential-${role}` } })));
        for (const { name, grantRef, source } of databases) {
            if (!grantRef || source.kind !== 'value') throw new Error('Expected a granted plain database value');
            grants.push(await sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { ...subject, kind: 'environmentValues',
                binding: { purpose: 'variable', phase: 'runtime', grantRef } }, installationXWingPublicKey,
                content: { kind: 'environmentValues', binding: { purpose: 'variable', phase: 'runtime', name, grantRef }, definition: source } }));
        }
        const preparation = { ...subject, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, bindings: [...uses, ...databases, ...unselectedVariables], grants,
            backupDestinationUses: uses, backupConfigBaseDir: root, assertCurrent: async () => {} };
        const prepare = Reflect.get(backupEnvironment, 'prepareDeploymentBackupEnvironmentForHost');
        expect(prepare).toBeTypeOf('function');
        for (const invalid of [undefined, { ...database, phase: 'build' }, { ...database, name: 'ABSENT' },
            { ...database, source: uses[0].source }]) {
            await expect(prepare({ repository: 's3:https://storage.invalid/recovery',
                databaseBindings: [database, invalid] as unknown as Parameters<typeof backupEnvironment.prepareDeploymentBackupEnvironmentForHost>[0]['databaseBindings'],
                preparation, signal: new AbortController().signal, isCurrent: () => true }))
                .rejects.toMatchObject({ data: { code: 'secret_missing' } });
            expect(await readdir(root)).toEqual([]);
        }
        const job = new AbortController();
        const opened = await prepareDeploymentBackupEnvironmentForHost({ repository: 's3:https://storage.invalid/recovery', s3: { region: 'eu-west-1' },
            databaseBindings: databases, preparation, signal: job.signal, isCurrent: () => true });
        expect(opened.databases).toEqual(new Map([[database.name, 'reviewed database'], [secondDatabase.name, 'second reviewed database']]));
        expect(await readdir(root), 'selected databases share one protected credential acquisition').toHaveLength(1);
        const attachment = await opened.execEnv.prepare({ backupDestination: { configKey: 'destination' } }, { signal: job.signal });
        expect(await opened.execEnv.prepare({ backupDestination: { configKey: 'destination' } })).toBe(attachment);
        const material = await consumeDeploymentExecEnvForHost(attachment, job.signal);
        try {
            expect(Object.values(material.env)).not.toContain('reviewed database');
            expect(Object.values(material.env)).not.toContain('second reviewed database');
            expect(material.env.APP_SECRET).toBeUndefined();
            expect(material.env.DATABASE_ADMIN_TOKEN).toBeUndefined();
            expect(material.env.AWS_ACCESS_KEY_ID).toBe('credential-accessKeyId');
            expect(await readFile(material.env.RESTIC_PASSWORD_FILE, 'utf8')).toBe('credential-repositoryPassword');
            expect(opened.readAccess()).toMatchObject({ repository: 's3:https://storage.invalid/recovery', s3: { region: 'eu-west-1' } });
            job.abort();
            await opened.dispose();
            // Cancellation closes admission; an active finite native loan keeps
            // its credential files until that child has settled.
            expect(await readFile(material.env.RESTIC_PASSWORD_FILE, 'utf8')).toBe('credential-repositoryPassword');
        } finally { await material.dispose(); await opened.dispose(); }
        expect(await readdir(root)).toEqual([]);
        await expect(opened.execEnv.prepare({ backupDestination: { configKey: 'destination' } })).rejects.toThrow();
    });
});

it('lends device-local Vault password and scoped B2 credentials to restic without a Saved Secret grant', async () => {
    await withTempDir('vault-backup-operands-', async root => {
        const job = new AbortController();
        const opened = await prepareDeploymentBackupEnvironmentForHost({
            repository: 's3:https://s3.eu-central-003.backblazeb2.com/vault/accounts/account/vault',
            s3: { region: 'eu-central-003' },
            backupVaultCredentials: { repositoryPassword: 'local-restic-password', accessKeyId: 'scoped-key', secretAccessKey: 'scoped-secret', readOnly: true },
            databaseBindings: [],
            preparation: { environmentId: 'environment', machineId: 'machine', installationId: 'installed',
                installationXWingSeed: new Uint8Array(32).fill(11), bindings: [], grants: [], backupDestinationUses: [],
                backupConfigBaseDir: root, assertCurrent: async () => {} },
            signal: job.signal, isCurrent: () => true,
        });
        const attachment = await opened.execEnv.prepare({ backupDestination: { configKey: 'destination' } }, { signal: job.signal });
        const material = await consumeDeploymentExecEnvForHost(attachment, job.signal);
        try {
            expect(await readFile(material.env.RESTIC_PASSWORD_FILE, 'utf8')).toBe('local-restic-password');
            expect(material.env.AWS_ACCESS_KEY_ID).toBe('scoped-key');
            expect(material.env.AWS_SECRET_ACCESS_KEY).toBe('scoped-secret');
            expect(opened.readAccess().repository).toContain('accounts/account/vault');
            expect(opened.readAccess().readOnly).toBe(true);
        } finally { await material.dispose(); await opened.dispose(); }
        expect(await readdir(root)).toEqual([]);
    });
});
