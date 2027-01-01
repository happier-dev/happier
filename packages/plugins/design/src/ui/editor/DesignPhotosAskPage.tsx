import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { DesignFramePreview, type DesignPanelPreview } from '../designPanelCard.js';
import { say } from '../designText.js';
import { DesignForm } from '../DesignForm.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { hostControlAnchor } from '../hostControlAnchor.js';
import { designFace, type DesignCommentSubmissionResult, type DesignCommentThread } from './designCollaboration.js';
import { DESIGN_EDITOR_CSS } from './designEditorCss.js';
import { DesignIcon } from './designIcons.js';
import type { DesignReviewAlbumPhoto } from './designWorkProjection.js';

export type DesignAlbumAnswer = (text: string, selectedPhotos: readonly Pick<DesignReviewAlbumPhoto, 'frameId' | 'nodeId'>[]) =>
  Promise<DesignCommentSubmissionResult | undefined>;

/**
 * A set of photos somebody was asked about, in the App (lab agents-at-work, story 11: Lea's page). It is the page a link
 * opens, for a person with an Account: who asks, the question, the photos with a tick each, and one answer.
 */
export function DesignPhotosAskPage(props: Pick<DesignPanelPreview, 'resolveAsset' | 'fonts'> & Readonly<{
  title: string;
  reviewQuestion?: string | undefined;
  /** Whose Design it is; absent while the name isn't known. */
  ownerDisplayName?: string | undefined;
  /** The name the answer stands under. */
  reader?: string | undefined;
  work: DesignWorkV1;
  photos: readonly DesignReviewAlbumPhoto[];
  comments: readonly DesignCommentThread[];
  /** A refusal is said by whoever sends it. */
  onAnswer: DesignAlbumAnswer;
  onBack?: (() => void) | undefined;
  /** For somebody who may also change the photos, or share them. */
  onEdit?: (() => void) | undefined;
  onShare?: ((anchor?: ReturnType<typeof hostControlAnchor>) => void) | undefined;
  appearance?: 'light' | 'dark' | undefined;
  headerEndInsetPx?: number | undefined;
}>) {
  const { photos, ownerDisplayName: owner, reviewQuestion: question, onAnswer, onEdit, onShare } = props;
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [whole, setWhole] = useState<DesignReviewAlbumPhoto | null>(null);
  const answers = props.comments.filter(({ resolved, messages }) => !resolved && messages[0] !== undefined && messages[0].hidden !== true);
  const toggle = (frameId: string) => setTicked(current => {
    const next = new Set(current);
    if (!next.delete(frameId)) next.add(frameId);
    return next;
  });
  const send = async () => {
    if (sending || !text.trim()) return;
    setSending(true);
    try {
      const sent = await onAnswer(text, photos.filter(photo => ticked.has(photo.frameId)));
      if (!sent?.accepted) return;
      setText('');
      setTicked(new Set());
    } finally {
      setSending(false);
    }
  };
  // The name stands out; where it stands in the sentence is the language's.
  const [before, after] = (question ? say('plugins.design.ui.asksYou', '{name} asks you') : say('plugins.design.ui.showsYou', '{name} shows you')).split('{name}');
  return (
    <div className={`dce dpa${onEdit ? ' may-edit' : ''}`} data-appearance={props.appearance} style={props.headerEndInsetPx ? { '--dph-end': `${props.headerEndInsetPx}px` } as CSSProperties : undefined}>
      <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_PHOTOS_ASK_CSS} />
      {props.onBack ? <button type="button" className="dce-ib dpa-back" aria-label={say('plugins.design.ui.back', 'Back')} title={say('plugins.design.ui.back', 'Back')}
        onClick={props.onBack}><DesignIcon name="back" /></button> : null}
      {onEdit ? <div className="dpa-actions">
        <button type="button" className="dce-btn ghost" onClick={onEdit}>{say('plugins.design.ui.editPhotos', 'Edit')}</button>
        {onShare ? <button type="button" className="dce-btn secondary" onClick={event => onShare(hostControlAnchor(event.currentTarget))}>{say('plugins.design.ui.share', 'Share')}</button> : null}
      </div> : null}
      <div className="dpa-scroll"><div className="dpa-page">
        {owner ? <p className="dpa-from">
          <span className="dce-av" style={{ background: designFace(owner, owner).color }} aria-hidden="true">{designFace(owner, owner).initials}</span>
          <span>{before}<b>{owner}</b>{after}</span>
        </p> : null}
        <h1>{question || props.title}</h1>
        <ul>
          {photos.map(photo => {
            const picture = <DesignFramePreview work={props.work} frameId={photo.frameId} modeId={props.work.frames[photo.frameId]?.modeId ?? null}
              resolveAsset={props.resolveAsset} fonts={props.fonts} height="100%" fit="cover" />;
            const on = ticked.has(photo.frameId);
            const showWhole = say('plugins.design.ui.showWholePhoto', 'Show whole photo: {title}', { title: photo.title });
            return <li key={photo.frameId} className={on ? 'on' : undefined}>
              <button type="button" className="dpa-photo" aria-pressed={on} aria-label={photo.title} onClick={() => toggle(photo.frameId)}>{picture}</button>
              {on ? <span className="dph-tick" aria-hidden="true"><DesignIcon name="check" size={15} /></span> : null}
              <button type="button" className="dpa-whole" aria-label={showWhole} title={showWhole} onClick={() => setWhole(photo)}><DesignIcon name="expand" size={13} /></button>
            </li>;
          })}
        </ul>
        <DesignForm onSubmit={() => void send()}>
          <textarea rows={2} value={text} readOnly={sending} aria-label={say('plugins.design.ui.yourAnswer', 'Your answer')}
            placeholder={question ? say('plugins.design.ui.yourAnswer', 'Your answer') : say('plugins.design.ui.writeAboutThem', 'Write something about them')}
            onChange={event => setText(event.currentTarget.value)} />
          <button type="submit" className="dce-btn primary" disabled={sending || !text.trim()}>
            {owner ? say('plugins.design.ui.sendTo', 'Send to {name}', { name: owner }) : say('plugins.design.ui.send', 'Send')}</button>
          {props.reader && owner ? <p className="dpa-who">{say('plugins.design.ui.signedInAnswer',
            'You’re signed in as {reader}. Your answer stands with these photos, and {name} can pass it on.', { reader: props.reader, name: owner })}</p> : null}
        </DesignForm>
        {answers.map(({ id, messages: [answer] }) => answer ? <div key={id} className="dpa-said">
          <span className="dce-av" style={{ background: answer.author.color }} aria-hidden="true">{answer.author.initials}</span>
          <span><b>{answer.author.name}</b><q>{answer.text}</q>
            <small>{(answer.marks ?? []).flatMap(mark => mark.kind === 'photo' ? [mark.title] : []).join(', ')}</small></span>
        </div> : null)}
      </div></div>
      {whole ? <WholePhoto title={whole.title} onClose={() => setWhole(null)}>
        <DesignFramePreview work={props.work} frameId={whole.frameId} modeId={props.work.frames[whole.frameId]?.modeId ?? null}
          resolveAsset={props.resolveAsset} fonts={props.fonts} height="100%" fit="contain" />
      </WholePhoto> : null}
    </div>
  );
}

function WholePhoto({ title, onClose, children }: Readonly<{ title: string; onClose: () => void; children: ReactNode }>) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="dpa-dialog" aria-label={title} onClose={onClose}>
    {children}
    <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.close', 'Close')} onClick={() => ref.current?.close()}><DesignIcon name="x" /></button>
  </dialog>;
}

const DESIGN_PHOTOS_ASK_CSS = `
.dpa-back{position:absolute;z-index:1;top:calc(12px + env(safe-area-inset-top,0px));left:12px}
.dpa-actions{position:absolute;z-index:1;top:calc(12px + env(safe-area-inset-top,0px));right:calc(12px + var(--dph-end,0px));display:flex;gap:8px}
.dpa-scroll{flex:1;min-height:0;overflow:auto;container-type:inline-size}
.dpa-page{box-sizing:border-box;max-width:640px;margin:0 auto;padding:calc(56px + env(safe-area-inset-top,0px)) 24px calc(80px + env(safe-area-inset-bottom,0px));text-align:center}
.dpa-from{display:flex;align-items:center;justify-content:center;gap:9px;margin:0;font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-medium)}
.dpa-from b{font-weight:var(--dce-semi)}
.dpa .dce-av{flex:none;width:28px;height:28px;border-radius:50%;font-size:11px;color:var(--dce-on-accent)}
.dpa h1{margin:18px 0 28px;font-size:32px;line-height:38px;letter-spacing:-.8px;font-weight:var(--dce-semi);text-wrap:balance;overflow-wrap:anywhere}
.dpa ul{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:0;padding:0;list-style:none}
.dpa li{position:relative;aspect-ratio:1;border-radius:10px;background:var(--dce-well);transition:box-shadow .16s}
.dpa li.on{box-shadow:0 0 0 2px var(--dce-base),0 0 0 4.5px var(--dce-text)}
.dpa-photo{position:absolute;inset:0;padding:0;border-radius:10px;overflow:hidden}
.dpa-photo>*{pointer-events:none}
.dpa-photo:focus-visible{outline:var(--dce-focus-w) solid var(--dce-mark);outline-offset:3px}
.dpa .dph-tick{position:absolute;right:8px;bottom:8px;width:26px;height:26px;border-radius:50%;background:#fff;color:#1d1815;display:grid;place-items:center;box-shadow:0 1px 4px rgba(0,0,0,.4);pointer-events:none}
.dpa-whole{position:absolute;top:0;right:0;width:44px;height:44px;display:grid;place-items:center;color:#fff}
.dpa-whole::before{content:'';position:absolute;inset:9px;border-radius:50%;background:rgba(0,0,0,.38)}
.dpa-whole:hover::before{background:rgba(0,0,0,.6)}
.dpa-whole svg{position:relative}
.dpa textarea{display:block;box-sizing:border-box;width:100%;margin-top:20px;border:0;border-radius:14px;padding:13px 16px;background:var(--dce-well);color:inherit;font:inherit;font-size:15px;line-height:22px;resize:none;field-sizing:content;min-height:70px}
.dpa form>.dce-btn{height:48px;margin-top:16px;padding:0 28px;border-radius:14px;font-size:15px}
.dpa-who{margin:14px 0 0;font-size:var(--dce-label-size);line-height:var(--dce-label-line);color:var(--dce-text2);text-wrap:balance}
.dpa-said{display:flex;gap:12px;margin-top:28px;text-align:left}
.dpa-said>span:last-child{min-width:0}
.dpa-said b{display:block;font-weight:var(--dce-semi)}
.dpa-said q{quotes:none;display:block;margin-top:2px;font-size:15px;line-height:22px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}
.dpa-said small{display:block;margin-top:4px;font-size:var(--dce-label-size);color:var(--dce-text2)}
.dpa-dialog{box-sizing:border-box;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:56px 24px 24px;border:0;background:var(--dce-base);color:inherit}
.dpa-dialog>.dce-ib{position:absolute;top:calc(8px + env(safe-area-inset-top,0px));right:12px;width:44px;height:44px}
@container (max-width:560px){.dpa-page{padding:calc(30px + env(safe-area-inset-top,0px)) 16px calc(64px + env(safe-area-inset-bottom,0px))}.may-edit .dpa-page{padding-top:calc(64px + env(safe-area-inset-top,0px))}.dpa-actions>.dce-btn::after{content:'';position:absolute;inset:-6px 0}.dpa-actions>.dce-btn{position:relative}.dpa h1{font-size:27px;line-height:33px}.dpa ul{grid-template-columns:repeat(2,1fr);gap:10px}.dpa form>.dce-btn{width:100%;justify-content:center}}
@media (prefers-reduced-motion:reduce){.dpa li{transition:none}}
`;
