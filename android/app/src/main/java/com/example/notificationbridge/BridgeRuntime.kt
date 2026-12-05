package com.example.notificationbridge

import android.content.Context
import io.ably.lib.realtime.AblyRealtime
import io.ably.lib.rest.Auth
import io.ably.lib.types.ClientOptions
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Owns the Ably client and durable outbox while Android's notification listener is connected.
 * SQLite, token HTTP calls, and publishing are serialized on one background executor.
 */
object BridgeRuntime {
    private val worker = Executors.newSingleThreadScheduledExecutor()

    @Volatile private var realtime: AblyRealtime? = null
    @Volatile private var notificationChannel: io.ably.lib.realtime.Channel? = null
    @Volatile private var ackChannel: io.ably.lib.realtime.Channel? = null
    @Volatile private var commandChannel: io.ably.lib.realtime.Channel? = null

    private var activeService: NotificationRelayService? = null
    private var database: OutboxDatabase? = null
    private var reliableOutbox: ReliableOutbox? = null
    private var retryTicker: ScheduledFuture<*>? = null

    fun start(service: NotificationRelayService) {
        worker.execute {
            activeService = service
            stopRetryTicker()
            closeClient()

            val context = service.applicationContext
            val secureStore = SecureStore(context)
            val namespace = secureStore.get("namespace") ?: return@execute
            val deviceId = secureStore.get("androidDeviceId") ?: return@execute
            val credential = secureStore.get("androidCredential") ?: return@execute
            if (BuildConfig.GAS_API_URL.isBlank()) return@execute

            val store = database ?: OutboxDatabase(context).also { database = it }
            reliableOutbox = reliableOutbox ?: ReliableOutbox(store)

            try {
                val options = ClientOptions().apply {
                    clientId = deviceId
                    authCallback = Auth.TokenCallback { _ ->
                        GasApi.post(
                            BuildConfig.GAS_API_URL,
                            JSONObject()
                                .put("action", "token.issue")
                                .put("deviceId", deviceId)
                                .put("credential", credential)
                        ).getString("token")
                    }
                }

                val client = AblyRealtime(options)
                realtime = client
                notificationChannel = client.channels.get("$namespace.notifications")
                ackChannel = client.channels.get("$namespace.acks")
                commandChannel = client.channels.get("$namespace.commands")

                ackChannel?.subscribe { message ->
                    if (message.name == "notification.ack") {
                        val eventId = toJson(message.data).optString("eventId")
                        if (eventId.isNotBlank()) {
                            worker.execute {
                                runCatching { database?.acknowledge(eventId) }
                            }
                        }
                    }
                }

                commandChannel?.subscribe { message ->
                    if (message.name == "reply.requested") {
                        val command = toJson(message.data)
                        worker.execute {
                            runCatching { handleReply(command) }
                                .onFailure { error ->
                                    publishReplyResult(
                                        command.optString("commandId"),
                                        "reply_failed",
                                        error.message
                                    )
                                }
                        }
                    }
                }

                startRetryTicker()
                flushOutbox()
            } catch (_: Exception) {
                closeClient()
                stopRetryTicker()
            }
        }
    }

    fun restart(service: NotificationRelayService) {
        stop()
        start(service)
    }

    fun stop() {
        worker.execute {
            stopRetryTicker()
            closeClient()
            activeService = null
        }
    }

    /** Called only from this runtime's serialized worker when a reply command arrives. */
    fun claimReplyCommand(commandId: String): Boolean =
        database?.claimCommand(commandId) ?: false

    fun enqueue(context: Context, event: JSONObject) {
        val payload = JSONObject(event.toString())
        worker.execute {
            val store = database ?: OutboxDatabase(context.applicationContext).also { database = it }
            val retry = reliableOutbox ?: ReliableOutbox(store).also { reliableOutbox = it }
            val eventId = payload.optString("eventId")
            val type = payload.optString("type")
            if (eventId.isBlank() || type.isBlank()) return@execute

            val now = System.currentTimeMillis()
            val encryptedPayload = SecureStore(context.applicationContext).encrypt(payload.toString())
            retry.enqueue(
                OutboxRecord(
                    eventId = eventId,
                    type = type,
                    payloadJson = encryptedPayload,
                    createdAtEpochMs = now,
                    nextAttemptAtEpochMs = now
                )
            )
            flushOutbox()
        }
    }

    private fun startRetryTicker() {
        if (retryTicker?.isCancelled == false && retryTicker?.isDone == false) return
        retryTicker = worker.scheduleWithFixedDelay(
            { flushOutbox() },
            3,
            3,
            TimeUnit.SECONDS
        )
    }

    private fun stopRetryTicker() {
        retryTicker?.cancel(false)
        retryTicker = null
    }

    private fun flushOutbox() {
        try {
            val channel = notificationChannel ?: return
            val store = database ?: return
            val retry = reliableOutbox ?: return
            val secureStore = activeService?.applicationContext?.let(::SecureStore) ?: return
            val now = System.currentTimeMillis()

            store.due(now).forEach { record ->
                try {
                    if (record.awaitingAck) {
                        retry.onAcknowledgementTimeout(record, now)
                        return@forEach
                    }
                    if (record.attempts >= MAX_ATTEMPTS) {
                        store.failPermanently(record.eventId, "retry_budget_exhausted")
                        return@forEach
                    }

                    val payload = JSONObject(secureStore.decrypt(record.payloadJson))
                    channel.publish(record.type, payload)
                    // Keep the encrypted original until the PWA confirms it saved the event.
                    store.defer(record.eventId, now + ACK_TIMEOUT_MS)
                } catch (_: Exception) {
                    // A damaged record is bounded by the same retry budget. The
                    // outer guard below keeps the scheduled ticker alive if SQLite fails.
                    retry.onPublishFailure(record, now)
                }
            }
        } catch (_: Exception) {
            // ScheduledExecutor cancels a periodic task after an uncaught exception.
            // Keep the retry ticker alive; the next tick can recover after a transient DB error.
        }
    }

    private fun handleReply(command: JSONObject) {
        val service = activeService
        val commandId = command.optString("commandId")
        val result = if (service == null) {
            "android_unavailable"
        } else {
            runCatching { service.handleReplyCommand(command) }.getOrDefault("reply_failed")
        }
        publishReplyResult(commandId, result, null)
    }

    private fun publishReplyResult(commandId: String, status: String, reason: String?) {
        if (commandId.isBlank()) return
        try {
            ackChannel?.publish(
                "reply.result",
                JSONObject()
                    .put("commandId", commandId)
                    .put("status", status)
                    .put("completedAt", System.currentTimeMillis())
                    .put("reason", reason ?: JSONObject.NULL)
            )
        } catch (_: Exception) {
            // A lost result must never repeat a native RemoteInput action.
        }
    }

    private fun closeClient() {
        try {
            realtime?.close()
        } catch (_: Exception) {
            // Ignore close races during reconnect.
        }
        realtime = null
        notificationChannel = null
        ackChannel = null
        commandChannel = null
    }

    private fun toJson(value: Any?): JSONObject = when (value) {
        is JSONObject -> value
        is String -> runCatching { JSONObject(value) }.getOrElse { JSONObject() }
        is Map<*, *> -> JSONObject(value)
        else -> JSONObject()
    }

    private const val ACK_TIMEOUT_MS = 15_000L
    private const val MAX_ATTEMPTS = 10_000
}
