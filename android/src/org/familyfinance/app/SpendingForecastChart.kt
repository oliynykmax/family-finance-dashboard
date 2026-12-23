package org.familyfinance.app

import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.view.View
import android.widget.LinearLayout
import org.json.JSONArray
import org.json.JSONObject
import java.text.NumberFormat
import java.time.YearMonth
import java.util.Locale
import kotlin.math.max
import kotlin.math.min

internal class SpendingForecastChart(
    private val a: MainActivity,
    month: YearMonth,
    series: JSONArray,
    forecast: JSONObject?,
) : View(a) {
    private data class Point(val day: Int, val eur: Double)
    private data class Band(val day: Int, val low: Double, val mid: Double, val high: Double)

    private val monthLength = month.lengthOfMonth()
    private val previousMonthLength = month.minusMonths(1).lengthOfMonth()
    private val recorded = forecast?.optJSONArray("actual")?.let { dailyPoints(it, monthLength) }?.takeIf { it.isNotEmpty() }
        ?: (0 until series.length()).mapNotNull { i ->
            val row = series.optJSONArray(i) ?: return@mapNotNull null
            val day = row.optString(0).takeLast(2).toIntOrNull()?.takeIf { it in 1..monthLength }
                ?: return@mapNotNull null
            row.optDouble(1).takeIf(Double::isFinite)?.let { Point(day, it) }
        }
    private val previous = forecast?.optJSONArray("previousActual")?.let { dailyPoints(it, previousMonthLength) }.orEmpty()
    private val unequalComparison = previous.isNotEmpty() && monthLength != previousMonthLength
    private val band = forecast?.takeIf { it.optBoolean("estimable") }?.optJSONArray("cone")?.let { values ->
        (0 until values.length()).mapNotNull { i ->
            val point = values.optJSONObject(i) ?: return@mapNotNull null
            val day = point.optInt("day", -1)
            val low = point.optDouble("lo")
            val mid = point.optDouble("mid")
            val high = point.optDouble("hi")
            if (day in 0..monthLength && low.isFinite() && mid.isFinite() && high.isFinite() && low <= mid && mid <= high) {
                Band(day, low, mid, high)
            } else null
        }
    }.orEmpty().takeIf { it.size > 1 && it.last().day == monthLength }.orEmpty()

    val projectedTotal: Double? get() = band.lastOrNull()?.mid
    val hasComparison: Boolean get() = previous.isNotEmpty()

    private val bottomValue = min(0.0, min((recorded + previous).minOfOrNull { it.eur } ?: 0.0, band.minOfOrNull { it.low } ?: 0.0))
    private val topValue = max(1.0, max((recorded + previous).maxOfOrNull { it.eur } ?: 0.0, band.maxOfOrNull { it.high } ?: 0.0))
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Path()
    private val dash = DashPathEffect(floatArrayOf(a.dp(5f).toFloat(), a.dp(4f).toFloat()), 0f)
    private val dots = DashPathEffect(floatArrayOf(a.dp(1f).toFloat(), a.dp(4f).toFloat()), 0f)
    private val axisFormat = NumberFormat.getNumberInstance(Locale.US).apply { maximumFractionDigits = 0 }

    init {
        contentDescription = if (unequalComparison) "Cumulative spending by progress through each month" else "Cumulative spending by day"
    }

    private fun dailyPoints(values: JSONArray, days: Int) = (0 until min(values.length(), days)).mapNotNull { i ->
        values.optDouble(i).takeIf(Double::isFinite)?.let { Point(i + 1, it) }
    }

    private fun left() = a.dp(54f).toFloat()
    private fun right() = width - a.dp(11f).toFloat()
    private fun x(day: Int, days: Int = monthLength) = left() + (right() - left()) * monthProgress(day, days)
    private fun y(value: Double) = a.dp(12f) + (height - a.dp(36f)) * ((topValue - value) / (topValue - bottomValue)).toFloat()

    private fun paintLine(paint: Paint, mode: Int) {
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = a.dp(if (mode == LINE_RECORDED) 2.4f else 1.7f).toFloat()
        paint.strokeCap = Paint.Cap.ROUND
        paint.strokeJoin = Paint.Join.ROUND
        paint.color = if (mode == LINE_PREVIOUS) a.muted else a.accent
        paint.pathEffect = when (mode) {
            LINE_FORECAST -> dash
            LINE_PREVIOUS -> dots
            else -> null
        }
    }

    fun addKey(row: LinearLayout, label: String, mode: Int) {
        val key = a.row().apply { setPadding(0, 0, a.dp(5f), 0) }
        val mark = object : View(a) {
            private val markPen = Paint(Paint.ANTI_ALIAS_FLAG)
            override fun onDraw(canvas: Canvas) {
                paintLine(markPen, mode)
                canvas.drawLine(1f, height / 2f, width - 1f, height / 2f, markPen)
            }
        }
        mark.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        key.addView(mark, LinearLayout.LayoutParams(a.dp(15f), a.dp(10f)).apply { marginEnd = a.dp(4f) })
        key.addView(a.text(label, 11, a.muted, false))
        row.addView(key, LinearLayout.LayoutParams(0, -2, 1f))
    }

    private fun fill(color: Int) {
        pen.pathEffect = null
        pen.style = Paint.Style.FILL
        pen.color = color
    }

    private fun line(canvas: Canvas, points: List<Point>, mode: Int) {
        if (points.isEmpty()) return
        stroke.rewind()
        if (mode == LINE_FORECAST) stroke.moveTo(x(points[0].day), y(points[0].eur))
        else stroke.moveTo(x(0), y(0.0))
        val days = if (mode == LINE_PREVIOUS) previousMonthLength else monthLength
        for (point in points) stroke.lineTo(x(point.day, days), y(point.eur))
        paintLine(pen, mode)
        canvas.drawPath(stroke, pen)
    }

    override fun onDraw(canvas: Canvas) {
        if (right() <= left() || height <= a.dp(36f)) return
        pen.typeface = Typeface.DEFAULT
        pen.textSize = a.dp(11f).toFloat()
        for (i in 0..2) {
            val value = topValue - (topValue - bottomValue) * i / 2
            val at = y(value)
            fill(a.rule)
            pen.strokeWidth = a.dp(1f).toFloat()
            canvas.drawLine(left(), at, right(), at, pen)
            fill(a.muted)
            pen.textAlign = Paint.Align.RIGHT
            val money = axisFormat.format(kotlin.math.abs(value))
            canvas.drawText(if (value < 0) "−€" + money else "€" + money, left() - a.dp(6f), at + a.dp(4f), pen)
        }
        fill(a.muted)
        pen.textAlign = Paint.Align.CENTER
        val labelY = height - a.dp(5f).toFloat()
        if (unequalComparison) {
            pen.textAlign = Paint.Align.LEFT
            canvas.drawText("Start", left(), labelY, pen)
            pen.textAlign = Paint.Align.CENTER
            canvas.drawText("Midmonth", (left() + right()) / 2f, labelY, pen)
            pen.textAlign = Paint.Align.RIGHT
            canvas.drawText("Month end", right(), labelY, pen)
        } else {
            for (day in listOf(1, 10, 20, monthLength)) {
                canvas.drawText(day.toString(), x(day), labelY, pen)
            }
        }
        if (band.isNotEmpty()) {
            stroke.rewind()
            stroke.moveTo(x(band.first().day), y(band.first().high))
            for (p in band) stroke.lineTo(x(p.day), y(p.high))
            for (p in band.asReversed()) stroke.lineTo(x(p.day), y(p.low))
            stroke.close()
            fill((a.accent and 0xffffff) or (if (a.dark) 0x33000000 else 0x22000000))
            canvas.drawPath(stroke, pen)
        }
        line(canvas, previous, LINE_PREVIOUS)
        line(canvas, band.map { Point(it.day, it.mid) }, LINE_FORECAST)
        line(canvas, recorded, LINE_RECORDED)
        band.lastOrNull()?.let { p ->
            fill(a.accent)
            canvas.drawCircle(x(p.day), y(p.mid), a.dp(3.2f).toFloat(), pen)
        }
        recorded.lastOrNull()?.let { p ->
            fill(a.accent)
            canvas.drawCircle(x(p.day), y(p.eur), a.dp(3.2f).toFloat(), pen)
        }
    }

    companion object {
        const val LINE_RECORDED = 0
        const val LINE_FORECAST = 1
        const val LINE_PREVIOUS = 2
    }
}
