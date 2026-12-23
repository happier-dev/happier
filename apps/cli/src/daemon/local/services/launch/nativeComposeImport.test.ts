import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { withTempDir } from '@/testkit/fs/tempDir';
import { logger } from '@/ui/logger';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { captureNativeComposeDefinition } from './nativeComposeImport';

describe('native Compose adoption source', () => {
    it('retains native data coordinates and inventories values without disclosing candidates', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-compose-import-'));
        const source = { projectName: 'existing', engineId: 'engine', workingDirectory: root,
            configFiles: [join(root, 'compose.json')], containerIds: ['a'.repeat(64)] };
        const model = { name: 'existing', services: { web: { image: 'app:1',
            command: 'connect https://${USER}:${PASSWORD:-default-private}@example/${OPTIONAL}/${EMPTY:-}',
            environment: { LITERAL: 'literal-private', INHERITED: null, EXPLICIT: '${PASSWORD:?private error}', EMPTY_VALUE: '${ENV_EMPTY:-}' },
            env_file: [{ path: join(root, 'private.env') }], volumes: [{ type: 'bind', source: root, target: '/data' }] } },
            configs: { public: { content: 'nonsecret configuration' }, fromEnvironment: { environment: 'CONFIG_INPUT', content: 'config-private' } },
            secrets: { fromEnvironment: { environment: 'SECRET_INPUT', 'x-#value': 'secret-private' } }, volumes: { data: { name: 'existing_data' } } };
        const variables = { USER: { Name: 'USER', Required: false, DefaultValue: '', PresenceValue: '' },
            PASSWORD: { Name: 'PASSWORD', Required: true, DefaultValue: 'default-private', PresenceValue: '' },
            OPTIONAL: { Name: 'OPTIONAL', Required: false, DefaultValue: '', PresenceValue: '' },
            ENV_EMPTY: { Name: 'ENV_EMPTY', Required: false, DefaultValue: '', PresenceValue: '' },
            EMPTY: { Name: 'EMPTY', Required: false, DefaultValue: '', PresenceValue: '' } };
        const boundary = join(root, 'docker.cjs');
        const original = structuredClone(model);
        delete (original.configs.fromEnvironment as { content?: string }).content;
        delete (original.secrets.fromEnvironment as { 'x-#value'?: string })['x-#value'];
        await writeFile(source.configFiles[0]!, JSON.stringify(original));
        await writeFile(boundary, `const args=process.argv.slice(2);if(!args.includes('config'))process.exit(20);if(process.env.COMPOSE_PROFILES!=='')process.exit(22);if(!args.includes('--variables')&&!args.includes('--no-env-resolution')){if(!args.includes('-'))process.exit(23);const projection=require('node:fs').readFileSync(0,'utf8');if(/default-private|literal-private|PASSWORD|config-private|secret-private/.test(projection))process.exit(24);}process.stdout.write(JSON.stringify(args.includes('--variables')?${JSON.stringify(variables)}:args.includes('--no-env-resolution')?${JSON.stringify(model)}:{services:{web:{environment:{LITERAL:'literal-private',INHERITED:null,EXPLICIT:'default-private',ODD_KEY:'envfile-private',UNSET_FILE:null}}}}));`);
        const exec = createStablePluginExecService({ signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath, args: [boundary] }), resolvePath: async () => root });
        try {
            const captured = await captureNativeComposeDefinition({ exec, source, profiles: [] });
            expect(captured.origin).toEqual({ projectName: 'existing', dockerEndpoint: 'engine', workingDirectory: root });
            expect(captured.variables).toEqual(expect.arrayContaining(['USER', 'PASSWORD', 'OPTIONAL', 'LITERAL', 'INHERITED', 'EXPLICIT', 'ODD_KEY']
                .map(name => expect.objectContaining({ name, phase: 'runtime' }))));
            expect(captured.variables.find(row => row.name === 'PASSWORD')).toMatchObject({ required: true, hasDefault: true });
            expect(captured.variables.find(row => row.name === 'EMPTY')).toMatchObject({ required: false, hasDefault: true });
            expect(captured.variables.find(row => row.name === 'ENV_EMPTY')).toMatchObject({ required: false, hasDefault: true });
            const value = JSON.parse(captured.document);
            expect(value.services.web).not.toHaveProperty('env_file');
            expect(value.services.web.environment).toEqual({ LITERAL: '${LITERAL:?required}', INHERITED: '${INHERITED}',
                EXPLICIT: '${EXPLICIT:?required}', EMPTY_VALUE: '${EMPTY_VALUE:?required}', ODD_KEY: '${ODD_KEY:?required}', UNSET_FILE: '${UNSET_FILE}' });
            expect(value.configs.public.content).toBe('nonsecret configuration');
            expect(value.configs.fromEnvironment).toEqual({ environment: 'CONFIG_INPUT' });
            expect(value.secrets.fromEnvironment).toEqual({ environment: 'SECRET_INPUT' });
            expect(captured.variables).toEqual(expect.arrayContaining(['CONFIG_INPUT', 'SECRET_INPUT'].map(name => expect.objectContaining({ name }))));
            expect(value.services.web.volumes[0].source).toBe(root);
            expect(JSON.stringify(captured)).not.toMatch(/default-private|literal-private|envfile-private|config-private|secret-private|private error/u);
            // Native merge may flatten these references out of its result.
            // Original-file admission must still use the stored-source owner.
            for (const unsupported of [
                { ...model, include: ['other.yaml'] },
                { ...model, services: { web: { ...model.services.web, build: '.' } } },
                { ...model, services: { web: { ...model.services.web, extends: { file: 'other.yaml', service: 'app' } } } },
                { ...model, configs: { settings: { file: './settings.json' } } },
            ]) {
                await writeFile(source.configFiles[0]!, JSON.stringify(unsupported));
                await expect(captureNativeComposeDefinition({ exec, source, profiles: [] })).rejects.toMatchObject({ code: 'needs_repository' });
            }
        } finally { await rm(root, { recursive: true, force: true }); }
    });

    it.each([
        {
            description: 'shared interpolation in two service environments',
            web: { environment: { PG: '${PG}' } },
            worker: { environment: { PG: '${PG}' } },
            variables: { PG: { Name: 'PG', Required: false, DefaultValue: '' } },
            workerInventory: {},
            rows: ['PG'],
            environment: { web: { PG: '${PG:?required}' }, worker: { PG: '${PG:?required}' } },
        },
        {
            description: 'interpolation and two distinct values with the same key (P42-C23)',
            web: { command: 'use ${K}', environment: { K: 'web-fixture' } },
            worker: { environment: { K: 'worker-fixture' } },
            variables: { K: { Name: 'K', Required: false, DefaultValue: '' } },
            workerInventory: {},
            rows: ['K', 'web_K', 'worker_K'],
            environment: { web: { K: '${web_K:?required}' }, worker: { K: '${worker_K:?required}' } },
        },
        {
            description: 'interpolation with a literal and an env-file value using the same key (P42-C23)',
            web: { command: 'use ${K}', environment: { K: 'web-fixture' } },
            worker: { env_file: ['worker.env'] },
            variables: { K: { Name: 'K', Required: false, DefaultValue: '' } },
            workerInventory: { K: 'worker-fixture' },
            rows: ['K', 'web_K', 'worker_K'],
            environment: { web: { K: '${web_K:?required}' }, worker: { K: '${worker_K:?required}' } },
        },
        {
            description: 'shared interpolation in one service and a distinct literal in another',
            web: { environment: { PG: '${PG}' } },
            worker: { environment: { PG: 'worker-fixture' } },
            variables: { PG: { Name: 'PG', Required: false, DefaultValue: '' } },
            workerInventory: {},
            rows: ['PG', 'worker_PG'],
            environment: { web: { PG: '${PG:?required}' }, worker: { PG: '${worker_PG:?required}' } },
        },
        {
            description: 'a literal and an env-file value with the same key (C23)',
            web: { environment: { K: 'web-fixture' } },
            worker: { env_file: ['worker.env'] },
            variables: {},
            workerInventory: { K: 'worker-fixture' },
            rows: ['web_K', 'worker_K'],
            environment: { web: { K: '${web_K:?required}' }, worker: { K: '${worker_K:?required}' } },
        },
    ])('captures binding names for $description', async ({ web, worker, variables, workerInventory, rows, environment }) => {
        await withTempDir('happier-compose-bindings-', async root => {
            const source = { projectName: 'existing', engineId: 'engine', workingDirectory: root,
                configFiles: [join(root, 'compose.json')], containerIds: ['a'.repeat(64)] };
            const model = { services: { web: { image: 'app:1', ...web }, worker: { image: 'app:1', ...worker } } };
            const inventory = { services: { web: {}, worker: { environment: workerInventory } } };
            const boundary = join(root, 'docker.cjs');
            await writeFile(source.configFiles[0]!, JSON.stringify(model));
            await writeFile(boundary, `const args=process.argv.slice(2);
if (args.includes('-') && !${'env_file' in worker}) process.exit(25);
process.stdout.write(JSON.stringify(args.includes('--variables') ? ${JSON.stringify(variables)}
    : args.includes('--no-env-resolution') ? ${JSON.stringify(model)} : ${JSON.stringify(inventory)}));`);
            const exec = createStablePluginExecService({ signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({ command: process.execPath, args: [boundary] }), resolvePath: async () => root });

            const captured = await captureNativeComposeDefinition({ exec, source, profiles: [] });

            expect(captured.variables.map(row => row.name)).toEqual(rows);
            expect(JSON.parse(captured.document).services).toMatchObject({
                web: { environment: environment.web }, worker: { environment: environment.worker },
            });
        });
    });

    it('records only the class and phase when native output that may carry secrets is not JSON', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-compose-import-'));
        const source = { projectName: 'existing', engineId: 'engine', workingDirectory: root,
            configFiles: [join(root, 'compose.json')], containerIds: ['a'.repeat(64)] };
        const boundary = join(root, 'docker.cjs');
        await writeFile(boundary, `process.stdout.write('{"services": secret-private-payload');`);
        const exec = createStablePluginExecService({ signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath, args: [boundary] }), resolvePath: async () => root });
        const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        try {
            const refused: unknown = await captureNativeComposeDefinition({ exec, source, profiles: [] }).catch(error => error);
            expect(refused).toMatchObject({ code: 'compose_source_unavailable' });
            expect(readActionOutputDiagnostic(refused)).toMatchObject({ phase: 'service.compose_import.json',
                failureCause: { errorClass: 'SyntaxError' } });
            expect(log).toHaveBeenCalledTimes(1);
            expect(JSON.stringify([log.mock.calls, readActionOutputDiagnostic(refused)])).not.toMatch(/secret-private-payload/u);
        } finally { log.mockRestore(); await rm(root, { recursive: true, force: true }); }
    });

    it('preserves needs_repository and the Move remedy through Action normalization when capture refuses an unsupported Compose feature (c250)', async () => {
        await withTempDir('happier-compose-needs-repo-', async root => {
            const source = { projectName: 'existing', engineId: 'engine', workingDirectory: root,
                configFiles: [join(root, 'compose.json')], containerIds: ['a'.repeat(64)] };
            const model = { services: { web: { image: 'app:1', build: '.' } } };
            const boundary = join(root, 'docker.cjs');
            await writeFile(source.configFiles[0]!, JSON.stringify(model));
            await writeFile(boundary, `const args=process.argv.slice(2);
process.stdout.write(JSON.stringify(args.includes('--variables') ? {} : ${JSON.stringify(model)}));`);
            const exec = createStablePluginExecService({ signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({ command: process.execPath, args: [boundary] }), resolvePath: async () => root });

            const refused: unknown = await captureNativeComposeDefinition({ exec, source, profiles: [] }).catch(error => error);
            expect(refused).toMatchObject({ code: 'needs_repository' });
            expect(normalizeActionExecutorThrownError(refused)).toMatchObject({
                errorCode: 'needs_repository',
                error: 'Move to a repository, then Prepare if needed',
            });
        });
    });
});
