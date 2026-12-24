package dev.happier.audio

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.net.Uri
import android.os.Build
import android.util.Base64
import java.util.UUID
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal class AudioCaptureStopSignal {
  private val lock = Any()
  private var stopped = false
  private var terminalClaimed = false

  fun requestStop() {
    synchronized(lock) {
      stopped = true
    }
  }

  fun isStopRequested(): Boolean = synchronized(lock) { stopped }

  fun claimTerminal(): Boolean = synchronized(lock) {
    if (stopped || terminalClaimed) return@synchronized false
    terminalClaimed = true
    true
  }
}

internal class AudioPlaybackStopSignal {
  private val lock = Any()
  private var stopped = false

  fun requestStop() {
    synchronized(lock) {
      stopped = true
    }
  }

  fun isStopRequested(): Boolean = synchronized(lock) { stopped }
}

internal fun captureTerminalReasonForReadResult(read: Int): String? = when {
  read == AudioRecord.ERROR_DEAD_OBJECT -> "dead_object"
  read < 0 -> "read_error"
  else -> null
}

internal enum class AudioCaptureAecRequest {
  OFF,
  PREFERRED,
  REQUIRED,
}

internal data class AudioCaptureStartResult<T>(
  val capture: T,
  val aecActive: Boolean,
)

internal enum class AudioPlaybackFocusAction {
  NONE,
  PAUSE,
  RESUME,
}

/**
 * Owns only the native PCM output's response to Android audio focus. Capture
 * lifecycle remains with the audio-session coordinator and its JS bridge.
 */
internal class AudioPlaybackFocusController {
  private var outputPaused = false
  private var permanentFocusLoss = false

  @Synchronized
  fun onFocusChange(change: Int): AudioPlaybackFocusAction = when (change) {
    AudioManager.AUDIOFOCUS_GAIN -> {
      if (permanentFocusLoss) AudioPlaybackFocusAction.NONE else resumeOutput()
    }
    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> pauseOutput()
    // The JS/native PCM gain owner applies the shared duck policy. Keep the
    // AudioTrack running here so CAN_DUCK stays audible at that canonical gain.
    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> AudioPlaybackFocusAction.NONE
    AudioManager.AUDIOFOCUS_LOSS -> {
      permanentFocusLoss = true
      pauseOutput()
    }
    else -> AudioPlaybackFocusAction.NONE
  }

  @Synchronized
  fun onFocusRequestGranted(): AudioPlaybackFocusAction {
    permanentFocusLoss = false
    return resumeOutput()
  }

  @Synchronized
  fun isOutputPaused(): Boolean = outputPaused

  @Synchronized
  fun clear() {
    outputPaused = false
    permanentFocusLoss = false
  }

  private fun pauseOutput(): AudioPlaybackFocusAction {
    if (outputPaused) return AudioPlaybackFocusAction.NONE
    outputPaused = true
    return AudioPlaybackFocusAction.PAUSE
  }

  private fun resumeOutput(): AudioPlaybackFocusAction {
    if (!outputPaused) return AudioPlaybackFocusAction.NONE
    outputPaused = false
    return AudioPlaybackFocusAction.RESUME
  }
}

private class ActivePlayback(
  val streamId: String,
  val generation: Int,
  val track: AudioTrack,
  val sampleRate: Int,
  val bytesPerFrame: Int,
  val stopSignal: AudioPlaybackStopSignal,
) {
  val pendingOutput = PcmPlaybackQueue()
  var queuedFrames: Long = 0
  var playedFrames: Long = 0
  var lastPlaybackHeadPosition: Long = 0
  var pausedForTransientFocusLoss: Boolean = false
  var monitorThread: Thread? = null
}

internal class AudioSessionOwnershipGate {
  var isConfigured: Boolean = false
    private set

  fun markConfigured() {
    isConfigured = true
  }

  fun clear() {
    isConfigured = false
  }

  fun requireCaptureConfigured() {
    if (!isConfigured) throw IllegalStateException("audio_session_not_configured")
  }
}

internal class AudioCaptureStartAdmission(
  private val audioSessionOwnership: AudioSessionOwnershipGate
) {
  fun <T> run(startAudioRecordSideEffects: () -> T): T {
    audioSessionOwnership.requireCaptureConfigured()
    return startAudioRecordSideEffects()
  }

  fun <T> run(
    aec: AudioCaptureAecRequest,
    startCapture: () -> T,
    activateAec: () -> Boolean,
  ): AudioCaptureStartResult<T> {
    audioSessionOwnership.requireCaptureConfigured()
    val capture = startCapture()
    val aecActive = when (aec) {
      AudioCaptureAecRequest.OFF -> false
      AudioCaptureAecRequest.PREFERRED -> try {
        activateAec()
      } catch (_: Throwable) {
        // Preferred processing is a capability enhancement, not capture
        // admission authority. Device/vendor AudioEffect failures must leave
        // the already-started capture usable with truthful degraded state.
        false
      }
      AudioCaptureAecRequest.REQUIRED -> try {
        activateAec()
      } catch (error: Throwable) {
        throw IllegalStateException("aec_unavailable", error)
      }
    }
    if (aec == AudioCaptureAecRequest.REQUIRED && !aecActive) {
      throw IllegalStateException("aec_unavailable")
    }
    return AudioCaptureStartResult(capture, aecActive)
  }
}

internal fun routeNameForDeviceType(type: Int): String = when (type) {
  AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "bluetooth"
  AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET -> "wired"
  AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
  AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
  else -> "unknown"
}

class HappierAudioStreamNativeModule : Module() {
  private var activeStreamId: String? = null
  private var activeCaptureGeneration: Int = 0
  private var record: AudioRecord? = null
  private var thread: Thread? = null
  private var stopSignal: AudioCaptureStopSignal? = null
  private var audioManager: AudioManager? = null
  private var audioSessionGeneration: Int = 0
  private var foregroundServiceContext: Context? = null
  private var foregroundServiceStartRequestId: String? = null
  private var foregroundServiceStartGeneration: Int = 0
  private var foregroundServiceStartCompletion: ((Result<Unit>) -> Unit)? = null
  private var voiceForegroundServiceActive = false
  private val audioSessionOwnership = AudioSessionOwnershipGate()
  private val captureStartAdmission = AudioCaptureStartAdmission(audioSessionOwnership)
  private val priorAudioSessionState = AudioSessionPriorState()
  private var captureAecRequest = AudioCaptureAecRequest.OFF
  private var activeAec: AcousticEchoCanceler? = null
  private var activeNoiseSuppressor: NoiseSuppressor? = null
  private var focusRequest: AudioFocusRequest? = null
  private var focusListener: AudioManager.OnAudioFocusChangeListener? = null
  private var deviceCallback: AudioDeviceCallback? = null
  private var communicationDeviceChangedListener: AudioManager.OnCommunicationDeviceChangedListener? = null
  private val playbackLock = ReentrantLock()
  private val playbackCondition = playbackLock.newCondition()
  private var activePlayback: ActivePlayback? = null
  private val playbackFocus = AudioPlaybackFocusController()
  private val encodedPlayback = EncodedAudioPlayback(
    isSessionConfigured = { audioSessionOwnership.isConfigured },
    isOutputPaused = playbackFocus::isOutputPaused,
    emit = { playbackId, status, reason ->
      try {
        sendEvent(
          "encodedAudioPlayback",
          listOfNotNull("playbackId" to playbackId, "status" to status, reason?.let { "reason" to it }).toMap(),
        )
      } catch (_: Throwable) {
        // A bridge teardown has no remaining output observer.
      }
    },
  )

  private fun emitAudioSessionEvent(kind: String, values: Map<String, Any> = emptyMap(), generation: Int = audioSessionGeneration) {
    sendEvent("voiceAudioSessionEvent", values + mapOf("generation" to generation, "kind" to kind))
  }

  private fun routeName(manager: AudioManager): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return "unknown"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      manager.communicationDevice?.let { return routeNameForDeviceType(it.type) }
    }
    @Suppress("DEPRECATION")
    if (manager.isBluetoothScoOn) return "bluetooth"
    @Suppress("DEPRECATION")
    if (manager.isSpeakerphoneOn) return "speaker"
    val outputs = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    outputs.firstOrNull { routeNameForDeviceType(it.type) == "wired" }
      ?.let { return "wired" }
    outputs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
      ?.let { return "earpiece" }
    return outputs.firstOrNull()?.let { routeNameForDeviceType(it.type) } ?: "unknown"
  }

  private fun removeRouteCallbacks(manager: AudioManager) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      deviceCallback?.let { manager.unregisterAudioDeviceCallback(it) }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      communicationDeviceChangedListener?.let { manager.removeOnCommunicationDeviceChangedListener(it) }
    }
    deviceCallback = null
    communicationDeviceChangedListener = null
  }

  private fun ensureRouteCallbacks(context: Context, manager: AudioManager, generation: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    removeRouteCallbacks(manager)
    val callback = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
        emitAudioSessionEvent("route_changed", mapOf("route" to routeName(manager)), generation)
      }

      override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
        emitAudioSessionEvent("route_changed", mapOf("route" to routeName(manager)), generation)
      }
    }
    manager.registerAudioDeviceCallback(callback, null)
    deviceCallback = callback
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val communicationListener = AudioManager.OnCommunicationDeviceChangedListener {
        emitAudioSessionEvent("route_changed", mapOf("route" to routeName(manager)), generation)
      }
      manager.addOnCommunicationDeviceChangedListener(context.mainExecutor, communicationListener)
      communicationDeviceChangedListener = communicationListener
    }
  }

  @Suppress("DEPRECATION")
  private fun capturePriorAudioSessionState(manager: AudioManager) {
    priorAudioSessionState.captureIfAbsent(AndroidAudioSessionState(
      mode = manager.mode,
      speakerphoneOn = manager.isSpeakerphoneOn,
      bluetoothScoOn = manager.isBluetoothScoOn,
      communicationDeviceId = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        manager.communicationDevice?.id
      } else {
        null
      }
    ))
  }

  @Suppress("DEPRECATION")
  private fun restorePriorAudioSessionState(manager: AudioManager, previous: AndroidAudioSessionState) {
    manager.mode = previous.mode
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val previousDevice = previous.communicationDeviceId?.let { deviceId ->
        manager.availableCommunicationDevices.firstOrNull { it.id == deviceId }
      }
      if (previousDevice != null) {
        if (!manager.setCommunicationDevice(previousDevice)) {
          throw IllegalStateException("audio_route_restore_failed")
        }
      } else {
        manager.clearCommunicationDevice()
      }
      return
    }

    manager.isSpeakerphoneOn = previous.speakerphoneOn
    if (previous.bluetoothScoOn) {
      manager.startBluetoothSco()
      manager.isBluetoothScoOn = true
    } else {
      manager.isBluetoothScoOn = false
      manager.stopBluetoothSco()
    }
  }

  private fun requestAudioFocus(manager: AudioManager, generation: Int) {
    val listener = AudioManager.OnAudioFocusChangeListener { change ->
      handleAudioFocusChange(change, generation)
    }
    focusListener = listener
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        )
        .setOnAudioFocusChangeListener(listener)
        .setWillPauseWhenDucked(true)
        .build()
      val result = manager.requestAudioFocus(request)
      if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw IllegalStateException("audio_focus_denied")
      focusRequest = request
    } else {
      @Suppress("DEPRECATION")
      val result = manager.requestAudioFocus(listener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
      if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw IllegalStateException("audio_focus_denied")
    }
    // A newly granted request authorizes the retained shared PCM player to
    // resume, including after a prior permanent focus loss.
    applyPlaybackFocusAction(playbackFocus.onFocusRequestGranted())
    // Request success does not reliably produce a callback. Reconcile the
    // current generation so the JS capture owner can clear a prior transient
    // focus suspension without accepting a late callback from an abandoned
    // request.
    emitAudioSessionEvent("focus_changed", mapOf("state" to "gained"), generation)
  }

  private fun abandonAudioFocus(manager: AudioManager) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      focusRequest?.let { manager.abandonAudioFocusRequest(it) }
    } else {
      @Suppress("DEPRECATION")
      focusListener?.let { manager.abandonAudioFocus(it) }
    }
    focusRequest = null
    focusListener = null
  }

  private fun requireMicrophonePermission(context: Context) {
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
      && context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
    ) {
      throw IllegalStateException("microphone_permission_required")
    }
  }

  /**
   * This is intentionally driven only by the aggregate coordinator's applied
   * configuration. The foreground service provides Android background delivery;
   * it does not own conversation state, provider choice, or session teardown.
   */
  @Synchronized
  private fun synchronizeVoiceForegroundService(
    context: Context,
    mode: String,
    input: Boolean,
    generation: Int,
    onSettled: (Result<Unit>) -> Unit,
  ) {
    if (requiresVoiceForegroundService(mode, input)) {
      // A service start is aggregate process state. If the coordinator applies
      // a newer generation while Android is still starting it, any failure
      // belongs to that newest configuration rather than the retired request.
      foregroundServiceStartGeneration = generation
      if (voiceForegroundServiceActive) {
        onSettled(Result.success(Unit))
      } else if (foregroundServiceStartRequestId == null) {
        requireMicrophonePermission(context)
        val requestId = UUID.randomUUID().toString()
        foregroundServiceStartRequestId = requestId
        foregroundServiceContext = context
        foregroundServiceStartCompletion = onSettled
        HappierVoiceAudioForegroundService.start(context, requestId) { result ->
          val completion = synchronized(this@HappierAudioStreamNativeModule) {
            if (foregroundServiceStartRequestId != requestId) return@synchronized null
            val settledGeneration = foregroundServiceStartGeneration
            foregroundServiceStartRequestId = null
            foregroundServiceStartGeneration = 0
            val pendingCompletion = foregroundServiceStartCompletion
            foregroundServiceStartCompletion = null
            if (result.isSuccess) {
              voiceForegroundServiceActive = true
            } else {
              voiceForegroundServiceActive = false
              foregroundServiceContext = null
              // The aggregate session was admitted only provisionally. If
              // Android cannot establish foreground microphone delivery,
              // retire this exact audio graph instead of claiming background
              // safety.
              emitAudioSessionEvent(
                "audio_graph_terminal",
                mapOf("reason" to "configuration_unrecoverable"),
                settledGeneration,
              )
            }
            pendingCompletion
          }
          completion?.invoke(result)
        }
      }
      return
    }
    stopVoiceForegroundService()
    onSettled(Result.success(Unit))
  }

  @Synchronized
  private fun stopVoiceForegroundService() {
    foregroundServiceStartRequestId?.let { requestId ->
      HappierVoiceAudioForegroundService.cancelPendingStart(requestId)
    }
    if (voiceForegroundServiceActive || foregroundServiceStartRequestId != null) {
      foregroundServiceContext?.let { context ->
        HappierVoiceAudioForegroundService.stop(context)
      }
    }
    foregroundServiceStartRequestId = null
    foregroundServiceStartGeneration = 0
    val pendingCompletion = foregroundServiceStartCompletion
    foregroundServiceStartCompletion = null
    voiceForegroundServiceActive = false
    foregroundServiceContext = null
    pendingCompletion?.invoke(Result.failure(IllegalStateException("foreground_service_start_cancelled")))
  }

  private fun configureAudioSession(params: Map<String, Any>): Map<String, Any> {
    val generation = (params["generation"] as? Number)?.toInt() ?: 0
    @Suppress("UNCHECKED_CAST")
    val configuration = params["configuration"] as? Map<String, Any>
      ?: throw IllegalArgumentException("configuration_required")
    val mode = configuration["mode"] as? String ?: "dictation"
    val input = configuration["input"] as? Boolean ?: false
    val output = configuration["output"] as? Boolean ?: false
    val aec = configuration["aec"] as? String ?: "off"
    val context = appContext.reactContext?.applicationContext
      ?: throw IllegalStateException("react_context_unavailable")
    val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    capturePriorAudioSessionState(manager)
    if (audioSessionOwnership.isConfigured) abandonAudioFocus(manager)
    // Record ownership before operations that may throw so the coordinator's
    // rollback restore can unwind a partially-applied mode/focus change.
    audioManager = manager
    audioSessionGeneration = generation
    audioSessionOwnership.markConfigured()
    manager.mode = if (mode == "conversation") AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_NORMAL
    if (output) {
      requestAudioFocus(manager, generation)
    } else {
      playbackFocus.clear()
      // This generation deliberately owns no output focus, so any capture
      // suspension caused by an earlier output generation is no longer valid.
      emitAudioSessionEvent("focus_changed", mapOf("state" to "not_required"), generation)
    }
    ensureRouteCallbacks(context, manager, generation)
    val aecAvailable = AcousticEchoCanceler.isAvailable()
    captureAecRequest = if (mode == "conversation" && aecAvailable) {
      when (aec) {
        "required" -> AudioCaptureAecRequest.REQUIRED
        "preferred" -> AudioCaptureAecRequest.PREFERRED
        else -> AudioCaptureAecRequest.OFF
      }
    } else {
      AudioCaptureAecRequest.OFF
    }
    return mapOf(
      "generation" to generation,
      "aecAvailable" to aecAvailable,
      "aecActive" to false,
      "route" to routeName(manager)
    )
  }

  /**
   * Android audio effects are vendor implementations and may throw while they
   * are created or enabled. Keep each effect's resource custody local so a
   * failed optional effect cannot leak or terminate an otherwise valid
   * preferred capture. The admission owner above remains responsible for
   * turning an AEC failure into a fail-closed result when AEC is required.
   */
  private fun activateCaptureAudioEffects(audioRecord: AudioRecord): Boolean {
    val aec = try {
      AcousticEchoCanceler.create(audioRecord.audioSessionId)?.let { effect ->
        try {
          effect.enabled = true
          effect
        } catch (error: Throwable) {
          effect.release()
          throw error
        }
      }
    } catch (error: Throwable) {
      activeAec = null
      throw error
    }
    activeAec = aec

    // Noise suppression is not part of the required-AEC admission contract.
    // A broken implementation degrades only that optional enhancement.
    activeNoiseSuppressor = try {
      NoiseSuppressor.create(audioRecord.audioSessionId)?.let { effect ->
        try {
          effect.enabled = true
          effect
        } catch (_: Throwable) {
          effect.release()
          null
        }
      }
    } catch (_: Throwable) {
      null
    }

    return aec?.enabled == true
  }

  private fun restoreAudioSession(generation: Int) {
    if (generation < audioSessionGeneration) return
    val wasConfigured = audioSessionOwnership.isConfigured
    stopVoiceForegroundService()
    stopActive()
    val manager = audioManager
    if (manager != null) {
      abandonAudioFocus(manager)
      removeRouteCallbacks(manager)
      priorAudioSessionState.get()?.let { restorePriorAudioSessionState(manager, it) }
    }
    priorAudioSessionState.clear()
    audioManager = null
    audioSessionGeneration = generation
    audioSessionOwnership.clear()
    // After the session is cleared, so a start on another thread is refused or retired here.
    encodedPlayback.stop()
    playbackFocus.clear()
    captureAecRequest = AudioCaptureAecRequest.OFF
    if (wasConfigured) emitAudioSessionEvent("restoration_completed")
  }

  private fun handleAudioFocusChange(change: Int, generation: Int) {
    // An abandoned request can report late. The JS coordinator already fences
    // event delivery, but the native player must also reject stale side effects.
    if (generation != audioSessionGeneration || !audioSessionOwnership.isConfigured) return
    when (change) {
      AudioManager.AUDIOFOCUS_GAIN -> {
        applyPlaybackFocusAction(playbackFocus.onFocusChange(change))
        emitAudioSessionEvent("focus_changed", mapOf("state" to "gained"), generation)
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
        applyPlaybackFocusAction(playbackFocus.onFocusChange(change))
        emitAudioSessionEvent("focus_changed", mapOf("state" to "lost_transient"), generation)
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
        // Ducking is a gain policy owned by the JS/native PCM bridge. Do not
        // also pause this AudioTrack; true transient loss remains the pause path.
        emitAudioSessionEvent("focus_duckable", generation = generation)
      }
      AudioManager.AUDIOFOCUS_LOSS -> {
        applyPlaybackFocusAction(playbackFocus.onFocusChange(change))
        emitAudioSessionEvent("focus_changed", mapOf("state" to "lost_permanent"), generation)
      }
    }
  }

  private fun applyPlaybackFocusAction(action: AudioPlaybackFocusAction) {
    when (action) {
      AudioPlaybackFocusAction.PAUSE -> pauseActivePlaybackForTransientFocusLoss()
      AudioPlaybackFocusAction.RESUME -> resumeActivePlaybackAfterTransientFocusLoss()
      AudioPlaybackFocusAction.NONE -> return
    }
    encodedPlayback.applyOutput()
  }

  private fun pauseActivePlaybackForTransientFocusLoss() {
    var playbackFailure: ActivePlayback? = null
    playbackLock.withLock {
      val playback = activePlayback ?: return@withLock
      if (playback.pausedForTransientFocusLoss) return@withLock
      playback.pausedForTransientFocusLoss = true
      try {
        playback.track.pause()
      } catch (_: Throwable) {
        playbackFailure = playback
      }
    }
    playbackFailure?.let { terminatePlayback(it, "player_error") }
  }

  private fun resumeActivePlaybackAfterTransientFocusLoss() {
    var playbackFailure: ActivePlayback? = null
    playbackLock.withLock {
      val playback = activePlayback ?: return@withLock
      if (!playback.pausedForTransientFocusLoss) return@withLock
      playback.pausedForTransientFocusLoss = false
      try {
        playback.track.play()
        playbackCondition.signalAll()
      } catch (_: Throwable) {
        playbackFailure = playback
      }
    }
    playbackFailure?.let { terminatePlayback(it, "player_error") }
  }

  /** A local file as call audio: it follows the route of the call and requests no audio focus. */
  private fun openEncodedAudioPlayer(
    path: String,
    onEnded: (status: String, reason: String?) -> Unit,
  ): EncodedAudioPlayer {
    val player = MediaPlayer()
    try {
      player.setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
      )
      player.setOnCompletionListener { onEnded("finished", null) }
      player.setOnErrorListener { _, _, _ ->
        onEnded("failed", "encoded_audio_player_error")
        true
      }
      player.setDataSource(path)
      player.prepare()
    } catch (error: Throwable) {
      player.release()
      throw error
    }
    return object : EncodedAudioPlayer {
      override fun start() = player.start()
      override fun pause() { if (player.isPlaying) player.pause() }
      override fun release() = player.release()
    }
  }

  private fun playbackIdentityMatches(
    playback: ActivePlayback,
    streamId: String,
    generation: Int,
  ): Boolean {
    return activeStreamId == streamId
      && activeCaptureGeneration == generation
      && playback.streamId == streamId
      && playback.generation == generation
  }

  private fun emitPlaybackEvent(name: String, playback: ActivePlayback, values: Map<String, Any> = emptyMap()) {
    try {
      sendEvent(
        name,
        values + mapOf(
          "streamId" to playback.streamId,
          "generation" to playback.generation,
        )
      )
    } catch (_: Throwable) {
      // A bridge teardown has no remaining output observer.
    }
  }

  private fun updatePlaybackProgressLocked(playback: ActivePlayback): Boolean {
    val head = playback.track.playbackHeadPosition.toLong() and 0xffffffffL
    val delta = if (head >= playback.lastPlaybackHeadPosition) {
      head - playback.lastPlaybackHeadPosition
    } else {
      (1L shl 32) - playback.lastPlaybackHeadPosition + head
    }
    playback.lastPlaybackHeadPosition = head
    if (delta <= 0) return false
    val wasQueued = playback.queuedFrames > 0
    val renderedFrames = minOf(playback.queuedFrames, delta)
    playback.queuedFrames = maxOf(0, playback.queuedFrames - renderedFrames)
    playback.playedFrames += renderedFrames
    return wasQueued && playback.queuedFrames == 0L
  }

  private fun playbackCursorMs(streamId: String, generation: Int): Double {
    var drainedPlayback: ActivePlayback? = null
    val cursorMs = playbackLock.withLock {
      val playback = activePlayback?.takeIf { playbackIdentityMatches(it, streamId, generation) }
        ?: return@withLock 0.0
      if (updatePlaybackProgressLocked(playback)) drainedPlayback = playback
      playback.playedFrames.toDouble() * 1_000.0 / playback.sampleRate.toDouble()
    }
    drainedPlayback?.let { playback ->
      emitPlaybackEvent("playbackLevel", playback, mapOf("level" to 0.0))
      emitPlaybackEvent("playbackDrained", playback)
    }
    return cursorMs
  }

  private fun startPlaybackMonitor(playback: ActivePlayback) {
    val monitor = Thread {
      while (!playback.stopSignal.isStopRequested()) {
        var shouldSleep = false
        val drained = try {
          playbackLock.withLock {
            if (activePlayback !== playback) return@Thread
            if (!playback.pausedForTransientFocusLoss) {
              while (!playback.pendingOutput.isEmpty()) {
                val written = playback.pendingOutput.write { data, offset, length ->
                  playback.track.write(data, offset, length, AudioTrack.WRITE_NON_BLOCKING)
                }
                if (written < 0) throw IllegalStateException("native_pcm_playback_write_error")
                if (written == 0) break
              }
            }
            val didDrain = updatePlaybackProgressLocked(playback)
            // Park at 0 Hz during voice silence or transient pause when no output frames remain.
            if (!didDrain && playback.pendingOutput.isEmpty() && (playback.queuedFrames == 0L || playback.pausedForTransientFocusLoss)) {
              if (!playback.stopSignal.isStopRequested() && activePlayback === playback) {
                playbackCondition.await()
              }
            } else {
              shouldSleep = true
            }
            didDrain
          }
        } catch (_: InterruptedException) {
          return@Thread
        } catch (_: Throwable) {
          terminatePlayback(playback, "write_error")
          return@Thread
        }
        if (drained) {
          emitPlaybackEvent("playbackLevel", playback, mapOf("level" to 0.0))
          emitPlaybackEvent("playbackDrained", playback)
        }
        if (shouldSleep) {
          try {
            Thread.sleep(10)
          } catch (_: InterruptedException) {
            return@Thread
          }
        }
      }
    }
    monitor.name = "HappierAudioStreamPlayback"
    monitor.isDaemon = true
    playback.monitorThread = monitor
    monitor.start()
  }

  private fun stopActivePlayback(streamId: String? = null, generation: Int? = null) {
    val playback = playbackLock.withLock {
      val current = activePlayback ?: return@withLock null
      if (
        (streamId != null && current.streamId != streamId)
        || (generation != null && current.generation != generation)
      ) {
        return@withLock null
      }
      activePlayback = null
      current.stopSignal.requestStop()
      current.pendingOutput.clear()
      playbackCondition.signalAll()
      current
    } ?: return

    try {
      playback.track.pause()
    } catch (_: Throwable) {
      // A newly-created or already-stopped track can reject pause.
    }
    try {
      playback.track.flush()
    } catch (_: Throwable) {
      // The track still must be released below.
    }
    try {
      playback.track.stop()
    } catch (_: Throwable) {
      // The track still must be released below.
    }
    try {
      playback.track.release()
    } catch (_: Throwable) {
      // Native teardown is best effort and idempotent at the bridge boundary.
    }
    try {
      if (playback.monitorThread !== Thread.currentThread()) playback.monitorThread?.join(400)
    } catch (_: Throwable) {
      // A stuck monitor has its stop signal and cannot retain the next player.
    }
  }

  private fun terminatePlayback(playback: ActivePlayback, reason: String) {
    val isCurrent = playbackLock.withLock { activePlayback === playback }
    if (!isCurrent) return
    stopActivePlayback(playback.streamId, playback.generation)
    emitPlaybackEvent("playbackTerminal", playback, mapOf("reason" to reason))
  }

  private fun startPlayback(params: Map<String, Any>): Map<String, Any> {
    val streamId = params["streamId"] as? String ?: ""
    val generation = (params["generation"] as? Number)?.toInt() ?: 0
    val sampleRate = (params["sampleRate"] as? Number)?.toInt() ?: 0
    val channels = (params["channels"] as? Number)?.toInt() ?: 0
    if (streamId.isBlank() || generation <= 0 || activeStreamId != streamId || activeCaptureGeneration != generation) {
      throw IllegalStateException("playback_capture_mismatch")
    }
    if (sampleRate <= 0 || (channels != 1 && channels != 2)) {
      throw IllegalArgumentException("invalid_playback_format")
    }
    val channelMask = if (channels == 1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
    val minBuffer = AudioTrack.getMinBufferSize(sampleRate, channelMask, AudioFormat.ENCODING_PCM_16BIT)
    if (minBuffer == AudioTrack.ERROR || minBuffer == AudioTrack.ERROR_BAD_VALUE || minBuffer <= 0) {
      throw IllegalStateException("failed_to_get_playback_buffer_size")
    }
    val bytesPerFrame = channels * 2
    val track = AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      .setAudioFormat(
        AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setSampleRate(sampleRate)
          .setChannelMask(channelMask)
          .build()
      )
      .setBufferSizeInBytes(minBuffer)
      .setTransferMode(AudioTrack.MODE_STREAM)
      .build()
    if (track.state != AudioTrack.STATE_INITIALIZED) {
      track.release()
      throw IllegalStateException("audio_track_not_initialized")
    }
    val playback = ActivePlayback(
      streamId = streamId,
      generation = generation,
      track = track,
      sampleRate = sampleRate,
      bytesPerFrame = bytesPerFrame,
      stopSignal = AudioPlaybackStopSignal(),
    )
    val accepted = playbackLock.withLock {
      if (activePlayback != null || !playbackIdentityMatches(playback, streamId, generation)) {
        false
      } else {
        playback.pausedForTransientFocusLoss = playbackFocus.isOutputPaused()
        activePlayback = playback
        true
      }
    }
    if (!accepted) {
      track.release()
      throw IllegalStateException("playback_already_active")
    }
    try {
      playbackLock.withLock {
        if (activePlayback === playback && !playback.pausedForTransientFocusLoss) {
          track.play()
        }
      }
      startPlaybackMonitor(playback)
    } catch (error: Throwable) {
      stopActivePlayback(streamId, generation)
      throw error
    }
    return mapOf("streamId" to streamId, "generation" to generation)
  }

  private fun playbackLevel(data: ByteArray): Double {
    if (data.isEmpty()) return 0.0
    var energy = 0.0
    var sampleCount = 0
    var index = 0
    while (index + 1 < data.size) {
      val low = data[index].toInt() and 0xff
      val high = data[index + 1].toInt() shl 8
      val sample = (low or high).toShort().toInt()
      val normalized = sample.toDouble() / if (sample < 0) 32768.0 else 32767.0
      energy += normalized * normalized
      sampleCount += 1
      index += 2
    }
    return minOf(1.0, kotlin.math.sqrt(energy / maxOf(1, sampleCount).toDouble()))
  }

  private fun enqueuePlayback(params: Map<String, Any>): Map<String, Any> {
    val streamId = params["streamId"] as? String ?: ""
    val generation = (params["generation"] as? Number)?.toInt() ?: 0
    val encoded = params["pcm16leBase64"] as? String ?: ""
    val data = try {
      Base64.decode(encoded, Base64.DEFAULT)
    } catch (_: IllegalArgumentException) {
      val failed = playbackLock.withLock {
        activePlayback?.takeIf { playbackIdentityMatches(it, streamId, generation) }
      }
      if (failed != null) terminatePlayback(failed, "write_error")
      return mapOf("accepted" to false, "level" to 0.0)
    }
    var invalidPlayback: ActivePlayback? = null
    val accepted = playbackLock.withLock {
      val current = activePlayback?.takeIf { playbackIdentityMatches(it, streamId, generation) }
        ?: return@withLock false
      if (data.isEmpty() || data.size % current.bytesPerFrame != 0) {
        invalidPlayback = current
        return@withLock false
      }
      val frameCount = data.size / current.bytesPerFrame
      // The only drained event is emitted after the monitor observes the
      // post-write queue reach zero. Do not resolve a waiter from stale output
      // progress while this accepted chunk is still pending.
      updatePlaybackProgressLocked(current)
      current.queuedFrames += frameCount.toLong()
      current.pendingOutput.enqueue(data)
      playbackCondition.signalAll()
      true
    }
    val failedPlayback = invalidPlayback
    if (failedPlayback != null) {
      terminatePlayback(failedPlayback, "write_error")
      return mapOf("accepted" to false, "level" to 0.0)
    }
    if (!accepted) return mapOf("accepted" to false, "level" to 0.0)
    // Admission owns response bytes until the existing monitor hands them to
    // AudioTrack. Its platform buffer provides backpressure without blocking
    // the JS bridge or imposing a second response-duration policy.
    return mapOf("accepted" to true, "level" to playbackLevel(data))
  }

  private fun clearPlayback(streamId: String, generation: Int) {
    val playback = playbackLock.withLock {
      activePlayback?.takeIf { playbackIdentityMatches(it, streamId, generation) }
    } ?: return
    try {
      val cleared = playbackLock.withLock {
        if (activePlayback !== playback) {
          false
        } else {
          updatePlaybackProgressLocked(playback)
          playback.track.pause()
          playback.track.flush()
          playback.pendingOutput.clear()
          playback.queuedFrames = 0
          playback.lastPlaybackHeadPosition = playback.track.playbackHeadPosition.toLong() and 0xffffffffL
          if (!playback.pausedForTransientFocusLoss) playback.track.play()
          playbackCondition.signalAll()
          true
        }
      }
      if (!cleared) return
      emitPlaybackEvent("playbackLevel", playback, mapOf("level" to 0.0))
      emitPlaybackEvent("playbackDrained", playback)
    } catch (_: Throwable) {
      terminatePlayback(playback, "player_error")
    }
  }

  private fun setPlaybackGain(streamId: String, generation: Int, gain: Double) {
    if (!gain.isFinite() || gain < 0 || gain > 1) return
    val playback = playbackLock.withLock {
      activePlayback?.takeIf { playbackIdentityMatches(it, streamId, generation) }
    } ?: return
    try {
      playback.track.setVolume(gain.toFloat())
    } catch (_: Throwable) {
      terminatePlayback(playback, "player_error")
    }
  }

  override fun definition() = ModuleDefinition {
    Name("HappierAudioStreamNative")

    Events(
      "audioFrame",
      "captureTerminal",
      "playbackDrained",
      "playbackLevel",
      "playbackTerminal",
      "encodedAudioPlayback",
      "voiceAudioSessionEvent",
    )

    OnDestroy {
      restoreAudioSession(audioSessionGeneration + 1)
    }

    OnActivityEntersForeground {
      if (audioSessionOwnership.isConfigured) emitAudioSessionEvent("lifecycle_changed", mapOf("state" to "foreground"))
    }

    OnActivityEntersBackground {
      if (audioSessionOwnership.isConfigured) emitAudioSessionEvent("lifecycle_changed", mapOf("state" to "background"))
    }

    AsyncFunction("configureAudioSession") { params: Map<String, Any>, promise: Promise ->
      try {
        val configuration = configureAudioSession(params)
        @Suppress("UNCHECKED_CAST")
        val requested = params["configuration"] as? Map<String, Any>
          ?: throw IllegalArgumentException("configuration_required")
        val mode = requested["mode"] as? String ?: "dictation"
        val input = requested["input"] as? Boolean ?: false
        val generation = (params["generation"] as? Number)?.toInt() ?: 0
        val context = appContext.reactContext?.applicationContext
          ?: throw IllegalStateException("react_context_unavailable")
        synchronizeVoiceForegroundService(context, mode, input, generation) { result ->
          result.fold(
            onSuccess = { promise.resolve(configuration) },
            onFailure = { error ->
              promise.reject("foreground_service_start_failed", error.message, error)
            },
          )
        }
      } catch (error: Throwable) {
        promise.reject("audio_session_configuration_failed", error.message, error)
      }
    }

    AsyncFunction("restoreAudioSession") { params: Map<String, Any> ->
      val generation = (params["generation"] as? Number)?.toInt() ?: 0
      restoreAudioSession(generation)
    }

    AsyncFunction("start") { params: Map<String, Any> ->
      val sampleRate = (params["sampleRate"] as? Number)?.toInt() ?: 16000
      val channels = (params["channels"] as? Number)?.toInt() ?: 1
      val frameMs = (params["frameMs"] as? Number)?.toInt() ?: 50
      val captureGeneration = (params["generation"] as? Number)?.toInt() ?: 0

      if (sampleRate <= 0) throw IllegalArgumentException("sampleRate must be > 0")
      if (channels != 1 && channels != 2) throw IllegalArgumentException("channels must be 1 or 2")
      if (frameMs <= 0) throw IllegalArgumentException("frameMs must be > 0")

      return@AsyncFunction captureStartAdmission.run {
        stopActive()
        try {
        val streamId = UUID.randomUUID().toString()
        val channelConfig = if (channels == 1) AudioFormat.CHANNEL_IN_MONO else AudioFormat.CHANNEL_IN_STEREO
        val minBuffer = AudioRecord.getMinBufferSize(sampleRate, channelConfig, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuffer == AudioRecord.ERROR || minBuffer == AudioRecord.ERROR_BAD_VALUE) {
          throw IllegalStateException("failed_to_get_min_buffer_size")
        }

        val bytesPerFrame = channels * 2
        val frameBytes = ((sampleRate * frameMs) / 1000) * bytesPerFrame
        val bufferSize = maxOf(minBuffer, frameBytes * 2)

        val audioRecord = AudioRecord(
          if (captureAecRequest != AudioCaptureAecRequest.OFF) MediaRecorder.AudioSource.VOICE_COMMUNICATION else MediaRecorder.AudioSource.VOICE_RECOGNITION,
          sampleRate,
          channelConfig,
          AudioFormat.ENCODING_PCM_16BIT,
          bufferSize
        )

        if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
          audioRecord.release()
          throw IllegalStateException("audio_record_not_initialized")
        }

        val captureAecAvailable = AcousticEchoCanceler.isAvailable()
        val captureStopSignal = AudioCaptureStopSignal()
        val captureAecActive = captureStartAdmission.run(
          aec = captureAecRequest,
          startCapture = {
            activeStreamId = streamId
            activeCaptureGeneration = captureGeneration
            record = audioRecord
            stopSignal = captureStopSignal
            audioRecord.startRecording()
          },
          activateAec = { activateCaptureAudioEffects(audioRecord) },
        ).aecActive
        emitAudioSessionEvent(
          "capabilities_changed",
          mapOf(
            "aecAvailable" to captureAecAvailable,
            "aecActive" to captureAecActive
          )
        )
        val readBuffer = ByteArray(bufferSize)
        var frameBuffer = ByteArray(maxOf(bufferSize + maxOf(frameBytes, 1), maxOf(frameBytes, 1) * 2))
        var bufferedBytes = 0

        val t = Thread {
          fun reportTerminal(reason: String) {
            // Explicit stop claims the signal first, so a read unblocked by
            // stop/release cannot become a capture failure event.
            if (!captureStopSignal.claimTerminal()) return
            try {
              sendEvent(
                "captureTerminal",
                mapOf(
                  "streamId" to streamId,
                  "generation" to captureGeneration,
                  "reason" to reason
                )
              )
            } catch (_: Throwable) {
              // JS is unavailable; there is no remaining event consumer.
            }
          }

          try {
            while (!captureStopSignal.isStopRequested()) {
              val read = audioRecord.read(readBuffer, 0, readBuffer.size)
              val terminalReason = captureTerminalReasonForReadResult(read)
              if (terminalReason != null) {
                reportTerminal(terminalReason)
                break
              }
              if (read == 0) continue
              if (bufferedBytes + read > frameBuffer.size) {
                frameBuffer = frameBuffer.copyOf(maxOf(frameBuffer.size * 2, bufferedBytes + read))
              }
              System.arraycopy(readBuffer, 0, frameBuffer, bufferedBytes, read)
              bufferedBytes += read

              if (frameBytes > 0) {
                var consumed = 0
                while (bufferedBytes - consumed >= frameBytes) {
                  val base64 = Base64.encodeToString(frameBuffer, consumed, frameBytes, Base64.NO_WRAP)
                  consumed += frameBytes
                  sendEvent(
                    "audioFrame",
                    mapOf(
                      "streamId" to streamId,
                      "pcm16leBase64" to base64,
                      "sampleRate" to sampleRate,
                      "channels" to channels
                    )
                  )
                }
                if (consumed > 0) {
                  val remaining = bufferedBytes - consumed
                  if (remaining > 0) {
                    System.arraycopy(frameBuffer, consumed, frameBuffer, 0, remaining)
                  }
                  bufferedBytes = remaining
                }
              }
            }
          } catch (_: Throwable) {
            reportTerminal("read_error")
          }
        }
        t.name = "HappierAudioStreamNative"
        t.isDaemon = true
        thread = t
        t.start()

          mapOf("streamId" to streamId)
        } catch (error: Throwable) {
          stopActive()
          throw error
        }
      }
    }

    AsyncFunction("stop") { params: Map<String, Any> ->
      val streamId = params["streamId"] as? String
      if (streamId == null || streamId.isBlank()) return@AsyncFunction
      if (activeStreamId != streamId) return@AsyncFunction
      stopActive()
    }

    AsyncFunction("startPlayback") { params: Map<String, Any> ->
      return@AsyncFunction startPlayback(params)
    }

    Function("enqueuePlayback") { params: Map<String, Any> ->
      return@Function enqueuePlayback(params)
    }

    Function("clearPlayback") { params: Map<String, Any> ->
      val streamId = params["streamId"] as? String ?: ""
      val generation = (params["generation"] as? Number)?.toInt() ?: 0
      clearPlayback(streamId, generation)
    }

    Function("setPlaybackGain") { params: Map<String, Any> ->
      val streamId = params["streamId"] as? String ?: ""
      val generation = (params["generation"] as? Number)?.toInt() ?: 0
      val gain = (params["gain"] as? Number)?.toDouble() ?: -1.0
      setPlaybackGain(streamId, generation, gain)
    }

    Function("getPlaybackCursorMs") { params: Map<String, Any> ->
      val streamId = params["streamId"] as? String ?: ""
      val generation = (params["generation"] as? Number)?.toInt() ?: 0
      playbackCursorMs(streamId, generation)
    }

    AsyncFunction("stopPlayback") { params: Map<String, Any> ->
      val streamId = params["streamId"] as? String ?: ""
      val generation = (params["generation"] as? Number)?.toInt() ?: 0
      stopActivePlayback(streamId, generation)
    }

    AsyncFunction("startEncodedAudioPlayback") { params: Map<String, Any> ->
      val playbackId = params["playbackId"] as? String ?: ""
      val uri = Uri.parse(params["uri"] as? String ?: "")
      val path = uri.path
      if (playbackId.isBlank() || uri.scheme != "file" || path.isNullOrEmpty()) {
        throw IllegalArgumentException("invalid_encoded_audio_uri")
      }
      encodedPlayback.start(playbackId) { onEnded -> openEncodedAudioPlayer(path, onEnded) }
    }

    AsyncFunction("setEncodedAudioPlaybackPaused") { params: Map<String, Any> ->
      encodedPlayback.setPaused(params["playbackId"] as? String ?: "", params["paused"] as? Boolean ?: false)
    }

    AsyncFunction("stopEncodedAudioPlayback") { params: Map<String, Any> ->
      encodedPlayback.stop(params["playbackId"] as? String ?: "")
    }
  }

  private fun stopActive() {
    stopActivePlayback()
    stopSignal?.requestStop()
    stopSignal = null

    val audioRecord = record
    record = null
    if (audioRecord != null) {
      try {
        audioRecord.stop()
      } catch (_: Throwable) {
        // ignore
      }
      try {
        audioRecord.release()
      } catch (_: Throwable) {
        // ignore
      }
    }

    try {
      thread?.join(400)
    } catch (_: Throwable) {
      // ignore
    }
    thread = null

    val aec = activeAec
    val noiseSuppressor = activeNoiseSuppressor
    activeAec = null
    activeNoiseSuppressor = null
    activeStreamId = null
    activeCaptureGeneration = 0

    // Vendor AudioEffect implementations are fallible even during release.
    // Clear authority first, then dispose each effect independently so one
    // broken release cannot leak the other or leave a stale capture identity.
    try {
      aec?.release()
    } catch (_: Throwable) {
      // Best-effort native resource release after authority is retired.
    }
    try {
      noiseSuppressor?.release()
    } catch (_: Throwable) {
      // Best-effort native resource release after authority is retired.
    }
  }
}
