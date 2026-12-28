import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { decodeBase64 } from '@/encryption/base64';
import { log } from '@/log';
import {
  fetchSupporterApplePass,
  postSupporterGooglePass,
} from '@/sync/api/account/apiAccountPlan';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { saveFileBytes } from '@/sync/runtime/files/saveFileBytes';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import { formatSupporterNumber } from '../planSurfaceCopy';
import { passMaterialForFinish } from './passArt';
import { passMetrics, type SupporterPassCard } from './passFace';
import { renderPassSvg } from './renderPassSvg';
import type { SupporterPassIdentity } from './SupporterPass';

/** The exported pass is drawn at this width; Save PNG renders it at 3×. */
const EXPORT_WIDTH = 360;

type Action = 'png' | 'svg' | 'share' | 'apple' | 'google';

export type PassWalletAvailability =
  | Readonly<{ apple?: boolean; google?: boolean }>
  | undefined;

/**
 * The quiet row under a numbered pass: keep a copy of it (Save PNG and Save SVG on web and desktop,
 * the share sheet on iOS and Android) and, where the server can sign one, add it to a wallet.
 * Apple Wallet is offered on iOS and the web, Google Wallet on Android and the web.
 */
export function PassExportActions(
  props: Readonly<{
    card: SupporterPassCard;
    editionLabel: string;
    identity: SupporterPassIdentity;
    /** The live pass on screen: iOS and Android share a picture of it. */
    captureTarget: React.RefObject<View | null>;
    walletAvailable: PassWalletAvailability;
    width: number;
  }>,
) {
  const style = useLocalSetting('supporterPassStyle');
  const finish = useLocalSetting('supporterPassFinish');
  const [googleSaveUrl, setGoogleSaveUrl] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<Action | null>(null);
  const [failed, setFailed] = React.useState<'export' | 'wallet' | null>(null);
  const { card, editionLabel, identity, captureTarget } = props;
  const web = Platform.OS === 'web';
  const baseName = `happier-${card}-${formatSupporterNumber(identity.number)}`;

  const run = React.useCallback(
    async (action: Action) => {
      setBusy(action);
      setFailed(null);
      const svg = () =>
        renderPassSvg({
          card,
          style,
          material: passMaterialForFinish(finish),
          editionLabel,
          identity,
          width: EXPORT_WIDTH,
        });
      const saveSvg = (handoff: 'save' | 'share') =>
        saveFileBytes({
          fileName: `${baseName}.svg`,
          mimeType: 'image/svg+xml',
          UTI: 'public.svg-image',
          dialogTitle: t('planSurface.passShareTitle'),
          action: handoff,
          bytes: new TextEncoder().encode(svg()),
        });
      try {
        if (action === 'svg') await saveSvg('save');
        else if (action === 'png') {
          const { svgToPngBytes } = await import('./passPng');
          const bytes = await svgToPngBytes(
            svg(),
            EXPORT_WIDTH,
            passMetrics(EXPORT_WIDTH).height,
          );
          await saveFileBytes({
            fileName: `${baseName}.png`,
            mimeType: 'image/png',
            dialogTitle: t('planSurface.passShareTitle'),
            action: 'save',
            bytes,
          });
        } else if (action === 'share') {
          // A picture of the pass on screen shares everywhere; the vector file is the fallback.
          let png: Uint8Array | null = null;
          try {
            const { captureRef } = await import('react-native-view-shot');
            png = decodeBase64(
              await captureRef(captureTarget, {
                format: 'png',
                quality: 1,
                result: 'base64',
              }),
            );
          } catch (error) {
            log.log(
              `Pass picture unavailable, sharing the SVG instead: ${String(error)}`,
            );
          }
          if (png) {
            await saveFileBytes({
              fileName: `${baseName}.png`,
              mimeType: 'image/png',
              UTI: 'public.png',
              dialogTitle: t('planSurface.passShareTitle'),
              action: 'share',
              bytes: png,
            });
          } else await saveSvg('share');
        } else if (action === 'apple') {
          const bytes = await fetchSupporterApplePass(card);
          await saveFileBytes({
            fileName: `${baseName}.pkpass`,
            mimeType: 'application/vnd.apple.pkpass',
            UTI: 'com.apple.pkpass',
            dialogTitle: t('planSurface.walletAddApple'),
            action: 'open',
            bytes,
          });
        } else {
          const saveUrl = await postSupporterGooglePass(card);
          if (web) setGoogleSaveUrl(saveUrl);
          else if (!(await openExternalUrl(saveUrl)))
            throw new Error('Google Wallet link did not open');
        }
      } catch (error) {
        log.log(`Pass ${action} failed: ${String(error)}`);
        setFailed(
          action === 'apple' || action === 'google' ? 'wallet' : 'export',
        );
      } finally {
        setBusy(null);
      }
    },
    [baseName, captureTarget, card, editionLabel, finish, identity, style, web],
  );

  const showApple =
    props.walletAvailable?.apple === true && (Platform.OS === 'ios' || web);
  const showGoogle =
    props.walletAvailable?.google === true &&
    (Platform.OS === 'android' || web);

  return (
    <View
      style={[styles.root, { width: props.width }]}
      testID="plan-pass-export"
    >
      <View style={styles.links}>
        {web ? (
          <>
            <TextLinkButton
              testID="plan-pass-save-png"
              label={t('planSurface.passSavePng')}
              disabled={busy !== null}
              onPress={() => void run('png')}
            />
            <TextLinkButton
              testID="plan-pass-save-svg"
              label={t('planSurface.passSaveSvg')}
              disabled={busy !== null}
              onPress={() => void run('svg')}
            />
          </>
        ) : (
          <TextLinkButton
            testID="plan-pass-share"
            label={t('planSurface.passShare')}
            disabled={busy !== null}
            onPress={() => void run('share')}
          />
        )}
      </View>
      {showApple ? (
        <RoundButton
          size="small"
          display="secondary"
          title={t('planSurface.walletAddApple')}
          loading={busy === 'apple'}
          disabled={busy !== null && busy !== 'apple'}
          onPress={() => void run('apple')}
          testID="plan-pass-wallet-apple"
        />
      ) : null}
      {showGoogle && googleSaveUrl ? (
        <View style={styles.links}>
          <a href={googleSaveUrl} target="_blank" rel="noopener noreferrer">
            <Text style={styles.walletLink}>{t('planSurface.walletAddGoogle')}</Text>
          </a>
        </View>
      ) : showGoogle ? (
        <RoundButton
          size="small"
          display="secondary"
          title={t('planSurface.walletAddGoogle')}
          loading={busy === 'google'}
          disabled={busy !== null && busy !== 'google'}
          onPress={() => void run('google')}
          testID="plan-pass-wallet-google"
        />
      ) : null}
      {failed ? (
        <Text
          style={styles.error}
          accessibilityRole="alert"
          testID="plan-pass-export-error"
        >
          {t(
            failed === 'wallet'
              ? 'planSurface.walletFailed'
              : 'planSurface.passExportFailed',
          )}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    gap: theme.space.s10,
    alignItems: 'stretch',
  },
  links: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    columnGap: theme.space.s20,
    rowGap: theme.space.s8,
  },
  walletLink: {
    ...Typography.variant('body'),
    color: theme.colors.text.link,
    textDecorationLine: 'underline',
  },
  error: {
    ...Typography.variant('body'),
    color: theme.colors.state.danger.foreground,
    textAlign: 'center',
  },
}));
