package com.example.notificationbridge

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.security.SecureRandom
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var secureStore: SecureStore
    private lateinit var statusView: TextView
    private lateinit var pairingView: TextView
    private lateinit var approveButton: Button
    private var pendingPairingId: String? = null
    private var pollTask: Runnable? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        secureStore = SecureStore(this)

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 36, 32, 32)
        }
        layout.addView(TextView(this).apply {
            text = "Notification Bridge"
            textSize = 24f
        })
        statusView = TextView(this).apply {
            textSize = 16f
            text = "初期化中"
            setPadding(0, 20, 0, 20)
        }
        layout.addView(statusView)

        val permissionButton = Button(this).apply {
            text = "通知へのアクセスを設定"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        }
        layout.addView(permissionButton)

        val createButton = Button(this).apply {
            text = "ペアリングを開始"
            setOnClickListener { createPairing() }
        }
        layout.addView(createButton)

        pairingView = TextView(this).apply {
            textSize = 14f
            setPadding(0, 16, 0, 16)
        }
        layout.addView(pairingView)

        approveButton = Button(this).apply {
            text = "このWeb端末を承認する"
            visibility = View.GONE
            setOnClickListener { approvePairing() }
        }
        layout.addView(approveButton)
        setContentView(layout)

        if (BuildConfig.GAS_API_URL.isBlank()) {
            statusView.text = "GAS_API_URLが未設定です。android/local.propertiesを設定してください。"
        } else {
            statusView.text = "GAS設定済み。通知へのアクセスを許可してからペアリングを開始してください。"
            startPendingPolling()
        }
    }

    override fun onResume() {
        super.onResume()
        updatePermissionStatus()
    }

    override fun onDestroy() {
        pollTask?.let(handler::removeCallbacks)
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun updatePermissionStatus() {
        val enabled = Settings.Secure.getString(contentResolver, "enabled_notification_listeners")
            ?.contains(packageName) == true
        if (!enabled) {
            statusView.text = "通知へのアクセスが未許可です。上のボタンから許可してください。"
        }
    }

    private fun createPairing() {
        if (BuildConfig.GAS_API_URL.isBlank()) {
            statusView.text = "GAS_API_URLが未設定です。"
            return
        }
        val deviceId = secureStore.get("androidDeviceId") ?: GasApi.randomToken()
        val credential = secureStore.get("androidCredential") ?: GasApi.randomToken()
        val pairingId = GasApi.randomToken()
        val code = String.format("%08d", SecureRandom().nextInt(100_000_000))
        val approvalSecret = GasApi.randomToken()

        secureStore.put("androidDeviceId", deviceId)
        secureStore.put("androidCredential", credential)
        secureStore.put("pairingId", pairingId)
        secureStore.put("pairingCode", code)
        secureStore.put("approvalSecret", approvalSecret)
        pendingPairingId = pairingId
        approveButton.visibility = View.GONE
        pairingView.text = "ペアリングID: $pairingId\n8桁コード: $code\nこの2つをPWAに入力してください。"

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
                    statusView.text = "ペアリングコードを発行しました。Web側からの要求を待っています。"
                    startPendingPolling()
                }
            } catch (error: Exception) {
                runOnUiThread { statusView.text = "ペアリング開始失敗: ${error.message}" }
            }
        }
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
                                    pairingView.text = "ペアリングID: $pendingPairingId\\nWeb端末ID: $webDeviceId\\nPWA画面に表示された端末IDと一致することを確認してから承認してください。"
                                    statusView.text = "Web端末からペアリング要求が届きました。端末IDを照合してください。"
                                    approveButton.visibility = View.VISIBLE
                                }
                                "created" -> {
                                    statusView.text = "PWAからのペアリング要求を待っています。"
                                }
                                "approved" -> {
                                    val namespace = response.optString("namespace")
                                    if (namespace.isNotBlank()) {
                                        secureStore.put("namespace", namespace)
                                        statusView.text = "ペアリング済みです。通知サービスが接続します。"
                                        NotificationRelayService.instance?.let { BridgeRuntime.restart(it) }
                                        return@runOnUiThread
                                    }
                                }
                                "expired" -> statusView.text = "コードの有効期限が切れました。もう一度ペアリングを開始してください。"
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
                runOnUiThread {
                    approveButton.visibility = View.GONE
                    statusView.text = "ペアリング完了。Androidの通知サービスを接続します。"
                    NotificationRelayService.instance?.let { BridgeRuntime.restart(it) }
                }
            } catch (error: Exception) {
                runOnUiThread { statusView.text = "承認失敗: ${error.message}" }
            } finally {
                runOnUiThread { approveButton.isEnabled = true }
            }
        }
    }
}
