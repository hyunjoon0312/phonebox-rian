package net.oxog.phonebox.deskpanel

import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.text.Spanned
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.widget.TextView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlertDialog

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "ko-rKR")
class MainActivityPairingTest {
    @Test
    fun onlyTheCheckCodeIsEmphasizedAndTheDialogCanBeCancelled() {
        // A computer name can contain the same digits. It should never receive the code's style.
        val fingerprint = "13ad2cfe" + "a".repeat(56)
        val link = "phonebox://pair?v=1&pc=13AD%C2%A02CFE&h=192.168.1.20&port=4001&fp=" + fingerprint + "&c=" + "q".repeat(20)
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link))
        val controller = Robolectric.buildActivity(MainActivity::class.java, intent).create()
        try {
            val dialog = ShadowAlertDialog.getLatestAlertDialog()
            val message = dialog.findViewById<TextView>(android.R.id.message).text as Spanned
            val code = "13AD\u00a02CFE"
            assertEquals(controller.get().getString(R.string.pair_message, code, "192.168.1.20", 4001, code), message.toString())
            val start = message.lastIndexOf(code)
            val spans = listOf(
                message.getSpans(0, message.length, RelativeSizeSpan::class.java).single(),
                message.getSpans(0, message.length, StyleSpan::class.java).single(),
                message.getSpans(0, message.length, TypefaceSpan::class.java).single()
            )
            for (span in spans) {
                assertEquals(start, message.getSpanStart(span))
                assertEquals(start + code.length, message.getSpanEnd(span))
            }
            val target = (48 * dialog.context.resources.displayMetrics.density).toInt()
            for (which in listOf(AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE)) {
                val button = dialog.getButton(which)
                assertTrue(button.minimumHeight >= target && button.minimumWidth >= target)
            }
            assertNull(controller.get().intent.data)
            dialog.cancel()
            assertFalse(dialog.isShowing)
        } finally {
            controller.destroy()
        }
    }
}
