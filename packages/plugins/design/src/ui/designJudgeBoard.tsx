/**
 * The optional Judge board of a design panel result: the variants in the judge's order, each with its live preview and
 * the judge's notes as written. A variant the judge did not rank says so; a variant that failed says why; a failed
 * judge leaves the variants in their own order with the reason. Nothing here re-ranks or re-checks the judge.
 */
import type { z } from 'zod/v4';

import {
    designPanelVariantRevisionKey, type DesignPanelSummarySchema, type DesignPanelVariantRef,
} from '../workflows/designPanelResults.js';
import { DesignFramePreview, type DesignPanelVariant } from './designPanelCard.js';
import { DesignStylesheet } from './DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from './editor/designEditorCss.js';
import { DesignIcon } from './editor/designIcons.js';

type Summary = z.infer<typeof DesignPanelSummarySchema>;

export type DesignJudgeEntry = Readonly<{
    index: number;
    rank: number | null;
    status: 'ranked' | 'unranked' | 'failed';
    ref: DesignPanelVariantRef | null;
    frameId: string | null;
    notes: readonly string[];
    reason?: string;
}>;
export type DesignJudgeView = Readonly<{ entries: readonly DesignJudgeEntry[]; judge: 'ranked' | 'failed' | 'none'; judgeReason?: string }>;

/** The board's order and notes, read from the panel summary (the Workflow's own result). */
export function designJudgeView(summary: Summary): DesignJudgeView {
    const critique = summary.critique;
    const ranking = critique?.status === 'completed' ? critique.ranking : [];
    const rankedByRef = new Map(ranking.map(({ variant, observations }, at) => [
        designPanelVariantRevisionKey(variant), { rank: at + 1, observations },
    ]));
    const entries = summary.variants.map((outcome): DesignJudgeEntry => {
        if (outcome.status === 'failed') return { index: outcome.index, rank: null, status: 'failed', ref: null, frameId: null, notes: [], reason: outcome.reason };
        const candidate = outcome.results.variant;
        const ranked = rankedByRef.get(designPanelVariantRevisionKey(candidate.variant));
        return {
            index: outcome.index, rank: ranked?.rank ?? null, status: ranked ? 'ranked' : 'unranked',
            ref: candidate.variant, frameId: candidate.frameIds[0] ?? null, notes: ranked?.observations ?? [],
        };
    });
    entries.sort((left, right) => (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER) || left.index - right.index);
    return {
        entries,
        judge: critique === undefined ? 'none' : critique.status === 'completed' ? 'ranked' : 'failed',
        ...(critique?.status === 'failed' ? { judgeReason: critique.reason } : {}),
    };
}

export function DesignJudgeBoard(props: {
    view: DesignJudgeView;
    /** The card and board share exact previews by Workflow outcome index. */
    variants: ReadonlyMap<number, DesignPanelVariant>;
    judgeName: string;
    onOpenInDetails: (entry: DesignJudgeEntry) => void;
    onImplement: (entry: DesignJudgeEntry) => void;
}) {
    if (props.view.judge === 'none') return null;
    const ranked = props.view.entries.filter((entry) => entry.status === 'ranked').length;
    return (
        <section className="dce dpc djb" aria-label="Judge">
            <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_JUDGE_BOARD_CSS} />
            <header className="dpc-fold">
                <DesignIcon name="check" size={15} />
                <b>{props.view.judge === 'ranked' ? `${props.judgeName} ranked ${ranked} of ${props.view.entries.length}` : `${props.judgeName} could not rank these`}</b>
                <span className="sp" />
                {props.view.judge === 'failed' && props.view.judgeReason ? <span className="why">{props.view.judgeReason}</span> : null}
            </header>
            <div className="djb-cols" role="list">
                {props.view.entries.map((entry) => {
                    const variant = props.variants.get(entry.index);
                    const work = variant?.work;
                    const ready = variant?.status === 'ready';
                    const title = variant?.title ?? `Variant ${entry.index + 1}`;
                    return (
                        <article key={entry.index} className={`djb-col ${entry.status}`} role="listitem">
                            <div className="pic">
                                {work && entry.frameId ? <DesignFramePreview work={work} frameId={entry.frameId} modeId={work.themeModes[0]?.id ?? null} height={120}
                                    resolveAsset={variant?.resolveAsset} fonts={variant?.fonts} /> : null}
                                {entry.status === 'failed' ? <span className="state"><DesignIcon name="alert" size={16} />Not drawn</span> : null}
                            </div>
                            <div className="hd">
                                <span className={`rk${entry.rank === 1 ? ' top' : ''}`}>{entry.rank ?? '–'}</span>
                                <b>#{entry.index + 1} {title}</b>
                            </div>
                            {entry.status === 'ranked' ? (
                                <ul className="notes">{entry.notes.map((note, at) => <li key={at}>{note}</li>)}</ul>
                            ) : (
                                <p className="dce-none">{entry.status === 'failed' ? entry.reason : 'Not ranked by the judge'}</p>
                            )}
                            {entry.ref && variant?.error ? <p className="dce-none">{variant.error}</p> : null}
                            <div className="ft">
                                <button type="button" className="dce-btn ghost sm" disabled={!ready} onClick={() => props.onOpenInDetails(entry)}><DesignIcon name="inspector" size={14} />Open</button>
                                {entry.rank === 1 ? <button type="button" className="dce-btn secondary sm" disabled={!ready} onClick={() => props.onImplement(entry)}><DesignIcon name="implement" size={14} />Implement</button> : null}
                            </div>
                        </article>
                    );
                })}
            </div>
        </section>
    );
}

export const DESIGN_JUDGE_BOARD_CSS = `
.dce.dpc{height:auto;overflow:visible;border-radius:12px;box-shadow:inset 0 0 0 1px var(--dce-border);background:var(--dce-base)}
.dpc .sp{flex:1}
.dpc-fold{display:flex;align-items:center;gap:10px;height:44px;padding:0 14px 0 16px;border-bottom:1px solid var(--dce-divider);color:var(--dce-text2)}
.dpc-fold b{color:var(--dce-text);font-size:var(--dce-label-size);font-weight:var(--dce-semi)}
.djb .why{font-size:var(--dce-meta-size);color:var(--dce-text3)}
.djb-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;padding:12px}
.djb-col{display:flex;flex-direction:column;gap:8px;min-width:0}
.djb-col .pic{position:relative;height:120px;border-radius:8px;overflow:hidden;background:var(--dce-canvas);box-shadow:inset 0 0 0 1px var(--dce-border)}
.djb-col .state{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:6px;color:var(--dce-text2);font-size:var(--dce-body-size)}
.djb-col .state svg{color:var(--happier-plugin-color-danger,#E5484D)}
.djb-col .hd{display:flex;align-items:center;gap:8px}
.djb-col .hd b{font-size:var(--dce-label-size);font-weight:var(--dce-semi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.djb-col .rk{width:22px;height:22px;border-radius:11px;flex:none;display:grid;place-items:center;font-size:var(--dce-meta-size);font-weight:var(--dce-semi);box-shadow:inset 0 0 0 1px var(--dce-border);color:var(--dce-text2)}
.djb-col .rk.top{background:var(--dce-text);color:var(--dce-base);box-shadow:none}
.djb-col .notes{margin:0;padding:0 0 0 16px;display:flex;flex-direction:column;gap:4px;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text)}
.djb-col .ft{display:flex;gap:6px;margin-top:auto}
.djb-col.unranked .pic,.djb-col.failed .pic{opacity:.7}
`;
