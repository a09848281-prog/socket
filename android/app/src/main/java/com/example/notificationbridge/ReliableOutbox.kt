package com.example.notificationbridge

import kotlin.math.min
import kotlin.random.Random

data class OutboxRecord(
    val eventId: String,
    val type: String,
    val payloadJson: String,
    val createdAtEpochMs: Long,
    val attempts: Int = 0,
    val nextAttemptAtEpochMs: Long = createdAtEpochMs,
    val awaitingAck: Boolean = false,
    val pushAttempted: Boolean = false
)

interface OutboxStore {
    fun due(nowEpochMs: Long): List<OutboxRecord>
    fun save(record: OutboxRecord)
    fun defer(eventId: String, nextAttemptAtEpochMs: Long)
    fun markPushAttempted(eventId: String)
    fun acknowledge(eventId: String)
    fun failPermanently(eventId: String, reason: String)
}

/** Keeps an event until an ACK, with bounded exponential backoff after failures/timeouts. */
class ReliableOutbox(private val store: OutboxStore, private val maxAttempts: Int = 10_000) {
    fun enqueue(record: OutboxRecord) = store.save(record)

    fun onPublishFailure(record: OutboxRecord, nowEpochMs: Long) {
        scheduleRetry(record, nowEpochMs, "publish_failed")
    }

    fun onAcknowledgementTimeout(record: OutboxRecord, nowEpochMs: Long) {
        scheduleRetry(record, nowEpochMs, "ack_timeout")
    }

    private fun scheduleRetry(record: OutboxRecord, nowEpochMs: Long, reason: String) {
        val nextAttempt = record.attempts + 1
        if (nextAttempt >= maxAttempts) {
            store.failPermanently(record.eventId, "retry_budget_exhausted:$reason")
            return
        }
        val shift = min(nextAttempt - 1, 6)
        val capMs = min(60_000L, 1_000L shl shift)
        val delayMs = Random.nextLong(0, capMs + 1)
        store.save(
            record.copy(
                attempts = nextAttempt,
                nextAttemptAtEpochMs = nowEpochMs + delayMs,
                awaitingAck = false
            )
        )
    }

    fun onAcknowledgement(eventId: String) = store.acknowledge(eventId)
}
