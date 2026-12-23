package org.familyfinance.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.*
import org.familyfinance.app.AppUpdates.Release
import java.io.*
import java.net.URL
import java.security.MessageDigest
import java.util.*
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.Volatile
import kotlin.math.min

internal object NativeInstall {
    private val MAX_APK_BYTES = 2 * 1024 * 1024
    private const val APK_TYPE = "application/vnd.android.package-archive"
    private const val RESULT_ACTION = BuildProfile.PACKAGE_NAME + ".NATIVE_UPDATE_RESULT"
    private const val CACHE_PREFIX = "finance-install-"
    private val IO: ExecutorService = Executors.newSingleThreadExecutor()
    private val UI = Handler(Looper.getMainLooper())
    private var active: Job? = null

    @Synchronized
    private fun currentJob() = active

    @Synchronized
    fun busy(): Boolean {
        return active != null
    }

    @Synchronized
    fun start(context: Context, release: Release, accessToken: String, listener: Listener): Job? {
        if (active != null) return null
        val job = Job(context.getApplicationContext(), release, listener)
        active = job
        IO.execute(Runnable { job.run(accessToken) })
        return job
    }

    @Synchronized
    private fun owns(job: Job?): Boolean {
        return active == job
    }

    @Synchronized
    private fun release(job: Job?) {
        if (active == job) active = null
    }

    private fun version(info: PackageInfo): Long {
        return if (Build.VERSION.SDK_INT >= 28) info.getLongVersionCode() else info.versionCode.toLong()
    }

    private fun signers(info: PackageInfo): Array<Signature?> {
        if (Build.VERSION.SDK_INT >= 28) return if (info.signingInfo == null) arrayOfNulls<Signature>(0) else info.signingInfo!!.getApkContentsSigners()
        return (if (info.signatures == null) kotlin.arrayOfNulls<android.content.pm.Signature>(0) else info.signatures)!!
    }

    private fun prefs(c: Context): SharedPreferences {
        return c.getSharedPreferences("app-native-install", Context.MODE_PRIVATE)
    }

    private fun cleanOrphans(c: Context) {
        val p = prefs(c)
        val previous = p.getInt("session", -1)
        if (previous >= 0) NativeInstall.discard(c, previous, p.getString("marker", "")!!)
        val files = c.getCacheDir().listFiles(FilenameFilter { dir: File?, name: String? ->
            name!!.startsWith(
                CACHE_PREFIX
            ) && name.endsWith(".apk")
        })
        if (files != null) for (file in files) file.delete()
    }

    private fun discard(c: Context, id: Int, marker: String) {
        try {
            c.getPackageManager().getPackageInstaller().abandonSession(id)
        } catch (ignored: RuntimeException) {
        }
        clearMarker(c, id, marker)
    }

    @Synchronized
    private fun setMarker(c: Context, id: Int, marker: String?): Boolean {
        return prefs(c).edit().putInt("session", id).putString("marker", marker).commit()
    }

    @Synchronized
    private fun clearMarker(c: Context, id: Int, marker: String) {
        val p = prefs(c)
        if (p.getInt("session", -1) == id && marker == p.getString("marker", null)) p.edit().clear().apply()
    }

    internal interface Listener {
        fun progress(message: String, percent: Int)
        fun confirmation(systemIntent: Intent?)
        fun finished(installed: Boolean, message: String?, browserFallback: Boolean)
    }

    internal class Job(private val context: Context, private val release: Release, private val listener: Listener) {
        val marker = UUID.randomUUID().toString()

        @Volatile
        private var cancelled = false
        private var sessionId = -1
        private var committed = false
        private var pendingUserAction = false
        private var detached = false

        fun cancel(): Boolean {
            val id: Int
            synchronized(this) {
                if (committed && !pendingUserAction) return false
                cancelled = true
                id = sessionId
            }
            if (id >= 0) IO.execute(Runnable { discard(context, id, marker) })
            release(this)
            return true
        }

        fun detach() {
            if (!cancel()) {
                synchronized(this) { detached = true }
            }
        }

        @Throws(IOException::class)
        private fun ensureRunning() {
            if (cancelled) throw IOException("Cancelled")
        }

        private fun progress(message: String, percent: Int) {
            UI.post(Runnable { if (owns(this) && !cancelled) listener.progress(message, percent) })
        }

        fun run(token: String?) {
            var apk: File? = null
            var staged = false
            try {
                ensureRunning()
                cleanOrphans(context)
                apk = File.createTempFile(CACHE_PREFIX, ".apk", context.getCacheDir())
                fetch(apk, token)
                progress("Verifying this update…", 100)
                verify(apk)
                ensureRunning()
                stage(apk)
                staged = true
            } catch (e: Rejected) {
                finish(false, e.message, e.browserFallback)
            } catch (e: Exception) {
                finish(false, "Couldn’t prepare the update. Try again.", false)
            } finally {
                if (apk != null) apk.delete()
                if (!staged && sessionId >= 0) discard(context, sessionId, marker)
            }
        }

        @Throws(Exception::class)
        private fun fetch(target: File?, token: String?) {
            if (token == null || token.isEmpty()) throw Rejected("Sign in again to download this update.", true)
            val c = URL(release.nativeUrl()).openConnection() as HttpsURLConnection
            c.setInstanceFollowRedirects(false)
            c.setUseCaches(false)
            c.setRequestMethod("GET")
            c.setConnectTimeout(10000)
            c.setReadTimeout(15000)
            c.setRequestProperty("Authorization", "Bearer " + token)
            c.setRequestProperty("Accept", APK_TYPE)
            c.setRequestProperty("Accept-Encoding", "identity")
            try {
                val code = c.getResponseCode()
                if (code == 401 || code == 403) throw Rejected(
                    "This session can’t download the APK. Sign in again or use your browser.",
                    true
                )
                if (code == 404 || code == 410) throw Rejected("This build isn’t available for in-app download.", true)
                if (code != 200) throw IOException("Download failed")
                val mime = c.getContentType()
                val length = c.getContentLengthLong()
                if (mime == null || !APK_TYPE.equals(
                        mime.split(";".toRegex(), limit = 2).toTypedArray()[0].trim { it <= ' ' },
                        ignoreCase = true
                    ) || length > MAX_APK_BYTES
                ) throw Rejected("The download didn’t match the expected APK.", false)
                val digest = MessageDigest.getInstance("SHA-256")
                val deadline = SystemClock.elapsedRealtime() + 120000
                var total = 0
                var last = -1
                c.getInputStream().use { `in` ->
                    FileOutputStream(target).use { out ->
                        progress("Downloading update…", 0)
                        val chunk = ByteArray(16384)
                        var n: Int
                        while ((`in`.read(chunk).also { n = it }) != -1) {
                            ensureRunning()
                            if (n > MAX_APK_BYTES - total || SystemClock.elapsedRealtime() > deadline) throw Rejected(
                                "The download didn’t match the expected APK.",
                                false
                            )
                            out.write(chunk, 0, n)
                            digest.update(chunk, 0, n)
                            total += n
                            val percent = if (length > 0) min(100, total * 100L / length).toInt() else -1
                            if (percent >= last + 5) {
                                progress("Downloading update…", percent)
                                last = percent
                            }
                        }
                    }
                }
                if (total == 0 || (length >= 0 && length != total.toLong()) || !MessageDigest.isEqual(
                        digest.digest(),
                        release.digest()
                    )
                ) throw Rejected("Verification failed. No update was installed.", false)
            } finally {
                c.disconnect()
            }
        }

        @Throws(Exception::class)
        private fun verify(apk: File) {
            val pm = context.getPackageManager()
            val flags =
                if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
            val installed = pm.getPackageInfo(context.getPackageName(), flags)
            val incoming = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags)
            if (incoming == null || (installed.packageName != incoming.packageName) || version(incoming) != release.code() || version(
                    incoming
                ) <= version(installed) || (release.name() != incoming.versionName)
            ) throw Rejected("This APK isn’t a newer Finance Dashboard build. Nothing was installed.", false)
            val existingSigners = signers(installed)
            val nextSigners = signers(incoming)
            if (existingSigners.size != 1 || nextSigners.size != 1 || (existingSigners[0] != nextSigners[0])) throw Rejected(
                "This build has a different signing certificate. Nothing was installed.",
                false
            )
        }

        @Throws(Exception::class)
        private fun stage(apk: File) {
            val pm = context.getPackageManager()
            if (!pm.canRequestPackageInstalls()) throw Rejected("Android hasn’t allowed updates from this app.", true)
            val installer = pm.getPackageInstaller()
            val params = SessionParams(SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(context.getPackageName())
            params.setSize(apk.length())
            if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
            val id = installer.createSession(params)
            synchronized(this) {
                sessionId = id
                ensureRunning()
            }
            installer.openSession(id).use { session ->
                FileInputStream(apk).use { `in` ->
                    session.openWrite("base.apk", 0, apk.length()).use { out ->
                        val bytes = ByteArray(16384)
                        var n: Int
                        while ((`in`.read(bytes).also { n = it }) != -1) {
                            ensureRunning()
                            out.write(bytes, 0, n)
                        }
                        session.fsync(out)
                    }
                }
            }
            val intent = Intent(context, ResultReceiver::class.java).setAction(RESULT_ACTION)
                .setData(
                    Uri.Builder().scheme("familyfinance-install").authority("result").appendPath(id.toString())
                        .appendPath(marker).build()
                )
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (Build.VERSION.SDK_INT >= 31) flags = flags or PendingIntent.FLAG_MUTABLE
            val callback = PendingIntent.getBroadcast(context, id, intent, flags)
            synchronized(this) {
                ensureRunning()
                if (!setMarker(context, id, marker)) throw IOException("Unable to record installation callback")
                try {
                    installer.openSession(id).use { session ->
                        session.commit(callback.getIntentSender())
                        committed = true
                        progress("Installing… Android may close Finance Dashboard.", 100)
                    }
                } catch (e: Exception) {
                    callback.cancel()
                    throw e
                }
            }
        }

        fun results(status: Int, permission: Intent?) {
            if (!owns(this) || cancelled) return
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                if (permission == null) {
                    finish(false, "Android couldn’t open the installation confirmation.", true)
                    return
                }
                val orphaned: Boolean
                synchronized(this) {
                    pendingUserAction = true
                    orphaned = detached
                }
                if (orphaned) {
                    cancel()
                    return
                }
                listener.confirmation(permission)
            } else if (status == PackageInstaller.STATUS_SUCCESS) finish(true, "Update installed.", false)
            else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) finish(false, "Installation cancelled.", false)
            else if (status == PackageInstaller.STATUS_FAILURE_BLOCKED) finish(
                false,
                "Android blocked this installation.",
                true
            )
            else finish(false, "Android couldn’t install the update. Your current version is unchanged.", false)
        }

        private fun finish(success: Boolean, message: String?, fallback: Boolean) {
            UI.post(Runnable {
                if (!owns(this) || cancelled) return@Runnable
                release(this)
                listener.finished(success, message, fallback)
            })
        }
    }

    class ResultReceiver : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
            val callback = intent.getData()
            if ((RESULT_ACTION != intent.getAction()) || callback == null || ("familyfinance-install" != callback.getScheme()) || ("result" != callback.getAuthority()) || callback.getPathSegments().size != 2) return
            val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
            val marker = callback.getPathSegments().get(1)
            val p = prefs(c)
            if (id < 0 || (id.toString() != callback.getPathSegments().get(0)) || id != p.getInt(
                    "session",
                    -1
                ) || (marker != p.getString("marker", null))
            ) return
            val job = currentJob()
            val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                val permission = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra<Intent?>(
                    Intent.EXTRA_INTENT,
                    Intent::class.java
                ) else intent.getParcelableExtra<Parcelable?>(Intent.EXTRA_INTENT) as Intent?
                if (job == null || (marker != job.marker) || permission == null) {
                    discard(c, id, marker)
                    if (job != null && marker == job.marker) job.results(status, null)
                    return
                }
                job.results(status, permission)
            } else {
                clearMarker(c, id, marker)
                if (job != null && marker == job.marker) job.results(status, null)
            }
        }
    }

    private class Rejected(message: String?, val browserFallback: Boolean) : IOException(message)
}
