import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { createInvestigation, readFinding, type InvestigationDelivery, type InvestigationRow, type InvestigationSource } from '@/components/inbox/investigation/investigation';
import { InvestigationReplies } from '@/components/inbox/investigation/InvestigationReplies';
import { InvestigationRequest } from '@/components/inbox/investigation/InvestigationRequest';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { InboxInvestigationHead } from '@/components/inbox/investigation/InboxInvestigationHead';
import { QuestionPicture } from '@/components/tools/renderers/workflow/QuestionPicture';
import { useTranscriptMarkdownTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';

export const INVESTIGATION_SCENES = ['found', 'words', 'none', 'states', 'mixed', 'inbox'] as const;
export type InvestigationScene = (typeof INVESTIGATION_SCENES)[number];

const POTS: Readonly<Record<string, string>> = { Mia: '#e8cf8a', Ole: '#c8b7a4', Frida: '#a9bfc9' };
const pot = (paper: string) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="208" height="156" viewBox="0 0 208 156"><rect width="208" height="156" fill="${paper}"/><path d="M60 70h84v28a28 28 0 0 1-28 28H88a28 28 0 0 1-28-28Z" fill="#fffdf8"/><path d="M144 78l24-14-14 44" fill="none" stroke="#fffdf8" stroke-width="10"/><path d="M76 60h22l4-10 8 10h18" fill="none" stroke="#fffdf8" stroke-width="9"/></svg>`)}`;
const drawPicture = (source: InvestigationSource) => source.picture ? <QuestionPicture role="mark" testID={`picture.${source.name}`}
  picture={{ description: source.picture.description, phase: 'ready', uri: pot(POTS[source.name] ?? '#ccc') }} /> : null;
const letter = (name: string, evidence: string): InvestigationSource => ({ kind: 'question', id: name, name, evidence, picture: { artifactId: name, bodyVersion: 1, description: `What ${name} sent` }, route: '/inbox',
  sessionId: name, requestId: name, facts: {} });
const LETTERS = [letter('Mia', 'Mia’s teapot arrived with a broken lid. What should I say?'), letter('Ole', 'The lid of Ole’s butter dish is in two pieces. What should I say?'),
  letter('Frida', 'Frida’s teapot has a crack in its lid, and it’s a present. What should I say?')];
const MIXED: readonly InvestigationSource[] = [LETTERS[0]!,
  { kind: 'addressed', id: 'a', name: 'Shop orders', evidence: 'Which box did the parcels of 19 March use?', route: '/inbox', sessionId: 'a', requestLocalId: 'a', recipient: 'Shop orders' },
  { kind: 'discussion', id: 'd', name: 'New boxes', evidence: 'Are the new boxes high enough for the teapot?', route: '/inbox', discussionId: 'd', messageId: 'm', postLocalId: 'p' },
  { kind: 'notice', id: 'n', name: 'Label printer', evidence: 'The printer stopped after 11 labels.', route: '/inbox', noticeId: 'n' }];
const TEXTS = ['Hello Mia,\nWe’re sorry about your lid. Our new box was too low for it, and that was our mistake. A new teapot leaves today. You can keep the old one.\nNora and Sam',
  'Hello Ole,\nWe’re sorry about the lid. Our new box was too low, and that was our mistake. A new lid leaves today. The dish itself is fine to use.\nNora and Sam',
  'Hello Frida,\nWe’re sorry, and it was a present too. Our new box was too low. A new teapot leaves today by express, so that it’s there by Saturday.\nNora and Sam'];
const CAUSE = 'Yes. All three left with the same delivery, on Thursday 19 March. That was the first day with the new boxes, and they’re 2 cm lower than the old ones. A lid touches the top.';
const finding = (cause: string | null) => ['investigation-finding', JSON.stringify({ cause, proposals: TEXTS.map((text, index) => ({ position: index + 1, text })) }), 'end-investigation-finding'].join('\n');
const SENT_AT = new Date(2026, 11, 30, 10, 42).getTime();
const STATES: readonly Partial<InvestigationRow>[] = [{ status: 'sending' }, { status: 'sent', at: SENT_AT }, { status: 'alreadyAnswered', at: SENT_AT - 660_000, answer: 'Keep the dish. A new lid is on its way.', edited: true, unsent: true }, { status: 'alreadyAnswered', at: SENT_AT, answer: 'Keep the dish. A new lid is on its way.' },
  { status: 'alreadyAnswered', at: SENT_AT, answer: 'Keep the dish. A new lid is on its way.', edited: true },
  { status: 'waiting' }, { status: 'unconfirmed' }, { status: 'checking' }, { status: 'refused', cause: 'incomplete_question_answer' }, { status: 'gone', cause: 'withdrawn' }, { status: 'noDraft', draft: null }];

/** Dev-only: what several things have in common and a reply for each, over the real review; Ole was answered elsewhere. */
export function InvestigationSpecimen({ scene }: Readonly<{ scene: InvestigationScene }>) {
  const textStyle = useTranscriptMarkdownTextStyle();
  const sources = scene === 'mixed' ? MIXED : scene === 'words' ? LETTERS.map(({ picture: _picture, ...source }) => source) : LETTERS;
  const [review] = React.useState(() => {
    const created = createInvestigation(sources, (source) => new Promise<InvestigationDelivery>(resolve => { setTimeout(() => resolve({
      status: source.name === 'Ole' ? 'alreadyAnswered' : 'sent' }), 900); }));
    created.applyFinding(finding(scene === 'none' ? null : CAUSE));
    return created;
  });
  const live = React.useSyncExternalStore(review.subscribe, review.read, review.read);
  const rows = scene === 'states' ? STATES.map((state, index): InvestigationRow => ({ ...live.rows[index % 3]!, position: index + 1,
    source: { ...live.rows[index % 3]!.source, id: String(index) }, ...state })) : live.rows;
  const cause = readFinding(finding(live.cause ?? null), 3)?.cause;
  if (scene === 'inbox') return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} testID="dev-investigation">
      <View testID="investigation.replies" style={styles.column}>
        {(['looks', 'ready', 'finished'] as const).map(state => <InboxInvestigationHead key={state} sessionId="x" serverId="" state={state} count={3}
          reason="The same delivery" rows={live.rows.map((row, index): InvestigationRow => state === 'finished' ? { ...row, status: (['sent', 'alreadyAnswered', 'takenOut'] as const)[index]!, unsent: true } : row)}
          onStop={() => {}} onOpen={() => {}} />)}
        {(['looks', 'finished'] as const).map(state => <InboxInvestigationHead key={`one-${state}`} sessionId="x" serverId="" state={state} count={1} alone
          reason="The card form was broken" rows={[{ position: 1, source: MIXED[3]!, proposal: null, draft: null, edited: false, status: 'notice' }]} onStop={() => {}} onOpen={() => {}} />)}
      </View>
    </ScrollView>
  );
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} testID="dev-investigation">
      <View style={styles.column}>
        <InvestigationRequest sources={sources} picture={drawPicture} />
        <MarkdownView markdown={cause ?? 'I found nothing that these have in common.'} profile="transcript" textStyle={textStyle} />
        <InvestigationReplies rows={rows} audiences={new Map([[3, 'Visible to Sam and Mia']])} onSendAll={(positions) => { void review.send([...positions]); }}
          actions={{ open: () => {}, picture: drawPicture, edit: review.edit, takeOut: review.takeOut, putBack: review.putBack, send: (position) => { void review.send([position]); },
            retry: (position) => { void review.retry(position); }, checkAgain: () => {} }} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, backgroundColor: theme.colors.surface.base },
  content: { padding: theme.space.s16, alignItems: 'center' },
  column: { width: '100%', maxWidth: 724, gap: theme.space.s16 },
}));
