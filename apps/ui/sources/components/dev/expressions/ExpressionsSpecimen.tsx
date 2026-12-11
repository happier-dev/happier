import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { LinkedGifExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';

import {
  ExpressionPickerView,
  type ExpressionPickerTab,
} from '@/components/expressions/ExpressionPicker';
import type { ExpressionInstalledPack } from '@/components/expressions/expressionCatalog';
import { LinkedGifContent } from '@/components/expressions/LinkedGifView';
import type {
  PluginMediaSource,
  PluginMediaSourceHostContext,
} from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import {
  DISCUSSION_QUICK_REACTIONS,
  SESSION_QUICK_REACTIONS,
} from '@/components/expressions/quickReactions';
import { Text } from '@/components/ui/text/Text';
import { AGENT_INPUT_POPOVER_WIDTH_PX } from '@/components/sessions/agentInput/selection/useAgentInputPopoverLayout';

export type ExpressionsSpecimenState =
  | 'emoji'
  | 'stickers'
  | 'gifs'
  | 'consent'
  | 'noGifs'
  | 'react'
  | 'noPacks'
  | 'postedGif';

/**
 * Dev specimen of the Expression picker and a posted linked GIF in the states of Design Lab 4
 * (`.happier/design-lab/expressions-reactions-1205/`). The picker and GIF frame are the real components;
 * the packs and the GIF source are fixture data, and the source returns labels only so nothing leaves
 * the device.
 */

function svgMember(id: string, label: string, glyph: string, fill: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="${fill}"/><text x="32" y="42" font-size="28" text-anchor="middle">${glyph}</text></svg>`;
  const contentBase64 = encodeBase64(new TextEncoder().encode(svg));
  return { id, label, mediaType: 'image/svg+xml' as const, contentBase64 };
}

const PACKS: readonly ExpressionInstalledPack[] = [
  {
    packId: 'happier-crew',
    title: 'Happier Crew',
    pack: {
      kind: 'asset',
      version: '1.0.0',
      itemType: 'emoji',
      items: [
        svgMember('ship', 'ship', '🚢', '#F2E3C9'),
        svgMember('lgtm', 'lgtm', '✅', '#DDEBD9'),
        svgMember('wave', 'wave', '👋', '#F6DCCB'),
        svgMember('coffee', 'coffee', '☕', '#E9DED3'),
      ],
    },
  },
  {
    packId: 'crew-stickers',
    title: 'Crew stickers',
    pack: {
      kind: 'asset',
      version: '1.0.0',
      itemType: 'sticker',
      items: [
        svgMember('ship-it', 'Ship it', '🚀', '#E4E8F7'),
        svgMember('on-it', 'On it', '🫡', '#F3E6D2'),
        svgMember('green', 'All green', '🟢', '#DCEFE0'),
        svgMember('thanks', 'Thanks', '🙏', '#F2DFE6'),
        svgMember('late', 'Running late', '🐢', '#E6EFD8'),
      ],
    },
  },
];

const GIF_ITEMS = [
  { itemRef: 'party-parrot', label: 'Party parrot' },
  { itemRef: 'ship-it', label: 'Ship it' },
  { itemRef: 'thumbs-up', label: 'Thumbs up' },
  { itemRef: 'mind-blown', label: 'Mind blown' },
  { itemRef: 'deploy', label: 'Deploy on Friday' },
  { itemRef: 'coffee', label: 'Coffee first' },
];

const SPECIMEN_GIF_SOURCE: PluginMediaSource = {
  id: 'mediaSource:dev.gifs:gifs',
  pluginId: 'dev.gifs',
  title: 'GIFs' as PluginMediaSource['title'],
  providerName: 'KLIPY',
  search: async ({ query }) => ({
    ok: true,
    result: {
      kind: 'results',
      items: GIF_ITEMS.filter((item) =>
        item.label.toLowerCase().includes(query.toLowerCase()),
      ),
    },
  }),
  acquire: async () =>
    ({
      ok: true,
      result: {
        kind: 'link',
        url: 'about:blank',
        rights: { label: 'Fixture' },
        credit: null,
      },
    }) as never,
};

const NO_SOURCE_CONTEXT: PluginMediaSourceHostContext = {
  readProjection: () => null,
  scopedLaunchFacts: {
    serverId: 'dev',
    machineId: null,
    interactionEnabled: false,
  },
};
const POSTED_GIF: LinkedGifExpressionRefV1 = {
  kind: 'linked_gif',
  providerId: 'mediaSource:dev.gifs:gifs',
  vendorId: 'party-parrot',
  label: 'Party parrot',
  attribution: 'KLIPY',
};

const noop = () => {};

export function ExpressionsSpecimen(
  props: Readonly<{ state: ExpressionsSpecimenState }>,
): React.ReactElement {
  const { state } = props;
  if (state === 'postedGif') {
    return (
      <View style={styles.page} testID="dev-expressions-posted-gif">
        <Text
          variant="meta"
          style={styles.caption}
        >{`Quick reactions: ${DISCUSSION_QUICK_REACTIONS.join(' ')}  ·  Session: ${SESSION_QUICK_REACTIONS.join(' ')}`}</Text>
        <LinkedGifContent
          expression={POSTED_GIF}
          context={NO_SOURCE_CONTEXT}
          askBeforeLoadingExternalGifs
          testID="dev-linked-gif-unavailable"
        />
      </View>
    );
  }
  const initialTab: ExpressionPickerTab =
    state === 'stickers' || state === 'noPacks'
      ? 'stickers'
      : state === 'gifs' || state === 'consent'
        ? 'gifs'
        : 'emoji';
  const common = {
    onClose: noop,
    installedPacks: state === 'noPacks' ? [] : PACKS,
    gifSource: state === 'noGifs' ? null : SPECIMEN_GIF_SOURCE,
    askBeforeLoadingExternalGifs: state === 'consent',
    onAlwaysLoadGifs: noop,
    onManagePacks: noop,
    onOpenGifSettings: noop,
    initialTab,
  } as const;
  return (
    <View style={styles.page}>
      <View style={styles.popover} testID={`dev-expressions-${state}`}>
        {state === 'react' ? (
          <ExpressionPickerView
            recentsScope={null}
            key={state}
            mode="react"
            onPick={noop}
            {...common}
          />
        ) : (
          <ExpressionPickerView
            recentsScope={null}
            key={state}
            mode="compose"
            onPick={noop}
            {...common}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    padding: theme.space.s24,
    gap: theme.space.s16,
    alignItems: 'flex-start',
  },
  caption: { color: theme.colors.text.secondary },
  popover: {
    width: '100%',
    maxWidth: AGENT_INPUT_POPOVER_WIDTH_PX,
    // The composer popover's default height cap (`useAgentInputPopoverLayout`), as the live picker opens.
    height: 400,
    borderRadius: theme.borderRadius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base,
    overflow: 'hidden',
  },
}));
