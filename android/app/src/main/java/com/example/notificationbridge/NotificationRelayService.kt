package com.example.notificationbridge

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Intent
import android.content.ComponentName
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/** Receives notifications from Android and delegates durable delivery to BridgeRuntime. */
class NotificationRelayService : NotificationListenerService() {
    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        if (SecureStore(this).get("foregroundEnabled") == "true") {
            BridgeRuntime.start(this)
        } else {
            BridgeRuntime.stop()
        }

        // Send a current snapshot after reconnect, including notifications that
        // were posted while the listener process was unavailable.
        runCatching { activeNotifications.orEmpty().forEach { onNotificationPosted(it) } }
    }

    override fun onListenerDisconnected() {
        if (instance === this) instance = null
        BridgeRuntime.stop()
        super.onListenerDisconnected()
        // Ask Android to bind this listener again after a system disconnect.
        runCatching {
            requestRebind(ComponentName(this, NotificationRelayService::class.java))
        }
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        BridgeRuntime.stop()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        // Do not relay this app's own foreground-service status notification.
        if (sbn.packageName == packageName) return
        val notification = sbn.notification
        val extras = notification.extras
        val actions = notification.actions.orEmpty()
        val hasReplyAction = actions.any { !it.remoteInputs.isNullOrEmpty() }
        val revision = nextRevision()

        val appName = runCatching {
            val applicationInfo = packageManager.getApplicationInfo(sbn.packageName, 0)
            packageManager.getApplicationLabel(applicationInfo).toString()
        }.getOrDefault(sbn.packageName)

        val textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
            ?.joinToString("\n") { it?.toString().orEmpty() }
            .orEmpty()
        val body = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT)
            ?: textLines

        val event = JSONObject()
            .put("eventId", UUID.randomUUID().toString())
            .put("type", "notification.created")
            .put("notificationKey", sbn.key)
            .put("packageName", sbn.packageName)
            .put("appName", appName.take(MAX_APP_NAME_CHARS))
            .put("title", extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty().take(MAX_TITLE_CHARS))
            .put("body", body.toString().take(MAX_BODY_CHARS))
            .put("hasReplyAction", hasReplyAction)
            .put("createdAt", revision / 1000L)
            .put("revision", revision)

        BridgeRuntime.enqueue(this, event)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        val revision = nextRevision()
        val event = JSONObject()
            .put("eventId", UUID.randomUUID().toString())
            .put("type", "notification.removed")
            .put("notificationKey", sbn.key)
            .put("createdAt", revision / 1000L)
            .put("revision", revision)
        BridgeRuntime.enqueue(this, event)
    }

    /** Executes one native RemoteInput action. Command IDs are claimed before sending. */
    internal fun handleReplyCommand(command: JSONObject): String {
        val commandId = command.optString("commandId")
        if (commandId.isBlank()) return "invalid_command"

        val expiresAt = command.optLong("expiresAt", 0L)
        if (expiresAt <= System.currentTimeMillis()) return "command_expired"

        val notificationKey = command.optString("notificationKey")
        val replyText = command.optString("replyText")
        if (notificationKey.isBlank() || replyText.isBlank() || replyText.length > MAX_REPLY_CHARS) {
            return "invalid_command"
        }

        val target = runCatching {
            activeNotifications?.firstOrNull { it.key == notificationKey }
        }.getOrNull() ?: return "notification_missing"

        val actions = target.notification.actions.orEmpty()
        val replyActions = actions.filter { !it.remoteInputs.isNullOrEmpty() }
        if (replyActions.isEmpty()) return "reply_unavailable"

        // semanticAction was added after minSdk 26, so inspect it only on API 28+.
        val action = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            replyActions.firstOrNull {
                it.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY
            } ?: replyActions.first()
        } else {
            replyActions.first()
        }

        val remoteInputs = action.remoteInputs ?: return "reply_unavailable"
        val selectedInput = remoteInputs.firstOrNull { it.allowFreeFormInput }
            ?: remoteInputs.firstOrNull()
            ?: return "reply_unavailable"

        // Validate first, then persist idempotency claim immediately before the
        // native PendingIntent. Pass the full RemoteInput array, not just one key.
        if (!BridgeRuntime.claimReplyCommand(commandId)) return "duplicate"

        return try {
            val results = Bundle().apply {
                putCharSequence(selectedInput.resultKey, replyText)
            }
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

    private fun nextRevision(): Long = revisions.updateAndGet { previous ->
        maxOf(System.currentTimeMillis() * 1000L, previous + 1L)
    }

    companion object {
        private const val MAX_REPLY_CHARS = 4000
        private const val MAX_APP_NAME_CHARS = 128
        private const val MAX_TITLE_CHARS = 2000
        private const val MAX_BODY_CHARS = 8000
        private val revisions = AtomicLong(System.currentTimeMillis() * 1000L)

        @Volatile
        var instance: NotificationRelayService? = null
            private set
    }
}
