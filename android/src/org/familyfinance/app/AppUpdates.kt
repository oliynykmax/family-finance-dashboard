package org.familyfinance.app

import android.content.DialogInterface
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import android.widget.Toast
import org.familyfinance.app.FinanceApi.Tokens
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.function.Consumer
import javax.net.ssl.HttpsURLConnection

internal class AppUpdates(private val activity: MainActivity) {
    private val preferences: SharedPreferences
    private var running = false
    private var manualRequested = false
    private var showing = false
    private var panel: UpdatePanel? = null
    private var offered: Release? = null
    private var queuedManualOffer: Release? = null
    private var queuedAt: Long = 0
    private var awaitingPermission = false
    private var settingsReturned = false
    private var installIntent = 0
    private var install: NativeInstall.Job? = null
    private var androidConfirmation: Intent? = null
    private var nextCheck: Long = 0
    private val tick = Runnable { this.tick() }

    init {
        preferences = activity.getSharedPreferences("app-updates", 0)
    }

    fun foreground() {
        nextCheck = 0
    }

    fun window(focused: Boolean) {
        activity.ui.removeCallbacks(tick)
        if (focused) tick()
    }

    private fun tick() {
        if (activity.isDestroyed() || activity.isFinishing() || !activity.hasWindowFocus()) return
        if (activity.canPromptForUpdate()) {
            if (!showing && !NativeInstall.busy() && resumeSourceConsent()) {
                scheduleTick()
                return
            }
            val queued = queuedManualOffer
            queuedManualOffer = null
            if (queued != null && SystemClock.elapsedRealtime() - queuedAt < 30000 && !showing && !NativeInstall.busy()) showOffer(
                queued,
                true
            )
            else check(false)
        }
        scheduleTick()
    }

    private fun scheduleTick() {
        activity.ui.postDelayed(tick, CHECK_INTERVAL_MS)
    }

    fun check(manual: Boolean) {
        if (showing) return
        if (NativeInstall.busy()) {
            if (manual) message("Android is already installing an update.")
            return
        }
        if (running) {
            manualRequested = manualRequested or manual
            return
        }
        val now = SystemClock.elapsedRealtime()
        if (!manual && now < nextCheck) return
        nextCheck = now + CHECK_INTERVAL_MS
        running = true
        manualRequested = manual
        // Never block restore, sync, or edit requests on release metadata I/O.
        IO.execute(Runnable {
            try {
                val installed = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0)
                val version =
                    if (Build.VERSION.SDK_INT >= 28) installed.getLongVersionCode() else installed.versionCode.toLong()
                val release: Release = fetch()
                activity.runOnUiThread(Runnable { checked(release, version) })
            } catch (e: Exception) {
                activity.runOnUiThread(Runnable { checked(null, 0) })
            }
        })
    }

    private fun checked(release: Release?, installed: Long) {
        running = false
        if (activity.isDestroyed() || activity.isFinishing()) return
        val manual = manualRequested
        manualRequested = false
        if (release == null) {
            if (manual) message("Couldn’t check for updates. Try again later.")
            return
        }
        if (release.code() <= installed) {
            if (manual) message("Finance Dashboard is up to date.")
            return
        }
        // Prompt only on the main screen. Recheck when focus returns if a dialog or login took it.
        if (!activity.canPromptForUpdate() || !activity.hasWindowFocus()) {
            if (manual) {
                queuedManualOffer = release
                queuedAt = SystemClock.elapsedRealtime()
            }
            nextCheck = 0
            return
        }
        showOffer(release, manual)
    }

    private fun showOffer(release: Release, manual: Boolean) {
        val now = System.currentTimeMillis()
        val until = preferences.getLong("deferUntil", 0)
        if (!manual && preferences.getLong(
                "deferredCode",
                0
            ) == release.code() && now < until && until - now <= DEFER_MS
        ) return
        showing = true
        offered = release
        panel = UpdatePanel(activity, release.name(), Runnable { this.cancelOffer() })
        panel!!.setOnDismissListener(DialogInterface.OnDismissListener { d: DialogInterface? ->
            showing = false
            awaitingPermission = false
            androidConfirmation = null
            panel = null
            offered = null
            install = null
            installIntent++
        })
        offer()
        panel!!.open()
    }

    private fun offer() {
        if (panel == null) return
        if (activity.tokens == null) {
            panel!!.content(
                "Sign in to install this update here. Your dashboard data stays in place.", null,
                "Sign in", Runnable {
                    closeOffer()
                    activity.beginLogin()
                }, "Later", Runnable { this.cancelOffer() },
                "Download in browser", Runnable { this.openBrowser() }, true
            )
        } else {
            panel!!.content(
                "Download and install this signed update without leaving the app. Your dashboard data stays in place.",
                null,
                "Install update",
                Runnable { this.installUpdate() },
                "Later",
                Runnable { this.cancelOffer() },
                null,
                null,
                true
            )
        }
    }

    private fun installUpdate() {
        if (panel == null || offered == null) return
        if (activity.tokens == null) {
            offer()
            return
        }
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            panel!!.content(
                "Allow Finance Dashboard to install its own updates in Android settings. You only have to do this once.",
                null,
                "Open Android settings",
                Runnable { this.openInstallSettings() },
                "Later",
                Runnable { this.cancelOffer() },
                null,
                null,
                true
            )
            return
        }
        startDownload()
    }

    private fun openInstallSettings() {
        val release = offered ?: return
        if (panel == null || activity.tokens == null) return
        try {
            val pending: JSONObject = JSONObject().put("versionCode", release.code()).put("versionName", release.name())
                .put("sha256", release.sha256).put("packageName", BuildProfile.PACKAGE_NAME)
                .put("client", clientDigest()).put("until", System.currentTimeMillis() + SOURCE_CONSENT_MS)
            // Android can kill this process as it grants the permission.
            if (!preferences.edit().putString(SOURCE_CONSENT, pending.toString())
                    .commit()
            ) throw IOException("Couldn’t save install permission request")
            awaitingPermission = true
            activity.startActivityForResult(
                Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())
                ), INSTALL_SOURCE_SETTINGS
            )
        } catch (e: Exception) {
            clearSourceConsent()
            awaitingPermission = false
            failed("Android wouldn’t open the install permission settings.", true)
        }
    }

    fun installPermissionResult() {
        settingsReturned = true
        if (!awaitingPermission || panel == null) {
            if (activity.hasWindowFocus()) window(true)
            return
        }
        settingsReturned = false
        awaitingPermission = false
        clearSourceConsent()
        if (activity.getPackageManager().canRequestPackageInstalls()) installUpdate()
        else panel!!.content(
            "Install permission is still off. Nothing was downloaded.", null,
            "Open Android settings", Runnable { this.openInstallSettings() }, "Later", Runnable { this.cancelOffer() },
            "Download in browser", Runnable { this.openBrowser() }, true
        )
    }

    @Throws(Exception::class)
    private fun clientDigest(): String? {
        val session = activity.tokens ?: return ""
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest(session.client.toByteArray(StandardCharsets.UTF_8))
        return Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    private fun clearSourceConsent() {
        preferences.edit().remove(SOURCE_CONSENT).apply()
    }

    private fun resumeSourceConsent(): Boolean {
        val pending = preferences.getString(SOURCE_CONSENT, null)
        if (pending == null) return false
        try {
            val record = JSONObject(pending)
            val remaining = record.getLong("until") - System.currentTimeMillis()
            if (remaining <= 0 || remaining > SOURCE_CONSENT_MS || activity.tokens == null || (record.getString("client") != clientDigest())) {
                clearSourceConsent()
                return false
            }
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                if (settingsReturned) clearSourceConsent()
                return false
            }
            val release = Release.Companion.parse(pending)
            val installed = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0)
            val version =
                if (Build.VERSION.SDK_INT >= 28) installed.getLongVersionCode() else installed.versionCode.toLong()
            clearSourceConsent()
            if (release.code() <= version) return false
            showOffer(release, true)
            if (settingsReturned) {
                settingsReturned = false
                installUpdate()
            }
            return true
        } catch (e: Exception) {
            clearSourceConsent()
            return false
        }
    }

    private fun startDownload() {
        val intent = ++installIntent
        val release = offered ?: return
        androidConfirmation = null
        panel!!.content(
            "Preparing a secure download…",
            -1,
            null,
            null,
            "Cancel",
            Runnable { this.cancelOffer() },
            null,
            null,
            true
        )
        activity.request<String>(
            MainActivity.Job { session: Tokens -> session.access },
            Consumer { token: String? ->
                if (panel == null || installIntent != intent || activity.isDestroyed()) return@Consumer
                install = NativeInstall.start(activity, release, token ?: "", object : NativeInstall.Listener {
                    override fun progress(status: String, percent: Int) {
                        if (panel == null || installIntent != intent || androidConfirmation != null) return
                        if (status.startsWith("Installing")) {
                            panel!!.content(status, percent, null, null, null, null, null, null, false)
                        } else panel!!.progress(status, percent)
                    }

                    override fun confirmation(systemIntent: Intent?) {
                        if (panel == null || installIntent != intent) return
                        androidConfirmation = systemIntent
                        panel!!.content(
                            "Android needs your approval to finish installing.",
                            null,
                            "Continue to Android",
                            Runnable { this@AppUpdates.openAndroidConfirmation() },
                            "Cancel",
                            Runnable { this@AppUpdates.cancelOffer() },
                            null,
                            null,
                            true
                        )
                        if (panel!!.isShowing() && panel!!.getWindow()!!.getDecorView()
                                .hasWindowFocus()
                        ) openAndroidConfirmation()
                    }

                    override fun finished(installed: Boolean, status: String?, fallback: Boolean) {
                        if (panel == null || installIntent != intent) return
                        install = null
                        androidConfirmation = null
                        if (installed) {
                            defer(release)
                            closeOffer()
                            message(status)
                        } else failed(status, fallback)
                    }
                })
                if (install == null) failed("Android is already handling another update.", false)
            },
            Runnable {
                if (panel != null && installIntent == intent) failed(
                    "Couldn’t prepare the download. Try again.",
                    false
                )
            })
    }

    private fun openAndroidConfirmation() {
        val confirmation = androidConfirmation
        if (confirmation == null || panel == null) return
        try {
            activity.startActivity(confirmation)
            androidConfirmation = null
            panel!!.content(
                "Waiting for Android to finish installing…",
                -1,
                null,
                null,
                "Cancel",
                Runnable { this.cancelOffer() },
                null,
                null,
                true
            )
        } catch (e: RuntimeException) {
            if (install != null) install!!.cancel()
            install = null
            androidConfirmation = null
            failed("Android wouldn’t open its installation confirmation.", true)
        }
    }

    private fun failed(reason: String?, fallback: Boolean) {
        if (panel != null) panel!!.content(
            reason ?: "Couldn’t install the update.",
            null,
            "Try again",
            Runnable { this.installUpdate() },
            "Later",
            Runnable { this.cancelOffer() },
            if (fallback) "Download in browser" else null,
            Runnable { this.openBrowser() },
            true
        )
    }

    private fun openBrowser() {
        val release = offered
        if (release == null) return
        try {
            activity.startActivity(
                Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse(release.apkUrl())
                ).addCategory(Intent.CATEGORY_BROWSABLE)
            )
            clearSourceConsent()
            defer(release)
            closeOffer()
        } catch (e: RuntimeException) {
            message("Couldn’t open the update download.")
        }
    }

    private fun cancelOffer() {
        if (install != null && !install!!.cancel()) return
        clearSourceConsent()
        if (offered != null) defer(offered!!)
        closeOffer()
    }

    private fun closeOffer() {
        if (panel != null) panel!!.dismiss()
    }

    fun sessionEnded() {
        clearSourceConsent()
        settingsReturned = false
        detach()
    }

    private fun detach() {
        queuedManualOffer = null
        if (install != null) install!!.detach()
        closeOffer()
    }

    fun destroy() {
        activity.ui.removeCallbacks(tick)
        detach()
    }

    private fun defer(release: Release) {
        preferences.edit().putLong("deferredCode", release.code())
            .putLong("deferUntil", System.currentTimeMillis() + DEFER_MS).apply()
    }

    private fun message(text: String?) {
        Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()
    }

    internal class Release(private val code: Long, private val name: String, val sha256: String) {
        fun code(): Long {
            return code
        }

        fun name(): String {
            return name
        }

        // Derive the APK URL; the manifest cannot redirect the app to an arbitrary host.
        private fun file(): String {
            return code.toString() + "/FamilyFinance-" + sha256 + ".apk"
        }

        fun apkUrl(): String {
            return ROOT + file()
        }

        fun nativeUrl(): String {
            return FinanceApi.ORIGIN + "/mcp/android/update/apk/" + file()
        }

        fun digest(): ByteArray {
            val bytes = ByteArray(32)
            for (i in bytes.indices) bytes[i] =
                ((sha256[i * 2].digitToInt(16) shl 4) or sha256[i * 2 + 1].digitToInt(16)).toByte()
            return bytes
        }

        companion object {
            @Throws(Exception::class)
            fun parse(json: String): Release {
                val manifest = JSONObject(json)
                val code = manifest.get("versionCode")
                val name = manifest.get("versionName")
                val hash = manifest.get("sha256")
                if (!(code is Int || code is Long) || (name !is String) || (hash !is String) || (BuildProfile.PACKAGE_NAME != manifest.optString(
                        "packageName"
                    ))
                ) throw IOException("Invalid update metadata")
                val version = (code as Number).toLong()
                val label = name
                val sha = hash
                if (version <= 0 || version > 2100000000L || !label.matches("[0-9]+(?:\\.[0-9]+){1,3}".toRegex()) || label.length > 24 || !sha.matches(
                        "[0-9a-f]{64}".toRegex()
                    )
                ) throw IOException("Invalid update version")
                return Release(version, label, sha)
            }
        }
    }

    companion object {
        val ROOT: String = FinanceApi.ORIGIN + "/android/releases/"
        private val CHECK_INTERVAL_MS = 5L * 60 * 1000
        private val DEFER_MS = 24L * 60 * 60 * 1000
        private const val MAX_MANIFEST_BYTES = 4096
        private val IO: ExecutorService = Executors.newSingleThreadExecutor()
        const val INSTALL_SOURCE_SETTINGS: Int = 645
        private val SOURCE_CONSENT_MS = 5L * 60 * 1000
        private const val SOURCE_CONSENT = "sourceConsent"

        @Throws(Exception::class)
        private fun fetch(): Release {
            val connection = URL(ROOT + "latest.json").openConnection() as HttpsURLConnection
            connection.setInstanceFollowRedirects(false)
            connection.setUseCaches(false)
            connection.setConnectTimeout(5000)
            connection.setReadTimeout(5000)
            connection.setRequestProperty("Accept", "application/json")
            try {
                if (connection.getResponseCode() != 200 || connection.getContentLengthLong() > MAX_MANIFEST_BYTES) throw IOException(
                    "Update manifest unavailable"
                )
                connection.getInputStream().use { input ->
                    ByteArrayOutputStream().use { bytes ->
                        val buffer = ByteArray(512)
                        var n: Int
                        while ((input.read(buffer).also { n = it }) != -1) {
                            if (bytes.size() + n > MAX_MANIFEST_BYTES) throw IOException("Update manifest too large")
                            bytes.write(buffer, 0, n)
                        }
                        return Release.Companion.parse(bytes.toString(StandardCharsets.UTF_8.name()))
                    }
                }
            } finally {
                connection.disconnect()
            }
        }
    }
}
