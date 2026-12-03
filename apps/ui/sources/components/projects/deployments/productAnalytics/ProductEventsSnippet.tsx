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
 * Where the app sends product events. The browser and native snippets carry the events-only public write key. The
 * Node snippet reads the collector credential from the Environment's variables and never the browser key.
 */
export type ProductEventsEndpoint = Readonly<{
  /** Canonical HTTPS origin of the configured public collector. */
  origin: string | null;
  /** `pub_…`; null until the Environment's events key exists. */
  publicKey: string | null;
  /** The Environment variable that holds the collector credential for server-side events. */
  serverTokenVariable: string;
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
  const url = `${endpoint.origin}/v1/analytics/events`;
  const key = endpoint.publicKey;
  const browser = [
    `const send = (name, properties) => { try { navigator.sendBeacon?.('${url}?key=${key}',`,
    `  JSON.stringify({ events: [{ name, path: location.pathname, referrer: document.referrer, properties }] })); } catch {} };`,
  ];
  switch (kind) {
    case 'html':
      return {
        language: 'html',
        code: [
          '<script>',
          ...browser.map((line) => `  ${line}`),
          "  send('$pageview');",
          '</script>',
        ].join('\n'),
      };
    case 'next':
      return {
        language: 'tsx',
        code: [
          "'use client';",
          "import { usePathname } from 'next/navigation';",
          "import { useEffect } from 'react';",
          '',
          ...browser,
          '',
          'export function ProductEvents() {',
          '  const pathname = usePathname();',
          "  useEffect(() => send('$pageview'), [pathname]);",
          '  return null;',
          '}',
        ].join('\n'),
      };
    case 'vite':
      return {
        language: 'ts',
        code: [
          ...browser,
          '',
          "send('$pageview');",
          "addEventListener('popstate', () => send('$pageview'));",
        ].join('\n'),
      };
    case 'node':
      return {
        language: 'ts',
        code: [
          `void fetch('${url}', {`,
          "  method: 'POST',",
          '  signal: AbortSignal.timeout(3000),',
          `  headers: { authorization: \`Bearer \${process.env.${endpoint.serverTokenVariable}}\`, 'content-type': 'application/json' },`,
          "  body: JSON.stringify({ events: [{ name: 'signup_completed', actorId: user.id }] }),",
          '}).catch(() => {});',
        ].join('\n'),
      };
    case 'react-native':
      return {
        language: 'ts',
        code: [
          "import { Platform } from 'react-native';",
          '',
          'async function capture(name: string) {',
          '  const controller = new AbortController();',
          '  const timeout = setTimeout(() => controller.abort(), 3000);',
          '  try {',
          `    await fetch(${JSON.stringify(url)}, {`,
          "      method: 'POST', signal: controller.signal, credentials: 'omit',",
          `      headers: { authorization: ${JSON.stringify(`Bearer ${key}`)}, 'content-type': 'application/json' },`,
          '      body: JSON.stringify({ events: [{ name, properties: { platform: Platform.OS } }] }),',
          '    });',
          '  } catch {} finally { clearTimeout(timeout); }',
          '}',
          '',
          "void capture('signup_completed');",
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
  const snippet = endpoint.origin && (kind === 'node' || endpoint.publicKey)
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
