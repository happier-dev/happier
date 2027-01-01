import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentPages } from '../useDeploymentPages';
import { SentenceLine, SentenceMenu } from '../SentenceMenu';
import { searchPages } from './pageAddress';
import { PageChoice, type PagePictures } from './PageChoice';
import type { VersionDrawer, VisitorChangeDraftInput } from './useVisitorChangeDraft';
import type { NewFlagStart } from './newFlagStart';
import { ReadyTests, ValueChoice, type ReadyChange } from './ReadyChoices';
import { useFinishedDesigns, type FinishedDesign } from './useFinishedDesigns';
import { SayWhat } from './SayWhat';
import { StartQuestion, type StartWay } from './StartQuestion';
import { BALANCED } from './StartScenes';
import type { VersionsChoice, VersionsReach } from './VersionsChip';

/** Why the page itself can't be changed from here; null when it can. `noAddress`: before the first release; `noDomain`: released, yet at no address Happier knows. */
export type PageOutOfReach = 'app' | 'noAddress' | 'noDomain' | null;
type NewChangeStep = 'ask' | 'pageForVersions' | 'pageToChange' | 'say' | 'have' | 'value';
export type NewChangeSay = Pick<VisitorChangeDraftInput, 'purpose' | 'page' | 'versions' | 'drawWith' | 'reach' | 'wish'>;
/** What stands around the composer for this question. */
export type NewChangeAround = Readonly<{ versionsChoice: VersionsChoice | null; example: string | null; /** What happens with it once it is made. */ note: string | null }>;
/** Which website or app it is for. */
export type NewChangePlace = Readonly<{ environmentId: string; name: string }>;

const DEFAULT_VERSIONS = 3;
const NO_PICTURES: PagePictures = {};
/** Two rows of tiles on a wide screen, the pages most people open. Each picture opens its page once on the person's computer; the rest are lines. */
const PICTURED_PAGES = 6;
const COLUMN_PX = { ask: 1016, pageForVersions: 820, pageToChange: 820, have: 820, value: 820, say: 700 } as const;

/** One question after the other, until it is clear what to change and how. Nothing is saved on the way. */
export const NewChangeView = React.memo(function NewChangeView({ kind, pages, outOfReach, ready, values, designs: designInput, pictures = NO_PICTURES, onPagesInView, places, placeId, onPlace, onBack, backLabel, onChangePage, onOpenDomains, onStartReady, onOpenValue, onBuildDesign, onTurnOnInsights, renderComposer, first = false, initialStep = 'ask', initialPath = null, asked = null }: Readonly<{
    kind: 'test' | 'flag';
    pages: DeploymentPages;
    outOfReach: PageOutOfReach;
    ready: readonly ReadyChange[];
    values: readonly ReadyChange[];
    /** Read here, as their pictures are wanted only while they are chosen from. */
    designs: readonly FinishedDesign[] | Readonly<{ lifetime: ServerAccountScopeLifetime; projectSourceId: string }>;
    /** Pages whose picture is known, by path. */
    pictures?: PagePictures;
    /** The pages somebody looks at now, by path: only these need a picture. */
    onPagesInView?: (paths: readonly string[]) => void;
    /** Every place a flag could be for; one is no choice. */
    places: readonly NewChangePlace[];
    placeId: string;
    onPlace: (environmentId: string) => void;
    onBack: () => void;
    backLabel?: string;
    /** Opens the live page in Happier's Browser, ready to be changed. */
    onChangePage?: (address: string) => void;
    /** Leads to where this website gets an address; absent for somebody who may not add one. */
    onOpenDomains?: () => void;
    onStartReady: (entry: ReadyChange) => void;
    onOpenValue: (entry: ReadyChange) => void;
    onBuildDesign: (designId: string) => void;
    onTurnOnInsights: () => void;
    renderComposer: (say: NewChangeSay, around: NewChangeAround) => React.ReactNode;
    /** It stands in the place of the empty list, so there is nothing to go back to. */
    first?: boolean;
    initialStep?: NewChangeStep;
    initialPath?: string | null;
    /** A flag described elsewhere: an agent builds these words for this page. */
    asked?: NewFlagStart | null;
}>) {
    const flag = kind === 'flag';
    const [step, setStep] = React.useState<NewChangeStep>(asked ? 'say' : initialStep);
    const [told, setTold] = React.useState(asked);
    const source = 'lifetime' in designInput ? designInput : null;
    const listed = useFinishedDesigns(flag ? null : source?.lifetime ?? null, source?.projectSourceId ?? null, !flag && step === 'have');
    const designs = 'lifetime' in designInput ? listed : designInput;
    const [path, setPath] = React.useState<string | null>(asked ? new URL(asked.pageAddress).pathname : initialPath);
    const [versions, setVersions] = React.useState(DEFAULT_VERSIONS);
    const [drawWith, setDrawWith] = React.useState<VersionDrawer | null>(null);
    const [reach, setReach] = React.useState<VersionsReach>('agent');
    const [wish, setWish] = React.useState<string | null>(null);
    // What was typed stays while somebody goes back and forth.
    const [search, setSearch] = React.useState('');
    const [value, setValue] = React.useState('');
    const toAsk = () => { setStep('ask'); setPath(null); setWish(null); setTold(null); };
    const phone = useDeviceType() === 'phone';
    // The first Back returns to the list, every later one to the question before it.
    const backWords = step === 'ask' ? backLabel ?? t(flag ? 'visitorVersions.flags' : 'visitorVersions.tests')
        : phone ? t(flag ? 'visitorVersions.newFlag' : 'visitorVersions.newTest') : t('common.back');
    const back = usePageBackControl('new-change.back', step === 'ask' ? onBack
        : step === 'say' && !flag ? () => setStep('pageForVersions') : step === 'say' && wish !== null ? () => { setWish(null); setStep('value'); } : toAsk, backWords);
    const page = React.useMemo(() => {
        // The page it was told for is known before the Environment's own address has been read.
        const toldAddress = told && new URL(told.pageAddress).pathname === path ? told.pageAddress : null;
        const address = toldAddress ?? (path === null || pages.address === null ? null : new URL(path, pages.address).href);
        if (path === null || address === null) return null;
        const counted = pages.pages.find((candidate) => candidate.path === path);
        return { address, path, title: counted?.title ?? null, visitorsPerWeek: counted?.visitorsPerWeek ?? null };
    }, [pages, path, told]);
    const say = React.useMemo((): NewChangeSay => ({
        purpose: !flag ? 'versions' : wish === null ? 'flag' : 'value', page: page && { address: page.address, path: page.path, title: page.title },
        versions: flag ? null : versions, drawWith: flag ? null : drawWith, ...(flag ? {} : { reach }), ...(wish === null ? told ? { wish: told.wish } : {} : { wish }),
    }), [drawWith, flag, page, reach, told, versions, wish]);
    const versionsChoice = React.useMemo((): VersionsChoice | null => flag ? null : { versions, onVersions: setVersions, drawWith, onDrawWith: setDrawWith, reach, onReach: setReach }, [drawWith, flag, reach, versions]);

    const unreachable = outOfReach === 'app' ? t('pageChanges.notInApp') : outOfReach === 'noAddress' ? t('pageChanges.noAddress') : outOfReach === 'noDomain' ? t('pageChanges.noDomain') : null;
    const elsewhere: Pick<StartWay, 'onPress' | 'notYet'> = outOfReach === 'noDomain' && onOpenDomains ? { onPress: onOpenDomains, notYet: true } : {};
    const edit: readonly StartWay[] = onChangePage ? [{ id: 'self', scene: 'edit', title: t('pageChanges.editTitle'), body: unreachable ?? t(flag ? 'pageChanges.editFlagBody' : 'pageChanges.editBody'),
        ...(unreachable === null ? { onPress: () => setStep('pageToChange') } : elsewhere) }] : [];
    const waiting = ready.length + designs.length;
    const ways: readonly StartWay[] = flag ? [
        { id: 'agent', scene: 'build', title: t('pageChanges.buildTitle'), body: t('pageChanges.buildBody'), onPress: () => setStep('say') },
        ...edit,
        { id: 'value', scene: 'value', title: t('pageChanges.valueTitle'), body: t(values.length > 0 ? 'pageChanges.valueBodyReady' : 'pageChanges.valueBody'), onPress: () => setStep('value'),
            ...(values.length > 0 ? { ready: t('pageChanges.ready', { count: values.length }) } : {}) },
    ] : [
        { id: 'agent', scene: 'versions', title: t('pageChanges.versionsTitle'), body: unreachable ?? t('pageChanges.versionsBody'),
            ...(unreachable === null ? { onPress: () => setStep('pageForVersions') } : elsewhere) },
        ...edit,
        { id: 'have', scene: 'have', title: t('pageChanges.haveTitle'), body: t('pageChanges.haveBody'), onPress: () => setStep('have'),
            ...(waiting > 0 ? { ready: t('pageChanges.ready', { count: waiting }) } : {}) },
    ];
    const start = first && step === 'ask';
    const title = start ? t('visitorVersions.flagsEmptyTitle')
        : step === 'ask' ? t(flag ? 'pageChanges.askFlag' : 'pageChanges.ask')
        : step === 'pageForVersions' ? t('pageChanges.whichPage')
        : step === 'pageToChange' ? t('pageChanges.whichPageEdit')
        : step === 'have' ? t('pageChanges.whatTest')
        : step === 'value' ? t(values.length > 0 ? 'pageChanges.whichValue' : 'pageChanges.firstValue')
        : t(flag ? 'pageChanges.whatBuild' : 'pageChanges.whatBetter');
    const inView = JSON.stringify(step === 'say' && path !== null ? [path] : step === 'pageForVersions' || step === 'pageToChange' ? searchPages(pages.pages, search).slice(0, PICTURED_PAGES).map((candidate) => candidate.path) : []);
    React.useEffect(() => { onPagesInView?.(JSON.parse(inView) as string[]); }, [inView, onPagesInView]);
    const choose = (chosen: string) => {
        if (step === 'pageToChange') {
            if (pages.address !== null) onChangePage?.(new URL(chosen, pages.address).href);
            return;
        }
        setPath(chosen);
        setStep('say');
    };
    const around: NewChangeAround = { versionsChoice, example: flag ? null : t('pageChanges.exampleVersions'), note: flag ? t('pageChanges.flagNote') : null };
    const heading = <Text variant="display" accessibilityRole="header" style={[styles.title, phone ? styles.titlePhone : start ? styles.titleFirst : null, BALANCED]}>{title}</Text>;
    const place = places.find((candidate) => candidate.environmentId === placeId);
    const forPlace = start ? <Text variant="body" style={[styles.lead, phone ? styles.leadPhone : null]}>{t('visitorVersions.flagsEmptyBody')}</Text> : flag && step === 'ask' && place && places.length > 1 ? (
        <View style={[styles.place, phone ? styles.placePhone : null]}><SentenceLine size="lead" quiet text={(slots) => t('pageChanges.forPlace', { place: slots.place! })} slots={{
            place: <SentenceMenu size="lead" testID="new-change.place" label={t('pageChanges.forWhat')} value={place.name} selectedId={place.environmentId} onSelect={onPlace}
                items={places.map((candidate) => ({ id: candidate.environmentId, title: candidate.name }))} />,
        }} /></View>
    ) : null;
    return (
        <NavigationBackChromeProvider control={start ? null : back}>
            <ItemList key={step} testID={`new-change.${step}`} pageColumn="wide">
                {/* The question stands in the middle of the page, whatever the header holds at its end; a phone's bar says where it stands. */}
                {start ? <PageHeader title={t('visitorVersions.flags')} {...(phone ? {} : { alwaysShowTitle: true, description: t('visitorVersions.flagsPurpose') })} /> : <PageHeader title={phone ? t(flag ? 'visitorVersions.newFlag' : step === 'ask' ? 'visitorVersions.tests' : 'visitorVersions.newTest') : title} titleControl={<></>} />}
                <ItemGroup surface="none" header="none"><BareSectionContent>
                    <View style={[styles.column, phone ? styles.columnPhone : null, { maxWidth: COLUMN_PX[step] }]}>
                        {heading}
                        {forPlace}
                        {step === 'ask' ? <StartQuestion ways={ways} />
                            : step === 'have' ? <ReadyTests ready={ready} designs={designs} onStart={onStartReady} onBuild={onBuildDesign} />
                            : step === 'value' ? <ValueChoice values={values} wish={value} onWish={setValue} onOpen={onOpenValue} onAsk={(asked) => { setWish(asked); setStep('say'); }} />
                            : step === 'say' ? (
                                <SayWhat host={page ? new URL(page.address).host : null} page={page} picture={page ? pictures[page.path] : undefined}
                                    onAnotherPage={() => setStep('pageForVersions')}>{renderComposer(say, around)}</SayWhat>
                            ) : <PageChoice pages={pages} pictures={pictures} typed={search} onTyped={setSearch} onChoose={choose}
                                {...(onChangePage && pages.address !== null ? { onPoint: () => onChangePage(new URL(pages.address!).href) } : {})} onTurnOnInsights={onTurnOnInsights} />}
                    </View>
                </BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    column: { width: '100%', alignSelf: 'center' },
    columnPhone: { width: 'auto', alignSelf: 'stretch', marginHorizontal: -4 },
    title: { width: '100%', textAlign: 'center', color: theme.colors.text.primary, marginTop: -12, marginBottom: 28 },
    titlePhone: { fontSize: 26, lineHeight: 31, marginTop: 10, marginBottom: 13 },
    titleFirst: { marginTop: 21 },
    place: { alignItems: 'center', marginTop: -12, marginBottom: 25 },
    placePhone: { marginTop: -4, marginBottom: 12 },
    lead: { color: theme.colors.text.secondary, fontSize: 15, lineHeight: 22, textAlign: 'center', marginTop: -20, marginBottom: 26 },
    leadPhone: { marginTop: -7, marginBottom: 16 },
}));
