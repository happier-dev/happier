import {
    createBoundPluginSurfaceController,
    type BoundPluginSurfaceController,
} from '@/components/plugins/surfaces/boundPluginSurfaceController';

/** A physical renderer lifetime supplied by the real incumbent mount owner. */
export function createPluginSurfaceMountLifetimeFixture(accountId = 'account-a', account: Readonly<{
    isCurrent: () => boolean;
    onRetire: (listener: () => void) => Readonly<{ dispose: () => void }>;
}> = { isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }): BoundPluginSurfaceController {
    return createBoundPluginSurfaceController({
        facts: {
            pluginId: 'acme.preview',
            contributionId: 'preview-web',
            surfaceId: 'fixture-hosted-surface',
            placement: 'sessionPane',
            platform: 'web',
            interactionEnabled: false,
            daemonInteractionEnabled: false,
            accountLifetime: {
                scope: { serverId: 'server-a', accountId },
                ...account,
            },
        },
    });
}
