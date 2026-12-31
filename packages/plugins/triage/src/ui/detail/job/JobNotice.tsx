import * as React from 'react';
import { Button, HappierStatusDot, Icon, IconButton, Row, Stack, Surface, Text, usePluginHostApi, usePluginTheme, usePresentationNoticeRetirement, type PluginTranslate } from '@happier-dev/plugin-ui';
import { isHomeUnreachable, taskWriteNoticeMessage, type TaskWritePresentationResult } from '../../taskWriteMessage.js';
import { TaskWriteFailureDetails } from '../TaskWriteNotice.js';

import type { TriageJobYes } from './jobYes.js';

export const TRIAGE_JOB_NOTICE_TEST_ID_V1 = 'triage-job-notice';

type Stopped = Exclude<TaskWritePresentationResult, { kind: 'applied' }>;
/** What a change of the job did, or what did not happen and why, with the one press that answers it. */
export type TriageJobNotice = Readonly<{ title: string; detail?: string; /** Stands until it is closed. */ persistent?: true; /** A person's yes has landed. */ accepted?: true; yes?: TriageJobYes; stopped?: Stopped; press?: Readonly<{ kind: 'undo' | 'again'; run: () => void }> }>;

type Seat = (notice: React.ReactNode) => void;
const SeatContext = React.createContext<Seat | null>(null);

/** Holds the page's one card just above its foot, over the story and never over the foot's own buttons. */
export function TriageJobNoticeSeat(props: Readonly<{ children: React.ReactNode; foot: React.ReactNode }>): React.ReactElement {
  const [notice, setNotice] = React.useState<React.ReactNode>(null);
  return <SeatContext.Provider value={setNotice}>
    {props.children}
    <TriageJobNoticePlacement notice={notice} {...(props.foot === null ? {} : { over: 'foot' as const })} />
    {props.foot}
  </SeatContext.Provider>;
}

export function TriageJobNoticePlacement({ notice, over }: Readonly<{ notice: React.ReactNode; over?: 'foot' | 'list' }>): React.ReactElement | null {
  return notice == null ? null : <Stack style={SEAT_STYLE}><Stack align="center" style={over === 'foot' ? CARD_OVER_FOOT_STYLE : over === 'list' ? CARD_OVER_LIST_STYLE : CARD_PLACE_STYLE}><Stack style={CARD_STYLE}>{notice}</Stack></Stack></Stack>;
}

/** Puts the notice in the page's seat; a page without one shows nothing. */
export function useTriageJobNoticeSeat(notice: React.ReactNode): void {
  const seat = React.useContext(SeatContext);
  React.useLayoutEffect(() => { seat?.(notice); }, [notice, seat]);
  React.useLayoutEffect(() => () => seat?.(null), [seat]);
}

export function TriageJobNoticeCard(props: Readonly<{ text: PluginTranslate; notice: TriageJobNotice; busy: boolean; onClose: () => void }>): React.ReactElement {
  const { text, notice } = props;
  const { stopped, press } = notice;
  const theme = usePluginTheme();
  const engagement = usePresentationNoticeRetirement(notice,
    stopped !== undefined || notice.persistent ? null : press?.kind === 'undo' ? 'undo' : 'plain', props.onClose);
  const reason = useStoppedReason(text, stopped);
  const detail = stopped === undefined ? notice.detail : reason;
  return <Surface onNoticeInteraction={engagement} announce={stopped === undefined ? 'status' : 'alert'} materialRole="floating" floatingRole="panel" padding="small" testID={TRIAGE_JOB_NOTICE_TEST_ID_V1}>
    <Row gap="medium" align="center">
      {notice.accepted === undefined ? null : <HappierStatusDot glyph="check" color={theme.colors.success} size={16} />}
      <Stack grow gap="none" style={WORDS_STYLE}>
        <Text variant="label" emphasis="semiBold" value={notice.title} />
        {detail === undefined ? null : <Text variant="meta" tone="secondary" value={detail} />}
        {/* A refusal's sentence is all there is to it; its code would only repeat it. */}
        {stopped === undefined || stopped.kind === 'refused' || isHomeUnreachable(stopped) ? null : <TaskWriteFailureDetails result={stopped} showReason={false} />}
      </Stack>
      <Row gap="xsmall" align="center">
        {press === undefined ? null : <Button size="small" variant="secondary" busy={props.busy} disabled={props.busy} onPress={press.run}
          title={press.kind === 'undo' ? text('plugins.triage.tasks.job.undo', 'Undo') : text('plugins.triage.tasks.job.tryAgain', 'Try again')} />}
        <IconButton icon={<Icon name="close" tone="secondary" size="small" />} accessibilityLabel={text('plugins.triage.tasks.job.close', 'Close')} onPress={props.onClose} />
      </Row>
    </Row>
  </Surface>;
}

/** The host's own words for the reason; until they arrive, the sentence this page has. */
function useStoppedReason(text: PluginTranslate, stopped: Stopped | undefined): string | undefined {
  const host = usePluginHostApi();
  const [read, setRead] = React.useState<Readonly<{ of: Stopped; reason: string }> | null>(null);
  React.useEffect(() => {
    if (stopped === undefined) return;
    let active = true;
    void taskWriteNoticeMessage(host, text, stopped, { sourceName: 'Happier', operation: 'edit' }).then(reason => { if (active) setRead({ of: stopped, reason }); });
    return () => { active = false; };
  }, [host, stopped, text]);
  return read !== null && read.of === stopped ? read.reason : undefined;
}

/** The seat takes no room of its own: the card stands over the end of the story. */
const SEAT_STYLE = Object.freeze({ height: 0, zIndex: 2 });
/** Past the page's own margins, so the card keeps 12 from the screen's edges on a phone. */
const CARD_PLACE_STYLE = Object.freeze({ position: 'absolute' as const, left: -8, right: -8, bottom: 12 });
/** Over a foot the card stands clear of the foot's line. */
const CARD_OVER_FOOT_STYLE = Object.freeze({ ...CARD_PLACE_STYLE, bottom: 17 });
/** The list has 8 of margin and cuts what passes it. */
const CARD_OVER_LIST_STYLE = Object.freeze({ ...CARD_PLACE_STYLE, left: 4, right: 4 });
/** The width of a phone, and no wider beside a list: one compact card in the middle. */
const CARD_STYLE = Object.freeze({ width: '100%' as const, maxWidth: 420 });
const WORDS_STYLE = Object.freeze({ minWidth: 0 });
