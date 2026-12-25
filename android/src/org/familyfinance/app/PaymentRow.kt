package org.familyfinance.app

import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

/** List-facing fields read once per page; edits still use the original API record. */
internal class PaymentRow(val source: JSONObject) {
    val id = source.optString("id")
    val date = source.optString("date")
    val name = source.optString("name")
    val category = source.optString("category")
    val owner = source.optString("owner")
    val label = source.optString("label")
    val merchant = source.optString("merchant")
    val flow = source.optString("flow")
    val isPending = source.optBoolean("pending")
    val excludedFromAnalytics = source.optBoolean("excludedFromAnalytics")
    val amount: Double? = if (source.isNull("amount")) null else source.optDouble("amount")
    val daySpent = source.optDouble("daySpent", 0.0)
}

/** The expensive labels belong to visible day groups, not individual payment rows. */
internal class PaymentDayLabels(private val clockMs: () -> Long = System::currentTimeMillis, private val zone: () -> ZoneId = { ZoneId.of("Europe/Helsinki") }) {
    private var cachedZone: ZoneId? = null
    private var today: LocalDate = LocalDate.MIN
    private var yesterday: LocalDate = LocalDate.MIN
    private var validFrom = Long.MAX_VALUE
    private var validUntil = Long.MIN_VALUE
    private val cache = HashMap<String, String>(MAX_LABELS)

    fun label(date: String): String {
        val now = clockMs()
        val currentZone = zone()
        if (now < validFrom || now >= validUntil || currentZone != cachedZone) {
            cachedZone = currentZone
            today = Instant.ofEpochMilli(now).atZone(currentZone).toLocalDate()
            val tomorrow = today.plusDays(1)
            yesterday = today.minusDays(1)
            validFrom = today.atStartOfDay(currentZone).toInstant().toEpochMilli()
            validUntil = tomorrow.atStartOfDay(currentZone).toInstant().toEpochMilli()
            cache.clear()
        }
        cache[date]?.let { return it }
        val formatted = try {
            val day = LocalDate.parse(date)
            when {
                day == today -> "Today"
                day == yesterday -> "Yesterday"
                day.year == today.year -> day.format(THIS_YEAR)
                else -> day.format(OTHER_YEAR)
            }
        } catch (_: DateTimeParseException) {
            date
        }
        if (cache.size == MAX_LABELS) cache.clear()
        cache[date] = formatted
        return formatted
    }

    private companion object {
        const val MAX_LABELS = 192
        val THIS_YEAR: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMMM", Locale.ENGLISH)
        val OTHER_YEAR: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH)
    }
}
