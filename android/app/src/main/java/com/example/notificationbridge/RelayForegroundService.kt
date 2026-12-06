package com.example.notificationbridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * User-controlled foreground process that keeps the paired notification relay active.
 * This does not bypass Android battery or background restrictions.
 */
class RelayForegroundService : Service() {
    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            SecureStore(this).put("foregroundEnabled", "false")
            BridgeRuntime.stop()
            stopForeground(STOP_FOREGROUND_REMOVE)
            isRunning = false
            stopSelf(startId)
            return START_NOT_STICKY
        }

        val foregroundType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                buildNotification(),
                foregroundType
            )
        } catch (error: Exception) {
            SecureStore(this).put("foregroundEnabled", "false")
            isRunning = false
            BridgeRuntime.stop()
            stopSelf(startId)
            return START_NOT_STICKY
        }
        isRunning = true
        SecureStore(this).put("foregroundEnabled", "true")
        NotificationRelayService.instance?.let { BridgeRuntime.restart(it) }
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        BridgeRuntime.stop()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "通知転送サービス",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "ペアリングした端末への通知転送を継続します"
                setShowBadge(false)
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val openApp = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("Notification Bridge")
            .setContentText("通知転送サービスが動作中")
            .setContentIntent(openApp)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "notification_bridge_relay"
        private const val NOTIFICATION_ID = 6101
        private const val ACTION_STOP = "com.example.notificationbridge.STOP_RELAY"

        @Volatile
        var isRunning: Boolean = false
            private set

        fun start(context: Context) {
            val store = SecureStore(context)
            store.put("foregroundEnabled", "true")
            val intent = Intent(context, RelayForegroundService::class.java)
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (error: Exception) {
                store.put("foregroundEnabled", "false")
                throw error
            }
        }

        fun stop(context: Context) {
            SecureStore(context).put("foregroundEnabled", "false")
            BridgeRuntime.stop()
            context.stopService(Intent(context, RelayForegroundService::class.java))
        }
    }
}
