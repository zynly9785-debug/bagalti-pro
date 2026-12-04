package com.grocery.pos

import android.app.Activity
import android.content.Context
import android.content.Intent
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.grocery.pos.data.GroceryDao
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.LegacySqliteMigrator
import com.grocery.pos.data.GroceryDatabase
import com.grocery.pos.data.SubscriptionCheck
import com.grocery.pos.data.SyncQueueEntity
import org.json.JSONObject

class GrocerySessionManager(context: Context) {

    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun getActiveStoreId(): Long {
        val asLong = try {
            prefs.getLong(KEY_STORE_ID_LONG, 0L)
        } catch (_: ClassCastException) {
            0L
        }
        if (asLong > 0L) return asLong
        val asInt = try {
            prefs.getInt(KEY_STORE_ID_INT, 0)
        } catch (_: ClassCastException) {
            0
        }
        return if (asInt > 0) asInt.toLong() else 0L
    }

    fun setActiveSession(storeId: Long, storeName: String, phone: String, status: String) {
        prefs.edit()
            .putLong(KEY_STORE_ID_LONG, storeId)
            .putInt(KEY_STORE_ID_INT, storeId.toInt())
            .putInt(KEY_USER_ID_INT, storeId.toInt())
            .putString(KEY_STORE_NAME, storeName)
            .putString(KEY_LAST_PHONE, phone)
            .putString(KEY_STATUS, status)
            .apply()
    }

    fun getLastPhone(): String = prefs.getString(KEY_LAST_PHONE, "").orEmpty()

    fun getStoreName(): String = prefs.getString(KEY_STORE_NAME, "بقالتي برو").orEmpty().ifBlank { "بقالتي برو" }

    fun isBiometricEnabled(): Boolean = prefs.getBoolean(KEY_BIOMETRIC_ENABLED, false)

    fun setBiometricEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_BIOMETRIC_ENABLED, enabled).apply()
    }

    fun updateAndGetHighWatermarkMillis(): Long {
        val deviceNow = System.currentTimeMillis()
        val storedHigh = prefs.getLong(KEY_TIME_HIGH_WATERMARK, 0L)
        val effective = maxOf(deviceNow, storedHigh)
        if (effective > storedHigh) {
            prefs.edit().putLong(KEY_TIME_HIGH_WATERMARK, effective).apply()
        }
        return effective
    }

    suspend fun evaluateCurrentStoreSubscription(dao: GroceryDao): SubscriptionCheck {
        val storeId = getActiveStoreId()
        val store = if (storeId > 0L) dao.getStoreById(storeId) else null
        val highWatermark = updateAndGetHighWatermarkMillis()
        return GroceryDomainRules.evaluateSubscription(
            store = store,
            deviceNowMillis = System.currentTimeMillis(),
            highWatermarkMillis = highWatermark,
        )
    }

    suspend fun enqueueOfflineSync(
        dao: GroceryDao,
        storeId: Long,
        entityType: String,
        entityId: Long,
        operation: String,
        payload: JSONObject,
    ) {
        dao.enqueueSync(
            SyncQueueEntity(
                storeId = storeId,
                entityType = entityType,
                entityId = entityId,
                operation = operation,
                payloadJson = payload.toString(),
                createdAtMillis = updateAndGetHighWatermarkMillis(),
            ),
        )
    }

    fun clearSession() {
        prefs.edit()
            .remove(KEY_STORE_ID_LONG)
            .remove(KEY_STORE_ID_INT)
            .remove(KEY_USER_ID_INT)
            .apply()
    }

    companion object {
        const val PREFS_NAME = "GroceryPrefs"
        const val KEY_STORE_ID_LONG = "store_id_long"
        const val KEY_STORE_ID_INT = "store_id"
        const val KEY_USER_ID_INT = "user_id"
        const val KEY_STORE_NAME = "store_name"
        const val KEY_LAST_PHONE = "last_phone"
        const val KEY_STATUS = "status"
        const val KEY_BIOMETRIC_ENABLED = "biometric_enabled"
        const val KEY_TIME_HIGH_WATERMARK = "time_high_watermark_ms"

        suspend fun ensureDatabaseReady(context: Context): GroceryDatabase {
            val db = GroceryDatabase.getDatabase(context)
            LegacySqliteMigrator.migrateIfNeeded(context, db)
            return db
        }

        fun bindBottomNavigation(
            activity: Activity,
            nav: BottomNavigationView?,
            selectedItemId: Int,
        ) {
            nav ?: return
            nav.selectedItemId = selectedItemId
            nav.setOnItemSelectedListener { item ->
                if (item.itemId == selectedItemId) return@setOnItemSelectedListener true
                val target = when (item.itemId) {
                    R.id.nav_home -> DashboardActivity::class.java
                    R.id.nav_pos -> PosActivity::class.java
                    R.id.nav_inventory -> InventoryActivity::class.java
                    R.id.nav_customers -> CustomersActivity::class.java
                    R.id.nav_settings -> SettingsActivity::class.java
                    else -> null
                } ?: return@setOnItemSelectedListener false

                val intent = Intent(activity, target)
                intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                activity.startActivity(intent)
                true
            }
        }
    }
}
