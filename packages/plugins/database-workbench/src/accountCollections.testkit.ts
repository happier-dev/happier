import {
    createInMemoryAccountCollection, type PluginAccountCollectionDefinition, type PluginAccountCollectionForDefinition,
} from '@happier-dev/plugin-sdk/collections';

export function createWorkbenchAccountCollectionFixture<TDefinition extends PluginAccountCollectionDefinition>(
    options: Parameters<typeof createInMemoryAccountCollection>[0] & { definition: TDefinition },
) {
    const { collection, control } = createInMemoryAccountCollection(options);
    // The in-memory adapter validates this definition at runtime but erases its type.
    return { collection: collection as unknown as PluginAccountCollectionForDefinition<TDefinition>, control };
}

export function resolveWorkbenchAccountCollectionFixture<
    TRequested extends PluginAccountCollectionDefinition,
    TDefinition extends PluginAccountCollectionDefinition,
>(requested: TRequested, definition: TDefinition, collection: PluginAccountCollectionForDefinition<TDefinition>) {
    if (!Object.is(requested, definition)) throw new Error(`Unexpected Collection: ${requested.id}`);
    // Only the fixture backed by the requested declaration can be returned.
    return collection as unknown as PluginAccountCollectionForDefinition<TRequested>;
}
