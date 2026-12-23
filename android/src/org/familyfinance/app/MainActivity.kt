package org.familyfinance.app

import android.R
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.DialogInterface
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.ConnectivityManager
import android.net.ConnectivityManager.NetworkCallback
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.*
import android.view.View.OnApplyWindowInsetsListener
import android.view.View.OnLongClickListener
import android.view.inputmethod.InputMethodManager
import android.widget.*
import org.familyfinance.app.FinanceApi.Expired
import org.familyfinance.app.FinanceApi.Login
import org.familyfinance.app.FinanceApi.Tokens
import org.json.JSONArray
import org.json.JSONObject
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.*
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.function.Consumer
import java.util.function.Function
import java.util.function.ToIntFunction
import kotlin.concurrent.Volatile
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

internal class MainActivity : Activity() {
    val ui: Handler = Handler(Looper.getMainLooper())
    private val tabs = arrayOf<String?>("Analytics", "Payments", "Net worth", "Planning")
    private val tabIcons = arrayOf<String?>("calendar", "list", "landmark", "target")
    private var regular: Typeface? = null
    private var semibold: Typeface? = null
    private var mono: Typeface? = null
    private var root: LinearLayout? = null
    var content: LinearLayout? = null
    private var status: TextView? = null
    private var refresh: View? = null
    private var vault: Vault? = null
    private var loginVault: Vault? = null
    private var paymentsVault: PaymentsVault? = null
    var tokens: Tokens? = null
    private var login: Login? = null
    private var loginTimeout: Runnable? = null
    private var completingLogin = false
    private var initialCallback: Uri? = null
    var data: JSONObject? = null
    fun household(): Household {
        val rows = data?.optJSONArray("members") ?: JSONArray()
        val members = (0 until rows.length()).mapNotNull { i ->
            rows.optJSONObject(i)?.let { row ->
                val id = row.optString("id")
                val label = row.optString("label")
                if (id.isBlank() || label.isBlank()) null else Member(id, label)
            }
        }.distinctBy { it.id }
        return Household(members)
    }
    private var fetched: Long = 0
    var ink: Int = 0
    var muted: Int = 0
    var bg: Int = 0
    var surface: Int = 0
    var rule: Int = 0
    var accent: Int = 0
    var positive: Int = 0
    var dark: Boolean = false
    var selected: Int = 0
    var privateMode: Boolean = false
    var busy: Boolean = false
    private var restoring = true
    private var signingOut = false

    @Volatile
    private var sessionEpoch: Long = 0

    @Volatile
    private var rejectedEpoch: Long = -1
    private var paymentNetwork: NetworkCallback? = null
    var notice: String = ""

    val parity: Parity = Parity(this)
    private var appUpdates: AppUpdates? = null
    var appearanceMode: Int = 0

    public override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        appUpdates = AppUpdates(this)
        vault = Vault(this)
        paymentsVault = PaymentsVault(this)
        loginVault = Vault(this, "android-sign-in.v1", "finance-login-v1")
        privateMode = getPreferences(MODE_PRIVATE).getBoolean("hide", false)
        appearanceMode = getPreferences(MODE_PRIVATE).getInt("theme", 0)
        if (state != null) {
            selected = state.getInt("tab")
        }
        if (Login.Companion.isCallback(getIntent().getData())) initialCallback = getIntent().getData()
        val family = getResources().getFont(getResources().getIdentifier("schibsted", "font", getPackageName()))
        regular = fontWeight(family, 400)
        semibold = fontWeight(family, 600)
        mono = fontWeight(
            getResources().getFont(getResources().getIdentifier("jetbrains_mono", "font", getPackageName())),
            600
        )
        colors()
        render()
        IO.execute(Runnable {
            var cached = JSONObject()
            var unreadable = false
            try {
                cached = vault!!.read()
            } catch (e: Exception) {
                unreadable = true
                try {
                    clearLocalData()
                    backgroundSession = null
                } catch (ignored: Exception) {
                }
            }
            val saved = cached
            var savedPayments: JSONObject? = null
            try {
                val savedSession = saved.optJSONObject("session")
                if (savedSession != null) savedPayments = paymentsVault!!.read(savedSession.optString("client"))
                else paymentsVault!!.clear()
            } catch (e: Exception) {
                try {
                    paymentsVault!!.clear()
                } catch (ignored: Exception) {
                }
            }
            val offlinePayments = savedPayments
            val offlineLogos = offlinePayments?.let { Parity.decodeManualPaymentLogos(it) }
            var restoredLogin: Login?
            try {
                restoredLogin = Login.Companion.from(loginVault!!.read())
            } catch (ignored: Exception) {
                restoredLogin = null
            }
            val approval = restoredLogin
            val reset = unreadable
            ui.post(Runnable {
                if (isDestroyed()) return@Runnable
                try {
                    if (saved.has("session")) tokens = Tokens.Companion.from(saved.getJSONObject("session"))
                    if (tokens != null && offlinePayments != null) parity.restorePayments(offlinePayments, offlineLogos)
                    if (tokens != null && saved.has("data")) {
                        val old = saved.getJSONObject("data")
                        FinanceApi.validate(old)
                        data = old
                        fetched = saved.getLong("fetched")
                    }
                } catch (ignored: Exception) {
                }
                restoring = false
                if (reset) notice = "Local session unavailable. Sign in again."
                val callback = initialCallback
                initialCallback = null
                if (approval != null && approval.remaining() > 0) {
                    trackLogin(approval)
                    notice = "Approve access to return to Finance Dashboard."
                }
                if (callback != null && (login == null || !login!!.matches(callback))) notice =
                    "This sign-in has ended. Start again from Finance Dashboard."
                render()
                if (callback == null && hasWindowFocus()) appUpdates!!.window(true)
                if (callback != null && login != null && login!!.matches(callback)) finishLogin(callback)
                else if (tokens != null && callback == null && login == null) sync(false)
                else if (tokens == null && login == null && callback == null) fixture()
            })
        })
    }

    fun canPromptForUpdate(): Boolean {
        return login == null && !restoring
    }

    override fun onStart() {
        super.onStart()
        appUpdates!!.foreground()
        val manager = getSystemService(ConnectivityManager::class.java)
        if (manager == null) return
        val callback: NetworkCallback = object : NetworkCallback() {
            private var validated = false
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                val ready = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                if (ready && !validated) ui.post(Runnable { if (paymentNetwork === this && !isDestroyed()) parity.reconnectPayments() })
                validated = ready
            }

            override fun onLost(network: Network) {
                validated = false
            }
        }
        try {
            manager.registerDefaultNetworkCallback(callback)
            paymentNetwork = callback
        } catch (ignored: RuntimeException) {
        }
    }

    override fun onStop() {
        appUpdates!!.window(false)
        val callback = paymentNetwork
        paymentNetwork = null
        val manager = getSystemService(ConnectivityManager::class.java)
        if (callback != null && manager != null) try {
            manager.unregisterNetworkCallback(callback)
        } catch (ignored: RuntimeException) {
        }
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        parity.resumePayments()
    }

    override fun onWindowFocusChanged(focused: Boolean) {
        super.onWindowFocusChanged(focused)
        if (appUpdates != null) appUpdates!!.window(focused)
    }

    // A separate emulator test build replaces this no-op with synthetic, non-production data.
    private fun fixture() {}
    public override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putInt("tab", selected)
        // Search can contain a private merchant name. Do not persist it outside the encrypted vault.
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == AppUpdates.Companion.INSTALL_SOURCE_SETTINGS) appUpdates!!.installPermissionResult()
        if (requestCode == Parity.Companion.PICK_LOGO && resultCode == RESULT_OK && data != null) parity.logoPicked(data.getData())
    }

    override fun onBackPressed() {
        if (!parity.back()) super.onBackPressed()
    }

    override fun onConfigurationChanged(c: Configuration) {
        super.onConfigurationChanged(c)
        colors()
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val callback = intent.getData()
        if (Intent.ACTION_VIEW != intent.getAction() || !Login.Companion.isCallback(callback)) return
        if (restoring) initialCallback = callback else finishLogin(callback)
    }

    public override fun onDestroy() {
        if (appUpdates != null) appUpdates!!.destroy()
        if (loginTimeout != null) ui.removeCallbacks(loginTimeout!!)
        super.onDestroy()
    }

    fun colors() {
        dark =
            appearanceMode == 2 || (appearanceMode == 0 && (getResources().getConfiguration().uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES)
        bg = if (dark) -0x1000000 else -0x1
        surface = if (dark) -0xe3e3e4 else -0xd0d0d
        ink = if (dark) -0xa0a0b else -0xe8e8e9
        muted = if (dark) -0x5c5c5d else -0xa3a3a4
        rule = if (dark) -0xd1d1d2 else -0x1c1c1d
        accent = if (dark) -0xc47d3c else -0xe09a67
        positive = if (dark) -0xac3aaa else -0xff93f0
    }

    private fun fontWeight(family: Typeface?, weight: Int): Typeface? {
        return if (Build.VERSION.SDK_INT >= 28) Typeface.create(family, weight, false) else Typeface.create(
            family,
            if (weight >= 600) Typeface.BOLD else Typeface.NORMAL
        )
    }

    fun bodyTypeface(): Typeface? {
        return regular
    }

    fun dialog(): AlertDialog.Builder = AlertDialog.Builder(
        this,
        resources.getIdentifier(if (dark) "FinanceDialogDark" else "FinanceDialogLight", "style", packageName)
    )

    private fun dashboardMenu() {
        DashboardSheet(this, "Finance Dashboard")
            .item("Appearance", Runnable { parity.theme() })
            .item("Check for updates", Runnable { appUpdates!!.check(true) })
            .item("Open web dashboard", Runnable { this.openSite() })
            .item("Sign out", "", false, true, Runnable { this.signOut() })
            .open()
    }

    fun glyph(name: String?, color: Int): ImageView {
        val icon = ImageView(this)
        icon.setImageResource(getResources().getIdentifier("ic_ui_" + name, "drawable", getPackageName()))
        icon.setImageTintList(ColorStateList.valueOf(color))
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO)
        return icon
    }

    fun touch(color: Int, radius: Int): RippleDrawable {
        return RippleDrawable(
            ColorStateList.valueOf(if (dark) 0x22ffffff else 0x18000000),
            rounded(color, radius),
            rounded(-0x1, radius)
        )
    }

    private fun iconAction(name: String?, description: String?, run: Runnable): View {
        val button = FrameLayout(this)
        button.addView(glyph(name, ink), FrameLayout.LayoutParams(dp(20f), dp(20f), Gravity.CENTER))
        button.setLayoutParams(LinearLayout.LayoutParams(dp(48f), dp(48f)))
        button.setBackground(touch(0x00000000, 14))
        button.setContentDescription(description)
        button.setFocusable(true)
        button.setOnClickListener(View.OnClickListener { v: View? -> run.run() })
        return button
    }

    fun dp(n: Float): Int {
        return (n * getResources().getDisplayMetrics().density + .5f).toInt()
    }

    fun text(s: String?, size: Int, color: Int, bold: Boolean): TextView {
        val v = TextView(this)
        v.setText(s)
        v.setTextSize(size.toFloat())
        v.setTextColor(color)
        v.setTypeface(if (bold) semibold else regular)
        return v
    }

    fun column(): LinearLayout {
        val l = LinearLayout(this)
        l.setOrientation(LinearLayout.VERTICAL)
        return l
    }

    fun row(): LinearLayout {
        val l = LinearLayout(this)
        l.setOrientation(LinearLayout.HORIZONTAL)
        l.setGravity(Gravity.CENTER_VERTICAL)
        return l
    }

    fun rounded(color: Int, radius: Int): GradientDrawable {
        val g = GradientDrawable()
        g.setColor(color)
        g.setCornerRadius(dp(radius.toFloat()).toFloat())
        return g
    }

    fun space(p: LinearLayout, n: Int) {
        p.addView(View(this), LinearLayout.LayoutParams(1, dp(n.toFloat())))
    }

    fun divider(p: LinearLayout) {
        val v = View(this)
        v.setBackgroundColor(rule)
        p.addView(v, LinearLayout.LayoutParams(-1, dp(1f)))
    }

    fun action(s: String?, f: Runnable?): TextView {
        val v = text(s, 14, accent, true)
        v.setGravity(Gravity.CENTER)
        v.setMinHeight(dp(48f))
        v.setPadding(dp(10f), 0, dp(10f), 0)
        v.setBackground(touch(0x00000000, 12))
        v.setFocusable(true)
        v.setOnClickListener(View.OnClickListener { a: View? -> f?.run() })
        return v
    }

    fun renderAppearance() {
        if (selected == 1) parity.rememberPaymentPosition()
        val y =
            if (content != null && content!!.getChildAt(0) is ScrollView) content!!.getChildAt(0).getScrollY() else 0
        render()
        if (y > 0 && content!!.getChildAt(0) is ScrollView) {
            val scroll = content!!.getChildAt(0)
            scroll.post(Runnable { scroll.scrollTo(0, y) })
        }
    }

    fun render() {
        root = column()
        root!!.setBackgroundColor(bg)
        getWindow().getDecorView()
            .setSystemUiVisibility(if (!dark) View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)
        getWindow().setStatusBarColor(bg)
        getWindow().setNavigationBarColor(bg)
        root!!.setOnApplyWindowInsetsListener(OnApplyWindowInsetsListener { v: View?, i: WindowInsets? ->
            if (Build.VERSION.SDK_INT >= 30) {
                val sys = i!!.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val ime = i.getInsets(WindowInsets.Type.ime())
                v!!.setPadding(sys.left, sys.top, sys.right, max(sys.bottom, ime.bottom))
            } else v!!.setPadding(
                i!!.getSystemWindowInsetLeft(),
                i.getSystemWindowInsetTop(),
                i.getSystemWindowInsetRight(),
                i.getSystemWindowInsetBottom()
            )
            i
        })
        setContentView(root)
        refresh = null
        if (tokens != null || data != null) {
            val header = row().apply {
                gravity = Gravity.END or Gravity.CENTER_VERTICAL
                setPadding(0, 0, dp(4f), 0)
            }
            refresh = iconAction("refresh", "Refresh dashboard", Runnable { this.sync() })
            header.addView(refresh)
            header.addView(
                iconAction(
                    if (privateMode) "eye_off" else "eye",
                    if (privateMode) "Show amounts" else "Hide amounts",
                    Runnable {
                        privateMode = !privateMode
                        getPreferences(MODE_PRIVATE).edit().putBoolean("hide", privateMode).apply()
                        render()
                    })
            )
            val appearance = iconAction("moon", "Toggle light or dark theme", Runnable { parity.themeTap() })
            appearance.setOnLongClickListener(OnLongClickListener { v: View? ->
                parity.theme()
                true
            })
            header.addView(appearance)
            header.addView(iconAction("menu", "Dashboard menu", Runnable { this.dashboardMenu() }))
            root!!.addView(header)
        }
        status = text("", 12, muted, false)
        status!!.setPadding(dp(18f), dp(6f), dp(18f), dp(6f))
        status!!.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE)
        root!!.addView(status)
        updateStatus()
        if (login != null && tokens != null) root!!.addView(action("Cancel sign-in", Runnable { this.cancelLogin() }))
        content = column()
        root!!.addView(content, LinearLayout.LayoutParams(-1, 0, 1f))
        if (data == null) {
            val empty = column()
            empty.setPadding(dp(24f), dp(38f), dp(24f), dp(24f))
            content!!.addView(empty)
            empty.addView(
                text(
                    if (tokens == null) "Your household finances" else "Loading your dashboard",
                    27,
                    ink,
                    true
                )
            )
            space(empty, 12)
            empty.addView(
                text(
                    if (tokens == null) "Connect to your finance dashboard in your browser. You choose whether to allow edits." else "The app will keep the latest view available offline on this device.",
                    15,
                    muted,
                    false
                )
            )
            space(empty, 20)
            if (!restoring && !signingOut && tokens == null) {
                val b = action(
                    if (login == null) "Sign in" else "Cancel sign-in",
                    Runnable { if (login == null) beginLogin() else cancelLogin() })
                b.setBackground(rounded(surface, 14))
                empty.addView(b)
                if (login == null) empty.addView(action("Check for app updates", Runnable { appUpdates!!.check(true) }))
            } else if (tokens != null && !busy) empty.addView(action("Try again", Runnable { this.sync() }))
            return
        }
        if (selected == 1) parity.payments() else {
            val scroll = ScrollView(this)
            scroll.setFillViewport(true)
            content!!.addView(scroll, LinearLayout.LayoutParams(-1, -1))
            val page = column()
            page.setPadding(dp(20f), dp(8f), dp(20f), dp(24f))
            scroll.addView(page)
            if (selected == 0) parity.analytics(page) else if (selected == 2) worth(page) else parity.planning(page)
        }
        divider(root!!)
        val nav = row()
        nav.setPadding(dp(4f), dp(5f), dp(4f), dp(4f))
        nav.setBackgroundColor(bg)
        for (n in tabs.indices) {
            val i = n
            val active = selected == i
            val color = if (active) ink else muted
            val tab = column()
            tab.setGravity(Gravity.CENTER)
            tab.setSelected(active)
            tab.setBackground(touch(0x00000000, 12))
            tab.setContentDescription(tabs[n])
            tab.setFocusable(true)
            val indicator = FrameLayout(this)
            indicator.setBackground(rounded(if (active) (if (dark) -0xdac3b1 else -0x1e1005) else 0, 18))
            indicator.addView(
                glyph(tabIcons[n], if (active) (if (dark) -0x381b01 else -0xebc3a8) else muted),
                FrameLayout.LayoutParams(dp(21f), dp(21f), Gravity.CENTER)
            )
            tab.addView(indicator, LinearLayout.LayoutParams(dp(58f), dp(30f)))
            val label = text(tabs[n], 12, color, active)
            label.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO)
            tab.addView(label, LinearLayout.LayoutParams(-2, -2))
            tab.setOnClickListener(View.OnClickListener { v: View? ->
                if (selected == i) return@OnClickListener
                (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(
                    root!!.getWindowToken(),
                    0
                )
                selected = i
                render()
            })
            nav.addView(tab, LinearLayout.LayoutParams(0, dp(56f), 1f))
        }
        root!!.addView(nav)
    }

    fun updateStatus() {
        if (status == null) return
        val stamp = if (fetched > 0) DateTimeFormatter.ofPattern("d MMM, HH:mm", Locale.ENGLISH)
            .withZone(reporting().zone).format(
                Instant.ofEpochMilli(fetched)
            ) else ""
        val problems = if (data == null) 0 else data!!.optInt("issues")
        var msg =
            if (!notice.isEmpty()) notice else (if (restoring) "Opening…" else if (busy) "Updating…" else if (problems > 0) "Some accounts need attention" else "")
        if (data != null && !notice.isEmpty() && !stamp.isEmpty()) msg += " Showing saved data from " + stamp + "."
        val rateNotice = reporting().describe()
        if (rateNotice.isNotEmpty()) msg = listOf(msg, rateNotice).filter { it.isNotEmpty() }.joinToString("\n")
        status!!.setText(msg)
        status!!.setVisibility(if (msg.isEmpty()) View.GONE else View.VISIBLE)
        if (refresh != null) refresh!!.setEnabled(!busy)
    }

    fun figures(label: String?, size: Int, color: Int): TextView {
        val value = text(label, size, color, true)
        value.setTypeface(mono)
        value.setFontFeatureSettings("tnum")
        return value
    }

    fun pageTitle(p: LinearLayout, label: String?) {
        val v = text(label, 26, ink, true)
        if (Build.VERSION.SDK_INT >= 28) v.setAccessibilityHeading(true)
        p.addView(v)
        space(p, 10)
    }

    fun summary(
        p: LinearLayout,
        label: String?,
        total: String?,
        firstLabel: String?,
        first: String?,
        secondLabel: String?,
        second: String?
    ) {
        space(p, 10)
        val panel = column()
        panel.setBackground(rounded(surface, 24))
        panel.setPadding(dp(18f), dp(16f), dp(18f), dp(16f))
        p.addView(panel)
        headline(panel, label, total)
        space(panel, 12)
        divider(panel)
        space(panel, 10)
        val stats = row()
        stats.setGravity(Gravity.TOP)
        panel.addView(stats)
        for (pair in arrayOf<Array<String?>?>(
            arrayOf<String?>(firstLabel, first),
            arrayOf<String?>(secondLabel, second)
        )) {
            val col = column()
            col.setPadding(0, 0, dp(6f), 0)
            stats.addView(col, LinearLayout.LayoutParams(0, -2, 1f))
            col.addView(text(pair!![0], 13, muted, false))
            col.addView(figures(pair[1], 15, ink))
        }
    }

    fun headline(p: LinearLayout, eyebrow: String?, amount: String?) {
        p.addView(text(eyebrow, 13, muted, true))
        space(p, 3)
        val title = text(amount, 34, ink, true)
        title.setTypeface(mono)
        title.setFontFeatureSettings("tnum")
        p.addView(title)
    }

    fun section(p: LinearLayout, s: String?) {
        space(p, 21)
        val title = text(s, 19, ink, true)
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true)
        p.addView(title)
        space(p, 5)
    }

    private var reportingData: JSONObject? = null
    private var reportPolicy = Reporting()
    internal fun reporting(): Reporting {
        if (reportingData !== data) {
            val policy = data?.optJSONObject("reporting")
            reportPolicy = if (policy == null) Reporting()
                else Reporting(policy.getString("currency"), policy.getDouble("eurRate"), policy.getString("timeZone"))
            reportingData = data
        }
        return reportPolicy
    }

    fun money(amount: Double): String {
        return if (privateMode) "••••" else if (java.lang.Double.isFinite(amount)) reporting().money(amount) else "Unavailable"
    }

    private fun cents(x: JSONObject?, k: String?): String {
        return if (x == null || x.isNull(k)) "Not set" else money(x.optDouble(k) / 100)
    }

    private fun cents(x: JSONArray, k: Int): String {
        return if (x.isNull(k)) "Not set" else money(x.optDouble(k) / 100)
    }

    private fun month(): String? {
        try {
            return YearMonth.parse(data!!.getString("month"))
                .format(DateTimeFormatter.ofPattern("MMMM yyyy", Locale.ENGLISH))
        } catch (e: Exception) {
            return "This month"
        }
    }

    fun metric(p: LinearLayout, title: String?, detail: String, value: String?) {
        val line = row()
        line.setMinimumHeight(dp(48f))
        val labels = column()
        val label = text(title, 15, ink, true)
        labels.addView(label)
        if (!detail.isEmpty()) labels.addView(text(detail, 12, muted, false))
        line.addView(labels, LinearLayout.LayoutParams(0, -2, 1f))
        val v = text(value, 15, ink, true)
        v.setGravity(Gravity.END)
        v.setPadding(dp(10f), 0, 0, 0)
        line.addView(v)
        p.addView(line)
        divider(p)
    }

    private fun worth(p: LinearLayout) {
        val heading = row()
        heading.setBaselineAligned(true)
        val name = text("Net worth", 26, ink, true)
        if (Build.VERSION.SDK_INT >= 28) name.setAccessibilityHeading(true)
        heading.addView(name, LinearLayout.LayoutParams(0, -2, 1f))
        val balance = text(money(data!!.optDouble("worth")), 23, ink, true)
        balance.setTypeface(mono)
        balance.setGravity(Gravity.END)
        balance.setSingleLine(true)
        balance.setAutoSizeTextTypeUniformWithConfiguration(14, 23, 1, TypedValue.COMPLEX_UNIT_SP)
        heading.addView(balance, LinearLayout.LayoutParams(0, dp(37f), 1.25f))
        p.addView(heading)
        if (data!!.optString(
                "asOf",
                ""
            ).length < 10
        ) p.addView(text("Waiting for a complete snapshot; balances may be from different times.", 13, muted, false))
        if (data!!.optInt("unavailable") > 0) p.addView(text("Some balances are unavailable.", 13, muted, false))
        val h = data!!.optJSONArray("history")
        if (!privateMode && h!!.length() >= 2) {
            space(p, 12)
            val chart = Chart(h)
            p.addView(chart, LinearLayout.LayoutParams(-1, dp(210f)))
            val dates = row()
            dates.addView(
                text(shortDate(h.optJSONArray(0).optString(0)), 12, muted, false),
                LinearLayout.LayoutParams(0, -2, 1f)
            )
            dates.addView(text(shortDate(h.optJSONArray(h.length() - 1).optString(0)), 12, muted, false))
            p.addView(dates)
        }
        space(p, 8)
        p.addView(
            text(
                "Transfers and bank balance updates can arrive at different times, so totals may temporarily be inaccurate.",
                13,
                muted,
                false
            )
        )
        worthAccounts(p, data!!.optJSONArray("accounts"))
    }

    private fun worthGroup(row: JSONArray): String = household().feedOwner(row.optString(5))

    private fun worthOrder(row: JSONArray): Int = household().feedOrder(row.optString(5))

    private fun worthAccounts(page: LinearLayout, accounts: JSONArray?) {
        section(page, "Accounts")
        val rows: MutableList<JSONArray> = ArrayList<JSONArray>()
        if (accounts != null) for (i in 0..<accounts.length()) {
            val row = accounts.optJSONArray(i)
            if (row != null && (row.optString(5) == "cash" || row.optDouble(3) < 0 || row.optDouble(3) > .01)) rows.add(
                row
            )
        }
        if (rows.isEmpty()) {
            page.addView(text("No balances are available yet.", 15, muted, false))
            return
        }
        rows.sortWith(
            Comparator.comparingInt<JSONArray?>(ToIntFunction { row: JSONArray? -> this.worthOrder(row!!) })
                .thenComparing<String?>(Function { row: JSONArray? -> row!!.optString(5, row.optString(0)) })
                .thenComparing<Boolean?>(Function { row: JSONArray? -> row!!.optString(1) != "EUR" })
                .thenComparing<String?>(Function { row: JSONArray? -> row!!.optString(1) })
        )
        var firstGroup = true
        for (group in household().members.map { it.id } + "") {
            val part: MutableList<JSONArray> = ArrayList<JSONArray>()
            var total = 0.0
            for (row in rows) if (group == worthGroup(row)) {
                part.add(row)
                total += row.optDouble(3)
            }
            if (part.isEmpty()) continue
            if (!firstGroup) {
                space(page, 8)
                divider(page)
                space(page, 8)
            }
            firstGroup = false
            val heading = row()
            heading.setMinimumHeight(dp(38f))
            heading.addView(text(if (group.isEmpty()) "Other" else household().label(group), 15, muted, true), LinearLayout.LayoutParams(0, -2, 1f))
            heading.addView(text(money(total), 15, ink, true))
            page.addView(heading)
            for (row in part) worthAccount(page, row)
        }
    }

    private fun accountMark(feed: String): View {
        val artwork = if (privateMode) null else household().provider(feed)
        val mark = FrameLayout(this)
        mark.background = rounded(surface, 8)
        mark.clipToOutline = true
        mark.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        if (artwork == null) {
            val symbol = if (!privateMode && feed == "cash") "wallet" else "landmark"
            mark.addView(glyph(symbol, muted), FrameLayout.LayoutParams(dp(16f), dp(16f), Gravity.CENTER))
        } else {
            val logo = ImageView(this)
            logo.setImageResource(resources.getIdentifier("account_$artwork", "drawable", packageName))
            logo.scaleType = ImageView.ScaleType.FIT_CENTER
            mark.addView(logo, FrameLayout.LayoutParams(-1, -1))
        }
        return mark
    }

    private fun worthAccount(parent: LinearLayout, r: JSONArray) {
        val feed = r.optString(5)
        val unit = r.optString(1)
        val kind = r.optString(6)
        val owner = household().feedOwner(feed)
        val title = if (feed == "cash") "Cash " + unit else if (owner.isEmpty()) r.optString(0)
            else r.optString(0).replaceFirst((" \\(" + Regex.escape(household().label(owner)) + "(?:, [A-Z]{3})?\\)$").toRegex(), "")
        val detail: String? = if (feed == "cash") (if (r.optString(4)
                .isEmpty()
        ) "Amount to confirm" else "Opening balance") else if (kind == "investments") "Investment · " + unit else if (kind == "savings") "Savings · " + unit else unit
        val line = row()
        line.setMinimumHeight(dp(54f))
        line.addView(accountMark(feed), LinearLayout.LayoutParams(dp(28f), dp(28f)).apply {
            marginEnd = dp(10f)
        })
        val labels = column()
        labels.addView(text(if (privateMode) "Account" else title, 15, ink, true))
        labels.addView(text(detail, 12, muted, false))
        line.addView(labels, LinearLayout.LayoutParams(0, -2, 1f))
        val values = column()
        values.setGravity(Gravity.END)
        values.setPadding(dp(8f), 0, 0, 0)
        var value = money(r.optDouble(3))
        val different = unit != "EUR" || reporting().currency != "EUR"
        if (different && !privateMode) {
            try {
                val format = NumberFormat.getCurrencyInstance(Locale.UK)
                format.setCurrency(Currency.getInstance(unit))
                value = format.format(r.optDouble(2))
            } catch (ex: IllegalArgumentException) {
                value = String.format(Locale.UK, "%.2f %s", r.optDouble(2), unit)
            }
        }
        val amount = text(value, 15, ink, true)
        amount.setGravity(Gravity.END)
        values.addView(amount, LinearLayout.LayoutParams(-1, -2))
        if (different && !privateMode) {
            val equivalent = text(money(r.optDouble(3)), 12, muted, false)
            equivalent.setGravity(Gravity.END)
            values.addView(equivalent, LinearLayout.LayoutParams(-1, -2))
        }
        line.addView(values)
        parent.addView(line)
    }

    private inner class Chart(rows: JSONArray) : View(this@MainActivity) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val line = Path()
        private val values: DoubleArray
        private var low = Double.Companion.POSITIVE_INFINITY
        private var high = Double.Companion.NEGATIVE_INFINITY

        init {
            values = DoubleArray(rows.length())
            for (i in values.indices) {
                values[i] = rows.optJSONArray(i).optDouble(1)
                low = min(low, values[i])
                high = max(high, values[i])
            }
            if (high - low < 1) {
                low -= .5
                high += .5
            }
            setContentDescription("Net worth trend, " + values.size + " snapshots")
        }

        override fun onDraw(c: Canvas) {
            val left = dp(if (reporting().currency == "EUR") 68f else 88f).toFloat()
            val right = (getWidth() - dp(6f)).toFloat()
            val top = dp(12f).toFloat()
            val bottom = (getHeight() - dp(12f)).toFloat()
            if (right <= left) return
            for (i in 0..2) {
                val y = top + (bottom - top) * i / 2
                paint.setStyle(Paint.Style.FILL)
                paint.setColor(muted)
                paint.setTextSize(dp(11f).toFloat())
                val tick = high - (high - low) * i / 2
                val label = reporting().tick(tick)
                c.drawText(label, 0f, y + dp(4f), paint)
                paint.setColor(rule)
                paint.setStrokeWidth(dp(1f).toFloat())
                c.drawLine(left, y, right, y, paint)
            }
            paint.setColor(accent)
            paint.setStyle(Paint.Style.STROKE)
            paint.setStrokeWidth(dp(2.5f).toFloat())
            paint.setStrokeJoin(Paint.Join.ROUND)
            line.reset()
            var x = 0f
            var y = 0f
            for (i in values.indices) {
                x = left + (right - left) * i / (values.size - 1)
                y = (bottom - (values[i] - low) / (high - low) * (bottom - top)).toFloat()
                if (i == 0) line.moveTo(x, y) else line.lineTo(x, y)
            }
            c.drawPath(line, paint)
            paint.setStyle(Paint.Style.FILL)
            c.drawCircle(x, y, dp(4f).toFloat(), paint)
        }
    }

    private fun openSite() {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(FinanceApi.ORIGIN)))
        } catch (e: ActivityNotFoundException) {
            notice = "No browser installed."
            updateStatus()
        }
    }

    fun beginLogin() {
        if (restoring || signingOut || busy || login != null) return
        val pending = Login()
        trackLogin(pending)
        notice = "Starting sign-in…"
        render()
        AUTH.execute(Runnable {
            try {
                val url = pending.authorize()
                ui.post(Runnable {
                    if (isDestroyed() || login != pending) return@Runnable
                    IO.execute(Runnable {
                        try {
                            loginVault!!.save(pending.saved())
                            ui.post(Runnable { openAuthorization(pending, url) })
                        } catch (e: Exception) {
                            ui.post(Runnable { failLogin(pending, "Couldn’t save sign-in safely. Try again.") })
                        }
                    })
                })
            } catch (e: Exception) {
                ui.post(Runnable { failLogin(pending, "Couldn’t start sign-in. Try again.") })
            }
        })
    }

    private fun trackLogin(pending: Login) {
        login = pending
        loginTimeout = Runnable { failLogin(pending, "Sign-in timed out. Try again.") }
        ui.postDelayed(loginTimeout!!, pending.remaining())
    }

    private fun openAuthorization(pending: Login?, url: Uri?) {
        if (isDestroyed() || login != pending) return
        try {
            val tab = Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE)
            val options = Bundle()
            options.putBinder("android.support.customtabs.extra.SESSION", null)
            tab.putExtras(options)
            startActivity(tab)
            notice = "Approve access to return to Finance Dashboard."
            updateStatus()
        } catch (e: ActivityNotFoundException) {
            failLogin(pending, "No browser installed.")
        }
    }

    private fun finishLogin(callback: Uri?) {
        if (!Login.Companion.isCallback(callback)) return
        val pending = login
        if (pending == null || completingLogin || !pending.matches(callback)) return
        if (loginTimeout != null) ui.removeCallbacks(loginTimeout!!)
        // A received callback is single-use, even if Android restarts during its token exchange.
        IO.execute(Runnable {
            try {
                loginVault!!.clear()
            } catch (ignored: Exception) {
            }
        })
        completingLogin = true
        notice = "Connecting your dashboard…"
        updateStatus()
        AUTH.execute(Runnable {
            try {
                val got = pending.finish(callback ?: return@Runnable)
                ui.post(Runnable {
                    if (isDestroyed() || login != pending) return@Runnable
                    closeLogin()
                    appUpdates!!.sessionEnded()
                    sessionEpoch++
                    tokens = got
                    data = null
                    fetched = 0
                    busy = false
                    parity.clear()
                    notice = ""
                    IO.execute(Runnable {
                        try {
                            clearLocalData()
                            backgroundSession = null
                        } catch (ignored: Exception) {
                        }
                    })
                    sync()
                    render()
                })
            } catch (e: Exception) {
                ui.post(Runnable { failLogin(pending, "Sign-in didn’t complete. Start again from Finance Dashboard.") })
            }
        })
    }

    private fun failLogin(pending: Login?, message: String) {
        if (isDestroyed() || login != pending) return
        closeLogin()
        notice = message
        render()
    }

    private fun closeLogin() {
        if (loginTimeout != null) ui.removeCallbacks(loginTimeout!!)
        loginTimeout = null
        login = null
        completingLogin = false
        IO.execute(Runnable {
            try {
                loginVault!!.clear()
            } catch (ignored: Exception) {
            }
        })
    }

    private fun cancelLogin() {
        closeLogin()
        notice = ""
        render()
    }

    fun sync() {
        sync(true)
    }

    private fun sync(refreshPayments: Boolean) {
        val from = tokens ?: return
        if (busy) return
        busy = true
        notice = ""
        updateStatus()
        val old = data
        val oldAt = fetched
        val epoch = sessionEpoch
        IO.execute(Runnable {
            if (!activeSession(epoch)) return@Runnable
            var session: Tokens =
                backgroundSession?.takeIf { it.client == from.client } ?: from
            try {
                val refreshDue = System.currentTimeMillis() + 30000 >= session.expiresAt
                if (refreshDue) session = FinanceApi.refresh(session)
                if (!activeSession(epoch)) return@Runnable
                // A cached snapshot already implies its session was persisted. Only first sign-in and
                // a rotated token need saving before the fetch; the fresh snapshot is saved afterward.
                if (old == null || refreshDue) save(session, old, oldAt)
                var next: JSONObject
                try {
                    next = FinanceApi.snapshot(session)
                } catch (e: Expired) {
                    if (!activeSession(epoch)) return@Runnable
                    session = FinanceApi.refresh(session)
                    if (!activeSession(epoch)) return@Runnable
                    save(session, old, oldAt)
                    next = FinanceApi.snapshot(session)
                }
                if (!activeSession(epoch)) return@Runnable
                val ready = next
                val now = System.currentTimeMillis()
                save(session, ready, now)
                backgroundSession = session
                val newer = session
                ui.post(Runnable {
                    if (isDestroyed() || !activeSession(epoch)) return@Runnable
                    tokens = newer
                    data = ready
                    fetched = now
                    busy = false
                    notice = ""
                    parity.invalidate(refreshPayments)
                    renderAppearance()
                })
            } catch (e: Expired) {
                endExpiredSession(epoch)
            } catch (e: Exception) {
                if (!activeSession(epoch)) return@Runnable
                backgroundSession = session
                val newer: Tokens? = session
                ui.post(Runnable {
                    if (isDestroyed() || !activeSession(epoch)) return@Runnable
                    tokens = newer
                    busy = false
                    notice = "Couldn’t update."
                    if (refreshPayments) parity.invalidatePayments()
                    renderAppearance()
                })
            }
        })
    }

    internal fun interface Job<T> {
        @Throws(Exception::class)
        fun run(session: Tokens): T?
    }

    fun <T> request(work: Job<T?>, ok: Consumer<T?>, failed: Runnable) {
        if (tokens == null) {
            failed.run()
            return
        }
        val base = tokens ?: return
        val cache = data
        val at = fetched
        val epoch = sessionEpoch
        IO.execute(Runnable {
            if (!activeSession(epoch)) return@Runnable
            var session: Tokens =
                backgroundSession?.takeIf { it.client == base.client } ?: base
            try {
                if (System.currentTimeMillis() + 30000 >= session.expiresAt) {
                    session = FinanceApi.refresh(session)
                    if (!activeSession(epoch)) return@Runnable
                    backgroundSession = session
                    save(session, cache, at)
                }
                if (!activeSession(epoch)) return@Runnable
                val value = work.run(session)
                val latest = session
                ui.post(Runnable {
                    if (!isDestroyed() && activeSession(epoch)) {
                        tokens = latest
                        ok.accept(value)
                    }
                })
            } catch (e: Expired) {
                endExpiredSession(epoch)
            } catch (e: Exception) {
                ui.post(Runnable { if (!isDestroyed() && activeSession(epoch)) failed.run() })
            }
        })
    }

    private fun activeSession(epoch: Long): Boolean {
        return epoch == sessionEpoch && epoch != rejectedEpoch
    }

    private fun endExpiredSession(epoch: Long) {
        if (!activeSession(epoch)) return
        rejectedEpoch = epoch // Bail out of every queued read/save before clearing the local files.
        backgroundSession = null
        try {
            clearLocalData()
        } catch (ignored: Exception) {
        }
        ui.post(Runnable {
            if (isDestroyed() || epoch != sessionEpoch) return@Runnable
            appUpdates!!.sessionEnded()
            sessionEpoch++
            tokens = null
            data = null
            fetched = 0
            busy = false
            parity.clear()
            notice = "Session ended. Sign in again."
            render()
        })
    }

    @Throws(Exception::class)
    private fun clearLocalData() {
        try {
            vault!!.clear()
        } finally {
            paymentsVault!!.clear()
        }
    }

    fun saveDefaultPayments(page: JSONObject?) {
        val session = tokens
        val epoch = sessionEpoch
        if (session == null) return
        IO.execute(Runnable {
            if (!activeSession(epoch)) return@Runnable
            try {
                paymentsVault!!.save(session.client, page)
            } catch (ignored: Exception) {
            }
        })
    }

    private var backgroundSession: Tokens? = null

    @Throws(Exception::class)
    private fun save(session: Tokens, snapshot: JSONObject?, at: Long) {
        val o = JSONObject().put("session", session.json())
        if (snapshot != null) o.put("data", snapshot).put("fetched", at)
        vault!!.save(o)
    }

    private fun signOut() {
        if (busy || parity.writing) {
            Toast.makeText(this, "Wait for the update to finish.", Toast.LENGTH_SHORT).show()
            return
        }
        dialog().setTitle("Sign out on this device?")
            .setMessage("Removes the session and offline copy from this app. Your browser stays signed in.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Sign out", DialogInterface.OnClickListener { d: DialogInterface?, w: Int ->
                if (parity.writing) return@OnClickListener
                appUpdates!!.sessionEnded()
                sessionEpoch++
                closeLogin()
                tokens = null
                data = null
                fetched = 0
                busy = false
                selected = 0
                parity.clear()
                signingOut = true
                notice = "Signing out…"
                render()
                IO.execute(Runnable {
                    backgroundSession = null
                    var result: String
                    try {
                        clearLocalData()
                        result = "Signed out."
                    } catch (e: Exception) {
                        result = "Can’t clear local storage. Clear the app’s storage in Android settings."
                    }
                    val message = result
                    ui.post(Runnable {
                        if (isDestroyed()) return@Runnable
                        signingOut = false
                        notice = message
                        render()
                    })
                })
            }).show()
    }

    companion object {
        val IO: ExecutorService = Executors.newSingleThreadExecutor()
        private val AUTH: ExecutorService = Executors.newCachedThreadPool()
        private fun shortDate(iso: String): String? {
            try {
                return LocalDate.parse(iso.substring(0, 10))
                    .format(DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH))
            } catch (ignored: RuntimeException) {
                return iso
            }
        }


    }
}
