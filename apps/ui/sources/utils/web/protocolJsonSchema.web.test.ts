import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { expect, test } from 'vitest';

import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

test('browser schema validation and workflow diagnostics work under the script policy', async () => {
    const entry = await build({
        stdin: {
            resolveDir: fileURLToPath(new URL('../../../../../', import.meta.url)),
            contents: `
                import {
                    compilePluginJsonSchema,
                    describePluginJsonSchemaValueIssues,
                } from './packages/protocol/src/plugins/actions/jsonSchemaValidation.ts';
                import { compileActionInputJsonSchema } from './packages/protocol/src/actions/actionInputJsonSchemaValidation.ts';
                import { preloadReactDOM } from './apps/ui/sources/utils/web/reactDomCjs.ts';
                import {
                    preloadReactDOM as preloadWebReactDOM,
                    requireReactDOM as requireWebReactDOM,
                } from './apps/ui/sources/utils/web/reactDomCjs.web.ts';

                import { actionSpecToActionDefinitionV1 } from './packages/protocol/src/actions/actionCatalog.ts';
                import { getActionSpec } from './packages/protocol/src/actions/actionSpecs.ts';
                import { validateExecutionRunProfileResult } from './packages/protocol/src/execution/runs/resultContract.ts';
                import { materializeWorkflowAcceptedSnapshotV1 } from './packages/protocol/src/workflows/materializeWorkflowAcceptedSnapshotV1.ts';

                async function workflowDiagnostics() {
                    const action = actionSpecToActionDefinitionV1(getActionSpec('projects.readiness.read'));
                    const workflow = await materializeWorkflowAcceptedSnapshotV1({
                        definition: {
                            version: 1,
                            inputs: [{ name: 'extra', valueType: 'boolean', required: true }],
                            blocks: [{ kind: 'action', id: 'readiness', actionId: action.id, input: {
                                serverId: { kind: 'literal', value: 'server-1' },
                                machineId: { kind: 'literal', value: 'machine-1' },
                                projectId: { kind: 'literal', value: 'project-1' },
                                environments: { kind: 'literal', value: [] },
                                'unexpected/field~%': { kind: 'input', name: 'extra' },
                            } }],
                        },
                        context: {
                            source: { kind: 'inline' },
                            inputs: { extra: true },
                            machineId: 'machine',
                            executionTarget: { kind: 'session' },
                            workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } },
                            origin: { kind: 'direct' },
                            authorization: { principal: { kind: 'host' } },
                        },
                        admission: { kind: 'user' },
                        effects: {
                            resolveTargetAvailability: async () => true,
                            readActionContract: async () => ({ inputSchema: action.inputSchema, outputSchema: action.outputSchema ?? {} }),
                        },
                    });
                    const details = validateExecutionRunProfileResult({
                        'outer%~': { 'rogue/field~%': true },
                    }, { kind: 'json', schema: {
                        type: 'object',
                        properties: {
                            'outer%~': { type: 'object', additionalProperties: false },
                        },
                    } });
                    const patterned = compileActionInputJsonSchema({
                        $schema: 'https://json-schema.org/draft/2020-12/schema',
                        type: 'object',
                        patternProperties: { '^permitted$': { type: 'boolean' } },
                        additionalProperties: false,
                    });
                    const patternedValid = patterned({ permitted: true, 'rejected~/%': true });
                    return {
                        patterned: {
                            valid: patternedValid,
                            issues: describePluginJsonSchemaValueIssues(patterned).map(({ keyword, pointer, schemaPath }) => ({ keyword, pointer, schemaPath })),
                        },
                        workflow: workflow.ok ? workflow : {
                            ok: false,
                            code: workflow.error.code,
                            issues: workflow.error.issues?.map(({ code, path }) => ({ code, path })),
                        },
                        result: details.ok ? details : {
                            ok: false,
                            reason: details.reason,
                            issues: details.issues?.map(({ keyword, pointer, schemaPath }) => ({ keyword, pointer, schemaPath })),
                        },
                    };
                }

                function exercise() {
                    let dynamicJavaScriptBlocked = false;
                    try { new Function('return 1')(); } catch (error) {
                        dynamicJavaScriptBlocked = error instanceof EvalError;
                    }
                    const plugin = compilePluginJsonSchema({
                        type: 'object',
                        required: ['items'],
                        additionalProperties: false,
                        properties: { items: { $ref: '#/definitions/items' } },
                        definitions: {
                            items: {
                                type: 'array',
                                uniqueItems: true,
                                items: {
                                    type: 'string',
                                    format: 'date',
                                    'x-happier-max-utf8-bytes': 10,
                                },
                            },
                        },
                    });
                    const pluginResult = [
                        plugin({ items: ['2024-02-29'] }),
                        plugin({ items: ['2023-02-29'] }),
                        plugin({ items: ['2024-02-29', '2024-02-29'] }),
                        plugin({ items: ['2024-02-29'], _id: 'extra' }),
                        plugin({}),
                        describePluginJsonSchemaValueIssues(plugin).map(({ keyword, pointer }) => ({ keyword, pointer })),
                    ];
                    const refWithSibling = compilePluginJsonSchema({
                        $ref: '#/definitions/text', minLength: 3, definitions: { text: { type: 'string' } },
                    });
                    const multipleOf = compilePluginJsonSchema({ type: 'number', multipleOf: 0.1 });
                    let emptyUnionRejected = false;
                    try { compilePluginJsonSchema({ anyOf: [] }); }
                    catch { emptyUnionRejected = true; }
                    const bytes = compilePluginJsonSchema({ type: 'string', 'x-happier-max-utf8-bytes': 3 });
                    let missingRefRejected = false;
                    try { compilePluginJsonSchema({ properties: { value: { $ref: '#/absent' } } }); }
                    catch { missingRefRejected = true; }
                    const action = compileActionInputJsonSchema({
                        $schema: 'https://json-schema.org/draft/2020-12/schema',
                        type: 'array', prefixItems: [{ const: { a: 1, b: 2 } }], items: false,
                    });
                    const malformedNativeSchemas = [
                        { type: 'number', minimum: '5' },
                        { anyOf: [] },
                        { type: 'string', unknownAssertion: true },
                        { type: 'string', format: 'missing-format' },
                        { properties: { value: { $ref: '#/$defs/missing' } } },
                    ].map(schema => {
                        try {
                            compileActionInputJsonSchema({
                                $schema: 'https://json-schema.org/draft/2020-12/schema',
                                ...schema,
                            });
                            return false;
                        } catch { return true; }
                    });
                    return {
                        malformedNativeSchemas,
                        dynamicJavaScriptBlocked,
                        pluginResult,
                        compatibility: [
                            refWithSibling('ab'), refWithSibling('abc'),
                            multipleOf(0.3), multipleOf(0.2), emptyUnionRejected,
                            bytes('éé'), bytes('éa'), missingRefRejected,
                        ],
                        actionResult: [action([{ b: 2, a: 1 }]), action([{ a: 1, b: 2 }, null])],
                    };
                }
                workflowDiagnostics().then(
                    result => window.workflowDiagnostics = result,
                    error => window.workflowDiagnostics = { error: error.name, message: error.message },
                );
                try { window.result = exercise(); } catch (error) {
                    window.result = { error: error.name, message: error.message };
                }
                Promise.all([preloadReactDOM(), preloadWebReactDOM()]).then(
                    ([generic, web]) => window.reactDomPortalAvailable =
                        typeof generic.createPortal === 'function'
                        && typeof web.createPortal === 'function'
                        && web === requireWebReactDOM(),
                    error => window.reactDomPortalAvailable = error.name,
                );
            `,
        },
        bundle: true,
        conditions: ['happier-source'],
        format: 'esm',
        platform: 'browser',
        define: { 'process.env.NODE_ENV': '"production"' },
        write: false,
    });
    const server = createServer((request, response) => {
        if (request.url === '/app.js') {
            response.writeHead(200, { 'Content-Type': 'application/javascript' });
            response.end(entry.outputFiles[0].text);
        } else {
            response.writeHead(200, {
                'Content-Type': 'text/html',
                'Content-Security-Policy': "script-src 'self'",
            });
            response.end('<!doctype html><script type="module" src="/app.js"></script>');
        }
    });
    let browser;
    try {
        await new Promise<void>((resolveListen, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolveListen);
        });
        browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        const page = await browser.newPage();
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Browser policy fixture did not bind');
        await page.goto(`http://127.0.0.1:${address.port}`);
        type BrowserWitness = Window & {
            result?: unknown;
            reactDomPortalAvailable?: boolean;
            workflowDiagnostics?: unknown;
        };
        await page.waitForFunction(() => {
            const witness = window as BrowserWitness;
            return witness.result !== undefined && witness.reactDomPortalAvailable !== undefined && witness.workflowDiagnostics !== undefined;
        });
        const observed = await page.evaluate(() => {
            const { result, reactDomPortalAvailable, workflowDiagnostics } = window as BrowserWitness;
            return { result, reactDomPortalAvailable, workflowDiagnostics };
        });
        expect(observed.reactDomPortalAvailable).toBe(true);
        expect(observed.result).toEqual({
            malformedNativeSchemas: [true, true, true, true, true],
            dynamicJavaScriptBlocked: true,
            pluginResult: [true, false, false, false, false, [{ keyword: 'required', pointer: '/items' }]],
            actionResult: [true, false],
            compatibility: [false, true, false, true, true, false, true, true],
        });
        expect(observed.workflowDiagnostics).toEqual({
            patterned: { valid: false, issues: [
                { keyword: 'additionalProperties', pointer: '/rejected~0~1%', schemaPath: '#/additionalProperties' },
            ] },
            workflow: { ok: false, code: 'invalid_input', issues: [
                { code: 'unknown_field', path: '/blocks/readiness/input/unexpected~1field~0%' },
            ] },
            result: { ok: false, reason: 'schema_mismatch', issues: [
                { keyword: 'additionalProperties', pointer: '/outer%~0/rogue~1field~0%', schemaPath: '#/properties/outer%25~0/additionalProperties' },
            ] },
        });
    } finally {
        await browser?.close();
        await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    }
});
