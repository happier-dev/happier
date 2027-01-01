import { useContext, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { usePublishCurrentUiContext } from '@happier-dev/plugin-ui';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { DesignFramePreview, type DesignPanelPreview } from '../designPanelCard.js';
import { designLocale, say, sayCount } from '../designText.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { hostControlAnchor } from '../hostControlAnchor.js';
import { designFace, DesignDiscussionDemand, type DesignCommentThread } from './designCollaboration.js';
import { DESIGN_EDITOR_CSS } from './designEditorCss.js';
import { DesignIcon } from './designIcons.js';
import { DesignPhotosAskPage, type DesignAlbumAnswer } from './DesignPhotosAskPage.js';
import type { DesignReviewAlbumPhoto } from './designWorkProjection.js';

function aboutTicked(name: string, ticked: number, earlier: number): string {
  // One entry for the translators: the numbers from two on, as this sentence says them.
  const words = say('plugins.design.ui.photosNumberWords', 'two,three,four,five,six,seven,eight,nine,ten').split(',');
  const values = { name, number: words[ticked - 2] ?? ticked };
  const about = ticked === 0 ? earlier === 0 ? say('plugins.design.ui.aboutThePhotos', '{name}, about the photos', values) : name
    : sayCount(ticked, ['plugins.design.ui.aboutTheOneTicked', '{name}, about the one with a tick'],
      ['plugins.design.ui.aboutTheTicked', '{name}, about the {number} with a tick'], values);
  return earlier === 0 ? about : `${about} · ${sayCount(earlier, ['plugins.design.ui.onePhotoIsGone', 'One photo isn’t here anymore'],
    ['plugins.design.ui.photosAreGone', '{count} photos aren’t here anymore'])}`;
}

/** Who has the photos now, and that what they write comes to this page. */
function sharedLine(people: readonly string[], asked: boolean, linkAsks: boolean): string {
  if (people.length === 0) return asked && linkAsks ? say('plugins.design.ui.linkHasYourQuestion', 'Whoever has the link sees your question. The answer comes here, on the photos.')
    : say('plugins.design.ui.photosAreShared', 'Whoever has the link can see the photos now. What they write comes here.');
  const name = new Intl.ListFormat(designLocale(), { type: 'conjunction' }).format(people);
  if (!asked) return say('plugins.design.ui.personHasThePhotos', '{name} can see the photos now. The answer comes here, on the photos.', { name });
  return sayCount(people.length, ['plugins.design.ui.personHasYourQuestion', '{name} has your question. The answer comes here, on the photos.'],
    ['plugins.design.ui.peopleHaveYourQuestion', '{name} have your question. The answers come here, on the photos.'], { name });
}

/**
 * A set of photos as one quiet page (lab agents-at-work, story 11): what people answered, and the photos they ticked.
 * Whoever is asked gets the page a link opens: the question, a tick on each photo, and one answer. Edit stays with it for those who may.
 */
export function DesignPhotosPage(props: Pick<DesignPanelPreview, 'resolveAsset' | 'fonts'> & Readonly<{
  title: string;
  work: DesignWorkV1;
  photos: readonly DesignReviewAlbumPhoto[];
  reviewQuestion?: string | undefined;
  ownerDisplayName?: string | undefined;
  /** The name an answer from here stands under. */
  reader?: string | undefined;
  onAnswer?: DesignAlbumAnswer | undefined;
  comments: readonly DesignCommentThread[];
  /** Whoever has a link can open the photos now. A link that is behind asks something else, or nothing. */
  linked?: 'current' | 'behind' | undefined;
  /** The people the owner shared it with, by name. */
  sharedWith?: readonly Readonly<{ id: string; name: string }>[] | undefined;
  onShare?: ((anchor?: ReturnType<typeof hostControlAnchor>) => void) | undefined;
  /** Opens the canvas, where the photos can be changed; absent while they can't be. */
  onEdit?: (() => void) | undefined;
  onBack?: (() => void) | undefined;
  phone?: boolean;
  appearance?: 'light' | 'dark' | undefined;
  headerEndInsetPx?: number | undefined;
  /** Side Chat learns from here which Design is on the page. */
  uiContext?: Readonly<{ hostApi: Pick<PluginUiHostApi, 'publishCurrentUiContext'>; kind: string; recordId: string; reference: JsonValue }> | undefined;
}>) {
  const openLinkReview = useContext(DesignDiscussionDemand)?.openLinkReview;
  useEffect(() => { openLinkReview?.(); }, [openLinkReview]);
  const { onShare, uiContext, title } = props;
  const { kind, recordId, reference } = uiContext ?? {};
  usePublishCurrentUiContext(uiContext?.hostApi, useMemo(() => kind && recordId && reference ? {
    recordRef: { kind, id: recordId }, entity: { kind, label: title.trim() || say('plugin.design.name', 'Design'), reference },
  } : null, [kind, recordId, reference, title]));
  const { onEdit, sharedWith = [] } = props;
  const answers = props.comments.filter(({ resolved, messages }) => !resolved && messages[0] !== undefined && messages[0].hidden !== true).reverse();
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = answers.find(({ id }) => id === chosen) ?? answers[0];
  // A colleague comments on one photo of the canvas; a guest ticks some, or none.
  const marksOf = (thread: DesignCommentThread) => thread.messages[0]?.marks
    ?? (thread.source === 'link' || thread.unpinned ? [] : [{ kind: 'photo' as const, frameId: thread.frameId }]);
  const ticked = new Set(shown && marksOf(shown).flatMap(mark => mark.kind === 'photo' ? [mark.frameId] : []));
  if (props.onAnswer) return <DesignPhotosAskPage {...props} onAnswer={props.onAnswer} />;
  const [person] = sharedWith;
  const out = props.linked !== undefined || person !== undefined;
  return (
    <div className="dce dph" data-appearance={props.appearance} style={props.headerEndInsetPx ? { '--dph-end': `${props.headerEndInsetPx}px` } as CSSProperties : undefined}>
      <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_PHOTOS_PAGE_CSS} />
      <div className="dph-scroll"><div className="dph-page">
        <header>
          {props.onBack ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.back', 'Back')} title={say('plugins.design.ui.back', 'Back')}
            onClick={props.onBack}><DesignIcon name="back" /></button> : null}
          <span><h1>{props.title}</h1><p>{sayCount(props.photos.length, ['plugins.design.ui.1Picture', '1 picture'], ['plugins.design.ui.pictures', '{count} pictures'])}</p></span>
          {onEdit ? <button type="button" className="dce-btn ghost" onClick={onEdit}>{say('plugins.design.ui.editPhotos', 'Edit')}</button> : null}
          {onShare ? <button type="button" className={`dce-btn ${out || answers.length > 0 ? 'secondary' : 'primary'}`}
            onClick={event => onShare(hostControlAnchor(event.currentTarget))}>
            {props.phone ? null : <DesignIcon name="users" />}{say('plugins.design.ui.share', 'Share')}
          </button> : null}
        </header>
        {answers.map(thread => {
          const { id, messages: [answer] } = thread;
          if (!answer) return null;
          const marks = marksOf(thread);
          const photos = marks.filter(mark => mark.kind === 'photo').length;
          const words = <>
            <span className="dce-av dph-face" style={{ background: answer.author.color }} aria-hidden="true">{answer.author.initials}</span>
            <span><q>{answer.text}</q><small>{aboutTicked(answer.author.name, photos, marks.filter(mark => mark.kind === 'earlier').length)}</small></span>
          </>;
          return answers.length === 1 ? <div key={id} className="dph-answer">{words}</div>
            : <button key={id} type="button" className="dph-answer" aria-pressed={id === shown?.id} onClick={() => setChosen(id)}>{words}</button>;
        })}
        {answers.length === 0 && out ? <p className="dph-wait">
          {person && sharedWith.length === 1 ? <span className="dce-av" style={{ background: designFace(person.id, person.name).color }} aria-hidden="true">
            {designFace(person.id, person.name).initials}</span> : <DesignIcon name="users" />}
          <span>{sharedLine(sharedWith.map(({ name }) => name), Boolean(props.reviewQuestion), props.linked === 'current')}</span></p> : null}
        <ul>
          {props.photos.map(photo => {
            const on = ticked.has(photo.frameId);
            return <li key={photo.frameId} className={on ? 'on' : ticked.size > 0 ? 'no' : undefined} role="img"
              aria-label={on ? say('plugins.design.ui.photoTicked', '{title}, ticked', { title: photo.title }) : photo.title}>
              <DesignFramePreview work={props.work} frameId={photo.frameId} modeId={props.work.frames[photo.frameId]?.modeId ?? null}
                resolveAsset={props.resolveAsset} fonts={props.fonts} height="100%" fit="cover" />
              {on ? <span className="dph-tick"><DesignIcon name="check" size={15} /></span> : null}
            </li>;
          })}
        </ul>
      </div></div>
    </div>
  );
}

const DESIGN_PHOTOS_PAGE_CSS = `
.dph-scroll{flex:1;min-height:0;overflow:auto;container-type:inline-size}
.dph-page{width:100%;max-width:712px;margin:0 auto;padding:calc(14px + env(safe-area-inset-top,0px)) 24px calc(48px + env(safe-area-inset-bottom,0px))}
.dph header{display:flex;align-items:flex-start;gap:8px;margin-bottom:22px;padding-right:max(0px,var(--dph-end,0px) - max(0px,(100cqw - 712px)/2))}
.dph header>span{flex:1;min-width:0;margin-right:8px}
.dph header>button{flex:none}
.dph h1{margin:0;font-size:22px;line-height:28px;letter-spacing:-.3px;font-weight:var(--dce-semi);text-wrap:balance}
.dph header p{margin:2px 0 0;font-size:var(--dce-label-size);line-height:var(--dce-label-line);color:var(--dce-text2)}
.dph-answer{display:flex;gap:16px;width:100%;margin:0 4px 26px;max-width:620px;text-align:left}
.dph-answer>span:last-child{min-width:0}
.dph-answer q{quotes:"“" "”";display:block;font-size:20px;line-height:28px;letter-spacing:-.3px;text-wrap:pretty;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}
.dph-answer small{display:block;margin-top:6px;font-size:var(--dce-label-size);line-height:var(--dce-label-line);color:var(--dce-text2)}
.dph-answer[aria-pressed=false] q{color:var(--dce-text2)}
.dph-answer:focus-visible{outline:var(--dce-focus-w) solid var(--dce-mark);outline-offset:6px;border-radius:10px}
.dph-face{flex:none;width:36px;height:36px;border-radius:50%;font-size:13px;color:var(--dce-on-accent)}
.dph-wait{display:flex;align-items:center;gap:10px;margin:0 4px 20px;padding:11px 14px;border-radius:13px;background:var(--dce-well);text-wrap:pretty}
.dph-wait svg{flex:none;width:18px;height:18px;color:var(--dce-text2)}
.dph-wait .dce-av{flex:none;width:24px;height:24px;border-radius:50%;font-size:10px;color:var(--dce-on-accent)}
.dph ul{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:4px;padding:0;list-style:none}
.dph li{position:relative;aspect-ratio:1;border-radius:10px;overflow:hidden;background:var(--dce-well);transition:opacity .2s}
.dph li.on{box-shadow:0 0 0 2px var(--dce-base),0 0 0 4.5px var(--dce-text)}
.dph li.no{opacity:.42}
.dph-tick{position:absolute;right:8px;bottom:8px;width:26px;height:26px;border-radius:50%;background:#fff;color:#1d1815;display:grid;place-items:center;box-shadow:0 1px 4px rgba(0,0,0,.4)}
@container (max-width:560px){.dph-page{padding:calc(12px + env(safe-area-inset-top,0px)) 16px calc(40px + env(safe-area-inset-bottom,0px))}.dph header{align-items:center;margin-bottom:16px}.dph h1{font-size:15px;line-height:20px;letter-spacing:0}.dph header p{margin:0}.dph header>.dce-ib{width:44px;height:44px;margin:0 -4px 0 -12px}.dph header>.dce-btn{position:relative}.dph header>.dce-btn::after{content:'';position:absolute;inset:-6px 0}.dph ul{grid-template-columns:repeat(2,1fr)}.dph-answer q{font-size:17px;line-height:24px}}
@media (prefers-reduced-motion:reduce){.dph li{transition:none}}
`;
