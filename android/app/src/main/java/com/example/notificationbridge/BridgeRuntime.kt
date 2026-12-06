package com.example.notificationbridge

import android.content.Context
import com.google.gson.JsonObject
import io.ably.lib.realtime.AblyRealtime
import io.ably.lib.rest.Auth
import io.ably.lib.types.Callback
import io.ably.lib.types.ClientOptions
import io.ably.lib.types.ErrorInfo
import io.ably.lib.types.Message
import io.ably.lib.types.MessageExtras
import io.ably.lib.types.PublishResult
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Owns the Ably client and durable outbox while Android's notification listener is connected.
 * All database transitions run on one worker. Ably callbacks are marshalled back to that worker.
 */
object BridgeRuntime {
    private val worker = Executors.newSingleThreadScheduledExecutor()

    @Volatile private var realtime: AblyRealtime? = null
    @Volatile private var notificationChannel: io.ably.lib.realtime.Channel? = null
    @Volatile private var ackChannel: io.ably.lib.realtime.Channel? = null
    @Volatile private var commandChannel: io.ably.lib.realtime.Channel? = null

    private val channelDiagnostics = ConcurrentHashMap<String, String>()
    private val inFlightPublishes = ConcurrentHashMap.newKeySet<String>()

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
    @Volatile private var lastAuthCallbackError: String? = null

    fun diagnosticText(): String {
        val channelSummary = if (channelDiagnostics.isEmpty()) "" else
            " [" + channelDiagnostics.entries.sortedBy { it.key }
                .joinToString(", ") { "${it.key}=${it.value}" } + "]"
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
            lastAuthCallbackError = null
            val store = database ?: OutboxDatabase(context).also { database = it }
            reliableOutbox = reliableOutbox ?: ReliableOutbox(store)

            try {
                val options = ClientOptions().apply {
                    clientId = deviceId
                    // GAS uses up to 15s to connect and 20s to read its response.
                    // Keep the realtime connect budget above that combined limit.
                    realtimeRequestTimeout = 45_000L
                    authCallback = Auth.TokenCallback { _ ->
                        try {
                            val token = GasApi.post(
                                BuildConfig.GAS_API_URL,
                                JSONObject()
                                    .put("action", "token.issue")
                                    .put("deviceId", deviceId)
                                    .put("credential", credential)
                            ).getString("token")
                            lastAuthCallbackError = null
                            token
                        } catch (error: Exception) {
                            // Keep the GAS error code visible instead of showing only
                            // Ably's generic "authentication provider request failed".
                            // Never include credentials, endpoint URLs, or response bodies.
                            val detail = (error.message ?: error.javaClass.simpleName)
                                .take(80)
                                .replace(Regex("[^A-Za-z0-9_ -]"), "")
                            val diagnostic = if (detail.startsWith("GAS")) detail else "GAS_$detail"
                            lastAuthCallbackError = diagnostic
                            lastConnectionError = "認証トークン取得失敗: $diagnostic"
                            connectionState = "認証エラー"
                            throw error
                        }
                    }
                }

                val client = AblyRealtime(options)
                realtime = client
                client.connection.on { change ->
                    val state = change.current.toString()
                    connectionState = state
                    if (state.equals("connected", ignoreCase = true)) {
                        lastAuthCallbackError = null
                        lastConnectionError = null
                        worker.execute {
                            // A connected transport is not enough to reset backoff:
                            // wait until both required subscription channels are attached.
                            resetReconnectBackoffIfReady()
                            flushOutbox()
                        }
                    } else {
                        lastConnectionError = lastAuthCallbackError ?: change.reason?.message
                    }
                    if (state.equals("failed", ignoreCase = true)) {
                        worker.execute { scheduleClientRestart(service) }
                    }
                }

                notificationChannel = client.channels.get("$namespace.notifications")
                ackChannel = client.channels.get("$namespace.acks")
                commandChannel = client.channels.get("$namespace.commands")
                observeChannel("通知", notificationChannel!!)
                observeChannel("ACK", ackChannel!!)
                observeChannel("返信", commandChannel!!)

                ackChannel!!.subscribe { message ->
                    if (message.name == "notification.ack") {
                        val eventId = toJson(message.data).optString("eventId")
                        if (eventId.isNotBlank()) {
                            worker.execute { runCatching { database?.acknowledge(eventId) } }
                        }
                    }
                }

                commandChannel!!.subscribe { message ->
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

    private fun resetReconnectBackoffIfReady() {
        fun isAttached(label: String): Boolean =
            channelDiagnostics[label]
                ?.substringBefore(" ")
                ?.equals("attached", ignoreCase = true) == true

        val noFailedChannels = channelDiagnostics.values.none { value ->
            value.substringBefore(" ").equals("failed", ignoreCase = true)
        }
        if (isAttached("ACK") && isAttached("返信") && noFailedChannels) {
            reconnectAttempts = 0
            reconnectTask?.cancel(false)
            reconnectTask = null
        }
    }

    private fun observeChannel(label: String, channel: io.ably.lib.realtime.Channel) {
        channelDiagnostics[label] = channel.state.toString()
        channel.on { change ->
            val state = change.current.toString()
            val reason = change.reason?.message
                ?: change.reason?.toString()
                ?: ""
            channelDiagnostics[label] = if (reason.isBlank()) state else "$state ($reason)"
            worker.execute {
                resetReconnectBackoffIfReady()
                if (state.equals("failed", ignoreCase = true)) {
                    lastConnectionError = "$label channel: $reason".trim()
                    // A FAILED channel is terminal even when the Realtime connection
                    // remains connected. Recreate the client so all scoped channels
                    // are reattached with a fresh lifecycle and token state.
                    activeService?.let { scheduleClientRestart(it) }
                }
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
        retryTicker = worker.scheduleWithFixedDelay({ flushOutbox() }, 3, 3, TimeUnit.SECONDS)
    }

    private fun stopRetryTicker() {
        retryTicker?.cancel(false)
        retryTicker = null
    }

    /**
     * Ably retries transient disconnected/suspended states itself.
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
            if (currentService === service && enabled) start(service)
        }, delaySeconds, TimeUnit.SECONDS)
    }

    private fun flushOutbox() {
        try {
            val channel = notificationChannel ?: return
            val store = database ?: return
            val retry = reliableOutbox ?: return
            val secureStore = activeService?.applicationContext?.let(::SecureStore) ?: return
            if (!realtime?.connection?.state.toString().equals("connected", ignoreCase = true)) return

            val now = System.currentTimeMillis()
            store.due(now).forEach { record ->
                if (record.awaitingAck) {
                    retry.onAcknowledgementTimeout(record, now)
                    return@forEach
                }
                if (record.attempts >= MAX_ATTEMPTS) {
                    store.failPermanently(record.eventId, "retry_budget_exhausted")
                    return@forEach
                }
                if (!inFlightPublishes.add(record.eventId)) return@forEach

                try {
                    val payload = JSONObject(secureStore.decrypt(record.payloadJson))
                    val message = Message(record.type, payload)
                    val carriesPush = !record.pushAttempted &&
                        (record.type == "notification.created" || record.type == "notification.removed")

                    if (carriesPush) {
                        val isDismiss = record.type == "notification.removed"
                        val appName = payload.optString("appName", "通知")
                        val rawTitle = payload.optString("title")
                        val pushTitle = if (isDismiss) "Notification Bridge" else
                            (if (rawTitle.isBlank()) appName else "$appName: $rawTitle").take(120)
                        val pushBody = if (isDismiss) "" else payload.optString("body").take(512)
                        val notificationKey = payload.optString("notificationKey")

                        val notification = JsonObject().apply {
                            addProperty("title", pushTitle)
                            addProperty("body", pushBody)
                        }
                        val pushData = JsonObject().apply {
                            addProperty("eventId", record.eventId)
                            addProperty("notificationKey", notificationKey)
                            addProperty("action", if (isDismiss) "dismiss" else "show")
                        }
                        val push = JsonObject().apply {
                            add("notification", notification)
                            add("data", pushData)
                        }
                        message.extras = MessageExtras(JsonObject().apply { add("push", push) })
                    }

                    // publish(Message) is fire-and-forget. Only Callback confirms that
                    // Ably accepted the operation, so update the durable outbox afterwards.
                    channel.publish(message, object : Callback<PublishResult> {
                        override fun onSuccess(result: PublishResult?) {
                            worker.execute {
                                inFlightPublishes.remove(record.eventId)
                                try {
                                    if (carriesPush) store.markPushAttempted(record.eventId)
                                    store.defer(record.eventId, System.currentTimeMillis() + ACK_TIMEOUT_MS)
                                    lastConnectionError = null
                                } catch (error: Exception) {
                                    lastConnectionError = "Publish成功後の保存失敗: ${error.message}"
                                }
                            }
                        }

                        override fun onError(reason: ErrorInfo?) {
                            worker.execute {
                                inFlightPublishes.remove(record.eventId)
                                val detail = reason?.message ?: reason?.toString() ?: "unknown"
                                lastConnectionError = "Ably publish failed: $detail"
                                retry.onPublishFailure(record, System.currentTimeMillis())
                            }
                        }
                    })
                } catch (error: Exception) {
                    inFlightPublishes.remove(record.eventId)
                    lastConnectionError = "Ably publish failed: ${error.message ?: error.javaClass.simpleName}"
                    retry.onPublishFailure(record, System.currentTimeMillis())
                }
            }
        } catch (error: Exception) {
            lastConnectionError = "Outbox error: ${error.message ?: error.javaClass.simpleName}"
            // Keep the scheduled retry task alive after transient database errors.
        }
    }

    private fun handleReply(command: JSONObject) {
        val service = activeService
        val commandId = command.optString("commandId")
        val result = if (service == null) "android_unavailable" else
            runCatching { service.handleReplyCommand(command) }.getOrDefault("reply_failed")
        publishReplyResult(commandId, result, null)
    }

    private fun publishReplyResult(
        commandId: String,
        status: String,
        reason: String?,
        attempt: Int = 0
    ) {
        if (commandId.isBlank()) return
        val channel = ackChannel ?: return
        val payload = JSONObject()
            .put("commandId", commandId)
            .put("status", status)
            .put("completedAt", System.currentTimeMillis())
            .put("reason", reason ?: JSONObject.NULL)

        try {
            channel.publish("reply.result", payload, object : Callback<PublishResult> {
                override fun onSuccess(result: PublishResult?) = Unit

                override fun onError(error: ErrorInfo?) {
                    worker.execute {
                        lastConnectionError = "返信結果のPublish失敗: ${error?.message ?: error?.toString() ?: "unknown"}"
                        if (attempt < REPLY_RESULT_MAX_RETRIES && activeService != null) {
                            val delay = minOf(30L, 1L shl attempt)
                            worker.schedule({
                                publishReplyResult(commandId, status, reason, attempt + 1)
                            }, delay, TimeUnit.SECONDS)
                        }
                    }
                }
            })
        } catch (error: Exception) {
            lastConnectionError = "返信結果のPublish失敗: ${error.message ?: error.javaClass.simpleName}"
            if (attempt < REPLY_RESULT_MAX_RETRIES && activeService != null) {
                val delay = minOf(30L, 1L shl attempt)
                worker.schedule({
                    publishReplyResult(commandId, status, reason, attempt + 1)
                }, delay, TimeUnit.SECONDS)
            }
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
        channelDiagnostics.clear()
        inFlightPublishes.clear()
    }

    private fun toJson(value: Any?): JSONObject = when (value) {
        is JSONObject -> value
        is String -> runCatching { JSONObject(value) }.getOrElse { JSONObject() }
        is Map<*, *> -> JSONObject(value)
        else -> JSONObject()
    }

    private const val ACK_TIMEOUT_MS = 15_000L
    private const val MAX_ATTEMPTS = 10_000
    private const val REPLY_RESULT_MAX_RETRIES = 5
}
