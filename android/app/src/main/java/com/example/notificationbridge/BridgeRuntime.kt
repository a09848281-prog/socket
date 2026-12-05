package com.example.notificationbridge

import android.content.Context
import android.os.Handler
import android.os.Looper
import io.ably.lib.realtime.AblyRealtime
import io.ably.lib.rest.Auth
import io.ably.lib.types.ClientOptions
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Owns the realtime client and durable outbox while Android's notification listener is connected.
 * All SQLite and publishing work is serialized on one background executor.
 */
object BridgeRuntime {
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile private var realtime: AblyRealtime? = null
    @Volatile private var notificationChannel: io.ably.lib.realtime.Channel? = null
    @Volatile private var ackChannel: io.ably.lib.realtime.Channel? = null
    @Volatile private var commandChannel: io.ably.lib.realtime.Channel? = null

    private var appContext: Context? = null
    private var activeService: NotificationRelayService? = null
    private var database: OutboxDatabase? = null
    private var reliableOutbox: ReliableOutbox? = null
    private var retryTickerStarted = false

    fun start(service: NotificationRelayService) {
        activeService = service
        appContext = service.applicationContext
        worker.execute {
            val context = appContext ?: return@execute
            val secureStore = SecureStore(context)
            val namespace = secureStore.get("namespace") ?: return@execute
            val deviceId = secureStore.get("androidDeviceId") ?: return@execute
            val credential = secureStore.get("androidCredential") ?: return@execute
            if (BuildConfig.GAS_API_URL.isBlank()) return@execute

            closeClient()
            database = database ?: OutboxDatabase(context)
            reliableOutbox = reliableOutbox ?: ReliableOutbox(database!!)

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
                        val data = toJson(message.data)
                        val eventId = data.optString("eventId")
                        if (eventId.isNotBlank()) {
                            worker.execute { database?.acknowledge(eventId) }
                        }
                    }
                }

                commandChannel?.subscribe { message ->
                    if (message.name == "reply.requested") {
                        val command = toJson(message.data)
                        worker.execute { handleReply(command) }
                    }
                }

                startRetryTicker()
                flushOutbox()
            } catch (_: Exception) {
                closeClient()
            }
        }
    }

    fun restart(service: NotificationRelayService) {
        stop()
        start(service)
    }

    fun stop() {
        worker.execute {
            closeClient()
            retryTickerStarted = false
        }
    }

    fun enqueue(context: Context, event: JSONObject) {
        val payload = JSONObject(event.toString())
        worker.execute {
            val store = database ?: OutboxDatabase(context.applicationContext).also { database = it }
            val retry = reliableOutbox ?: ReliableOutbox(store).also { reliableOutbox = it }
            val eventId = payload.optString("eventId")
            val type = payload.optString("type")
            if (eventId.isBlank() || type.isBlank()) return@execute
            val now = System.currentTimeMillis()
            retry.enqueue(
                OutboxRecord(
                    eventId = eventId,
                    type = type,
                    payloadJson = payload.toString(),
                    createdAtEpochMs = now,
                    nextAttemptAtEpochMs = now
                )
            )
            flushOutbox()
        }
    }

    private fun startRetryTicker() {
        if (retryTickerStarted) return
        retryTickerStarted = true
        worker.scheduleWithFixedDelay(
            { flushOutbox() },
            3,
            3,
            TimeUnit.SECONDS
        )
    }

    private fun flushOutbox() {
        val channel = notificationChannel ?: return
        val store = database ?: return
        val retry = reliableOutbox ?: return
        val now = System.currentTimeMillis()

        store.due(now).forEach { record ->
            if (record.awaitingAck) {
                retry.onAcknowledgementTimeout(record, now)
                return@forEach
            }
            if (record.attempts >= 10) {
                store.failPermanently(record.eventId, "retry_budget_exhausted")
                return@forEach
            }
            try {
                channel.publish(record.type, JSONObject(record.payloadJson))
                // Keep the original event until the PWA confirms durable storage.
                store.defer(record.eventId, now + ACK_TIMEOUT_MS)
            } catch (_: Exception) {
                retry.onPublishFailure(record, now)
            }
        }
    }

    private fun handleReply(command: JSONObject) {
        val service = activeService
        val commandId = command.optString("commandId")
        val result = if (service == null) "android_unavailable" else service.handleReplyCommand(command)
        try {
            ackChannel?.publish(
                "reply.result",
                JSONObject()
                    .put("commandId", commandId)
                    .put("status", result)
                    .put("completedAt", System.currentTimeMillis())
            )
        } catch (_: Exception) {
            // The native action is idempotency-protected; losing this result must not repeat it.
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
}
