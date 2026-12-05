package com.example.notificationbridge

import android.app.Notification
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
    private val commandDatabaseDelegate = lazy { OutboxDatabase(applicationContext) }
    private val commandDatabase by commandDatabaseDelegate

    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        BridgeRuntime.start(this)

        // A listener may reconnect while notifications are already present. Send
        // a current snapshot so the browser does not wait for the next app update.
        activeNotifications.orEmpty().forEach { onNotificationPosted(it) }
    }

    override fun onListenerDisconnected() {
        BridgeRuntime.stop()
        super.onListenerDisconnected()
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        BridgeRuntime.stop()
        if (commandDatabaseDelegate.isInitialized()) {
            commandDatabase.close()
        }
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val notification = sbn.notification
        val extras = notification.extras
        val actions = notification.actions.orEmpty()
        val hasReplyAction = actions.any { !it.remoteInputs.isNullOrEmpty() }
        val now = System.currentTimeMillis()

        val appName = runCatching {
            val applicationInfo = packageManager.getApplicationInfo(sbn.packageName, 0)
            packageManager.getApplicationLabel(applicationInfo).toString()
        }.getOrDefault(sbn.packageName)

        val body = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT_LINES)?.toString()
            ?: ""

        val event = JSONObject()
            .put("eventId", UUID.randomUUID().toString())
            .put("type", "notification.created")
            .put("notificationKey", sbn.key)
            .put("packageName", sbn.packageName)
            .put("appName", appName)
            .put("title", extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty())
            .put("body", body.toString())
            .put("hasReplyAction", hasReplyAction)
            .put("createdAt", now)
            .put("revision", now)

        BridgeRuntime.enqueue(this, event)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        val now = System.currentTimeMillis()
        val event = JSONObject()
            .put("eventId", UUID.randomUUID().toString())
            .put("type", "notification.removed")
            .put("notificationKey", sbn.key)
            .put("createdAt", now)
            .put("revision", now)
        BridgeRuntime.enqueue(this, event)
    }

    /** Executes one native RemoteInput action. Command IDs are claimed before sending. */
    internal fun handleReplyCommand(command: JSONObject): String {
        val commandId = command.optString("commandId")
        if (commandId.isBlank()) return "invalid_command"

        val expiresAt = command.optLong("expiresAt", 0L)
        if (expiresAt <= System.currentTimeMillis()) return "command_expired"

        val key = command.optString("notificationKey")
        val replyText = command.optString("replyText")
        if (key.isBlank() || replyText.isBlank() || replyText.length > MAX_REPLY_CHARS) {
            return "invalid_command"
        }

        val target = activeNotifications?.firstOrNull { it.key == key }
            ?: return "notification_missing"
        val actions = target.notification.actions.orEmpty()
        val action = actions.firstOrNull {
            it.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY &&
                !it.remoteInputs.isNullOrEmpty()
        } ?: actions.firstOrNull { !it.remoteInputs.isNullOrEmpty() }
            ?: return "reply_unavailable"

        val remoteInputs = action.remoteInputs ?: return "reply_unavailable"
        val replyInput = remoteInputs.firstOrNull { it.allowFreeFormInput }
            ?: remoteInputs.firstOrNull()
            ?: return "reply_unavailable"

        // Validate all request fields before permanently recording the command.
        if (!commandDatabase.claimCommand(commandId)) return "duplicate"

        return try {
            val results = Bundle().apply {
                putCharSequence(replyInput.resultKey, replyText)
            }
            val fillInIntent = Intent()
            RemoteInput.addResultsToIntent(arrayOf(replyInput), fillInIntent, results)
            action.actionIntent.send(this, 0, fillInIntent)
            "sent"
        } catch (_: PendingIntent.CanceledException) {
            "reply_action_expired"
        } catch (_: Exception) {
            "reply_failed"
        }
    }

    companion object {
        private const val MAX_REPLY_CHARS = 4000

        @Volatile
        var instance: NotificationRelayService? = null
            private set
    }
}
