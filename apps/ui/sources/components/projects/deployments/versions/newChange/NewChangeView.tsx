import * as React from 'react';

import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';

import type { DeploymentPages } from '../useDeploymentPages';
import { PageChoice } from './PageChoice';
import type { VisitorChangeDraftInput } from './useVisitorChangeDraft';
import { ReadyTests, ValueChoice, type ReadyChange } from './ReadyChoices';
import { SayWhat } from './SayWhat';
import { StartQuestion, type StartWay } from './StartQuestion';

/** Why the page itself can't be changed from here; null when it can. */
export type PageOutOfReach = 'app' | 'noAddress' | null;
type NewChangeStep = 'ask' | 'pageForVersions' | 'say' | 'have' | 'value';
export type NewChangeSay = Pick<VisitorChangeDraftInput, 'purpose' | 'page' | 'versions' | 'wish'>;

const DEFAULT_VERSIONS = 3;

/** One question after the other, until it is clear what to change and how. Nothing is saved on the way. */
export const NewChangeView = React.memo(function NewChangeView({ kind, pages, outOfReach, ready, values, designs, onBack, onStartReady, onOpenValue, onBuildDesign, onTurnOnInsights, renderComposer, initialStep = 'ask' }: Readonly<{
    kind: 'test' | 'flag';
    pages: DeploymentPages;
    outOfReach: PageOutOfReach;
    ready: readonly ReadyChange[];
    values: readonly ReadyChange[];
    designs: readonly Readonly<{ id: string; title: string; pictureUri: string | null }>[];
    onBack: () => void;
    onStartReady: (entry: ReadyChange) => void;
    onOpenValue: (entry: ReadyChange) => void;
    onBuildDesign: (designId: string) => void;
    onTurnOnInsights: () => void;
    renderComposer: (say: NewChangeSay) => React.ReactNode;
    initialStep?: NewChangeStep;
}>) {
    const flag = kind === 'flag';
    const [step, setStep] = React.useState<NewChangeStep>(initialStep);
    const [path, setPath] = React.useState<string | null>(null);
    const [versions, setVersions] = React.useState(DEFAULT_VERSIONS);
    const [wish, setWish] = React.useState<string | null>(null);
    // What was typed stays while somebody goes back and forth.
    const [search, setSearch] = React.useState('');
    const [value, setValue] = React.useState('');
    const toAsk = () => { setStep('ask'); setPath(null); setWish(null); };
    const back = usePageBackControl('new-change.back', step === 'ask' ? onBack
        : step === 'say' && !flag ? () => setStep('pageForVersions') : step === 'say' && wish !== null ? () => { setWish(null); setStep('value'); } : toAsk);
    const page = React.useMemo(() => {
        if (path === null || pages.address === null) return null;
        const counted = pages.pages.find((candidate) => candidate.path === path);
        return { address: new URL(path, pages.address).href, path, title: counted?.title ?? null, visitorsPerWeek: counted?.visitorsPerWeek ?? null };
    }, [pages, path]);
    const say = React.useMemo((): NewChangeSay => ({
        purpose: !flag ? 'versions' : wish === null ? 'flag' : 'value', page: page && { address: page.address, path: page.path, title: page.title },
        versions: flag ? null : versions, ...(wish === null ? {} : { wish }),
    }), [flag, page, versions, wish]);

    const waiting = ready.length + designs.length;
    const ways: readonly StartWay[] = flag ? [
        { id: 'agent', scene: 'build', title: t('pageChanges.buildTitle'), body: t('pageChanges.buildBody'), onPress: () => setStep('say') },
        { id: 'value', scene: 'value', title: t('pageChanges.valueTitle'), body: t('pageChanges.valueBody'), onPress: () => setStep('value'),
            ...(values.length > 0 ? { ready: t('pageChanges.ready', { count: values.length }) } : {}) },
    ] : [
        { id: 'agent', scene: 'versions', title: t('pageChanges.versionsTitle'), body: t(outOfReach === 'app' ? 'pageChanges.notInApp' : outOfReach === 'noAddress' ? 'pageChanges.noAddress' : 'pageChanges.versionsBody'),
            ...(outOfReach === null ? { onPress: () => setStep('pageForVersions') } : {}) },
        { id: 'have', scene: 'have', title: t('pageChanges.haveTitle'), body: t('pageChanges.haveBody'), onPress: () => setStep('have'),
            ...(waiting > 0 ? { ready: t('pageChanges.ready', { count: waiting }) } : {}) },
    ];
    const title = step === 'ask' ? t(flag ? 'pageChanges.askFlag' : 'pageChanges.ask')
        : step === 'pageForVersions' ? t('pageChanges.whichPage')
        : step === 'have' ? t('pageChanges.whatTest')
        : step === 'value' ? t('pageChanges.whichValue')
        : t(flag ? 'pageChanges.whatBuild' : 'pageChanges.whatBetter');
    const choose = (chosen: string) => {
        setPath(chosen);
        setStep('say');
    };
    const example = t(flag ? 'pageChanges.exampleBuild' : 'pageChanges.exampleVersions');
    return (
        <NavigationBackChromeProvider control={back}>
            <ItemList key={step} testID={`new-change.${step}`} pageColumn={step === 'say' ? 'reading' : 'wide'}>
                <PageHeader title={title} alwaysShowTitle />
                <ItemGroup surface="none" header="none"><BareSectionContent>
                    {step === 'ask' ? <StartQuestion ways={ways} />
                        : step === 'have' ? <ReadyTests ready={ready} designs={designs} onStart={onStartReady} onBuild={onBuildDesign} />
                        : step === 'value' ? <ValueChoice values={values} wish={value} onWish={setValue} onOpen={onOpenValue} onAsk={(asked) => { setWish(asked); setStep('say'); }} />
                        : step === 'say' ? (
                            <SayWhat host={pages.address === null ? null : new URL(pages.address).host} page={page} versions={flag ? null : versions} onVersions={setVersions}
                                onAnotherPage={() => setStep('pageForVersions')} example={wish === null ? example : null}>{renderComposer(say)}</SayWhat>
                        ) : <PageChoice pages={pages} typed={search} onTyped={setSearch} onChoose={choose} onTurnOnInsights={onTurnOnInsights} />}
                </BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});
