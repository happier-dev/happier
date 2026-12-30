import * as React from 'react';
import { type View, type StyleProp, type ViewStyle } from 'react-native';
import { OfferedChoices, type OfferedChoiceStandingMenuInput } from '@happier-dev/plugin-ui/presentation';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { useUnistyles } from 'react-native-unistyles';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { useHomeAccountDisplayName } from '@/components/account/useHomeAccountProfiles';
import { useSessionSelector } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { PermissionComposerPlacement } from '@/components/sessions/composer/sessionPermissionComposer';
import { getSessionPermissionChoiceKind, isRefusingPermissionChoice } from '@/sync/ops/sessionPermissionChoices';
import { PermissionDecisionButton } from './PermissionDecisionButton';
import { renderPermissionFeedbackInput } from './PermissionFeedbackInput';
import { isOfferedPermissionChoiceAvailable, type OfferedPermissionChoice } from './offeredChoiceLayout';

type Props = Readonly<{
  choices: readonly OfferedPermissionChoice[];
  primaryId: string | null;
  /** Every choice is withheld (answered, pending, unconfirmed). */
  disabled: boolean;
  busyChoiceId: string | null;
  feedbackPlacement?: PermissionComposerPlacement['kind'];
  permissionOwnerLabel?: string;
  sessionAddress?: Readonly<{ sessionId: string; serverId: string }>;
  /** `feedback` is present only for a choice that accepts it and only when the person wrote some. */
  onChoose: (choiceId: string, feedback?: string) => void;
  primaryRef?: React.Ref<View>;
  /** What is asked ("Run: git push …"): a phone's sheet of lasting choices names the request it answers. */
  requestLabel?: string | null;
}>;

/** The second line of a list row: what a remembered answer covers, else the producer's own rule, else what the scope means. */
function describeOfferedChoice(choice: OfferedPermissionChoice, ownerRequiredReason: string): string | null {
  if (!isOfferedPermissionChoiceAvailable(choice))
    return ownerRequiredReason;
  if (choice.coverage ?? choice.rulePreview) return choice.coverage ?? choice.rulePreview!;
  if (isRefusingPermissionChoice(choice)) return null;
  if (choice.scope === 'session')
    return t('capabilities.session.toolAsk.untilSessionEnds');
  if (choice.scope === 'localPersistent')
    return t('capabilities.session.toolAsk.savedForLater');
  return null;
}

/** What a lasting grant reaches: a tool, one subcommand, or whatever comes while the Session lasts. */
function standingChoiceIcon(choice: OfferedPermissionChoice | undefined): IconName {
  if (choice?.covers === 'subcommand') return 'terminal';
  return choice?.covers === 'tool' || choice?.scope === 'localPersistent' ? 'wrench' : 'chat';
}

/**
 * The lasting grants folded behind "Always…": an anchored menu on wide layouts and a sheet on a phone, each row the
 * provider's own words and what its scope means. Choosing one answers through the footer's one choice path.
 */
function renderStandingMenu(input: OfferedChoiceStandingMenuInput, requestLabel: string | null | undefined,
  offered: readonly OfferedPermissionChoice[], iconColor: string) {
  const iconOf = (id: string) => standingChoiceIcon(offered.find(choice => choice.id === id));
  const heading = t('capabilities.session.toolAsk.alwaysHeading');
  return <DropdownMenu open onOpenChange={(open) => { if (!open) input.onClose(); }}
    // The menu's ordinary close-and-activate defers a frame; the answer runs in this press.
    closeOnSelect={false} onSelect={input.onChoose}
    items={input.choices.map(choice => ({ id: choice.id, testID: `${input.testID}.${choice.id}`, title: choice.label,
      icon: <Icon name={iconOf(choice.id)} size={ICON_SIZE.sm} color={iconColor} />,
      subtitle: choice.description ?? undefined, disabled: !choice.available, category: heading }))}
    showCategoryTitles
    // Grant labels carry their scope ("…for this folder"); 360 keeps each on one line beside its description.
    variant="slim" placement="top" matchTriggerWidth={false} maxWidthCap={360} popoverAnchorAlign="end" popoverPhonePresentation="sheet"
    popoverAccessibilityLabel={heading} popoverSheetSubtitle={requestLabel ?? undefined} popoverAnchorRef={input.anchorRef} />;
}

function selectSessionOwnerAccountId(session: Session | null): string | null {
  return session?.ownerAccountId ?? session?.owner ?? null;
}

/** Domain adapter: selection, availability and localized scope meaning stay with permissions. */
export const PermissionFooterOfferedChoices = React.memo(function PermissionFooterOfferedChoices(props: Props) {
  const { theme } = useUnistyles();
  const presentationTheme = usePluginUiTheme(theme);
  const ownerSession = !props.permissionOwnerLabel && props.choices.some(choice =>
    choice.availability?.allowed === false && choice.availability.reason === 'owner_required') ? props.sessionAddress : undefined;
  const ownerAccountId = useSessionSelector(ownerSession?.sessionId ?? '', ownerSession?.serverId, selectSessionOwnerAccountId);
  const ownerName = useHomeAccountDisplayName(ownerSession?.serverId, ownerAccountId);
  const ownerRequiredReason = t('capabilities.session.toolAsk.ownerRequired', { owner: props.permissionOwnerLabel ?? ownerName ?? undefined });
  // One decision row: Stop alone on the start edge, the provider's lasting
  // grants behind one "Always…", read from the permission owner's own decision kinds.
  const standing = React.useMemo(() => ({
    label: t('capabilities.session.toolAsk.alwaysMenu'),
    icon: <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />,
    renderMenu: (input: OfferedChoiceStandingMenuInput) => renderStandingMenu(input, props.requestLabel, props.choices, theme.colors.text.secondary),
  }), [props.choices, props.requestLabel, theme.colors.text.secondary]);
  return <OfferedChoices theme={presentationTheme}
    choices={props.choices.map(choice => {
      const kind = getSessionPermissionChoiceKind(choice);
      return {
        id: choice.id, label: choice.label, compactLabel: choice.compactLabel, refusal: isRefusingPermissionChoice(choice),
        available: isOfferedPermissionChoiceAvailable(choice), allowsFeedback: props.feedbackPlacement !== 'mounted' && choice.allowsFeedback,
        description: describeOfferedChoice(choice, ownerRequiredReason),
        // The primary always stays on the row's edge, even when the provider's narrowest offer is a lasting grant.
        placement: kind === 'stop' ? 'start' as const
          : kind === 'approve_for_session' && choice.id !== props.primaryId ? 'standing' as const : undefined,
      };
    })}
    standing={standing}
    primaryId={props.primaryId} disabled={props.disabled} busyChoiceId={props.busyChoiceId}
    unavailableReason={ownerRequiredReason}
    unavailableIcon={<Icon name="info" size={14} color={theme.colors.text.secondary} />}
    feedbackPlaceholder={t('capabilities.session.toolAsk.feedbackPlaceholder')} cancelLabel={t('common.cancel')}
    onChoose={props.onChoose} testID="permission-footer" renderFeedbackInput={renderPermissionFeedbackInput}
    renderButton={({ primary, style, ...button }) => <PermissionDecisionButton {...button}
      ref={primary ? props.primaryRef : undefined} style={style as StyleProp<ViewStyle>}
      accessibilityRole="button" activeOpacity={0.7} />} />;
});
