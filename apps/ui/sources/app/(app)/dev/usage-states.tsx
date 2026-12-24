import * as React from 'react';
import { ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createUsageSourceActionPort } from '@happier-dev/protocol/actions/executor/usageSourceActions';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import { Text } from '@/components/ui/text/Text';
import { UsageCapacityWidget } from '@/components/settings/usage/widgets/UsageCapacityWidget';
import { UsageSourcesMachines } from '@/components/settings/usage/widgets/UsageSourcesWidget';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { UsageWidgetPageHeaderContext } from '@/components/settings/usage/widgets/usageWidgetPageContext';

/** Development harness: the real Limits and Sources bodies in states a healthy Account never shows. */
const query = normalizeUsageQuery({});
const empty = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [] } }, bundledUsageModelPriceCatalog).results[0]!;
const unreadLimits = { ...empty, sources: [...empty.sources, ...Array.from({ length: 4 }, (_, index) => ({ status: 'error' as const,
  source: `quota:${createCanonicalJsonSigningInput({ bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: `acct${index}` } })}` }))] };
const model = { refresh: async () => {} };
const footprint = { size: 'medium' as const, footprint: { columns: 2 as const, columnSpan: 1 as const, rowSpan: 2 as const, width: 'half' as const, height: 'regular' as const },
  geometry: { width: 520, height: 320 } };

const agent = (localId: string, rest: Partial<UsageSourceV1>): UsageSourceV1 => ({ serverId: 'harness', machineId: 'mac', sourceId: `${localId}-default`, captureKind: 'from_logs',
  agent: { pluginId: `happier.agent.${localId}`, localId }, root: { kind: 'default', path: null }, consent: 'disabled', status: 'error', coverage: 'unsupported',
  pendingCount: 0, asOfMs: null, ...rest });
const sources: readonly UsageSourceV1[] = [
  agent('claude', { root: { kind: 'default', path: '/Users/ada/.claude' }, consent: 'enabled', status: 'ready', coverage: 'complete', asOfMs: 1_766_500_000_000 }),
  agent('codex', { errorCode: 'plugin_activation_failed' }),
  agent('gemini', { root: { kind: 'default', path: '/Users/ada/.gemini' }, status: 'unsupported', pendingCount: 7 }),
  agent('kimi', { root: { kind: 'default', path: '/Users/ada/.kimi' }, status: 'unsupported' }),
  agent('qwen', { root: { kind: 'default', path: '/Users/ada/.qwen' }, status: 'unsupported' }),
];
const executor = createActionExecutor({ usageSourceAction: createUsageSourceActionPort({ serverId: 'harness', assertCurrent: () => {},
  rpc: async () => ({ sources }) }) } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
const lifetime = { scope: { serverId: 'harness', accountId: 'harness' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };

export default function UsageStatesHarness() {
  const card = (title: string, body: React.ReactNode) => <WidgetFrame testID={`h.${title}`} frameStyle="card" placement="board" mark="squares-four"
    title={title} body={{ kind: 'content', children: body }} />;
  const limits = (testID: string) => <WidgetPresentationProvider value={footprint}>
    <UsageCapacityWidget id="usage_capacity" slice={unreadLimits} query={query} serverId="harness" testID={testID} model={model} />
  </WidgetPresentationProvider>;
  return <ScrollView contentContainerStyle={styles.page}>
    <Text style={styles.note}>Development harness · made-up states · not product data</Text>
    {card('Limits, nothing read · Usage page', <UsageWidgetPageHeaderContext.Provider value>{limits('h.limits-page')}</UsageWidgetPageHeaderContext.Provider>)}
    {card('Limits, nothing read · Home', limits('h.limits-home'))}
    {card('Sources', <UsageSourcesMachines lifetime={lifetime} serverId="harness" executor={executor} testID="h.sources"
      input={{ agents: [], machines: [], sources: [] }} machines={[{ id: 'mac', name: 'MacBook Pro', online: true, homeDir: '/Users/ada' }]} />)}
  </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
  page: { padding: theme.space.s16, gap: theme.space.s16, maxWidth: 720, width: '100%', alignSelf: 'center' },
  note: { color: theme.colors.text.secondary },
}));
