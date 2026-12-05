package com.example.notificationbridge

import kotlin.math.min
import kotlin.random.Random

data class OutboxRecord(
    val eventId: String,
    val type: String,
    val payloadJson: String,
    val createdAtEpochMs: Long,
    val attempts: Int = 0,
    val nextAttemptAtEpochMs: Long = createdAtEpochMs
)

interface OutboxStore {
    fun due(nowEpochMs: Long): List<OutboxRecord>
    fun save(record: OutboxRecord)
    fun acknowledge(eventId: String)
    fun failPermanently(eventId: String, reason: String)
}

/** Keeps a record until an ACK, so reconnects can safely redeliver it. */
class ReliableOutbox(private val store: OutboxStore, private val maxAttempts: Int = 10) {
    fun enqueue(record: OutboxRecord) = store.save(record)

    fun onPublishFailure(record: OutboxRecord, nowEpochMs: Long) {
        val nextAttempt = record.attempts + 1
        if (nextAttempt >= maxAttempts) {
            store.failPermanently(record.eventId, "retry_budget_exhausted")
            return
        }
        val capMs = min(60_000L, 1_000L shl min(nextAttempt, 6))
        val fullJitterDelayMs = Random.nextLong(0, capMs + 1)
        store.save(record.copy(attempts = nextAttempt, nextAttemptAtEpochMs = nowEpochMs + fullJitterDelayMs))
    }

    fun onAcknowledgement(eventId: String) = store.acknowledge(eventId)
}
