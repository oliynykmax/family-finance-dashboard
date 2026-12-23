package org.familyfinance.app

internal fun paymentEditCategory(original: String, manual: String?, suggested: String?, merchantChanged: Boolean): String =
    manual ?: suggested?.takeIf { merchantChanged && it.isNotBlank() } ?: original
