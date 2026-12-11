import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { confirmActionReview } from '@/components/approvals/ActionConfirmationReview';
import { buildSessionOrganizationServerKey } from '@/sync/domains/session/organization/keys';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';

const TAG_ID = 'tag_dev-create-review';

/**
 * Dev-only: the real Create session confirmation, opened over a Machine of this Account and a tag seeded into the
 * local store, so the review reads Machine, tag, Default permission and Happier transcript storage through their
 * display owners. The answer is discarded: nothing is created.
 */
export function CreateSessionReviewSpecimen() {
    const scope = useActiveServerAccountScope();
    const serverId = scope?.serverId ?? null;
    const machineId = storage((state) => Object.keys(state.machines)[0] ?? null);
    React.useEffect(() => {
        if (!serverId || !machineId) return;
        storage.setState((state) => ({ sessionOrganizationTagsByTagKey: { ...state.sessionOrganizationTagsByTagKey,
            [buildSessionOrganizationServerKey(serverId, TAG_ID)]: { tagId: TAG_ID, tagKey: 'review', sortKey: 'review',
                display: { t: 'plain', v: { label: 'Needs review' } }, displayState: { status: 'available', value: { label: 'Needs review' } },
                archivedAt: null, createdAt: 1, updatedAt: 1 } } }));
        const actionId = 'session.spawn_new';
        const actionArgs = getActionSpec(actionId).inputSchema.parse({
            executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/work/review' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            organizationPlacement: { sectionId: null, tagIds: [TAG_ID] }, permissionMode: 'default', transcriptStorage: 'persisted',
        });
        void confirmActionReview({ actionId, actionArgs, preview: {}, title: t('newSession.title'), summary: null,
            confirmLabel: t('common.start'), irreversible: false, serverId });
    }, [serverId, machineId]);
    return <View style={styles.root} />;
}

const styles = StyleSheet.create(theme => ({ root: { flex: 1, backgroundColor: theme.colors.surface.base } }));
