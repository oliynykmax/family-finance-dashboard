package org.familyfinance.app

import android.R
import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.os.Build
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.*
import android.view.View.OnApplyWindowInsetsListener
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.*
import android.widget.TextView.OnEditorActionListener
import java.math.BigDecimal
import java.util.function.IntPredicate

internal class PlanningEditor(
    private val a: MainActivity,
    private val month: String?,
    private val category: String?,
    private val summary: String?,
    private val item: Boolean,
    private val initialName: String?,
    private val initialCents: Long?,
    private val addItem: Runnable?,
    private val save: Save
) : Dialog(
    a, if (a.dark) R.style.Theme_Material_NoActionBar else R.style.Theme_Material_Light_NoActionBar
) {
    internal fun interface Save {
        fun accept(editor: PlanningEditor?, name: String?, cents: Long?, remove: Boolean)
    }

    private enum class Screen {
        FORM, REMOVE, DISCARD
    }

    private val initialAmount: String?
    private val danger: Int
    private var screen: Screen? = Screen.FORM
    private var pending = false
    private var unconfirmed = false
    private var root: LinearLayout? = null
    private var form: LinearLayout? = null
    private var confirmation: LinearLayout? = null
    private var footer: LinearLayout? = null
    private var title: TextView? = null
    private var error: TextView? = null
    private var confirmTitle: TextView? = null
    private var confirmMessage: TextView? = null
    private var nameError: TextView? = null
    private var amountError: TextView? = null
    private var removeAction: TextView? = null
    private var addItemAction: TextView? = null
    private var name: EditText? = null
    private var amount: EditText? = null

    init {
        initialAmount = if (initialCents == null) "" else BigDecimal.valueOf(initialCents, 2).toPlainString()
        danger = if (a.dark) -0x4b57 else -0x60dbe7
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val w = getWindow()
        w!!.setStatusBarColor(a.bg)
        w.setNavigationBarColor(a.bg)
        w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        w.getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                    (if (a.dark) 0 else View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR)
        )
    }

    fun open() {
        build()
        show()
        getWindow()!!.setLayout(-1, -1)
    }

    override fun onBackPressed() {
        goBack()
    }

    private fun build() {
        root = a.column()
        root!!.setBackgroundColor(a.bg)
        root!!.setFocusableInTouchMode(true)
        root!!.setOnApplyWindowInsetsListener(OnApplyWindowInsetsListener { view: View?, `in`: WindowInsets? ->
            if (Build.VERSION.SDK_INT >= 30) {
                val inset =
                    `in`!!.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view!!.setPadding(inset.left, inset.top, inset.right, inset.bottom)
            } else view!!.setPadding(
                `in`!!.getSystemWindowInsetLeft(),
                `in`.getSystemWindowInsetTop(),
                `in`.getSystemWindowInsetRight(),
                `in`.getSystemWindowInsetBottom()
            )
            `in`.consumeSystemWindowInsets()
        })
        val header = a.row()
        header.setPadding(a.dp(8f), 0, a.dp(20f), 0)
        val back = FrameLayout(a)
        back.setBackground(a.touch(0, 24))
        back.setFocusable(true)
        back.setContentDescription("Back")
        back.setOnClickListener(View.OnClickListener { v: View? -> goBack() })
        back.addView(a.glyph("back", a.ink), FrameLayout.LayoutParams(a.dp(24f), a.dp(24f), Gravity.CENTER))
        header.addView(back, LinearLayout.LayoutParams(a.dp(48f), a.dp(48f)))
        title = a.text("", 21, a.ink, true)
        if (Build.VERSION.SDK_INT >= 28) title!!.setAccessibilityHeading(true)
        header.addView(title, LinearLayout.LayoutParams(0, -2, 1f))
        root!!.addView(header, LinearLayout.LayoutParams(-1, a.dp(56f)))

        val scroll = ScrollView(a)
        scroll.setFillViewport(true)
        val body = a.column()
        body.setPadding(a.dp(20f), a.dp(10f), a.dp(20f), a.dp(22f))
        scroll.addView(body)
        root!!.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        context(body)
        a.space(body, 24)
        form = a.column()
        body.addView(form)
        if (item) {
            name = field(false, "e.g. Weekly shop", if (initialName == null) "" else initialName)
            label("Item name", name!!)
            form!!.addView(name)
            nameError = errorView(form!!)
            a.space(form!!, 18)
        }
        amount = field(true, "0.00", initialAmount)
        label(if (item) "Planned amount" else "Category amount", amount!!)
        val input = a.row()
        input.setBackground(a.rounded(a.surface, 16))
        input.addView(amount, LinearLayout.LayoutParams(0, -2, 1f))
        val euro = a.text("EUR", 13, a.muted, true)
        euro.setPadding(0, 0, a.dp(16f), 0)
        input.addView(euro)
        form!!.addView(input)
        amountError = errorView(form!!)
        a.space(form!!, 8)
        form!!.addView(
            a.text(
                if (item) "Named items make up the budget when no category amount is set. This doesn’t record a payment." else "Leave this empty to use the total of planned items instead.",
                14,
                a.muted,
                false
            )
        )
        if (addItem != null) {
            a.space(form!!, 12)
            val action = a.action("Add named item", Runnable {
                if (pending || dirty()) return@Runnable
                hideKeyboard()
                dismiss()
                addItem.run()
            })
            action.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            form!!.addView(action)
            addItemAction = action
            amount!!.addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    action.isEnabled = !pending && !dirty()
                }
                override fun afterTextChanged(s: Editable?) = Unit
            })
        }
        if (initialName != null) {
            a.space(form!!, 24)
            removeAction = a.action("Remove planned item", Runnable { changeScreen(Screen.REMOVE) })
            removeAction!!.setTextColor(danger)
            removeAction!!.setGravity(Gravity.START or Gravity.CENTER_VERTICAL)
            form!!.addView(removeAction, LinearLayout.LayoutParams(-1, a.dp(48f)))
        }
        confirmation = a.column()
        body.addView(confirmation)
        confirmTitle = a.text("", 24, a.ink, true)
        confirmation!!.addView(confirmTitle)
        a.space(confirmation!!, 8)
        confirmMessage = a.text("", 15, a.muted, false)
        confirmation!!.addView(confirmMessage)
        a.space(body, 12)
        error = errorView(body)
        footer = a.column()
        footer!!.setPadding(a.dp(20f), a.dp(8f), a.dp(20f), a.dp(12f))
        root!!.addView(footer)
        setContentView(root!!)
        changeScreen(Screen.FORM)
    }

    private fun context(parent: LinearLayout) {
        val row = a.row()
        row.setPadding(a.dp(12f), a.dp(12f), a.dp(12f), a.dp(12f))
        row.setBackground(a.rounded(a.surface, 18))
        val icon = ImageView(a)
        val resource =
            "ic_material_" + Parity.Companion.iconName(category, "expense")
        icon.setImageResource(a.getResources().getIdentifier(resource, "drawable", a.getPackageName()))
        icon.setImageTintList(ColorStateList.valueOf(-0x1))
        icon.setPadding(a.dp(9f), a.dp(9f), a.dp(9f), a.dp(9f))
        icon.setBackground(a.rounded(DashboardStyle.category(a.dark, category, "expense"), 10))
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO)
        row.addView(icon, LinearLayout.LayoutParams(a.dp(40f), a.dp(40f)))
        val labels = a.column()
        labels.setPadding(a.dp(12f), 0, 0, 0)
        labels.addView(a.text(category, 17, a.ink, true))
        labels.addView(a.text(month + (if (summary!!.isEmpty()) "" else " · " + summary), 13, a.muted, false))
        row.addView(labels, LinearLayout.LayoutParams(0, -2, 1f))
        parent.addView(row)
    }

    private fun field(money: Boolean, hint: String?, current: String?): EditText {
        val field = EditText(a)
        field.setId(View.generateViewId())
        field.setTextColor(a.ink)
        field.setHintTextColor(a.muted)
        field.setTypeface(a.bodyTypeface())
        field.setTextSize(17f)
        field.setSingleLine(true)
        if (money) {
            field.setRawInputType(InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        } else field.setInputType(InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES)
        field.setHint(hint)
        field.setText(current)
        field.setPadding(a.dp(16f), a.dp(10f), a.dp(16f), a.dp(10f))
        field.setMinimumHeight(a.dp(58f))
        field.setBackground(if (money) null else a.rounded(a.surface, 16))
        field.setImeOptions(if (money) EditorInfo.IME_ACTION_DONE else EditorInfo.IME_ACTION_NEXT)
        field.setOnEditorActionListener(OnEditorActionListener { v: TextView?, id: Int, event: KeyEvent? ->
            if (id == EditorInfo.IME_ACTION_NEXT && amount != null) {
                amount!!.requestFocus()
                return@OnEditorActionListener true
            }
            if (id != EditorInfo.IME_ACTION_DONE) return@OnEditorActionListener false
            hideKeyboard()
            true
        })
        return field
    }

    private fun label(caption: String?, field: EditText) {
        val label = a.text(caption, 14, a.ink, true)
        label.setLabelFor(field.getId())
        form!!.addView(label)
        a.space(form!!, 6)
    }

    private fun errorView(parent: LinearLayout): TextView {
        val message = a.text("", 14, danger, true)
        message.setPadding(0, a.dp(6f), 0, 0)
        message.setVisibility(View.GONE)
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE)
        parent.addView(message)
        return message
    }

    private fun showError(view: TextView, message: String) {
        view.setText(message)
        view.setVisibility(if (message.isEmpty()) View.GONE else View.VISIBLE)
    }

    private fun changeScreen(next: Screen?) {
        hideKeyboard()
        screen = next
        form!!.setVisibility(if (next == Screen.FORM) View.VISIBLE else View.GONE)
        confirmation!!.setVisibility(if (next == Screen.FORM) View.GONE else View.VISIBLE)
        title!!.setText(if (next == Screen.REMOVE) "Remove planned item" else if (next == Screen.DISCARD) "Discard changes" else if (!item) "Edit category amount" else if (initialName == null) "New planned item" else "Edit planned item")
        confirmTitle!!.setText(if (next == Screen.REMOVE) "Remove “" + initialName + "”?" else "Leave without saving?")
        confirmMessage!!.setText(if (next == Screen.REMOVE) "This removes it from this month’s plan. It doesn’t delete any payments." else if (unconfirmed) "An earlier save may have gone through. The plan will reload." else "Your changes haven’t been saved.")
        showError(error!!, "")
        renderFooter()
        root!!.requestFocus()
        root!!.requestApplyInsets()
    }

    private fun renderFooter() {
        footer!!.removeAllViews()
        val action =
            if (pending) (if (screen == Screen.REMOVE) "Removing…" else "Saving…") else if (screen == Screen.REMOVE) "Remove item" else if (screen == Screen.DISCARD) "Discard changes" else "Save changes"
        val primary = a.action(action, Runnable {
            if (pending) return@Runnable
            if (screen == Screen.REMOVE) save.accept(this, null, null, true)
            else if (screen == Screen.DISCARD) dismiss()
            else submit()
        })
        primary.setTextColor(a.bg)
        primary.setTextSize(16f)
        primary.setBackground(a.touch(if (pending) a.muted else if (screen == Screen.FORM) a.ink else danger, 26))
        primary.setEnabled(!pending)
        footer!!.addView(primary, LinearLayout.LayoutParams(-1, a.dp(52f)))
        if (screen != Screen.FORM) {
            val keep = a.action(
                if (screen == Screen.REMOVE) "Keep item" else "Keep editing",
                Runnable { changeScreen(Screen.FORM) })
            keep.setEnabled(!pending)
            footer!!.addView(keep, LinearLayout.LayoutParams(-1, a.dp(48f)))
        }
    }

    private fun submit() {
        val itemName = if (item) name!!.getText().toString().trim { it <= ' ' } else null
        if (item) {
            if (itemName!!.isEmpty() || itemName.codePointCount(0, itemName.length) > 80 || itemName.codePoints()
                    .anyMatch(IntPredicate { codePoint -> Character.isISOControl(codePoint) })
            ) {
                showError(nameError!!, "Enter an item name with 1–80 characters.")
                name!!.requestFocus()
                return
            }
            showError(nameError!!, "")
        }
        val value: Long?
        try {
            value = parseAmount(amount!!.getText().toString(), !item)
        } catch (e: IllegalArgumentException) {
            showError(amountError!!, e.message!!)
            amount!!.requestFocus()
            return
        }
        showError(amountError!!, "")
        if (!unconfirmed && initialName == itemName && initialCents == value) {
            dismiss()
            return
        }
        hideKeyboard()
        save.accept(this, itemName, value, false)
    }

    fun saving(value: Boolean, message: String) {
        if (!value && !message.isEmpty()) unconfirmed = true
        pending = value
        amount!!.setEnabled(!value)
        if (name != null) name!!.setEnabled(!value)
        if (removeAction != null) removeAction!!.setEnabled(!value)
        addItemAction?.isEnabled = !value && !dirty()
        showError(error!!, message)
        renderFooter()
    }

    fun needsReload(): Boolean {
        return unconfirmed
    }

    fun confirmed() {
        unconfirmed = false
    }

    private fun dirty(): Boolean {
        return unconfirmed || (initialAmount.orEmpty() != amount!!.getText().toString()) ||
                (name != null && (if (initialName == null) "" else initialName) != name!!.getText().toString())
    }

    private fun goBack() {
        if (pending) return
        if (screen != Screen.FORM) changeScreen(Screen.FORM)
        else if (dirty()) changeScreen(Screen.DISCARD)
        else dismiss()
    }

    private fun hideKeyboard() {
        val view = getCurrentFocus()
        if (view != null) (a.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(
            view.getWindowToken(),
            0
        )
    }

    companion object {
        fun parseAmount(typed: String, optional: Boolean): Long? {
            val decimal = typed.trim { it <= ' ' }.replace(',', '.')
            if (decimal.isEmpty() && optional) return null
            require(decimal.matches("[0-9]{1,9}(\\.[0-9]{0,2})?".toRegex())) { "Enter an amount of zero or more, with up to two decimals." }
            return BigDecimal(decimal).movePointRight(2).longValueExact()
        }
    }
}
