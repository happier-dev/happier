package dev.happier.textsegmentation

import android.icu.text.BreakIterator
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale

class HappierTextSegmentationModule : Module() {
  private val wordIterator = ThreadLocal.withInitial {
    BreakIterator.getWordInstance(Locale.ROOT)
  }

  override fun definition() = ModuleDefinition {
    Name("HappierTextSegmentation")

    // ICU's dictionary-backed word boundaries cover unspaced CJK and Thai.
    // Reuse a per-thread BreakIterator to avoid cloning ICU tables per call,
    // and clear its text on exit so input strings are never retained.
    // Meaningful-text filtering and all voice policy remain in the JS owner.
    Function("segmentWords") { text: String ->
      if (text.isEmpty()) return@Function emptyList<String>()
      val iterator = wordIterator.get() ?: BreakIterator.getWordInstance(Locale.ROOT)
      try {
        iterator.setText(text)
        val segments = mutableListOf<String>()
        var start = iterator.first()
        var end = iterator.next()
        while (end != BreakIterator.DONE) {
          segments.add(text.substring(start, end))
          start = end
          end = iterator.next()
        }
        segments
      } finally {
        iterator.setText("")
      }
    }
  }
}
