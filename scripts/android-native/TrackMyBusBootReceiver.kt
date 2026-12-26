package com.trackmybus.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

/**
 * Resumes TrackMyBus live GPS foreground service after device reboot or app update
 * if the driver had an active trip running before shutdown.
 * Guards Android 12-15 ForegroundServiceStartNotAllowedException cleanly.
 */
class TrackMyBusBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED &&
            action != "android.intent.action.QUICKBOOT_POWERON"
        ) {
            return
        }
        val prefs = context.getSharedPreferences(TrackMyBusLocationService.PREFS_NAME, Context.MODE_PRIVATE)
        val wasActive = prefs.getBoolean(TrackMyBusLocationService.KEY_ACTIVE, false)
        val apiBase = prefs.getString(TrackMyBusLocationService.KEY_API_BASE, "") ?: ""
        if (!wasActive || !apiBase.startsWith("https://")) return

        val svcIntent = Intent(context, TrackMyBusLocationService::class.java)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(svcIntent)
            } else {
                context.startService(svcIntent)
            }
        } catch (_: Exception) {
            // Android 12-15 may defer background FGS start until location permission/activity resume
            prefs.edit().putString(TrackMyBusLocationService.KEY_LAST_ERROR, "boot_resume_deferred").apply()
        }
    }
}
