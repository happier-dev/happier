package dev.happier.audio

/** The platform player behind one encoded sound. `pause` before the first `start` does nothing. */
internal interface EncodedAudioPlayer {
  fun start()
  fun pause()
  fun release()
}

/**
 * One encoded sound inside the audio session that is already configured. It never
 * asks for audio focus. Player callbacks, focus changes and module calls arrive on
 * different threads, so the lock decides which of them retires the player.
 */
internal class EncodedAudioPlayback(
  private val isSessionConfigured: () -> Boolean,
  private val isOutputPaused: () -> Boolean,
  private val emit: (playbackId: String, status: String, reason: String?) -> Unit,
) {
  private class Active(val playbackId: String, val player: EncodedAudioPlayer) {
    var paused = false
  }

  private val lock = Any()
  private var active: Active? = null

  fun start(
    playbackId: String,
    open: (onEnded: (status: String, reason: String?) -> Unit) -> EncodedAudioPlayer,
  ) {
    synchronized(lock) { active }?.let { end(it.playbackId, "replaced", "encoded_audio_replaced") }
    val next = Active(playbackId, open { status, reason -> end(playbackId, status, reason) })
    try {
      synchronized(lock) {
        if (!isSessionConfigured()) throw IllegalStateException("audio_session_not_configured")
        active = next
        applyOutput(next)
      }
    } catch (error: Throwable) {
      synchronized(lock) { if (active === next) active = null }
      next.player.release()
      throw error
    }
    emit(playbackId, "started", null)
  }

  fun setPaused(playbackId: String, paused: Boolean) {
    synchronized(lock) { active?.takeIf { it.playbackId == playbackId }?.paused = paused }
    applyOutput()
  }

  /** Follows the pause of the caller and the audio focus of the session. */
  fun applyOutput() {
    var failed: Active? = null
    synchronized(lock) {
      val current = active ?: return
      try {
        applyOutput(current)
      } catch (_: Throwable) {
        failed = current
      }
    }
    failed?.let { end(it.playbackId, "failed", "encoded_audio_player_error") }
  }

  private fun applyOutput(current: Active) {
    if (current.paused || isOutputPaused()) current.player.pause() else current.player.start()
  }

  /** Ends the named sound, or whatever plays, without an event. */
  fun stop(playbackId: String? = null) {
    retire(playbackId)
  }

  private fun end(playbackId: String, status: String, reason: String?) {
    if (retire(playbackId)) emit(playbackId, status, reason)
  }

  private fun retire(playbackId: String?): Boolean {
    val retired = synchronized(lock) {
      active?.takeIf { playbackId == null || it.playbackId == playbackId }?.also { active = null }
    } ?: return false
    retired.player.release()
    return true
  }
}
