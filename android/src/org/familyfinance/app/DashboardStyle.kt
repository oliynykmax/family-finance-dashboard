package org.familyfinance.app

/** Native counterparts of app.html's palette and the web payment icon's category groups.  */
internal object DashboardStyle {
    private val LIGHT =
        intArrayOf(-0x656566, -0xda8220, -0xb8dd0, -0xff476c, -0xd5a00, -0x118054, -0xff75e9, -0x95b31e, -0x13b9b9)
    private val DARK =
        intArrayOf(-0x949495, -0xcc7313, -0x1899dc, -0xff5778, -0x2d71fb, -0x1db275, -0xf553dd, -0x677811, -0x149d9d)

    fun slot(dark: Boolean, group: Int): Int {
        return (if (dark) DARK else LIGHT)[group]
    }

    private val categories = listOf(
        listOf("Fees & charges", "Cash withdrawal", "Other spending"),
        listOf("Transport", "Travel & hotels"),
        listOf("Groceries", "Restaurants & cafes", "Alcohol & bars"),
        listOf("Health & beauty", "Education"),
        listOf("Shopping & household", "Clothing", "Electronics"),
        listOf("Sports & hobbies", "Entertainment & events", "Subscriptions & software"),
        listOf("Gifts & donations", "Family support"),
        listOf("Rent & housing", "Utilities & phone"),
        listOf("Wedding"),
    )

    fun category(dark: Boolean, category: String?, flow: String): Int {
        if (flow == "income") return slot(dark, 6)
        if (flow != "expense") return slot(dark, 0)
        val group = categories.indexOfFirst { category != null && category in it }
        return slot(dark, if (group < 0) 7 else group)
    }

    /** Same per-category tints as the web chart, without changing the icon palette. */
    fun spendingChart(dark: Boolean, category: String): Int {
        val group = categories.indexOfFirst { category in it }
        if (group < 0) return slot(dark, 0)
        val base = slot(dark, group)
        val tint = when (categories[group].indexOf(category)) {
            1 -> .32
            2 -> .55
            else -> return base
        }
        fun channel(shift: Int): Int {
            val value = (base ushr shift) and 255
            return Math.round(value + (255 - value) * tint).toInt() shl shift
        }
        return 0xff000000.toInt() or channel(16) or channel(8) or channel(0)
    }

    fun owner(dark: Boolean, owner: String, index: Int): Int {
        if (owner == "joint") return slot(dark, 3)
        return when (index) {
            0 -> slot(dark, 1)
            1 -> slot(dark, 2)
            else -> if (index < 0) slot(dark, 0) else
                android.graphics.Color.HSVToColor(floatArrayOf((index * 137.508f) % 360f, .58f, if (dark) .84f else .72f))
        }
    }
}
