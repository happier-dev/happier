import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { MultiProviderPoolModelV1, MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { PoolEditor } from '@/components/settings/connectedServices/ConnectedServicesMultiProviderPoolsView';
import { projectMultiProviderPoolLegUsage, type MultiProviderPoolLegMemberInput } from '@/components/settings/connectedServices/multiProviderPoolEditorModel';

import { CHATGPT, CLAUDE } from './connectedServicesFixtures';

/** The editor's own group key: the qualified service and the group id. */
function groupId(group: Readonly<{ service: Readonly<{ pluginId: string; localId: string }>; groupId: string }>): string {
    return JSON.stringify([buildQualifiedPluginContributionKey(group.service), group.groupId]);
}

const CODEX_GROUP = { service: CHATGPT, groupId: 'codex-team' };
const CLAUDE_GROUP = { service: CLAUDE, groupId: 'claude-team' };
const GROUPS = [
    { id: groupId(CODEX_GROUP), title: 'Work rotation', service: 'OpenAI Codex', group: CODEX_GROUP, legacyServiceId: 'openai-codex' },
    { id: groupId(CLAUDE_GROUP), title: 'Team Max + Backup', service: 'Claude', group: CLAUDE_GROUP, legacyServiceId: 'claude-subscription' },
] as const;

function model(agent: 'codex' | 'claude', modelId: string, effort?: string): MultiProviderPoolModelV1 {
    return {
        agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agent}`, localId: agent } },
        modelId,
        ...(effort ? { effort: { optionId: 'reasoning_effort', valueId: effort } } : {}),
    };
}

const POOL: MultiProviderPoolV1 = {
    id: 'primary-coding-pool',
    label: 'Primary Coding Pool',
    legs: [{ group: CODEX_GROUP }, { group: CLAUDE_GROUP, fallback: model('claude', 'claude-opus-5-5', 'medium') }],
    models: [
        [model('codex', 'gpt-5.6-sol'), model('claude', 'claude-opus-5-5', 'high')],
        [model('codex', 'gpt-5.6-luna'), model('claude', 'claude-sonnet-5-5', 'medium')],
    ],
};

// Live meters read the shared clock, so the fixture resets count from now (a fixed past time reads "Outdated").
const NOW = Date.now();
const HOUR = 3_600_000;
/** One account read through the real pool usage owner: its five-hour window with what is left. */
function account(accountId: string, title: string, identityLabel: string, left: number, resetsInHours: number): MultiProviderPoolLegMemberInput {
    const meter = { meterId: '5h', label: '5-hour', used: null, limit: null, remainingPct: left, unit: 'requests' as const,
        utilizationPct: 100 - left, resetsAt: NOW + resetsInHours * HOUR, status: 'ok' as const, details: {}, windowDurationMs: 5 * HOUR };
    return { accountId, title, identityLabel, enabled: true, credentialStatus: 'connected',
        quota: { loading: false, snapshot: { meters: [meter], fetchedAt: NOW, staleAfterMs: HOUR, state: 'loaded_data' } } };
}
const LEG_USAGE = {
    [groupId(CODEX_GROUP)]: projectMultiProviderPoolLegUsage({ activeAccountId: 'work-pro', now: NOW, members: [
        account('work-pro', 'Work Pro', 'dev@studio.example · Pro', 0, 2.2), account('personal-plus', 'Personal Plus', 'me@home.example · Plus', 0, 4.6),
    ] }),
    [groupId(CLAUDE_GROUP)]: projectMultiProviderPoolLegUsage({ activeAccountId: 'team-max', now: NOW, members: [
        account('team-max', 'Team Max', 'dev@studio.example · Max', 81, 3.8), account('backup-pro', 'Backup Pro', 'ops@studio.example · Pro', 96, 4.4),
    ] }),
};

const noop = () => {};
const settle = async () => false;

/**
 * Dev-only `/dev/multi-provider-pool` frames: the real pool page at fixture props (two providers in priority
 * order, two model pairs and a fallback), or `?frame=new`, the new pool's draft. Nothing is saved: the
 * setting writer refuses.
 */
export function MultiProviderPoolFrames(props: Readonly<{ frame: string | null }>) {
    const editing = props.frame !== 'new';
    return (
        <View style={styles.page} testID={`multi-provider-pool-specimen-${editing ? 'editor' : 'new'}`}>
            {/* Mounted as the page mounts it: the editor owns its own list. */}
            <PoolEditor
                    selected={editing ? POOL : undefined}
                    missing={false}
                    groups={GROUPS}
                    legUsageByGroupKey={LEG_USAGE}
                    newGroupServices={[]}
                    machineId={null}
                    serverId={null}
                    isDefault
                    ready
                    registryReadFailure={null}
                    setSetting={settle as never}
                    openPool={noop}
                    createGroup={noop}
                />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
}));
