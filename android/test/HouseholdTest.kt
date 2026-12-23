package org.familyfinance.app

fun main() {
    val solo = Household(listOf(Member("alex", "Alex")))
    check(solo.ids() == listOf("", "alex"))
    check(solo.feedOwner("op") == "alex")
    val family = Household(listOf(Member("alex", "Alex"), Member("bo", "Bo"), Member("third_person", "Third"), Member("joint", "Together")))
    check(family.ids() == listOf("", "alex", "bo", "third_person", "joint"))
    check(family.labels().last() == "Together")
    check(family.feedOwner("op_third_person") == "third_person")
    check(family.feedOwner("monobank_bo") == "bo")
    check(family.feedOwner("t212_bo") == "bo")
    check(family.feedOwner("bybit_third_person") == "third_person")
    check(family.provider("t212_bo") == "trading212")
    check(family.feedOwner("revolut_joint") == "joint")
    check(family.feedOwner("cash") == "")
    check(family.provider("op_third_person") == "op")
    check(family.ownerIndex("third_person") == 2)
    check(family.feedOrder("revolut_alex") < family.feedOrder("revolut_bo"))
    check(family.copyForTest())
    println("Solo, multi-member, joint and stable account ownership verified.")
}
private fun Household.copyForTest() = Household(members.map { if (it.id == "bo") it.copy(label = "Renamed") else it }).let { it.label("bo") == "Renamed" && it.feedOwner("monobank_bo") == "bo" }
