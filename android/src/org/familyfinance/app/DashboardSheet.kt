package org.familyfinance.app

import android.R
import android.app.Dialog
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.Window
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView

internal class DashboardSheet(private val a: MainActivity, title: String?) {
    private val dialog: Dialog
    private val body: LinearLayout

    init {
        dialog = Dialog(a)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val window = dialog.getWindow()
        window!!.setBackgroundDrawableResource(R.color.transparent)
        window.setGravity(Gravity.BOTTOM)
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        window.setDimAmount(.4f)
        val shell = a.column()
        shell.setBackground(a.rounded(a.bg, 26))
        shell.setPadding(a.dp(16f), a.dp(12f), a.dp(16f), a.dp(12f))
        val heading = a.text(title, 22, a.ink, true)
        heading.setPadding(a.dp(12f), a.dp(8f), a.dp(12f), a.dp(10f))
        if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true)
        shell.addView(heading)
        val scroll = ScrollView(a)
        body = a.column()
        scroll.addView(body)
        shell.addView(scroll)
        dialog.setContentView(shell)
    }

    fun label(text: String?): DashboardSheet {
        val label = a.text(text, 13, a.muted, true)
        label.setPadding(a.dp(12f), a.dp(12f), a.dp(12f), a.dp(4f))
        body.addView(label)
        return this
    }

    fun note(text: String?): DashboardSheet {
        val note = a.text(text, 15, a.muted, false)
        note.setPadding(a.dp(12f), 0, a.dp(12f), a.dp(12f))
        body.addView(note)
        return this
    }

    fun item(
        text: String?,
        detail: String,
        selected: Boolean,
        destructive: Boolean,
        action: Runnable?
    ): DashboardSheet {
        val row = a.row()
        row.setMinimumHeight(a.dp((if (detail.isEmpty()) 48 else 60).toFloat()))
        row.setPadding(a.dp(12f), a.dp(6f), a.dp(12f), a.dp(6f))
        row.setBackground(a.touch(if (selected) a.surface else 0, 14))
        row.setFocusable(true)
        row.setSelected(selected)
        val words = a.column()
        val color = if (destructive) (if (a.dark) -0x4b57 else -0x60dbe7) else a.ink
        words.addView(a.text(text, 16, color, selected))
        if (!detail.isEmpty()) words.addView(a.text(detail, 13, a.muted, false))
        row.addView(words, LinearLayout.LayoutParams(0, -2, 1f))
        if (selected) row.addView(a.text("Selected", 12, a.accent, true))
        row.setOnClickListener(View.OnClickListener { v: View? ->
            dialog.dismiss()
            if (action != null) action.run()
        })
        body.addView(row)
        return this
    }

    fun item(text: String?, action: Runnable?): DashboardSheet {
        return item(text, "", false, false, action)
    }

    fun open() {
        dialog.show()
        dialog.getWindow()!!.setLayout(-1, -2)
    }
}
