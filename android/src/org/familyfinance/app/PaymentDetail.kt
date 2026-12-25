package org.familyfinance.app

import android.R
import android.app.Dialog
import android.content.Context
import android.content.DialogInterface
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.os.Build
import android.text.Editable
import android.text.InputFilter
import android.text.InputFilter.LengthFilter
import android.text.InputType
import android.text.TextWatcher
import android.view.*
import android.view.View.OnApplyWindowInsetsListener
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.*
import android.widget.TextView.OnEditorActionListener
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.*
import java.util.function.Consumer

internal class PaymentDetail(
    private val a: MainActivity,
    private val payment: JSONObject,
    private val owner: String,
    private val logo: Bitmap?
) : Dialog(
    a, if (a.dark) R.style.Theme_Material_NoActionBar else R.style.Theme_Material_Light_NoActionBar
) {
    private val merchant: String
    private val category: String
    private val flow: String
    private val name: String
    private val danger: Int
    private var back: Runnable? = null
    var restore: Runnable? = null
    var uploadLogo: Runnable? = null
    var delete: Runnable? = null
    var saveEdits: Consumer<JSONObject>? = null
    private val originalExcluded = payment.optBoolean("excludedFromAnalytics")
    private var excluded = originalExcluded
    private var saveButton: TextView? = null
    var searchMerchants: Consumer<Consumer<JSONArray?>?>? = null
    var categories: MutableList<String> = mutableListOf()
    private var pickedCategory: String? = null
    private var suggestedCategory: String? = null
    private var pickedName: String? = null
    private var pickedLabel: String? = null
    private var error: String? = ""
    private var all = false
    private var reset = false
    private var saving = false
    private var merchantLoading = false
    private var merchantResults: JSONArray? = null
    private var merchantListing: LinearLayout? = null
    private var merchantSearch: EditText? = null

    fun open() {
        details()
        show()
        getWindow()!!.setLayout(-1, -1)
    }

    override fun onBackPressed() {
        goBack()
    }

    private fun goBack() {
        val focus = getCurrentFocus()
        if (focus != null) (a.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(
            focus.getWindowToken(),
            0
        )
        if (saving) return
        if (back != null) back!!.run()
        else if (changed()) a.dialog().setTitle("Discard changes?")
            .setNegativeButton("Keep editing", null)
            .setPositiveButton("Discard", DialogInterface.OnClickListener { d: DialogInterface?, w: Int -> dismiss() })
            .show()
        else dismiss()
    }

    private var root: LinearLayout? = null
    private var body: LinearLayout? = null

    init {
        merchant = payment.optString("merchant")
        category = payment.optString("category")
        flow = payment.optString("flow")
        name = payment.optString("name", "Payment")
        danger = if (a.dark) -0x4b57 else -0x60dbe7
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val w = getWindow()
        w!!.setStatusBarColor(a.bg)
        w.setNavigationBarColor(a.bg)
        w.getDecorView()
            .setSystemUiVisibility(if (a.dark) 0 else View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR)
        w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
    }

    private fun screen(title: String?, up: Runnable?, menu: Boolean) {
        back = up
        root = a.column()
        root!!.setBackgroundColor(a.bg)
        root!!.setFocusableInTouchMode(true)
        // Full-screen Dialog owns its insets, including the keyboard.
        root!!.setOnApplyWindowInsetsListener(OnApplyWindowInsetsListener { view: View?, `in`: WindowInsets? ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars =
                    `in`!!.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view!!.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            } else view!!.setPadding(
                `in`!!.getSystemWindowInsetLeft(),
                `in`.getSystemWindowInsetTop(),
                `in`.getSystemWindowInsetRight(),
                `in`.getSystemWindowInsetBottom()
            )
            `in`.consumeSystemWindowInsets()
        })
        getWindow()!!.getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                    (if (a.dark) 0 else View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR)
        )
        val header = a.row()
        header.setPadding(a.dp(8f), 0, a.dp(8f), 0)
        header.addView(toolbar("back", if (up == null) "Back to payments" else "Back", Runnable { this.goBack() }))
        val label = a.text(title, 21, a.ink, true)
        if (Build.VERSION.SDK_INT >= 28) label.setAccessibilityHeading(true)
        header.addView(label, LinearLayout.LayoutParams(0, -2, 1f))
        if (menu) header.addView(toolbar("menu", "More payment actions", Runnable { this.more() }))
        root!!.addView(header, LinearLayout.LayoutParams(-1, a.dp(56f)))
        val scroll = ScrollView(a)
        scroll.setClipToPadding(false)
        scroll.setFillViewport(true)
        body = a.column()
        body!!.setPadding(a.dp(20f), a.dp(12f), a.dp(20f), a.dp(20f))
        scroll.addView(body)
        root!!.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root!!)
        root!!.requestFocus()
        root!!.requestApplyInsets()
    }

    private fun toolbar(icon: String?, label: String?, action: Runnable): View {
        val hit = FrameLayout(a)
        hit.addView(a.glyph(icon, a.ink), FrameLayout.LayoutParams(a.dp(24f), a.dp(24f), Gravity.CENTER))
        hit.setLayoutParams(LinearLayout.LayoutParams(a.dp(48f), a.dp(48f)))
        hit.setContentDescription(label)
        hit.setFocusable(true)
        hit.setBackground(a.touch(0, 24))
        hit.setOnClickListener(View.OnClickListener { v: View? -> action.run() })
        return hit
    }

    private fun mark(label: String?, type: String, size: Int, bitmap: Bitmap?): ImageView {
        val icon = ImageView(a)
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO)
        if (bitmap != null) {
            icon.setBackground(a.rounded(a.surface, size / 3))
            icon.setImageBitmap(bitmap)
            icon.setPadding(a.dp(5f), a.dp(5f), a.dp(5f), a.dp(5f))
            return icon
        }
        val key = "ic_material_" + Parity.Companion.iconName(label, type)
        icon.setImageResource(a.getResources().getIdentifier(key, "drawable", a.getPackageName()))
        icon.setImageTintList(ColorStateList.valueOf(-0x1))
        icon.setBackground(a.rounded(DashboardStyle.category(a.dark, label, type), size / 4))
        val pad = a.dp(size * 0.23f)
        icon.setPadding(pad, pad, pad, pad)
        return icon
    }

    private fun date(date: String): String? {
        try {
            return LocalDate.parse(date.substring(0, 10))
                .format(DateTimeFormatter.ofPattern("EEE, d MMM yyyy", Locale.ENGLISH))
        } catch (e: RuntimeException) {
            return date
        }
    }

    private fun details() {
        screen(if (saveEdits == null) "Payment details" else "Edit payment", null, delete != null && !saving)
        merchantListing = null
        merchantSearch = null
        val hero = a.row()
        hero.setPadding(a.dp(16f), a.dp(15f), a.dp(16f), a.dp(15f))
        hero.setBackground(a.rounded(a.surface, 24))
        val visibleCategory = effectiveCategory()
        val badge = LinearLayout.LayoutParams(a.dp(48f), a.dp(48f))
        badge.rightMargin = a.dp(14f)
        hero.addView(mark(visibleCategory, flow, 48, if (pickedLabel == null) logo else null), badge)
        val numbers = a.column()
        if (!payment.isNull("amount")) {
            val amount =
                a.figures(a.money(payment.optDouble("amount")), 28, if (flow == "income") a.positive else a.ink)
            numbers.addView(amount)
        }
        val unit = payment.optString("unit")
        if (!unit.isEmpty() && (unit != "EUR" || a.reporting().currency != "EUR") && !payment.isNull("original")) numbers.addView(
            a.text(
                payment.optString(
                    "original"
                ) + " " + unit, 14, a.muted, false
            )
        )
        numbers.addView(a.text(date(payment.optString("date")), 14, a.muted, false))
        if (payment.optBoolean("pending")) numbers.addView(a.text("Pending at the bank", 14, a.muted, true))
        if (payment.optBoolean("deleted")) numbers.addView(a.text("Deleted", 14, danger, true))
        hero.addView(numbers)
        body!!.addView(hero)
        a.space(body!!, 20)
        val group = group()
        row(
            group,
            "Merchant",
            (if (pickedLabel == null) name else pickedLabel)!!,
            a.glyph("wallet", a.muted),
            if (saveEdits == null || flow != "expense" || saving) null else Runnable { this.merchantPicker() }, a.ink)
        row(
            group,
            "Category",
            if (reset) "Automatic" else visibleCategory,
            mark(visibleCategory, flow, 36, null),
            if (saveEdits == null || flow != "expense" || saving) null else Runnable { this.categoryPicker() }, a.ink)
        if (saveEdits != null) analyticsSwitch(group)
        if (!merchant.isEmpty() && pickedCategory != null && !merchantChanged()) row(
            group,
            "Apply to",
            if (all) "All payments at this merchant" else "Only this payment",
            null,
            if (saving) null else Runnable { this.scope() }, a.ink)
        a.space(body!!, 18)
        val meta = group()
        row(meta, "Account", payment.optString("label"), a.glyph("landmark", a.muted), null, a.ink)
        row(meta, "Paid by", owner, a.glyph("person", a.muted), null, a.ink)
        if (!payment.optString("paid").isEmpty()) row(
            meta,
            "Paid on",
            date(payment.optString("paid"))!!,
            null,
            null,
            a.ink
        )
        if (!error!!.isEmpty()) {
            a.space(body!!, 12)
            body!!.addView(a.text(error, 14, danger, true))
        }
        if (saveEdits != null) {
            saveButton = primary(if (saving) "Saving…" else "Save changes", Runnable { this.submit() }, changed() && !saving)
        }
        if (restore != null) primary("Restore payment", restore)
    }

    private fun analyticsSwitch(group: LinearLayout) {
        if (group.childCount > 0) a.divider(group)
        val control = Switch(a)
        control.text = "Exclude from analytics"
        control.setTextColor(a.ink)
        control.textSize = 16f
        control.isChecked = excluded
        control.isEnabled = !saving
        control.setPadding(a.dp(16f), a.dp(8f), a.dp(16f), a.dp(8f))
        control.minHeight = a.dp(56f)
        control.setOnCheckedChangeListener { _, checked ->
            if (!saving) {
                excluded = checked
                saveButton?.isEnabled = changed()
                saveButton?.alpha = if (changed()) 1f else .42f
            }
        }
        group.addView(control, LinearLayout.LayoutParams(-1, -2))
        val helper = a.text("Keep this payment in history and balances", 13, a.muted, false)
        helper.setPadding(a.dp(16f), 0, a.dp(16f), a.dp(12f))
        group.addView(helper)
    }

    private fun group(): LinearLayout {
        val group = a.column()
        group.setBackground(a.rounded(a.surface, 24))
        group.setClipToOutline(true)
        body!!.addView(group, LinearLayout.LayoutParams(-1, -2))
        return group
    }

    private fun row(group: LinearLayout, title: String?, value: String, icon: View?, action: Runnable?, color: Int) {
        if (group.getChildCount() > 0) a.divider(group)
        val row = a.row()
        row.setMinimumHeight(a.dp((if (value.isEmpty()) 52 else 62).toFloat()))
        row.setPadding(a.dp(16f), a.dp(8f), a.dp(12f), a.dp(8f))
        if (icon != null) {
            val categoryMark = icon.getBackground() != null
            val size = if (categoryMark) 36 else 20
            val lp = LinearLayout.LayoutParams(a.dp(size.toFloat()), a.dp(size.toFloat()))
            lp.rightMargin = a.dp(12f)
            row.addView(icon, lp)
        }
        val labels = a.column()
        labels.addView(
            a.text(
                title,
                if (value.isEmpty()) 16 else 13,
                if (value.isEmpty()) color else a.muted,
                value.isEmpty()
            )
        )
        if (!value.isEmpty()) labels.addView(a.text(value, 16, color, true))
        row.addView(labels, LinearLayout.LayoutParams(0, -2, 1f))
        if (action != null) {
            row.addView(a.glyph("chevron", a.muted), LinearLayout.LayoutParams(a.dp(20f), a.dp(20f)))
            row.setBackground(a.touch(0, 0))
            row.setFocusable(true)
            row.setOnClickListener(View.OnClickListener { v: View? -> action.run() })
        }
        group.addView(row)
    }

    private fun more() {
        val sheet = Dialog(a)
        sheet.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val window = sheet.getWindow()
        window!!.setBackgroundDrawableResource(R.color.transparent)
        window.setGravity(Gravity.BOTTOM)
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        window.setDimAmount(.5f)
        val actions = a.column()
        actions.setBackground(a.rounded(a.bg, 28))
        actions.setPadding(a.dp(12f), a.dp(12f), a.dp(12f), a.dp(12f))
        val title = a.text("Payment actions", 20, a.ink, true)
        title.setPadding(a.dp(16f), a.dp(8f), a.dp(16f), a.dp(10f))
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true)
        actions.addView(title)
        if (!payment.optString("custom").isEmpty() || merchantChanged()) row(
            actions,
            "Use bank merchant name",
            "",
            null,
            Runnable {
            sheet.dismiss()
            pickMerchant("", "Bank merchant name")
        }, a.ink)
        if (!payment.optString("edit").isEmpty() && !merchantChanged()) row(
            actions,
            "Reset automatic category",
            "",
            null,
            Runnable {
            sheet.dismiss()
            reset = true
            pickedCategory = null
            all = false
            details()
        }, a.ink)
        if (uploadLogo != null) {
            if (changed()) row(
                actions,
                "Upload merchant logo",
                "Save or discard your changes first",
                null,
                null,
                a.muted
            )
            else row(actions, "Upload merchant logo", "", null, Runnable {
                sheet.dismiss()
                uploadLogo!!.run()
            }, a.ink)
        }
        row(actions, "Delete payment", "", null, Runnable {
            sheet.dismiss()
            delete!!.run()
        }, danger)
        val scroll = ScrollView(a)
        scroll.setFillViewport(true)
        scroll.addView(actions)
        sheet.setContentView(scroll)
        sheet.show()
        window.setLayout(-1, -2)
    }

    private fun categoryPicker() {
        screen("Choose category", Runnable { this.details() }, false)
        val group = group()
        for (choice in categories) {
            val current = !reset && choice == effectiveCategory()
            row(
                group,
                choice,
                if (current) "Current category" else "",
                mark(choice, "expense", 36, null),
                Runnable { pickCategory(choice) }, a.ink)
        }
        a.space(body!!, 12)
        row(group(), "Custom category", "", null, Runnable {
            editField(
                "Custom category",
                "Category name",
                "",
                40,
                "Choose",
                Runnable { this.categoryPicker() },
                Consumer { choice: String? -> this.pickCategory(choice) })
        }, a.ink)
    }

    private fun scope() {
        a.dialog()
            .setTitle("Apply category to")
            .setSingleChoiceItems(
                arrayOf<String>("Only this payment", "All payments at this merchant"),
                if (all) 1 else 0,
                DialogInterface.OnClickListener { d: DialogInterface?, w: Int ->
                    d!!.dismiss()
                    all = w == 1
                    details()
                }).setNegativeButton("Cancel", null).show()
    }

    private fun pickCategory(choice: String?) {
        pickedCategory = choice
        reset = false
        details()
    }

    private fun merchantChanged(): Boolean {
        return pickedName != null && pickedName != payment.optString("custom")
    }

    private fun effectiveCategory() =
        paymentEditCategory(category, pickedCategory, suggestedCategory, merchantChanged())

    private fun categoryChanged(): Boolean {
        return reset || (pickedCategory != null && (pickedCategory != category || all))
    }

    private fun changed(): Boolean {
        return merchantChanged() || categoryChanged() || excluded != originalExcluded
    }

    private fun submit() {
        if (!changed() || saving) return
        val changes = JSONArray()
        val id = payment.optString("id")
        val row = "row:" + id
        if (merchantChanged()) {
            changes.put(
                Parity.Companion.obj(
                    "target",
                    "name:" + id,
                    "category",
                    if (pickedName!!.isEmpty()) null else pickedName
                )
            )
            changes.put(
                Parity.Companion.obj(
                    "target",
                    row,
                    "category",
                    effectiveCategory()
                )
            )
        } else if (reset) {
            changes.put(Parity.Companion.obj("target", payment.optString("edit"), "category", null))
        } else if (categoryChanged() && all) {
            changes.put(Parity.Companion.obj("target", "merchant:" + merchant, "category", pickedCategory))
            changes.put(Parity.Companion.obj("target", row, "category", null))
        } else if (categoryChanged()) changes.put(Parity.Companion.obj("target", row, "category", pickedCategory))
        val payload = JSONObject().put("changes", changes)
        if (excluded != originalExcluded) payload.put("analyticsExclusion", Parity.Companion.obj("id", id, "excluded", excluded))
        if (categoryChanged() && all && !merchantChanged() && !reset) {
            a.dialog().setTitle("Categorize all payments here?")
                .setMessage("This also applies to future payments at " + name + ".")
                .setNegativeButton("Cancel", null).setPositiveButton(
                    "Save changes",
                    DialogInterface.OnClickListener { d: DialogInterface?, w: Int -> saveEdits!!.accept(payload) })
                .show()
        } else saveEdits!!.accept(payload)
    }

    fun saving(active: Boolean, message: String?) {
        saving = active
        error = message
        details()
    }

    private fun pickMerchant(value: String?, label: String?, suggestion: String? = null) {
        val focus = getCurrentFocus()
        if (focus != null) (a.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(
            focus.getWindowToken(),
            0
        )
        pickedName = value
        pickedLabel = label
        suggestedCategory = suggestion
        all = false
        reset = false
        details()
    }

    private fun merchantPicker() {
        screen("Choose merchant", Runnable { this.details() }, false)
        merchantSearch = field("Search merchants", 100)
        merchantSearch!!.setImeOptions(EditorInfo.IME_ACTION_SEARCH)
        body!!.addView(merchantSearch)
        a.space(body!!, 12)
        merchantListing = group()
        merchantSearch!!.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                renderMerchants()
            }

            override fun afterTextChanged(s: Editable?) {}
        })
        if (merchantResults == null && !merchantLoading) loadMerchants()
        renderMerchants()
    }

    private fun loadMerchants() {
        merchantLoading = true
        renderMerchants()
        searchMerchants!!.accept(Consumer { choices: JSONArray? ->
            merchantLoading = false
            merchantResults = choices
            if (isShowing()) renderMerchants()
        })
    }

    private fun renderMerchants() {
        if (merchantListing == null) return
        merchantListing!!.removeAllViews()
        val typed = merchantSearch!!.getText().toString().trim { it <= ' ' }
        val query = typed.lowercase()
        if (merchantResults == null) {
            if (merchantLoading) row(merchantListing!!, "Loading merchants…", "", null, null, a.muted)
            else row(
                merchantListing!!,
                "Couldn’t load merchants",
                "Try again",
                null,
                Runnable { this.loadMerchants() }, a.ink)
        }
        var shown = 0
        var exact = false
        if (merchantResults != null) for (i in 0..<merchantResults!!.length()) {
            val m = merchantResults!!.optJSONObject(i)
            if (m == null) continue
            val label = m.optString("name")
            val value = m.optString("value")
            val l = label.lowercase()
            val v = value.lowercase()
            if (l == query || v == query) exact = true
            if (!l.contains(query) && !v.contains(query)) continue
            val suggestion = m.optString("category", "")
            if (++shown <= 60) row(merchantListing!!, label, "", null, Runnable {
                pickMerchant(value, label, suggestion)
            }, a.ink)
        }
        if (!typed.isEmpty() && !exact && typed.length <= 100) row(
            merchantListing!!,
            "Use “" + typed + "”",
            "Custom merchant name",
            null,
            Runnable { pickMerchant(typed, typed) }, a.ink)
        if (merchantResults != null && shown > 60) row(
            merchantListing!!,
            "Search to see more merchants",
            "",
            null,
            null,
            a.muted
        )
        if (merchantResults != null && shown == 0 && typed.isEmpty()) row(
            merchantListing!!,
            "No existing merchants",
            "Type a name to add one",
            null,
            null,
            a.muted
        )
    }

    private fun field(hint: String?, max: Int): EditText {
        val field = EditText(a)
        field.setId(View.generateViewId())
        field.setTextSize(17f)
        field.setTypeface(a.bodyTypeface())
        field.setTextColor(a.ink)
        field.setHintTextColor(a.muted)
        field.setHint(hint)
        field.setInputType(InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES)
        field.setSingleLine(true)
        field.setFilters(arrayOf<InputFilter>(LengthFilter(max)))
        field.setPadding(a.dp(16f), a.dp(12f), a.dp(16f), a.dp(12f))
        field.setMinHeight(a.dp(56f))
        field.setBackground(a.rounded(a.surface, 16))
        return field
    }

    private fun editField(
        title: String?,
        label: String?,
        value: String?,
        max: Int,
        button: String?,
        up: Runnable?,
        save: Consumer<String?>
    ) {
        screen(title, up, false)
        val fieldLabel = a.text(label, 14, a.muted, true)
        body!!.addView(fieldLabel)
        a.space(body!!, 6)
        val field = field(label, max)
        fieldLabel.setLabelFor(field.getId())
        field.setText(value)
        field.setSelectAllOnFocus(true)
        field.setImeOptions(EditorInfo.IME_ACTION_DONE)
        body!!.addView(field)
        val submit = Runnable {
            val next = field.getText().toString().trim { it <= ' ' }
            if (next.isEmpty() || next.length > max) {
                field.setError("Use 1–" + max + " characters.")
                return@Runnable
            }
            (a.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(
                field.getWindowToken(),
                0
            )
            save.accept(next)
        }
        field.setOnEditorActionListener(OnEditorActionListener { v: TextView?, id: Int, event: KeyEvent? ->
            if (id != EditorInfo.IME_ACTION_DONE) return@OnEditorActionListener false
            submit.run()
            true
        })
        primary(button, submit)
    }

    private fun primary(label: String?, action: Runnable?, enabled: Boolean = true): TextView {
        val footer = a.column()
        footer.setPadding(a.dp(20f), a.dp(8f), a.dp(20f), a.dp(12f))
        val button = a.action(label, action)
        button.setTextSize(16f)
        button.setTextColor(a.bg)
        button.setBackground(a.touch(a.ink, 28))
        button.setEnabled(enabled)
        button.setAlpha(if (enabled) 1f else .42f)
        footer.addView(button, LinearLayout.LayoutParams(-1, a.dp(52f)))
        root!!.addView(footer)
        return button
    }
}
