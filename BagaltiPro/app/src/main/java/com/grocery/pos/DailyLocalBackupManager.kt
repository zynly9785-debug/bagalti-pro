package com.grocery.pos

import android.content.Context
import android.os.Environment
import android.os.Handler
import android.os.Looper
import com.grocery.pos.data.CustomerEntity
import com.grocery.pos.data.ExpenseEntity
import com.grocery.pos.data.GroceryDatabase
import com.grocery.pos.data.ProductEntity
import com.grocery.pos.data.SaleEntity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * مدير النسخ المحلي التلقائي اليومي (الساعة 12:00 منتصف الليل) فوق قاعدة Room
 * يحفظ ملفاً واحداً لكل يوم باسم بقالتي_برو_YYYY-MM-DD.json بدون تكرار.
 */
class DailyLocalBackupManager(context: Context) {

    private val appContext = context.applicationContext
    private val database = GroceryDatabase.getDatabase(appContext)
    private val dao = database.groceryDao()

    data class RestoreResult(
        val filesCount: Int,
        val totalRowsRestored: Int,
    )

    fun getBackupDirectory(): File {
        val publicDocs = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
        val target = File(publicDocs, BACKUP_FOLDER_NAME)
        if ((target.exists() || target.mkdirs()) && target.canWrite()) {
            return target
        }
        val appDocs = appContext.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)
        val fallback = File(appDocs ?: appContext.filesDir, BACKUP_FOLDER_NAME)
        if (!fallback.exists()) fallback.mkdirs()
        return fallback
    }

    fun startMidnightScheduler(storeId: Long) {
        synchronized(LOCK) {
            CoroutineScope(Dispatchers.IO).launch {
                ensureTodayBackup(storeId, "startup")
            }
            scheduleNextMidnight(storeId)
        }
    }

    private fun scheduleNextMidnight(storeId: Long) {
        if (midnightHandler == null) {
            midnightHandler = Handler(Looper.getMainLooper())
        }
        midnightRunnable?.let { midnightHandler?.removeCallbacks(it) }

        val now = Calendar.getInstance()
        val nextMidnight = Calendar.getInstance().apply {
            add(Calendar.DAY_OF_MONTH, 1)
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 100)
        }
        val delayMs = maxOf(1000L, nextMidnight.timeInMillis - now.timeInMillis)
        val runnable = Runnable {
            CoroutineScope(Dispatchers.IO).launch {
                ensureTodayBackup(storeId, "midnight")
            }
            scheduleNextMidnight(storeId)
        }
        midnightRunnable = runnable
        midnightHandler?.postDelayed(runnable, delayMs)
    }

    suspend fun ensureTodayBackup(storeId: Long, source: String): File {
        val dateKey = todayDateKey()
        val file = File(getBackupDirectory(), "$FILE_PREFIX$dateKey.json")
        if (file.exists() && source != "manual") return file

        val payload = buildRoomBackupJson(dateKey, storeId, source)
        file.writeText(payload.toString(2), StandardCharsets.UTF_8)
        return file
    }

    suspend fun restoreAllLocalBackups(storeId: Long): RestoreResult {
        val dir = getBackupDirectory()
        val files = dir.listFiles { _, name -> name != null && name.endsWith(".json") }
            ?: throw IllegalStateException("لا توجد ملفات نسخ احتياطي محلي في مجلد «$BACKUP_FOLDER_NAME»")
        if (files.isEmpty()) {
            throw IllegalStateException("لا توجد ملفات نسخ احتياطي محلي في مجلد «$BACKUP_FOLDER_NAME»")
        }

        files.sortBy { it.name }
        var filesCount = 0
        var totalRows = 0

        for (file in files) {
            val content = file.readText(StandardCharsets.UTF_8).trim()
            if (content.isEmpty()) continue
            val root = JSONObject(content)
            val snapshot = root.optJSONObject("database_snapshot") ?: root.optJSONObject("data") ?: continue
            filesCount++

            val productsArr = snapshot.optJSONArray("products")
            if (productsArr != null) {
                val existing = dao.getActiveProducts(storeId)
                for (i in 0 until productsArr.length()) {
                    val o = productsArr.optJSONObject(i) ?: continue
                    val name = o.optString("name", "").trim()
                    val barcode = o.optString("barcode", "").takeIf { it.isNotBlank() && it != "null" }
                    if (name.isEmpty()) continue
                    val exists = existing.any { it.name == name || (barcode != null && it.barcode == barcode) }
                    if (!exists) {
                        dao.insertProduct(
                            ProductEntity(
                                storeId = storeId,
                                name = name,
                                barcode = barcode,
                                unitType = o.optString("unitType", o.optString("unit_type", "قطعة")),
                                costPrice = o.optDouble("costPrice", o.optDouble("cost_price", 0.0)),
                                salePrice = o.optDouble("salePrice", o.optDouble("sale_price", 0.0)),
                                quantity = o.optDouble("quantity", 0.0),
                                minStock = o.optDouble("minStock", o.optDouble("min_stock", 5.0)),
                                isActive = o.optInt("isActive", o.optInt("is_active", 1)),
                            ),
                        )
                        totalRows++
                    }
                }
            }

            val customersArr = snapshot.optJSONArray("customers")
            if (customersArr != null) {
                val existingCust = dao.getCustomers(storeId)
                for (i in 0 until customersArr.length()) {
                    val o = customersArr.optJSONObject(i) ?: continue
                    val name = o.optString("name", "").trim()
                    val phone = o.optString("phone", "").takeIf { it.isNotBlank() && it != "null" }
                    if (name.isEmpty()) continue
                    val exists = existingCust.any { it.name == name && (phone == null || it.phone == phone) }
                    if (!exists) {
                        dao.insertCustomer(
                            CustomerEntity(
                                storeId = storeId,
                                name = name,
                                phone = phone,
                                totalDebt = o.optDouble("totalDebt", o.optDouble("total_debt", 0.0)),
                            ),
                        )
                        totalRows++
                    }
                }
            }

            val expensesArr = snapshot.optJSONArray("expenses")
            if (expensesArr != null) {
                val existingExp = dao.getExpenses(storeId)
                for (i in 0 until expensesArr.length()) {
                    val o = expensesArr.optJSONObject(i) ?: continue
                    val title = o.optString("title", "").trim()
                    val date = o.optString("expenseDate", o.optString("expense_date", ""))
                    val amount = o.optDouble("amount", 0.0)
                    if (title.isEmpty()) continue
                    val exists = existingExp.any { it.title == title && it.expenseDate == date && it.amount == amount }
                    if (!exists) {
                        dao.insertExpense(
                            ExpenseEntity(
                                storeId = storeId,
                                title = title,
                                category = o.optString("category", "أخرى"),
                                amount = amount,
                                paymentMethod = o.optString("paymentMethod", o.optString("payment_method", "نقداً")),
                                payee = o.optString("payee", "").takeIf { it.isNotBlank() },
                                reference = o.optString("reference", "").takeIf { it.isNotBlank() },
                                expenseDate = date.ifBlank { todayDateKey() },
                                notes = o.optString("notes", "").takeIf { it.isNotBlank() },
                            ),
                        )
                        totalRows++
                    }
                }
            }

            val salesArr = snapshot.optJSONArray("sales")
            if (salesArr != null) {
                val existingSales = dao.getSalesByStore(storeId)
                for (i in 0 until salesArr.length()) {
                    val o = salesArr.optJSONObject(i) ?: continue
                    val createdAt = o.optString("createdAt", o.optString("created_at", ""))
                    val totalAmount = o.optDouble("totalAmount", o.optDouble("total_amount", 0.0))
                    val exists = existingSales.any { it.createdAt == createdAt && it.totalAmount == totalAmount }
                    if (!exists && createdAt.isNotEmpty()) {
                        dao.insertSale(
                            SaleEntity(
                                storeId = storeId,
                                totalAmount = totalAmount,
                                paidAmount = o.optDouble("paidAmount", o.optDouble("paid_amount", totalAmount)),
                                remainingAmount = o.optDouble("remainingAmount", o.optDouble("remaining_amount", 0.0)),
                                paymentType = o.optString("paymentType", o.optString("payment_type", "نقداً")),
                                createdAt = createdAt,
                            ),
                        )
                        totalRows++
                    }
                }
            }
        }
        return RestoreResult(filesCount, totalRows)
    }

    private suspend fun buildRoomBackupJson(dateKey: String, storeId: Long, source: String): JSONObject {
        val products = dao.getActiveProducts(storeId)
        val customers = dao.getCustomers(storeId)
        val sales = dao.getSalesByStore(storeId)
        val expenses = dao.getExpenses(storeId)
        val returns = dao.getReturns(storeId)
        val purchases = dao.getPurchasesByStore(storeId)

        val snapshot = JSONObject().apply {
            put("products", JSONArray().apply {
                products.forEach { p ->
                    put(JSONObject().apply {
                        put("id", p.id); put("name", p.name); put("barcode", p.barcode ?: "")
                        put("unitType", p.unitType); put("costPrice", p.costPrice)
                        put("salePrice", p.salePrice); put("quantity", p.quantity)
                        put("minStock", p.minStock); put("isActive", p.isActive)
                    })
                }
            })
            put("customers", JSONArray().apply {
                customers.forEach { c ->
                    put(JSONObject().apply {
                        put("id", c.id); put("name", c.name); put("phone", c.phone ?: "")
                        put("totalDebt", c.totalDebt)
                    })
                }
            })
            put("sales", JSONArray().apply {
                sales.forEach { s ->
                    put(JSONObject().apply {
                        put("id", s.id); put("totalAmount", s.totalAmount); put("paidAmount", s.paidAmount)
                        put("remainingAmount", s.remainingAmount); put("paymentType", s.paymentType)
                        put("createdAt", s.createdAt)
                    })
                }
            })
            put("expenses", JSONArray().apply {
                expenses.forEach { e ->
                    put(JSONObject().apply {
                        put("id", e.id); put("title", e.title); put("category", e.category)
                        put("amount", e.amount); put("paymentMethod", e.paymentMethod)
                        put("payee", e.payee ?: ""); put("reference", e.reference ?: "")
                        put("expenseDate", e.expenseDate); put("notes", e.notes ?: "")
                    })
                }
            })
            put("returns_count", returns.size)
            put("purchases_count", purchases.size)
        }

        return JSONObject().apply {
            put("app", BACKUP_FOLDER_NAME)
            put("schema_version", 4)
            put("date", dateKey)
            put("store_id", storeId)
            put("updated_at", nowIso())
            put("rollover_source", source)
            put("database_snapshot", snapshot)
        }
    }

    companion object {
        const val BACKUP_FOLDER_NAME = "بقالتي برو"
        const val FILE_PREFIX = "بقالتي_برو_"
        private val LOCK = Any()
        private var midnightHandler: Handler? = null
        private var midnightRunnable: Runnable? = null

        fun todayDateKey(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        private fun nowIso(): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).format(Date())
    }
}
