/**
 * Design systems from the registry sources: one search, source chips bound to the sources and their real counts,
 * cards grouped into picks and the community. Import uses the selected listing version for the preview.
 */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { REGISTRY_SOURCE_CREATE_ACTION_ID_V1, REGISTRY_SOURCE_DETECT_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiActionControlController, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { readRegistryDesign, type RegistryDesignImport } from '../../sources/readRegistryDesignEvidence.js';
import { DesignIcon } from '../editor/designIcons.js';
import { designActionFailureWords, errorMessage, refusalText } from '../designMessages.js';
import { pinnedRegistryInput, type ExecuteDesignAction } from './DesignSystemCreate.js';
import { DesignRegistryQueryFeedback, DesignRegistrySearch, useDesignRegistryQuery, type DesignRegistryItem, type DesignRegistrySeed } from './designRegistryQuery.js';
import type { DesignReference } from './designSystemsModel.js';
import { say } from '../designText.js';

export type { DesignRegistryItem } from './designRegistryQuery.js';

/** The host shows the button for a Happier Action, so its press is the person's own yes, and says why it was refused. */
export type DesignRegistryHost = Pick<PluginUiHostApi, 'actionControl'> & Partial<Pick<PluginUiHostApi, 'presentActionFailure' | 'version'>>;

export type DesignRegistryBrowserProps = Readonly<{
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    registryHost?: DesignRegistryHost;
    projectName?: string;
    phone: boolean;
    /** Seed the view until the first search. */
    initial?: DesignRegistrySeed;
    initialAddUrl?: boolean;
    onBack?(): void;
    onImported(reference: DesignReference, imported: RegistryDesignImport): void | Promise<void>;
}>;

export function DesignRegistryBrowser(props: DesignRegistryBrowserProps) {
    const { executeAction, signal, registryHost } = props;
    const [message, setMessage] = useState<string>();
    const [importing, setImporting] = useState<string>();
    const [addingUrl, setAddingUrl] = useState(props.initialAddUrl ?? false);
    const urlField = useRef<HTMLInputElement>(null);
    const addFailure = say('plugins.design.ui.theRegistryUrlCouldNot', 'The registry URL could not be added.');
    const registry = useDesignRegistryQuery({ executeAction, signal, initial: props.initial });
    const { sources, sourceTitle, sourceFilter, selectSource, total } = registry;
    const picks = registry.items.filter(item => item.pick);
    const community = registry.items.filter(item => !item.pick);

    const prepareSource: PluginUiActionControlController['prepare'] = useEffectEvent(async ({ signal: active }) => {
        const field = urlField.current;
        if (!field?.reportValidity()) return null;
        const url = field.value.trim();
        setMessage(undefined);
        try {
            const { detected } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_SOURCE_DETECT_ACTION_ID_V1].parse(
                await executeAction(REGISTRY_SOURCE_DETECT_ACTION_ID_V1, { url, kind: 'designSystem' }, { signal: active }));
            if (active.aborted) return null;
            if ('unsupported' in detected || !detected.kinds.includes('designSystem')) {
                const cause = 'unsupported' in detected ? detected.unsupported : 'unknown_format';
                const messages = {
                    organisation: say('plugins.design.ui.enterTheUrlOfA', 'Enter the URL of a registry repository.'),
                    unknown_format: say('plugins.design.ui.thisUrlDoesNotList', 'This URL does not list a supported Design System registry.'),
                    needs_token: say('plugins.design.ui.addThisPrivateRegistryIn', 'Add this private registry in Registry settings with a saved token.'),
                    unreachable: say('plugins.design.ui.thisRegistryCouldNotBe', 'This registry could not be reached.'),
                };
                setMessage(messages[cause]);
                return null;
            }
            return { input: { url, title: detected.title, kinds: ['designSystem'] } };
        } catch (error) {
            if (!active.aborted) setMessage(errorMessage(error, addFailure));
            return null;
        }
    });
    const finishSource: PluginUiActionControlController['onSettled'] = useEffectEvent(execution => {
        const result = execution.ok
            ? REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_SOURCE_CREATE_ACTION_ID_V1].safeParse(execution.result)
            : undefined;
        if (!result?.success) {
            setMessage(addFailure);
            if (!execution.ok && registryHost) void designActionFailureWords(registryHost, execution, signal).then(words => {
                if (words && !signal.aborted) setMessage(words);
            }).catch(() => undefined);
            return;
        }
        registry.includeSource(result.data.source);
        setAddingUrl(false);
    });

    useEffect(() => {
        if (!addingUrl || !registryHost) return;
        const lifetime = new AbortController();
        const active = AbortSignal.any([signal, lifetime.signal]);
        void registryHost.actionControl({
            action: REGISTRY_SOURCE_CREATE_ACTION_ID_V1,
            presentation: { title: say('plugins.design.ui.addSource', 'Add source') },
        }, {
            prepare: prepareSource,
            onSettled: execution => { if (!active.aborted) finishSource(execution); },
        }, { signal: active }).catch(() => {
            if (!active.aborted) setMessage(addFailure);
        });
        return () => lifetime.abort();
    }, [addingUrl, registryHost, signal, addFailure]);

    const importItem = async (item: DesignRegistryItem) => {
        const key = `${item.sourceId}:${item.itemId}`;
        setImporting(key);
        setMessage(undefined);
        try {
            const source = pinnedRegistryInput(item);
            const imported = await readRegistryDesign(request => executeAction(REGISTRY_ITEMS_READ_ACTION_ID_V1, request, { signal }), source);
            await props.onImported({ id: `registry-${key}`, kind: 'registry', name: item.title,
                detail: say('plugins.design.ui.registry', 'Registry · {value}', { value: sourceTitle(item.sourceId) }),
                input: { kind: 'registry', ...source } }, imported);
        } catch (error) {
            const reason = await refusalText(error, say('plugins.design.ui.couldNotBeImported', '{title} could not be imported.', { title: item.title }));
            if (!signal.aborted) setMessage(reason);
        } finally { setImporting(undefined); }
    };

    const card = (item: DesignRegistryItem) => {
        const key = `${item.sourceId}:${item.itemId}`;
        return (
            <div key={key} className="dss-rc">
                <div className="cv">
                    {/* The listing carries no tokens until it is read at its pinned version: a quiet type cover, not an invented palette. */}
                    <div className="dss-cover" aria-hidden="true"><span className="aa">Aa</span></div>
                    <div className="hv">
                        <button type="button" className="dce-btn primary" disabled={importing === key} onClick={() => void importItem(item)} aria-label={say('plugins.design.ui.import', 'Import {title}', { title: item.title })}>
                            <DesignIcon name="plus" />{importing === key ? say('plugins.design.ui.reading', 'Reading…') : say('plugins.design.text.import', 'Import')}
                        </button>
                    </div>
                </div>
                <div className="mt"><b>{item.title}</b>{item.description ? <span>{item.description}</span> : null}<span className="pv"><DesignIcon name="registry" />{sourceTitle(item.sourceId)}</span></div>
            </div>
        );
    };

    return (
        <div className="dss-store">
            <header className="dss-sh1">
                {props.onBack ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.backToProjectDesign', 'Back to Project Design')} onClick={props.onBack}><DesignIcon name="back" /></button> : null}
                <div className="t">
                    <h1>{say('plugins.design.ui.designSystems', 'Design systems')}</h1>
                    <p>{say('plugins.design.ui.looksAndRulesYourAgents', 'Looks and rules your agents build with. Preview one on your own screens before you import it.')}</p>
                </div>
                {props.projectName ? <span className="dss-scope"><span className="pm">{props.projectName.slice(0, 1).toUpperCase()}</span>{say('plugins.design.ui.for', 'For {project}', { project: props.projectName })}</span> : null}
            </header>
            <DesignRegistrySearch className="dss-stb" fieldClassName="dss-search" onSearch={query => {
                setMessage(undefined);
                registry.search(query);
            }} trailing={addingUrl ? null : <button type="button" className="dce-btn secondary" onClick={() => setAddingUrl(true)}><DesignIcon name="link" />{say('plugins.design.ui.addUrl', 'Add URL')}</button>} />
            {addingUrl ? <div className="dss-stb add">
                <label className="dss-search"><input ref={urlField} type="url" placeholder="https://github.com/…" aria-label={say('plugins.design.ui.registryUrl', 'Registry URL')} required autoFocus /></label>
                <button type="button" className="dce-btn ghost" onClick={() => { setAddingUrl(false); setMessage(undefined); }}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
            </div> : null}
            <div className="dss-chips" role="group" aria-label={say('plugins.design.ui.sources', 'Sources')}>
                <button type="button" className="dss-chip" aria-pressed={sourceFilter === undefined} onClick={() => selectSource()}>{say('plugins.design.ui.all', 'All')}{total === undefined ? null : <> <em>{total}</em></>}</button>
                {sources.map(source => <button key={source.sourceId} type="button" className="dss-chip" aria-pressed={sourceFilter === source.sourceId} onClick={() => selectSource(source.sourceId)}>{source.title}{source.total === undefined ? null : <> <em>{source.total}</em></>}</button>)}
            </div>
            {message ? <p className="dss-err" role="alert">{message}</p> : null}
            {picks.length ? <><h2 className="dss-sech">{say('plugins.design.ui.happierPicks', 'Happier picks')} <em>{picks.length}</em></h2><div className="dss-rgrid">{picks.map(card)}</div></> : null}
            {community.length ? <><h2 className="dss-sech">{say('plugins.design.ui.fromTheCommunity', 'From the community')} <em>{community.length}</em></h2><div className="dss-rgrid">{community.map(card)}</div></> : null}
            {registry.state === 'ready' && !registry.items.length && !registry.sourceErrors.length
                ? <p className="dss-dim">{registry.query ? say('plugins.design.ui.noDesignSystemsMatch', 'No design systems match.') : say('plugins.design.ui.noRegistrySourceListsDesign', 'No registry source lists design systems yet.')}</p> : null}
            <DesignRegistryQueryFeedback registry={registry} />
        </div>
    );
}
