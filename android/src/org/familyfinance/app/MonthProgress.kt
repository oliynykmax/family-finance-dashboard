package org.familyfinance.app

import java.time.LocalDate
import java.time.YearMonth

internal fun monthProgress(day: Int, daysInMonth: Int): Float = day.toFloat() / daysInMonth

// Match the dashboard's Planning rules: only everyday categories pace evenly.
private val everydayBudgets = setOf("Groceries", "Restaurants & cafes", "Alcohol & bars", "Shopping & household")

internal fun planningPace(category: String, month: String, today: String): Float? {
    if (category !in everydayBudgets || !today.startsWith("$month-")) return null
    val date = LocalDate.parse(today)
    return monthProgress(date.dayOfMonth, YearMonth.from(date).lengthOfMonth())
}

internal enum class BudgetStatus(val spoken: String) {
    PLENTY("at least half left"), LOW("at least a fifth left"), OUT("less than a fifth left"), OVER("over budget")
}

internal fun budgetStatus(planned: Long, actual: Long): BudgetStatus {
    if (actual > planned) return BudgetStatus.OVER
    if (planned == 0L) return BudgetStatus.PLENTY
    val share = actual.toDouble() / planned
    return when {
        share <= 0.5 -> BudgetStatus.PLENTY
        share <= 0.8 -> BudgetStatus.LOW
        else -> BudgetStatus.OUT
    }
}

internal fun budgetProgress(planned: Long, actual: Long): Float = when {
    actual <= 0 -> 0f
    planned == 0L -> 1f
    else -> (actual.toDouble() / planned).coerceAtMost(1.0).toFloat()
}
