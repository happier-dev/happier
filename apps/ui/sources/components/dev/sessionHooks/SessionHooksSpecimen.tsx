import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { ScopedTheme, StyleSheet } from 'react-native-unistyles';
import type { ManagedSessionHookInventoryRowV1 } from '@happier-dev/protocol/sessions/external/hookManagementV1';

import { SessionHooksContent, type SessionHooksContentProps } from '@/components/sessions/work/hooks/SessionHooksSection';
import { WorkSection, WorkSectionPlacementProvider, WorkSectionSetupDisclosureProvider } from '@/components/sessions/work/WorkSection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';

const noop = () => {};
const OPEN = { isExpanded: (key: string) => key === 'hooks', setExpanded: noop };

/** Kiro's hook files: a change applies after a restart, and a managed file can't change here. */
const FILE_HOOKS: readonly ManagedSessionHookInventoryRowV1[] = [
    { id: 'a1', name: 'Format edited files', event: 'PostToolUse', source: '/Users/mara/work/storefront/.kiro/hooks/format.json', scope: 'workspace', enabled: true, policyReadOnly: false, restartRequired: true },
    { id: 'a2', name: 'Block pushes to main', event: 'PreToolUse', source: '/Users/mara/work/storefront/.kiro/hooks/branches.json', scope: 'workspace', enabled: true, policyReadOnly: false, restartRequired: true },
    { id: 'a3', name: 'Chime when done', event: 'Stop', source: '/Users/mara/.kiro/hooks/chime.json', scope: 'user', enabled: false, policyReadOnly: false, restartRequired: true },
];
/** Codex names a hook by its event, so the file is what tells two of them apart. */
const CODEX_HOOKS: readonly ManagedSessionHookInventoryRowV1[] = [
    { id: '/etc/codex/hooks.json:pre_tool_use:0:0', name: 'preToolUse', event: 'preToolUse', source: '/etc/codex/hooks.json', scope: 'managed', enabled: true, policyReadOnly: true, restartRequired: false },
    { id: '/Users/mara/.codex/hooks.json:pre_tool_use:0:0', name: 'preToolUse', event: 'preToolUse', source: '/Users/mara/.codex/hooks.json', scope: 'user', enabled: true, policyReadOnly: false, restartRequired: false },
    { id: '/Users/mara/work/storefront/.codex/hooks.json:stop:0:0', name: 'stop', event: 'stop', source: '/Users/mara/work/storefront/.codex/hooks.json', scope: 'workspace', enabled: false, policyReadOnly: false, restartRequired: false },
];

/** Readable settings and the file host's typed read-only reasons. */
const REASON_HOOKS: readonly ManagedSessionHookInventoryRowV1[] = [
    { id: 'r1', name: 'settings.json', kind: 'all_hooks_setting', event: '', source: '/Users/mara/work/storefront/.github/hooks/settings.json', scope: 'workspace', enabled: false, policyReadOnly: false, restartRequired: true },
    { id: 'r2', name: 'review.json', event: 'Stop', source: '/Users/mara/work/storefront/.github/hooks/review.json', scope: 'workspace', enabled: false, policyReadOnly: true, readOnlyReason: 'all_hooks_setting', restartRequired: true },
    { id: 'r3', name: 'notify.json', event: '', source: '/Users/mara/work/storefront/.github/hooks/notify.json', scope: 'workspace', enabled: null, policyReadOnly: true, readOnlyReason: 'unreadable', restartRequired: true },
    { id: 'r4', name: 'format.json', event: 'PostToolUse', source: '/Users/mara/.copilot/hooks/format.json', scope: 'user', enabled: true, policyReadOnly: true, readOnlyReason: 'edit_in_file', restartRequired: true },
    { id: 'r5', name: 'audit', event: 'PreToolUse', source: '/etc/copilot/hooks.json', scope: 'managed', enabled: true, policyReadOnly: true, readOnlyReason: 'policy', restartRequired: true },
    { id: 'r6', name: 'hooks.json', event: 'Stop', source: '/Users/mara/work/storefront/.factory/hooks/hooks.json', scope: 'workspace', enabled: false, policyReadOnly: true, readOnlyReason: 'legacy_file', restartRequired: false },
];

type Scene = Partial<Pick<SessionHooksContentProps, 'hooks' | 'failure' | 'pendingHookId' | 'running' | 'offlineMachine'>>;
const SCENES: Readonly<Record<string, Scene>> = {
    rows: { hooks: FILE_HOOKS },
    codex: { hooks: CODEX_HOOKS },
    pending: { hooks: CODEX_HOOKS, pendingHookId: CODEX_HOOKS[1]!.id },
    reasons: { hooks: REASON_HOOKS },
    readonly: { hooks: CODEX_HOOKS.map(hook => ({ ...hook, source: 'Muse', policyReadOnly: true })) },
    loading: {},
    empty: { hooks: [] },
    unsupported: { failure: { kind: 'host', diagnostic: { code: 'unsupported', retryable: false } } },
    failed: { failure: { kind: 'host', diagnostic: { code: 'operation_failed', retryable: true } } },
    'failed-without-retry': { hooks: FILE_HOOKS, failure: { kind: 'host', diagnostic: { code: 'operation_failed', retryable: false } } },
    stopped: { running: false },
    offline: { hooks: FILE_HOOKS, offlineMachine: 'MacBook Pro' },
};

/** Dev-only: Session Info › Setup › Hooks, open, in each state (`?state=`, `?theme=dark`), drawn by its real owners. */
export default function SessionHooksSpecimen() {
    const params = useLocalSearchParams<{ state?: string; theme?: string }>();
    const scene = SCENES[params.state ?? 'rows'] ?? SCENES.rows!;
    const [hooks, setHooks] = React.useState(scene.hooks ?? null);
    const onToggle = React.useCallback((hook: ManagedSessionHookInventoryRowV1, enabled: boolean) => {
        setHooks(current => current?.map(row => row.id === hook.id ? { ...row, enabled } : row) ?? null);
    }, []);
    const enabledCount = hooks?.filter(hook => hook.enabled === true).length ?? 0;
    return <ScopedTheme name={params.theme === 'dark' ? 'dark' : 'light'}>
        <View style={styles.stage} testID="session-hooks-specimen">
            <ItemList>
                <ItemGroup title={t('sessionPages.info.setupTitle')} description={t('sessionPages.info.setupDescription')}>
                    <WorkSectionPlacementProvider value="setup"><WorkSectionSetupDisclosureProvider value={OPEN}>
                        <WorkSection testID="session-setup-skills" nativeID="skills" anatomy="page" icon="lightbulb"
                            title={t('capabilities.skills.title')} count="" summary="4" setupDefaultExpanded={false} />
                        <WorkSection testID="session-setup-hooks" nativeID="hooks" anatomy="page" icon="lightning"
                            title={t('sessionHooks.title')} count={enabledCount}
                            summary={hooks ? t('sessionWork.comingUp.enabledCount', { count: enabledCount }) : '—'}>
                            <SessionHooksContent running={scene.running ?? true} hooks={hooks} failure={scene.failure ?? null}
                                pendingHookId={scene.pendingHookId} offlineMachine={scene.offlineMachine} homeDir="/Users/mara"
                                onRetry={noop} onToggle={onToggle} />
                        </WorkSection>
                        <WorkSection testID="session-setup-context" nativeID="context" anatomy="page" icon="list"
                            title={t('memoryContext.session.contextTitle')} count="" summary="3" setupDefaultExpanded={false} />
                    </WorkSectionSetupDisclosureProvider></WorkSectionPlacementProvider>
                </ItemGroup>
            </ItemList>
        </View>
    </ScopedTheme>;
}

const styles = StyleSheet.create(theme => ({
    stage: { flex: 1, backgroundColor: theme.colors.surface.base },
}));
