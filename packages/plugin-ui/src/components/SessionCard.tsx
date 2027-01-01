import { useCallback, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import {
  useSessionState,
  type SessionStateReadV1,
} from '../hostApi/sessionState.public.js';
import {
  HAPPIER_WORK_STATUS_SEMANTIC_TONE,
  type HappierWorkStatusTone,
} from '../presentation/work/workStatus.js';
import { HappierStatusDot } from '../presentation/status/StatusDot.js';
import { Button } from './Button.js';
import { BrandMark } from './Image.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { Row } from './Layout.js';
import { Status } from './Status.js';
import { Text } from './Text.js';
import { WidgetFrame } from './WidgetFrame.js';

/** The state sentence a card shows: the host's own Work word by default, or the caller's sentence for it. */
export type SessionCardStatus = Readonly<{
  label: string;
  tone: HappierWorkStatusTone;
  /** The agent is working now: the status pulses (reduced motion keeps it still). */
  live?: boolean;
  /** The work is done and waits for a look: a check stands in place of the dot. */
  done?: boolean;
}>;

export type SessionCardProps = Readonly<{
  /** A Session in the mounting surface's Account. */
  sessionId: string;
  /**
   * A read of this Session the surface already follows (`useSessionState`), so a page that also shows the
   * Session elsewhere keeps one watch. Omitted, the card reads the Session itself.
   */
  read?: SessionStateReadV1;
  /**
   * What tells this Session apart when its neighbours carry the same name (which agent, when it worked). It leads
   * the card and names its Open; the Session's own name stays beneath.
   */
  lead?: string;
  /** Your sentence for the Session's state. Omitted, the host's own word; `null` shows no status. */
  status?: SessionCardStatus | null;
  /** Opens the Session: the card's own button. A Session that is gone, or not shared with this Account, offers none. */
  onOpen: () => void;
  openBusy?: boolean;
  openDisabled?: boolean;
  /** A press on the card itself (show this Session in place); without it only the button is pressable. */
  onPress?: () => void;
  /** A quiet line about this card under its identity: why it could not open, that another is opening. */
  notice?: ReactNode;
  /** What the agent did for your entry (findings, a note), under the card's identity. */
  children?: ReactNode;
  testID?: string;
}>;

/** Names a Session from its read and the title that read carried (`useSessionReadTitle`). */
export type SessionReadTitle = (
  read: Readonly<{ status: SessionStateReadV1<unknown>['status'] }>,
  title: string | null | undefined,
) => string;

/**
 * A Session's name as Happier says it, before and after it is read: its title, else "Untitled session"; a read
 * still in flight, a Session that is gone and one this Account cannot read each say so instead of inventing a
 * name or showing its id. Pass the title from your own read (`useSessionState`/`useSessionStates` with a title
 * selector), so a list names every row with the one function this hook returns.
 *
 * ```tsx
 * const nameSession = useSessionReadTitle();
 * const name = nameSession(read, read.state?.title);
 * ```
 */
export function useSessionReadTitle(): SessionReadTitle {
  const translate = usePluginTranslation();
  return useCallback<SessionReadTitle>((read, title) => {
    if (read.status === 'ready') {
      return title?.trim() || translate('happier.plugin-ui.sessionCard.untitled', 'Untitled session');
    }
    if (read.status === 'loading') return translate('happier.plugin-ui.sessionCard.reading', 'Loading…');
    if (read.status === 'missing') return translate('happier.plugin-ui.sessionCard.missing', 'Session not found');
    return translate('happier.plugin-ui.sessionCard.unavailable', 'Session unavailable');
  }, [translate]);
}

/** Where a Session works, as a reader names it: its worktree, else its project. */
function readSessionWhere(read: SessionStateReadV1): string | undefined {
  return (
    read.state?.workspace?.worktreeName ?? read.state?.workspace?.projectName
  );
}

/**
 * A Session working on something your plugin shows: the agent's mark, the Session's name, where it works, its
 * state beneath the name, and the button that opens it. Draw it wherever an entry, task or record names the agent working on it
 * (a detail, the end of an activity timeline, a widget) so every surface shows that Session the same way.
 *
 * The title is the host's: a Session that has not been read yet is not "untitled", and one this Account cannot
 * reach says so instead of inventing a name.
 *
 * ```tsx
 * <SessionCard sessionId={linked.sessionId} onOpen={() => openSession(linked.sessionId)} />
 * ```
 */
export function SessionCard(props: SessionCardProps): ReactElement {
  const translate = usePluginTranslation();
  const theme = usePluginTheme();
  const nameSession = useSessionReadTitle();
  const own = useSessionState(
    props.read === undefined ? props.sessionId : null,
  );
  const read = props.read ?? own;
  const state = read.state;
  const name = nameSession(read, state?.title);
  const title = props.lead ?? name;
  const place = readSessionWhere(read);
  const where = props.lead === undefined || place === name
    ? place ?? (props.lead === undefined ? undefined : name)
    : [name, place].filter(Boolean).join(' · ');
  const status: SessionCardStatus | null =
    props.status !== undefined
      ? props.status
      : state === null
        ? null
        : {
            label: state.workStatus.word,
            tone: state.workStatus.tone,
            live: state.workStatus.bucket === 'working',
          };
  const brand = state?.agent?.brand;
  const openLabel = `${translate('happier.plugin-ui.action.open', 'Open')} ${title}`;
  // The Home answers a Session that is gone and one not shared with this Account alike, and neither can be opened.
  const missing = read.status === 'missing';
  const notice = missing
    ? <Text variant="meta" tone="secondary" value={translate('happier.plugin-ui.sessionCard.missingReason', 'It may have been deleted, or it isn’t shared with you.')} />
    : props.notice;
  return (
    <WidgetFrame
      frameStyle="card"
      placement="companion"
      anatomy="row"
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      {...(brand === undefined
        ? {}
        : {
            mark: (
              <BrandMark
                pluginId={brand.pluginId}
                size="small"
                externallyLabelled
              />
            ),
          })}
      title={title}
      accessibilityLabel={title}
      {...(props.onPress === undefined || missing ? {} : { onOpen: props.onPress })}
      {...(notice === undefined || notice === null ? {} : { facts: notice })}
      {...(status === null
        ? where === undefined ? {} : { source: where }
        : {
            // The state stands beneath the name (lab story, "Claude's work"). It is words, so a press goes to the card.
            source: (
              <View pointerEvents="none">
                <Row gap="xsmall" align="center">
                  {/* On a narrow card the place gives way first; the state keeps its words whole. */}
                  <View style={{ flexShrink: 0, maxWidth: '100%' }}>
                    <Status
                      tone={HAPPIER_WORK_STATUS_SEMANTIC_TONE[status.tone]}
                      label={status.label}
                      pulsing={status.live === true}
                      {...(status.done === true ? { indicator: false, leading: <HappierStatusDot glyph="check" color={theme.colors.success} size={16} /> } : {})}
                    />
                  </View>
                  {where === undefined ? null : (
                    <View style={{ flexShrink: 1, minWidth: 0 }}>
                      <Text variant="micro" tone="secondary" value={`· ${where}`} numberOfLines={1} />
                    </View>
                  )}
                </Row>
              </View>
            ),
          })}
      {...(missing ? {} : { accessory: (
        <Button
          title={translate('happier.plugin-ui.sessionCard.open', 'Open session')}
          variant="secondary"
          size="small"
          accessibilityLabel={openLabel}
          busy={props.openBusy === true}
          disabled={props.openDisabled === true}
          onPress={props.onOpen}
        />
      ) })}
    >
      {props.children}
    </WidgetFrame>
  );
}
