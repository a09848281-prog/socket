package com.example.notificationbridge

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import org.json.JSONObject
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val REQUEST_POST_NOTIFICATIONS = 6102
    private val executor = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var secureStore: SecureStore
    private lateinit var statusView: TextView
    private lateinit var pairingView: TextView
    private lateinit var qrView: ImageView
    private lateinit var approveButton: Button
    private lateinit var createButton: Button
    private lateinit var connectionView: TextView
    private var pendingPairingId: String? = null
    private var pendingForegroundStart = false
    private var pollTask: Runnable? = null
    private var diagnosticTask: Runnable? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        secureStore = SecureStore(this)

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(28), dp(24), dp(28))
        }
        layout.addView(TextView(this).apply {
            text = "Notification Bridge"
            textSize = 24f
        })
        statusView = TextView(this).apply {
            textSize = 16f
            text = "初期化中"
            setPadding(0, dp(16), 0, dp(16))
        }
        layout.addView(statusView)

        val permissionButton = Button(this).apply {
            text = "通知へのアクセスを設定"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        }
        layout.addView(permissionButton)

        connectionView = TextView(this).apply {
            textSize = 14f
            setPadding(0, dp(8), 0, dp(8))
            text = "Ably: 未接続"
        }
        layout.addView(connectionView)

        val startRelayButton = Button(this).apply {
            text = "常駐接続を開始（フォアグラウンド）"
            setOnClickListener { startForegroundRelay() }
        }
        layout.addView(startRelayButton)

        val stopRelayButton = Button(this).apply {
            text = "常駐接続を停止"
            setOnClickListener { stopForegroundRelay() }
        }
        layout.addView(stopRelayButton)

        val testNotificationButton = Button(this).apply {
            text = "接続テスト通知を送信"
            setOnClickListener {
                if (!RelayForegroundService.isRunning) {
                    statusView.text = "先に「常駐接続を開始」を押してください。"
                } else {
                    BridgeRuntime.enqueueTestNotification(this@MainActivity)
                    statusView.text = "テスト通知をAbly送信キューへ登録しました。接続後にPWAへ届きます。"
                }
            }
        }
        layout.addView(testNotificationButton)

        createButton = Button(this).apply {
            text = "ペアリングを開始"
            setOnClickListener { createPairing() }
        }
        layout.addView(createButton)

        pairingView = TextView(this).apply {
            textSize = 14f
            setPadding(0, dp(12), 0, dp(12))
        }
        layout.addView(pairingView)

        qrView = ImageView(this).apply {
            visibility = View.GONE
            adjustViewBounds = true
            scaleType = ImageView.ScaleType.FIT_CENTER
            contentDescription = "iPadで読み取るペアリングQRコード"
        }
        layout.addView(qrView, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            dp(280)
        ))

        approveButton = Button(this).apply {
            text = "このWeb端末を承認する"
            visibility = View.GONE
            setOnClickListener { approvePairing() }
        }
        layout.addView(approveButton)

        setContentView(ScrollView(this).apply {
            isFillViewport = true
            addView(layout)
        })

        if (BuildConfig.GAS_API_URL.isBlank()) {
            statusView.text = "GAS_API_URLが未設定です。android/local.propertiesを設定してください。"
        } else {
            statusView.text = "GAS設定済み。通知へのアクセスを許可してからペアリングを開始してください。"
            restorePendingPairing()
            startPendingPolling()
        }
    }

    override fun onResume() {
        super.onResume()
        updatePermissionStatus()
        connectionView.text = "Ably: " + BridgeRuntime.diagnosticText() +
            if (RelayForegroundService.isRunning) "（常駐中）" else "（常駐停止中）"
        startDiagnosticRefresh()
    }

    override fun onPause() {
        diagnosticTask?.let(handler::removeCallbacks)
        diagnosticTask = null
        super.onPause()
    }

    private fun startDiagnosticRefresh() {
        diagnosticTask?.let(handler::removeCallbacks)
        val task = object : Runnable {
            override fun run() {
                if (!isFinishing && this@MainActivity::connectionView.isInitialized) {
                    connectionView.text = "Ably: " + BridgeRuntime.diagnosticText() +
                        if (RelayForegroundService.isRunning) "（常駐中）" else "（常駐停止中）"
                    handler.postDelayed(this, 2000)
                }
            }
        }
        diagnosticTask = task
        handler.post(task)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_POST_NOTIFICATIONS) {
            if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED && pendingForegroundStart) {
                pendingForegroundStart = false
                startForegroundRelay()
            } else {
                pendingForegroundStart = false
                // Android permits starting an FGS without POST_NOTIFICATIONS.
                // The service remains visible in Task Manager, but its drawer
                // notification may be hidden until permission is granted.
                startForegroundRelay(requestPermissionIfMissing = false)
                statusView.text = "通知表示は未許可ですが、常駐サービスは開始しました。サービスの状態はタスクマネージャーでも確認できます。"
            }
        }
    }

    override fun onDestroy() {
        pollTask?.let(handler::removeCallbacks)
        pollTask = null
        diagnosticTask?.let(handler::removeCallbacks)
        diagnosticTask = null
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()

    private fun hasNotificationAccess(): Boolean =
        Settings.Secure.getString(contentResolver, "enabled_notification_listeners")
            ?.split(':')
            ?.mapNotNull { component ->
                component.substringBefore('/').takeIf { it.isNotBlank() }
            }
            ?.any { it == packageName } == true

    private fun updatePermissionStatus() {
        if (!hasNotificationAccess()) {
            statusView.text = "通知へのアクセスが未許可です。上のボタンから許可してください。"
        }
    }

    private fun startForegroundRelay(requestPermissionIfMissing: Boolean = true) {
        if (secureStore.get("namespace").isNullOrBlank()) {
            statusView.text = "先にAndroidとiPadをペアリングしてください。"
            return
        }
        if (!hasNotificationAccess()) {
            statusView.text = "先に「通知へのアクセスを設定」からNotification Bridgeを許可してください。"
            return
        }
        if (requestPermissionIfMissing && Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            pendingForegroundStart = true
            requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                REQUEST_POST_NOTIFICATIONS
            )
            return
        }
        try {
            RelayForegroundService.start(this)
            statusView.text = "常駐接続を開始しました。通知欄に動作中の表示が出ます。"
            connectionView.text = "Ably: " + BridgeRuntime.diagnosticText() + "（常駐中）"
        } catch (error: Exception) {
            statusView.text = "常駐サービスの開始に失敗しました: " + (error.message ?: error.javaClass.simpleName)
        }
    }

    private fun stopForegroundRelay() {
        RelayForegroundService.stop(this)
        statusView.text = "常駐接続を停止しました。通知イベントはローカルキューに保存され、再開時に送信します。"
        connectionView.text = "Ably: 停止中"
    }

    private fun restorePendingPairing() {
        val pairingId = secureStore.get("pairingId") ?: return
        val code = secureStore.get("pairingCode") ?: return
        val approvalSecret = secureStore.get("approvalSecret") ?: return
        if (approvalSecret.isBlank()) return

        pendingPairingId = pairingId
        pairingView.text = "短いペアリングID: $pairingId\n8桁コード: $code\n\niPadのPWAでQRコードを読み取ってください。"
        showPairingQr(pairingId, code)
        createButton.isEnabled = false
        createButton.text = "ペアリング待機中"
        statusView.text = "前回のペアリング要求を復元しました。"
    }

    private fun createPairing() {
        if (BuildConfig.GAS_API_URL.isBlank()) {
            statusView.text = "GAS_API_URLが未設定です。"
            return
        }
        if (!hasNotificationAccess()) {
            statusView.text = "先に「通知へのアクセスを設定」からNotification Bridgeを許可してください。"
            return
        }
        if (!createButton.isEnabled) return
        createButton.isEnabled = false
        createButton.text = "ペアリング作成中"
        // 8 random bytes produce an 11-character URL-safe pairing ID.
        // Device IDs and credentials remain 256-bit random values.
        val deviceId = secureStore.get("androidDeviceId") ?: GasApi.randomToken()
        val credential = secureStore.get("androidCredential") ?: GasApi.randomToken()
        val pairingId = GasApi.randomToken(8)
        val code = String.format(Locale.US, "%08d", SecureRandom().nextInt(100_000_000))
        val approvalSecret = GasApi.randomToken()

        secureStore.put("androidDeviceId", deviceId)
        secureStore.put("androidCredential", credential)
        secureStore.put("pairingId", pairingId)
        secureStore.put("pairingCode", code)
        secureStore.put("approvalSecret", approvalSecret)
        pendingPairingId = pairingId
        approveButton.visibility = View.GONE
        pairingView.text = "短いペアリングID: $pairingId\n8桁コード: $code\n\niPadのPWAで「QRコードをカメラで読み取る」を押してください。カメラを使わない場合はIDとコードを手入力できます。"
        showPairingQr(pairingId, code)

        statusView.text = "ペアリング情報を発行しています。"
        executor.execute {
            try {
                GasApi.post(BuildConfig.GAS_API_URL, JSONObject()
                    .put("action", "pairing.create")
                    .put("pairingId", pairingId)
                    .put("androidDeviceId", deviceId)
                    .put("codeHash", GasApi.sha256(code))
                    .put("approvalSecretHash", GasApi.sha256(approvalSecret))
                    .put("androidCredentialHash", GasApi.sha256(credential)))
                runOnUiThread {
                    createButton.text = "ペアリング待機中"
                    statusView.text = "QRコードをiPadで読み取ってください。有効期限は10分です。"
                    startPendingPolling()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    statusView.text = "ペアリング開始失敗: ${error.message}。通信結果が不明なため、表示中のQRは消さずに状態を再確認します。"
                    createButton.isEnabled = true
                    createButton.text = "新しいペアリングを発行"
                    startPendingPolling()
                }
            }
        }
    }

    private fun showPairingQr(pairingId: String, code: String) {
        val payload = JSONObject()
            .put("type", "notification-bridge-pairing")
            .put("version", 1)
            .put("pairingId", pairingId)
            .put("code", code)
            .toString()

        try {
            val hints = hashMapOf<EncodeHintType, Any>(
                // QR readers require a clear quiet zone around all four edges.
                EncodeHintType.MARGIN to 4,
                EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M
            )
            val matrix = QRCodeWriter().encode(
                payload,
                BarcodeFormat.QR_CODE,
                720,
                720,
                hints
            )
            val bitmap = Bitmap.createBitmap(matrix.width, matrix.height, Bitmap.Config.ARGB_8888)
            for (y in 0 until matrix.height) {
                for (x in 0 until matrix.width) {
                    bitmap.setPixel(x, y, if (matrix[x, y]) Color.BLACK else Color.WHITE)
                }
            }
            qrView.setImageBitmap(bitmap)
            qrView.visibility = View.VISIBLE
        } catch (error: Exception) {
            qrView.visibility = View.GONE
            statusView.text = "QRコードの生成に失敗しました: ${error.message}"
        }
    }

    private fun clearPairingSecrets() {
        secureStore.remove("pairingId")
        secureStore.remove("pairingCode")
        secureStore.remove("approvalSecret")
        pendingPairingId = null
    }

    private fun startPendingPolling() {
        pollTask?.let(handler::removeCallbacks)
        val task = object : Runnable {
            override fun run() {
                val deviceId = secureStore.get("androidDeviceId")
                val credential = secureStore.get("androidCredential")
                if (deviceId == null || credential == null || BuildConfig.GAS_API_URL.isBlank()) return
                executor.execute {
                    try {
                        val response = GasApi.post(BuildConfig.GAS_API_URL, JSONObject()
                            .put("action", "pairing.pending")
                            .put("androidDeviceId", deviceId)
                            .put("androidCredential", credential))
                        runOnUiThread {
                            when (response.optString("status")) {
                                "pending_approval" -> {
                                    pendingPairingId = response.optString("pairingId")
                                    val webDeviceId = response.optString("pwaDeviceId")
                                    pairingView.text = "ペアリングID: $pendingPairingId\nWeb端末ID: $webDeviceId\nPWA画面に表示された端末IDと一致することを確認してから承認してください。"
                                    statusView.text = "Web端末から要求が届きました。端末IDを照合してください。"
                                    approveButton.visibility = View.VISIBLE
                                }
                                "created" -> {
                                    statusView.text = "PWAからのペアリング要求を待っています。"
                                }
                                "approved" -> {
                                    val namespace = response.optString("namespace")
                                    if (namespace.isNotBlank()) {
                                        secureStore.put("namespace", namespace)
                                        clearPairingSecrets()
                                        qrView.visibility = View.GONE
                                        pairingView.text = "このAndroid端末はペアリング済みです。"
                                        approveButton.visibility = View.GONE
                                        statusView.text = "ペアリング済みです。通知サービスが接続します。"
                                        startForegroundRelay()
                                        return@runOnUiThread
                                    }
                                }
                                "expired" -> {
                                    clearPairingSecrets()
                                    qrView.visibility = View.GONE
                                    approveButton.visibility = View.GONE
                                    createButton.isEnabled = true
                                    createButton.text = "新しいペアリングを開始"
                                    statusView.text = "コードの有効期限が切れました。もう一度ペアリングを開始してください。"
                                    pollTask = null
                                    return@runOnUiThread
                                }
                            }
                            handler.postDelayed(this, 3000)
                        }
                    } catch (error: Exception) {
                        runOnUiThread {
                            statusView.text = "ペアリング確認中: ${error.message}"
                            handler.postDelayed(this, 5000)
                        }
                    }
                }
            }
        }
        pollTask = task
        handler.post(task)
    }

    private fun approvePairing() {
        val pairingId = pendingPairingId ?: secureStore.get("pairingId")
        val approvalSecret = secureStore.get("approvalSecret")
        if (pairingId.isNullOrBlank() || approvalSecret.isNullOrBlank()) {
            statusView.text = "承認情報が見つかりません。新しいペアリングを開始してください。"
            return
        }
        approveButton.isEnabled = false
        executor.execute {
            try {
                val result = GasApi.post(BuildConfig.GAS_API_URL, JSONObject()
                    .put("action", "pairing.approve")
                    .put("pairingId", pairingId)
                    .put("approvalSecret", approvalSecret))
                val namespace = result.getString("namespace")
                secureStore.put("namespace", namespace)
                clearPairingSecrets()
                runOnUiThread {
                    approveButton.visibility = View.GONE
                    qrView.visibility = View.GONE
                    pairingView.text = "ペアリング完了"
                    createButton.text = "再ペアリングを開始"
                    createButton.isEnabled = true
                    statusView.text = "ペアリング完了。Androidの通知サービスを接続します。"
                    startForegroundRelay()
                }
            } catch (error: Exception) {
                runOnUiThread { statusView.text = "承認失敗: ${error.message}" }
            } finally {
                runOnUiThread { approveButton.isEnabled = true }
            }
        }
    }
}
