package org.familyfinance.app

internal data class Member(val id: String, val label: String)

internal class Household(val members: List<Member>) {
    fun label(id: String): String = members.firstOrNull { it.id == id }?.label ?: id
    fun ids(): MutableList<String> = (listOf("") + members.map { it.id }).toMutableList()
    fun labels(): MutableList<String> = (listOf("Everyone") + members.map { it.label }).toMutableList()
    fun ownerIndex(id: String): Int = members.filter { it.id != "joint" }.indexOfFirst { it.id == id }
    fun feedOwner(feed: String): String {
        if (feed in listOf("op", "t212", "bybit")) return members.firstOrNull { it.id != "joint" }?.id ?: ""
        val prefix = listOf("op_", "nordea_", "revolut_", "monobank_", "t212_", "bybit_").firstOrNull { feed.startsWith(it) } ?: return ""
        val id = feed.removePrefix(prefix)
        return if (members.any { it.id == id }) id else ""
    }
    fun provider(feed: String): String? = when {
        feed == "op" || feed.startsWith("op_") -> "op"
        feed.startsWith("nordea_") -> "nordea"
        feed.startsWith("revolut_") -> "revolut"
        feed.startsWith("monobank_") -> "monobank"
        feed == "t212" || feed.startsWith("t212_") -> "trading212"
        feed == "bybit" || feed.startsWith("bybit_") -> "bybit"
        else -> null
    }
    fun feedOrder(feed: String): Int {
        val owner = feedOwner(feed)
        val index = members.indexOfFirst { it.id == owner }.let { if (it < 0) members.size else it }
        val providers = listOf("op", "nordea", "revolut", "monobank", "trading212", "bybit")
        val bank = providers.indexOf(provider(feed)).let { if (it < 0) providers.size else it }
        return index * (providers.size + 1) + bank
    }
}
