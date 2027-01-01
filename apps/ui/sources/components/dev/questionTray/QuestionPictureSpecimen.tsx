import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import type { Question, QuestionArtifactReference } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { QuestionFields, QuestionNoteField } from '@/components/tools/renderers/workflow/QuestionFields';
import { QuestionProjectKeyChoice, QuestionProjectKeyControls } from '@/components/tools/renderers/workflow/QuestionProjectKeyRow';
import { QuestionHeldProposal, QuestionPageCard } from '@/components/tools/renderers/workflow/QuestionPageCard';
import { QuestionPicture } from '@/components/tools/renderers/workflow/QuestionPicture';
import type { QuestionFormState } from '@/components/tools/renderers/workflow/useQuestionForm';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { t } from '@/text';

export const QUESTION_PICTURE_SCENES = ['pictures', 'picturesProminent', 'picturesListed', 'picturesMixed', 'picturesLoading', 'picturesUnavailable', 'subject', 'subjectUnavailable', 'page', 'pageHeld', 'pageUnavailable', 'key', 'keyReplaces', 'keyUndeclared', 'keyApproval', 'keyNotGiven', 'keyColleague'] as const;
export type QuestionPictureScene = (typeof QUESTION_PICTURE_SCENES)[number];

const svg = (body: string, width = 640, height = 400) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, sans-serif">${body}</svg>`)}`;
const priceList = (rows: readonly (readonly [string, string, boolean?])[]) => svg(
  `<rect width="640" height="400" fill="#fbf7ef"/><text x="40" y="58" font-size="30" font-weight="600" fill="#33291f">Little Kiln</text>${rows.map(([name, price, marked], index) =>
    `${marked ? `<rect x="24" y="${84 + index * 72}" width="592" height="60" rx="10" fill="#f3d9a4"/>` : ''}<text x="40" y="${124 + index * 72}" font-size="28" fill="#33291f">${name}</text><text x="600" y="${124 + index * 72}" font-size="28" text-anchor="end" fill="#33291f">${price}</text>`).join('')}`);
const PICTURES: Readonly<Record<string, string>> = {
  rounded: priceList([['Breakfast mug', '€19'], ['Soup bowl', '€23', true], ['Tall vase', '€39'], ['Teapot', '€54']]),
  exact: priceList([['Breakfast mug', '€19.20'], ['Soup bowl', '€22.40', true], ['Tall vase', '€39.20'], ['Teapot', '€54.40']]),
};
const PARCEL = svg('<rect width="640" height="480" fill="#a9bfc9"/><rect x="160" y="133" width="320" height="254" rx="20" fill="#c99a68"/><rect x="293" y="133" width="54" height="254" fill="#e2c092"/><rect x="193" y="253" width="80" height="87" rx="8" fill="#fffdf8"/><text x="233" y="312" font-size="42" text-anchor="middle" fill="#33291f">NO</text>', 640, 480);
const COVER = svg('<rect width="300" height="400" fill="#e8b287"/><text x="30" y="60" font-size="34" font-weight="600">Little Kiln</text><circle cx="150" cy="260" r="60" fill="#fffdf8"/>', 300, 400);
const PAGE = svg('<rect width="640" height="400" fill="#fbf7ef"/><rect x="130" y="30" width="220" height="220" rx="16" fill="#e8b287"/><rect x="362" y="30" width="104" height="104" rx="12" fill="#b9c6a4"/><rect x="362" y="146" width="104" height="104" rx="12" fill="#db8c78"/><rect x="130" y="262" width="104" height="104" rx="12" fill="#a9bfcc"/><rect x="246" y="262" width="104" height="104" rx="12" fill="#e8cd8a"/><rect x="362" y="262" width="104" height="104" rx="12" fill="#9db596"/>');
const ORDER = 'Tall vase, breakfast mug, soup bowl, dinner plate, teapot and planter.';

const PRICES: Question = {
  canonical: true, answerKey: 'prices', question: 'Should sale prices be rounded?', multiSelect: false, required: true, selection: 'single',
  options: [
    { answerValue: 'rounded', label: 'Round to whole euros', description: 'The soup bowl costs 60 cents more.', picture: { artifactId: 'rounded', bodyVersion: 1, description: 'The price list with whole euros; the soup bowl is €23.' } },
    { answerValue: 'exact', label: 'Keep the exact 20% off', description: 'Every price ends in cents.', picture: { artifactId: 'exact', bodyVersion: 1, description: 'The price list with cents; the soup bowl is €22.40.' } },
  ],
};
const NORWAY: Question = {
  canonical: true, answerKey: 'norway', question: 'Do we send parcels to Norway now?', description: 'A parcel to Oslo costs us €21 to send.', multiSelect: false, required: true, selection: 'single',
  options: [
    { answerValue: 'yes', label: 'Yes, for €24', description: 'The price stands at checkout from today.' },
    { answerValue: 'no', label: 'Not yet', description: 'Norway stays off the list.' },
  ],
  picture: { artifactId: 'parcel', bodyVersion: 1, description: 'A parcel with a label to Norway' },
};
const START_PAGE: Question = {
  canonical: true, answerKey: 'order', question: 'In which order should these six pictures stand on the start page?', description: 'The first one is the big one.',
  options: [], multiSelect: false, required: true, selection: 'text', allowNote: true,
  freeform: { inputMode: 'multiLine', whitespace: 'trim', allowEmpty: false },
  page: { artifactId: 'order', bodyVersion: 1, description: 'Six pictures of the start page to put in order' },
};
const SHOP_KEY: Question = {
  canonical: true, answerKey: 'key', question: 'Can I have the key for the shop’s list of products?', multiSelect: false, required: true, selection: 'single',
  options: [
    { answerValue: 'give', label: 'The key for the shop’s list of products', description: '“Show the basket” reads prices with it.' },
    { answerValue: 'without', label: 'Go on without prices', description: 'The basket shows no sums until then.' },
  ],
};
const NO_FORM: QuestionFormState = { selections: new Map(), freeformAnswers: new Map(), notes: new Map(), busy: false, outcome: null };
const noop = () => {};

/** Dev-only: a question with a picture beside each choice, and one with a small page, drawn by the real fields. */
export function QuestionPictureSpecimen(props: Readonly<{ scene: QuestionPictureScene }>) {
  const { scene } = props;
  const paged = scene.startsWith('page');
  const [form, setForm] = React.useState<QuestionFormState>(() => paged
    ? { ...NO_FORM, freeformAnswers: new Map([[0, scene === 'pageHeld' ? 'Tall vase first, the rest as it was.' : scene === 'page' ? ORDER : '']]) }
    : scene.startsWith('key') ? NO_FORM : { ...NO_FORM, selections: new Map([[0, new Set([0])]]) });
  const [key, setKey] = React.useState('');
  const keyed = scene.startsWith('key');
  const again = scene === 'keyNotGiven';
  const project = 'Little Kiln';
  const keyRow = keyed ? { choiceIndex: 0, row: scene === 'keyColleague'
    ? <QuestionProjectKeyChoice choice={SHOP_KEY.options[0]!} choiceIndex={0} note={t('tools.askUserQuestion.projectKey.ownerAdds')} />
    : <QuestionProjectKeyChoice choice={SHOP_KEY.options[0]!} choiceIndex={0} note={t('tools.askUserQuestion.projectKey.use', { project })}
        caution={scene === 'keyUndeclared' ? t('tools.askUserQuestion.projectKey.undeclared', { project, name: 'SHOP_API_KEY' })
          : scene === 'keyReplaces' ? t('tools.askUserQuestion.projectKey.replaces', { project, name: 'SHOP_API_KEY' }) : null}
        waiting={scene === 'keyApproval' ? <ActionApprovalPendingNotice presentation="line" message={t('approvals.waitingForYou')} onOpenApproval={noop} /> : null}
        failure={again ? t('tools.askUserQuestion.projectKey.notGiven', { project }) : null}>
        <QuestionProjectKeyControls label={SHOP_KEY.options[0]!.label} value={key} onChangeText={setKey} again={again} busy={false} editable={scene !== 'keyApproval'}
          ready={again || (scene !== 'keyApproval' && key.trim() !== '')} onKeep={noop} />
      </QuestionProjectKeyChoice> } : null;
  const picturePhase = scene === 'picturesLoading' ? 'loading' : scene === 'picturesUnavailable' || scene === 'subjectUnavailable' ? 'unavailable' : 'ready';
  const drawPicture = (picture: QuestionArtifactReference, role: 'choice' | 'subject', testID: string) => (
    <QuestionPicture role={role} testID={testID} picture={{ description: picture.description, phase: picturePhase,
      uri: picturePhase === 'ready' ? picture.artifactId === 'parcel' ? PARCEL : scene === 'picturesMixed' && picture.artifactId === 'exact' ? COVER : PICTURES[picture.artifactId] ?? null : null }} />
  );
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} testID="dev-question-picture">
      <View style={styles.column}>
        <QuestionFields
          questions={paged ? [START_PAGE] : keyed ? [SHOP_KEY] : scene.startsWith('subject') ? [NORWAY] : [PRICES]}
          form={form}
          ownRow={keyRow}
          canInteract
          prominent={scene === 'picturesProminent'}
          listed={scene === 'picturesListed'}
          onChange={setForm}
          noteInFoot={paged}
          renderPicture={drawPicture}
          renderPage={(question) => (
            <QuestionPageCard agentName="Claude" description={question.page?.description ?? ''} phase={scene === 'pageUnavailable' ? 'unavailable' : 'ready'} height={330} onReset={noop}>
              <SafeExpoImage source={{ uri: PAGE }} contentFit="contain" style={styles.guest} />
            </QuestionPageCard>
          )}
          renderHeldProposal={() => scene === 'pageHeld' ? <QuestionHeldProposal answer={ORDER} onTake={noop} /> : null}
        />
        {paged ? <QuestionNoteField form={form} questionIndex={0} canInteract onChange={setForm} onPersonEdit={noop} /> : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, backgroundColor: theme.colors.background.canvas },
  content: { padding: theme.space.s16 },
  guest: { width: '100%', height: '100%', backgroundColor: '#fbf7ef' },
  column: { width: '100%', maxWidth: PAGE_LIST_METRICS.columnMaxWidthPx.reading, alignSelf: 'center', gap: theme.space.s16 },
}));
