package org.familyfinance.app

import java.time.ZoneId
import java.time.LocalDate
import java.time.Instant
import java.util.Currency
import java.util.Locale
import java.text.NumberFormat

/** The server's reporting preference. Ledger and plan amounts remain EUR. */
internal data class Reporting(
    val currency: String = "EUR",
    val eurRate: Double = 1.0,
    val timeZone: String = "Europe/Helsinki",
) {
    val zone: ZoneId = ZoneId.of(timeZone)
    init {
        require(currency.matches(Regex("[A-Z]{3}")))
        Currency.getInstance(currency)
        require(eurRate.isFinite() && eurRate > 0 && eurRate <= 1e6 && (currency != "EUR" || eurRate == 1.0))
    }
    fun value(eur: Double) = eur * eurRate
    fun today(now: Instant = Instant.now()) = LocalDate.ofInstant(now, zone).toString()
    fun describe() = if (currency == "EUR") "" else "Estimates in $currency · Fixed rate: 1 EUR = $eurRate $currency · Plans entered in EUR"
    private val numbers = (0..2).map { digits ->
        NumberFormat.getNumberInstance(Locale.US).apply {
            minimumFractionDigits = digits
            maximumFractionDigits = digits
        }
    }
    private fun number(amount: Double, digits: Int): String = numbers[digits].format(amount)
    fun money(eur: Double, digits: Int = 2): String {
        val amount = value(eur)
        val sign = if (amount < 0) "-" else ""
        val prefix = if (currency == "EUR") "€" else "$currency "
        return sign + prefix + number(kotlin.math.abs(amount), digits)
    }
    fun tick(eur: Double): String =
        if (kotlin.math.abs(value(eur)) >= 1000) money(eur / 1000, 1) + "k" else money(eur, 0)
}
