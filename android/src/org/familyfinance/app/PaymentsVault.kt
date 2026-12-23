package org.familyfinance.app

import android.content.Context
import org.json.JSONObject
import java.nio.charset.StandardCharsets

internal class PaymentsVault(context: Context) {
    private val vault: Vault

    init {
        vault = Vault(context, "payments.v1", "finance-payments-v1")
    }

    @Throws(Exception::class)
    fun read(client: String): JSONObject? {
        val value = vault.read()
        if (client.isEmpty() || client != value.optString("client")) return null
        val page = value.optJSONObject("defaultPage")
        return if (valid(page)) page else null
    }

    @Throws(Exception::class)
    fun save(client: String, page: JSONObject?) {
        if (client.isEmpty() || !valid(page)) return
        val value = JSONObject().put("client", client).put("defaultPage", page)
        // Keep the file within Vault's authenticated-read size bound including the tag and IV.
        if (value.toString().toByteArray(StandardCharsets.UTF_8).size <= 512000 - 28) vault.save(value)
    }

    @Throws(Exception::class)
    fun clear() {
        vault.clear()
    }

    companion object {
        fun valid(page: JSONObject?): Boolean {
            val rows = if (page == null) null else page.optJSONArray("shown")
            if (rows == null || rows.length() > 70 || page!!.optInt("total", -1) < rows.length()) return false
            for (i in 0..<rows.length()) {
                val row = rows.optJSONObject(i)
                if (row == null || row.optString("id").isEmpty() || (row.opt("name") !is String)) return false
            }
            return true
        }
    }
}
