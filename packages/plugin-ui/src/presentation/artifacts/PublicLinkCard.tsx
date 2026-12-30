import type { ComponentType, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { HAPPIER_FIELD_BOX_GEOMETRY } from '../form/fieldBoxMetrics.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';

export type HappierPublicLinkCardProps = Readonly<{
  testID: string;
  /** The enclosing Share sheet row already presents the link's title and state. */
  presentation?: 'card' | 'inline';
  published: boolean;
  loaded: boolean;
  configuring: boolean;
  shareUrl: string | null;
  /**
   * What the issued link reads as in its field ("Link to this document"). With it, the raw address is never drawn:
   * Copy, Open and the QR code carry it. Without it, the field shows the address itself.
   */
  urlLabel?: string;
  title: string;
  status: string;
  hiddenLabel: string;
  detail: string;
  description: string;
  expiresLabel: string;
  usesLabel: string;
  consentTitle: string;
  consentDescription: string;
  replacementNote: string;
  /** Under the options of a first link, where the replacement note stands for a new one. */
  unpublishedNote?: string;
  /** Inline, names the first link's setup ("No public link yet") over what the link grants. */
  unpublishedTitle?: string;
  colors: Readonly<{ border: string; inset: string; surface: string; text: string; secondary: string; success: string;
    /** The quiet fill of an inline link's own blocks. */ tint?: string; /** That fill once the published copy fell behind. */ attention?: string }>;
  typography: Readonly<{ title: HappierPortableStyle; subtitle: HappierPortableStyle; emphasizedSubtitle: HappierPortableStyle; mono: HappierPortableStyle; /** The flow field label role, for every option's title (expiry, uses, consent, network). */ label: HappierPortableStyle }>;
  Text: ComponentType<Readonly<{ children?: ReactNode; style?: HappierStyleProp; testID?: string; numberOfLines?: number; selectable?: boolean }>>;
  linkMark: ReactNode;
  statusMark: ReactNode;
  notices?: ReactNode;
  copyFeedback?: ReactNode;
  copyControl?: ReactNode;
  qr?: ReactNode;
  qrControl?: ReactNode;
  /** Null withdraws "new link" for the same reason. */
  newControl: ReactNode;
  /** Another operation on the issued link (a document's Access log), in the same row after New link. */
  linkControl?: ReactNode;
  turnOffControl: ReactNode;
  /** Null withdraws the whole offer to make a link: the Home cannot publish until it is set up. Inline, an unpublished link opens on its options instead. */
  createControl: ReactNode;
  expiryControl: ReactNode;
  usesControl: ReactNode;
  consentControl: ReactNode;
  /** A second switch in the options, drawn like consent (a visual's network access, when the link carries one). */
  networkTitle?: string;
  networkDescription?: string;
  networkControl?: ReactNode;
  /** Who may comment and what guests see, chosen with the other options (a document's link). */
  commentsControl?: ReactNode;
  /** Null when there is nothing to go back to (an inline Link tab's first setup). */
  cancelControl: ReactNode;
  submitControl: ReactNode;
  /** Inline, how current the published copy is, with the action that brings it up to date. */
  freshness?: Readonly<{ title?: string; detail?: string; attention?: boolean; mark?: ReactNode; action?: ReactNode; testID?: string }>;
  /** Inline, what the people who open the link get, after its settings. */
  guestView?: ReactNode;
  /** Settings of the issued link that change in place, under its actions. */
  publishedSettings?: ReactNode;
}>;

/** Shared public-link anatomy. The host owns publication, bearer custody and every effect. */
export function HappierPublicLinkCard(props: HappierPublicLinkCardProps) {
  const { Text, colors, typography } = props;
  const meta = [typography.subtitle, { color: colors.secondary }];
  const inline = props.presentation === 'inline';
  const { freshness } = props;
  // Every option's title is one flow field label, like the comment fields beside them.
  const optionTitle = [typography.label, { color: colors.text }];
  return (
    <View testID={props.testID} style={props.presentation === 'inline' ? styles.inline : [styles.card, { borderColor: colors.border, backgroundColor: colors.inset }]}>
      {props.presentation !== 'inline' ? <View style={styles.top}>
        {props.linkMark}
        <Text style={[typography.title, { color: colors.text, flex: 1 }]}>{props.title}</Text>
        {props.published || props.loaded ? <View style={styles.status}>
          {props.published ? props.statusMark : null}
          <Text testID="session-public-link-status" style={[typography.emphasizedSubtitle, { color: props.published ? colors.success : colors.secondary }]}>{props.status}</Text>
        </View> : null}
      </View> : null}
      {props.notices}
      {props.published && !props.configuring ? <>
        {props.shareUrl ? <View style={styles.urlRow}><View style={[styles.url, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          {inline ? props.linkMark : null}
          {props.urlLabel
            ? <Text testID="session-public-link-url" style={[typography.subtitle, { color: colors.text, flex: 1, minWidth: 0 }]} numberOfLines={1}>{props.urlLabel}</Text>
            : <Text testID="session-public-link-url" style={[typography.mono, { color: colors.text, flex: 1, minWidth: 0 }]} numberOfLines={1} selectable>{props.shareUrl}</Text>}
          {props.copyFeedback}
        </View>{inline ? props.qrControl : null}{props.copyControl}</View> : <Text testID="session-public-link-hidden" style={meta}>{props.hiddenLabel}</Text>}
        <Text testID="session-public-link-detail" style={meta}>{props.detail}</Text>
        {props.qr ? <View style={styles.qr} testID="session-public-link-qr-code">{props.qr}</View> : null}
        {inline ? <>
          {freshness ? <View style={[styles.block, { backgroundColor: freshness.attention ? colors.attention : colors.tint }]}>
            {freshness.mark ? <View style={styles.blockMark}>{freshness.mark}</View> : null}
            <View style={styles.consentText}>
              {freshness.title || freshness.detail ? <View testID={freshness.testID} style={styles.blockFacts}>
                {freshness.title ? <Text style={[typography.title, { color: colors.text }]}>{freshness.title}</Text> : null}
                {freshness.detail ? <Text style={meta}>{freshness.detail}</Text> : null}
              </View> : null}
              {freshness.action ? <View style={[styles.actions, freshness.title || freshness.detail ? styles.blockAction : null]}>{freshness.action}</View> : null}
            </View>
          </View> : null}
          {props.publishedSettings}
          {props.guestView}
          <View style={styles.links}>{props.newControl}<View style={styles.grow} />{props.linkControl}</View>
          <View style={styles.links}>{props.turnOffControl}</View>
        </> : <>
          <View style={styles.actions}>{props.qrControl}{props.newControl}{props.linkControl}<View style={styles.grow} />{props.turnOffControl}</View>
          {props.publishedSettings}
        </>}
      </> : null}
      {!props.published && !props.configuring && props.loaded && props.createControl ? <>
        <Text style={meta}>{props.description}</Text>
        <View style={styles.actions}>{props.createControl}</View>
      </> : null}
      {props.configuring ? <View style={styles.options} testID="session-public-link-options">
        {/* In a sheet the setup is the tab itself, so it opens on what a link grants. */}
        {inline && !props.published ? <View style={[styles.block, { backgroundColor: colors.tint }]}>
          <View style={[styles.setupMark, { borderColor: colors.border, backgroundColor: colors.surface }]}>{props.linkMark}</View>
          <View style={styles.consentText}>
            {props.unpublishedTitle ? <Text style={[typography.title, { color: colors.text }]}>{props.unpublishedTitle}</Text> : null}
            <Text style={meta}>{props.description}</Text>
          </View>
        </View> : null}
        <View style={styles.optionGroup}><Text style={optionTitle}>{props.expiresLabel}</Text>{props.expiryControl}</View>
        <View style={styles.optionGroup}><Text style={optionTitle}>{props.usesLabel}</Text>{props.usesControl}</View>
        <View style={styles.consent}>
          <View style={styles.consentText}>
            <Text style={optionTitle}>{props.consentTitle}</Text>
            <Text style={meta}>{props.consentDescription}</Text>
          </View>
          {props.consentControl}
        </View>
        {props.networkControl ? <View style={styles.consent}>
          <View style={styles.consentText}>
            <Text style={optionTitle}>{props.networkTitle}</Text>
            {props.networkDescription ? <Text style={meta}>{props.networkDescription}</Text> : null}
          </View>
          {props.networkControl}
        </View> : null}
        {props.commentsControl}
        {props.published ? <Text style={meta}>{props.replacementNote}</Text>
          : props.unpublishedNote ? <Text style={meta}>{props.unpublishedNote}</Text> : null}
        {props.cancelControl || props.submitControl
          ? <View style={styles.actions}><View style={styles.grow} />{props.cancelControl}{props.submitControl}</View> : null}
      </View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  inline: {
    paddingBottom: HAPPIER_PAGE_METRICS.rowCompactGapPx,
    gap: HAPPIER_PAGE_METRICS.cardSectionGapPx,
  },
  card: { marginHorizontal: 12, marginBottom: 12, padding: HAPPIER_PAGE_METRICS.cardPaddingPx, gap: HAPPIER_PAGE_METRICS.cardContentGapPx, borderRadius: HAPPIER_PAGE_METRICS.cardRadiusPx, borderWidth: StyleSheet.hairlineWidth },
  top: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.headerGapPx },
  status: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  /** The link in its field, with Copy and Open beside it at the field's height. */
  urlRow: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.actionCompactGapPx },
  url: { flex: 1, minWidth: 0, minHeight: HAPPIER_FIELD_BOX_GEOMETRY.minHeightPx, paddingLeft: HAPPIER_PAGE_METRICS.rowInsetPx, paddingRight: 4, borderRadius: HAPPIER_FIELD_BOX_GEOMETRY.radiusPx, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  actions: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.actionCompactGapPx, flexWrap: 'wrap' },
  grow: { flex: 1 },
  links: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, flexWrap: 'wrap', marginTop: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  /** A tinted block of the inline link: its first setup, or how current the published copy is. */
  block: { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_PAGE_METRICS.cardSectionGapPx,
    padding: HAPPIER_PAGE_METRICS.groupSeparatorGapPx, borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx },
  // The mark sits on the block's first line.
  blockMark: { height: HAPPIER_TYPE_SCALE.body.lineHeight, justifyContent: 'center' },
  // The setup's mark is a small raised tile, as tall as the title and the first line beside it.
  setupMark: { width: HAPPIER_FIELD_BOX_GEOMETRY.minHeightPx, height: HAPPIER_FIELD_BOX_GEOMETRY.minHeightPx, borderRadius: HAPPIER_FIELD_BOX_GEOMETRY.radiusPx,
    borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  blockFacts: { gap: 2 },
  blockAction: { marginTop: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  qr: { alignItems: 'center', paddingVertical: 4 },
  options: { gap: HAPPIER_PAGE_METRICS.cardSectionGapPx },
  optionGroup: { gap: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  consent: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowContentGapPx },
  consentText: { flex: 1, minWidth: 0, gap: 2 },
});
