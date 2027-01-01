import { machineRegistrationKeys } from "../../testkit/machineRegistrationKeys.testkit";
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ManagedBootstrapRegistrationV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import type { MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { db } from '@/storage/db';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed/presetPreparation';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

/** What "Prepare ahead" saves with a preset: an image of the same choices that already holds Happier. */
export function withPreparedImage(launch: Parameters<typeof createManagedMachinePresetPreparationBindingV1>[0]['content']['launch'],
    artifact: Readonly<Record<string, JsonValue>>) {
    const { provider, schemaVersion, choices } = launch;
    return { launch, preparation: { enabled: true }, prepared: { status: 'ready' as const, operationId: 'preparation', cliBinaryPath: '/opt/happier/cli-dev/current/happier',
        binding: createManagedMachinePresetPreparationBindingV1({ content: { launch }, machineId: 'device', cliIdentity: 'image', credentialConfigurations: [] }),
        artifact: { contributionRef: provider, schemaVersion, value: { launch: choices, ...artifact } } } };
}

/** The first thing asked of any new computer: its system and home folder. */
export function answerPlatformProbe(command: string): string | undefined {
    return command.includes('uname -s; uname -m') ? 'Linux\nx86_64\n/root\n' : undefined;
}

/**
 * The `happier` command inside a provider's sandbox, the process boundary of the hosted worker specs. It registers through
 * the real Machine route with the sign-in Home handed over, and comes online only after `daemon start`.
 */
export type HostedGuestRegistrationTransport = (request: Readonly<{
    homeTarget: unknown;
    headers: Record<string, string>;
    payload: Record<string, unknown>;
}>) => Promise<Readonly<{ statusCode: number; body: string }>>;

export function createHostedPlainGuest(homeId: string, keys = installationKeyPairFixture(), realFacts?: MachineInstallationPublicFactsV1,
    sendRegistration?: HostedGuestRegistrationTransport) {
    const facts = realFacts ?? { installationId: randomUUID(), installationMlDsa65Pk: encodeBase64(keys.publicKey, 'base64url'),
        installationXWingPk: encodeBase64(new Uint8Array(1216).fill(7), 'base64url') };
    const commands: string[] = [];
    let registered: Readonly<{ machineId: string; token: string }> | undefined;
    /** What the provider's computer does on `daemon restart`: the test decides what the new daemon reports. */
    const daemon: { restart?: () => Promise<void> } = {};

    const enrolled = (machineId: string, pairingAuthentication: 'hostedPlain' | 'restrictedBootstrap') => JSON.stringify({
        kind: 'remote_home_enrollment_result', protocolVersion: 1, success: true, homeServerIdentityId: homeId,
        machineId, encryptionType: 'tokenOnly', pairingAuthentication, remoteProfileId: 'guest-home' });

    async function enroll(stdin: string): Promise<string> {
        const input = JSON.parse(stdin);
        const registration = ManagedBootstrapRegistrationV1Schema.parse(input.bootstrapRegistration);
        if ('kind' in registration && registration.kind === 'hosted') {
            // An encrypted person's Home enrolled this computer itself, from what the Broker signed.
            registered = { machineId: registration.installationBinding.machineId, token: registration.token };
            return enrolled(registered.machineId, 'restrictedBootstrap');
        }
        if (!('kind' in registration) || registration.kind !== 'hosted-plain') throw new Error('Expected the plain registration');
        const { token, machineId } = registration;
        const accountId = (await auth.verifyTokenForRoute(token))?.userId;
        if (!accountId) throw new Error('Home handed over an unusable sign-in');
        const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '2' };
        const payload = {
            id: machineId, metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/root', happyHomeDir: '/root/.happier' }),
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId: facts.installationId,
            ...machineRegistrationKeys(keys), installationXWingPublicKey: facts.installationXWingPk,
            installationProof: signMachineInstallationProof({ privateKey: keys.secretKey, payload: { version: 1, ...machineRegistrationKeys(keys), accountId, machineId,
                installationId: facts.installationId, installationXWingPublicKey: facts.installationXWingPk } }),
            managedEnrollment: input.managedEnrollment,
        };
        function requireRegistration(response: Readonly<{ statusCode: number; body: string }>) {
            if (response.statusCode !== 200) throw new Error(`Guest registration refused: ${response.statusCode} ${response.body}`);
        }
        if (sendRegistration) {
            requireRegistration(await sendRegistration({ homeTarget: input.homeTarget, headers, payload }));
        } else {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                requireRegistration(await app.inject({ method: 'POST', url: '/v1/machines', headers, payload }));
            }, { authentication: 'real' });
        }
        registered = { machineId, token };
        return enrolled(machineId, 'hostedPlain');
    }

    return {
        facts, commands, daemon,
        registration: () => registered,
        async run(command: string, stdin = ''): Promise<string> {
            const platform = answerPlatformProbe(command);
            if (platform !== undefined) return platform;
            const name = ['installation-public-key', 'enroll-remote', 'daemon'].find(item => command.includes(item));
            const restarts = name === 'daemon' && /\brestart\b/.test(command);
            commands.push(restarts ? command : name ?? command);
            if (name === 'installation-public-key') return JSON.stringify(facts);
            if (name === 'enroll-remote') return await enroll(stdin);
            if (name !== 'daemon' || !registered) throw new Error(`Unexpected guest command: ${command}`);
            if (restarts) { await daemon.restart?.(); return JSON.stringify({ ok: true, status: 'restarted' }); }
            const { machineId } = registered;
            await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(), daemonStateVersion: 1 } });
            emitHostedPresetWake({ kind: 'machine', machineId });
            return JSON.stringify({ ok: true });
        },
        /** E2B carries stdin in the environment of one shell command. */
        async runE2b(process: Readonly<{ cmd: string; args: readonly string[]; envs?: Readonly<Record<string, string>> }>): Promise<string> {
            const stdin = process.envs?.HAPPIER_E2B_STDIN_B64;
            return await this.run([process.cmd, ...process.args].join(' '), stdin ? Buffer.from(decodeBase64(stdin)).toString('utf8') : '');
        },
    };
}
