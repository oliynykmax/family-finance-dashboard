package org.familyfinance.app

import android.net.Uri
import android.util.Base64
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.lang.Double
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.*
import kotlin.Any
import kotlin.Boolean
import kotlin.ByteArray
import kotlin.Exception
import kotlin.Int
import kotlin.Long
import kotlin.String
import kotlin.Throws
import kotlin.also
import kotlin.arrayOf
import kotlin.math.max

internal object FinanceApi {
    const val ORIGIN: String = BuildProfile.ORIGIN
    private val RESOURCE = ORIGIN + "/mcp"
    const val READ: String = "finance:read"
    const val WRITE: String = "finance:write"
    const val LOGO: String = "finance:logos:write"
    private val REQUESTED = READ + " " + WRITE + " " + LOGO
    private const val MAX_REPLY = 512000
    private const val ANDROID_API = "/mcp/android/v1/"
    private val RNG = SecureRandom()

    @Throws(Exception::class)
    fun refresh(old: Tokens): Tokens {
        if (old.refresh!!.isEmpty()) throw Expired()
        return FinanceApi.token(
            old.client, form(
                "grant_type", "refresh_token", "client_id", old.client,
                "refresh_token", old.refresh, "resource", RESOURCE
            ), old.refresh, old.scope!!
        )
    }

    @Throws(Exception::class)
    private fun token(client: String, form: String, fallback: String, previousScope: String): Tokens {
        val json = call("/oauth/token", form, "application/x-www-form-urlencoded", null)
        val scope = json.optString("scope", previousScope).trim { it <= ' ' }
        val allowed: MutableSet<String?> = HashSet<String?>(Arrays.asList<String?>(READ, WRITE, LOGO))
        if (!allowed.containsAll(Arrays.asList<String?>(*scope.split(" +".toRegex()).dropLastWhile { it.isEmpty() }
                .toTypedArray())) || !Arrays.asList<String?>(*scope.split(" +".toRegex()).dropLastWhile { it.isEmpty() }
                .toTypedArray()).contains(
                READ
            )) throw IOException("Unexpected permissions")
        return Tokens(
            client, json.getString("access_token"), json.optString("refresh_token", fallback),
            System.currentTimeMillis() + 1000L * json.optLong("expires_in", 3600), scope
        )
    }

    @Throws(Exception::class)
    fun snapshot(tokens: Tokens): JSONObject {
        val data = request(tokens, "snapshot") as JSONObject
        validate(data)
        return data
    }

    @Throws(Exception::class)
    fun request(tokens: Tokens, route: String, data: Any? = null): Any {
        val path = ANDROID_API + route
        return call(path, data?.toString(), "application/json", tokens.access).get("data")
    }

    fun analytics(tokens: Tokens, month: String, owner: String, category: String, today: String, merchant: String = ""): JSONObject =
        request(tokens, "analytics", JSONObject().put("month", month).put("owner", owner)
            .put("category", category).put("today", today).put("merchant", merchant)) as JSONObject

    fun mutate(tokens: Tokens, name: String, value: JSONObject?): Any {
        val route = when (name) {
            "setPaymentDeleted" -> "payment-deletion"
            "savePlan" -> "save-plan"
            else -> throw IllegalArgumentException("Invalid action")
        }
        return request(tokens, route, requireNotNull(value))
    }

    @Throws(JSONException::class)
    fun validate(d: JSONObject) {
        d.optJSONObject("reporting")?.let { Reporting(it.getString("currency"), it.getDouble("eurRate"), it.getString("timeZone")) }
        if (!d.getString("month").matches("[0-9]{4}-[0-9]{2}".toRegex())) throw JSONException("Invalid month")
        d.getLong("income")
        d.getJSONObject("plan").getLong("actual")
        for (key in arrayOf<String>("categories", "payments", "history", "accounts")) {
            val rows = d.getJSONArray(key)
            val width = when (key) {
                "categories" -> 3
                "payments" -> 7
                "history" -> 2
                else -> 5
            }
            for (i in 0..<rows.length()) {
                val row = rows.getJSONArray(i)
                if (row.length() != width && (key != "accounts" || row.length() != 7)) throw JSONException("Invalid row")
                row.getDouble(
                    when (key) {
                        "categories", "history" -> 1
                        "payments" -> 3
                        else -> 2
                    }
                )
            }
        }
        if (!d.has("worth") || (!d.isNull("worth") && !Double.isFinite(d.getDouble("worth")))) throw JSONException("Invalid balance")
    }

    @Throws(Exception::class)
    private fun call(path: String, body: String?, type: String?, auth: String?): JSONObject {
        val c = URL(ORIGIN + path).openConnection() as HttpURLConnection
        try {
            c.setConnectTimeout(10000)
            c.setReadTimeout(35000)
            c.setInstanceFollowRedirects(false)
            c.setUseCaches(false)
            c.requestMethod = if (body == null) "GET" else "POST"
            c.setRequestProperty("Accept", "application/json")
            if (auth != null) c.setRequestProperty("Authorization", "Bearer " + auth)
            if (body != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", type)
                val bytes = body.toByteArray(StandardCharsets.UTF_8)
                c.setFixedLengthStreamingMode(bytes.size)
                c.outputStream.use { it.write(bytes) }
            }
            val status = c.getResponseCode()
            if (status == 401 || (path == "/oauth/token" && (status == 400 || status == 403))) throw Expired()
            if (status / 100 != 2) throw IOException("Dashboard request failed")
            val response: String?
            c.getInputStream().use { `in` ->
                ByteArrayOutputStream().use { out ->
                    val b = ByteArray(8192)
                    var n: Int
                    while ((`in`.read(b).also { n = it }) != -1) {
                        if (out.size() + n > MAX_REPLY) throw IOException("Reply too large")
                        out.write(b, 0, n)
                    }
                    response = String(out.toByteArray(), StandardCharsets.UTF_8)
                }
            }
            return JSONObject(response)
        } finally {
            c.disconnect()
        }
    }

    fun form(vararg values: String?): String {
        val out = StringJoiner("&")
        var i = 0
        while (i < values.size) {
            out.add(Uri.encode(values[i]) + "=" + Uri.encode(values[i + 1]))
            i += 2
        }
        return out.toString()
    }

    private fun random(): String? {
        val b = ByteArray(32)
        RNG.nextBytes(b)
        return b64(b)
    }

    private fun b64(b: ByteArray?): String? {
        return Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    }

    internal class Expired : IOException()

    @JvmRecord
    internal data class Tokens(
        val client: String,
        val access: String,
        val refresh: String,
        val expiresAt: Long,
        val scope: String
    ) {
        fun allows(permission: String?): Boolean {
            return Arrays.asList<String?>(*scope!!.split(" +".toRegex()).dropLastWhile { it.isEmpty() }.toTypedArray())
                .contains(permission)
        }

        @Throws(JSONException::class)
        fun json(): JSONObject {
            return JSONObject().put("client", client).put("access", access).put("refresh", refresh)
                .put("expires", expiresAt).put("scope", scope)
        }

        companion object {
            @Throws(JSONException::class)
            fun from(o: JSONObject): Tokens {
                return Tokens(
                    o.getString("client"),
                    o.getString("access"),
                    o.getString("refresh"),
                    o.getLong("expires"),
                    o.optString("scope", READ)
                )
            }
        }
    }

    internal class Login private constructor(
        private val state: String,
        private val verifier: String,
        private val deadline: Long,
        private var client: String?
    ) {
        constructor() : this(random()!!, random()!!, System.currentTimeMillis() + TIMEOUT_MS, null)

        fun remaining(): Long {
            return max(0, deadline - System.currentTimeMillis())
        }

        @Throws(JSONException::class)
        fun saved(): JSONObject {
            return JSONObject().put("state", state).put("verifier", verifier).put("deadline", deadline)
                .put("client", client)
        }

        @Throws(Exception::class)
        fun authorize(): Uri? {
            val reg = JSONObject().put("client_name", "Finance Dashboard for Android")
                .put("redirect_uris", JSONArray().put(CALLBACK)).put("scope", REQUESTED)
                .put("grant_types", JSONArray().put("authorization_code").put("refresh_token"))
                .put("response_types", JSONArray().put("code")).put("token_endpoint_auth_method", "none")
            client = call("/oauth/register", reg.toString(), "application/json", null).getString("client_id")
            val challenge =
                b64(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(StandardCharsets.US_ASCII)))
            return Uri.parse(ORIGIN + "/authorize").buildUpon().appendQueryParameter("client_id", client)
                .appendQueryParameter("redirect_uri", CALLBACK).appendQueryParameter("response_type", "code")
                .appendQueryParameter("scope", REQUESTED).appendQueryParameter("resource", RESOURCE)
                .appendQueryParameter("code_challenge_method", "S256").appendQueryParameter("code_challenge", challenge)
                .appendQueryParameter("state", state).build()
        }

        fun matches(uri: Uri?): Boolean {
            return isCallback(uri) && state == uri!!.getQueryParameter("state")
        }

        @Throws(Exception::class)
        fun finish(uri: Uri): Tokens {
            val client = client ?: throw Expired()
            if (System.currentTimeMillis() > deadline || !matches(uri) || (ORIGIN != uri.getQueryParameter(
                    "iss"
                ))
            ) throw Expired()
            val code = uri.getQueryParameter("code")
            if (uri.getQueryParameter("error") != null || code == null || code.isEmpty()) throw Expired()
            return token(
                client, form(
                    "grant_type", "authorization_code", "client_id", client,
                    "redirect_uri", CALLBACK, "code_verifier", verifier, "resource", RESOURCE, "code", code
                ), "", READ
            )
        }

        companion object {
            val CALLBACK: String = ORIGIN + "/android/sign-in"
            val TIMEOUT_MS: Long = (5 * 60000).toLong()

            @Throws(JSONException::class)
            fun from(saved: JSONObject): Login {
                val deadline = saved.getLong("deadline")
                val remaining = deadline - System.currentTimeMillis()
                if (remaining <= 0 || remaining > TIMEOUT_MS) throw JSONException("Sign-in expired")
                return Login(saved.getString("state"), saved.getString("verifier"), deadline, saved.getString("client"))
            }

            fun isCallback(uri: Uri?): Boolean {
                return uri != null && uri.isHierarchical() && CALLBACK == uri.buildUpon().clearQuery().fragment(null)
                    .build().toString()
                        && uri.getEncodedFragment() == null
            }
        }
    }
}
