import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SessionInputForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';

import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useOpenResource } from '@/utils/url/openResource';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StructuredFindText, useStructuredFindState, type StructuredFindTextBlock } from '../structured/structuredFindText';
import { useTranscriptRowLayoutMutation } from '../measurement/TranscriptRowLayoutMutationContext';

type Item = SessionInputForgeEvidenceV1['items'][number];
type SourceKind = Item['source']['kind'];

const SOURCE_GLYPH: Readonly<Record<SourceKind, IconName>> = {
  pullRequest: 'git-pull-request',
  hostedCi: 'play-circle',
  releaseNotes: 'tag',
  alert: 'shield',
  localTerminal: 'terminal',
  entry: 'link',
  databaseFinding: 'database',
};

function sourceKindLabel(kind: SourceKind): string {
  switch (kind) {
    case 'pullRequest':
      return t('message.forgeEvidence.kind.pullRequest');
    case 'hostedCi':
      return t('message.forgeEvidence.kind.hostedCi');
    case 'releaseNotes':
      return t('message.forgeEvidence.kind.releaseNotes');
    case 'alert':
      return t('message.forgeEvidence.kind.alert');
    case 'localTerminal':
      return t('message.forgeEvidence.kind.localTerminal');
    case 'entry':
      return t('message.forgeEvidence.kind.entry');
    case 'databaseFinding':
      return t('message.forgeEvidence.kind.databaseFinding');
  }
}

function authorLabel(author: Item['author']): string {
  if (author.label) return author.label;
  switch (author.kind) {
    case 'person':
      return t('message.forgeEvidence.author.person');
    case 'bot':
      return t('message.forgeEvidence.author.bot');
    case 'process':
      return t('message.forgeEvidence.author.process');
    case 'unknown':
      return t('message.forgeEvidence.author.unknown');
  }
}

function projectEvidenceHeader(evidence: SessionInputForgeEvidenceV1) {
  const { source } = evidence.items[0]!;
  const sourceCount = new Set(evidence.items.map((item) => `${item.source.kind}:${item.source.label}`)).size;
  return {
    kind: { id: 'forge-kind', text: sourceKindLabel(source.kind) },
    source: { id: 'forge-source', text: source.label },
    more: sourceCount > 1 ? { id: 'forge-more-sources', text: t('message.forgeEvidence.moreSources', { count: sourceCount - 1 }) } : null,
  };
}

function projectEvidenceItem(item: Item, index: number) {
  const author = { id: `forge-author:${index}`, text: authorLabel(item.author) };
  // Machine-shaped evidence is shown as code behind the existing disclosure.
  const text = item.text.trimStart();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const json = JSON.stringify(JSON.parse(text), null, 2);
      return { author, body: { id: `forge-body:${index}`, text: `\`\`\`json
${json}
\`\`\``, format: 'markdown' as const } };
    } catch {
      // Invalid JSON is displayed as ordinary prose.
    }
  }
  const [firstLine, ...rest] = item.text.split('\n');
  return {
    author,
    headline: { id: `forge-headline:${index}`, text: firstLine },
    body: { id: `forge-body:${index}`, text: rest.join('\n').trim(), format: 'plain' as const },
  };
}

export function projectForgeEvidenceFindText(evidence: SessionInputForgeEvidenceV1): readonly StructuredFindTextBlock[] {
  const { kind, source, more } = projectEvidenceHeader(evidence);
  return [kind, source, ...(more ? [more] : []), ...evidence.items.flatMap((item, index) => {
    const { author, headline, body } = projectEvidenceItem(item, index);
    return [author, ...(headline ? [headline] : []), ...(body.text ? [body] : [])];
  })];
}

const EvidenceItem = React.memo(function EvidenceItem(
  props: Readonly<{ item: Item; index: number; testID: string }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const { author, headline, body } = projectEvidenceItem(props.item, props.index);
  const find = useStructuredFindState();
  const mutateLayout = useTranscriptRowLayoutMutation();
  const structured = body.format === 'markdown';
  React.useLayoutEffect(() => {
    if (!structured || find.revealBlockId !== body.id) return;
    mutateLayout({ reason: 'expand', sourceId: body.id });
    setOpen(true);
  }, [body.id, find.revealBlockId, find.revealRequestId, mutateLayout, structured]);
  return (
    <View style={styles.item} testID={`${props.testID}.item.${props.index}`}>
      <StructuredFindText blockId={author.id} text={author.text} style={styles.author} numberOfLines={1} />
      {headline ? <StructuredFindText blockId={headline.id} text={headline.text} selectable style={styles.headline} /> : null}
      {!structured && body.text ? <StructuredFindText blockId={body.id} text={body.text} selectable style={styles.body} /> : null}
      {structured ? (
        <>
          <HappierPressable
            accessibilityRole="button"
            expanded={open}
            onPress={() => setOpen((value) => !value)}
            style={styles.disclosure}
            testID={`${props.testID}.item.${props.index}.evidence`}
          >
            <DisclosureCaret expanded={open} size={12} />
            <Text style={styles.disclosureLabel}>
              {open
                ? t('message.forgeEvidence.hideEvidence')
                : t('message.forgeEvidence.showEvidence')}
            </Text>
          </HappierPressable>
          {open ? (
            <MarkdownView
              markdown={body.text}
              findSourceRanges={find.ranges(body.id)}
              findActive={find.findActive}
              selectable
              profile="transcript"
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
});

type ForgeEvidenceProps = Readonly<{
  evidence: SessionInputForgeEvidenceV1;
  testID: string;
  sessionId?: string;
  serverId?: string | null;
}>;

/**
 * An input that delivered outside evidence to the agent (lab forge-ci c3: a PR update, a CI failure): what it is,
 * where it came from, who wrote it and the evidence itself, as data. It reads only the structured
 * `SessionInputForgeEvidenceV1` carried in the message's metadata (decision D-I12), never the rendered prompt, and the
 * evidence grants nothing.
 */
export const ForgeEvidenceInputCard = React.memo(
  function ForgeEvidenceInputCard(props: ForgeEvidenceProps) {
    return (
      <SurfaceCard padding="sm" testID={props.testID}>
        <ForgeEvidenceContent {...props} />
      </SurfaceCard>
    );
  },
);

/** The evidence without a frame, for a surface that already has its own (the composer's attachment preview). */
export const ForgeEvidenceContent = React.memo(
  function ForgeEvidenceContent(props: ForgeEvidenceProps) {
    const { theme } = useUnistyles();
    const { openResourceUrl } = useOpenResource({ sessionId: props.sessionId, serverId: props.serverId ?? undefined });
    const first = props.evidence.items[0]!;
    const { kind, source, more } = projectEvidenceHeader(props.evidence);
    const url = first.source.url;
    return (
      <>
        <View style={styles.header}>
          <Icon
            name={SOURCE_GLYPH[first.source.kind]}
            size={16}
            color={theme.colors.text.secondary}
          />
          <StructuredFindText blockId={kind.id} text={kind.text} style={styles.kind} />
          {url ? (
            <HappierPressable
              accessibilityRole="link"
              onPress={() => {
                void openResourceUrl(url);
              }}
              style={styles.sourcePress}
            >
              <StructuredFindText blockId={source.id} text={source.text} style={styles.sourceLink} numberOfLines={1} />
            </HappierPressable>
          ) : (
            <StructuredFindText blockId={source.id} text={source.text} style={styles.source} numberOfLines={1} />
          )}
          {more ? <StructuredFindText blockId={more.id} text={more.text} style={styles.source} /> : null}
        </View>
        <View style={styles.items}>
          {props.evidence.items.map((item, index) => (
            <EvidenceItem
              key={index}
              item={item}
              index={index}
              testID={props.testID}
            />
          ))}
        </View>
      </>
    );
  },
);

const styles = StyleSheet.create((theme) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minWidth: 0,
  },
  kind: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
  sourcePress: { flexShrink: 1, minWidth: 0 },
  sourceLink: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    textDecorationLine: 'underline',
  },
  source: {
    flexShrink: 1,
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  items: { gap: theme.space.s12, marginTop: theme.space.s10 },
  item: { gap: theme.space.s4 },
  author: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  headline: {
    ...Typography.variant('label', 'medium'),
    color: theme.colors.text.primary,
  },
  body: { ...Typography.variant('body'), color: theme.colors.text.secondary },
  disclosure: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    alignSelf: 'flex-start',
  },
  disclosureLabel: {
    ...Typography.variant('meta', 'medium'),
    color: theme.colors.text.secondary,
  },
}));
