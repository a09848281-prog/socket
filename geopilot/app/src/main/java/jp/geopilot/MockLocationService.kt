package jp.geopilot

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Criteria
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import org.json.JSONArray
import kotlin.math.*

class MockLocationService : Service() {
    private data class Point(val lat: Double, val lon: Double)
    private data class Segment(val start: Point, val end: Point, val length: Double, val bearing: Double)
    private lateinit var locationManager: LocationManager
    private val handler = Handler(Looper.getMainLooper())
    private var points: List<Point> = emptyList()
    private var segments: List<Segment> = emptyList()
    private var totalLength = 0.0
    private var speedMps = 0.0
    private var repeatRoute = false
    private var accuracyMeters = 5f
    private var altitudeMeters = 0.0
    private var startElapsedMs = 0L
    private var providerReady = false
    private var networkProviderReady = false
    private var finished = false
    private var paused = false
    private var pausedDistanceMeters = 0.0

    private val tick = object : Runnable {
        override fun run() {
            if (!providerReady || points.isEmpty() || paused || finished) return
            try {
                val elapsed = (SystemClock.elapsedRealtime() - startElapsedMs) / 1000.0
                val distance = when {
                    totalLength <= 0.01 -> 0.0
                    repeatRoute -> (elapsed * speedMps) % totalLength
                    else -> (elapsed * speedMps).coerceAtMost(totalLength)
                }
                val result = pointAtDistance(distance)
                publishLocation(result.first, result.second)
                if (!repeatRoute && totalLength > 0.01 && distance >= totalLength && !finished) {
                    finished = true
                    updateNotification("終点に到着しました。位置を保持しています。")
                    return
                }
                handler.postDelayed(this, 1000L)
            } catch (error: Exception) {
                updateNotification("位置更新エラー: " + (error.message ?: "不明"))
                handler.postDelayed(this, 3000L)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        locationManager = getSystemService(LOCATION_SERVICE) as LocationManager
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PAUSE -> {
                if (isRunning && !paused && !finished) {
                    pausedDistanceMeters = ((SystemClock.elapsedRealtime() - startElapsedMs) / 1000.0 * speedMps).coerceIn(0.0, totalLength)
                    paused = true
                    handler.removeCallbacks(tick)
                    updateNotification("一時停止中")
                }
            }
            ACTION_RESUME -> {
                if (isRunning && paused && !finished) {
                    startElapsedMs = SystemClock.elapsedRealtime() - (pausedDistanceMeters / speedMps * 1000.0).toLong()
                    paused = false
                    tick.run()
                    updateNotification("仮の位置情報を提供中")
                }
            }
            ACTION_START -> {
            try {
                startAsForeground()
                parseRoute(
                    intent.getStringExtra(EXTRA_ROUTE) ?: "[]",
                    intent.getDoubleExtra(EXTRA_SPEED, 0.0),
                    intent.getBooleanExtra(EXTRA_REPEAT, false),
                    intent.getFloatExtra(EXTRA_ACCURACY, 5f),
                    intent.getDoubleExtra(EXTRA_ALTITUDE, 0.0)
                )
                ensureMockProvider()
                isRunning = true
                startElapsedMs = SystemClock.elapsedRealtime()
                finished = false
                handler.removeCallbacks(tick)
                tick.run()
                updateNotification("仮の位置情報を提供中")
            } catch (error: SecurityException) {
                isRunning = false
                stopSimulation()
                updateNotification("権限エラー。開発者向けオプションでGeoPilotを選択してください。")
            } catch (error: Exception) {
                isRunning = false
                stopSimulation()
                updateNotification("開始エラー: " + (error.message ?: error.javaClass.simpleName))
            }
            }
        }
        return START_STICKY
    }

    private fun startAsForeground() {
        val notification = buildNotification("準備中")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun parseRoute(json: String, speed: Double, repeat: Boolean, accuracy: Float, altitude: Double) {
        val array = JSONArray(json)
        require(array.length() in 2..2500) { "地点数は2〜2500地点にしてください。" }
        val newPoints = ArrayList<Point>(array.length())
        for (index in 0 until array.length()) {
            val item = array.getJSONObject(index)
            val lat = item.getDouble("lat")
            val lon = item.getDouble("lon")
            require(lat.isFinite() && lon.isFinite() &&
                lat in -90.0..90.0 && lon in -180.0..180.0) { "座標が不正です。" }
            newPoints += Point(lat, lon)
        }
        points = newPoints
        require(speed.isFinite() && speed > 0.0) { "移動速度は0より大きい値にしてください。" }
        speedMps = speed.coerceIn(0.5, 30.0)
        repeatRoute = repeat
        accuracyMeters = accuracy.coerceIn(1f, 1000f)
        altitudeMeters = altitude.coerceIn(-1000.0, 10000.0)
        segments = points.zipWithNext().map { pair ->
            Segment(pair.first, pair.second, distanceMeters(pair.first, pair.second), bearing(pair.first, pair.second))
        }
        totalLength = segments.sumOf { it.length }
        require(totalLength.isFinite() && totalLength >= 2.0) { "経路が短すぎます。" }
        paused = false
        pausedDistanceMeters = 0.0
    }

    @Suppress("DEPRECATION")
    private fun ensureMockProvider() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && !locationManager.isLocationEnabled) {
            throw IllegalStateException("端末の位置情報をONにしてください。")
        }
        // GPSとNETWORKの両方へ仮位置を配信し、位置情報経路の違いによる未反映を減らす。
        try { locationManager.removeTestProvider(LocationManager.GPS_PROVIDER) } catch (_: Exception) { }
        try { locationManager.removeTestProvider(LocationManager.NETWORK_PROVIDER) } catch (_: Exception) { }

        locationManager.addTestProvider(
            LocationManager.GPS_PROVIDER,
            false, true, false, false, true, true, true,
            Criteria.POWER_HIGH, Criteria.ACCURACY_FINE
        )
        locationManager.setTestProviderEnabled(LocationManager.GPS_PROVIDER, true)
        networkProviderReady = false
        try {
            locationManager.addTestProvider(
                LocationManager.NETWORK_PROVIDER,
                true, false, true, false, true, true, false,
                Criteria.POWER_LOW, Criteria.ACCURACY_COARSE
            )
            locationManager.setTestProviderEnabled(LocationManager.NETWORK_PROVIDER, true)
            networkProviderReady = true
        } catch (_: Exception) {
            // NETWORK_PROVIDERが利用できない端末でもGPS単独で継続する。
            try { locationManager.removeTestProvider(LocationManager.NETWORK_PROVIDER) } catch (_: Exception) { }
        }
        providerReady = true
    }

    private fun pointAtDistance(distance: Double): Pair<Point, Float> {
        if (segments.isEmpty() || totalLength <= 0.01) return points.first() to 0f
        var remaining = distance.coerceIn(0.0, totalLength)
        for (segment in segments) {
            if (remaining <= segment.length || segment === segments.last()) {
                val fraction = if (segment.length <= 0.001) 1.0 else (remaining / segment.length).coerceIn(0.0, 1.0)
                return interpolate(segment.start, segment.end, fraction) to segment.bearing.toFloat()
            }
            remaining -= segment.length
        }
        return points.last() to 0f
    }

    @Suppress("DEPRECATION")
    private fun publishLocation(point: Point, bearingDegrees: Float) {
        val now = System.currentTimeMillis()
        val elapsedNanos = SystemClock.elapsedRealtimeNanos()
        val gpsLocation = Location(LocationManager.GPS_PROVIDER).apply {
            latitude = point.lat
            longitude = point.lon
            altitude = altitudeMeters
            accuracy = accuracyMeters
            speed = speedMps.toFloat()
            bearing = if (speedMps > 0.01) bearingDegrees else 0f
            time = now
            elapsedRealtimeNanos = elapsedNanos
        }
        val networkLocation = Location(LocationManager.NETWORK_PROVIDER).apply {
            latitude = point.lat
            longitude = point.lon
            altitude = altitudeMeters
            accuracy = accuracyMeters
            speed = speedMps.toFloat()
            time = now
            elapsedRealtimeNanos = elapsedNanos
        }
        locationManager.setTestProviderLocation(LocationManager.GPS_PROVIDER, gpsLocation)
        if (networkProviderReady) {
            try { locationManager.setTestProviderLocation(LocationManager.NETWORK_PROVIDER, networkLocation) } catch (_: Exception) { networkProviderReady = false }
        }
    }

    @Suppress("DEPRECATION")
    private fun stopSimulation() {
        handler.removeCallbacks(tick)
        isRunning = false
        providerReady = false
        try { locationManager.setTestProviderEnabled(LocationManager.GPS_PROVIDER, false) } catch (_: Exception) { }
        if (networkProviderReady) {
            try { locationManager.setTestProviderEnabled(LocationManager.NETWORK_PROVIDER, false) } catch (_: Exception) { }
        }
        try { locationManager.removeTestProvider(LocationManager.GPS_PROVIDER) } catch (_: Exception) { }
        try { locationManager.removeTestProvider(LocationManager.NETWORK_PROVIDER) } catch (_: Exception) { }
        networkProviderReady = false
        points = emptyList()
        segments = emptyList()
        totalLength = 0.0
        finished = false
        paused = false
        pausedDistanceMeters = 0.0
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "GeoPilot位置シミュレーション", NotificationManager.IMPORTANCE_LOW).apply {
                description = "仮の位置情報を提供中の状態を表示します。"
                setShowBadge(false)
            }
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
        }
    }

    private fun buildNotification(message: String): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
        val pending = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), flags)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("GeoPilot")
                .setContentText(message)
                .setContentIntent(pending)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build()
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("GeoPilot")
                .setContentText(message)
                .setContentIntent(pending)
                .setOngoing(true)
                .build()
        }
    }

    private fun updateNotification(message: String) {
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager)
            .notify(NOTIFICATION_ID, buildNotification(message))
    }

    override fun onDestroy() {
        stopSimulation()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE)
        else @Suppress("DEPRECATION") stopForeground(true)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun distanceMeters(a: Point, b: Point): Double {
        val earth = 6371000.0
        val lat1 = Math.toRadians(a.lat)
        val lat2 = Math.toRadians(b.lat)
        val dLat = lat2 - lat1
        val dLon = Math.toRadians(b.lon - a.lon)
        val h = sin(dLat / 2).pow(2) + cos(lat1) * cos(lat2) * sin(dLon / 2).pow(2)
        return 2.0 * earth * asin(sqrt(h.coerceIn(0.0, 1.0)))
    }

    private fun bearing(a: Point, b: Point): Double {
        val lat1 = Math.toRadians(a.lat)
        val lat2 = Math.toRadians(b.lat)
        val dLon = Math.toRadians(b.lon - a.lon)
        val y = sin(dLon) * cos(lat2)
        val x = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(dLon)
        return (Math.toDegrees(atan2(y, x)) + 360.0) % 360.0
    }

    private fun interpolate(a: Point, b: Point, fraction: Double): Point =
        Point(a.lat + (b.lat - a.lat) * fraction, a.lon + (b.lon - a.lon) * fraction)

    companion object {
        @Volatile var isRunning: Boolean = false
            private set

        const val ACTION_START = "jp.geopilot.action.START"
        const val ACTION_PAUSE = "jp.geopilot.action.PAUSE"
        const val ACTION_RESUME = "jp.geopilot.action.RESUME"
        const val EXTRA_ROUTE = "route"
        const val EXTRA_SPEED = "speed"
        const val EXTRA_REPEAT = "repeat"
        const val EXTRA_ACCURACY = "accuracy"
        const val EXTRA_ALTITUDE = "altitude"
        private const val CHANNEL_ID = "geopilot_location"
        private const val NOTIFICATION_ID = 4101
    }
}
