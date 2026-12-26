package com.trackmybus.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Capacitor Plugin Bridge for TrackMyBus Native Foreground Location Service
 * Passes the authenticated driver session Bearer token cleanly (never hardcoded),
 * exposes live sync diagnostics, and opens Android battery optimization exemption.
 */
@CapacitorPlugin(name = "TrackMyBusLocation")
class TrackMyBusLocationPlugin : Plugin() {

    @PluginMethod
    fun startForegroundTracking(call: PluginCall) {
        val apiBase = (call.getString("apiBaseUrl", "") ?: "").trimEnd('/')
        if (!apiBase.startsWith("https://")) {
            call.reject("HTTPS apiBaseUrl is required for native background tracking.")
            return
        }
        val authToken = call.getString("authToken", "") ?: ""
        if (authToken.isBlank()) {
            call.reject("Authenticated session token is required to start background GPS tracking.")
            return
        }
        val intent = Intent(context, TrackMyBusLocationService::class.java).apply {
            putExtra(TrackMyBusLocationService.KEY_API_BASE, apiBase)
            putExtra(TrackMyBusLocationService.KEY_SCHOOL_ID, call.getString("schoolId", ""))
            putExtra(TrackMyBusLocationService.KEY_BUS_ID, call.getString("busId", ""))
            putExtra(TrackMyBusLocationService.KEY_TRIP_ID, call.getString("tripId", ""))
            putExtra(TrackMyBusLocationService.KEY_ROUTE_ID, call.getString("routeId", ""))
            putExtra(TrackMyBusLocationService.KEY_AUTH_TOKEN, authToken)
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
            call.resolve(JSObject().put("started", true))
        } catch (ex: Exception) {
            call.reject("Failed to start Android foreground GPS service: ${ex.message}")
        }
    }

    @PluginMethod
    fun refreshAuthToken(call: PluginCall) {
        val authToken = call.getString("authToken", "") ?: ""
        val prefs = context.getSharedPreferences(TrackMyBusLocationService.PREFS_NAME, Context.MODE_PRIVATE)
        if (authToken.isBlank()) {
            prefs.edit().remove(TrackMyBusLocationService.KEY_AUTH_TOKEN).apply()
        } else {
            prefs.edit().putString(TrackMyBusLocationService.KEY_AUTH_TOKEN, authToken).apply()
        }
        call.resolve(JSObject().put("updated", true))
    }

    @PluginMethod
    fun stopForegroundTracking(call: PluginCall) {
        val intent = Intent(context, TrackMyBusLocationService::class.java).apply {
            action = "STOP"
        }
        try {
            context.startService(intent)
        } catch (_: Exception) {
            val prefs = context.getSharedPreferences(TrackMyBusLocationService.PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putBoolean(TrackMyBusLocationService.KEY_ACTIVE, false).remove(TrackMyBusLocationService.KEY_AUTH_TOKEN).apply()
        }
        call.resolve(JSObject().put("stopped", true))
    }

    @PluginMethod
    fun getServiceStatus(call: PluginCall) {
        val prefs = context.getSharedPreferences(TrackMyBusLocationService.PREFS_NAME, Context.MODE_PRIVATE)
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val ignoringBattery = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pm.isIgnoringBatteryOptimizations(context.packageName)
        } else true
        val res = JSObject()
            .put("active", prefs.getBoolean(TrackMyBusLocationService.KEY_ACTIVE, false))
            .put("ignoringBatteryOptimizations", ignoringBattery)
            .put("queuedFixesJson", prefs.getString(TrackMyBusLocationService.KEY_QUEUE, "[]"))
            .put("lastSyncAt", prefs.getString(TrackMyBusLocationService.KEY_LAST_SYNC_AT, ""))
            .put("lastError", prefs.getString(TrackMyBusLocationService.KEY_LAST_ERROR, ""))
        call.resolve(res)
    }

    @PluginMethod
    fun requestIgnoreBatteryOptimization(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isIgnoringBatteryOptimizations(context.packageName)) {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:${context.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
            }
        }
        call.resolve(JSObject().put("requested", true))
    }
}
