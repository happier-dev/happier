import { SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { AccountSettingsUpgradeInputV1Schema, AccountSettingsUpgradeOutputV1Schema } from '@happier-dev/protocol/account/settings/accountSettingsUpgradeV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogReadResponseV1Schema,
    type NotificationChannelCatalogReadResponseV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';

/** Plain synthetic Home for the Voice fixtures with Saved Secrets and notification channel rows. */
export function createPlainAccountSettingsUpgradeHttpBoundary(options: Readonly<{
    accountId: string;
    readSettingsVersion(): number;
    commitSettings(raw: Record<string, unknown>, version: number): void;
}>) {
    let channels: NotificationChannelCatalogReadResponseV1 = { status: 'absent' };
    type Material = ReturnType<typeof SavedSecretResourceMaterialsResponseV1Schema.parse>['resources'][number];
    const resources = new Map<string, Extract<Material, { resourceId: string }>>();

    function handle(path: string, init?: RequestInit): Response | null {
        const method = init?.method ?? 'GET';
        if (path === NOTIFICATION_CHANNELS_ROUTE_V1 && method === 'GET') {
            return Response.json(NotificationChannelCatalogReadResponseV1Schema.parse(channels));
        }
        if (path === '/v1/account/saved-secrets/resources' && method === 'GET') {
            return Response.json(SharedSavedSecretListOutputV1Schema.parse({ resources: [...resources.values()].map(item => item.entry) }));
        }
        if (path === '/v1/account/saved-secrets/resources/materials' && method === 'GET') {
            return Response.json(SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [...resources.values()] }));
        }
        if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote'] || method !== 'POST') return null;
        const request: unknown = JSON.parse(String(init?.body));
        const parsed = AccountSettingsUpgradeInputV1Schema.safeParse(request);
        if (!parsed.success) return null;
        const { expectedSettingsVersion, nextSettings, savedSecrets, notificationChannelMutation, catalogMutations, profileMutations } = parsed.data;
        if (expectedSettingsVersion !== options.readSettingsVersion()
            || (notificationChannelMutation && notificationChannelMutation.expectedRevision !== (channels.status === 'present' ? channels.revision : 'absent'))) {
            return Response.json({ error: 'settings_conflict' }, { status: 409 });
        }
        if (nextSettings.t !== 'plain' || savedSecrets.some(secret => secret.encryptionMode !== 'plain')
            || (notificationChannelMutation && notificationChannelMutation.content?.t !== 'plain')
            || Object.keys(catalogMutations ?? {}).length || profileMutations.length || parsed.data.machineDriveReach) {
            throw new Error('Voice Home fixture received a conversion outside its seeded Account data');
        }
        const staged = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: savedSecrets.map(secret => ({
            resourceId: secret.resourceId, encryptionMode: secret.encryptionMode, storedContent: secret.storedContent,
            recipientEnvelope: null, entry: {
                ref: formatSharedSavedSecretRefV1(secret.resourceId), source: 'shared_resource', relationship: 'owner',
                ownerAccountId: options.accountId, name: secret.displayName, kind: secret.kind, revision: 1,
                materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
            },
        })) }).resources;
        const stagedResources = staged.filter(resource => 'resourceId' in resource);
        if (stagedResources.length !== staged.length) throw new Error('Voice Home fixture received a corrupt Saved Secret');
        const nextChannels = notificationChannelMutation ? NotificationChannelCatalogReadResponseV1Schema.parse({
            status: 'present', content: notificationChannelMutation.content,
            revision: notificationChannelMutation.expectedRevision === 'absent' ? 0 : notificationChannelMutation.expectedRevision + 1,
        }) : channels;
        const settingsVersion = expectedSettingsVersion + 1;
        options.commitSettings(nextSettings.v, settingsVersion);
        channels = nextChannels;
        for (const resource of stagedResources) resources.set(resource.resourceId, resource);
        return Response.json(AccountSettingsUpgradeOutputV1Schema.parse({ settingsVersion }));
    }

    return {
        handle,
        removeResource(resourceId: string): void { resources.delete(resourceId); },
        writeFixtureResource(resourceId: string, name: string, value: string, sharedBy?: string): void {
            const previous = resources.get(resourceId);
            const content = { v: 1 as const, name, kind: 'apiKey' as const, value };
            const written = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
                resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }),
                entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource',
                    relationship: sharedBy ? 'recipient' : 'owner', ownerAccountId: sharedBy ?? options.accountId,
                    name, kind: 'apiKey', revision: (previous?.entry.revision ?? 0) + 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: !sharedBy, rotate: !sharedBy, manageAccess: !sharedBy, delete: !sharedBy },
                },
            }] }).resources[0];
            if (!written || !('resourceId' in written)) throw new Error('Voice Home fixture did not store its Saved Secret');
            resources.set(resourceId, written);
        },
    };
}
