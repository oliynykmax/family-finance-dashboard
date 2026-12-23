package org.familyfinance.app

import android.graphics.Canvas
import android.graphics.Paint
import android.view.View

internal class PlanningBudgetBar(
    private val activity: MainActivity,
    private val spent: Float,
    private val pace: Float?,
    status: BudgetStatus,
) : View(activity) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val fill = when (status) {
        BudgetStatus.PLENTY -> if (activity.dark) 0xff1fbf7f.toInt() else 0xff008a57.toInt()
        BudgetStatus.LOW -> if (activity.dark) 0xffe0a000.toInt() else 0xffb07800.toInt()
        BudgetStatus.OUT -> if (activity.dark) 0xfff07020.toInt() else 0xffd4520c.toInt()
        BudgetStatus.OVER -> if (activity.dark) 0xffff8a80.toInt() else 0xffc62828.toInt()
    }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val end = width.toFloat()
        val middle = height / 2f
        val radius = activity.dp(2f).toFloat()
        paint.color = activity.surface
        canvas.drawRoundRect(0f, middle - radius, end, middle + radius, radius, radius, paint)
        if (spent > 0f) {
            paint.color = fill
            canvas.drawRoundRect(0f, middle - radius, end * spent, middle + radius, radius, radius, paint)
        }
        if (pace != null) {
            val half = activity.dp(1f).toFloat()
            if (end < 2 * half) return
            val x = (end * pace).coerceIn(half, end - half)
            val y = activity.dp(6f).toFloat()
            // Use a contrasting outline so the tick remains distinct on the colored fill.
            paint.color = activity.bg
            canvas.drawRoundRect(x - 2 * half, middle - y - half, x + 2 * half, middle + y + half, half, half, paint)
            paint.color = activity.ink
            canvas.drawRoundRect(x - half, middle - y, x + half, middle + y, half, half, paint)
        }
    }
}
