package com.example.notificationbridge

import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.util.UUID

/** Receives notifications from Android and delegates durable delivery to BridgeRuntime. */
class NotificationRelayService : NotificationListenerService() {
    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        BridgeRuntime.start(this)
    }

    override fun onListenerDisconnected() {
        BridgeRuntime.stop()
        super.onListenerDisconnected()
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        BridgeRuntime.stop()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val notification = sbn.notification
        val extras = notification.extras
        val actions = notification.actions.orEmpty()
        val hasReplyAction = actions.any { !it.remoteInputs.isNullOrEmpty() }

        val event = JSONObject()
            .put("eventId", UUID.randomUUID().toString())
            .put("type", "notification.created")
            .put("notificationKey", sbn.key)
            .put("packageName", sbn.packageName)
            .put("appName", sbn.packageName)
            .put("title", extras.getCharSequence("android.title")?.toString().orEmpty())
            .put("body", extras.getCharSequence("android.text")?.toString().orEmpty())
            .put("hasReplyAction", hasReplyAction)
            .put("createdAt", System.currentTimeMillis())

        BridgeRuntime.enqueue(this, event)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        val event = JSONObject()
            .put("eventId", UUID.randomUUID().toString())
            .put("type", "notification.removed")
            .put("notificationKey", sbn.key)
            .put("createdAt", System.currentTimeMillis())
        BridgeRuntime.enqueue(this, event)
    }

    /** Executes one native RemoteInput action. Command IDs are claimed before sending. */
    internal fun handleReplyCommand(command: JSONObject): String {
        val commandId = command.optString("commandId")
        if (commandId.isBlank()) return "invalid_command"
        val database = OutboxDatabase(applicationContext)
        if (!database.claimCommand(commandId)) return "duplicate"

        val expiresAt = command.optLong("expiresAt", 0L)
        if (expiresAt <= System.currentTimeMillis()) return "command_expired"

        val key = command.optString("notificationKey")
        val replyText = command.optString("replyText")
        if (key.isBlank() || replyText.isBlank()) return "invalid_command"

        val target = activeNotifications?.firstOrNull { it.key == key }
            ?: return "notification_missing"
        val action = target.notification.actions.orEmpty()
            .firstOrNull { !it.remoteInputs.isNullOrEmpty() }
            ?: return "reply_unavailable"

        return try {
            val remoteInputs = action.remoteInputs ?: return "reply_unavailable"
            val results = Bundle()
            remoteInputs.forEach { input -> results.putCharSequence(input.resultKey, replyText) }
            val fillInIntent = Intent()
            RemoteInput.addResultsToIntent(remoteInputs, fillInIntent, results)
            action.actionIntent.send(this, 0, fillInIntent)
            "sent"
        } catch (_: PendingIntent.CanceledException) {
            "reply_action_expired"
        } catch (_: Exception) {
            "reply_failed"
        }
    }

    companion object {
        @Volatile
        var instance: NotificationRelayService? = null
            private set
    }
}
