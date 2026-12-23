import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';

import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

export type ProductSnippetKind = 'html' | 'next' | 'vite' | 'node' | 'react-native';

/**
 * Where the app sends product events. Hosted snippets and Machine browser/native snippets use the events-only
 * public write key. The Machine Node snippet reads its collector credential from the Environment's variables.
 */
export type ProductEventsEndpoint = Readonly<{
  /** Canonical HTTPS origin of the configured public collector or Hosted Analytics server. */
  origin: string | null;
  /** `pub_…`; null until the Environment's events key exists. */
  publicKey: string | null;
  /** The Environment variable that holds the collector credential for server-side events. */
  serverTokenVariable: string;
  /** True when events ingest through Happier Cloud Hosted Analytics (`/v1/hosted/analytics/*`). */
  hosted?: boolean;
}>;

export function readProductEventsEndpoint(content: DeploymentEnvironmentContentV1 | null): ProductEventsEndpoint {
  const endpoint = content?.bindings.find(binding => binding.purpose === 'variable' && binding.managedBy === 'telemetry'
    && binding.phase === 'runtime' && binding.name === 'OTEL_EXPORTER_OTLP_ENDPOINT');
  let origin: string | null = null;
  if (endpoint?.source.kind === 'value' && typeof endpoint.source.value === 'string') {
    try {
      const url = new URL(endpoint.source.value);
      if (url.protocol === 'https:' && !url.username && !url.password) origin = url.origin;
    } catch { /* A private or unconfigured collector has no public URL. */ }
  }
  return { origin, publicKey: content?.eventsPublicKey ?? null, serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN' };
}

/** The snippets are code, not copy: identical in every locale, built from the endpoint's facts. */
export function buildProductEventsSnippet(
  kind: ProductSnippetKind,
  endpoint: Omit<ProductEventsEndpoint, 'origin'> & Readonly<{ origin: string }>,
): Readonly<{ code: string; language: string }> {
  const basePath = endpoint.hosted ? '/v1/hosted/analytics' : '/v1/analytics';
  const url = `${endpoint.origin}${basePath}/events`;
  const scriptUrl = `${endpoint.origin}${basePath}/script.js`;
  const key = endpoint.publicKey;
  switch (kind) {
    case 'html':
      return {
        language: 'html',
        code: `<script defer src="${scriptUrl}" data-key="${key}"></script>`,
      };
    case 'next':
      return {
        language: 'tsx',
        code: [
          "'use client';",
          "import { createAnalyticsClient } from '@happier-dev/analytics';",
          "import { usePathname } from 'next/navigation';",
          "import { useEffect } from 'react';",
          '',
          `const analytics = createAnalyticsClient({ url: '${url}', key: '${key}' });`,
          '',
          'export function ProductEvents() {',
          '  const pathname = usePathname();',
          '  useEffect(() => analytics.pageview(pathname), [pathname]);',
          '  return null;',
          '}',
        ].join('\n'),
      };
    case 'vite':
      return {
        language: 'ts',
        code: [
          "import { createAnalyticsClient } from '@happier-dev/analytics';",
          '',
          `const analytics = createAnalyticsClient({ url: '${url}', key: '${key}' });`,
          '',
          'analytics.pageview();',
          "addEventListener('popstate', () => analytics.pageview());",
        ].join('\n'),
      };
    case 'node': {
      const credential = endpoint.hosted ? JSON.stringify(key) : `process.env.${endpoint.serverTokenVariable} ?? ''`;
      return {
        language: 'ts',
        code: [
          "import { createAnalyticsClient } from '@happier-dev/analytics';",
          '',
          `const analytics = createAnalyticsClient({ url: '${url}', key: ${credential} });`,
          '',
          "analytics.capture('signup_completed', { plan: user.plan }, { actorId: user.id });",
        ].join('\n'),
      };
    }
    case 'react-native':
      return {
        language: 'ts',
        code: [
          "import { createAnalyticsClient } from '@happier-dev/analytics';",
          "import { Platform } from 'react-native';",
          '',
          'const analytics = createAnalyticsClient({',
          `  url: ${JSON.stringify(url)},`,
          `  key: ${JSON.stringify(key)},`,
          '  metadata: { platform: Platform.OS },',
          '});',
          '',
          "analytics.capture('signup_completed');",
        ].join('\n'),
      };
  }
}

const KINDS: readonly { id: ProductSnippetKind; label: string }[] = [
  { id: 'html', label: 'HTML' },
  { id: 'next', label: 'Next.js' },
  { id: 'vite', label: 'Vite' },
  { id: 'node', label: 'Node' },
  { id: 'react-native', label: 'React Native' },
];

/** The one copyable snippet, in the setup sheet and on the waiting tab alike. */
export function ProductEventsSnippet(
  props: Readonly<{ endpoint: ProductEventsEndpoint; testID: string }>,
) {
  const [kind, setKind] = React.useState<ProductSnippetKind>('html');
  const { endpoint } = props;
  const snippet = endpoint.origin && (endpoint.publicKey || (kind === 'node' && !endpoint.hosted))
    ? buildProductEventsSnippet(kind, { ...endpoint, origin: endpoint.origin })
    : null;
  return (
    <View style={styles.snippet} testID={props.testID}>
      <SegmentedTabBar<ProductSnippetKind>
        compact
        segmentSizing="content"
        overflow={{ label: t('common.more') }}
        testIDPrefix={`${props.testID}.kind`}
        accessibilityLabel={t('deploymentTelemetry.product.onboarding.snippet')}
        activeTabId={kind}
        tabs={KINDS}
        onSelectTab={setKind}
      />
      {snippet ? <CodeBlockView
        code={snippet.code}
        language={snippet.language}
        showCopyButton
        showHeaderRow={false}
        selectable
        scrollTestID={`${props.testID}.code`}
      /> : (
        <Text variant="meta" style={styles.note}>
          {endpoint.origin
            ? t('deploymentTelemetry.product.onboarding.keyPending')
            : t('deploymentTelemetry.product.onboarding.originPending')}
        </Text>
      )}
      <Text variant="meta" style={styles.note}>{t('deploymentTelemetry.product.onboarding.identityNote')}</Text>
      {kind === 'node' ? (
        <Text variant="meta" style={styles.note}>
          {t('deploymentTelemetry.product.onboarding.serverNote')}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  snippet: { gap: theme.space.s8 },
  note: { color: theme.colors.text.secondary },
}));
