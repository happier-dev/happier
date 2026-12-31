import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import type { BotTemplateTryModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { presentExecutionRunFailureSummary } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { UserMessageBubble, userMessageBubbleAlignerStyle } from '@/components/sessions/transcript/UserMessageBubble';
import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { SheetHeadBand } from '@/modal/components/card/SheetHeadBand';
import { t } from '@/text';

import { BotTemplateFace } from './BotTemplateFace';
import { ExampleSourceMark } from './BotTemplatePictures';

/** The example's face: the Bot beside what it answers. */
const EXAMPLE_FACE_PX = 34;

type Example = NonNullable<BotTemplateContentV1['workedExample']>;

/** The quiet well a template's conversation stands on (lab agents-at-work story 5). */
function BotTemplateExampleWell(props: Readonly<{ children: React.ReactNode }>) {
    return <View testID="bot-template-example" style={styles.well}>
        <View style={styles.texture}><SheetHeadBand /></View>
        {props.children}
    </View>;
}

/** A request, under the words that say whose it is. */
function BotTemplateExampleRequest(props: Readonly<{ caption: string; request: string; requestLabel: string; hidden?: boolean }>) {
    return <>
        <Text variant="meta" style={styles.caption}>{props.caption}</Text>
        <View style={userMessageBubbleAlignerStyle}>
            <UserMessageBubble testID={props.hidden ? undefined : 'bot-template-example-request'}>
                <View role="group" aria-label={props.requestLabel}><MarkdownView markdown={props.request} selectable /></View>
            </UserMessageBubble>
        </View>
    </>;
}

/**
 * The template at work: its own examples, one at a time, and a question of the person's own, answered once. Nothing
 * runs until it is asked.
 */
export function BotTemplateExample({ content, tryIt, note, ownWords }: Readonly<{
    content: Pick<BotTemplateContentV1, 'identity' | 'pet' | 'workedExample' | 'moreExamples'>; tryIt?: BotTemplateTryModel;
    /** Beside the heading while an example stands there. */
    note?: string;
    /** A Bot described in the person's own words has no example yet: those words stand there until it is asked something. */
    ownWords?: string }>) {
    const { workedExample, moreExamples, identity, pet } = content;
    const examples: readonly Example[] = [...(workedExample ? [workedExample] : []), ...(moreExamples?.items ?? [])];
    // Until the person picks one, the first example shows, or the question they left without an answer.
    const [picked, setShown] = React.useState<number | 'tried' | null>(null);
    const [question, setQuestion] = React.useState('');
    if (examples.length === 0 && !tryIt && !ownWords) return null;

    const shown = picked ?? (tryIt?.state.kind === 'interrupted' ? 'tried' : 0);
    const tried = tryIt && shown === 'tried' && tryIt.state.kind !== 'idle' ? tryIt.state : undefined;
    const index = shown === 'tried' ? 0 : shown;
    const asking = tryIt?.state.kind === 'asking';
    const typed = question.trim();
    const ask = () => {
        if (!tryIt || !typed || asking) return;
        tryIt.ask(typed);
        setShown('tried');
        setQuestion('');
    };
    const face = (working: boolean) => <BotTemplateFace identity={identity} pet={pet} size={EXAMPLE_FACE_PX} working={working} />;
    const another = examples.length > 1 || (tried && (examples.length > 0 || Boolean(ownWords)));
    return <ItemGroup surface="none"
        title={t(tried?.kind === 'answered' ? 'botTemplates.triedJustNow' : 'botTemplateRecipient.workedExample')}
        titleAccessory={tried?.kind === 'answered' && tryIt
            ? <Text variant="meta" style={styles.quiet}>{t('botTemplates.triedWith', { agent: tryIt.agentName })}</Text>
            : note ? <Text variant="meta" style={styles.quiet}>{note}</Text> : undefined}>
        <View style={styles.section}>
            <BotTemplateExampleWell>
                {/* Every example takes its place, so the next one, or an answer, moves nothing below it. */}
                <View style={styles.stack}>
                    {ownWords ? <View style={[styles.exchange, tried ? styles.waiting : null]} pointerEvents={tried ? 'none' : 'auto'} aria-hidden={Boolean(tried)}
                        accessibilityElementsHidden={Boolean(tried)} importantForAccessibility={tried ? 'no-hide-descendants' : 'auto'}>
                        <BotTemplateExampleRequest caption={t('botTemplates.whatYouWrote')} request={ownWords} requestLabel={t('botTemplates.whatYouWrote')} hidden={Boolean(tried)} />
                    </View> : null}
                    {examples.map((example, at) => {
                        const current = !tried && at === index;
                        return <View key={at} style={[styles.exchange, current ? null : styles.waiting]}
                            pointerEvents={current ? 'auto' : 'none'} aria-hidden={!current}
                            accessibilityElementsHidden={!current} importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}>
                            <BotTemplateExampleRequest caption={moreExamples?.caption ?? t('botTemplates.forExample')} request={example.request} requestLabel={t('botTemplateRecipient.exampleRequest')} hidden={!current} />
                            <Reply face={face(false)} label={t('botTemplateRecipient.exampleReply')} testID={current ? 'bot-template-example-reply' : undefined}>
                                <ReplyCard>
                                    <MarkdownView markdown={example.reply} selectable />
                                    {example.sources?.length ? <View style={styles.sources}>
                                        {example.sources.map(source => <View key={`${source.kind}:${source.name}`} style={styles.source}>
                                            <ExampleSourceMark kind={source.kind} size={ICON_SIZE.sm} />
                                            <Text variant="meta" style={styles.sourceName}>{source.name}</Text>
                                        </View>)}
                                    </View> : null}
                                </ReplyCard>
                            </Reply>
                        </View>;
                    })}
                    {tryIt && tried ? <View testID="bot-template-try-exchange" style={styles.exchange}>
                        <BotTemplateExampleRequest caption={t('botTemplates.youAsked')} request={tried.question} requestLabel={t('botTemplates.youAsked')} />
                        <Reply face={face(tried.kind === 'asking')}>
                            {tried.kind === 'asking' ? <ReplyCard><ThinkingDots /></ReplyCard>
                                : tried.kind === 'answered' ? <ReplyCard><MarkdownView markdown={tried.answer} selectable /></ReplyCard>
                                    // Happier says why there is no answer; the Bot said nothing.
                                    : <View style={styles.failed}>
                                        <Text variant="body" style={styles.quiet}>{tried.kind === 'interrupted'
                                            ? t(tried.reason === 'app_closed' ? 'botTemplates.tryAppClosed' : 'botTemplates.tryComputerStopped')
                                            : presentExecutionRunFailureSummary({ code: tried.reason }, tryIt.agentName).summary}</Text>
                                        <TextLinkButton testID="bot-template-try-again" size="body" label={t('botTemplates.tryAskAgain')} onPress={() => { setShown('tried'); tryIt.ask(tried.question); }} />
                                    </View>}
                        </Reply>
                    </View> : null}
                </View>
                {tryIt || another ? <View style={styles.ask}>
                    {tryIt ? <TextInput testID="bot-template-try" value={question} onChangeText={setQuestion} onSubmitEditing={ask}
                        submitBehavior="submit" returnKeyType="send" placeholder={t('botTemplates.tryAsk')} accessibilityLabel={t('botTemplates.tryAsk')}
                        placeholderTextColor={styles.quiet.color} style={styles.input} /> : <View style={styles.input} />}
                    {typed && tryIt ? <PrimaryCircleIconButton testID="bot-template-try-ask" active={!asking} disabled={asking} accessibilityLabel={t('common.send')} onPress={ask} style={styles.send}>
                        {(foreground) => <Icon name="arrow-up" size={ICON_SIZE.sm} color={foreground} />}
                    </PrimaryCircleIconButton> : another ? <RoundButton testID="bot-template-try-another" size="small" display="inverted" disabled={asking}
                        title={moreExamples?.label ?? t('botTemplates.tryAnother')}
                        onPress={() => setShown(tried || examples.length === 0 ? 0 : (index + 1) % examples.length)} /> : null}
                </View> : null}
            </BotTemplateExampleWell>
            {tryIt ? <Text variant="meta" style={styles.quiet}>{t('botTemplates.tryRunsOnce', { agent: tryIt.agentName })}</Text> : null}
        </View>
    </ItemGroup>;
}

/** What the Bot says, beside its face. */
function Reply(props: Readonly<{ face: React.ReactNode; label?: string; testID?: string; children: React.ReactNode }>) {
    return <View testID={props.testID} role="group" aria-label={props.label} accessibilityLiveRegion="polite" style={styles.reply}>
        {props.face}
        {props.children}
    </View>;
}

const ReplyCard = (props: Readonly<{ children: React.ReactNode }>) => <View style={styles.replyCard}>{props.children}</View>;

function ThinkingDots() {
    const { theme } = useUnistyles();
    return <View testID="bot-template-try-thinking" accessibilityLabel={t('common.loading')} style={styles.dots}>
        {[0, 1, 2].map(dot => <StatusDot key={dot} size={6} color={theme.colors.text.tertiary} isPulsing />)}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    section: { gap: theme.space.s8 },
    well: {
        gap: theme.space.s8,
        padding: theme.space.s16,
        borderRadius: theme.parts.card.radius,
        overflow: 'hidden',
        backgroundColor: theme.colors.surface.inset,
    },
    // The brand's dots rise from the well's lower edge, behind the conversation.
    texture: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 150, transform: [{ scaleY: -1 }] },
    stack: { flexDirection: 'row' },
    exchange: { width: '100%', marginRight: '-100%', flexShrink: 0, gap: theme.space.s8 },
    waiting: { opacity: 0 },
    caption: { alignSelf: 'flex-end', color: theme.colors.text.secondary },
    reply: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10 },
    // An answer's own paper: its corner beside the face is the one it speaks from.
    replyCard: {
        flexShrink: 1,
        maxWidth: 340,
        paddingVertical: theme.space.s12,
        paddingHorizontal: theme.space.s14,
        borderRadius: 14,
        borderBottomLeftRadius: 4,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.edge.floatingFill,
    },
    // What it was read from, quietly under the answer.
    sources: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s4, marginTop: theme.space.s8 },
    source: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, maxWidth: '100%' },
    sourceName: { flexShrink: 1, color: theme.colors.text.secondary },
    failed: { flexShrink: 1, alignItems: 'flex-start', gap: theme.space.s4, paddingTop: theme.space.s8 },
    dots: { flexDirection: 'row', gap: theme.space.s4, paddingVertical: theme.space.s6 },
    // The field stands on the well itself; its words and the button's end keep the conversation's edges.
    ask: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, marginLeft: -theme.space.s4, marginBottom: -theme.space.s8 },
    send: { marginRight: -theme.space.s8 },
    input: { flex: 1, minWidth: 0, height: 32, paddingHorizontal: theme.space.s8, paddingVertical: 0, ...Typography.variant('body'), color: theme.colors.text.primary },
}));
