import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { useBundledPluginBrandPresentation } from '@/components/plugins/shared/installedPluginBrandPresentation';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { editPlanSharedWorkflow, projectPlanSharedWorkflow } from '@/components/sessions/plans/planSharedWorkflow';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import { PlanSavedJobCard } from '@/components/sessions/plans/PlanSavedJobCard';
import { PlanTaskSave } from '@/components/sessions/plans/PlanTaskSave';
import type { PlanCardContent, PlanCardModel, PlanCardState, PlanCardStep, PlanTrackerCopy, PlanTrackerIssue } from '@/components/sessions/plans/planCardModel';

export const PLAN_CARD_SCENES = ['waiting', 'askMe', 'saveUnsure', 'oneText', 'small', 'overtaken', 'notSent', 'started', 'closed', 'attention', 'readOnly', 'who', 'whoGiven', 'whoRefused', 'whoOpen', 'trackerPlan', 'trackerMaking', 'trackerMade', 'trackerRefused', 'trackerRetry', 'trackerUnknown', 'trackerUnsent', 'trackerUnsentOne', 'trackerMany', 'trackerElsewhere', 'trackerWaiting', 'trackerLongGerman', 'tasksMaking', 'tasksMade', 'tasksRefused', 'tasksRetry', 'tasksUnknown', 'tasksWaiting', 'tasksPlain', 'steps', 'stepsMany', 'stepsStarted', 'stepsOneAfter', 'stepsEnds', 'stepsEndsMany', 'stepsEndsDown', 'stepsEndsLong', 'stepsEndsStarted', 'stepsOnceOnly'] as const;
export type PlanCardScene = typeof PLAN_CARD_SCENES[number];

const SALE: PlanCardContent = {
    text: 'One offer, said the same way on the page, in the email and on the pictures.',
    steps: [
        { id: 'offer', title: 'Write down the offer once', detail: '20% off, 14 to 21 March, for everybody', who: { kind: 'lead' } },
        { id: 'page', title: 'Update the sale page', detail: 'A draft with the twelve products', who: { kind: 'agent', name: 'Codex', mark: <AgentIcon agentId="codex" size={16} /> } },
        { id: 'email', title: 'Draft the email', detail: 'To existing customers, not sent', who: { kind: 'atStart' } },
        { id: 'checkout', title: 'Test checkout with the discount', detail: 'Card, PayPal and a gift card', who: { kind: 'lead' } },
    ],
    groups: [],
    watchOut: ['Two of the product photos are small. Those pictures may need larger ones.'],
    checks: [
        { id: 'links', name: 'Links on the page', measure: 'All open' },
        { id: 'orders', name: 'Orders from the sale', measure: 'At least 120' },
        { id: 'words', name: 'The offer reads the same everywhere' },
    ],
};
const ONE_TEXT: PlanCardContent = { steps: [], groups: [], watchOut: [], checks: [], text: '## Fix the discount rounding\n\n1. Reproduce the wrong total with a **3-item cart**\n2. Round once, in `cartTotal.ts`\n3. Run the checkout tests\n\nNo change to stored orders.' };
const SMALL: PlanCardContent = { text: '', steps: SALE.steps.slice(2), groups: [], watchOut: [], checks: [] };
const noop = () => {};
const nobody = async () => {};
const SAM = { kind: 'person', id: 'sam', name: 'Sam' } as const;
const STUDIO = { kind: 'bot', id: 'studio', name: 'Studio Bot' } as const;

/** Steps given to a person and a Bot: as chosen, as they stand afterwards, and where it didn't go through. */
function givenSteps(scene: PlanCardScene): PlanCardContent['steps'] {
    const [offer, page, email, checkout] = SALE.steps as [PlanCardStep, PlanCardStep, PlanCardStep, PlanCardStep];
    const pictures: PlanCardStep = { id: 'pictures', title: 'Make twelve pictures', detail: 'One for each product', who: STUDIO, blockedBy: ['page'] };
    if (scene === 'who') return [offer, page, { ...email, who: SAM }, pictures, checkout];
    const share = { kind: 'refused', reason: 'task_subject_ineligible', grantApplied: false } as const;
    if (scene === 'whoOpen') return [offer, page, { ...email, who: SAM, assignment: { kind: 'given' } },
        { ...pictures, assignment: { kind: 'refused', reason: 'session_input_unauthorized', grantApplied: false }, retryAssignment: nobody },
        { ...checkout, who: STUDIO, assignment: { kind: 'blocked', reason: 'blocker_not_terminal' }, openTask: noop }];
    return scene === 'whoGiven'
        ? [offer, page, { ...email, who: SAM, assignment: { kind: 'given' } }, { ...pictures, assignment: { kind: 'blocked', reason: 'blocker_not_terminal' }, openTask: noop },
            { ...checkout, who: STUDIO, assignment: { kind: 'given' } }]
        : [offer, page, { ...email, who: SAM, assignment: share, retryAssignment: nobody },
            { ...pictures, assignment: { kind: 'refused', reason: 'session_input_unauthorized', grantApplied: false }, retryAssignment: nobody },
            { ...checkout, who: SAM, assignment: { kind: 'uncertain', reason: 'task_write_unconfirmed', grantApplied: true }, retryAssignment: nobody }];
}

const savedToTracker = (scene: PlanCardScene) => scene.startsWith('tracker') && scene !== 'trackerPlan';

function TrackerMark() {
    const brand = useBundledPluginBrandPresentation('happier.linear', 'Linear');
    return brand ? <HappierBrandMark brand={brand} pixelSize={16} externallyLabelled /> : null;
}

/** The job goes to a tracker as well: one issue for it and one for each part. */
function trackerFor(scene: PlanCardScene): PlanTrackerCopy | undefined {
    const copy = { place: 'Linear', mark: <TrackerMark />, job: 'Spring sale', total: 5 };
    const email = ['Draft the email'];
    switch (scene) {
        case 'trackerPlan': case 'trackerMaking': return copy;
        case 'trackerMade': return { ...copy, made: 5 };
        case 'trackerRefused': case 'trackerRetry': return { ...copy, made: 4,
            news: [{ kind: 'refused', titles: email, reason: 'rateLimit', sending: scene === 'trackerRetry', onSend: noop }] };
        case 'trackerUnknown': return { ...copy, made: 4, news: [{ kind: 'unknown', titles: email, onOpenPlace: noop, onSend: noop }] };
        case 'trackerUnsent': return { ...copy, made: 2, news: [{ kind: 'unsent', titles: ['Draft the email', 'Write the help article', 'Make twelve pictures'], onSend: noop }] };
        case 'trackerUnsentOne': return { ...copy, made: 4, news: [{ kind: 'unsent', titles: email, onSend: noop }] };
        case 'trackerMany': return { ...copy, made: 1, news: [{ kind: 'refused', titles: ['Spring sale', 'Make twelve pictures'], reason: 'computer', onSend: noop },
            { kind: 'unknown', titles: ['Draft the email', 'Write the help article'], onOpenPlace: noop, onSend: noop }] };
        case 'trackerElsewhere': return { ...copy, made: 4, news: [{ kind: 'alreadyCopying', titles: email, place: 'Linear (Shop)' }] };
        case 'trackerWaiting': return { ...copy, news: [{ kind: 'waiting' }] };
        case 'trackerLongGerman': return { ...copy, place: 'Linear, Vertrieb und Kundendienst', made: 4, news: [{ kind: 'unknown', titles: ['Die E-Mail an alle Kundinnen und Kunden schreiben'], onOpenPlace: noop, onSend: noop }] };
        default: return undefined;
    }
}

const PARTS = [['page', 'Sale page', 'Laying out the products', 'SHOP-44'], ['pictures', 'Pictures', '3 of 12 pictures done', 'SHOP-45'], ['email', 'Email', 'Writing the text', 'SHOP-47'], ['help', 'Help article', 'Reading your other help articles', 'SHOP-46']] as const;
/** The same job once it has started: its Tasks in the chat, each with its issue. */
function SavedJobSample({ scene }: Readonly<{ scene: PlanCardScene }>) {
    const email: PlanTrackerIssue | undefined = scene === 'tasksRefused' ? { kind: 'missing' } : scene === 'tasksUnknown' ? { kind: 'unknown' } : scene === 'tasksRetry' ? { kind: 'making' } : { kind: 'made', number: 'SHOP-47' };
    const none = scene === 'tasksMaking' ? { kind: 'making' } as const : undefined;
    const before = scene === 'tasksMaking' || scene === 'tasksWaiting';
    const copy = trackerFor(scene.replace('tasks', 'tracker') as PlanCardScene);
    return <PlanSavedJobCard testID="plan-saved-job" job={{ title: 'Spring sale', onOpen: noop,
        ...(copy ? { tracker: { ...copy, news: copy.news?.map(news => news.kind === 'waiting' ? news : { ...news, titles: ['Email'] }) } } : {}),
        issue: before || !copy ? none : { kind: 'made', number: 'SHOP-43' },
        parts: PARTS.map(([taskId, title, line, number]) => ({ taskId, title, line, state: 'working' as const, onOpen: noop,
            issue: before || !copy ? none : taskId === 'email' ? email : { kind: 'made' as const, number } })) }} />;
}

function modelFor(scene: PlanCardScene, edited: PlanCardContent | null, onEdit: (content: PlanCardContent) => void): PlanCardModel {
    const content = edited ?? (scene === 'oneText' ? ONE_TEXT : scene === 'small' ? SMALL : scene.startsWith('who') ? { ...SALE, steps: givenSteps(scene) } : SALE);
    const state: PlanCardState = scene === 'overtaken' ? { kind: 'overtaken', onOpenCurrent: noop }
        : scene === 'notSent' ? { kind: 'notSent', reason: 'Nora’s laptop didn’t answer. Nothing has started.' }
        : scene === 'whoOpen' ? { kind: 'started' }
        : scene === 'started' || scene === 'closed' || scene === 'readOnly' ? { kind: scene } : { kind: 'waiting' };
    const structured = scene !== 'small' && scene !== 'oneText';
    return {
        version: edited || scene === 'overtaken' ? 2 : 1,
        lead: { mark: <AgentIcon agentId="claude" size={16} />, name: 'Claude', ...(structured && !scene.startsWith('who') ? { helpers: 2 } : {}) },
        content,
        tracker: trackerFor(scene),
        options: scene === 'small' ? [] : [
            { id: 'agents', value: structured ? 'Claude and 2 agents' : 'Claude' },
            { id: 'where', value: 'Nora’s laptop', ...(scene === 'attention' ? { attention: 'This computer is off' } : {}), onPress: noop },
            { id: 'approvals', value: scene === 'askMe' ? 'Ask me' : 'Ask me for important things', onPress: noop },
        ],
        state,
        taskSaveNews: scene === 'whoOpen',
        primary: scene === 'askMe' ? 'save' : 'start',
        startHeld: scene === 'saveUnsure',
        onStart: noop,
        ...(structured && scene !== 'saveUnsure' && !savedToTracker(scene) ? { onSave: noop } : {}),
        onEdit: async content => { onEdit(content); return true; },
        onDecline: noop,
    };
}

const sharedStep = (id: string, name: string, agentId: string | null, pieceIds?: readonly string[]): WorkflowBlock => ({
    kind: 'step', id, name, document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' },
    ...(agentId ? { execution: { agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } } } } : {}),
    ...(pieceIds ? { onlyWhen: { kind: 'any', conditions: pieceIds.map(value => ({
        kind: 'compare' as const, operator: 'eq' as const, left: { kind: 'item' as const, field: 'value' as const, path: ['id'] }, right: { kind: 'literal' as const, value },
    })) } } : {}),
});
/** What each of the four parts goes through. */
const sharedSteps = (many: boolean): WorkflowDefinitionV1 => ({
    version: 1, defaults: {}, inputs: [{ name: 'pieces', valueType: 'json', required: false, default: SALE.steps.map(({ id, title }) => ({ id, title })) }],
    blocks: [{
        kind: 'loop', id: 'each', repetition: { kind: 'items', items: { kind: 'input', name: 'pieces' }, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [sharedStep('write', 'Write', 'claude'), sharedStep('pictures', 'Make pictures', 'claude', ['page']), sharedStep('check', 'Check the price', 'codex'), sharedStep('look', 'Second look', 'codex', ['page', 'email']),
            ...(many ? [sharedStep('links', 'Open every link', 'claude'), sharedStep('phone', 'Look at it on a phone', 'claude', ['page', 'email']), sharedStep('words', 'Read it out loud once', 'claude')] : [])],
    }],
});

const decide = (name: string): WorkflowBlock => ({ kind: 'wait', id: 'you', name, document: { text: name, references: [], attachments: [] } });
/** The same with what runs once, before the parts and after them. */
function stepsWithEnds(scene: PlanCardScene): WorkflowDefinitionV1 {
    const shared = sharedSteps(scene === 'stepsMany' || scene === 'stepsEndsDown');
    const read = sharedStep('read', 'Read the brief', 'claude');
    const publish: WorkflowBlock = { kind: 'group', id: 'publish', name: 'Put it online', body: [sharedStep('upload', 'Upload the page', null)] };
    const [each] = shared.blocks;
    if (each?.kind !== 'loop') return shared;
    const short = { ...each, body: each.body.slice(0, 2) };
    switch (scene) {
        case 'stepsOneAfter': return { ...shared, blocks: [each, decide('You decide')] };
        case 'stepsEnds': case 'stepsEndsStarted': return { ...shared, blocks: [read, short, publish, decide('You decide')] };
        case 'stepsEndsMany': case 'stepsEndsDown': return { ...shared, blocks: [read, each, publish, decide('You decide')] };
        case 'stepsEndsLong': return { ...shared, blocks: [sharedStep('read', 'Read every review from the last two sales', 'claude'), short,
            sharedStep('compare', 'Compare all four parts with the brand guidelines', 'codex'), decide('You decide whether the whole sale goes online')] };
        case 'stepsOnceOnly': return { ...shared, blocks: [read, { ...each, body: [] }, publish, decide('You decide')] };
        default: return shared;
    }
}

/** The steps every part goes through, which a press really changes. */
function SharedStepsSample({ scene }: Readonly<{ scene: PlanCardScene }>) {
    const [offered] = React.useState(() => stepsWithEnds(scene));
    const [definition, setDefinition] = React.useState(offered);
    const started = scene === 'stepsStarted' || scene === 'stepsEndsStarted';
    const scope = useActiveServerAccountScope();
    const shared = projectPlanSharedWorkflow(definition, offered);
    return <PlanCard testID={`plan-${scene}`} model={{ ...modelFor(started ? 'started' : 'waiting', null, noop), sharedWorkflow: {
        ...shared, rows: shared.rows.map(row => row.id === 'check' ? { ...row, required: { reason: 'The project’s rules ask for it, so nobody can leave it out.' } } : row),
        ...(scope ? { home: { scope, sessionId: 'plan-card-specimen' } } : {}),
        onOpenAsWorkflow: noop,
        ...(started ? { onUseAgain: noop } : { onEdit: command => setDefinition(current => editPlanSharedWorkflow(current, command)) }),
    } }} />;
}

/** The real plan card at fixed values, one state at a time or all of them. */
export function PlanCardSpecimen(props: Readonly<{ scene: PlanCardScene | null }>) {
    const [edited, setEdited] = React.useState<PlanCardContent | null>(null);
    return (
        <ScrollView contentContainerStyle={styles.page}>
            {(props.scene ? [props.scene] : PLAN_CARD_SCENES).map(scene => (
                scene.startsWith('steps') ? <View key={scene} style={styles.column}><SharedStepsSample scene={scene} /></View> : scene.startsWith('tasks') ? <View key={scene} style={styles.column}><SavedJobSample scene={scene} /></View> : <View key={scene} style={styles.column}><PlanCard model={modelFor(scene, edited, setEdited)} testID={`plan-${scene}`}
                    tasks={scene === 'overtaken' ? <PlanTaskSave state={{ kind: 'saved', count: 4, fromEarlierPlan: true }} count={4} onOpen={noop} />
                        : scene === 'whoOpen' ? <PlanTaskSave state={{ kind: 'saved', count: 5 }} count={5} onOpen={noop} />
                        : scene === 'saveUnsure' ? <PlanTaskSave state={{ kind: 'unsure' }} count={4} onCheck={noop} /> : null}
                    saved={savedToTracker(scene) ? { count: 4, open: <RoundButton size="small" display="secondary" title={t('session.planOutput.openSavedTasks')} onPress={noop} /> } : undefined} /></View>
            ))}
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { alignItems: 'center', gap: theme.space.s24, padding: theme.space.s16, backgroundColor: theme.colors.surface.base },
    column: { width: '100%', maxWidth: 706 },
}));
