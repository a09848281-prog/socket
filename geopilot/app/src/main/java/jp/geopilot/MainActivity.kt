package jp.geopilot

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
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

class MainActivity : Activity() {
    private lateinit var webView: WebView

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
            webViewClient = WebViewClient()
            addJavascriptInterface(NativeBridge(), "AndroidBridge")
        }
        setContentView(webView)
        webView.loadUrl("file:///android_asset/index.html")
        requestNeededPermissions()
    }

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

    override fun onDestroy() {
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("AndroidBridge")
            webView.destroy()
        }
        super.onDestroy()
    }

    companion object { private const val REQUEST_PERMISSIONS = 410 }
}
