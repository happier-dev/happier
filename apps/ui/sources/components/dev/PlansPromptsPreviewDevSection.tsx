import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SupporterThanks } from '@/components/plans/offer/SupporterThanks';
import { formatSupporterNumber } from '@/components/plans/planSurfaceCopy';
import { showHomeCopiesPreview } from '@/components/sessions/keepOrLetGo/HomeCopiesSheet';
import {
  showKeepOrLetGoPreview,
  type KeepOrLetGoPreview,
} from '@/components/sessions/keepOrLetGo/KeepOrLetGoSheet';
import { formatLeavingDate } from '@/components/sessions/keepOrLetGo/keepOrLetGoCopy';
import {
  StarAskCard,
  type StarAskPresentation,
} from '@/components/sessions/shell/view/StarAskCard';
import { StarAskCorner } from '@/components/sessions/shell/view/StarAskCorner';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useStorage } from '@/sync/domains/state/storage';
import { useSessionDebugInformationEnabled } from '@/sync/runtime/useSessionDebugInformationEnabled';
import { t } from '@/text';

/**
 * Developer › Preview Plans & Prompts: one press opens each plans nudge or sheet as a person would
 * meet it, so its look and motion can be checked live without env flags, timers or a real purchase.
 * Every preview is inert: nothing is read from or written to the server. The section follows the
 * Developer settings: a dev build, or Developer Mode switched on in a release build.
 */

const DAY_MS = 86_400_000;
const PREVIEW_SUPPORTER_NUMBER = 42;
/** A star press settles after a beat, like the GitHub round trip. */
const STAR_SETTLES_MS = 900;

function keepOrLetGoSample(): KeepOrLetGoPreview {
  const nowMs = Date.now();
  const lastActive = (daysAgo: number) =>
    t('keepOrLetGo.cardLastActive', {
      date: formatLeavingDate(nowMs - daysAgo * DAY_MS, nowMs),
    });
  return {
    retentionDays: 60,
    sessions: [
      // One of each line: a copy on a named machine, one on an unnamed machine, and an Agent with no
      // local copy Happier can read back (pin to keep).
      {
        id: 'preview-relay',
        agentId: 'claude',
        quote: "The relay now reconnects after sleep. I added a jittered backoff and a test that wakes the socket mid-handshake.",
        title: 'Fix the relay reconnect after sleep',
        subtitle: `studio-mac · ${lastActive(57)}`,
        leavesAt: nowMs + 3 * DAY_MS,
        local: { kind: 'machine', machine: 'studio-mac' },
      },
      {
        id: 'preview-notes',
        agentId: 'codex',
        quote: "Drafted the release notes from the merged changes, grouped by what a person would notice first.",
        title: 'Draft the release notes',
        subtitle: `devbox · ${lastActive(56)}`,
        leavesAt: nowMs + 4 * DAY_MS,
        local: { kind: 'none' },
      },
      {
        id: 'preview-migration',
        agentId: 'claude',
        quote: "Settings now migrate to the registry on first launch; the old keys are read once and never written back.",
        title: 'Migrate settings to the new registry',
        subtitle: `studio-mac · ${lastActive(55)}`,
        leavesAt: nowMs + 5 * DAY_MS,
        local: { kind: 'machine', machine: 'studio-mac' },
      },
      {
        id: 'preview-flaky',
        agentId: 'codex',
        quote: "The handoff test fails when the daemon restarts between the two reads. I can pin the order if you want.",
        title: 'Investigate the flaky handoff test',
        subtitle: lastActive(54),
        leavesAt: nowMs + 6 * DAY_MS,
        local: { kind: 'machine', machine: null },
      },
    ],
  };
}

/**
 * The card floating in the window's bottom-right corner over the page itself, through the same corner
 * the session uses: a modal stage, so no dialog box and no scrim. Pressing anywhere off the card (or
 * Escape on the web) closes the preview.
 */
function StarAskCornerPreview(
  props: CustomModalInjectedProps &
    Readonly<{ presentation: StarAskPresentation }>,
) {
  const [state, setState] = React.useState<'ready' | 'pending' | 'done'>(
    'ready',
  );
  const { onClose, presentation } = props;
  React.useEffect(() => {
    if (state !== 'pending') return undefined;
    const settle = setTimeout(() => setState('done'), STAR_SETTLES_MS);
    return () => clearTimeout(settle);
  }, [state]);
  return (
    <View style={StyleSheet.absoluteFill} testID="dev-preview-star-ask-corner">
      <Pressable
        accessibilityLabel={t('common.close')}
        style={StyleSheet.absoluteFill}
        onPress={onClose}
      />
      <StarAskCorner>
        <StarAskCard
          presentation={presentation}
          state={state}
          // The supporter prompt's action leads to the plans page; the preview stops at the card.
          primary={() =>
            presentation.kind === 'star' ? setState('pending') : onClose()
          }
          dismiss={onClose}
          onThanksFinished={onClose}
        />
      </StarAskCorner>
    </View>
  );
}

function showStarAskCornerPreview(presentation: StarAskPresentation): void {
  Modal.show({
    component: StarAskCornerPreview,
    props: { presentation },
    chrome: { kind: 'stage', title: 'Preview' },
  });
}

/** The real thank-you sheet over a sample number; the ring is a local value here. */
function SupporterThanksPreview(props: CustomModalInjectedProps) {
  const firstName = useStorage((state) => state.profile.firstName);
  const [ring, setRing] = React.useState(true);
  const [identity] = React.useState(() => ({
    number: PREVIEW_SUPPORTER_NUMBER,
    name: firstName ?? null,
    sinceMs: Date.now(),
  }));
  return (
    <SupporterThanks
      identity={identity}
      ring={ring}
      onRingChange={setRing}
      error={null}
      onDone={props.onClose}
      setChrome={props.setChrome}
    />
  );
}

function homeCopiesSample(): Parameters<typeof showHomeCopiesPreview>[0] {
  return {
    home: 'Mira’s Home',
    phase: 'ready',
    copies: [
      { id: 'a', title: 'Fix the flaky checkout test', machine: 'Mira’s MacBook', state: 'found' },
      { id: 'b', title: 'Move invoices to the new template', machine: 'Mira’s MacBook', state: 'found' },
      { id: 'c', title: 'Read the crash log from last night', machine: 'studio-linux', state: 'missing' },
      { id: 'd', title: 'Plan the trip planner’s offline mode', machine: 'Old ThinkPad', state: 'unreachable' },
      { id: 'e', title: 'Update dependencies', machine: 'Mira’s MacBook', state: 'running' },
    ],
  };
}

export function PlansPromptsPreviewDevSection() {
  const { theme } = useUnistyles();
  const developerEnabled = useSessionDebugInformationEnabled();
  if (!developerEnabled) return null;
  const icon = (name: 'star' | 'heart' | 'clock' | 'seal-check') => (
    <Icon name={name} size={24} color={theme.colors.supporter.accent} />
  );
  return (
    <ItemGroup
      title="Preview Plans & Prompts"
      description="Opens each nudge and sheet with sample data. Nothing is read from or written to the server."
    >
      <Item
        testID="dev-preview-star-ask"
        title="Preview Star Ask"
        subtitle="The session card asking for a GitHub star"
        icon={icon('star')}
        onPress={() =>
          showStarAskCornerPreview({
            kind: 'star',
            count: 4218,
            login: 'octocat',
          })
        }
      />
      <Item
        testID="dev-preview-supporter-prompt"
        title="Preview Supporter Prompt"
        subtitle={t('supporterAsk.supportTitle')}
        icon={icon('heart')}
        onPress={() => showStarAskCornerPreview({ kind: 'supporter_prompt', covered: { month: '2026-10', percent: 8 } })}
      />
      <Item
        testID="dev-preview-keep-or-let-go"
        title="Preview Keep or Let Go"
        subtitle="Four sample sessions leaving Happier Cloud"
        icon={icon('clock')}
        onPress={() => showKeepOrLetGoPreview(keepOrLetGoSample())}
      />
      <Item
        testID="dev-preview-home-copies"
        title="Preview Copies of Direct Sessions"
        subtitle="Sample sessions from 0.2, one in each state"
        icon={icon('clock')}
        onPress={() => showHomeCopiesPreview(homeCopiesSample())}
      />
      <Item
        testID="dev-preview-supporter-thanks"
        title="Preview Thank-You Pass Flip"
        subtitle={`Supporter No. ${formatSupporterNumber(PREVIEW_SUPPORTER_NUMBER)} and the ring switch`}
        icon={icon('seal-check')}
        onPress={() =>
          Modal.show({
            component: SupporterThanksPreview,
            webPlacement: 'top',
            chrome: {
              kind: 'card',
              header: 'question',
              title: t('planSurface.thanksTitle'),
              phonePresentation: 'sheet',
              scrollHost: 'bounded',
              dimensions: { size: 'md' },
            },
          })
        }
      />
    </ItemGroup>
  );
}
