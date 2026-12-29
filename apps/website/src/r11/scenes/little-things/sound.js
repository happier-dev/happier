// The App's twelve notification sounds (apps/ui/sources/assets/sounds). Nothing is fetched and nothing plays before somebody presses something.
export const SOUNDS = [['soft', 'Soft'], ['urgent', 'Urgent'], ['drop', 'Drop'], ['chime', 'Chime'], ['chord', 'Chord'], ['swell', 'Swell'], ['glow', 'Glow'], ['flutter', 'Flutter'], ['pop', 'Pop'], ['blip', 'Blip'], ['tap', 'Tap'], ['ping', 'Ping']];

const files = new Map(); let audio = null, playing = null;
/** Play one of them, from a press. `alone` stops what is still ringing; `rate` bends it a little, so ten bubbles in a row don't sound like a machine. */
export async function play(id, { rate = 1, gain = 0.8, alone = false } = {}) {
  const Audio = window.AudioContext ?? window.webkitAudioContext; if (!Audio) return;
  try {
    audio ??= new Audio(); if (audio.state === 'suspended') await audio.resume();
    if (!files.has(id)) files.set(id, fetch(`/r11/media/little-things/sounds/${id}.mp3`).then((r) => r.arrayBuffer()).then((b) => audio.decodeAudioData(b)));
    const from = audio.createBufferSource(), level = audio.createGain(); from.buffer = await files.get(id); from.playbackRate.value = rate; level.gain.value = gain;
    if (alone) { playing?.stop(); playing = from; }
    from.connect(level).connect(audio.destination); from.start();
  } catch { files.delete(id); } // no sound: the scene still says what happens
}
