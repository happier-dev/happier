// @vitest-environment jsdom
// @vitest-environment-options {"resources":"usable"}
import { readDesignHandoff } from './designMessages.js';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { describe, expect, it } from 'vitest';

import { DESIGN_ACTION_IDS, designActionName } from '../actions/designActionIds.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import {
  designAddedViewport,
  designCaptureAltText,
  designEditedViewport,
  designFormatRows,
  designMarkupHandoff,
  designSocialLaunch,
  designToggledViewports,
  designThemeModesWithDark,
} from './designWorkIntents.js';

const light = {
  id: 'light',
  name: 'Light',
  kind: 'light',
  tokens: { '--sc-background': '#FBF8F3', '--sc-accent': '#E2603A' },
} as const;

describe('Add Dark mode', () => {
  it('adds one Dark mode that starts from the light values, and nothing once a Dark mode exists', () => {
    const modes = designThemeModesWithDark({ themeModes: [light] });
    expect(modes).toEqual([
      light,
      { id: 'dark', name: 'Dark', kind: 'dark', tokens: light.tokens },
    ]);
    expect(designThemeModesWithDark({ themeModes: modes! })).toBeNull();
    expect(
      designThemeModesWithDark({
        themeModes: [{ ...light, id: 'dark', kind: 'custom' }],
      })?.at(-1)?.id,
    ).toBe('dark-2');
  });
});

describe('Formats', () => {
  const story = { id: 'social-story-reel', name: 'Story and Reel', width: 1080, height: 1920 };
  const custom = { id: 'poster', name: 'Poster', width: 1500, height: 2000 };

  it('adds a preset, removes an unpinned size, and keeps a size a frame is drawn in and the last size', () => {
    expect(designToggledViewports({ viewports: [custom], frames: {} }, story.id)).toEqual([custom, story]);
    expect(designToggledViewports({ viewports: [custom, story], frames: {} }, story.id)).toEqual([custom]);
    expect(designToggledViewports({ viewports: [custom], frames: {} }, custom.id)).toBeNull();
    expect(designToggledViewports({ viewports: [custom, story], frames: { card: { viewportId: 'poster' } } }, custom.id)).toBeNull();
    expect(designToggledViewports({ viewports: [custom], frames: {} }, 'unknown')).toBeNull();
  });

  it('gives every frame a size that came with one, and leaves it to that frame when turned off', () => {
    const frames = { page: {}, card: { viewportId: story.id } };
    const own = [custom, { ...story, frameOnly: true as const }];
    expect(designToggledViewports({ viewports: own, frames }, story.id)).toEqual([custom, story]);
    expect(designToggledViewports({ viewports: [custom, story], frames }, story.id)).toEqual(own);
    expect(designToggledViewports({ viewports: own, frames }, custom.id)).toBeNull();
    // A size of the Work's own that one frame uses keeps its row, so it can still be renamed and resized.
    const square = { id: 'square', name: 'Square', width: 1200, height: 1200, frameOnly: true as const };
    const work = { ...createPricingWork(), viewports: [custom, square] };
    const [first, second] = Object.values(work.frames);
    const pinned = { ...work, frames: { [first!.frameId]: { ...first!, viewportId: undefined }, [second!.frameId]: { ...second!, viewportId: 'square' } } };
    expect(designFormatRows(pinned).find(row => row.id === 'square')).toMatchObject({ on: false, kept: true });
    expect(designAddedViewport({ name: 'Post', width: 1200, height: 1200 })(pinned)).toEqual([custom, { id: 'square', name: 'Post', width: 1200, height: 1200 }]);
  });
});

describe('Custom sizes', () => {
  const poster = { id: 'poster', name: 'Poster', width: 1500, height: 2000 };
  const story = { id: 'social-story-reel', name: 'Story and Reel', width: 1080, height: 1920 };

  it('adds a size with an id that is free, edits only custom sizes, and ignores an incomplete size', () => {
    const work = { viewports: [poster, { ...poster, id: 'vp-1500x500' }], frames: {} };
    expect(designAddedViewport({ name: ' Banner ', width: 1500, height: 500 })(work)?.at(-1)).toEqual({
      id: 'vp-1500x500-2', name: 'Banner', width: 1500, height: 500 });
    expect(designAddedViewport({ name: 'Banner', width: 0, height: 500 })(work)).toBeNull();
    expect(designEditedViewport('poster', { name: 'Poster', width: 1600, height: 2000 })({ viewports: [poster], frames: {} }))
      .toEqual([{ ...poster, width: 1600 }]);
    expect(designEditedViewport('poster', poster)({ viewports: [poster], frames: {} })).toBeNull();
    expect(designEditedViewport(story.id, { ...story, width: 1 })({ viewports: [story], frames: {} })).toBeNull();
  });
});

describe('Draw → Send', () => {
  it('sends the note and each marked area to the configured Session', () => {
    const { actionId, input } = designMarkupHandoff({
      title: 'Launch card',
      artifactId: 'work-1',
      reference: { kind: 'artifact', serverId: 'home', artifactId: 'work-1' },
      note: ' Which headline reads better? ',
      redesignSessionId: 'preferred-redesign',
      image: { pngBase64: 'iVBORw0KGgo=', title: 'Launch card', revision: 7,
        frames: [{ frameId: 'hero', title: 'Hero', frameRevision: 3 }] },
      strokes: [
        {
          points: [
            [10, 20],
            [110, 60],
          ],
          width: 4,
        },
        { points: [], width: 4 },
      ],
    });
    expect(actionId).toBe('session.input.handoff');
    expect(input).toMatchObject({
      v: 1,
      sessionChoice: { kind: 'configured' },
      delivery: 'configured',
      defaults: { destination: { kind: 'existing', session: 'preferred-redesign' }, delivery: 'compose' },
      input: {
        text: `Feedback on "Launch card" (Design Work work-1), revision 7: Which headline reads better?\nFrames: Hero (hero, revision 3).\nMarked areas (x,y width×height in design pixels): 10,20 100×40.\nIf this asks for a change, propose it on this design with ${designActionName(DESIGN_ACTION_IDS.proposalsCreate)}; if it asks a question, answer it. Leave the project's code as it is.`,
        mediaSource: { kind: 'suppliedImage', pngBase64: 'iVBORw0KGgo=', name: expect.stringContaining('revision 7') },
      },
    });
  });

  it('opens a new Session draft whose text names the design and frames in words and carries their ids beside it', () => {
    const { input } = designMarkupHandoff({
      title: 'Launch card', artifactId: 'work-1', reference: { kind: 'artifact', serverId: 'home', artifactId: 'work-1' },
      note: 'Make it bigger', strokes: [],
      image: { pngBase64: 'iVBORw0KGgo=', title: 'Launch card', revision: 7, frames: [{ frameId: 'hero', title: 'Hero', frameRevision: 3 }] },
    });
    const handoff = SessionInputHandoffInputV1Schema.parse(input);
    expect(handoff.input.text).toBe('Feedback on "Launch card": Make it bigger\nFrames: Hero.');
    expect(handoff.defaults?.destination).toMatchObject({ kind: 'new', seed: { currentUiContext: {
      navigation: { title: 'Launch card · version 7' },
      entity: { kind: 'design-work', label: 'Launch card', reference: { artifactId: 'work-1' } },
      detail: { revision: 7, frames: [{ frameId: 'hero', frameRevision: 3 }] },
    } } });
  });
});

describe('Send to Social', () => {
  const revision = { headerVersion: 1, bodyVersion: 7 };
  const capture = {
    artifactRef: { serverId: 'home', artifactId: 'png-1', revision },
    digest: 'c'.repeat(64),
    byteSize: 1024,
    mime: 'image/png',
    placement: 'mounted',
    width: 1080,
    height: 1350,
  };

  it('drafts ALT from the visible headline and subhead through inline formatting', async () => {
    const alt = await designCaptureAltText({
      frameId: 'launch', frameRevision: 1, stylesheet: '.concealed { display:none }', styles: {},
      layerTree: importDesignHtml(
        '<span>Announcement</span><h1><strong>Launch card</strong><span class="concealed">hidden copy</span></h1>'
        + '<p><em>Available now.</em></p>',
      ),
    }, { viewport: { width: 1200, height: 630 }, signal: new AbortController().signal });
    expect(alt).toBe('Launch card. Available now.');
  });

  it('hands Social each saved capture with its reported digest and alt text', () => {
    expect(
      designSocialLaunch([
        { result: capture, altText: ' Launch card ' },
        { result: { ...capture, byteSize: 2048 } },
      ]),
    ).toEqual({
      compose: {
        draftId: expect.any(String),
        media: [
          {
            artifactId: 'png-1',
            artifactRevision: revision,
            sha256: 'c'.repeat(64),
            mimeType: 'image/png',
            size: 1024,
            altText: 'Launch card',
          },
          {
            artifactId: 'png-1',
            artifactRevision: revision,
            sha256: 'c'.repeat(64),
            mimeType: 'image/png',
            size: 2048,
          },
        ],
      },
    });
  });

  it('hands the post Design visual came from back with the images, and no text key without one', () => {
    expect(designSocialLaunch([{ result: capture }], { text: 'Lumen 1.43 ships today.', draftId: 'draft-1' })).toEqual({
      compose: {
        draftId: 'draft-1',
        text: 'Lumen 1.43 ships today.',
        media: [{ artifactId: 'png-1', artifactRevision: revision, sha256: 'c'.repeat(64), mimeType: 'image/png', size: 1024 }],
      },
    });
    expect(designSocialLaunch([{ result: capture }], { text: '  ' })).not.toHaveProperty('compose.text');
  });

  it('hands over nothing when a capture has no saved Artifact or no digest', () => {
    const { digest: _digest, ...undigested } = capture;
    expect(designSocialLaunch([{ result: undigested }])).toBeNull();
    expect(
      designSocialLaunch([
        { result: { ...capture, artifactRef: undefined, imageRef: {} } },
      ]),
    ).toBeNull();
    expect(designSocialLaunch([])).toBeNull();
  });
});

describe('Design handoff custody and new draft presentation', () => {
  it.each([
    [{ kind: 'authoringResult', result: { kind: 'opened', draftId: 'new-design', destination: 'newSession' } }, true, true],
    [{ kind: 'authoringResult', result: { kind: 'browser_tab_handoff_opened' } }, true, false],
    [{ kind: 'composed', destination: { kind: 'existing', session: { serverId: 'home', sessionId: 'existing' } } }, true, false],
    [{ kind: 'sendResult', session: { serverId: 'home', sessionId: 'existing' }, result: { status: 'accepted', localId: 'accepted' } }, true, false],
  ])('separates input custody from new-draft-opened for %j', (receipt, delivered, newDraftOpened) => {
    const result = readDesignHandoff(receipt);
    expect(result.delivered).toBe(delivered);
    expect(result.newDraftOpened === true).toBe(newDraftOpened);
  });
});
