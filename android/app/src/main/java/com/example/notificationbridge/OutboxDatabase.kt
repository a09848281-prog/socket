package com.example.notificationbridge

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/** SQLite-backed durable outbox; events remain until a receiver ACK is received. */
class OutboxDatabase(context: Context) :
    SQLiteOpenHelper(context, "notification_bridge_outbox.db", null, 3), OutboxStore {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE outbox (
                eventId TEXT PRIMARY KEY,
                type TEXT NOT NULL,
                payloadJson TEXT NOT NULL,
                createdAtEpochMs INTEGER NOT NULL,
                attempts INTEGER NOT NULL,
                nextAttemptAtEpochMs INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                failureReason TEXT,
                awaitingAck INTEGER NOT NULL DEFAULT 0,
                pushAttempted INTEGER NOT NULL DEFAULT 0
            )""".trimIndent()
        )
        db.execSQL(
            """CREATE TABLE processed_commands (
                commandId TEXT PRIMARY KEY,
                processedAtEpochMs INTEGER NOT NULL
            )""".trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL("ALTER TABLE outbox ADD COLUMN awaitingAck INTEGER NOT NULL DEFAULT 0")
            // Earlier installs did not create the reply idempotency table.
            db.execSQL(
                """CREATE TABLE IF NOT EXISTS processed_commands (
                    commandId TEXT PRIMARY KEY,
                    processedAtEpochMs INTEGER NOT NULL
                )""".trimIndent()
            )
        }
        if (oldVersion < 3) {
            db.execSQL("ALTER TABLE outbox ADD COLUMN pushAttempted INTEGER NOT NULL DEFAULT 0")
        }
    }

    override fun due(nowEpochMs: Long): List<OutboxRecord> {
        // Failed payloads are operational records, not an archive. Prune them after
        // 30 days so a long-running device does not grow the database forever.
        val expiredPendingCutoff = nowEpochMs - MAX_PENDING_AGE_MS
        writableDatabase.update(
            "outbox",
            ContentValues().apply {
                put("status", "failed")
                put("failureReason", "delivery_window_expired")
                put("awaitingAck", 0)
            },
            "status='pending' AND createdAtEpochMs<?",
            arrayOf(expiredPendingCutoff.toString())
        )

        val failedCutoff = nowEpochMs - FAILED_RECORD_RETENTION_MS
        writableDatabase.delete(
            "outbox",
            "status='failed' AND createdAtEpochMs<?",
            arrayOf(failedCutoff.toString())
        )

        val records = mutableListOf<OutboxRecord>()
        readableDatabase.rawQuery(
            """SELECT eventId,type,payloadJson,createdAtEpochMs,attempts,nextAttemptAtEpochMs,awaitingAck,pushAttempted
               FROM outbox WHERE status='pending' AND nextAttemptAtEpochMs<=?
               ORDER BY createdAtEpochMs LIMIT 50""".trimIndent(),
            arrayOf(nowEpochMs.toString())
        ).use { cursor ->
            while (cursor.moveToNext()) {
                records += OutboxRecord(
                    eventId = cursor.getString(0),
                    type = cursor.getString(1),
                    payloadJson = cursor.getString(2),
                    createdAtEpochMs = cursor.getLong(3),
                    attempts = cursor.getInt(4),
                    nextAttemptAtEpochMs = cursor.getLong(5),
                    awaitingAck = cursor.getInt(6) == 1,
                    pushAttempted = cursor.getInt(7) == 1
                )
            }
        }
        return records
    }

    override fun save(record: OutboxRecord) {
        val values = ContentValues().apply {
            put("eventId", record.eventId)
            put("type", record.type)
            put("payloadJson", record.payloadJson)
            put("createdAtEpochMs", record.createdAtEpochMs)
            put("attempts", record.attempts)
            put("nextAttemptAtEpochMs", record.nextAttemptAtEpochMs)
            put("status", "pending")
            putNull("failureReason")
            put("awaitingAck", if (record.awaitingAck) 1 else 0)
            put("pushAttempted", if (record.pushAttempted) 1 else 0)
        }
        writableDatabase.insertWithOnConflict("outbox", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    override fun defer(eventId: String, nextAttemptAtEpochMs: Long) {
        writableDatabase.update(
            "outbox",
            ContentValues().apply {
                put("nextAttemptAtEpochMs", nextAttemptAtEpochMs)
                put("awaitingAck", 1)
            },
            "eventId=? AND status='pending'",
            arrayOf(eventId)
        )
    }

    override fun markPushAttempted(eventId: String) {
        writableDatabase.update(
            "outbox",
            ContentValues().apply { put("pushAttempted", 1) },
            "eventId=? AND status='pending'",
            arrayOf(eventId)
        )
    }

    override fun acknowledge(eventId: String) {
        writableDatabase.delete("outbox", "eventId=?", arrayOf(eventId))
    }

    override fun failPermanently(eventId: String, reason: String) {
        writableDatabase.update(
            "outbox",
            ContentValues().apply {
                put("status", "failed")
                put("failureReason", reason)
                put("awaitingAck", 0)
            },
            "eventId=?",
            arrayOf(eventId)
        )
    }

    fun claimCommand(commandId: String): Boolean {
        // A replay older than the reply lifetime is not useful. Keep a bounded
        // idempotency window while allowing the processed_commands table to age out.
        val cutoff = System.currentTimeMillis() - COMMAND_RETENTION_MS
        writableDatabase.delete(
            "processed_commands",
            "processedAtEpochMs<?",
            arrayOf(cutoff.toString())
        )
        val values = ContentValues().apply {
            put("commandId", commandId)
            put("processedAtEpochMs", System.currentTimeMillis())
        }
        return writableDatabase.insertWithOnConflict(
            "processed_commands", null, values, SQLiteDatabase.CONFLICT_IGNORE
        ) != -1L
    }

    private companion object {
        const val MAX_PENDING_AGE_MS = 7L * 24 * 60 * 60 * 1000
        const val FAILED_RECORD_RETENTION_MS = 30L * 24 * 60 * 60 * 1000
        const val COMMAND_RETENTION_MS = 7L * 24 * 60 * 60 * 1000
    }
}
