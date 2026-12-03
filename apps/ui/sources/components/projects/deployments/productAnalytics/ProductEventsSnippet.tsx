import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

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
  /** `https://<collector public domain>`; placeholder until the collector publishes one. */
  origin: string | null;
  /** `pub_…`; null until the Environment's events key exists. */
  publicKey: string | null;
  /** The Environment variable that holds the collector credential for server-side events. */
  serverTokenVariable: string;
}>;

const ORIGIN_PLACEHOLDER = 'https://t.example.dev';

/**
 * Until the analytics ingest publishes the collector's public events origin and the Environment's `pub_…` key (plan
 * OQ1), the snippet shows placeholders and the server variable the telemetry plugin sets.
 */
export const PRODUCT_EVENTS_ENDPOINT_PENDING: ProductEventsEndpoint = Object.freeze({
  origin: null, publicKey: null, serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN',
});
const KEY_PLACEHOLDER = 'pub_…';

/** The snippets are code, not copy: identical in every locale, built from the endpoint's facts. */
export function buildProductEventsSnippet(
  kind: ProductSnippetKind,
  endpoint: ProductEventsEndpoint,
): Readonly<{ code: string; language: string }> {
  const url = `${endpoint.origin ?? ORIGIN_PLACEHOLDER}/v1/analytics/events`;
  const key = endpoint.publicKey ?? KEY_PLACEHOLDER;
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
  const snippet = buildProductEventsSnippet(kind, props.endpoint);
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
      <CodeBlockView
        code={snippet.code}
        language={snippet.language}
        showCopyButton
        showHeaderRow={false}
        selectable
        scrollTestID={`${props.testID}.code`}
      />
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
