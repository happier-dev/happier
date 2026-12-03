import * as React from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SupporterThanks } from '@/components/plans/offer/SupporterThanks';
import { formatSupporterNumber } from '@/components/plans/planSurfaceCopy';
import type { SupporterPassIdentity } from '@/components/plans/pass/SupporterPass';
import { showKeepOrLetGoPreview, type KeepOrLetGoPreview } from '@/components/sessions/keepOrLetGo/KeepOrLetGoSheet';
import { formatLeavingDate } from '@/components/sessions/keepOrLetGo/keepOrLetGoCopy';
import { StarAskCard, type StarAskPresentation } from '@/components/sessions/shell/view/StarAskCard';
import { StarAskCorner } from '@/components/sessions/shell/view/StarAskCorner';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalWindowStage } from '@/modal/components/useModalWindowStage';
import { storage } from '@/sync/domains/state/storage';
import { useSessionDebugInformationEnabled } from '@/sync/runtime/useSessionDebugInformationEnabled';
import { t } from '@/text';

/**
 * Settings › Developer › Preview Plans & Prompts: one press opens each plans nudge or sheet as a
 * person would meet it, so its look and motion can be checked live without env flags, timers or a
 * real purchase. Every preview is inert: nothing is read from or written to the server. The section
 * follows the Developer settings: a dev build, or Developer Mode switched on in a release build.
 */

const DAY_MS = 86_400_000;
const PREVIEW_SUPPORTER_NUMBER = 42;
/** A star press settles after a beat, like the GitHub round trip. */
const STAR_SETTLES_MS = 900;

function keepOrLetGoSample(): KeepOrLetGoPreview {
    const nowMs = Date.now();
    const lastActive = (daysAgo: number) => t('keepOrLetGo.cardLastActive', { date: formatLeavingDate(nowMs - daysAgo * DAY_MS, nowMs) });
    return {
        retentionDays: 60,
        sessions: [
            // One of each line: a copy on a named machine, one on an unnamed machine, and an Agent with no
            // local copy Happier can read back (pin to keep).
            { id: 'preview-relay', title: 'Fix the relay reconnect after sleep', subtitle: `studio-mac · ${lastActive(57)}`, leavesAt: nowMs + 3 * DAY_MS, local: { kind: 'machine', machine: 'studio-mac' } },
            { id: 'preview-notes', title: 'Draft the 0.2 release notes', subtitle: `devbox · ${lastActive(56)}`, leavesAt: nowMs + 4 * DAY_MS, local: { kind: 'none' } },
            { id: 'preview-migration', title: 'Migrate settings to the new registry', subtitle: `studio-mac · ${lastActive(55)}`, leavesAt: nowMs + 5 * DAY_MS, local: { kind: 'machine', machine: 'studio-mac' } },
            { id: 'preview-flaky', title: 'Investigate the flaky handoff test', subtitle: lastActive(54), leavesAt: nowMs + 6 * DAY_MS, local: { kind: 'machine', machine: null } },
        ],
    };
}

/**
 * The card floating in the window's bottom-right corner over the page itself, through the same
 * corner the session uses: no dialog box and no scrim. Pressing anywhere off the card (or Escape on
 * the web) closes the preview.
 */
function StarAskCornerPreview(props: CustomModalInjectedProps & Readonly<{ presentation: StarAskPresentation }>) {
    const [state, setState] = React.useState<'ready' | 'pending' | 'done'>('ready');
    const { onClose, presentation } = props;
    const stage = useModalWindowStage();
    React.useEffect(() => {
        if (state !== 'pending') return undefined;
        const settle = setTimeout(() => setState('done'), STAR_SETTLES_MS);
        return () => clearTimeout(settle);
    }, [state]);
    return (
        <View style={stage.style} testID="dev-preview-star-ask-corner">
            <Pressable accessibilityLabel={t('common.close')} style={StyleSheet.absoluteFill} onPress={onClose} />
            <StarAskCorner kind={presentation.kind} availableWidth={stage.width}>
                <StarAskCard
                    presentation={presentation}
                    state={state}
                    // The supporter prompt's action leads to the plans page; the preview stops at the card.
                    primary={() => (presentation.kind === 'star' ? setState('pending') : onClose())}
                    dismiss={onClose}
                    onThanksFinished={onClose}
                />
            </StarAskCorner>
        </View>
    );
}

function showStarAskCornerPreview(presentation: StarAskPresentation): void {
    Modal.show({ component: StarAskCornerPreview, props: { presentation }, backdrop: 'none' });
}

/** The real full-screen thank-you over a sample number; the ring is a local value here. */
function SupporterThanksPreviewSheet(props: CustomModalInjectedProps) {
    const router = useRouter();
    const firstName = storage((state) => state.profile.firstName);
    const [ring, setRing] = React.useState(true);
    const [identity] = React.useState(() => ({ number: PREVIEW_SUPPORTER_NUMBER, name: firstName ?? null, sinceMs: Date.now() }));
    const { onClose } = props;
    const openAppIcon = React.useCallback(() => {
        onClose();
        router.push('/settings/appearance/app-icon');
    }, [onClose, router]);
    return <SupporterThanks identity={identity} ring={ring} onRingChange={setRing} error={null} onDone={onClose} onOpenAppIcon={openAppIcon} />;
}

export function PlansPromptsPreviewDevSection() {
    const { theme } = useUnistyles();
    const developerEnabled = useSessionDebugInformationEnabled();
    if (!developerEnabled) return null;
    const icon = (name: 'star' | 'heart' | 'clock' | 'medal') => <Icon name={name} size={24} color={theme.colors.supporter.accent} />;
    return (
        <ItemGroup title="Preview Plans & Prompts" footer="Opens each nudge and sheet with sample data. Nothing is read from or written to the server.">
            <Item
                testID="dev-preview-star-ask"
                title="Preview Star Ask"
                subtitle="The session card asking for a GitHub star"
                icon={icon('star')}
                onPress={() => showStarAskCornerPreview({ kind: 'star', count: 4218, login: 'octocat' })}
            />
            <Item
                testID="dev-preview-supporter-prompt"
                title="Preview Supporter Prompt"
                subtitle={t('supporterAsk.supportTitle')}
                icon={icon('heart')}
                onPress={() => showStarAskCornerPreview({ kind: 'supporter_prompt' })}
            />
            <Item
                testID="dev-preview-keep-or-let-go"
                title="Preview Keep or Let Go"
                subtitle="Four sample sessions leaving Happier Cloud"
                icon={icon('clock')}
                onPress={() => showKeepOrLetGoPreview(keepOrLetGoSample())}
            />
            <Item
                testID="dev-preview-supporter-thanks"
                title="Preview Thank-You Pass Flip"
                subtitle={`Supporter No. ${formatSupporterNumber(PREVIEW_SUPPORTER_NUMBER)} and the ring switch`}
                icon={icon('medal')}
                onPress={() => Modal.show({ component: SupporterThanksPreviewSheet })}
            />
        </ItemGroup>
    );
}
