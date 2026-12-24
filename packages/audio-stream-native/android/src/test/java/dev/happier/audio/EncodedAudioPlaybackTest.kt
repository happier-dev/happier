package dev.happier.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class EncodedAudioPlaybackTest {
  private class FakePlayer(val onEnded: (String, String?) -> Unit) : EncodedAudioPlayer {
    val calls = mutableListOf<String>()
    var failStart = false
    override fun start() {
      calls += "start"
      if (failStart) throw IllegalStateException("start_failed")
    }
    override fun pause() { calls += "pause" }
    override fun release() { calls += "release" }
  }

  private val events = mutableListOf<String>()
  private val players = mutableListOf<FakePlayer>()
  private var configured = true
  private var outputPaused = false
  private val playback = EncodedAudioPlayback(
    isSessionConfigured = { configured },
    isOutputPaused = { outputPaused },
    emit = { id, status, reason -> events += listOfNotNull(id, status, reason).joinToString(" ") },
  )

  private fun start(id: String, failStart: Boolean = false) = playback.start(id) { onEnded ->
    FakePlayer(onEnded).also { it.failStart = failStart; players += it }
  }

  @Test
  fun naturalEndAndPlayerErrorReleaseThePlayerOnceAndReportIt() {
    start("a")
    players[0].onEnded("finished", null)
    players[0].onEnded("failed", "late")
    start("b")
    players[1].onEnded("failed", "encoded_audio_player_error")
    assertEquals(listOf("start", "release"), players[0].calls)
    assertEquals(listOf("start", "release"), players[1].calls)
    assertEquals(
      listOf("a started", "a finished", "b started", "b failed encoded_audio_player_error"),
      events,
    )
  }

  @Test
  fun aSecondStartEndsTheFirstAndALateEndOfTheFirstDoesNotTouchTheSecond() {
    start("a")
    start("b")
    players[0].onEnded("finished", null)
    playback.stop("a")
    assertEquals(listOf("start", "release"), players[0].calls)
    assertEquals(listOf("start"), players[1].calls)
    assertEquals(listOf("a started", "a replaced encoded_audio_replaced", "b started"), events)
  }

  @Test
  fun stopAndTheEndOfTheCallReleaseThePlayerWithoutAnEvent() {
    start("a")
    playback.stop("a")
    start("b")
    playback.stop()
    assertEquals(listOf("start", "release"), players[0].calls)
    assertEquals(listOf("start", "release"), players[1].calls)
    assertEquals(listOf("a started", "b started"), events)
  }

  @Test
  fun aRefusedOrFailedStartLeavesNoPlayerBehind() {
    assertThrows(IllegalStateException::class.java) { start("a", failStart = true) }
    configured = false
    assertThrows(IllegalStateException::class.java) { start("b") }
    assertEquals(listOf("start", "release"), players[0].calls)
    assertEquals(listOf("release"), players[1].calls)
    assertEquals(emptyList<String>(), events)
  }

  @Test
  fun lostAudioFocusSilencesItAndOnlyAnUnpausedSoundComesBack() {
    start("a")
    outputPaused = true
    playback.applyOutput()
    playback.setPaused("a", true)
    outputPaused = false
    playback.applyOutput()
    assertEquals(false, players[0].calls.drop(1).contains("start"))
    playback.setPaused("a", false)
    assertEquals("start", players[0].calls.last())
  }
}
