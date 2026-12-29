import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { confirmActionReview } from '@/components/approvals/ActionConfirmationReview';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';

const TAG_ID = 'tag_dev-create-review';
const TAG_NAMES = new Map([[TAG_ID, 'Needs review']]);

/**
 * Dev-only: the real Create session confirmation over a Machine of this Account. The review presents a
 * fixture tag name and discards the decision.
 */
export function CreateSessionReviewSpecimen() {
    const scope = useActiveServerAccountScope();
    const serverId = scope?.serverId ?? null;
    const machineId = storage((state) => Object.keys(state.machines)[0] ?? null);
    React.useEffect(() => {
        if (!serverId || !machineId) return;
        const actionId = 'session.spawn_new';
        const actionArgs = getActionSpec(actionId).inputSchema.parse({
            executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/work/review' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            organizationPlacement: { sectionId: null, tagIds: [TAG_ID] }, permissionMode: 'default', transcriptStorage: 'persisted',
        });
        const controller = new AbortController();
        void confirmActionReview({ actionId, actionArgs, preview: {}, title: t('newSession.title'), summary: null,
            confirmLabel: t('common.start'), irreversible: false, serverId, sessionTagNames: TAG_NAMES, signal: controller.signal });
        return () => controller.abort();
    }, [serverId, machineId]);
    return <View style={styles.root} />;
}

const styles = StyleSheet.create(theme => ({ root: { flex: 1, backgroundColor: theme.colors.surface.base } }));
