import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import type { SavedSecretReferenceV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';

import { KeepNamedSecretControls, useKeepNamedSecret } from '@/components/secrets/KeepNamedSecret';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { requireUpdatedProfileOperation, useProfileActionExecute } from '@/sync/store/settingsWriters';
import { t } from '@/text';

type ProfileKey = Readonly<{ lifetime: ServerAccountScopeLifetime; name: string; profileId: string; revision: number }>;

export function createSessionStartProfileKeyRepair({ setupKey, ...props }: ProfileKey & Readonly<{ setupKey: string }>) {
    return { name: props.name, content: <SessionStartProfileKey key={JSON.stringify([setupKey, props.name])} {...props} /> };
}

function SessionStartProfileKey({ lifetime, name, profileId, revision }: ProfileKey) {
    const { scope } = lifetime;
    const secret = useKeepNamedSecret({
        scope, serverId: scope.serverId, scopeKey: serverAccountScopedResourceKey(scope, profileId),
        name, canInteract: true, testIDPrefix: 'session-start.profile-key',
    });
    const execute = useProfileActionExecute({ scope, onApprovalPending: secret.requestApproval });
    const attach = useEventCallback(async ({ ref, revision: resourceRevision }: SavedSecretReferenceV1) => {
        if (!lifetime.isCurrent() || !areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) {
            return t('secrets.catalog.operationFailed');
        }
        const parsed = parseSavedSecretRefV1(ref);
        if (parsed.kind !== 'shared_resource' || resourceRevision === undefined) return t('secrets.catalog.operationFailed');
        requireUpdatedProfileOperation(PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.secrets.select'].parse(await execute({
            actionId: 'launch_profiles.secrets.select',
            input: { id: profileId, expectedRevision: revision, selections: [
                { envName: name, selection: { kind: 'resource', resourceId: parsed.resourceId, expectedResourceRevision: resourceRevision } },
            ] },
        })));
        return null;
    });
    return (
        <View style={styles.repair}>
            <View style={styles.controls}>
                <KeepNamedSecretControls {...secret.controls} label={name} onKeep={() => {
                    if (lifetime.isCurrent() && areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) void secret.keep(attach);
                }} />
            </View>
            {secret.waiting}
            {secret.failure === null ? null : <Text variant="body" accessibilityLiveRegion="polite" style={styles.failure}>{secret.failure}</Text>}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    repair: { gap: 6, maxWidth: { xs: '100%', md: 300 } },
    controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7 },
    failure: { color: theme.colors.state.danger.foreground },
}));
