package org.familyfinance.app

import org.json.JSONObject
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private const val ROWS = 70
private val HELSINKI = ZoneId.of("Europe/Helsinki")
private val EUR = NumberFormat.getCurrencyInstance(Locale.US).apply { currency = java.util.Currency.getInstance("EUR") }

private fun payments(): List<JSONObject> {
    val latest = LocalDate.now(HELSINKI)
    return (0 until ROWS).map { i ->
        JSONObject().put("id", "sample-$i").put("name", "Sample Café").put("date", latest.minusDays(i / 5L).toString())
            .put("category", "Groceries").put("owner", if (i % 2 == 0) "member1" else "member2")
            .put("label", "Fixture Card").put("merchant", "sample-cafe")
            .put("flow", if (i % 7 == 0) "transfer" else "expense").put("pending", i % 9 == 0)
            .put("daySpent", 135.75).put("amount", if (i % 11 == 0) JSONObject.NULL else -(50.0 + i) / 3)
    }
}

private data class Cell(val first: Boolean, val last: Boolean, val day: String?, val spent: String?, val name: String,
    val category: String, val flow: String, val owner: String, val sub: String, val amount: String, val merchant: String)

private fun money(amount: Double, hidden: Boolean): String =
    if (hidden) "••••" else if (amount.isFinite()) EUR.format(amount) else "Unavailable"

private fun legacyDayLabel(date: String): String = try {
    val d = LocalDate.parse(date)
    val today = LocalDate.now(ZoneId.of("Europe/Helsinki"))
    when (d) {
        today -> "Today"
        today.minusDays(1) -> "Yesterday"
        else -> d.format(DateTimeFormatter.ofPattern(if (d.year == today.year) "d MMMM" else "d MMM yyyy", Locale.ENGLISH))
    }
} catch (_: Exception) {
    date
}

@Volatile private var sink: Any? = null

// The previous row-data extraction and formatting, excluding Android View calls.
private fun legacy(items: List<JSONObject>, i: Int, private: Boolean): Cell {
    val p = items[i]
    val d = p.optString("date")
    val c = p.optString("category")
    val flow = p.optString("flow")
    val owner = p.optString("owner")
    val first = i == 0 || d != items[i - 1].optString("date")
    val last = i + 1 == items.size || d != items[i + 1].optString("date")
    val day = legacyDayLabel(d)
    val daySpent = p.optDouble("daySpent", 0.0)
    val spent = if (private) "" else money(daySpent, false) + " spent"
    // The old setter calls consumed both strings even when the day header was GONE.
    sink = day
    sink = spent
    return Cell(first, last, day.takeIf { first && d.isNotEmpty() },
        spent.takeIf { first && d.isNotEmpty() && !private && daySpent > .005 },
        if (private) c else p.optString("name"), c, flow, owner.takeUnless { private }.orEmpty(),
        c + (if (private) "" else " | " + p.optString("label")) + (if (p.optBoolean("pending")) " · Pending" else ""),
        if (p.isNull("amount")) "" else money(p.optDouble("amount"), private),
        if (private) "" else p.optString("merchant"))
}

private fun projected(items: List<PaymentRow>, labels: PaymentDayLabels, i: Int, private: Boolean): Cell {
    val p = items[i]
    val first = i == 0 || p.date != items[i - 1].date
    val last = i + 1 == items.size || p.date != items[i + 1].date
    val showDay = first && p.date.isNotEmpty()
    val day = if (showDay) labels.label(p.date) else null
    val spent = if (showDay && !private && p.daySpent > .005) money(p.daySpent, false) + " spent" else null
    sink = day
    sink = spent
    return Cell(first, last, day, spent, if (private) p.category else p.name, p.category, p.flow,
        p.owner.takeUnless { private }.orEmpty(),
        p.category + (if (private) "" else " | " + p.label) + (if (p.isPending) " · Pending" else ""),
        p.amount?.let { money(it, private) }.orEmpty(), if (private) "" else p.merchant)
}

private fun verify(raw: List<JSONObject>, rows: List<PaymentRow>) {
    val labels = PaymentDayLabels()
    for (private in listOf(false, true)) for (i in raw.indices) {
        check(legacy(raw, i, private) == projected(rows, labels, i, private)) { "Display differs at row $i" }
        check(rows[i].source === raw[i]) { "An edit would receive a modified source record" }
    }
    val missingFields = PaymentRow(JSONObject().put("id", "removed").put("name", "Removed payment"))
    check(missingFields.amount == null && missingFields.date.isEmpty() && missingFields.daySpent == 0.0 && !missingFields.isPending)
    var now = Instant.parse("2026-03-29T20:59:59Z").toEpochMilli()
    val rollover = PaymentDayLabels { now }
    check(rollover.label("2026-03-29") == "Today")
    check(rollover.label("2026-03-30") == "30 March")
    now += 1_000
    check(rollover.label("2026-03-29") == "Yesterday")
    check(rollover.label("2026-03-30") == "Today")
    check(rollover.label("2025-03-30") == "30 Mar 2025")
    check(rollover.label("unknown") == "unknown")
    now -= 1_000
    check(rollover.label("2026-03-29") == "Today")
}

private fun stats(ts: List<Double>): String {
    val sorted = ts.sorted()
    return """{"median":${sorted[sorted.size / 2]},"p90":${sorted[(sorted.lastIndex * .9).toInt()]}}"""
}

fun main() {
    val source = payments()
    val rows = source.map(::PaymentRow)
    verify(source, rows)
    val labels = PaymentDayLabels()
    val output = mutableListOf<String>()
    for ((name, initializePage) in listOf("First loaded page" to true, "Rebind loaded page" to false)) {
        fun measure(new: Boolean): Double {
            val t = System.nanoTime()
            repeat(50) {
                val newRows = if (new && initializePage) source.map(::PaymentRow) else rows
                val dateLabels = if (new && initializePage) PaymentDayLabels() else labels
                for (i in source.indices) {
                    sink = if (new) projected(newRows, dateLabels, i, false) else legacy(source, i, false)
                }
            }
            return (System.nanoTime() - t).toDouble() / 50 / 1e6
        }
        repeat(30) { measure(false); measure(true) }
        val before = mutableListOf<Double>()
        val after = mutableListOf<Double>()
        repeat(61) { i ->
            if (i % 2 == 0) { before.add(measure(false)); after.add(measure(true)) }
            else { after.add(measure(true)); before.add(measure(false)) }
        }
        output.add("""{"label":"$name","beforeMs":${stats(before)},"afterMs":${stats(after)}}""")
    }
    check(sink != null)
    println("""{"jvm":"${System.getProperty("java.version")}","rowsPerPage":$ROWS,"samples":61,"passesPerSample":50,"results":[${output.joinToString(",\n")}]}""")
}
