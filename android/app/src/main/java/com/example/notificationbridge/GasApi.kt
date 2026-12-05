package com.example.notificationbridge

import android.util.Base64
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom

object GasApi {
    fun post(endpoint: String, payload: JSONObject): JSONObject {
        require(endpoint.startsWith("https://")) { "GAS_API_URL must use HTTPS" }
        val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            instanceFollowRedirects = true
            connectTimeout = 15_000
            readTimeout = 20_000
            doOutput = true
            useCaches = false
            setRequestProperty("Content-Type", "text/plain;charset=utf-8")
            setRequestProperty("Accept", "application/json")
        }

        try {
            connection.outputStream.use { output ->
                output.write(payload.toString().toByteArray(StandardCharsets.UTF_8))
            }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.use { input ->
                BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).readText()
            }.orEmpty()
            if (code !in 200..299) throw IllegalStateException("GAS HTTP $code")
            val result = JSONObject(body)
            if (!result.optBoolean("ok")) {
                throw IllegalStateException(result.optString("code", "gas_request_failed"))
            }
            return result
        } finally {
            connection.disconnect()
        }
    }

    fun randomToken(bytes: Int = 32): String {
        val random = ByteArray(bytes)
        SecureRandom().nextBytes(random)
        return Base64.encodeToString(
            random,
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )
    }

    fun sha256(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(StandardCharsets.UTF_8))
        return Base64.encodeToString(digest, Base64.NO_WRAP)
    }
}
