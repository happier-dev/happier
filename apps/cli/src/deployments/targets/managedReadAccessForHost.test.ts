import { describe, expect, it, vi } from 'vitest';
import type { DatabaseReadRoleSetupResult } from '@happier-dev/databases';
import type { DeploymentDatabaseEndpointV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createManagedReadAccessForHost } from './managedReadAccessForHost';

const endpoint: DeploymentDatabaseEndpointV1 = { connectionString: 'postgresql://db.example.test/app', ca: 'provider-ca' };
const readLogin = 'postgresql://reader:fixture-password@db.example.test:5432/app?sslmode=disable';
const writeLogin = 'postgresql://writer:fixture-writer@db.example.test/app';
const plan = { engine: 'postgresql' as const, database: 'app', role: 'happier_ro_example',
    statements: ['CREATE ROLE happier_ro_example LOGIN PASSWORD $1'] };
const secretRef = { ref: 'shared-secret-reference', resourceRevision: 4 };

function fixture() {
    const connection = { engine: 'postgresql' as const, execute: vi.fn(), close: vi.fn(async () => {}),
        verifyReadRole: vi.fn(async () => ({ ok: true as const })),
        prepareReadRole: vi.fn(async () => plan),
        setupReadRole: vi.fn(async (): Promise<DatabaseReadRoleSetupResult> => ({ ok: true, password: 'fixture-generated' })) };
    const ports = { engine: 'postgresql' as const, database: 'app', signal: new AbortController().signal,
        readEndpoint: vi.fn(async () => endpoint),
        prepareBinding: vi.fn((role: 'readOnlyPassword' | 'write'): (() => Promise<string | undefined>) | undefined =>
            role === 'write' ? async () => writeLogin : undefined),
        readSavedSecret: vi.fn(async () => readLogin), saveSecret: vi.fn(async () => secretRef),
        setBinding: vi.fn(async () => {}),
        open: vi.fn(async (..._args: Parameters<Parameters<typeof createManagedReadAccessForHost>[0]['open']>) => connection) };
    return { connection, ports, access: createManagedReadAccessForHost(ports) };
}

describe('managed read-access setup', () => {
    it.each(['read', 'write'] as const)('starts the provider endpoint read while acquiring the %s binding', async role => {
        const { access, connection, ports } = fixture();
        let finishBinding!: (login: string) => void;
        const pending = new Promise<string>(resolve => { finishBinding = resolve; });
        ports.prepareBinding.mockReturnValueOnce(() => pending);
        const opening = role === 'read' ? access.openRead() : access.openWrite();
        const endpointReadsWhileBinding = ports.readEndpoint.mock.calls.length;
        finishBinding(role === 'read' ? readLogin : writeLogin);
        await expect(opening).resolves.toMatchObject({ connection });
        expect(ports.open.mock.calls.map(call => call.at(4))).toEqual([role]);
        expect(endpointReadsWhileBinding).toBe(1);
    });

    it('refuses reads with both setup choices before opening a connection or fetching a writer', async () => {
        const { access, ports } = fixture();
        ports.readEndpoint.mockRejectedValueOnce(new PluginError({ code: 'database_public_networking_required' }));
        await expect(access.openRead()).rejects.toMatchObject({ code: 'read_role_setup_required' });
        expect(ports.prepareBinding.mock.calls).toEqual([['readOnlyPassword']]);
        expect(ports.readEndpoint).not.toHaveBeenCalled();
        expect(ports.open).not.toHaveBeenCalled();
    });

    it('verifies the selected saved login at the linked endpoint before binding the exact reference', async () => {
        const { access, connection, ports } = fixture();
        await expect(access.attach(secretRef)).resolves.toEqual({ ok: true, status: 'configured' });
        expect(ports.open).toHaveBeenCalledWith('postgresql', 'postgresql://reader:fixture-password@db.example.test/app',
            { ca: 'provider-ca' }, ports.signal, 'read');
        expect(connection.verifyReadRole).toHaveBeenCalledOnce();
        expect(ports.setBinding).toHaveBeenCalledWith(secretRef);
        expect(ports.saveSecret).not.toHaveBeenCalled();
    });

    it('does not send misdirected credentials or persist a login that fails the engine guard', async () => {
        const { access, ports, connection } = fixture();
        ports.readSavedSecret.mockResolvedValueOnce('postgresql://reader:fixture-password@other.example.test/app');
        await expect(access.attach(secretRef)).rejects.toMatchObject({ code: 'target_mismatch' });
        expect(ports.open).not.toHaveBeenCalled();
        connection.verifyReadRole.mockRejectedValueOnce(new Error('fixture-password'));
        await expect(access.attach(secretRef)).rejects.toMatchObject({ code: 'read_role_invalid', message: 'read_role_invalid' });
        expect(ports.setBinding).not.toHaveBeenCalled();
    });

    it('binds pooled logins to the project selected by the provider even on a shared address', async () => {
        const { access, ports } = fixture();
        const pooled = { ...endpoint, loginUsernameSuffix: '.parent-ref' };
        ports.readEndpoint.mockResolvedValue(pooled);
        const login = (user: string) => `postgresql://${user}:fixture-password@db.example.test/app?sslmode=disable`;
        ports.readSavedSecret.mockResolvedValueOnce(login('reader.parent-ref'));
        await expect(access.attach(secretRef)).resolves.toMatchObject({ status: 'configured' });
        expect(ports.open).toHaveBeenLastCalledWith('postgresql', login('reader.parent-ref').split('?')[0],
            { ca: 'provider-ca' }, ports.signal, 'read');

        for (const user of ['reader.other-ref', 'reader', 'reader.cluster.neighbor.parent-ref']) {
            ports.prepareBinding.mockReturnValueOnce(async () => login(user));
            await expect(access.openWrite()).rejects.toMatchObject({ code: 'target_mismatch' });
        }
        expect(ports.open).toHaveBeenCalledTimes(1);

        ports.prepareBinding.mockReturnValueOnce(async () => login('writer.parent-ref'));
        await expect(access.create({ mode: 'apply', role: plan.role, statements: plan.statements }))
            .resolves.toMatchObject({ status: 'configured' });
        expect(ports.saveSecret).toHaveBeenCalledWith(
            'postgresql://happier_ro_example.parent-ref:fixture-generated@db.example.test/app', plan.role);
    });

    it('offers setup for a retained reader at the selected branch’s superseded address', async () => {
        const { access, ports } = fixture();
        const selected = { connectionString: 'postgresql://pool.example.test/app', loginUsernameSuffix: '.parent-ref', ca: 'provider-ca',
            readSupersededConnectionString: async () => 'postgresql://db.parent-ref.supabase.co/app' };
        ports.readEndpoint.mockResolvedValue(selected);
        const login = (host: string, database = 'app') => `postgresql://reader:fixture-password@${host}/${database}`;
        ports.prepareBinding.mockReturnValueOnce(async () => login('db.parent-ref.supabase.co'));
        await expect(access.openRead()).rejects.toMatchObject({ code: 'read_role_setup_required' });
        ports.prepareBinding.mockReturnValueOnce(async () => login('db.other-ref.supabase.co'));
        await expect(access.openRead()).rejects.toMatchObject({ code: 'target_mismatch' });
        // The project's own login at the pooler's transaction port, as saved for the application's DATABASE_URL.
        for (const [project, code] of [['parent-ref', 'write_connection_setup_required'], ['other-ref', 'target_mismatch']] as const) {
            ports.prepareBinding.mockReturnValueOnce(async () => `postgresql://postgres.${project}:fixture-password@pool.example.test:6543/app`);
            await expect(access.openWrite()).rejects.toMatchObject({ code });
        }
        ports.prepareBinding.mockReturnValueOnce(async () => login('db.parent-ref.supabase.co', 'other'));
        await expect(access.openRead()).rejects.toMatchObject({ code: 'target_mismatch' });
        expect(ports.open).not.toHaveBeenCalled();

        ports.readSavedSecret.mockResolvedValueOnce('postgresql://reader.parent-ref:fixture-password@pool.example.test/app');
        await expect(access.attach(secretRef)).resolves.toMatchObject({ status: 'configured' });
        expect(ports.setBinding).toHaveBeenCalledWith(secretRef);
    });

    type ManagedAccess = ReturnType<typeof createManagedReadAccessForHost>;
    it.each([
        ['Workbench writes', (access: ManagedAccess) => access.openWrite()],
        ['read-role preview', (access: ManagedAccess) => access.create({ mode: 'preview' })],
        ['read-role creation', (access: ManagedAccess) => access.create({ mode: 'apply', role: plan.role, statements: plan.statements })],
    ] as const)('offers writer setup for %s when the saved login uses the superseded address', async (_operation, invoke) => {
        const { access, ports } = fixture();
        ports.readEndpoint.mockResolvedValue({ ...endpoint, connectionString: 'postgresql://pool.example.test/app',
            loginUsernameSuffix: '.parent-ref', readSupersededConnectionString: async () => 'postgresql://db.parent-ref.supabase.co/app' });
        ports.prepareBinding.mockReturnValueOnce(async () => 'postgresql://writer:fixture-writer@db.parent-ref.supabase.co/app');
        await expect(invoke(access)).rejects.toMatchObject({ code: 'write_connection_setup_required' });

        ports.prepareBinding.mockReturnValueOnce(async () => 'postgresql://writer:fixture-writer@db.other-ref.supabase.co/app');
        await expect(invoke(access)).rejects.toMatchObject({ code: 'target_mismatch' });
        expect(ports.open).not.toHaveBeenCalled();
        expect(ports.saveSecret).not.toHaveBeenCalled();
        expect(ports.setBinding).not.toHaveBeenCalled();
    });

    it('previews, refuses changed SQL and executes the unchanged plan without projecting the generated secret', async () => {
        const { access, connection, ports } = fixture();
        await expect(access.create({ mode: 'preview' })).resolves.toEqual({ ok: true, status: 'review',
            role: plan.role, statements: plan.statements });
        expect(connection.setupReadRole).not.toHaveBeenCalled();
        connection.setupReadRole.mockResolvedValueOnce({ ok: false, status: 'failed', code: 'database_read_role_plan_changed' });
        await expect(access.create({ mode: 'apply', role: plan.role, statements: ['GRANT ALL'] }))
            .rejects.toMatchObject({ code: 'database_read_role_plan_changed' });
        expect(ports.saveSecret).not.toHaveBeenCalled();
        await expect(access.create({ mode: 'apply', role: plan.role, statements: plan.statements }))
            .resolves.toEqual({ ok: true, status: 'configured' });
        expect(connection.setupReadRole).toHaveBeenCalledWith(plan, ports.signal);
        expect(ports.saveSecret).toHaveBeenCalledWith('postgresql://happier_ro_example:fixture-generated@db.example.test/app', plan.role);
        expect(ports.setBinding).toHaveBeenCalledWith(secretRef);
    });

    it('creates the login in one request when no reviewed statements are given', async () => {
        const { access, connection, ports } = fixture();
        const withOmission = { ok: true as const, password: 'fixture-generated', omittedSchemas: ['vendor'] };
        connection.setupReadRole.mockResolvedValueOnce(withOmission);
        await expect(access.create({ mode: 'apply' })).resolves.toEqual({ ok: true, status: 'configured', omittedSchemas: ['vendor'] });
        expect(connection.prepareReadRole).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^happier_ro_/u), ports.signal);
        expect(connection.setupReadRole).toHaveBeenCalledExactlyOnceWith(plan, ports.signal);
        expect(ports.saveSecret).toHaveBeenCalledExactlyOnceWith(
            expect.stringMatching(/^postgresql:\/\/happier_ro_[0-9a-f]+:fixture-generated@db\.example\.test\/app$/u), expect.stringMatching(/^happier_ro_/u));
        expect(ports.setBinding).toHaveBeenCalledExactlyOnceWith(secretRef);
        expect(ports.open).toHaveBeenCalledTimes(1);
    });

    it('opens the reader and the role-setup writer with the declared unverified trust and reports it', async () => {
        const { access, ports } = fixture();
        ports.readEndpoint.mockResolvedValue({ connectionString: endpoint.connectionString, trust: 'encrypted_unverified' });
        const unverified = { trust: 'encrypted_unverified' };
        await expect(access.attach(secretRef)).resolves.toEqual({ ok: true, status: 'configured', endpointTrust: 'encrypted_unverified' });
        await expect(access.create({ mode: 'preview' })).resolves.toMatchObject({ status: 'review', endpointTrust: 'encrypted_unverified' });
        await expect(access.create({ mode: 'apply', role: plan.role, statements: plan.statements }))
            .resolves.toEqual({ ok: true, status: 'configured', endpointTrust: 'encrypted_unverified' });
        expect(ports.open.mock.calls.map(call => call[2])).toEqual([unverified, unverified, unverified]);
        expect(ports.open.mock.calls.map(call => call.at(4))).toEqual(['read', 'write', 'write']);
    });

    it('names the saved login and the binding refusal when the created role cannot be bound', async () => {
        const { access, ports } = fixture();
        ports.setBinding.mockRejectedValueOnce(new PluginError({ code: 'deployment_conflict',
            failureCause: { phase: 'deployment.bindings.prepare.destination', errorClass: 'Error', errorCode: 'deployment_conflict', httpStatus: null } }));
        const failure = await access.create({ mode: 'apply', role: plan.role, statements: plan.statements }).catch((error: unknown) => error);
        // The role and its Saved Secret exist; the person binds that same secret through Use existing read-only login.
        expect(failure).toMatchObject({ code: 'database_read_role_binding_failed', data: { effectAttempted: true,
            details: { role: plan.role, savedSecretRef: secretRef.ref, resourceRevision: secretRef.resourceRevision },
            failureCause: { phase: 'deployment.bindings.prepare.destination', errorCode: 'deployment_conflict' } } });
        expect(JSON.stringify(failure)).not.toContain('fixture-generated');
        expect(ports.saveSecret).toHaveBeenCalledTimes(1);
    });

    it('relays the provider’s typed endpoint reason instead of a generic unavailable', async () => {
        const { access, ports } = fixture();
        ports.readEndpoint.mockRejectedValueOnce(new PluginError({ code: 'database_public_networking_required', message: 'Turn on Public Networking' }));
        await expect(access.create({ mode: 'preview' })).rejects.toMatchObject({ code: 'database_public_networking_required' });
        ports.readEndpoint.mockRejectedValueOnce(new Error('native detail'));
        await expect(access.create({ mode: 'preview' })).rejects.toMatchObject({ code: 'database_connection_unavailable' });
        expect(ports.open).not.toHaveBeenCalled();
    });
});
