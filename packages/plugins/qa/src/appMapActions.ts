import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64, type PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { APP_FEATURE_PAGE_FOLDER, AppFeaturePageV1Schema, readAppFeaturePagesV1 } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod';

import { APP_MAP_ACTION_IDS } from './appMapActionIds.js';
import { AppMapReadInputSchema, AppMapReadResultSchema, type AppMapReadResult } from './appMapReadContract.js';

export const appMapCheckoutAccess = {
    id: 'qa-app-map-checkout', capability: 'filesystem',
    reason: 'Read app feature pages and their pictures from the selected project checkout.',
    scope: { locations: [{ root: 'workspace' }], access: ['read'] },
} as const;

async function readAppMap(
    { workspaceId, machineId, pictures }: z.infer<typeof AppMapReadInputSchema>,
    context: PluginInvocationContext,
): Promise<AppMapReadResult> {
    try {
        const checkout = await context.services.worktreeEnvironment?.admitCheckout?.({ workspaceId, machineId, access: 'read' });
        if (!checkout) return { state: 'unavailable', reason: 'no_checkout' };
        if (pictures) {
            const entries = await checkout.listDirectory(APP_FEATURE_PAGE_FOLDER) ?? [];
            const files = new Set(entries.filter(entry => entry.kind === 'file').map(entry => entry.name));
            // Use the same regular-file listing as the catalog. In particular, a
            // caller-supplied name must never turn a symlink into a picture read.
            const names = [...new Set(pictures)].filter(name =>
                files.has(`${name}.md`) && files.has(`${name}.png`) && z.safeParse(AppFeaturePageV1Schema.shape.name, name).success);
            const contents = names.length ? await checkout.readFiles(names.map(name => `${APP_FEATURE_PAGE_FOLDER}/${name}.png`)) : [];
            return {
                state: 'ready', pages: [], unreadable: 0,
                pictures: names.flatMap((name, index) => {
                    const bytes = contents[index];
                    return bytes ? [{ name, pngBase64: encodeBase64(bytes) }] : [];
                }),
            };
        }

        const result = await readAppFeaturePagesV1({
            signal: context.signal,
            list: async () => ({ success: true, entries: await checkout.listDirectory(APP_FEATURE_PAGE_FOLDER) ?? [] }),
            read: async path => {
                try {
                    const [bytes] = await checkout.readFiles([path]);
                    return bytes ? { bytes } : { code: undefined };
                } catch (error) {
                    context.signal.throwIfAborted();
                    if (error instanceof PluginError) throw error;
                    return { code: undefined };
                }
            },
        });
        if (!result.success) return { state: 'unavailable', reason: 'unreadable' };
        const { pages, unreadableFiles } = result;
        return { state: 'ready', pages: pages.map(({ page }) => page), unreadable: unreadableFiles.length,
            ...(unreadableFiles.length ? { unreadableFiles: [...unreadableFiles] } : {}) };
    } catch (error) {
        context.signal.throwIfAborted();
        // Preserve host authorization refusals. Filesystem failures make this checkout unreadable.
        if (error instanceof PluginError) throw error;
        return { state: 'unavailable', reason: 'unreadable' };
    }
}

function actionSchema(schema: z.core.$ZodType): PluginJsonSchema {
    return JSON.parse(JSON.stringify(z.toJSONSchema(schema, { target: 'draft-07' })));
}

export const appMapActions = {
    [APP_MAP_ACTION_IDS.read]: {
        title: 'Read app map',
        execution: { target: 'daemon' },
        scopes: ['global', 'machine'],
        surfaces: ['ui', 'plugin'],
        dangerLevel: 'safe',
        readOnly: true,
        returnsContent: 'files',
        hostAccess: [appMapCheckoutAccess.id],
        inputSchema: actionSchema(AppMapReadInputSchema),
        resultSchema: actionSchema(AppMapReadResultSchema),
        run(value: JsonValue, context: PluginInvocationContext) {
            const input = AppMapReadInputSchema.safeParse(value);
            if (!input.success) throw new PluginError({ code: 'invalid_arguments', message: 'Select a project checkout.' });
            return readAppMap(input.data, context);
        },
    },
} satisfies Record<string, PluginActionDeclaration & {
    run(value: JsonValue, context: PluginInvocationContext): Promise<JsonValue>;
}>;
