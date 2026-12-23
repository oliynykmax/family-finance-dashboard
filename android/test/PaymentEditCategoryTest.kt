package org.familyfinance.app

fun main() {
    check(paymentEditCategory("Other spending", null, "Groceries", true) == "Groceries")
    check(paymentEditCategory("Other spending", "Gifts", "Groceries", true) == "Gifts")
    check(paymentEditCategory("Other spending", null, "Groceries", false) == "Other spending")
    check(paymentEditCategory("Other spending", null, null, true) == "Other spending")
    check(paymentEditCategory("Other spending", null, "", true) == "Other spending")
}
