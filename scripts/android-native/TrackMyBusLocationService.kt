package com.trackmybus.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * TrackMyBus Native Android Foreground Location Service
 * --------------------------------------------------------------------------
 * Keeps live GPS tracking active even when:
 *  - App is minimized / in background
 *  - Phone screen is locked
 *  - Phone restarts or app updates (resumed via TrackMyBusBootReceiver)
 *  - Network temporarily drops (buffers fixes in SharedPreferences & flushes
 *    immediately via ConnectivityManager.NetworkCallback on reconnect)
 *
 * Strictly uses configured HTTPS backend URL and session Bearer token passed
 * by the authenticated Driver session (never hardcoded secrets).
 */
class TrackMyBusLocationService : Service(), LocationListener {

    companion object {
        const val PREFS_NAME = "trackmybus_fg_gps"
        const val KEY_ACTIVE = "tracking_active"
        const val KEY_API_BASE = "api_base_url"
        const val KEY_SCHOOL_ID = "school_id"
        const val KEY_BUS_ID = "bus_id"
        const val KEY_TRIP_ID = "trip_id"
        const val KEY_ROUTE_ID = "route_id"
        const val KEY_AUTH_TOKEN = "auth_token"
        const val KEY_QUEUE = "offline_fix_queue"
        const val KEY_LAST_ERROR = "last_sync_error"
        const val KEY_LAST_SYNC_AT = "last_sync_at"
        const val CHANNEL_ID = "trackmybus_live_gps"
        const val NOTIFICATION_ID = 4102
        const val MAX_BUFFERED_FIXES = 250
    }

    private var locationManager: LocationManager? = null
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val flushing = AtomicBoolean(false)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        connectivityManager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TrackMyBus::LiveGpsLock").apply {
            setReferenceCounted(false)
        }
        registerNetworkRecoveryCallback()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (intent?.action == "STOP") {
            prefs.edit()
                .putBoolean(KEY_ACTIVE, false)
                .remove(KEY_AUTH_TOKEN)
                .remove(KEY_TRIP_ID)
                .remove(KEY_BUS_ID)
                .remove(KEY_ROUTE_ID)
                .remove(KEY_LAST_ERROR)
                .apply()
            stopTrackingUpdates()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        val apiBase = (intent?.getStringExtra(KEY_API_BASE) ?: prefs.getString(KEY_API_BASE, "") ?: "").trimEnd('/')
        if (!apiBase.startsWith("https://")) {
            prefs.edit().putString(KEY_LAST_ERROR, "https_api_base_required").apply()
            stopSelf()
            return START_NOT_STICKY
        }

        intent?.let {
            val editor = prefs.edit()
                .putBoolean(KEY_ACTIVE, true)
                .putString(KEY_API_BASE, apiBase)
                .putString(KEY_SCHOOL_ID, it.getStringExtra(KEY_SCHOOL_ID) ?: prefs.getString(KEY_SCHOOL_ID, ""))
                .putString(KEY_BUS_ID, it.getStringExtra(KEY_BUS_ID) ?: prefs.getString(KEY_BUS_ID, ""))
                .putString(KEY_TRIP_ID, it.getStringExtra(KEY_TRIP_ID) ?: prefs.getString(KEY_TRIP_ID, ""))
                .putString(KEY_ROUTE_ID, it.getStringExtra(KEY_ROUTE_ID) ?: prefs.getString(KEY_ROUTE_ID, ""))
                .remove(KEY_LAST_ERROR)
            val incomingToken = it.getStringExtra(KEY_AUTH_TOKEN)
            if (!incomingToken.isNullOrBlank()) {
                editor.putString(KEY_AUTH_TOKEN, incomingToken)
            }
            editor.apply()
        }

        // Only continue if driver had active tracking state (handles START_STICKY null intent)
        if (!prefs.getBoolean(KEY_ACTIVE, false)) {
            stopSelf()
            return START_NOT_STICKY
        }

        val busLabel = prefs.getString(KEY_BUS_ID, "") ?: ""
        val notification = buildForegroundNotification(
            if (busLabel.isNotBlank()) "Live GPS active for $busLabel (background enabled)"
            else "Live school bus GPS tracking active"
        )
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            prefs.edit().putString(KEY_LAST_ERROR, "foreground_start_blocked").apply()
            stopSelf()
            return START_NOT_STICKY
        }

        try {
            if (wakeLock?.isHeld == false) {
                // Bounded wake lock renewed while active (prevents infinite battery drain if crashed)
                wakeLock?.acquire(15 * 60 * 1000L)
            }
            if (locationManager?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true) {
                locationManager?.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER,
                    5000L,
                    5f,
                    this,
                    Looper.getMainLooper()
                )
            }
            if (locationManager?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true) {
                locationManager?.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER,
                    10000L,
                    15f,
                    this,
                    Looper.getMainLooper()
                )
            }
        } catch (_: SecurityException) {
            prefs.edit().putString(KEY_LAST_ERROR, "location_permission_denied").apply()
            stopSelf()
            return START_NOT_STICKY
        }

        // Flush any buffered fixes from before restart/reconnect immediately
        ioExecutor.execute { flushQueue() }

        return START_STICKY
    }

    override fun onLocationChanged(location: Location) {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ACTIVE, false)) return

        // Validate real coordinate bounds and reject wildly stale cached fixes (> 5 minutes old)
        if (location.latitude.isNaN() || location.longitude.isNaN() ||
            location.latitude < -90.0 || location.latitude > 90.0 ||
            location.longitude < -180.0 || location.longitude > 180.0) {
            return
        }
        val ageMs = System.currentTimeMillis() - location.time
        if (location.time > 0L && ageMs > 5 * 60 * 1000L) {
            return
        }

        // Renew partial wake lock while receiving fixes
        try {
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(15 * 60 * 1000L)
            }
        } catch (_: Exception) { }

        val recordedAt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            java.time.Instant.ofEpochMilli(location.time).toString()
        } else {
            val sdf = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
            sdf.timeZone = java.util.TimeZone.getTimeZone("UTC")
            sdf.format(java.util.Date(location.time))
        }

        val payload = JSONObject().apply {
            put("schoolId", prefs.getString(KEY_SCHOOL_ID, ""))
            put("busId", prefs.getString(KEY_BUS_ID, ""))
            put("tripId", prefs.getString(KEY_TRIP_ID, ""))
            val routeId = prefs.getString(KEY_ROUTE_ID, "")
            if (!routeId.isNullOrBlank()) put("routeId", routeId)
            put("lat", location.latitude)
            put("lng", location.longitude)
            put("accuracyMeters", if (location.hasAccuracy()) location.accuracy.toDouble() else JSONObject.NULL)
            put("speedKmh", if (location.hasSpeed()) Math.round(location.speed * 3.6 * 10.0) / 10.0 else 0.0)
            put("heading", if (location.hasBearing()) location.bearing.toDouble() else 0.0)
            put("status", "in_progress")
            put("gpsSource", "device_gps")
            put("driverState", "background")
            put("deviceLabel", "Android Native ForegroundService")
            put("recordedAt", recordedAt)
        }

        enqueueFix(payload)
        ioExecutor.execute { flushQueue() }
    }

    override fun onProviderDisabled(provider: String) {
        if (provider == LocationManager.GPS_PROVIDER) {
            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putString(KEY_LAST_ERROR, "gps_provider_disabled").apply()
        }
    }

    override fun onProviderEnabled(provider: String) {
        if (provider == LocationManager.GPS_PROVIDER) {
            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().remove(KEY_LAST_ERROR).apply()
            ioExecutor.execute { flushQueue() }
        }
    }

    private fun registerNetworkRecoveryCallback() {
        try {
            val req = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    ioExecutor.execute { flushQueue() }
                }
            }
            networkCallback = cb
            connectivityManager?.registerNetworkCallback(req, cb)
        } catch (_: Exception) { }
    }

    private fun unregisterNetworkRecoveryCallback() {
        try {
            networkCallback?.let { connectivityManager?.unregisterNetworkCallback(it) }
        } catch (_: Exception) { }
        networkCallback = null
    }

    private fun enqueueFix(fix: JSONObject) {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_QUEUE, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
        arr.put(fix)
        val trimmed = JSONArray()
        val start = maxOf(0, arr.length() - MAX_BUFFERED_FIXES)
        for (i in start until arr.length()) trimmed.put(arr.get(i))
        prefs.edit().putString(KEY_QUEUE, trimmed.toString()).apply()
    }

    private fun flushQueue() {
        if (!flushing.compareAndSet(false, true)) return
        try {
            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val apiBase = prefs.getString(KEY_API_BASE, "")?.trimEnd('/') ?: return
            if (!apiBase.startsWith("https://")) return
            val token = prefs.getString(KEY_AUTH_TOKEN, null)
            if (token.isNullOrBlank()) {
                prefs.edit().putString(KEY_LAST_ERROR, "auth_token_missing_relogin_required").apply()
                return
            }

            val raw = prefs.getString(KEY_QUEUE, "[]") ?: "[]"
            val arr = try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
            if (arr.length() == 0) return

            val remaining = JSONArray()
            var hitTransientError = false
            for (i in 0 until arr.length()) {
                val item = arr.getJSONObject(i)
                if (hitTransientError) {
                    remaining.put(item)
                    continue
                }
                val code = postJson("$apiBase/api/gps/update", item.toString(), token)
                when {
                    code in 200..299 -> {
                        val nowStr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            java.time.Instant.now().toString()
                        } else {
                            System.currentTimeMillis().toString()
                        }
                        prefs.edit()
                            .putString(KEY_LAST_SYNC_AT, nowStr)
                            .remove(KEY_LAST_ERROR)
                            .apply()
                    }
                    code == 401 || code == 403 -> {
                        // Session revoked/expired — stop retrying with invalid token and keep fixes safely buffered
                        prefs.edit().putString(KEY_LAST_ERROR, "session_expired_http_$code").apply()
                        hitTransientError = true
                        remaining.put(item)
                    }
                    code in 400..499 -> {
                        // Drop permanently malformed payload so it never blocks subsequent live fixes
                        prefs.edit().putString(KEY_LAST_ERROR, "rejected_payload_http_$code").apply()
                    }
                    else -> {
                        // Network drop / timeout / 5xx — keep buffered for immediate retry on network recovery
                        hitTransientError = true
                        remaining.put(item)
                        prefs.edit().putString(KEY_LAST_ERROR, if (code == -1) "network_offline" else "server_http_$code").apply()
                    }
                }
            }
            prefs.edit().putString(KEY_QUEUE, remaining.toString()).apply()
        } finally {
            flushing.set(false)
        }
    }

    private fun postJson(endpoint: String, body: String, token: String): Int {
        return try {
            val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 8000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("X-Requested-With", "TrackMyBus")
                setRequestProperty("Authorization", "Bearer $token")
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
            val code = conn.responseCode
            conn.disconnect()
            code
        } catch (_: Exception) {
            -1
        }
    }

    private fun stopTrackingUpdates() {
        try {
            locationManager?.removeUpdates(this)
        } catch (_: Exception) { }
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) { }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "TrackMyBus Live Trip GPS",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Persistent notification while sharing live school bus location."
                setShowBadge(false)
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(text: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("TrackMyBus Live GPS Active")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    override fun onDestroy() {
        unregisterNetworkRecoveryCallback()
        stopTrackingUpdates()
        ioExecutor.shutdownNow()
        super.onDestroy()
    }
}
