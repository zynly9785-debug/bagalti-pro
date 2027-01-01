package com.baqalatypro.pos

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Native Kotlin plugin providing Android Storage Access Framework (SAF)
 * external backup saving with native read-back SHA-256 verification and
 * safe document picking for local restore on Android 10–15+.
 *
 * Requires ZERO broad storage permissions (Scoped Storage compliant).
 */
@CapacitorPlugin(name = "LocalBackupSaf")
class LocalBackupSafPlugin : Plugin() {

    private data class PendingSavePayload(
        val fileName: String,
        val bytes: ByteArray,
        val expectedSha256: String?,
        val mimeType: String,
    )

    companion object {
        private const val MAX_PICK_BYTES = 64 * 1024 * 1024 // 64 MB safety guard
        private const val DEFAULT_MIME = "application/json"
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val pendingSaves = ConcurrentHashMap<String, PendingSavePayload>()

    @PluginMethod
    fun saveBackupFile(call: PluginCall) {
        val rawContent = call.getString("content")
        val rawBase64 = call.getString("base64")
        val bytes: ByteArray = when {
            !rawContent.isNullOrEmpty() -> rawContent.toByteArray(StandardCharsets.UTF_8)
            !rawBase64.isNullOrEmpty() -> try {
                Base64.decode(rawBase64, Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                call.reject("INVALID_PAYLOAD: Invalid base64 backup data", e)
                return
            }
            else -> {
                call.reject("EMPTY_CONTENT: Backup content is required")
                return
            }
        }
        if (bytes.isEmpty()) {
            call.reject("EMPTY_CONTENT: Backup content is empty")
            return
        }

        val fileName = sanitizeFileName(call.getString("fileName") ?: "BaqalatiPro_Rescue_Backup.json")
        val mimeType = call.getString("mimeType")?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_MIME
        val expectedSha256 = call.getString("expectedSha256")?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }

        val act = activity
        if (act == null) {
            call.reject("NO_ACTIVITY: No active Android screen available")
            return
        }

        val cbId = call.callbackId ?: run {
            call.reject("INTERNAL_ERROR: Missing callback id")
            return
        }
        pendingSaves[cbId] = PendingSavePayload(
            fileName = fileName,
            bytes = bytes,
            expectedSha256 = expectedSha256,
            mimeType = mimeType,
        )

        act.runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mimeType
                    putExtra(Intent.EXTRA_TITLE, fileName)
                }
                startActivityForResult(call, intent, "onSaveDocumentResult")
            } catch (e: Exception) {
                pendingSaves.remove(cbId)
                call.reject("PICKER_UNAVAILABLE: Unable to open Android save dialog: ${e.localizedMessage ?: e.javaClass.simpleName}", e)
            }
        }
    }

    @ActivityCallback
    private fun onSaveDocumentResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val cbId = call.callbackId
        val payload = if (cbId != null) pendingSaves.remove(cbId) else null
        if (result == null || result.resultCode != Activity.RESULT_OK) {
            call.resolve(JSObject().put("saved", false).put("cancelled", true))
            return
        }
        val uri: Uri? = result.data?.data
        if (uri == null) {
            call.resolve(JSObject().put("saved", false).put("cancelled", true))
            return
        }
        if (payload == null) {
            call.reject("STATE_LOST: Backup payload was lost before saving")
            return
        }

        executor.execute {
            try {
                val resolver = context.contentResolver
                val writeStream = resolver.openOutputStream(uri, "wt")
                    ?: resolver.openOutputStream(uri, "w")
                    ?: throw IOException("Unable to open destination file stream")
                writeStream.use { out ->
                    out.write(payload.bytes)
                    out.flush()
                }

                // Mandatory read-back verification directly from destination URI
                val readBytes = readUriBytesBounded(uri, payload.bytes.size + 1024 * 1024)
                if (readBytes.isEmpty()) {
                    call.reject("VERIFY_FAILED: Destination file is empty after writing")
                    return@execute
                }
                if (readBytes.size != payload.bytes.size) {
                    call.reject("VERIFY_FAILED: Written size mismatch (expected=${payload.bytes.size}, actual=${readBytes.size})")
                    return@execute
                }
                val actualSha = sha256Hex(readBytes)
                val writtenSha = sha256Hex(payload.bytes)
                if (actualSha != writtenSha) {
                    call.reject("VERIFY_FAILED: Read-back SHA-256 mismatch")
                    return@execute
                }
                if (payload.expectedSha256 != null && actualSha != payload.expectedSha256) {
                    call.reject("VERIFY_FAILED: Expected file SHA-256 mismatch")
                    return@execute
                }

                val meta = queryUriMeta(uri)
                val res = JSObject().apply {
                    put("saved", true)
                    put("cancelled", false)
                    put("verified", true)
                    put("uri", uri.toString())
                    put("displayName", meta.first ?: payload.fileName)
                    put("sizeBytes", if (meta.second > 0) meta.second else readBytes.size.toLong())
                    put("fileSha256", actualSha)
                }
                call.resolve(res)
            } catch (e: IOException) {
                val msg = e.localizedMessage.orEmpty()
                val code = if (msg.contains("ENOSPC", ignoreCase = true) || msg.contains("space", ignoreCase = true)) {
                    "STORAGE_FULL"
                } else {
                    "WRITE_FAILED"
                }
                call.reject("$code: $msg", e)
            } catch (e: SecurityException) {
                call.reject("PERMISSION_DENIED: ${e.localizedMessage ?: "Access denied to destination folder"}", e)
            } catch (e: Exception) {
                call.reject("WRITE_FAILED: ${e.localizedMessage ?: e.javaClass.simpleName}", e)
            }
        }
    }

    @PluginMethod
    fun pickBackupFile(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.reject("NO_ACTIVITY: No active Android screen available")
            return
        }
        act.runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(
                        Intent.EXTRA_MIME_TYPES,
                        arrayOf("application/json", "application/zip", "application/octet-stream", "text/plain"),
                    )
                }
                startActivityForResult(call, intent, "onPickDocumentResult")
            } catch (e: Exception) {
                call.reject("PICKER_UNAVAILABLE: Unable to open Android file picker: ${e.localizedMessage ?: e.javaClass.simpleName}", e)
            }
        }
    }

    @ActivityCallback
    private fun onPickDocumentResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        if (result == null || result.resultCode != Activity.RESULT_OK) {
            call.resolve(JSObject().put("picked", false).put("cancelled", true))
            return
        }
        val uri: Uri? = result.data?.data
        if (uri == null) {
            call.resolve(JSObject().put("picked", false).put("cancelled", true))
            return
        }
        executor.execute {
            try {
                val meta = queryUriMeta(uri)
                if (meta.second > MAX_PICK_BYTES) {
                    call.reject("FILE_TOO_LARGE: Backup file exceeds 64 MB limit")
                    return@execute
                }
                val bytes = readUriBytesBounded(uri, MAX_PICK_BYTES)
                if (bytes.isEmpty()) {
                    call.reject("EMPTY_FILE: Selected file is empty")
                    return@execute
                }
                val displayName = meta.first ?: "backup"
                val mimeType = context.contentResolver.getType(uri) ?: ""
                val isZip = displayName.lowercase().endsWith(".zip") ||
                    mimeType.contains("zip", ignoreCase = true) ||
                    (bytes.size >= 4 && bytes[0] == 0x50.toByte() && bytes[1] == 0x4B.toByte())

                val res = JSObject().apply {
                    put("picked", true)
                    put("cancelled", false)
                    put("uri", uri.toString())
                    put("displayName", displayName)
                    put("sizeBytes", bytes.size.toLong())
                    put("mimeType", mimeType)
                    put("isZip", isZip)
                    put("fileSha256", sha256Hex(bytes))
                    if (isZip) {
                        put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    } else {
                        put("contentText", String(bytes, StandardCharsets.UTF_8))
                    }
                }
                call.resolve(res)
            } catch (e: IOException) {
                call.reject("READ_FAILED: ${e.localizedMessage ?: e.javaClass.simpleName}", e)
            } catch (e: SecurityException) {
                call.reject("PERMISSION_DENIED: ${e.localizedMessage ?: "Access denied to selected file"}", e)
            } catch (e: Exception) {
                call.reject("READ_FAILED: ${e.localizedMessage ?: e.javaClass.simpleName}", e)
            }
        }
    }

    @PluginMethod
    fun getAppSigningInfo(call: PluginCall) {
        try {
            val pm = context.packageManager
            val pkg = context.packageName
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES
            } else {
                @Suppress("DEPRECATION")
                PackageManager.GET_SIGNATURES
            }
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(flags.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(pkg, flags)
            }
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            val certBytes: ByteArray? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val signingInfo = info.signingInfo
                if (signingInfo != null) {
                    if (signingInfo.hasMultipleSigners()) {
                        signingInfo.apkContentsSigners.firstOrNull()?.toByteArray()
                    } else {
                        signingInfo.signingCertificateHistory.lastOrNull()?.toByteArray()
                    }
                } else null
            } else {
                @Suppress("DEPRECATION")
                info.signatures?.firstOrNull()?.toByteArray()
            }
            val sha1 = if (certBytes != null) digestColonHex(certBytes, "SHA-1") else ""
            val sha256 = if (certBytes != null) digestColonHex(certBytes, "SHA-256") else ""
            call.resolve(
                JSObject()
                    .put("packageName", pkg)
                    .put("versionName", info.versionName ?: "")
                    .put("versionCode", versionCode)
                    .put("sha1", sha1)
                    .put("sha256", sha256),
            )
        } catch (e: Exception) {
            call.reject("SIGNING_INFO_FAILED: ${e.localizedMessage ?: e.javaClass.simpleName}", e)
        }
    }

    private fun readUriBytesBounded(uri: Uri, maxBytes: Int): ByteArray {
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw IOException("Unable to open file stream for reading")
        stream.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            var total = 0
            while (true) {
                val read = input.read(buf)
                if (read == -1) break
                total += read
                if (total > maxBytes) {
                    throw IOException("File exceeds maximum allowed size")
                }
                out.write(buf, 0, read)
            }
            return out.toByteArray()
        }
    }

    private fun queryUriMeta(uri: Uri): Pair<String?, Long> {
        var name: String? = null
        var size = -1L
        try {
            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
                }
            }
        } catch (_: Exception) {}
        return Pair(name, size)
    }

    private fun sanitizeFileName(raw: String): String {
        val cleaned = raw.trim().replace(Regex("[\\\\/:*?\"<>|]+"), "_")
        return if (cleaned.isNotEmpty()) cleaned else "BaqalatiPro_Rescue_Backup.json"
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val md = MessageDigest.getInstance("SHA-256")
        val digest = md.digest(bytes)
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) sb.append(String.format("%02x", b))
        return sb.toString()
    }

    private fun digestColonHex(bytes: ByteArray, alg: String): String {
        val md = MessageDigest.getInstance(alg)
        val digest = md.digest(bytes)
        return digest.joinToString(":") { String.format("%02X", it) }
    }

    override fun handleOnDestroy() {
        pendingSaves.clear()
        executor.shutdown()
        super.handleOnDestroy()
    }
}
