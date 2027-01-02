// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { act, isValidElement } from 'react';
import { expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { packageNameOfSpecifier, readWorkspacePackages, resolveWorkspaceSource } from '../../../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '../../../../../../packages/plugins/social/src/actionIds';
import { compileUniversalPluginUiCommonJs } from '../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler';
import { PLUGIN_UI_COMMON_JS_HOST_MODULES } from './hostModules';
import { evaluatePluginUiCommonJsBundle } from './commonJsEvaluator';

vi.mock('react-native', () => vi.importActual<typeof import('react-native-web')>('react-native-web'));

it('opens a new post in the built native Social Posts page when crypto is absent', async () => {
    const repoRoot = resolve(import.meta.dirname, '../../../../../..');
    const packages = await readWorkspacePackages(repoRoot);
    const resolveSource = (specifier: string) => resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] });
    const artifactId = 'social-posts-native';
    const requestedExport = 'renderSurface';
    const result = await compileUniversalPluginUiCommonJs({
        projectRoot: join(repoRoot, 'packages/plugins/social'),
        entryPath: resolveSource(`@happier-dev/plugins-social/happier-plugin-ui/${artifactId}`), artifactId,
        requestedExports: [requestedExport],
        exportConditions: ['happier-source'],
        resolveSourceImport: (specifier) => packages.has(packageNameOfSpecifier(specifier)) ? resolveSource(specifier) : undefined,
    });
    // Resolve only the artifact's imports. Metro reads workspace sources through
    // the host's lazy require getters, while Vitest loads those sources as ESM.
    const hostModules = Object.fromEntries(await Promise.all(result.externalSpecifiers.map(async (specifier) => {
        if (!Object.hasOwn(PLUGIN_UI_COMMON_JS_HOST_MODULES, specifier)) {
            throw new Error(`The native host does not provide ${specifier}`);
        }
        const namespace: unknown = /^@happier-dev\/(?:plugin-sdk|plugin-ui|protocol)(?:\/|$)/u.test(specifier)
            ? await import(pathToFileURL(resolveSource(specifier)).href)
            : Reflect.get(PLUGIN_UI_COMMON_JS_HOST_MODULES, specifier);
        return [specifier, namespace];
    })));
    const digest = `sha256:${createHash('sha256').update(result.bytes).digest('hex')}`;
    let fixture: PluginUiTestkit | undefined;
    vi.stubGlobal('crypto', undefined);
    try {
        const renderSurface = evaluatePluginUiCommonJsBundle({
            bytes: result.bytes,
            identity: { pluginId: SOCIAL_PLUGIN_ID, artifactId, digest },
            requestedExport, hostModules,
        });
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'native-social-posts', mountNonce: 'mount-1' },
                authorPlugin: { id: SOCIAL_PLUGIN_ID, version: '0.0.0' },
                surface: context => {
                    const page: unknown = Reflect.apply(renderSurface, undefined, [{ ...context, activity: { active: true } }]);
                    if (!isValidElement(page)) throw new Error('Social Posts did not return a React element');
                    return page;
                },
                surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'android' }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: ({ action }): JsonValue => {
                        if (action === 'connectedServices.accounts.list') return { accounts: [{
                            account: {
                                ref: { accountId: 'publisher', service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' } },
                                displayName: 'Publisher', status: 'connected',
                            },
                        }] };
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === SOCIAL_ACTIONS.scheduledList || id === SOCIAL_ACTIONS.draftsList) {
                            return { items: [], nextCursor: null };
                        }
                        return null;
                    },
                },
            });
        });
        if (!fixture) throw new Error('Social Posts did not mount');
        const page = fixture;
        const newPost = await page.findByRole('button', { name: 'New post' });
        await act(async () => { await page.press(newPost); });
        expect(document.querySelector('[aria-label="Post text"]')).toBeInstanceOf(HTMLElement);
    } finally {
        vi.unstubAllGlobals();
        await act(async () => { await fixture?.dispose(); });
    }
});
