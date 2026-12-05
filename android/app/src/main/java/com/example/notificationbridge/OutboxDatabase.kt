package com.example.notificationbridge

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/** SQLite-backed durable outbox; events remain until a receiver ACK is received. */
class OutboxDatabase(context: Context) :
    SQLiteOpenHelper(context, "notification_bridge_outbox.db", null, 1), OutboxStore {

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
                failureReason TEXT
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
        // Add explicit migrations here when the schema version changes.
    }

    override fun due(nowEpochMs: Long): List<OutboxRecord> {
        val records = mutableListOf<OutboxRecord>()
        readableDatabase.rawQuery(
            """SELECT eventId,type,payloadJson,createdAtEpochMs,attempts,nextAttemptAtEpochMs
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
                    nextAttemptAtEpochMs = cursor.getLong(5)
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
        }
        writableDatabase.insertWithOnConflict("outbox", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    override fun defer(eventId: String, nextAttemptAtEpochMs: Long) {
        writableDatabase.update(
            "outbox",
            ContentValues().apply { put("nextAttemptAtEpochMs", nextAttemptAtEpochMs) },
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
            },
            "eventId=?",
            arrayOf(eventId)
        )
    }

    fun claimCommand(commandId: String): Boolean {
        val values = ContentValues().apply {
            put("commandId", commandId)
            put("processedAtEpochMs", System.currentTimeMillis())
        }
        return writableDatabase.insertWithOnConflict(
            "processed_commands", null, values, SQLiteDatabase.CONFLICT_IGNORE
        ) != -1L
    }
}
