package com.grocery.pos.data

import android.content.Context
import com.grocery.pos.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

data class SyncResult(
    val ok: Boolean,
    val message: String,
    val syncedQueueCount: Int = 0,
    val pulledNotificationsCount: Int = 0,
    val pulledOperationsCount: Int = 0,
)

/**
 * مستودع المزامنة السحابية مع Supabase عبر REST API.
 * يقرأ الرابط ومفتاح Anon العام بأمان من BuildConfig (المُمرر أثناء البناء) أو من إعدادات التطبيق
 * دون أي مفاتيح سرية أو قيم ثابتة داخل الكود.
 */
class SupabaseSyncRepository(private val context: Context) {

    private val prefs = context.getSharedPreferences("GroceryPrefs", Context.MODE_PRIVATE)

    private fun resolveSupabaseUrl(): String {
        val runtime = prefs.getString("supabase_url", "")?.trim().orEmpty()
        val built = BuildConfig.SUPABASE_URL.trim()
        return (runtime.ifEmpty { built }).trimEnd('/')
    }

    private fun resolveSupabaseAnonKey(): String {
        val runtime = prefs.getString("supabase_anon_key", "")?.trim().orEmpty()
        val built = BuildConfig.SUPABASE_ANON_KEY.trim()
        return runtime.ifEmpty { built }
    }

    fun isConfigured(): Boolean = resolveSupabaseUrl().startsWith("http") && resolveSupabaseAnonKey().isNotBlank()

    fun saveCloudCredentials(url: String, anonKey: String) {
        prefs.edit()
            .putString("supabase_url", url.trim().trimEnd('/'))
            .putString("supabase_anon_key", anonKey.trim())
            .apply()
    }

    suspend fun synchronizeStoreData(storeId: Long, dao: GroceryDao): SyncResult = withContext(Dispatchers.IO) {
        if (!isConfigured()) {
            return@withContext SyncResult(
                ok = false,
                message = "العمل محلياً فقط: إعدادات Supabase غير مضافة في هذه النسخة (SUPABASE_URL / SUPABASE_ANON_KEY).",
            )
        }

        val store = dao.getStoreById(storeId)
            ?: return@withContext SyncResult(ok = false, message = "لم يتم العثور على بيانات المتجر المحلي.")

        try {
            // 1. سحب آخر حالة للمتجر من السحابة لتثبيت تاريخ البداية الأصلي ومنع تجاوز انتهاء الاشتراك بعد إعادة التثبيت
            val remoteStore = fetchRemoteStoreByPhone(store.phone)
            var activeCloudStoreId = store.cloudStoreId
            if (remoteStore != null) {
                activeCloudStoreId = remoteStore.optString("id").takeIf { it.isNotBlank() } ?: activeCloudStoreId
                val remoteCreatedAt = parseIsoOrMillis(remoteStore.opt("created_at"), store.createdAt)
                val remoteSubEnd = parseIsoOrMillis(remoteStore.opt("subscription_end"), store.subscriptionEnd)
                val remoteStatus = remoteStore.optString("status", store.status).ifBlank { store.status }
                val remoteReason = remoteStore.optString("suspension_reason", "").takeIf { it.isNotBlank() && it != "null" }

                val anchoredCreated = if (store.createdAt > 0L && remoteCreatedAt > 0L) minOf(store.createdAt, remoteCreatedAt) else maxOf(store.createdAt, remoteCreatedAt)
                val anchoredSubStart = if (store.subscriptionStart > 0L) minOf(store.subscriptionStart, anchoredCreated) else anchoredCreated

                dao.updateStore(
                    store.copy(
                        createdAt = anchoredCreated,
                        subscriptionStart = anchoredSubStart,
                        subscriptionEnd = if (remoteSubEnd > 0L) remoteSubEnd else store.subscriptionEnd,
                        status = remoteStatus,
                        suspensionReason = remoteReason,
                        cloudStoreId = activeCloudStoreId,
                        isSynced = 1,
                    ),
                )
            } else {
                // رفع ملف المتجر إن لم يكن موجوداً بعد
                val payload = JSONObject().apply {
                    put("local_store_id", store.id.toString())
                    put("store_name", store.storeName)
                    put("owner_name", store.ownerName)
                    put("phone", store.phone)
                    put("governorate", store.governorate ?: "")
                    put("district", store.district ?: "")
                    put("neighborhood", store.neighborhood ?: "")
                    put("status", store.status)
                    put("subscription_end", toIsoUtc(store.subscriptionEnd))
                    put("created_at", toIsoUtc(store.createdAt))
                    put("last_active_at", toIsoUtc(store.lastActiveAt))
                }
                val (code, body) = executeRequest("POST", "/rest/v1/stores", payload.toString(), prefer = "resolution=merge-duplicates,return=representation")
                if (code in 200..299 && body.trim().startsWith("[")) {
                    val arr = JSONArray(body)
                    if (arr.length() > 0) {
                        activeCloudStoreId = arr.getJSONObject(0).optString("id").takeIf { it.isNotBlank() } ?: activeCloudStoreId
                        dao.updateStore(store.copy(cloudStoreId = activeCloudStoreId, isSynced = 1))
                    }
                }
            }

            // 2. تصريف طابور العمليات المؤجلة أثناء انقطاع الإنترنت (للمزامنة بين الهاتفين)
            var flushed = 0
            val pending = dao.getPendingSyncItems(storeId)
            for (item in pending) {
                val pushed = pushQueuedItem(item, activeCloudStoreId)
                if (pushed) {
                    dao.deleteSyncItem(item.id)
                    flushed++
                } else {
                    dao.markSyncItemFailed(item.id, "تعذر الإرسال السحابي وسيعاد لاحقاً")
                }
            }

            // 3. سحب إشعارات الإدارة (من store_notifications أو ترحيل subscription_packages)
            val pulledNotifications = syncStoreNotifications(storeId, activeCloudStoreId, dao)

            // 4. سحب تحديثات المنتجات والعملاء والمبيعات والمشتريات من الأجهزة الأخرى لنفس الحساب
            val pulledOps = if (!activeCloudStoreId.isNullOrBlank()) {
                pullCloudStoreOperations(storeId, activeCloudStoreId, dao)
            } else {
                0
            }

            return@withContext SyncResult(
                ok = true,
                message = "تمت المزامنة السحابية بنجاح.",
                syncedQueueCount = flushed,
                pulledNotificationsCount = pulledNotifications,
                pulledOperationsCount = pulledOps,
            )
        } catch (ex: Exception) {
            return@withContext SyncResult(
                ok = false,
                message = ex.message ?: "تعذر إتمام المزامنة السحابية.",
            )
        }
    }

    suspend fun loginOrRecoverStoreFromCloud(
        phone: String,
        password: String,
        dao: GroceryDao,
    ): StoreEntity? = withContext(Dispatchers.IO) {
        if (!isConfigured()) return@withContext null
        val remote = fetchRemoteStoreByPhone(phone) ?: return@withContext null
        val remotePassword = remote.optString("password", "").ifBlank { remote.optString("password_hash", "") }
        if (remotePassword.isNotBlank() && remotePassword != password) {
            return@withContext null
        }

        val now = System.currentTimeMillis()
        val createdAt = parseIsoOrMillis(remote.opt("created_at"), now)
        val subEnd = parseIsoOrMillis(remote.opt("subscription_end"), createdAt + GroceryDomainRules.DEFAULT_TRIAL_DAYS * GroceryDomainRules.ONE_DAY_MILLIS)
        val lastActive = parseIsoOrMillis(remote.opt("last_active_at"), now)
        val cloudId = remote.optString("id").takeIf { it.isNotBlank() && it != "null" }

        val existing = dao.getStoreByPhone(phone.trim())
        val target = if (existing != null) {
            existing.copy(
                storeName = remote.optString("store_name", existing.storeName).ifBlank { existing.storeName },
                ownerName = remote.optString("owner_name", existing.ownerName).ifBlank { existing.ownerName },
                passwordHash = if (remotePassword.isNotBlank()) remotePassword else existing.passwordHash,
                subscriptionStart = minOf(existing.subscriptionStart.takeIf { it > 0L } ?: createdAt, createdAt),
                subscriptionEnd = if (subEnd > 0L) subEnd else existing.subscriptionEnd,
                createdAt = minOf(existing.createdAt.takeIf { it > 0L } ?: createdAt, createdAt),
                status = remote.optString("status", existing.status).ifBlank { existing.status },
                suspensionReason = remote.optString("suspension_reason", "").takeIf { it.isNotBlank() && it != "null" },
                cloudStoreId = cloudId ?: existing.cloudStoreId,
                lastActiveAt = maxOf(existing.lastActiveAt, lastActive),
                isSynced = 1,
            )
        } else {
            StoreEntity(
                storeName = remote.optString("store_name", "بقالتي برو").ifBlank { "بقالتي برو" },
                ownerName = remote.optString("owner_name", "صاحب المتجر").ifBlank { "صاحب المتجر" },
                phone = phone.trim(),
                passwordHash = password,
                governorate = remote.optString("governorate", "").takeIf { it.isNotBlank() && it != "null" },
                district = remote.optString("district", "").takeIf { it.isNotBlank() && it != "null" },
                neighborhood = remote.optString("neighborhood", "").takeIf { it.isNotBlank() && it != "null" },
                subscriptionStart = createdAt,
                subscriptionEnd = subEnd,
                createdAt = createdAt,
                status = remote.optString("status", "active").ifBlank { "active" },
                suspensionReason = remote.optString("suspension_reason", "").takeIf { it.isNotBlank() && it != "null" },
                lastActiveAt = lastActive,
                cloudStoreId = cloudId,
                isSynced = 1,
            )
        }

        val storeId = if (existing != null) {
            dao.updateStore(target)
            target.id
        } else {
            dao.insertStore(target)
        }
        val saved = dao.getStoreById(storeId) ?: target.copy(id = storeId)
        if (!cloudId.isNullOrBlank()) {
            pullCloudStoreOperations(storeId, cloudId, dao)
            syncStoreNotifications(storeId, cloudId, dao)
        }
        saved
    }

    suspend fun pushOwnerStoreUpdate(store: StoreEntity): Boolean = withContext(Dispatchers.IO) {
        if (!isConfigured()) return@withContext false
        val cloudId = store.cloudStoreId ?: fetchRemoteStoreByPhone(store.phone)?.optString("id")?.takeIf { it.isNotBlank() }
            ?: return@withContext false
        val encoded = URLEncoder.encode(cloudId, "UTF-8")
        val payload = JSONObject().apply {
            put("subscription_end", toIsoUtc(store.subscriptionEnd))
            put("status", store.status)
            if (store.suspensionReason.isNullOrBlank()) {
                put("suspension_reason", JSONObject.NULL)
            } else {
                put("suspension_reason", store.suspensionReason)
            }
        }
        val (code, _) = executeRequest("PATCH", "/rest/v1/stores?id=eq.$encoded", payload.toString())
        code in 200..299
    }

    suspend fun pushOwnerNotification(store: StoreEntity, title: String, message: String, kind: String = "message"): Boolean = withContext(Dispatchers.IO) {
        if (!isConfigured()) return@withContext false
        val cloudId = store.cloudStoreId ?: fetchRemoteStoreByPhone(store.phone)?.optString("id")?.takeIf { it.isNotBlank() }
            ?: return@withContext false
        val payload = JSONObject().apply {
            put("store_id", cloudId)
            put("title", title)
            put("message", message)
            put("kind", kind)
            put("sender", "إدارة بقالتي برو")
        }
        val (code, _) = executeRequest("POST", "/rest/v1/store_notifications", payload.toString())
        code in 200..299
    }

    suspend fun syncStoreNotifications(storeId: Long, cloudStoreId: String?, dao: GroceryDao): Int = withContext(Dispatchers.IO) {
        if (!isConfigured()) return@withContext 0
        var inserted = 0

        if (!cloudStoreId.isNullOrBlank()) {
            val encodedId = URLEncoder.encode(cloudStoreId, "UTF-8")
            val (code, body) = executeRequest(
                "GET",
                "/rest/v1/store_notifications?store_id=eq.$encodedId&order=created_at.desc",
            )
            if (code in 200..299 && body.trim().startsWith("[")) {
                val arr = JSONArray(body)
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val cid = obj.optString("id")
                    if (cid.isNotBlank() && dao.getNotificationByCloudId(storeId, cid) == null) {
                        val createdStr = obj.optString("created_at", GroceryDomainRules.formatDateTime(System.currentTimeMillis()))
                        dao.insertNotification(
                            StoreNotificationEntity(
                                storeId = storeId,
                                cloudId = cid,
                                cloudStoreId = cloudStoreId,
                                title = obj.optString("title", "رسالة من إدارة التطبيق"),
                                message = obj.optString("message", ""),
                                kind = obj.optString("kind", "message"),
                                sender = obj.optString("sender", "إدارة بقالتي برو"),
                                isRead = if (obj.isNull("read_at")) 0 else 1,
                                readAt = if (obj.isNull("read_at")) null else obj.optString("read_at"),
                                createdAt = createdStr,
                                createdAtMillis = parseIsoOrMillis(obj.opt("created_at"), System.currentTimeMillis()),
                            ),
                        )
                        inserted++
                    }
                }
            }
        }

        // Fallback relay messages stored inside subscription_packages (__BAGALATI_ADMIN_MSG__)
        val (pkgCode, pkgBody) = executeRequest(
            "GET",
            "/rest/v1/subscription_packages?is_active=eq.true&order=created_at.desc",
        )
        if (pkgCode in 200..299 && pkgBody.trim().startsWith("[")) {
            val arr = JSONArray(pkgBody)
            for (i in 0 until arr.length()) {
                val row = arr.optJSONObject(i) ?: continue
                val name = row.optString("name", "")
                val desc = row.optString("description", "")
                if (!name.startsWith("__BAGALATI_ADMIN_MSG__") && !desc.contains("__bagalati_msg")) continue
                val parsed = try { JSONObject(desc) } catch (_: Exception) { null } ?: continue
                if (parsed.optInt("__bagalati_msg", 0) != 1) continue
                val scope = parsed.optString("scope", "store")
                val targetId = parsed.optString("target_store_id", "")
                if (scope == "store" && !cloudStoreId.isNullOrBlank() && targetId != cloudStoreId) continue
                val relayCloudId = "pkg:${row.optString("id")}"
                if (dao.getNotificationByCloudId(storeId, relayCloudId) == null) {
                    val createdAt = parsed.optString("created_at", row.optString("created_at", ""))
                    dao.insertNotification(
                        StoreNotificationEntity(
                            storeId = storeId,
                            cloudId = relayCloudId,
                            cloudStoreId = cloudStoreId,
                            title = parsed.optString("title", "رسالة من إدارة التطبيق"),
                            message = parsed.optString("message", ""),
                            kind = parsed.optString("kind", "message"),
                            sender = parsed.optString("sender", "إدارة بقالتي برو"),
                            isRead = 0,
                            createdAt = createdAt.ifBlank { GroceryDomainRules.formatDateTime(System.currentTimeMillis()) },
                            createdAtMillis = parseIsoOrMillis(createdAt, System.currentTimeMillis()),
                        ),
                    )
                    inserted++
                }
            }
        }
        inserted
    }

    suspend fun uploadApkToSupabaseStorage(apkFile: File, versionTag: String, bearerOverride: String? = null): String? = withContext(Dispatchers.IO) {
        if (!isConfigured() || !apkFile.exists()) return@withContext null
        val urlBase = resolveSupabaseUrl()
        val key = resolveSupabaseAnonKey()
        val authToken = bearerOverride?.takeIf { it.isNotBlank() } ?: key
        try {
            val uploadUrl = URL("$urlBase/storage/v1/object/APK/baqalaty-pro-$versionTag.apk")
            val conn = (uploadUrl.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15000
                readTimeout = 30000
                setRequestProperty("Content-Type", "application/vnd.android.package-archive")
                setRequestProperty("x-upsert", "true")
                setRequestProperty("apikey", key)
                setRequestProperty("Authorization", "Bearer $authToken")
                doOutput = true
            }
            apkFile.inputStream().use { input ->
                conn.outputStream.use { output -> input.copyTo(output) }
            }
            if (conn.responseCode in 200..299) {
                "$urlBase/storage/v1/object/public/APK/baqalaty-pro-$versionTag.apk"
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun fetchRemoteStoreByPhone(phone: String): JSONObject? {
        val cleanPhone = phone.trim()
        if (cleanPhone.isEmpty()) return null
        val encoded = URLEncoder.encode(cleanPhone, "UTF-8")
        val (code, body) = executeRequest("GET", "/rest/v1/stores?phone=eq.$encoded&limit=1")
        if (code in 200..299 && body.trim().startsWith("[")) {
            val arr = JSONArray(body)
            if (arr.length() > 0) return arr.optJSONObject(0)
        }
        return null
    }

    private fun pushQueuedItem(item: SyncQueueEntity, cloudStoreId: String?): Boolean {
        val endpoint = when (item.entityType) {
            "product" -> "/rest/v1/products"
            "purchase" -> "/rest/v1/purchases"
            "customer" -> "/rest/v1/customers"
            "customer_payment" -> "/rest/v1/customer_payments"
            "sale" -> "/rest/v1/sales"
            "return" -> "/rest/v1/returns"
            "expense" -> "/rest/v1/expenses"
            "notification" -> "/rest/v1/store_notifications"
            else -> return true
        }
        val payload = try { JSONObject(item.payloadJson) } catch (_: Exception) { JSONObject() }
        if (!cloudStoreId.isNullOrBlank() && !payload.has("store_id")) {
            payload.put("store_id", cloudStoreId)
        }
        val (code, _) = executeRequest("POST", endpoint, payload.toString(), prefer = "resolution=merge-duplicates")
        return code in 200..299
    }

    private suspend fun pullCloudStoreOperations(storeId: Long, cloudStoreId: String, dao: GroceryDao): Int {
        var count = 0
        val encodedStore = URLEncoder.encode(cloudStoreId, "UTF-8")

        // Pull cloud products into Room without duplicating existing barcodes/names
        val (pCode, pBody) = executeRequest("GET", "/rest/v1/products?store_id=eq.$encodedStore")
        if (pCode in 200..299 && pBody.trim().startsWith("[")) {
            val existing = dao.getActiveProducts(storeId)
            val arr = JSONArray(pBody)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val name = obj.optString("name", "").trim()
                val barcode = obj.optString("barcode", "").takeIf { it.isNotBlank() && it != "null" }
                if (name.isEmpty()) continue
                val match = existing.firstOrNull {
                    (barcode != null && GroceryDomainRules.areBarcodesEquivalent(it.barcode, barcode)) || it.name == name
                }
                if (match == null) {
                    dao.insertProduct(
                        ProductEntity(
                            storeId = storeId,
                            name = name,
                            barcode = barcode,
                            unitType = obj.optString("unit_type", "قطعة"),
                            costPrice = obj.optDouble("cost_price", 0.0),
                            salePrice = obj.optDouble("sale_price", 0.0),
                            quantity = obj.optDouble("quantity", 0.0),
                            minStock = obj.optDouble("min_stock", 5.0),
                            isActive = obj.optInt("is_active", 1),
                            isSynced = 1,
                        ),
                    )
                    count++
                }
            }
        }

        // Pull cloud customers without duplicating
        val (cCode, cBody) = executeRequest("GET", "/rest/v1/customers?store_id=eq.$encodedStore")
        if (cCode in 200..299 && cBody.trim().startsWith("[")) {
            val existingCust = dao.getCustomers(storeId)
            val arr = JSONArray(cBody)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val name = obj.optString("name", "").trim()
                val phone = obj.optString("phone", "").takeIf { it.isNotBlank() && it != "null" }
                if (name.isEmpty()) continue
                val match = existingCust.firstOrNull { it.name == name && (phone == null || it.phone == phone) }
                if (match == null) {
                    dao.insertCustomer(
                        CustomerEntity(
                            storeId = storeId,
                            name = name,
                            phone = phone,
                            totalDebt = obj.optDouble("total_debt", 0.0),
                            creditLimit = obj.optDouble("credit_limit", 100000.0),
                            status = obj.optString("status", "active"),
                            isSynced = 1,
                        ),
                    )
                    count++
                }
            }
        }
        return count
    }

    private fun executeRequest(
        method: String,
        path: String,
        body: String? = null,
        prefer: String? = null,
    ): Pair<Int, String> {
        val urlBase = resolveSupabaseUrl()
        val key = resolveSupabaseAnonKey()
        val conn = (URL("$urlBase$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 12000
            readTimeout = 15000
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("apikey", key)
            setRequestProperty("Authorization", "Bearer $key")
            if (!prefer.isNullOrBlank()) {
                setRequestProperty("Prefer", prefer)
            }
            if (body != null) {
                doOutput = true
            }
        }
        return try {
            if (body != null) {
                conn.outputStream.use { os -> os.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            code to text
        } catch (ex: Exception) {
            -1 to (ex.message ?: "")
        } finally {
            conn.disconnect()
        }
    }

    private fun parseIsoOrMillis(raw: Any?, fallback: Long): Long {
        when (raw) {
            is Number -> return raw.toLong()
            is String -> {
                val trimmed = raw.trim()
                trimmed.toLongOrNull()?.let { return it }
                val formats = arrayOf(
                    "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
                    "yyyy-MM-dd'T'HH:mm:ss'Z'",
                    "yyyy-MM-dd'T'HH:mm:ss",
                    "yyyy-MM-dd HH:mm:ss",
                )
                for (fmt in formats) {
                    try {
                        val sdf = SimpleDateFormat(fmt, Locale.US).apply {
                            timeZone = TimeZone.getTimeZone("UTC")
                        }
                        val parsed = sdf.parse(trimmed)
                        if (parsed != null) return parsed.time
                    } catch (_: Exception) {
                    }
                }
            }
        }
        return fallback
    }

    private fun toIsoUtc(millis: Long): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(java.util.Date(millis))
    }
}
