package org.familyfinance.app

import java.time.YearMonth

fun main() {
    val pairs = listOf("2026-02", "2026-03", "2028-02", "2028-03", "2026-12", "2026-09")
    for (period in pairs) {
        val month = YearMonth.parse(period)
        val current = month.lengthOfMonth()
        val previous = month.minusMonths(1).lengthOfMonth()
        check(monthProgress(0, current) == monthProgress(0, previous))
        check(monthProgress(current, current) == 1f && monthProgress(previous, previous) == 1f) { period }
        check(monthProgress(current - 1, current) < 1f && monthProgress(previous - 1, previous) < 1f)
        if (current != previous) check(monthProgress(14, current) != monthProgress(14, previous))
    }
    val categories = listOf("Groceries", "Restaurants & cafes", "Alcohol & bars", "Shopping & household")
    for (category in categories) {
        check(planningPace(category, "2026-12", "2026-12-15") == 15f / 31)
        check(planningPace(category, "2028-02", "2028-02-29") == 1f)
        check(planningPace(category, "2027-01", "2026-12-15") == null)
        check(planningPace(category, "2026-11", "2026-12-15") == null)
    }
    check(planningPace("Rent & housing", "2026-12", "2026-12-15") == null)
    check(budgetStatus(100, 50) == BudgetStatus.PLENTY)
    check(budgetStatus(100, 51) == BudgetStatus.LOW)
    check(budgetStatus(100, 80) == BudgetStatus.LOW)
    check(budgetStatus(100, 81) == BudgetStatus.OUT)
    check(budgetStatus(100, 100) == BudgetStatus.OUT)
    check(budgetStatus(100, 101) == BudgetStatus.OVER)
    check(budgetStatus(0, 0) == BudgetStatus.PLENTY)
    check(budgetStatus(0, 1) == BudgetStatus.OVER)
    check(budgetProgress(100, -10) == 0f)
    check(budgetProgress(100, 160) == 1f)
    check(budgetProgress(0, 1) == 1f)
    check(budgetProgress(100, 40) == 0.4f)
    println("Planning pacing and budget-color thresholds passed")
    println("Month-end alignment passed for six calendar pairs, including leap February")
}
