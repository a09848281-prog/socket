package com.example.notificationbridge

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** AES-GCM storage backed by a non-exportable Android Keystore key. */
class SecureStore(context: Context) {
    private val preferences = context.getSharedPreferences("bridge_secure_v1", Context.MODE_PRIVATE)

    fun put(name: String, value: String) {
        check(preferences.edit().putString(name, encrypt(value)).commit()) {
            "secure_storage_write_failed"
        }
    }

    fun get(name: String): String? {
        val encrypted = preferences.getString(name, null) ?: return null
        return decrypt(encrypted)
    }

    fun remove(name: String) {
        preferences.edit().remove(name).apply()
    }

    /** Encrypt arbitrary local data, including notification outbox payloads, at rest. */
    fun encrypt(value: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + "." +
            Base64.encodeToString(ciphertext, Base64.NO_WRAP)
    }

    fun decrypt(encrypted: String): String {
        val parts = encrypted.split(".", limit = 2)
        require(parts.size == 2) { "secure_storage_corrupt" }
        val iv = Base64.decode(parts[0], Base64.NO_WRAP)
        val ciphertext = Base64.decode(parts[1], Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    private companion object {
        const val KEY_ALIAS = "notification_bridge_device_key_v1"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
