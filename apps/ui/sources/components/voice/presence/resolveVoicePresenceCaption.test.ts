import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';

const previousLanguage = getPreferredLanguage();
beforeEach(async () => {
  await preloadTranslations('en');
  setPreferredLanguageFromSettings('en');
});
afterEach(() => setPreferredLanguageFromSettings(previousLanguage));

const { resolveVoiceCompactLine, resolveVoicePresenceCaption } =
  await import('./resolveVoicePresenceCaption');

const base = { live: true, muted: false, captionLabel: '' } as const;

describe('Voice presence captions for a bound Session target', () => {
  it('leaves ending to the status word, ahead of mute, Session attention and the previous transcript', () => {
    const voice = { ...base, surfaceState: 'ending', statusWord: t('voiceAssistant.ending'), muted: true, statusCell: 'needs_you' } as const;
    expect(resolveVoicePresenceCaption(voice)).toBe(t('voiceAssistant.ending'));
    expect(resolveVoiceCompactLine(voice, 'Earlier reply', 'Release captain')).toBeNull();
  });
  it('says that the Home cannot be reached for as long as a call waits for it', () => {
    const voice = { ...base, surfaceState: 'connecting', homeUnreachable: "Can't reach Studio" } as const;
    expect(resolveVoicePresenceCaption(voice, 'Release captain')).toBe("Can't reach Studio");
    expect(resolveVoiceCompactLine(voice, 'Earlier reply', 'Release captain')).toEqual({ kind: 'caption', text: "Can't reach Studio" });
  });
  it('captions the call state, not "Talking to", on the target Session\'s own page before anything is said', () => {
    const voice = { ...base, surfaceState: 'speaking' } as const;
    expect(resolveVoiceCompactLine(voice, null, 'Release captain', { targetOnScreen: true }))
      .toEqual({ kind: 'caption', text: t('voicePresence.captions.speaking') });
    expect(resolveVoiceCompactLine(voice, null, 'Release captain'))
      .toEqual({ kind: 'caption', text: t('sessionVoice.talkingTo', { name: 'Release captain' }) });
  });
  it('keeps a connected call phase-neutral and captions the actual microphone state', () => {
    const voice = { ...base, surfaceState: 'live', captionLabel: t('voiceSurface.a11y.microphoneInactive') } as const;
    expect(resolveVoicePresenceCaption(voice)).toBe(voice.captionLabel);
    expect(resolveVoicePresenceCaption({ ...voice, muted: true })).toBe(t('voicePresence.captions.muted'));
  });

  it.each(['error', 'permission_required'] as const)('keeps %s recovery ahead of the saved mute preference', (surfaceState) => {
    const voice = { ...base, muted: true, surfaceState, captionLabel: 'Playback failed. Try again.' };
    expect(resolveVoicePresenceCaption(voice)).toBe(voice.captionLabel);
    expect(resolveVoiceCompactLine(voice, 'Earlier reply', 'Release captain'))
      .toEqual({ kind: 'caption', text: voice.captionLabel });
  });

  it('renders a listening recovery notice through the existing caption on both placements', () => {
    const notice = t('voice.readiness.voice_capture_recovered');
    const voice = { ...base, surfaceState: 'listening', failureMessage: notice } as const;
    expect(resolveVoicePresenceCaption(voice)).toBe(notice);
    expect(resolveVoiceCompactLine(voice, 'Earlier reply', 'Release captain')).toEqual({ kind: 'caption', text: notice });
    expect(resolveVoicePresenceCaption({ ...voice, muted: true })).toBe(t('voicePresence.captions.muted'));
  });

  it('shows the no-speech notice ahead of the last words while push-to-talk is idle', () => {
    const notice = t('voiceAssistant.dictationNoSpeech');
    const voice = { ...base, surfaceState: 'live', failureMessage: notice } as const;
    expect(resolveVoicePresenceCaption(voice)).toBe(notice);
    expect(resolveVoiceCompactLine(voice, 'Earlier reply')).toEqual({ kind: 'caption', text: notice });
  });

  it('tells the person to press Send only while the call is waiting for it, ahead of the last words', () => {
    const waiting = { ...base, surfaceState: 'listening', awaitingSend: true } as const;
    expect(resolveVoicePresenceCaption(waiting)).toBe(t('voicePresence.captions.listeningSend'));
    expect(resolveVoiceCompactLine(waiting, 'Earlier reply', 'Release captain'))
      .toEqual({ kind: 'caption', text: t('voicePresence.captions.listeningSend') });
    expect(resolveVoicePresenceCaption({ ...waiting, awaitingSend: false })).toBe(t('voicePresence.captions.listening'));
  });

  it('says while connecting that Voice does not listen yet, ahead of reading the instructions of a Session', () => {
    expect(
      resolveVoicePresenceCaption(
        { ...base, surfaceState: 'connecting' },
        'Release captain',
      ),
    ).toBe(joinHappierFacts(t('voicePresence.captions.connecting'), t('sessionVoice.preparing', { name: 'Release captain' })));
    expect(
      resolveVoicePresenceCaption(
        { ...base, surfaceState: 'connecting' },
        null,
      ),
    ).toBe(t('voicePresence.captions.connecting'));
    // Muted still wins over the target's preparation line.
    expect(
      resolveVoicePresenceCaption(
        { ...base, muted: true, surfaceState: 'connecting' },
        'Release captain',
      ),
    ).toBe(t('voicePresence.captions.muted'));
  });

  it('names the target as the compact line while nothing has been said, and keeps the last words once spoken', () => {
    expect(
      resolveVoiceCompactLine(
        { ...base, surfaceState: 'speaking' },
        null,
        'Release captain',
      ),
    ).toEqual({
      kind: 'caption',
      text: t('sessionVoice.talkingTo', { name: 'Release captain' }),
    });
    expect(
      resolveVoiceCompactLine(
        { ...base, surfaceState: 'speaking' },
        'Almost ready.',
        'Release captain',
      ),
    ).toEqual({ kind: 'transcript', text: 'Almost ready.' });
    // Global mode keeps the state's own caption; no target chip, no "Global" label.
    expect(
      resolveVoiceCompactLine(
        { ...base, surfaceState: 'speaking' },
        null,
        null,
      ),
    ).toEqual({ kind: 'caption', text: t('voicePresence.captions.speaking') });
  });

  it('captions a call that needs you with the decision it waits on, not the phase it is in', () => {
    // A request arrives while Voice is still thinking: the word says Needs you, so the caption
    // cannot say "Working out an answer" beneath it.
    const voice = { ...base, surfaceState: 'thinking', statusCell: 'needs_you' } as const;
    expect(resolveVoicePresenceCaption(voice)).toBe(t('voicePresence.captions.needsYou'));
    expect(resolveVoiceCompactLine(voice, null, null)).toEqual({ kind: 'caption', text: t('voicePresence.captions.needsYou') });
    // Mute keeps its own button; only this line can say that something waits for the person.
    expect(resolveVoicePresenceCaption({ ...voice, muted: true })).toBe(t('voicePresence.captions.needsYou'));
  });

  it('names an ended call\'s target plainly instead of saying Voice is still talking to it', () => {
    expect(
      resolveVoiceCompactLine(
        { ...base, live: false, surfaceState: 'idle' },
        null,
        'Release captain',
      ),
    ).toEqual({ kind: 'caption', text: 'Release captain' });
  });

  it('leaves the sentence to the card where a failure has its own short word', () => {
    const reason = t('settingsVoice.local.machineErrors.voice_in_use');
    const failed = { live: false, muted: false, surfaceState: 'error', captionLabel: reason } as const;
    const inUse = { ...failed, publicPresentation: { failureTitle: t('voice.readiness.short.voiceInUse') } };
    expect(resolveVoiceCompactLine(inUse, 'Earlier reply', 'Release captain')).toBeNull();
    expect(resolveVoicePresenceCaption(inUse)).toBe(reason);
    // Without one the word is only "Error", so the reason stays beside it.
    expect(resolveVoiceCompactLine(failed, null)).toEqual({ kind: 'caption', text: reason });
  });

  it('keeps unavailable-input guidance visible while Thinking instead of the previous transcript', () => {
    expect(resolveVoiceCompactLine({ ...base, surfaceState: 'thinking', canCommitInput: false }, 'Previous reply.', 'Release captain'))
      .toEqual({ kind: 'caption', text: t('voicePresence.captions.thinkingInputUnavailable') });
    expect(resolveVoiceCompactLine({ ...base, surfaceState: 'thinking', canCommitInput: true }, 'Previous reply.'))
      .toEqual({ kind: 'transcript', text: 'Previous reply.' });
    // A call that still hears the person never asks them to wait before talking.
    const hearing = { ...base, surfaceState: 'thinking', canCommitInput: false, capturing: true } as const;
    expect(resolveVoicePresenceCaption(hearing)).toBe(t('voicePresence.captions.thinking'));
    expect(resolveVoiceCompactLine(hearing, 'Previous reply.')).toEqual({ kind: 'transcript', text: 'Previous reply.' });
  });
});
