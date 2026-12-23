package org.familyfinance.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class Vault @JvmOverloads constructor(
    c: Context,
    filename: String = "dashboard.v1",
    alias: String = "finance-cache-v1"
) {
    private val file: AtomicFile
    private val alias: String

    init {
        file = AtomicFile(File(c.getNoBackupFilesDir(), filename))
        this.alias = alias
    }

    @Throws(Exception::class)
    fun read(): JSONObject {
        if (!file.getBaseFile().exists()) return JSONObject()
        val b = file.readFully()
        if (b.size < 28 || b.size > 512000) throw IOException()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12))
        return JSONObject(String(cipher.doFinal(b, 12, b.size - 12), StandardCharsets.UTF_8))
    }

    @Throws(Exception::class)
    fun save(o: JSONObject) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = cipher.getIV()
        val encrypted = cipher.doFinal(o.toString().toByteArray(StandardCharsets.UTF_8))
        if (iv.size != 12) throw IOException()
        val stream = file.startWrite()
        try {
            stream.write(iv)
            stream.write(encrypted)
            file.finishWrite(stream)
        } catch (e: IOException) {
            file.failWrite(stream)
            throw e
        }
    }

    @Throws(Exception::class)
    fun clear() {
        val store: KeyStore = store()
        store.deleteEntry(alias)
        file.delete()
    }

    @Throws(Exception::class)
    private fun key(): SecretKey? {
        val k = store().getKey(alias, null) as SecretKey?
        if (k != null) return k
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()
        )
        return g.generateKey()
    }

    companion object {
        @Throws(Exception::class)
        private fun store(): KeyStore {
            val s = KeyStore.getInstance("AndroidKeyStore")
            s.load(null)
            return s
        }
    }
}
