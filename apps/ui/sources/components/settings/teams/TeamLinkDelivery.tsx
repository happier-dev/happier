import { HappierLinkDelivery, type HappierLinkDeliveryBindings } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { QRCode } from '@/components/qr/QRCode';
import { QR_PAPER_COLOR, tryCreateQRMatrix } from '@/components/qr/qrMatrix';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CopyValueField } from '@/components/ui/copy/CopyValueField';
import { Text } from '@/components/ui/text/Text';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Modal } from '@/modal';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { isTextSharingAvailable, shareTextSafe } from '@/utils/ui/shareText';

/**
 * The one way a Team link is handed to a person.
 *
 * Two links reach a member: the invitation bearer, which is a secret handed over
 * exactly once at creation or reissue, and the ordinary member sign-in page,
 * which carries no bearer and may be published anywhere. They differ in what
 * they authorize and therefore in their copy — but not in *how* they are handed
 * over. Keeping copy, share and QR in one component is what stops those two from
 * drifting into offering different deliveries of the same shape, which is the
 * kind of difference nobody notices until a manager cannot scan the link they
 * were just shown.
 *
 * The URL is rendered, never stored: it lives in the calling screen's memory for
 * as long as that screen can legitimately hand it over.
 */

const QR_SIZE = 180;
/** A flow sheet's QR sits under its link field, a step smaller than a page's (lab ready-a): its ink is this size. */
const SHEET_QR_SIZE = 132;

const TeamLinkQr = React.memo(function TeamLinkQr(props: Readonly<{
    url: string;
    accessibilityLabel: string;
    testID: string;
    size?: number;
    /**
     * `sheet`: the ink itself is `size` (lab ready-a). On a light sheet the code stands on the sheet with no tile; a dark
     * sheet keeps a white tile around it, a 12 px quiet zone a scanner needs (JOURNEYS-A-ACCEPT-3-1204 R5).
     */
    presentation?: 'page' | 'sheet';
}>) {
    const { theme } = useUnistyles();
    // The encoder owns its own capacity rule, and its shared non-throwing
    // boundary is asked *before* the renderer is mounted. Wrapping the element
    // in try/catch would not work at all — the child renders after this
    // function returns — and approximating the limit from the link's length
    // would be a second, wrong answer to a question the encoder already owns.
    const encoded = React.useMemo(
        () => tryCreateQRMatrix(props.url, 'medium'),
        [props.url],
    );

    if (!encoded.ok) {
        return (
            <Item
                testID={`${props.testID}-too-large`}
                title={t('teams.invitations.qrTooLargeFallback')}
                showChevron={false}
            />
        );
    }

    return (
        <View
            testID={props.testID}
            accessible
            accessibilityLabel={props.accessibilityLabel}
        >
            {props.presentation !== 'sheet' ? <QRCode data={props.url} size={props.size ?? QR_SIZE} />
                : theme.dark ? (
                    <View style={styles.qrTile}>
                        <QRCode data={props.url} size={props.size ?? SHEET_QR_SIZE} quietZone={false} bleed={1} />
                    </View>
                ) : <QRCode data={props.url} size={props.size ?? SHEET_QR_SIZE} quietZone={false} bleed={1} backgroundColor="transparent" />}
        </View>
    );
});

export const TeamLinkDelivery = React.memo(function TeamLinkDelivery(props: Readonly<{
    url: string;
    /** Distinguishes the surfaces that hand a link over, so a test can tell them apart. */
    testIDPrefix: string;
    /**
     * `section` (default): a titled section on a page. `sheet`: a flow sheet's result (lab ready-a, JOURNEYS-A-ACCEPT-1204
     * fix 7): no section box, the link in a read-only field with Copy (and Share) inside it on the body's edge, the QR
     * centred under it, then what the link authorizes, centred and quiet.
     */
    presentation?: 'section' | 'sheet';
    /**
     * The section's title; left out where the surrounding surface already names the link. A `sheet` does not draw it:
     * there it is the link field's spoken name.
     */
    title?: string;
    copyLabel: string;
    shareLabel: string;
    qrAccessibilityLabel: string;
    /**
     * When supplied, QR delivery is an explicit action instead of an always-open
     * panel. Member sign-in uses this compact form; one-time invitation handoff
     * keeps the QR visible immediately.
     */
    qrActionLabel?: string;
    description?: string;
    /**
     * An in-app preview of where the link lands. Only a link the app itself can
     * route offers one; an invitation bearer is handed over, not opened by the
     * person holding the administration screen.
     */
    open?: Readonly<{ label: string; onPress: () => void }>;
}>) {
    const copyFeedback = useHappierCopyFeedback();
    const writeClipboard = useClipboardWrite();
    const { url } = props;
    // Asked once per render rather than per press: a control that is offered and
    // then does nothing is worse than one that was never offered.
    const sharingAvailable = isTextSharingAvailable();

    const copy = React.useCallback(async () => {
        const copied = await writeClipboard(url);
        if (!copied) {
            await Modal.alertAsync(t('common.error'), t('items.failedToCopyToClipboard'));
            return;
        }
        copyFeedback.markCopied();
    }, [url, copyFeedback, writeClipboard]);

    const share = React.useCallback(async () => {
        if (await shareTextSafe(url) === 'unavailable') {
            await Modal.alertAsync(t('common.error'), t('teams.invitations.shareUnavailable'));
        }
    }, [url]);

    if (props.presentation === 'sheet') {
        return (
            <TeamLinkSheetDelivery
                url={url}
                testIDPrefix={props.testIDPrefix}
                label={props.title ?? props.copyLabel}
                share={sharingAvailable ? { label: props.shareLabel, onPress: () => void share() } : undefined}
                qrAccessibilityLabel={props.qrAccessibilityLabel}
                description={props.description}
            />
        );
    }

    // The link itself, then its handover in one place (lab `tsInvites-K`): the shared composition puts
    // the QR beside the buttons that copy and share it. What the link authorizes, and that it is shown
    // once, is the section's description; the URL never leaves this adapter's props.
    return (
        <ItemGroup title={props.title} description={props.description}>
            <Item
                testID={`${props.testIDPrefix}-link`}
                title={url}
                titleLines={1}
                // A link is an identifier: mono, the one role for addresses and codes (DESIGN.md).
                titleStyle={styles.link}
                mode="info"
                showChevron={false}
            />
            <SectionContentRow>
                <HappierLinkDelivery
                    url={url}
                    testIDPrefix={props.testIDPrefix}
                    copyLabel={props.copyLabel}
                    qrAccessibilityLabel={props.qrAccessibilityLabel}
                    qrActionLabel={props.qrActionLabel}
                    onCopy={copy}
                    share={sharingAvailable ? { label: props.shareLabel, onPress: share } : undefined}
                    open={props.open}
                    copiedIndicator={(
                        <CopiedPill
                            visible={copyFeedback.isCopied()}
                            testID={`${props.testIDPrefix}-copy-link-copied`}
                        />
                    )}
                    bindings={TEAM_LINK_DELIVERY_BINDINGS}
                />
            </SectionContentRow>
        </ItemGroup>
    );
});

/** A flow sheet's handover: the link's read-only field with Copy and Share, the QR under it, the note last. */
function TeamLinkSheetDelivery(props: Readonly<{
    url: string;
    testIDPrefix: string;
    /** The link's spoken name ("Invitation link"). */
    label: string;
    share: Readonly<{ label: string; onPress: () => void }> | undefined;
    qrAccessibilityLabel: string;
    description: string | undefined;
}>) {
    const prefix = props.testIDPrefix;
    return (
        <View style={styles.sheet}>
            <CopyValueField
                value={props.url}
                accessibilityLabel={props.label}
                testID={`${prefix}-link`}
                copyTestID={`${prefix}-copy-link`}
                {...(props.share ? { share: { ...props.share, testID: `${prefix}-share-link` } } : {})}
            />
            <View style={styles.sheetQr}>
                <TeamLinkQr url={props.url} accessibilityLabel={props.qrAccessibilityLabel} testID={`${prefix}-qr`} size={SHEET_QR_SIZE} presentation="sheet" />
            </View>
            {props.description ? <Text variant="meta" style={styles.sheetNote}>{props.description}</Text> : null}
        </View>
    );
}

/** Core's controls for the shared link handover: RoundButton and the app's QR encoder. */
const TEAM_LINK_DELIVERY_BINDINGS: HappierLinkDeliveryBindings = {
    Button: (button) => (
        <RoundButton
            testID={button.testID}
            size="small"
            display={button.emphasis === 'secondary' ? 'secondary' : 'inverted'}
            title={button.label}
            expanded={button.expanded}
            onPress={button.onPress}
        />
    ),
    renderQr: (qr) => <TeamLinkQr url={qr.url} accessibilityLabel={qr.accessibilityLabel} testID={qr.testID} />,
};

const styles = StyleSheet.create((theme) => ({
    qrTile: {
        alignSelf: 'center',
        padding: theme.space.s12,
        borderRadius: theme.borderRadius.md,
        backgroundColor: QR_PAPER_COLOR,
    },
    link: {
        ...Typography.mono(),
    },
    sheet: {
        gap: theme.space.s16,
    },
    sheetQr: {
        alignItems: 'center',
    },
    sheetNote: {
        textAlign: 'center',
        color: theme.colors.text.secondary,
    },
}));
