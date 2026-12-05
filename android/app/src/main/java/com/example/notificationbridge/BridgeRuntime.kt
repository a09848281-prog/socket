package com.example.notificationbridge

import android.content.Context
import io.ably.lib.realtime.AblyRealtime
import io.ably.lib.rest.Auth
import io.ably.lib.types.ClientOptions
import io.ably.lib.types.Message
import io.ably.lib.types.MessageExtras
import com.google.gson.JsonObject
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
    private var reconnectTask: ScheduledFuture<*>? = null
    private var reconnectAttempts = 0

    @Volatile var connectionState: String = "not_started"
        private set
    @Volatile var lastConnectionError: String? = null
        private set

    fun diagnosticText(): String {
        val channelStates = listOfNotNull(
            notificationChannel?.let { "通知=${it.state}" },
            ackChannel?.let { "ACK=${it.state}" },
            commandChannel?.let { "返信=${it.state}" }
        )
        val channelSummary = if (channelStates.isEmpty()) "" else " [" + channelStates.joinToString(", ") + "]"
        val error = if (lastConnectionError.isNullOrBlank()) "" else " — $lastConnectionError"
        return connectionState + channelSummary + error
    }

    fun enqueueTestNotification(context: Context) {
        val now = System.currentTimeMillis()
        val event = JSONObject()
            .put("eventId", java.util.UUID.randomUUID().toString())
            .put("type", "notification.created")
            .put("notificationKey", "test:" + java.util.UUID.randomUUID().toString())
            .put("packageName", context.packageName)
            .put("appName", "Notification Bridge テスト")
            .put("title", "接続テスト通知")
            .put("body", "AndroidからAbly経由で送信したテスト通知です")
            .put("hasReplyAction", false)
            .put("createdAt", now)
            .put("revision", now * 1000L)
        enqueue(context, event)
    }

    fun start(service: NotificationRelayService) {
        worker.execute {
            activeService = service
            reconnectTask?.cancel(false)
            reconnectTask = null
            stopRetryTicker()
            closeClient()

            val context = service.applicationContext
            val secureStore = SecureStore(context)
            val namespace = secureStore.get("namespace") ?: run {
                connectionState = "未ペアリング"
                return@execute
            }
            val deviceId = secureStore.get("androidDeviceId") ?: run {
                connectionState = "Android端末IDなし"
                return@execute
            }
            val credential = secureStore.get("androidCredential") ?: run {
                connectionState = "Android認証情報なし"
                return@execute
            }
            if (BuildConfig.GAS_API_URL.isBlank()) {
                connectionState = "GAS_API_URL未設定"
                return@execute
            }
            connectionState = "Ably接続開始"
            lastConnectionError = null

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
                client.connection.on { change ->
                    val state = change.current.toString()
                    connectionState = state
                    lastConnectionError = change.reason?.message
                    if (state.equals("connected", ignoreCase = true)) {
                        worker.execute {
                            reconnectAttempts = 0
                            reconnectTask?.cancel(false)
                            reconnectTask = null
                            flushOutbox()
                        }
                    } else if (state.equals("failed", ignoreCase = true)) {
                        worker.execute { scheduleClientRestart(service) }
                    }
                }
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
            } catch (error: Exception) {
                connectionState = "初期化失敗"
                lastConnectionError = error.message ?: error.javaClass.simpleName
                closeClient()
                stopRetryTicker()
                scheduleClientRestart(service)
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
            reconnectTask?.cancel(false)
            reconnectTask = null
            reconnectAttempts = 0
            closeClient()
            activeService = null
            connectionState = "停止中"
            lastConnectionError = null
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

    /**
     * The Ably SDK retries transient disconnected/suspended states itself.
     * FAILED is terminal, so recreate the client with bounded exponential backoff.
     */
    private fun scheduleClientRestart(service: NotificationRelayService) {
        if (reconnectTask?.isCancelled == false && reconnectTask?.isDone == false) return
        reconnectAttempts = (reconnectAttempts + 1).coerceAtMost(5)
        val delaySeconds = minOf(60L, 5L * (1L shl (reconnectAttempts - 1)))
        connectionState = "再接続待機中（" + delaySeconds + "秒）"
        reconnectTask = worker.schedule({
            reconnectTask = null
            val currentService = activeService
            val enabled = runCatching {
                SecureStore(service.applicationContext).get("foregroundEnabled") == "true"
            }.getOrDefault(false)
            if (currentService === service && enabled) {
                start(service)
            }
        }, delaySeconds, TimeUnit.SECONDS)
    }

    private fun flushOutbox() {
        try {
            val channel = notificationChannel ?: return
            val store = database ?: return
            val retry = reliableOutbox ?: return
            val secureStore = activeService?.applicationContext?.let(::SecureStore) ?: return
            // Do not consume retry attempts while Ably is still reconnecting.
            if (!realtime?.connection?.state.toString().equals("connected", ignoreCase = true)) return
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
                    val message = Message(record.type, payload)
                    // Add the OS push until an initial publish succeeds. The pushAttempted
                    // flag is persisted only after publish returns successfully; outbox
                    // retries caused by a transient publish failure still carry Push.
                    if (record.type == "notification.created" && !record.pushAttempted) {
                        val appName = payload.optString("appName", "通知")
                        val rawTitle = payload.optString("title")
                        val pushTitle = (if (rawTitle.isBlank()) appName else "$appName: $rawTitle").take(120)
                        val pushBody = payload.optString("body").take(512)

                        // Ably Android SDK v1.x expects MessageExtras wrapping a
                        // Gson JsonObject (not org.json.JSONObject).
                        val notification = JsonObject().apply {
                            addProperty("title", pushTitle)
                            addProperty("body", pushBody)
                        }
                        val push = JsonObject().apply {
                            add("notification", notification)
                            add("data", JsonObject().apply {
                                addProperty("eventId", record.eventId)
                            })
                        }
                        val extras = JsonObject().apply { add("push", push) }
                        message.extras = MessageExtras(extras)
                    }
                    channel.publish(message)
                    if (record.type == "notification.created" && !record.pushAttempted) {
                        store.markPushAttempted(record.eventId)
                    }
                    // Keep the encrypted original until the PWA confirms it saved the event.
                    store.defer(record.eventId, now + ACK_TIMEOUT_MS)
                } catch (error: Exception) {
                    lastConnectionError = error.message ?: error.javaClass.simpleName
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
