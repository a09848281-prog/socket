package jp.geopilot

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Handler
import android.os.Looper
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private val mainHandler = Handler(Looper.getMainLooper())
    private var realFixListener: LocationListener? = null
    private var realFixTimeout: Runnable? = null
    private var bestRealFix: Location? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(18, 28, 43)
        window.navigationBarColor = android.graphics.Color.rgb(18, 28, 43)
        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            settings.allowContentAccess = true
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    if (hasLocationPermission()) {
                        webView.postDelayed({
                            if (!MockLocationService.isRunning) {
                                webView.evaluateJavascript("if (typeof requestRealLocation === 'function') requestRealLocation('display');", null)
                            }
                        }, 700L)
                    }
                }
            }
            addJavascriptInterface(NativeBridge(), "AndroidBridge")
        }
        setContentView(webView)
        webView.loadUrl("file:///android_asset/index.html")
        requestNeededPermissions()
    }

    private fun hasLocationPermission(): Boolean =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun requestNeededPermissions() {
        val needed = mutableListOf<String>()
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed += Manifest.permission.ACCESS_FINE_LOCATION
        }
        if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed += Manifest.permission.ACCESS_COARSE_LOCATION
        }
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed += Manifest.permission.POST_NOTIFICATIONS
        }
        if (needed.isNotEmpty()) requestPermissions(needed.toTypedArray(), REQUEST_PERMISSIONS)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_PERMISSIONS &&
            grantResults.isNotEmpty() &&
            grantResults.any { it != PackageManager.PERMISSION_GRANTED }) {
            Toast.makeText(this, "位置情報と通知の権限を確認してください。", Toast.LENGTH_LONG).show()
        }
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun requestRealLocation(action: String): String {
            if (MockLocationService.isRunning) {
                return "仮位置情報の提供中です。先にリセットしてから実位置を取得してください。"
            }
            if (!hasLocationPermission()) {
                runOnUiThread { requestNeededPermissions() }
                return "位置情報の権限が必要です。"
            }
            runOnUiThread { beginRealLocationRequest() }
            return if (action == "move") "本当の現在地を取得して移動を準備しています…" else "本当の現在地を取得しています…"
        }

        @JavascriptInterface
        fun startMockRoute(
            routeJson: String,
            speedMps: Double,
            repeat: Boolean,
            accuracyMeters: Float,
            altitudeMeters: Double
        ): String {
            return try {
                val route = JSONArray(routeJson)
                if (route.length() !in 1..2500) return "ルートは1〜2500地点にしてください。"
                for (i in 0 until route.length()) {
                    val point = route.getJSONObject(i)
                    val lat = point.getDouble("lat")
                    val lon = point.getDouble("lon")
                    if (!lat.isFinite() || !lon.isFinite() ||
                        lat !in -90.0..90.0 || lon !in -180.0..180.0) {
                        return "座標が正しくありません。"
                    }
                }
                val hasPermission =
                    checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                if (!hasPermission) {
                    runOnUiThread { requestNeededPermissions() }
                    return "位置情報権限を許可してから再度開始してください。"
                }
                val intent = Intent(this@MainActivity, MockLocationService::class.java).apply {
                    action = MockLocationService.ACTION_START
                    putExtra(MockLocationService.EXTRA_ROUTE, routeJson)
                    putExtra(MockLocationService.EXTRA_SPEED, speedMps.coerceIn(0.0, 80.0))
                    putExtra(MockLocationService.EXTRA_REPEAT, repeat)
                    putExtra(MockLocationService.EXTRA_ACCURACY, accuracyMeters.coerceIn(1f, 1000f))
                    putExtra(MockLocationService.EXTRA_ALTITUDE, altitudeMeters.coerceIn(-1000.0, 10000.0))
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent) else startService(intent)
                "位置シミュレーションの開始要求を送信しました。"
            } catch (error: Exception) {
                "開始できません: " + (error.message ?: error.javaClass.simpleName)
            }
        }

        @JavascriptInterface
        fun stopMock(): String {
            return try {
                stopService(Intent(this@MainActivity, MockLocationService::class.java))
                "停止要求を送信しました。"
            } catch (error: Exception) {
                "停止できません: " + (error.message ?: error.javaClass.simpleName)
            }
        }

        @JavascriptInterface
        fun pauseMock(): String {
            return try {
                startService(Intent(this@MainActivity, MockLocationService::class.java).setAction(MockLocationService.ACTION_PAUSE))
                "一時停止しました。"
            } catch (error: Exception) {
                "一時停止できません: " + (error.message ?: error.javaClass.simpleName)
            }
        }

        @JavascriptInterface
        fun resumeMock(): String {
            return try {
                startService(Intent(this@MainActivity, MockLocationService::class.java).setAction(MockLocationService.ACTION_RESUME))
                "移動を再開しました。"
            } catch (error: Exception) {
                "再開できません: " + (error.message ?: error.javaClass.simpleName)
            }
        }

        @JavascriptInterface
        fun openDeveloperSettings(): String {
            return try {
                startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS))
                "開発者向けオプションを開きました。"
            } catch (error: Exception) {
                "設定を開けませんでした。"
            }
        }

        @JavascriptInterface
        fun openAppSettings(): String {
            return try {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + packageName)))
                "アプリ設定を開きました。"
            } catch (error: Exception) {
                "アプリ設定を開けませんでした。"
            }
        }

        @JavascriptInterface
        fun keepScreenOn(enabled: Boolean) {
            runOnUiThread {
                if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    private fun clearRealLocationRequest() {
        realFixTimeout?.let { mainHandler.removeCallbacks(it) }
        realFixTimeout = null
        realFixListener?.let { listener ->
            try { (getSystemService(LOCATION_SERVICE) as LocationManager).removeUpdates(listener) } catch (_: Exception) {}
        }
        realFixListener = null
    }

    private fun beginRealLocationRequest() {
        clearRealLocationRequest()
        if (MockLocationService.isRunning) {
            finishRealLocationRequest(null, "仮位置情報を停止してから実位置を取得してください。")
            return
        }
        if (!hasLocationPermission()) {
            finishRealLocationRequest(null, "位置情報の権限を許可してください。")
            return
        }

        val manager = getSystemService(LOCATION_SERVICE) as LocationManager
        val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
            .filter { provider -> try { manager.isProviderEnabled(provider) } catch (_: Exception) { false } }
        if (providers.isEmpty()) {
            finishRealLocationRequest(null, "端末の位置情報をONにしてください。")
            return
        }

        bestRealFix = null
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                if (location.isFromMockProvider) return
                val ageMs = System.currentTimeMillis() - location.time
                if (ageMs < 0L || ageMs > 120000L) return
                val previous = bestRealFix
                val isBetter = previous == null ||
                    (location.provider == LocationManager.GPS_PROVIDER && previous.provider != LocationManager.GPS_PROVIDER) ||
                    (location.provider == previous.provider && location.accuracy < previous.accuracy)
                if (isBetter) bestRealFix = Location(location)
                if (location.provider == LocationManager.GPS_PROVIDER || location.accuracy <= 35f) {
                    finishRealLocationRequest(bestRealFix, null)
                }
            }
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
            @Suppress("DEPRECATION")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        }
        realFixListener = listener

        var registered = false
        for (provider in providers) {
            try {
                manager.requestLocationUpdates(provider, 1000L, 0f, listener, Looper.getMainLooper())
                registered = true
            } catch (_: SecurityException) {
            } catch (_: IllegalArgumentException) {
            }
        }
        if (!registered) {
            finishRealLocationRequest(null, "現在地プロバイダーを利用できません。位置情報設定を確認してください。")
            return
        }
        realFixTimeout = Runnable {
            val best = bestRealFix
            if (best != null) finishRealLocationRequest(best, null)
            else finishRealLocationRequest(null, "現在地を取得できませんでした。屋外などGPSを受信できる場所で再試行してください。")
        }.also { mainHandler.postDelayed(it, 18000L) }
    }

    private fun finishRealLocationRequest(location: Location?, error: String?) {
        clearRealLocationRequest()

        val payload = if (location != null) {
            JSONObject()
                .put("ok", true)
                .put("lat", location.latitude)
                .put("lon", location.longitude)
                .put("accuracy", location.accuracy.toDouble())
                .put("time", location.time)
                .put("provider", location.provider ?: "unknown")
                .toString()
        } else {
            JSONObject()
                .put("ok", false)
                .put("message", error ?: "現在地を取得できませんでした。")
                .toString()
        }
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript("if (window.onRealLocationResult) window.onRealLocationResult($payload);", null)
            }
        }
    }

    override fun onDestroy() {
        finishRealLocationRequest(null, "画面を閉じました。")
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("AndroidBridge")
            webView.destroy()
        }
        super.onDestroy()
    }

    companion object { private const val REQUEST_PERMISSIONS = 410 }
}
