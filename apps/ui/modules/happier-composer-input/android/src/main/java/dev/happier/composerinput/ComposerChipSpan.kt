package dev.happier.composerinput

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.ReplacementSpan
import kotlin.math.ceil
import kotlin.math.max

internal data class ComposerReference(
  val ref: String,
  val label: String,
  val kind: String,
  val state: String,
  val glyph: String?,
  val accessibilityLabel: String,
  val marker: String,
  val source: String,
)

internal data class ComposerChipStyle(
  val foreground: Int,
  val background: Int,
  val warning: Int,
  val muted: Int,
  val selection: Int,
  val height: Float,
  val radius: Float,
  val maxLabelWidth: Float,
  val typeface: Typeface?,
  val paddingLeft: Float,
  val paddingRight: Float,
  val glyphSize: Float,
  val gap: Float,
  val glyphForeground: Int,
  val warningGlyphForeground: Int,
  val maxWidth: Float,
)

/** The Editable retains its original UTF-16 characters; only their presentation changes. */
internal class ComposerChipSpan(
  val reference: ComposerReference,
  private val style: () -> ComposerChipStyle,
  private val selected: () -> Boolean,
) : ReplacementSpan() {
  // ReplacementSpan measurement and drawing run strictly on the Android UI thread; reusing these
  // primitives eliminates per-frame JNI Paint/TextPaint/FontMetrics/RectF allocations and duplicate
  // TextUtils.ellipsize / measureText work when tokens and paint metrics have not changed.
  private val scratchTextPaint = TextPaint()
  private val scratchMeasurePaint = Paint()
  private val chipPaint = Paint()
  private val glyphPaint = Paint()
  private val chipBounds = RectF()
  private val scratchFontMetricsInt = Paint.FontMetricsInt()
  private val chipFontMetrics = Paint.FontMetrics()
  private val glyphFontMetrics = Paint.FontMetrics()
  private var cachedStyle: ComposerChipStyle? = null
  private var cachedTextSize: Float = Float.NaN
  private var cachedTextScaleX: Float = Float.NaN
  private var cachedTypeface: Typeface? = null
  private var cachedLabel: String = ""
  private var cachedWidth: Int = 0

  init {
    if (Build.VERSION.SDK_INT >= 30) contentDescription = reference.accessibilityLabel
  }

  private fun ensureLayout(paint: Paint, tokens: ComposerChipStyle) {
    val textSize = paint.textSize
    val textScaleX = paint.textScaleX
    val typeface = paint.typeface
    if (
      tokens == cachedStyle
      && textSize == cachedTextSize
      && textScaleX == cachedTextScaleX
      && typeface == cachedTypeface
    ) {
      return
    }
    val chrome = tokens.paddingLeft + tokens.paddingRight + tokens.glyphSize + tokens.gap
    val available = minOf(tokens.maxLabelWidth, (tokens.maxWidth - chrome).coerceAtLeast(0f))
    scratchTextPaint.set(paint)
    scratchTextPaint.typeface = tokens.typeface
    val ellipsized = TextUtils.ellipsize(
      reference.label,
      scratchTextPaint,
      available,
      TextUtils.TruncateAt.END,
    ).toString()
    scratchMeasurePaint.set(paint)
    scratchMeasurePaint.typeface = tokens.typeface
    val measuredWidth = minOf(
      tokens.maxWidth.toInt(),
      ceil(scratchMeasurePaint.measureText(ellipsized) + chrome).toInt(),
    )
    cachedStyle = tokens
    cachedTextSize = textSize
    cachedTextScaleX = textScaleX
    cachedTypeface = typeface
    cachedLabel = ellipsized
    cachedWidth = measuredWidth
  }

  override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
    val tokens = style()
    paint.getFontMetricsInt(scratchFontMetricsInt)
    val metrics = scratchFontMetricsInt
    val height = max(tokens.height, (metrics.descent - metrics.ascent).toFloat())
    fm?.apply {
      ascent = minOf(metrics.ascent, -ceil((height - metrics.descent + metrics.ascent) / 2 - metrics.ascent).toInt())
      descent = ascent + ceil(height).toInt()
      top = minOf(metrics.top, ascent)
      bottom = maxOf(metrics.bottom, descent)
      leading = metrics.leading
    }
    ensureLayout(paint, tokens)
    return cachedWidth
  }

  override fun draw(canvas: Canvas, text: CharSequence, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
    val tokens = style()
    ensureLayout(paint, tokens)
    val width = cachedWidth.toFloat()
    val save = canvas.save()
    canvas.clipRect(x, top.toFloat(), x + width, bottom.toFloat())
    drawQuietInkChip(
      canvas = canvas,
      sourcePaint = paint,
      chipPaint = chipPaint,
      glyphPaint = glyphPaint,
      bounds = chipBounds,
      chipFontMetrics = chipFontMetrics,
      glyphFontMetrics = glyphFontMetrics,
      label = cachedLabel,
      glyph = reference.glyph ?: "",
      x = x,
      baseline = y.toFloat(),
      width = width,
      style = tokens,
      state = reference.state,
      selected = selected(),
    )
    canvas.restoreToCount(save)
  }
}

/** One token-driven drawing seam for the composer surface's native art direction. */
private fun drawQuietInkChip(
  canvas: Canvas,
  sourcePaint: Paint,
  chipPaint: Paint,
  glyphPaint: Paint,
  bounds: RectF,
  chipFontMetrics: Paint.FontMetrics,
  glyphFontMetrics: Paint.FontMetrics,
  label: String,
  glyph: String,
  x: Float,
  baseline: Float,
  width: Float,
  style: ComposerChipStyle,
  state: String,
  selected: Boolean,
) {
  chipPaint.set(sourcePaint)
  chipPaint.isAntiAlias = true
  chipPaint.typeface = style.typeface
  chipPaint.getFontMetrics(chipFontMetrics)
  val height = max(style.height, chipFontMetrics.descent - chipFontMetrics.ascent)
  val center = baseline + (chipFontMetrics.ascent + chipFontMetrics.descent) / 2
  bounds.set(x, center - height / 2, x + width, center + height / 2)
  chipPaint.color = style.background
  canvas.drawRoundRect(bounds, style.radius, style.radius, chipPaint)
  if (selected) {
    chipPaint.color = style.selection
    chipPaint.style = Paint.Style.STROKE
    chipPaint.strokeWidth = sourcePaint.textSize / 14
    canvas.drawRoundRect(bounds, style.radius, style.radius, chipPaint)
    chipPaint.style = Paint.Style.FILL
  }
  chipPaint.color = when (state) {
    "removed", "unavailable" -> style.warning
    "pending", "pending-upload", "uploading" -> style.muted
    else -> style.foreground
  }
  glyphPaint.set(chipPaint)
  glyphPaint.textSize = style.glyphSize
  glyphPaint.typeface = Typeface.DEFAULT
  glyphPaint.color = when (state) {
    "removed", "unavailable" -> style.warningGlyphForeground
    "ready" -> style.glyphForeground
    else -> chipPaint.color
  }
  glyphPaint.getFontMetrics(glyphFontMetrics)
  canvas.drawText(glyph, x + style.paddingLeft, center - (glyphFontMetrics.ascent + glyphFontMetrics.descent) / 2, glyphPaint)
  canvas.drawText(label, x + style.paddingLeft + style.glyphSize + style.gap, baseline, chipPaint)
}
