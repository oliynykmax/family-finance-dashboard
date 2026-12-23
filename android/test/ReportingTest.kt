package org.familyfinance.app
import java.time.Instant

fun main() {
    val config = Reporting("USD", 1.25, "America/New_York")
    check(config.money(12.8) == "USD 16.00")
    check(config.money(-12.8) == "-USD 16.00")
    check(config.today(Instant.parse("2026-07-01T02:00:00Z")) == "2026-06-30")
    check(config.describe().contains("Fixed rate: 1 EUR = 1.25 USD"))
    check(Reporting().money(12.8) == "€12.80")
    check(runCatching { Reporting("EUR", 2.0) }.isFailure)
    println("Reporting amounts, explicit FX and local date verified")
}
