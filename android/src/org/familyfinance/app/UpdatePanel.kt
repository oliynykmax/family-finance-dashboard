package org.familyfinance.app

import android.R
import android.app.Dialog
import android.content.res.ColorStateList
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.Window
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView

internal class UpdatePanel(private val a: MainActivity, version: String?, private val back: Runnable) : Dialog(
    a, if (a.dark) R.style.Theme_Material_Dialog_NoActionBar else R.style.Theme_Material_Light_Dialog_NoActionBar
) {
    private val message: TextView
    private val progress: ProgressBar
    private val actions: LinearLayout
    private var canGoBack = false

    init {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val w = getWindow()
        w!!.setBackgroundDrawableResource(R.color.transparent)
        w.setGravity(Gravity.BOTTOM)
        w.setDimAmount(.40f)
        w.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        setCanceledOnTouchOutside(false)

        val body = a.column()
        body.setPadding(a.dp(22f), a.dp(20f), a.dp(22f), a.dp(12f))
        body.setBackground(a.rounded(a.bg, 26))
        val eyebrow = a.text("App update", 12, a.accent, true)
        body.addView(eyebrow)
        a.space(body, 5)
        val title = a.text("Finance Dashboard " + version, 23, a.ink, true)
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true)
        body.addView(title)
        a.space(body, 10)
        message = a.text("", 15, a.muted, false)
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE)
        body.addView(message)
        a.space(body, 10)
        progress = ProgressBar(a, null, R.attr.progressBarStyleHorizontal)
        progress.setMax(100)
        progress.setProgressTintList(ColorStateList.valueOf(a.accent))
        progress.setIndeterminateTintList(ColorStateList.valueOf(a.accent))
        progress.setProgressBackgroundTintList(ColorStateList.valueOf(a.rule))
        progress.setContentDescription("Update progress")
        body.addView(progress, LinearLayout.LayoutParams(-1, a.dp(8f)))
        actions = a.column()
        a.space(body, 12)
        body.addView(actions, LinearLayout.LayoutParams(-1, -2))

        val scroll = ScrollView(a)
        scroll.addView(body)
        setContentView(scroll)
    }

    override fun onBackPressed() {
        if (canGoBack) back.run()
    }

    fun open() {
        show()
        getWindow()!!.setLayout(-1, -2)
    }

    fun content(
        caption: String,
        percent: Int?,
        primary: String?,
        primaryAction: Runnable?,
        secondary: String?,
        secondaryAction: Runnable?,
        fallback: String?,
        fallbackAction: Runnable?,
        cancelable: Boolean
    ) {
        progress(caption, percent)
        canGoBack = cancelable
        setCancelable(cancelable)
        actions.removeAllViews()
        if (primary != null) {
            val button = a.action(primary, primaryAction)
            button.setTextColor(a.bg)
            button.setTextSize(16f)
            button.setBackground(a.touch(a.ink, 26))
            actions.addView(button, LinearLayout.LayoutParams(-1, a.dp(52f)))
        }
        if (secondary != null) actions.addView(a.action(secondary, secondaryAction))
        if (fallback != null) actions.addView(a.action(fallback, fallbackAction))
    }

    fun progress(caption: String, percent: Int?) {
        if (!caption.contentEquals(message.getText())) message.setText(caption)
        progress.setVisibility(if (percent == null) View.GONE else View.VISIBLE)
        if (percent != null) {
            progress.setIndeterminate(percent < 0)
            if (percent >= 0) progress.setProgress(percent)
        }
    }
}
