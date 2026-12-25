package org.familyfinance.app

import android.R
import android.app.AlertDialog
import android.content.Context
import android.content.DialogInterface
import android.content.DialogInterface.OnShowListener
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.*
import android.graphics.Bitmap
import android.graphics.BitmapFactory.Options
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.text.Editable
import android.text.InputType
import android.text.TextUtils.TruncateAt
import android.text.TextWatcher
import android.util.Base64
import android.util.LruCache
import android.view.*
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.*
import android.widget.AdapterView.OnItemClickListener
import android.widget.TextView.OnEditorActionListener
import org.familyfinance.app.FinanceApi.Tokens
import org.familyfinance.app.PlanningEditor.Save
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlin.math.roundToInt
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.*
import java.util.function.Consumer
import kotlin.math.max
import kotlin.math.min

internal class Parity(private val a: MainActivity) {
    private var who = ""
    private var search = ""
    private var type = ""
    private var paymentMonth = ""
    private var account = ""
    private var category = ""
    private var place = ""
    private var merchantFilter = ""
    private var reportThrough = ""
    private var analyticMonth = ""
    private var analyticCategory = ""
    private var categoryMonth: String? = null
    private var analyticMerchant = ""
    private var allCategoryPlaces = false
    private var otherCategories = false
    private var spendingHistoryOpen = false
    private var planMonth = ""
    private var otherPlanCategoriesOpen = false
    private var analyticKey = ""
    private var analyticsRequest = 0L
    private var planKey = ""
    private var filterKey = ""
    private var history: JSONObject? = null
    private var plan: JSONObject? = null
    private var options: JSONObject? = null
    private val payments = ArrayList<PaymentRow>()
    private val paymentDayLabels = PaymentDayLabels(zone = { a.reporting().zone })
    private val paymentIds = HashSet<String>()
    private var payLoading = false
    private var payFailed = false
    private var paymentAppend = false
    private var statsLoading = false
    private var statsFailed = false
    private var planLoading = false
    private var planFailed = false
    var writing: Boolean = false
    private var generation = 0
    private var paymentGeneration = 0
    private var paymentRevision = 0
    private var total = 0
    private var nextPaymentOffset = 0
    private var firstPayment = 0
    private var paymentTop = 0
    private var paymentList: ListView? = null
    private var paymentAdapter: PayAdapter? = null
    private var retryInitialPayments: TextView? = null
    private var payEmpty: TextView? = null
    private var searchJob: Runnable? = null
    private var nextPaymentJob: Runnable? = null

    private class PaymentPage(
        val data: JSONObject,
        val revision: Int,
        val manualLogos: Map<String, Bitmap>? = decodeManualPaymentLogos(data)
    ) {
        val fetchedAt: Long = SystemClock.elapsedRealtime()
        private val shown = data.getJSONArray("shown")
        val rows = List(shown.length()) { i -> PaymentRow(shown.getJSONObject(i)) }
        val total = data.getInt("total")
    }

    private var defaultPayments: PaymentPage? = null
    private var loadedFirstPage: PaymentPage? = null
    private var deferredFirstPage: PaymentPage? = null
    private val recentPayments: LinkedHashMap<String?, PaymentPage?> = LinkedHashMap<String?, PaymentPage?>(
        RECENT_FILTERS, 0.75f, true
    )
    private val logoCache = LruCache<String?, Bitmap?>(96)
    private var logoMerchant: String? = null

    fun invalidate(refreshPayments: Boolean) {
        generation++
        analyticKey = ""
        planKey = ""
        statsLoading = false
        planLoading = false
        statsFailed = false
        planFailed = false
        if (refreshPayments) invalidatePayments()
    }

    fun invalidatePayments() {
        paymentRevision++
        paymentGeneration++
        payLoading = false
        payFailed = false
        paymentAppend = false
        deferredFirstPage = null
    }

    fun restorePayments(first: JSONObject, manualLogos: Map<String, Bitmap>?) {
        defaultPayments = PaymentPage(first, -1, manualLogos)
    }

    fun clear() {
        invalidate(true)
        history = null
        analyticMonth = ""
        analyticCategory = ""
        categoryMonth = null
        analyticMerchant = ""
        allCategoryPlaces = false
        otherCategories = false
        spendingHistoryOpen = false
        plan = null
        options = null
        clearPaymentRows()
        resetPaymentPosition()
        filterKey = ""
        loadedFirstPage = null
        defaultPayments = null
        recentPayments.clear()
        // Filters and search may refer to a different signed-in household after re-auth.
        who = ""
        search = ""
        type = ""
        paymentMonth = ""
        account = ""
        category = ""
        place = ""
        merchantFilter = ""
        reportThrough = ""
        if (searchJob != null) a.ui.removeCallbacks(searchJob!!)
        if (nextPaymentJob != null) a.ui.removeCallbacks(nextPaymentJob!!)
        nextPaymentJob = null
        searchJob = null
        logoCache.evictAll()
        logoMerchant = null
        writing = false
    }

    fun back(): Boolean {
        if (a.selected == 0 && !analyticCategory.isEmpty()) {
            selectCategory("")
            return true
        }
        if (a.selected == 0 && spendingHistoryOpen) {
            val disclosure = a.content?.findViewWithTag<View>(SPENDING_HISTORY_DISCLOSURE)
            if (disclosure?.performClick() != true) spendingHistoryOpen = false
            return true
        }
        if (a.selected != 0) {
            a.selected = 0
            a.render()
            return true
        }
        return false
    }

    private fun can(scope: String?): Boolean {
        return a.tokens != null && a.tokens?.allows(scope) == true
    }

    private fun require(scope: String): Boolean {
        if (a.privateMode) {
            toast("Turn off privacy mode to make changes.")
            return false
        }
        if (!can(scope)) {
            a.dialog().setTitle("Permission needed")
                .setMessage(if (scope == FinanceApi.LOGO) "Sign in again and select merchant logo uploads." else "Sign in again and select the editing permission.")
                .setNegativeButton("Cancel", null).setPositiveButton(
                    "Sign in",
                    DialogInterface.OnClickListener { d: DialogInterface?, w: Int -> a.beginLogin() }).show()
            return false
        }
        if (writing || a.busy) {
            toast("An update is already running.")
            return false
        }
        return true
    }

    private fun toast(msg: String?) {
        Toast.makeText(a, msg, Toast.LENGTH_SHORT).show()
    }

    fun theme() {
        val sheet = DashboardSheet(a, "Appearance").label("Theme")
        val names = arrayOf<String?>("System", "Light", "Dark")
        for (i in names.indices) {
            val t = i
            sheet.item(names[i], "", a.appearanceMode == t, false, Runnable {
                a.appearanceMode = t
                a.getPreferences(0).edit().putInt("theme", t).apply()
                a.colors()
                a.renderAppearance()
            })
        }
        sheet.open()
    }

    fun themeTap() {
        a.appearanceMode = if (a.appearanceMode == 2) 1 else 2
        a.getPreferences(0).edit().putInt("theme", a.appearanceMode).apply()
        a.colors()
        a.renderAppearance()
    }

    private fun <T> write(scope: String, label: String?, job: MainActivity.Job<T?>, onDone: Consumer<T?>) {
        if (!require(scope)) return
        writing = true
        a.notice = label + "…"
        a.updateStatus()
        a.request<T?>(job, Consumer { result: T? ->
            writing = false
            a.notice = ""
            a.updateStatus()
            onDone.accept(result)
        }, Runnable {
            writing = false
            a.notice = "Change not confirmed. Refresh before retrying."
            a.updateStatus()
            a.dialog().setTitle("Change not confirmed")
                .setMessage("Check the current dashboard state before trying again.").setPositiveButton("Done", null)
                .show()
        })
    }

    private fun mutation(fn: String, value: JSONObject?, label: String?) {
        write<Any?>(
            FinanceApi.WRITE,
            label,
            MainActivity.Job { s: Tokens -> FinanceApi.mutate(s, fn, value) },
            Consumer { r: Any? ->
                a.notice = "Saved."
                a.updateStatus()
                a.sync()
            })
    }

    private fun confirm(title: String?, details: String?, button: String?, run: Runnable) {
        a.dialog().setTitle(title).setMessage(details).setNegativeButton("Cancel", null)
            .setPositiveButton(button, DialogInterface.OnClickListener { d: DialogInterface?, w: Int -> run.run() })
            .show()
    }

    private fun current(): String {
        return a.data?.optString("month").orEmpty()
    }

    private fun monthTitle(m: String): String? {
        if (m == "all") return "Every month"
        try {
            return YearMonth.parse(m).format(DateTimeFormatter.ofPattern("LLLL yyyy", Locale.ENGLISH))
        } catch (e: Exception) {
            return m
        }
    }

    private fun choices(
        title: String?,
        vals: MutableList<String>,
        labels: MutableList<String>,
        chosen: Consumer<String>
    ) {
        val sheet = DashboardSheet(a, title)
        for (i in vals.indices) {
            val value: String? = vals.get(i)
            sheet.item(labels.get(i), Runnable { chosen.accept(value!!) })
        }
        sheet.open()
    }

    private fun bar(parent: LinearLayout, row: LinearLayout?): HorizontalScrollView {
        val view = HorizontalScrollView(a)
        view.setHorizontalScrollBarEnabled(false)
        view.addView(row, FrameLayout.LayoutParams(-2, -2))
        parent.addView(view, LinearLayout.LayoutParams(-1, -2))
        return view
    }

    private fun field(hint: String?, current: String?): EditText {
        val t = EditText(a)
        t.setSingleLine(true)
        t.setTextColor(a.ink)
        t.setHintTextColor(a.muted)
        t.setTextSize(17f)
        t.setTypeface(a.bodyTypeface())
        t.setHint(hint)
        t.setContentDescription(hint)
        t.setText(current)
        return t
    }

    private fun form(): LinearLayout {
        val f = a.column()
        f.setPadding(a.dp(20f), a.dp(12f), a.dp(20f), a.dp(12f))
        return f
    }

    private fun withinDialog(title: String?, f: LinearLayout?, primary: String?, done: Consumer<AlertDialog?>) {
        val scroll = ScrollView(a)
        scroll.addView(f)
        val d = a.dialog().setTitle(title).setView(scroll).setNegativeButton("Cancel", null)
            .setPositiveButton(primary, null).create()
        d.setOnShowListener(OnShowListener { v: DialogInterface? ->
            d.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(View.OnClickListener { b: View? -> done.accept(d) })
        })
        d.show()
    }

    private fun cost(c: Long?): String {
        return if (c == null) "Not set" else a.money(c / 100.0)
    }

    private fun cents(o: JSONObject, k: String?): Long? {
        return if (o.isNull(k)) null else o.optLong(k)
    }

    private fun jumpPayments(
        month: String, cat: String, location: String, merchant: String = "", through: String = ""
    ) {
        paymentMonth = if (month == "all") "" else month
        category = cat
        place = location
        merchantFilter = merchant
        reportThrough = through
        account = ""
        type = ""
        search = ""
        filterKey = ""
        resetPaymentPosition()
        a.selected = 1
        a.render()
    }

    private fun resetPaymentPosition() {
        firstPayment = 0
        paymentTop = 0
    }

    fun rememberPaymentPosition() {
        if (paymentList != null && paymentList!!.getChildCount() > 0) {
            firstPayment = paymentList!!.getFirstVisiblePosition()
            paymentTop = paymentList!!.getChildAt(0).getTop()
        }
    }

    private fun paymentFilterChanged() {
        a.render()
    }

    private fun filters(offset: Int): JSONObject {
        return obj(
            "owner",
            who,
            "search",
            search,
            "type",
            type,
            "month",
            paymentMonth,
            "account",
            account,
            "category",
            category,
            "place",
            place,
            "merchant",
            merchantFilter,
            "offset",
            offset
        ).also { if (reportThrough.isNotEmpty()) it.put("reportThrough", reportThrough) }
    }

    private fun defaultPaymentFilter(): Boolean {
        return who.isEmpty() && search.isEmpty() && type.isEmpty() && paymentMonth.isEmpty() && account.isEmpty() &&
                category.isEmpty() && place.isEmpty() && merchantFilter.isEmpty() && reportThrough.isEmpty()
    }

    private fun clearPaymentRows() {
        payments.clear()
        paymentIds.clear()
        total = 0
        nextPaymentOffset = 0
    }

    private fun selectPaymentFilter(key: String): Boolean {
        if (key == filterKey) return false
        paymentGeneration++
        filterKey = key
        clearPaymentRows()
        resetPaymentPosition()
        payLoading = false
        payFailed = false
        paymentAppend = false
        deferredFirstPage = null
        loadedFirstPage = recentPayments.get(key)
        if (loadedFirstPage == null && defaultPaymentFilter()) loadedFirstPage = defaultPayments
        if (loadedFirstPage != null) applyPaymentSlice(loadedFirstPage!!, 0)
        else if (defaultPaymentFilter()) {
            // Older versions only saved a limited summary. Show it immediately, without inventing editable IDs.
            for (r in jsonRows(arr(a.data, "payments"))) payments.add(
                PaymentRow(
                    obj(
                        "id",
                        "",
                        "date",
                        r.optString(0),
                        "name",
                        r.optString(1),
                        "category",
                        r.optString(2),
                        "amount",
                        r.optDouble(3),
                        "label",
                        r.optString(4),
                        "pending",
                        r.optBoolean(5),
                        "flow",
                        r.optString(6)
                    )
                )
            )
        }
        return true
    }

    private fun verifiedPaymentHead(): Boolean {
        return loadedFirstPage != null && loadedFirstPage!!.revision == paymentRevision && deferredFirstPage == null
    }

    private fun refreshPaymentHead(retry: Boolean) {
        if (a.selected != 1 || a.tokens == null || a.data == null || a.busy || payLoading || writing || searchJob != null || deferredFirstPage != null) return
        if (payFailed && (paymentAppend || !retry)) return
        val needsRefresh =
            !verifiedPaymentHead() || SystemClock.elapsedRealtime() - loadedFirstPage!!.fetchedAt >= RECENT_FILTER_MAX_AGE_MS
        if (needsRefresh) loadPayments(false)
    }

    fun reconnectPayments() {
        refreshPaymentHead(true)
    }

    fun resumePayments() {
        refreshPaymentHead(true)
    }

    private fun loadPayments(more: Boolean) {
        val key = filters(0).toString()
        if (a.tokens == null || writing || payLoading || (key != filterKey) ||
            (more && (!verifiedPaymentHead() || nextPaymentOffset >= total))
        ) return
        val gen = paymentGeneration
        val offset = if (more) nextPaymentOffset else 0
        val cacheDefault = !more && defaultPaymentFilter()
        paymentAppend = more
        payLoading = true
        payFailed = false
        updatePayments()
        val f = filters(offset)
        val revision = paymentRevision
        a.request<PaymentPage>(MainActivity.Job { t: Tokens ->
            val page = FinanceApi.request(t, "payments", f) as JSONObject
            if (!PaymentsVault.Companion.valid(page)) throw IOException("Invalid payments page")
            PaymentPage(page, revision)
        }, Consumer { page: PaymentPage ->
            if (gen != paymentGeneration || key != filterKey) return@Consumer
            payLoading = false
            payFailed = false
            paymentAppend = false
            page.manualLogos?.let { logos ->
                // An authoritative page can replace a freshly updated custom logo.
                for (merchant in page.rows.map { it.merchant }.filter { it.isNotEmpty() }.distinct()) {
                    val logo = logos[merchant]
                    if (logo == null) logoCache.remove(merchant) else logoCache.put(merchant, logo)
                }
            }
            if (more) {
                applyPaymentSlice(page, offset)
                updatePayments()
            } else {
                recentPayments.put(key, page)
                if (recentPayments.size > RECENT_FILTERS) recentPayments.remove(recentPayments.keys.iterator().next())
                if (cacheDefault) {
                    defaultPayments = page
                    a.saveDefaultPayments(page.data)
                }
                acceptPaymentHead(page)
            }
        }, Runnable {
            if (gen != paymentGeneration || key != filterKey) return@Runnable
            payLoading = false
            payFailed = true
            updatePayments()
        })
    }

    private fun applyPaymentSlice(page: PaymentPage, offset: Int) {
        // Old cached pages may supply a missing image, but never replace a newer image in memory.
        page.manualLogos?.forEach { (merchant, bitmap) ->
            if (logoCache.get(merchant) == null) logoCache.put(merchant, bitmap)
        }
        options = page.data
        // The number received, not the number retained after deduping, is the server cursor.
        nextPaymentOffset = offset + page.rows.size
        total = if (page.rows.isEmpty()) nextPaymentOffset else page.total
        for (row in page.rows) {
            if (paymentIds.add(row.id)) payments.add(row)
        }
    }

    private fun acceptPaymentHead(next: PaymentPage) {
        val deep = loadedFirstPage != null && nextPaymentOffset > loadedFirstPage!!.rows.size
        if (a.selected == 1) rememberPaymentPosition()
        if (deep && firstPayment > 0) {
            // A fresh head cannot certify older pages, even if the first 70 IDs match. Preserve the viewport until top.
            deferredFirstPage = next
            updatePayments()
            return
        }
        replacePaymentHead(next, false)
    }

    private fun replacePaymentHead(next: PaymentPage, jumpTop: Boolean) {
        val anchor = if (!jumpTop && firstPayment < payments.size) payments[firstPayment].id else ""
        if (jumpTop) resetPaymentPosition()
        loadedFirstPage = next
        deferredFirstPage = null
        clearPaymentRows()
        applyPaymentSlice(next, 0)
        if (!anchor.isEmpty()) for (i in payments.indices) {
            if (anchor == payments[i].id) {
                firstPayment = i
                break
            }
        }
        firstPayment = max(0, min(firstPayment, payments.size - 1))
        updatePayments()
        if (a.selected == 1 && paymentList != null && !payments.isEmpty()) paymentList!!.setSelectionFromTop(
            firstPayment,
            paymentTop
        )
    }

    private fun applyDeferredPaymentHead() {
        if (deferredFirstPage != null) replacePaymentHead(deferredFirstPage!!, true)
    }

    private fun updatePayments() {
        if (a.selected != 1 || paymentAdapter == null || payEmpty == null) return
        payEmpty!!.setText(if (payFailed) "Couldn’t load payments · Retry" else if (payLoading || loadedFirstPage == null) "Loading payments…" else "No matching payments.")
        payEmpty!!.setClickable(payFailed && !paymentAppend)
        payEmpty!!.setFocusable(payFailed && !paymentAppend)
        retryInitialPayments!!.setVisibility(if (payFailed && !paymentAppend && !payments.isEmpty()) View.VISIBLE else View.GONE)
        paymentAdapter!!.notifyDataSetChanged()
    }

    private fun pagingFooter(): Boolean {
        return deferredFirstPage != null || paymentAppend && (payLoading || payFailed)
    }

    private fun nearPaymentEnd(list: ListView): Boolean {
        val last = list.getLastVisiblePosition()
        return last >= 0 && payments.size - 1 - last <= PAYMENT_PREFETCH_ROWS
    }

    private fun queueNextPayments(list: ListView) {
        if (nextPaymentJob != null || a.selected != 1 || list !== paymentList || filterKey.isEmpty() || payLoading || payFailed || a.tokens == null || a.busy || writing || payments.isEmpty() || searchJob != null) return
        val atDeferredTop = deferredFirstPage != null && list.getFirstVisiblePosition() == 0
        if (!atDeferredTop && (!verifiedPaymentHead() || nextPaymentOffset >= total || !nearPaymentEnd(list))) return
        val gen = paymentGeneration
        nextPaymentJob = Runnable {
            nextPaymentJob = null
            if (gen != paymentGeneration || a.selected != 1 || list !== paymentList || payLoading || payFailed ||
                a.busy || writing || searchJob != null
            ) return@Runnable
            if (deferredFirstPage != null && list.getFirstVisiblePosition() == 0) applyDeferredPaymentHead()
            else if (nearPaymentEnd(list)) loadPayments(true)
        }
        a.ui.post(nextPaymentJob!!)
    }

    private fun chip(filters: LinearLayout, icon: String, name: String?, value: String, open: Runnable) {
        val active = !value.isEmpty()
        val ink = if (active) a.bg else a.ink
        val chip = a.row()
        chip.setGravity(Gravity.CENTER)
        chip.setMinimumWidth(a.dp(54f))
        chip.setPadding(a.dp((if (active) 12 else 7).toFloat()), 0, a.dp((if (active) 12 else 7).toFloat()), 0)
        chip.setBackground(a.touch(if (active) a.ink else a.surface, 24))
        val mark = if (icon.startsWith("material_")) ImageView(a) else a.glyph(icon, ink)
        if (icon.startsWith("material_")) {
            mark.setImageResource(a.getResources().getIdentifier("ic_" + icon, "drawable", a.getPackageName()))
            mark.setImageTintList(ColorStateList.valueOf(ink))
            mark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO)
        }
        chip.addView(mark, LinearLayout.LayoutParams(a.dp(20f), a.dp(20f)))
        if (active) {
            val detail = a.text(value, 13, ink, true)
            detail.setMaxWidth(a.dp(125f))
            detail.setSingleLine(true)
            detail.setEllipsize(TruncateAt.END)
            val lp = LinearLayout.LayoutParams(-2, -2)
            lp.leftMargin = a.dp(5f)
            chip.addView(detail, lp)
        }
        val down = a.glyph("down", if (active) ink else a.muted)
        chip.addView(down, LinearLayout.LayoutParams(a.dp(15f), a.dp(15f)))
        chip.setContentDescription(if (active) name + ": " + value else name)
        chip.setSelected(active)
        chip.setFocusable(true)
        chip.setOnClickListener(View.OnClickListener { v: View? -> open.run() })
        val space = LinearLayout.LayoutParams(-2, a.dp(48f), (if (active) 0 else 1).toFloat())
        space.rightMargin = a.dp(6f)
        filters.addView(chip, space)
    }

    fun payments() {
        if (a.tokens == null) return
        selectPaymentFilter(filters(0).toString())
        val top = a.column()
        top.setPadding(a.dp(8f), a.dp(10f), a.dp(8f), a.dp(7f))
        a.content!!.addView(top)
        top.setFocusableInTouchMode(true)
        top.requestFocus()
        val title = a.column()
        title.setPadding(a.dp(12f), 0, a.dp(12f), 0)
        top.addView(title)
        a.pageTitle(title, "Payments")
        val searchBox = a.row()
        searchBox.setPadding(a.dp(14f), 0, a.dp(6f), 0)
        searchBox.setBackground(a.rounded(a.surface, 18))
        searchBox.addView(a.glyph("search", a.muted), LinearLayout.LayoutParams(a.dp(22f), a.dp(22f)))
        val q = field("Search payments", if (a.privateMode) "" else search)
        q.setEnabled(!a.privateMode)
        q.setPadding(a.dp(10f), 0, 0, 0)
        q.setBackground(null)
        q.setInputType(InputType.TYPE_CLASS_TEXT)
        q.setImeOptions(EditorInfo.IME_ACTION_SEARCH or EditorInfo.IME_FLAG_NO_EXTRACT_UI)
        q.setOnEditorActionListener(OnEditorActionListener { v: TextView?, action: Int, event: KeyEvent? ->
            if (action != EditorInfo.IME_ACTION_SEARCH) return@OnEditorActionListener false
            (a.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
                .hideSoftInputFromWindow(q.getWindowToken(), 0)
            q.clearFocus()
            true
        })
        searchBox.addView(q, LinearLayout.LayoutParams(0, -1, 1f))
        val clear = FrameLayout(a)
        clear.addView(a.glyph("close", a.muted), FrameLayout.LayoutParams(a.dp(18f), a.dp(18f), Gravity.CENTER))
        clear.setContentDescription("Clear search")
        clear.setFocusable(true)
        clear.setOnClickListener(View.OnClickListener { v: View? -> q.setText("") })
        clear.setVisibility(if (q.length() > 0) View.VISIBLE else View.GONE)
        searchBox.addView(clear, LinearLayout.LayoutParams(a.dp(48f), -1))
        top.addView(searchBox, LinearLayout.LayoutParams(-1, a.dp(52f)))
        a.space(top, 7)
        val filters = a.row()
        bar(top, filters).setFillViewport(true)
        val household = a.household()
        if (household.members.size > 1) chip(
            filters, "material_family", "Who", if (who.isEmpty()) "" else household.label(who),
            Runnable {
                choices("Who", household.ids(), household.labels(), Consumer { v: String ->
                    who = v
                    paymentFilterChanged()
                })
            })

        chip(
            filters,
            "calendar",
            "Payment month",
            (if (paymentMonth.isEmpty()) "" else monthTitle(paymentMonth))!!,
            Runnable {
                val values: MutableList<String> = ArrayList<String>()
                val labels: MutableList<String> = ArrayList<String>()
                values.add("")
                labels.add("All time")
                val months: JSONArray = arr(options, "months")
                for (i in 0..<months.length()) {
                    val m = months.optString(i)
                    values.add(m)
                    labels.add(monthTitle(m)!!)
                }
                choices("Payment month", values, labels, Consumer { v: String ->
                    paymentMonth = v
                    paymentFilterChanged()
                })
            })
        chip(
            filters,
            "material_swap",
            "Payment type",
            (if (type.isEmpty()) "" else Parity.Companion.label(
                type,
                Parity.Companion.TYPE,
                Parity.Companion.TYPE_LABELS
            ))!!,
            Runnable {
                choices(
                    "Payment type",
                    Arrays.asList<String?>(*TYPE),
                    Arrays.asList<String?>(*TYPE_LABELS),
                    Consumer { v: String ->
                        type = v
                        reportThrough = ""
                        paymentFilterChanged()
                    })
            })
        chip(filters, "material_tag", "Category", category, Runnable {
            chooseCategory("Category filter", true, Consumer { v: String ->
                category = v
                paymentFilterChanged()
            })
        })
        var accountLabel = ""
        if (!account.isEmpty()) {
            accountLabel = "Selected account"
            val accounts: JSONArray = arr(options, "accounts")
            for (i in 0..<accounts.length()) {
                val entry = accounts.optJSONArray(i)
                if (account == entry.optString(0)) {
                    accountLabel = entry.optString(1)
                    break
                }
            }
        }
        chip(filters, "wallet", "Account", accountLabel, Runnable {
            val keys: MutableList<String> = ArrayList<String>()
            val names: MutableList<String> = ArrayList<String>()
            keys.add("")
            names.add("All accounts")
            val accounts: JSONArray = arr(options, "accounts")
            for (i in 0..<accounts.length()) {
                val entry = accounts.optJSONArray(i)
                keys.add(entry.optString(0))
                names.add(entry.optString(1))
            }
            choices("Account", keys, names, Consumer { v: String ->
                account = v
                paymentFilterChanged()
            })
        })
        if (!place.isEmpty() || !merchantFilter.isEmpty()) filters.addView(a.action("Clear place", Runnable {
            place = ""
            merchantFilter = ""
            paymentFilterChanged()
        }))
        if (reportThrough.isNotEmpty()) {
            val label = LocalDate.parse(reportThrough).format(DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH))
            val scope = a.row()
            scope.setPadding(a.dp(12f), 0, 0, 0)
            scope.addView(a.text("Expenses and refunds through $label", 13, a.muted, false),
                LinearLayout.LayoutParams(0, -2, 1f))
            scope.addView(a.action("Clear report scope", Runnable {
                reportThrough = ""
                paymentFilterChanged()
            }))
            top.addView(scope)
        }
        retryInitialPayments = a.action("Showing saved payments · Retry", Runnable { loadPayments(false) })
        retryInitialPayments!!.setVisibility(View.GONE)
        a.content!!.addView(retryInitialPayments)
        val body = FrameLayout(a)
        paymentList = ListView(a)
        paymentList!!.setDivider(null)
        paymentList!!.setPadding(a.dp(8f), 0, a.dp(8f), 0)
        paymentList!!.setClipToPadding(false)
        payEmpty = a.text("", 14, a.muted, false)
        payEmpty!!.setGravity(Gravity.CENTER)
        body.addView(paymentList, FrameLayout.LayoutParams(-1, -1))
        body.addView(payEmpty, FrameLayout.LayoutParams(-1, -1))
        a.content!!.addView(body, LinearLayout.LayoutParams(-1, 0, 1f))
        paymentList!!.setEmptyView(payEmpty)
        payEmpty!!.setOnClickListener(View.OnClickListener { v: View? ->
            if (payFailed && !paymentAppend) loadPayments(
                false
            )
        })
        paymentAdapter = PayAdapter()
        paymentList!!.setAdapter(paymentAdapter)
        paymentList!!.setSelectionFromTop(firstPayment, paymentTop)
        paymentList!!.setOnItemClickListener(OnItemClickListener { parent: AdapterView<*>?, view: View?, index: Int, id: Long ->
            if (filterKey.isEmpty()) return@OnItemClickListener
            if (index == payments.size && deferredFirstPage != null) applyDeferredPaymentHead()
            else if (index == payments.size && payFailed && paymentAppend) loadPayments(true)
            else if (!a.privateMode && index < payments.size) {
                rememberPaymentPosition()
                editPayment(payments[index].source)
            }
        })
        val list = paymentList
        paymentList!!.setOnScrollListener(object : AbsListView.OnScrollListener {
            override fun onScrollStateChanged(view: AbsListView?, state: Int) {
                if (state == AbsListView.OnScrollListener.SCROLL_STATE_IDLE && list === paymentList && !filterKey.isEmpty()) {
                    rememberPaymentPosition()
                    queueNextPayments(list!!)
                }
            }

            override fun onScroll(view: AbsListView?, first: Int, count: Int, ignored: Int) {
                if (count > 0) queueNextPayments(list!!)
            }
        })
        q.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence, start: Int, before: Int, count: Int) {
                var v = s.toString().trim { it <= ' ' }
                if (v.length > 160) v = v.substring(0, 160)
                clear.setVisibility(if (v.isEmpty()) View.GONE else View.VISIBLE)
                if (search == v) return
                search = v
                if (searchJob != null) a.ui.removeCallbacks(searchJob!!)
                searchJob = Runnable {
                    searchJob = null
                    refreshPaymentHead(false)
                }
                selectPaymentFilter(filters(0).toString())
                updatePayments()
                paymentList!!.setSelectionFromTop(0, 0)
                a.ui.postDelayed(searchJob!!, 275)
            }

            override fun afterTextChanged(s: Editable?) {}
        })
        updatePayments()
        refreshPaymentHead(false)
    }

    private fun chooseCategory(title: String?, filter: Boolean, action: Consumer<String>) {
        val vals: MutableList<String> = ArrayList<String>()
        val labels: MutableList<String> = ArrayList<String>()
        if (filter) {
            vals.add("")
            labels.add("All categories")
        }
        val all: JSONArray = arr(options, if (filter) "categories" else "spending")
        for (i in 0..<all.length()) {
            val cat = all.optString(i)
            if (!vals.contains(cat)) {
                vals.add(cat)
                labels.add(cat)
            }
        }
        if (!filter) {
            vals.add("\u0000")
            labels.add("Custom category…")
        }
        choices(title, vals, labels, Consumer { v: String ->
            if (v != "\u0000") {
                action.accept(v)
                return@Consumer
            }
            val field = field("New category", "")
            val f = form()
            f.addView(field)
            withinDialog("Custom category", f, "Use category", Consumer { d: AlertDialog? ->
                val s = field.getText().toString().trim { it <= ' ' }
                if (s.isEmpty() || s.length > 40) {
                    field.setError("Use 1–40 characters.")
                    return@Consumer
                }
                d!!.dismiss()
                action.accept(s)
            })
        })
    }

    private inner class PayAdapter : BaseAdapter() {
        override fun getCount(): Int {
            return payments.size + (if (pagingFooter()) 1 else 0)
        }

        override fun getItem(i: Int): PaymentRow? = payments.getOrNull(i)

        override fun getItemId(i: Int): Long {
            return i.toLong()
        }

        override fun getViewTypeCount(): Int {
            return 2
        }

        override fun getItemViewType(i: Int): Int {
            return if (i < payments.size) 0 else 1
        }

        override fun areAllItemsEnabled(): Boolean {
            return false
        }

        override fun isEnabled(i: Int): Boolean {
            return i < payments.size || payFailed || deferredFirstPage != null
        }

        override fun getView(i: Int, convert: View?, p: ViewGroup?): View {
            if (i >= payments.size) {
                val footer = if (convert is FrameLayout) convert else FrameLayout(a)
                footer.removeAllViews()
                footer.setMinimumHeight(a.dp(48f))
                if (deferredFirstPage != null) {
                    val newer = a.action(
                        "Newer list available · Back to top",
                        Runnable { this@Parity.applyDeferredPaymentHead() })
                    footer.addView(newer, FrameLayout.LayoutParams(-1, a.dp(48f)))
                } else if (payFailed) {
                    val retry = a.action(
                        "Couldn’t load more payments · Retry",
                        Runnable { if (payFailed && paymentAppend) loadPayments(true) })
                    footer.addView(retry, FrameLayout.LayoutParams(-1, a.dp(48f)))
                } else {
                    val progress = ProgressBar(a, null, R.attr.progressBarStyleSmall)
                    progress.setIndeterminateTintList(ColorStateList.valueOf(a.muted))
                    progress.setContentDescription("Loading more payments")
                    footer.addView(progress, FrameLayout.LayoutParams(a.dp(20f), a.dp(20f), Gravity.CENTER))
                }
                return footer
            }
            val r = if (convert is PayRow) convert else PayRow()
            r.bind(i)
            return r
        }
    }

    private inner class PayRow : LinearLayout(a) {
        val day: TextView
        val spent: TextView
        val name: TextView
        val merchantMark: ImageView
        val sub: TextView
        val amount: TextView
        val badge: TextView
        val icon: ImageView
        val group: LinearLayout
        val dayHeader: LinearLayout

        init {
            setOrientation(VERTICAL)
            group = a.column()
            addView(group, LayoutParams(-1, -2))
            dayHeader = a.row()
            dayHeader.setPadding(a.dp(17f), a.dp(13f), a.dp(17f), a.dp(4f))
            group.addView(dayHeader)
            day = a.text("", 16, a.muted, false)
            dayHeader.addView(day, LayoutParams(0, -2, 1f))
            spent = a.text("", 13, a.muted, false)
            dayHeader.addView(spent)
            val body = a.row()
            body.setMinimumHeight(a.dp(62f))
            body.setPadding(a.dp(17f), a.dp(7f), a.dp(16f), a.dp(7f))
            group.addView(body)
            val avatar = FrameLayout(a)
            body.addView(avatar, LayoutParams(a.dp(47f), a.dp(46f)))
            icon = ImageView(a)
            avatar.addView(icon, FrameLayout.LayoutParams(a.dp(42f), a.dp(42f), Gravity.TOP or Gravity.START))
            badge = a.text("", 10, -0x1000000, true)
            badge.setGravity(Gravity.CENTER)
            badge.setIncludeFontPadding(false)
            val badgePos = FrameLayout.LayoutParams(a.dp(19f), a.dp(19f), Gravity.BOTTOM or Gravity.END)
            avatar.addView(badge, badgePos)
            val labels = a.column()
            labels.setPadding(a.dp(10f), 0, a.dp(5f), 0)
            val merchantLine = a.row()
            merchantMark = ImageView(a)
            merchantMark.scaleType = ImageView.ScaleType.FIT_CENTER
            merchantMark.background = a.rounded(Color.WHITE, 4)
            merchantMark.clipToOutline = true
            merchantMark.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            val markParams = LayoutParams(a.dp(18f), a.dp(18f))
            markParams.marginEnd = a.dp(6f)
            merchantLine.addView(merchantMark, markParams)
            name = a.text("", 16, a.ink, false)
            name.setSingleLine()
            name.setEllipsize(TruncateAt.END)
            merchantLine.addView(name, LayoutParams(0, -2, 1f))
            labels.addView(merchantLine, LayoutParams(-1, -2))
            sub = a.text("", 13, a.muted, false)
            sub.setSingleLine()
            sub.setEllipsize(TruncateAt.END)
            labels.addView(sub)
            body.addView(labels, LayoutParams(0, -2, 1f))
            amount = a.text("", 16, a.ink, true)
            amount.setSingleLine()
            amount.setFontFeatureSettings("tnum")
            body.addView(amount)
        }

        fun bind(i: Int) {
            val p = payments[i]
            val d = p.date
            val c = p.category
            val flow = p.flow
            val owner = p.owner
            val first = i == 0 || d != payments[i - 1].date
            val last = i + 1 == payments.size || d != payments[i + 1].date
            val showDay = first && d.isNotEmpty()
            dayHeader.visibility = if (showDay) VISIBLE else GONE
            if (showDay) {
                day.text = paymentDayLabels.label(d)
                val showSpent = !a.privateMode && p.daySpent > 0.005
                spent.visibility = if (showSpent) VISIBLE else GONE
                if (showSpent) spent.text = a.money(p.daySpent) + " spent"
            }
            val top = (if (first) a.dp(25f) else 0).toFloat()
            val bottom = (if (last) a.dp(25f) else 0).toFloat()
            val shape = a.rounded(a.surface, 0)
            shape.setCornerRadii(floatArrayOf(top, top, top, top, bottom, bottom, bottom, bottom))
            group.setBackground(shape)
            setPadding(0, 0, 0, if (last) a.dp(8f) else 0)
            name.setText(if (a.privateMode) c else p.name)
            sub.setText(c + (if (a.privateMode) "" else " | " + p.label) + (if (p.isPending) " · Pending" else "") + (if (p.excludedFromAnalytics) " · Excluded from analytics" else ""))
            amount.setText(p.amount?.let(a::money).orEmpty())
            amount.setTextColor(if (flow == "income") a.positive else if (flow == "transfer") a.muted else a.ink)
            val showOwner = !a.privateMode && owner.isNotEmpty() && a.household().members.size > 1
            badge.setVisibility(if (showOwner) VISIBLE else GONE)
            badge.setText(if (showOwner) a.household().label(owner).take(1).uppercase() else "")
            if (showOwner) {
                val plate = a.rounded(DashboardStyle.owner(a.dark, owner, a.household().ownerIndex(owner)), 12)
                plate.setStroke(a.dp(2f), a.surface)
                badge.setBackground(plate)
                badge.setContentDescription(a.household().label(owner))
            }
            val logo = if (a.privateMode) null else logoCache.get(p.merchant)
            merchantMark.setImageBitmap(logo)
            merchantMark.visibility = if (logo == null) GONE else VISIBLE
            val pad = a.dp(8f)
            icon.setPadding(pad, pad, pad, pad)
            val color = categoryColor(c, flow)
            icon.setBackground(a.rounded(color, 9))
            val key = "ic_material_" + iconName(c, flow)
            var res = a.getResources().getIdentifier(key, "drawable", a.getPackageName())
            if (res == 0) res = a.getResources().getIdentifier("ic_material_what", "drawable", a.getPackageName())
            icon.setImageResource(res)
            icon.setColorFilter(-0x1)
        }
    }

    private fun categoryColor(c: String?, flow: String): Int {
        return DashboardStyle.category(a.dark, c, flow)
    }

    private fun editPayment(p: JSONObject, spending: JSONArray = arr(options, "spending")) {
        val id = p.optString("id")
        val name = p.optString("name")
        val merchant = p.optString("merchant")
        if (id.isEmpty()) return
        val expense = p.optString("flow") == "expense"
        val d = PaymentDetail(a, p, a.household().label(p.optString("owner")), logoCache.get(merchant))
        if (p.optBoolean("deleted")) {
            d.restore = Runnable {
                confirm("Restore this payment?", "It will be counted in the dashboard again.", "Restore", Runnable {
                    d.dismiss()
                    mutation("setPaymentDeleted", obj("id", id, "deleted", false), "Restoring payment")
                })
            }
        } else if (expense) {
            val categories = ArrayList<String>()
            for (i in 0..<spending.length()) {
                val c = spending.optString(i)
                if (!c.isEmpty() && !categories.contains(c)) categories.add(c)
            }
            d.categories = categories
            d.searchMerchants = Consumer { ready: Consumer<JSONArray?> ->
                a.request<JSONArray?>(
                    MainActivity.Job { session: Tokens ->
                        FinanceApi.request(session, "merchants") as JSONArray
                    },
                    ready, Runnable { ready!!.accept(null) })
            }
            d.saveEdits = Consumer { changes: JSONArray? ->
                if (!require(FinanceApi.WRITE)) return@Consumer
                d.saving(true, "")
                writing = true
                a.request<Any?>(MainActivity.Job { session: Tokens ->
                    FinanceApi.request(session, "payment-edits", changes)
                }, Consumer { r: Any? ->
                    writing = false
                    d.dismiss()
                    a.notice = "Saved."
                    a.updateStatus()
                    a.sync()
                }, Runnable {
                    writing = false
                    d.saving(false, "Couldn’t confirm the save. Your choices are still here. Try again.")
                })
            }
            if (!merchant.isEmpty()) d.uploadLogo = Runnable {
                d.dismiss()
                chooseLogo(merchant)
            }
            d.delete = Runnable {
                confirm(
                    "Delete this payment?",
                    "It will disappear from spending and totals. To restore it, choose Deleted payments in the Payment type filter.",
                    "Delete",
                    Runnable {
                        d.dismiss()
                        mutation("setPaymentDeleted", obj("id", id, "deleted", true), "Deleting payment")
                    })
            }
        }
        if (!p.optBoolean("deleted") && (expense || p.optString("flow") == "income")) {
            d.excludeAnalytics = Consumer { excluded: Boolean ->
                if (!require(FinanceApi.WRITE)) {
                    d.saving(false, "")
                    return@Consumer
                }
                d.saving(true, "")
                writing = true
                a.request<Any?>(MainActivity.Job { session: Tokens ->
                    FinanceApi.request(session, "payment-analytics-exclusion", obj("id", id, "excluded", excluded))
                }, Consumer {
                    writing = false
                    d.analyticsSaved(excluded)
                    a.sync()
                }, Runnable {
                    writing = false
                    d.saving(false, "Couldn’t save analytics exclusion. Try again.")
                })
            }
        }
        d.open()
    }

    private fun chooseLogo(merchant: String?) {
        if (!require(FinanceApi.LOGO)) return
        logoMerchant = merchant
        try {
            a.startActivityForResult(
                Intent(Intent.ACTION_OPEN_DOCUMENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE), PICK_LOGO
            )
        } catch (e: Exception) {
            logoMerchant = null
            toast("No image picker is available.")
        }
    }

    fun logoPicked(uri: Uri?) {
        val target = logoMerchant
        logoMerchant = null
        if (target == null || uri == null || ("content" != uri.getScheme())) return
        confirm(
            "Replace merchant logo?",
            "The chosen image will be resized and saved to the family dashboard.",
            "Upload",
            Runnable { write<Bitmap>(FinanceApi.LOGO,
            "Uploading logo",
            MainActivity.Job { t: Tokens ->
                val source: ByteArray?
                a.getContentResolver().openInputStream(uri).use { `in` ->
                    ByteArrayOutputStream().use { o ->
                        if (`in` == null) throw IOException()
                        val b = ByteArray(4096)
                        var n: Int
                        while ((`in`.read(b).also { n = it }) != -1) {
                            if (o.size() + n > 6000000) throw IOException()
                            o.write(b, 0, n)
                        }
                        source = o.toByteArray()
                    }
                }
                val bounds = Options()
                bounds.inJustDecodeBounds = true
                BitmapFactory.decodeByteArray(source, 0, source!!.size, bounds)
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0 || bounds.outWidth > 20000 || bounds.outHeight > 20000) throw IOException()
                val decode = Options()
                decode.inSampleSize = max(1, Integer.highestOneBit(max(bounds.outWidth, bounds.outHeight) / 128))
                val input = BitmapFactory.decodeByteArray(source, 0, source.size, decode)
                if (input == null) throw IOException()
                try {
                    for (size in intArrayOf(128, 96, 64, 48, 32, 24)) {
                        val ratio = size.toFloat() / max(input.getWidth(), input.getHeight())
                        val w = max(1, min(input.getWidth(), Math.round(input.getWidth() * ratio)))
                        val h = max(1, min(input.getHeight(), Math.round(input.getHeight() * ratio)))
                        val png = Bitmap.createScaledBitmap(input, w, h, true)
                        val bytes = ByteArrayOutputStream()
                        png.compress(Bitmap.CompressFormat.PNG, 100, bytes)
                        if (png != input) png.recycle()
                        if (bytes.size() <= 4200) {
                            val png64 = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
                            FinanceApi.request(t, "merchant-logo", obj("merchant", target, "icon", png64))
                            return@Job decodeLogo(png64)
                        }
                    }
                } finally {
                    input.recycle()
                }
                throw IOException()
            },
            Consumer { bitmap: Bitmap? ->
                if (bitmap != null) logoCache.put(target, bitmap)
                toast("Merchant logo saved.")
                a.sync()
            }) })
    }

    private fun loadPlan(period: String) {
        planKey = period
        planFailed = false
        planLoading = true
        val gen = generation
        a.request<JSONObject?>(
            MainActivity.Job { t: Tokens ->
                FinanceApi.request(t, "plan", obj("month", period)) as JSONObject
            },
            Consumer { p: JSONObject? ->
                if (gen != generation || planKey != period) return@Consumer
                plan = p
                planLoading = false
                if (a.selected == 3) a.render()
            },
            Runnable {
                if (gen != generation || planKey != period) return@Runnable
                planLoading = false
                planFailed = true
                if (a.selected == 3) a.render()
            })
    }

    private fun monthPicker(
        page: LinearLayout,
        title: String?,
        period: String,
        move: Consumer<String>,
        extra: Runnable?,
        extraLabel: String?,
        latest: String? = null,
        accessibleTitle: String? = title
    ) {
        val row = a.row()
        row.background = a.rounded(a.surface, 24)
        row.setPadding(a.dp(6f), 0, a.dp(6f), 0)
        val stepped = period != "all"
        row.addView(monthArrow("Previous month", true, stepped, Runnable {
            move.accept(YearMonth.parse(period).minusMonths(1).toString())
        }))
        val center = a.row()
        center.gravity = Gravity.CENTER
        center.minimumHeight = a.dp(48f)
        val display = a.text(title, 17, a.ink, true)
        display.gravity = Gravity.CENTER
        center.addView(display)
        if (extra != null) {
            val caret = a.glyph("chevron", a.muted)
            caret.rotation = 90f
            val lp = LinearLayout.LayoutParams(a.dp(16f), a.dp(16f))
            lp.marginStart = a.dp(5f)
            center.addView(caret, lp)
            display.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            center.contentDescription = "$accessibleTitle, $extraLabel"
            center.background = a.touch(0, 18)
            center.isFocusable = true
            center.setOnClickListener { extra.run() }
        }
        row.addView(center, LinearLayout.LayoutParams(0, -2, 1f))
        row.addView(monthArrow("Next month", false, stepped && (latest == null || period < latest), Runnable {
            move.accept(YearMonth.parse(period).plusMonths(1).toString())
        }))
        page.addView(row)
    }

    private fun monthArrow(label: String, previous: Boolean, enabled: Boolean, click: Runnable): View {
        val hit = FrameLayout(a)
        val glyph = a.glyph("chevron", if (enabled) a.ink else a.muted)
        glyph.alpha = if (enabled) 1f else .42f
        if (previous) glyph.rotation = 180f
        hit.addView(glyph, FrameLayout.LayoutParams(a.dp(20f), a.dp(20f), Gravity.CENTER))
        hit.layoutParams = LinearLayout.LayoutParams(a.dp(48f), a.dp(48f))
        hit.contentDescription = label
        hit.background = a.touch(0, 24)
        hit.isFocusable = enabled
        hit.isEnabled = enabled
        if (enabled) hit.setOnClickListener { click.run() }
        return hit
    }

    fun planning(page: LinearLayout) {
        val m = if (planMonth.isEmpty()) current() else planMonth
        val changeMonth = Consumer<String> { month ->
            planMonth = month
            otherPlanCategoriesOpen = false
            a.render()
        }
        val heading = a.row()
        val title = a.text("Planning", 26, a.ink, true)
        if (android.os.Build.VERSION.SDK_INT >= 28) title.isAccessibilityHeading = true
        val choose = Runnable { chooseMonth("Planning month", true, changeMonth) }
        val fullMonth = monthTitle(m)
        val compactMonth = YearMonth.parse(m).format(DateTimeFormatter.ofPattern("MMM yyyy", Locale.ENGLISH))
        val label = a.text(compactMonth, 17, a.ink, true)
        // Include page padding, title gap, picker padding, both arrow targets and the caret.
        val required = title.paint.measureText("Planning") + label.paint.measureText(compactMonth) + a.dp(184f)
        if (a.dp(a.resources.configuration.screenWidthDp.toFloat()) >= required) {
            heading.addView(title, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = a.dp(10f) })
            val control = a.column()
            heading.addView(control, LinearLayout.LayoutParams(0, -2, 1f))
            monthPicker(control, compactMonth, m, changeMonth, choose, "Months", accessibleTitle = fullMonth)
            page.addView(heading)
        } else {
            a.pageTitle(page, "Planning")
            monthPicker(page, fullMonth, m, changeMonth, choose, "Months")
        }
        if (planKey != m) {
            if (a.tokens != null) loadPlan(m)
        }
        if (plan == null || m != plan!!.optString("month")) {
            if (m == current()) {
                val t = a.data?.optJSONObject("plan")
                if (t != null) {
                    planTotals(page, t)
                }
            }
            if (planFailed) page.addView(a.action("Retry loading plan", Runnable {
                loadPlan(m)
                a.render()
            }))
            else page.addView(a.text("Loading category plans…", 14, a.muted, false))
            return
        }
        val loaded = plan ?: return
        val total = loaded.optJSONObject("total") ?: return
        planTotals(page, total)
        val editable = loaded.optBoolean("editable") && !a.privateMode
        if (!editable) page.addView(a.text(
            if (a.privateMode) "Turn off privacy mode to edit amounts." else "Past plans are locked.",
            13, a.muted, false
        ))

        val rows = arr(loaded, "categories")
        val planned = mutableListOf<JSONObject>()
        val active = mutableListOf<JSONObject>()
        val other = mutableListOf<JSONObject>()
        for (i in 0..<rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            when {
                cents(row, "planned") != null -> planned.add(row)
                row.optLong("actual") != 0L -> active.add(row)
                else -> other.add(row)
            }
        }
        if (planned.isNotEmpty()) {
            a.section(page, "Planned categories")
            planned.forEach { planCategory(page, m, it, editable) }
        }
        if (active.isEmpty() && other.isEmpty()) return
        a.section(page, "Not planned")
        active.forEach { planCategory(page, m, it, editable) }
        if (other.isEmpty()) return
        if (planned.isEmpty() && active.isEmpty()) {
            other.forEach { planCategory(page, m, it, editable) }
        } else {
            val child = a.column()
            val caption = "Other categories · ${other.size}"
            val label = a.text(caption, 16, a.ink, true)
            label.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            val caret = a.glyph("chevron", a.muted).apply {
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }
            val toggle = a.row()
            toggle.minimumHeight = a.dp(48f)
            toggle.setPadding(a.dp(4f), 0, a.dp(4f), 0)
            toggle.background = a.touch(0, 12)
            toggle.isFocusable = true
            label.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            toggle.addView(label, LinearLayout.LayoutParams(0, -2, 1f))
            toggle.addView(caret, LinearLayout.LayoutParams(a.dp(18f), a.dp(18f)))
            fun showDisclosureState() {
                caret.rotation = if (otherPlanCategoriesOpen) -90f else 90f
                toggle.contentDescription = if (otherPlanCategoriesOpen) "$caption, expanded" else "$caption, collapsed"
            }
            toggle.setOnClickListener {
                otherPlanCategoriesOpen = !otherPlanCategoriesOpen
                if (otherPlanCategoriesOpen && child.childCount == 0) {
                    other.forEach { planCategory(child, m, it, editable) }
                }
                child.visibility = if (otherPlanCategoriesOpen) View.VISIBLE else View.GONE
                showDisclosureState()
            }
            if (otherPlanCategoriesOpen) other.forEach { planCategory(child, m, it, editable) }
            child.visibility = if (otherPlanCategoriesOpen) View.VISIBLE else View.GONE
            showDisclosureState()
            page.addView(toggle)
            page.addView(child)
        }
    }

    private fun planTotals(page: LinearLayout, total: JSONObject) {
        a.space(page, 12)
        val row = a.row().apply {
            gravity = Gravity.TOP
            background = a.rounded(a.surface, 18)
            setPadding(a.dp(12f), a.dp(11f), a.dp(12f), a.dp(11f))
        }
        for ((label, key) in listOf("Planned" to "planned", "Spent so far" to "actual", "Left" to "left")) {
            val cell = a.column()
            cell.setPadding(a.dp(3f), 0, a.dp(3f), 0)
            cell.addView(a.text(label, 12, a.muted, false))
            cell.addView(a.figures(cost(cents(total, key)), 15, a.ink))
            row.addView(cell, LinearLayout.LayoutParams(0, -2, 1f))
        }
        page.addView(row)
        val unplanned = cents(total, "unplanned")
        if (unplanned != null && unplanned != 0L) {
            a.metric(page, "Unplanned spending", "", cost(unplanned))
        }
    }

    private fun planCategory(page: LinearLayout, m: String, row: JSONObject, editable: Boolean) {
        val cat = row.optString("category")
        val header = a.row()
        header.setMinimumHeight(a.dp(58f))
        val glyph = ImageView(a)
        val key = "ic_material_" + iconName(cat, "expense")
        glyph.setImageResource(a.getResources().getIdentifier(key, "drawable", a.getPackageName()))
        glyph.setImageTintList(ColorStateList.valueOf(-0x1))
        glyph.setPadding(a.dp(8f), a.dp(8f), a.dp(8f), a.dp(8f))
        glyph.setBackground(a.rounded(categoryColor(cat, "expense"), 10))
        glyph.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO)
        header.addView(glyph, LinearLayout.LayoutParams(a.dp(34f), a.dp(34f)))
        val info = a.column()
        info.setGravity(Gravity.CENTER_VERTICAL)
        info.setPadding(a.dp(10f), a.dp(4f), a.dp(6f), a.dp(4f))
        info.addView(a.text(cat, 16, a.ink, true))
        val target = cents(row, "planned")
        val actual = cents(row, "actual")
        val allowance = cents(row, "dailyAllowance")
        if (target != null) {
            info.addView(a.text("Spent " + cost(actual) + " · Left " + cost(cents(row, "left")), 13, a.muted, false))
            if (allowance != null && !a.privateMode) {
                info.addView(a.text(cost(allowance) + "/day", 13, a.accent, true))
            }
        } else if (actual != null && actual != 0L) {
            info.addView(a.text(cost(actual) + " spent", 13, a.muted, false))
        }
        info.setBackground(a.touch(0, 12))
        info.setFocusable(true)
        info.setOnClickListener(View.OnClickListener { v: View? -> jumpPayments(m, cat, "") })
        header.addView(info, LinearLayout.LayoutParams(0, -2, 1f))
        val planned = cost(target)
        if (editable) {
            val edit = a.action(if (target == null) "+ Plan" else planned, Runnable { editBudget(m, row) })
            edit.contentDescription = if (target == null) "Plan $cat" else "Edit $cat budget: $planned"
            edit.setBackground(a.touch(a.surface, 16))
            header.addView(edit)
        } else if (target != null) header.addView(a.figures(planned, 14, a.ink))
        page.addView(header)
        if (!a.privateMode && target != null && actual != null) {
            val pace = planningPace(cat, m, helsinkiToday())
            val progress = budgetProgress(target, actual)
            val status = budgetStatus(target, actual)
            val bar = PlanningBudgetBar(a, progress, pace, status)
            val spent = (progress * 100).roundToInt()
            val time = pace?.let { ", ${(it * 100).roundToInt()}% of month elapsed" }.orEmpty()
            bar.contentDescription = "$cat budget: $spent% used, ${status.spoken}$time"
            page.addView(bar, LinearLayout.LayoutParams(-1, a.dp(14f)))
        }
        val items: JSONArray = arr(row, "items")
        for (j in 0..<items.length()) {
            val item = items.optJSONObject(j)
            if (editable) page.addView(
                a.action(
                    item.optString("name") + " · " + cost(cents(item, "cents")),
                    Runnable { editItem(m, cat, item) })
            )
            else a.metric(page, item.optString("name"), "", cost(cents(item, "cents")))
        }
        if (editable && target != null) {
            val add = a.action("Add named item", Runnable { editItem(m, cat, null) })
            add.setGravity(Gravity.START or Gravity.CENTER_VERTICAL)
            page.addView(add)
        }
        a.divider(page)
    }

    private fun editBudget(month: String, row: JSONObject) {
        editPlan(
            month,
            row.optString("category"),
            "Spent " + cost(cents(row, "actual")),
            false,
            null,
            cents(row, "set"),
            null,
            if (cents(row, "planned") == null) Runnable { editItem(month, row.optString("category"), null) } else null
        )
    }

    private fun editItem(month: String, category: String?, item: JSONObject?) {
        // Keep a stable new item ID if a previous response was lost after a save.
        val id = if (item == null) UUID.randomUUID().toString() else item.optString("id")
        editPlan(
            month,
            category,
            "",
            true,
            if (item == null) null else item.optString("name"),
            if (item == null) null else cents(item, "cents"),
            id
        )
    }

    private fun editPlan(
        month: String,
        category: String?,
        summary: String?,
        item: Boolean,
        name: String?,
        oldCents: Long?,
        id: String?,
        addItem: Runnable? = null
    ) {
        val editor = PlanningEditor(
            a,
            monthTitle(month),
            category,
            summary,
            item,
            name,
            oldCents,
            addItem,
            Save { d: PlanningEditor?, label: String?, cents: Long?, removed: Boolean ->
                if (!require(FinanceApi.WRITE)) return@Save
                val payload: JSONObject?
                if (!item) payload =
                    obj("month", month, "changes", JSONArray().put(obj("category", category, "cents", cents)))
                else payload = obj(
                    "month",
                    month,
                    "items",
                    JSONArray().put(
                        if (removed) obj(
                            "category",
                            category,
                            "id",
                            id,
                            "removed",
                            true
                        ) else obj("category", category, "id", id, "name", label, "cents", cents)
                    )
                )
                d!!.saving(true, "")
                writing = true
                a.request<JSONObject?>(MainActivity.Job { session: Tokens ->
                    FinanceApi.mutate(session, "savePlan", payload) as JSONObject
                }, Consumer { updated: JSONObject? ->
                    writing = false
                    d.confirmed()
                    d.dismiss()
                    plan = updated
                    planKey = month
                    a.notice = ""
                    a.renderAppearance()
                    toast(if (removed) "Planned item removed." else "Plan saved.")
                }, Runnable {
                    writing = false
                    d.saving(false, "Couldn’t confirm the change. Your edits are still here. Try again.")
                })
            })
        editor.setOnDismissListener(DialogInterface.OnDismissListener { dialog: DialogInterface? ->
            if (!editor.needsReload()) return@OnDismissListener
            plan = null
            loadPlan(month)
            a.renderAppearance()
        })
        editor.open()
    }

    private fun chooseMonth(title: String?, future: Boolean, open: Consumer<String>, allowAll: Boolean = false) {
        val months = TreeSet<String?>(Comparator.reverseOrder<String?>())
        val today = YearMonth.parse(current())
        months.add(today.toString())
        if (future) for (i in 1..12) months.add(today.plusMonths(i.toLong()).toString())
        for (i in 1..12) months.add(today.minusMonths(i.toLong()).toString())
        val ar: JSONArray = arr(options, "months")
        for (i in 0..<ar.length()) months.add(ar.optString(i))
        val known: JSONArray = arr(history, "month")
        for (i in 0..<known.length()) months.add(known.optJSONArray(i).optString(0))
        val vals: MutableList<String> = ArrayList<String>(months)
        if (allowAll) vals.add(0, "all")
        val labels: MutableList<String> = ArrayList<String>()
        for (m in vals) labels.add(monthTitle(m)!!)
        choices(title, vals, labels, open)
    }

    private fun helsinkiToday() = a.reporting().today()

    private fun loadAnalytics(m: String?, key: String) {
        analyticKey = key
        val request = ++analyticsRequest
        statsLoading = true
        statsFailed = false
        val gen = generation
        val owner = who
        val cat = analyticCategory
        val merchant = analyticMerchant
        val today = helsinkiToday()
        a.request<JSONObject?>(MainActivity.Job { t: Tokens ->
            FinanceApi.analytics(t, m ?: today.take(7), owner, cat, today, merchant)
        }, Consumer { h: JSONObject? ->
            if (gen != generation || request != analyticsRequest || key != analyticKey) return@Consumer
            history = h
            statsLoading = false
            if (a.selected == 0) a.renderAppearance()
        }, Runnable {
            if (gen != generation || request != analyticsRequest || key != analyticKey) return@Runnable
            statsLoading = false
            statsFailed = true
            if (a.selected == 0) a.renderAppearance()
        })
    }

    fun analytics(page: LinearLayout) {
        val monthly = analyticMonth.ifEmpty(::current)
        val month = if (analyticCategory.isNotEmpty()) categoryMonth ?: monthly else monthly
        val header = a.row()
        val title = a.text(analyticCategory.ifEmpty { "Analytics" }, 26, a.ink, true)
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true)
        header.addView(title, LinearLayout.LayoutParams(0, -2, 1f))
        val household = a.household()
        if (household.members.size > 1) {
            chip(header, "material_family", "Who", if (who.isEmpty()) "" else household.label(who), Runnable {
                choices("Who", household.ids(), household.labels(), Consumer { owner ->
                    who = owner
                    analyticMerchant = ""
                    a.render()
                })
            })
            header.getChildAt(header.childCount - 1).layoutParams = LinearLayout.LayoutParams(-2, a.dp(48f))
        }
        page.addView(header)
        a.space(page, 6)
        if (analyticCategory.isNotEmpty()) {
            val back = a.action("Back to Analytics", Runnable { selectCategory("") })
            back.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            page.addView(back)
        }
        monthPicker(page, monthTitle(month), month, Consumer { selected ->
            if (selected <= current()) selectAnalyticsMonth(selected)
        }, Runnable {
            chooseMonth("Analytics month", false, Consumer(::selectAnalyticsMonth), allowAll = analyticCategory.isNotEmpty())
        }, "Months", latest = current())

        val key = JSONArray(listOf(month, who, analyticCategory, analyticMerchant)).toString()
        if (key != analyticKey && a.tokens != null) loadAnalytics(month, key)
        if (statsLoading || statsFailed || history == null) {
            if (month == current() && who.isEmpty() && analyticCategory.isEmpty()) {
                a.data?.optJSONObject("plan")?.let { spendingHeadline(page, month, cost(cents(it, "actual"))) }
            }
            if (statsFailed) page.addView(a.action("Retry loading analytics", Runnable {
                loadAnalytics(month, key)
                a.renderAppearance()
            })) else page.addView(a.text("Loading analytics…", 14, a.muted, false))
            return
        }
        val stats = history ?: return
        if (analyticCategory.isNotEmpty()) {
            categoryAnalytics(page, month, stats)
            return
        }
        val totals = arr(stats, "total")
        if (totals.length() < 2) return
        spendingHeadline(page, month, a.money(totals.optDouble(0)))
        if (!a.privateMode) {
            val series = arr(stats, "series")
            val forecast = stats.optJSONObject("forecast")
            if (series.length() > 0 || arr(forecast, "actual").length() > 0) {
                val chart = SpendingForecastChart(a, YearMonth.parse(month), series, forecast)
                a.space(page, 16)
                chart.projectedTotal?.let { total ->
                    page.addView(spendingAmountRow("Projected month-end spending", a.money(total)),
                        LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = a.dp(8f) })
                }
                val legend = a.row()
                chart.addKey(legend, "Recorded", SpendingForecastChart.LINE_RECORDED)
                if (chart.projectedTotal != null) chart.addKey(legend, "Forecast (80%)", SpendingForecastChart.LINE_FORECAST)
                if (chart.hasComparison) chart.addKey(legend, "Previous month", SpendingForecastChart.LINE_PREVIOUS)
                page.addView(legend)
                page.addView(chart, LinearLayout.LayoutParams(-1, a.dp(166f)))
            }
        }
        a.section(page, "Spending by category")
        spendingBreakdown(page, jsonRows(arr(stats, "cats")))
        spendingHistory(page, arr(stats, "month"))
    }

    private fun selectAnalyticsMonth(month: String) {
        if (analyticCategory.isEmpty()) {
            analyticMonth = month
            spendingHistoryOpen = false
        } else categoryMonth = month
        analyticMerchant = ""
        allCategoryPlaces = false
        a.render()
    }

    private fun selectCategory(value: String) {
        categoryMonth = when {
            value.isEmpty() -> null
            else -> categoryMonth
        }
        analyticCategory = value
        analyticMerchant = ""
        allCategoryPlaces = false
        otherCategories = false
        a.render()
    }

    private fun categoryLinks(page: LinearLayout, rows: List<JSONArray>) {
        for (row in rows) {
            val name = row.optString(0)
            val amount = row.optDouble(1)
            linked(page, name, "", a.money(amount), Runnable { selectCategory(name) })
        }
    }

    private fun categoryAnalytics(page: LinearLayout, month: String, stats: JSONObject) {
        val total = arr(stats, "total").optDouble(0, 0.0)
        val detail = stats.optJSONObject("categoryDetail")
        val payments = detail?.optInt("payments") ?: 0
        val refunds = detail?.optInt("refunds") ?: 0
        val fraction = if (a.privateMode) "" else reportShare(total, detail?.optDouble("scopeSpend") ?: 0.0)
        headline(page, a.money(total), listOf(paymentCount(payments, refunds), fraction).filter(String::isNotEmpty).joinToString(" · "))
        val months = jsonRows(arr(stats, if (analyticMerchant.isEmpty() || a.privateMode) "month" else "merchantMonth")).take(12).reversed()
        if (!a.privateMode && months.isNotEmpty()) {
            a.section(page, "By month")
            page.addView(MonthBars(months, month, ::selectAnalyticsMonth), LinearLayout.LayoutParams(-1, a.dp(94f)))
        }

        val places = jsonRows(arr(stats, "merchants"))
        if (!a.privateMode && places.isNotEmpty() && payments + refunds > 1) {
            a.section(page, if (places.size == 1) "Place" else "Places")
            val top = places.take(4).toMutableList()
            val active = places.firstOrNull { it.optString(0) == analyticMerchant }
            if (active != null && active !in top && top.isNotEmpty()) top[top.lastIndex] = active
            for (row in if (allCategoryPlaces) places else top) {
                val name = row.optString(0)
                val isSelected = name == analyticMerchant
                linked(page, name, if (isSelected) "Selected" else reportShare(row.optDouble(1), total), a.money(row.optDouble(1)), Runnable {
                    analyticMerchant = if (isSelected) "" else name
                    a.renderAppearance()
                })
            }
            if (places.size > 4) page.addView(a.action(if (allCategoryPlaces) "Fewer places" else "All ${places.size} places", Runnable {
                allCategoryPlaces = !allCategoryPlaces
                a.renderAppearance()
            }))
        }

        val picked = if (a.privateMode) "" else analyticMerchant
        a.section(page, if (picked.isEmpty()) "Payments" else "Payments at $picked")
        if (picked.isNotEmpty()) {
            page.addView(a.text(
                paymentCount(detail?.optInt("selectedPayments") ?: 0, detail?.optInt("selectedRefunds") ?: 0) +
                    " · " + a.money(detail?.optDouble("selectedTotal") ?: 0.0), 13, a.muted, false
            ))
            page.addView(a.action("All places", Runnable {
                analyticMerchant = ""
                a.renderAppearance()
            }))
        }
        val ledger = arr(stats, "categoryPayments")
        val spending = arr(stats, "spendingCategories")
        if (ledger.length() == 0) page.addView(a.text("No payments in this selection.", 14, a.muted, false))
        for (i in 0..<ledger.length()) {
            val payment = ledger.optJSONObject(i) ?: continue
            val sub = listOf(payment.optString("date"), payment.optString("label")).filter(String::isNotEmpty).joinToString(" · ")
            if (a.privateMode) a.metric(page, "Payment", "", a.money(payment.optDouble("amount")))
            else linked(page, payment.optString("name"), sub, a.money(payment.optDouble("amount")), Runnable { editPayment(payment, spending) })
        }
        page.addView(a.action("View all payments", Runnable {
            val through = detail?.optString("through").orEmpty().ifEmpty(::helsinkiToday)
            jumpPayments(month, analyticCategory, "", picked, through)
        }))

        val siblings = jsonRows(arr(detail, "siblings"))
        if (siblings.isNotEmpty()) inlineDisclosure(page, "Other categories", otherCategories, {
            otherCategories = !otherCategories
            a.renderAppearance()
        }) { categoryLinks(it, siblings) }
    }

    private fun paymentCount(payments: Int, refunds: Int) = buildList {
        if (payments > 0 || refunds == 0) add("$payments " + if (payments == 1) "payment" else "payments")
        if (refunds > 0) add("$refunds " + if (refunds == 1) "refund" else "refunds")
    }.joinToString(" · ")

    private fun reportShare(value: Double, total: Double): String {
        if (value <= 0 || total < value || total <= 0) return ""
        val percent = value / total * 100
        return (if (percent < 1) "<1%" else "${Math.round(percent)}%") + " of spending"
    }

    private fun headline(page: LinearLayout, value: String, detail: String) {
        a.space(page, 14)
        page.addView(a.figures(value, 28, a.ink))
        page.addView(a.text(detail, 14, a.muted, false))
    }

    private fun inlineDisclosure(
        page: LinearLayout, title: String, open: Boolean, toggle: () -> Unit, contents: (LinearLayout) -> Unit
    ) {
        val row = a.row()
        row.minimumHeight = a.dp(48f)
        row.setPadding(a.dp(6f), 0, a.dp(6f), 0)
        row.background = a.touch(0, 12)
        row.isFocusable = true
        row.contentDescription = "$title, " + if (open) "expanded" else "collapsed"
        row.setOnClickListener { toggle() }
        val label = a.text(title, 16, a.ink, true)
        label.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        row.addView(label, LinearLayout.LayoutParams(0, -2, 1f))
        val icon = a.glyph("chevron", a.muted)
        icon.rotation = if (open) 270f else 90f
        row.addView(icon, LinearLayout.LayoutParams(a.dp(20f), a.dp(20f)))
        page.addView(row)
        a.divider(page)
        if (open) contents(page)
    }

    private fun spendingHistory(page: LinearLayout, months: JSONArray) {
        val rows = jsonRows(months).filter { row -> row.optDouble(1).isFinite() }
        if (rows.isEmpty()) return
        a.space(page, 16)
        val title = "Spending by month"
        val header = a.row().apply {
            tag = SPENDING_HISTORY_DISCLOSURE
            minimumHeight = a.dp(48f)
            setPadding(a.dp(6f), 0, a.dp(6f), 0)
            background = a.touch(0, 12)
            isFocusable = true
        }
        val label = a.text(title, 16, a.ink, true).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        header.addView(label, LinearLayout.LayoutParams(0, -2, 1f))
        val icon = a.glyph("chevron", a.muted)
        header.addView(icon, LinearLayout.LayoutParams(a.dp(20f), a.dp(20f)))
        val list = a.column()
        fun updateDisclosure() {
            if (spendingHistoryOpen && list.childCount == 0) {
                val currentMonth = current()
                for (row in rows) {
                    val period = row.optString(0)
                    val detail = if (period == currentMonth) "So far" else ""
                    linked(list, monthTitle(period), detail, a.money(row.optDouble(1)), Runnable {
                        selectAnalyticsMonth(period)
                    })
                }
            }
            header.contentDescription = if (spendingHistoryOpen) "$title, expanded" else "$title, collapsed"
            icon.rotation = if (spendingHistoryOpen) 270f else 90f
            list.visibility = if (spendingHistoryOpen) View.VISIBLE else View.GONE
        }
        header.setOnClickListener {
            spendingHistoryOpen = !spendingHistoryOpen
            updateDisclosure()
        }
        page.addView(header)
        a.divider(page)
        page.addView(list)
        updateDisclosure()
    }

    private inner class MonthBars(
        private val rows: List<JSONArray>, private val selected: String,
        private val open: (String) -> Unit
    ) : View(a) {
        private val pen = Paint(Paint.ANTI_ALIAS_FLAG)
        init {
            contentDescription = "Category spending by month; change the month with the month picker."
        }
        override fun onDraw(canvas: Canvas) {
            val floor = min(0.0, rows.minOf { it.optDouble(1, 0.0) })
            val ceiling = max(1.0, rows.maxOf { it.optDouble(1, 0.0) })
            val slot = width.toFloat() / rows.size
            val graph = height - a.dp(22f)
            fun y(value: Double) = graph - ((value - floor) / (ceiling - floor) * (graph - a.dp(4f))).toFloat()
            val zero = y(0.0)
            pen.color = a.rule
            canvas.drawLine(0f, zero, width.toFloat(), zero, pen)
            pen.textSize = a.dp(10f).toFloat()
            pen.textAlign = Paint.Align.CENTER
            rows.forEachIndexed { index, row ->
                val x = (index + 0.5f) * slot
                val month = row.optString(0)
                fun bar(value: Double, x0: Float, x1: Float, color: Int) {
                    pen.color = color
                    val top = y(value)
                    canvas.drawRect(x0, min(top, zero), x1, max(top, zero), pen)
                }
                bar(row.optDouble(1, 0.0), x - slot * .30f, x + slot * .30f, a.accent)
                if (rows.size <= 6 || index % 2 == 0 || month == selected) {
                    pen.color = if (month == selected) a.ink else a.muted
                    val label = runCatching { YearMonth.parse(month).month.getDisplayName(TextStyle.SHORT, Locale.ENGLISH) }
                        .getOrDefault(month)
                    canvas.drawText(label, x, height - a.dp(5f).toFloat(), pen)
                }
            }
        }
        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (event.action == MotionEvent.ACTION_DOWN) return true
            if (event.action != MotionEvent.ACTION_UP) return super.onTouchEvent(event)
            val index = (event.x / width * rows.size).toInt().coerceIn(rows.indices)
            performClick()
            open(rows[index].optString(0))
            return true
        }
        override fun performClick(): Boolean {
            super.performClick()
            return true
        }
    }

    private fun spendingHeadline(page: LinearLayout, month: String?, value: String?) {
        val label = if (analyticCategory.isEmpty()) "Total spent in " + YearMonth.parse(month).getMonth()
            .getDisplayName(TextStyle.FULL, Locale.ENGLISH) else analyticCategory
        page.addView(spendingAmountRow(label, value).apply {
            setPadding(0, a.dp(14f), 0, a.dp(4f))
        })
    }

    private fun spendingAmountRow(label: String, value: String?): LinearLayout = a.row().apply {
        addView(a.text(label, 16, a.muted, false), LinearLayout.LayoutParams(0, -2, 1f))
        addView(a.figures(value, 18, a.ink).apply {
            gravity = Gravity.END
            setPadding(a.dp(8f), 0, 0, 0)
        })
    }

    private fun jsonRows(arr: JSONArray): MutableList<JSONArray> {
        val rows: MutableList<JSONArray> = ArrayList<JSONArray>()
        for (i in 0..<arr.length()) {
            val r = arr.optJSONArray(i)
            if (r != null) rows.add(r)
        }
        return rows
    }

    private fun linked(page: LinearLayout, title: String?, sub: String, amount: String?, open: Runnable) {
        val line = a.row()
        line.setMinimumHeight(a.dp(52f))
        line.setFocusable(true)
        line.setBackground(a.touch(0, 12))
        line.setOnClickListener(View.OnClickListener { v: View? -> open.run() })
        val l = a.column()
        l.addView(a.text(title, 15, a.ink, true))
        if (!sub.isEmpty()) l.addView(a.text(sub, 12, a.muted, false))
        line.addView(l, LinearLayout.LayoutParams(0, -2, 1f))
        line.addView(a.text(amount, 15, a.ink, true))
        line.addView(a.glyph("chevron", a.muted), LinearLayout.LayoutParams(a.dp(20f), a.dp(20f)))
        page.addView(line)
        a.divider(page)
    }

    private data class CategorySlice(val name: String, val amount: Double, val color: Int)

    private fun spendingBreakdown(page: LinearLayout, rows: List<JSONArray>) {
        if (rows.isEmpty()) {
            page.addView(a.text("No recorded spending.", 14, a.muted, false))
            return
        }
        if (a.privateMode) {
            categoryLinks(page, rows)
            return
        }

        val legend = rows.map {
            val name = it.optString(0)
            CategorySlice(name, it.optDouble(1), DashboardStyle.spendingChart(a.dark, name))
        }
        val slices = legend.filter { it.amount.isFinite() && it.amount > 0 }
        val total = slices.sumOf { it.amount }
        val hasRefunds = legend.any { it.amount.isFinite() && it.amount < 0 }
        if (total > 0) {
            val chart = FrameLayout(a)
            chart.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            chart.addView(Donut(slices, total), FrameLayout.LayoutParams(-1, -1))
            val center = a.column()
            center.gravity = Gravity.CENTER
            val figure = a.figures(a.money(total), 22, a.ink)
            figure.setSingleLine(true)
            figure.setHorizontallyScrolling(false)
            figure.gravity = Gravity.CENTER
            figure.setAutoSizeTextTypeUniformWithConfiguration(11, 21, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
            center.addView(figure, LinearLayout.LayoutParams(-1, a.dp(32f)))
            val caption = a.text(if (hasRefunds) "Chart total" else "Total spent", 12, a.muted, false)
            caption.gravity = Gravity.CENTER
            center.addView(caption)
            chart.addView(center, FrameLayout.LayoutParams(a.dp(116f), -2, Gravity.CENTER))
            page.addView(chart, LinearLayout.LayoutParams(-1, a.dp(204f)))
        }
        if (hasRefunds) {
            page.addView(a.text("Percentages exclude categories with net refunds.", 12, a.muted, false))
        }
        for (item in legend) {
            val included = item.amount.isFinite() && item.amount > 0 && total > 0
            val share = if (!included) "" else (item.amount * 100 / total).let {
                if (it < 1) "<1%" else "${Math.round(it)}%"
            }
            val line = a.row()
            line.minimumHeight = a.dp(52f)
            line.isFocusable = true
            line.background = a.touch(0, 12)
            line.setOnClickListener { selectCategory(item.name) }

            val swatch = View(a)
            swatch.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            if (included) swatch.background = a.rounded(item.color, 3)
            line.addView(swatch, LinearLayout.LayoutParams(a.dp(12f), a.dp(12f)).apply { marginEnd = a.dp(10f) })
            line.addView(a.text(item.name, 15, a.ink, true), LinearLayout.LayoutParams(0, -2, 1f))

            val values = a.column()
            values.gravity = Gravity.END
            values.setPadding(a.dp(8f), 0, 0, 0)
            values.addView(a.text(a.money(item.amount), 15, a.ink, true).apply {
                gravity = Gravity.END
            }, LinearLayout.LayoutParams(-1, -2))
            if (share.isNotEmpty()) values.addView(a.text(share, 13, a.muted, false).apply {
                gravity = Gravity.END
                contentDescription = if (share == "<1%") "Less than one percent of spending" else "$share of spending"
            }, LinearLayout.LayoutParams(-1, -2))
            line.addView(values)
            line.addView(a.glyph("chevron", a.muted), LinearLayout.LayoutParams(a.dp(20f), a.dp(20f)))
            page.addView(line)
            a.divider(page)
        }
    }

    private inner class Donut(val slices: List<CategorySlice>, val total: Double) : View(a) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val bounds = RectF()

        override fun onDraw(canvas: Canvas) {
            val outer = (min(width, height) - a.dp(16f)) / 2f
            if (outer <= 0f) return
            val cx = width / 2f
            val cy = height / 2f
            val stroke = outer * .30f
            val radius = outer - stroke / 2f
            bounds.set(cx - radius, cy - radius, cx + radius, cy + radius)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = stroke
            var start = -90f
            for (slice in slices) {
                val arc = (360 * slice.amount / total).toFloat()
                val gap = if (slices.size == 1) 0f else min(1.7f, arc / 3f)
                paint.color = slice.color
                canvas.drawArc(bounds, start + gap / 2, arc - gap, false, paint)
                start += arc
            }
        }
    }


    companion object {
        private const val SPENDING_HISTORY_DISCLOSURE = "spending-history-disclosure"
        const val PICK_LOGO: Int = 611
        private val TYPE = arrayOf<String?>("", "spending", "refund", "income", "transfer", "deleted")
        private val TYPE_LABELS =
            arrayOf<String?>("All types", "Spending", "Refunds", "Income", "Transfers", "Deleted payments")
        private const val PAYMENT_PREFETCH_ROWS = 8
        private const val RECENT_FILTERS = 6
        private const val RECENT_FILTER_MAX_AGE_MS: Long = 30000
        fun obj(vararg pairs: Any?): JSONObject {
            val o = JSONObject()
            try {
                var i = 0
                while (i < pairs.size) {
                    o.put(pairs[i] as String?, if (pairs[i + 1] == null) JSONObject.NULL else pairs[i + 1])
                    i += 2
                }
            } catch (e: JSONException) {
                throw IllegalArgumentException(e)
            }
            return o
        }

        private fun arr(o: JSONObject?, key: String?): JSONArray {
            val r = if (o == null) null else o.optJSONArray(key)
            return if (r == null) JSONArray() else r
        }

        private fun label(value: String?, key: Array<String?>, labels: Array<String?>): String? {
            for (i in key.indices) if (key[i] == value) return labels[i]
            return value
        }

        fun decodeManualPaymentLogos(page: JSONObject): Map<String, Bitmap>? {
            val logos = page.optJSONObject("manualLogos") ?: return null
            return buildMap {
                val keys = logos.keys()
                var seen = 0
                while (keys.hasNext() && seen++ < 70) {
                    val key = keys.next()
                    decodeLogo(logos.optString(key))?.let { put(key, it) }
                }
            }
        }

        private fun decodeLogo(encoded: String): Bitmap? {
            if (encoded.isEmpty() || encoded.length > 9600) return null
            try {
                val b = Base64.decode(encoded, Base64.DEFAULT)
                val size = Options()
                size.inJustDecodeBounds = true
                BitmapFactory.decodeByteArray(b, 0, b.size, size)
                if (size.outWidth < 1 || size.outHeight < 1 || size.outWidth > 256 || size.outHeight > 256) return null
                return BitmapFactory.decodeByteArray(b, 0, b.size)
            } catch (ex: IllegalArgumentException) {
                return null
            }
        }

        fun iconName(c: String?, flow: String): String {
            if (flow == "transfer") return "swap"
            if (flow == "income") return "income"
            when (c) {
                "Transport" -> return "bus"
                "Travel & hotels" -> return "plane"
                "Groceries" -> return "cart"
                "Restaurants & cafes" -> return "food"
                "Alcohol & bars" -> return "wine"
                "Health & beauty" -> return "health"
                "Education" -> return "book"
                "Shopping & household" -> return "bag"
                "Clothing" -> return "shirt"
                "Electronics" -> return "laptop"
                "Sports & hobbies" -> return "ball"
                "Entertainment & events" -> return "ticket"
                "Subscriptions & software" -> return "sub"
                "Gifts & donations" -> return "gift"
                "Family support" -> return "family"
                "Rent & housing" -> return "home"
                "Utilities & phone" -> return "bolt"
                "Wedding" -> return "heart"
                "Fees & charges" -> return "tag"
                "Cash withdrawal" -> return "cash"
                else -> return "what"
            }
        }
    }
}
