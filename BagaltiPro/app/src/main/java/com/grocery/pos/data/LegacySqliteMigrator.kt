package com.grocery.pos.data

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * مستورد لمرة واحدة يقوم بترحيل بيانات SQLite القديمة (grocery_pos.db) إلى Room (grocery_pos_room.db)
 * عند ترقية المستخدمين من الإصدارات السابقة (v1.4.6 وما قبلها) حتى لا تُفقد أي بيانات.
 */
object LegacySqliteMigrator {
    private const val PREF_FLAG = "legacy_sqlite_migrated_to_room_v4"

    private fun Cursor.optString(col: String, default: String? = null): String? {
        val idx = getColumnIndex(col)
        if (idx < 0 || isNull(idx)) return default
        return getString(idx) ?: default
    }

    private fun Cursor.optLong(col: String, default: Long = 0L): Long {
        val idx = getColumnIndex(col)
        if (idx < 0 || isNull(idx)) return default
        return getLong(idx)
    }

    private fun Cursor.optDouble(col: String, default: Double = 0.0): Double {
        val idx = getColumnIndex(col)
        if (idx < 0 || isNull(idx)) return default
        return getDouble(idx)
    }

    private fun Cursor.optInt(col: String, default: Int = 0): Int {
        val idx = getColumnIndex(col)
        if (idx < 0 || isNull(idx)) return default
        return getInt(idx)
    }

    private fun tableExists(db: SQLiteDatabase, table: String): Boolean {
        db.rawQuery(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
            arrayOf(table),
        ).use { c ->
            return c.moveToFirst()
        }
    }

    suspend fun migrateIfNeeded(context: Context, database: GroceryDatabase) = withContext(Dispatchers.IO) {
        val prefs = context.getSharedPreferences("GroceryPrefs", Context.MODE_PRIVATE)
        if (prefs.getBoolean(PREF_FLAG, false)) return@withContext

        val legacyFile = context.getDatabasePath("grocery_pos.db")
        if (!legacyFile.exists()) {
            prefs.edit().putBoolean(PREF_FLAG, true).apply()
            return@withContext
        }

        val dao = database.groceryDao()
        if (dao.getAllStores().isNotEmpty()) {
            prefs.edit().putBoolean(PREF_FLAG, true).apply()
            return@withContext
        }

        var legacyDb: SQLiteDatabase? = null
        try {
            legacyDb = SQLiteDatabase.openDatabase(legacyFile.path, null, SQLiteDatabase.OPEN_READONLY)

            // 1. Stores / Users (متوافق مع جدول users في الإصدارات السابقة v1 و v2 دون اشتراط أعمدة اختيارية)
            if (tableExists(legacyDb, "users")) {
                legacyDb.rawQuery("SELECT * FROM users", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        val subEnd = c.optLong("subscription_end")
                        val lastActive = c.optLong("last_active_at", 0L)
                        val inferredStart = when {
                            lastActive > 0L -> lastActive
                            subEnd > GroceryDomainRules.DEFAULT_TRIAL_DAYS * GroceryDomainRules.ONE_DAY_MILLIS ->
                                subEnd - (GroceryDomainRules.DEFAULT_TRIAL_DAYS * GroceryDomainRules.ONE_DAY_MILLIS)
                            else -> System.currentTimeMillis()
                        }
                        dao.insertStore(
                            StoreEntity(
                                id = id,
                                storeName = c.optString("store_name", "").orEmpty(),
                                ownerName = c.optString("owner_name", "").orEmpty(),
                                phone = c.optString("phone", "").orEmpty(),
                                passwordHash = c.optString("password", "").orEmpty(),
                                governorate = c.optString("governorate"),
                                district = c.optString("district"),
                                neighborhood = c.optString("neighborhood"),
                                pinCode = c.optString("pin_code", "1234") ?: "1234",
                                subscriptionStart = inferredStart,
                                subscriptionEnd = subEnd,
                                createdAt = inferredStart,
                                role = c.optString("role", "merchant") ?: "merchant",
                                status = c.optString("status", "active") ?: "active",
                                suspensionReason = c.optString("suspension_reason"),
                                lastActiveAt = if (lastActive > 0L) lastActive else inferredStart,
                                deletionWarnedAt = c.optLong("deletion_warned_at", 0L),
                            ),
                        )
                    }
                }
            }

            // 2. Products
            if (tableExists(legacyDb, "products")) {
                legacyDb.rawQuery("SELECT * FROM products", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        dao.insertProduct(
                            ProductEntity(
                                id = id,
                                storeId = c.optLong("store_id"),
                                name = c.optString("name", "").orEmpty(),
                                barcode = c.optString("barcode"),
                                unitType = c.optString("unit_type", "قطعة") ?: "قطعة",
                                costPrice = c.optDouble("cost_price"),
                                salePrice = c.optDouble("sale_price"),
                                quantity = c.optDouble("quantity"),
                                minStock = c.optDouble("min_stock", 5.0),
                                isActive = c.optInt("is_active", 1),
                            ),
                        )
                    }
                }
            }

            // 3. Customers
            if (tableExists(legacyDb, "customers")) {
                legacyDb.rawQuery("SELECT * FROM customers", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        dao.insertCustomer(
                            CustomerEntity(
                                id = id,
                                storeId = c.optLong("store_id"),
                                name = c.optString("name", "").orEmpty(),
                                phone = c.optString("phone"),
                                totalDebt = c.optDouble("total_debt"),
                            ),
                        )
                    }
                }
            }

            // 4. Sales & Items
            if (tableExists(legacyDb, "sales")) {
                legacyDb.rawQuery("SELECT * FROM sales", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        val custIdx = c.getColumnIndex("customer_id")
                        val customerId = if (custIdx >= 0 && !c.isNull(custIdx)) c.getLong(custIdx) else null
                        dao.insertSale(
                            SaleEntity(
                                id = id,
                                storeId = c.optLong("store_id"),
                                customerId = customerId,
                                totalAmount = c.optDouble("total_amount"),
                                paidAmount = c.optDouble("paid_amount"),
                                remainingAmount = c.optDouble("remaining_amount"),
                                paymentType = c.optString("payment_type", "نقداً") ?: "نقداً",
                                createdAt = c.optString("created_at") ?: GroceryDomainRules.formatDateTime(System.currentTimeMillis()),
                            ),
                        )
                    }
                }
            }

            if (tableExists(legacyDb, "sale_items")) {
                val saleItems = mutableListOf<SaleItemEntity>()
                legacyDb.rawQuery("SELECT * FROM sale_items", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        val qty = c.optDouble("qty")
                        val price = c.optDouble("price")
                        saleItems.add(
                            SaleItemEntity(
                                id = id,
                                saleId = c.optLong("sale_id"),
                                productId = c.optLong("product_id"),
                                productName = c.optString("product_name"),
                                qty = qty,
                                price = price,
                                subtotal = qty * price,
                            ),
                        )
                    }
                }
                if (saleItems.isNotEmpty()) dao.insertSaleItems(saleItems)
            }

            // 5. Returns
            if (tableExists(legacyDb, "returns")) {
                legacyDb.rawQuery("SELECT * FROM returns", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        val saleIdx = c.getColumnIndex("sale_id")
                        val custIdx = c.getColumnIndex("customer_id")
                        dao.insertReturn(
                            ReturnEntity(
                                id = id,
                                storeId = c.optLong("store_id"),
                                saleId = if (saleIdx >= 0 && !c.isNull(saleIdx)) c.getLong(saleIdx) else null,
                                customerId = if (custIdx >= 0 && !c.isNull(custIdx)) c.getLong(custIdx) else null,
                                productId = c.optLong("product_id"),
                                qty = c.optDouble("qty"),
                                amount = c.optDouble("amount"),
                                type = c.optString("type", "invoice") ?: "invoice",
                                createdAt = c.optString("created_at") ?: GroceryDomainRules.formatDateTime(System.currentTimeMillis()),
                            ),
                        )
                    }
                }
            }

            // 6. Expenses (optional in v1)
            if (tableExists(legacyDb, "expenses")) {
                legacyDb.rawQuery("SELECT * FROM expenses", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        dao.insertExpense(
                            ExpenseEntity(
                                id = id,
                                storeId = c.optLong("store_id"),
                                title = c.optString("title", "").orEmpty(),
                                category = c.optString("category", "أخرى") ?: "أخرى",
                                amount = c.optDouble("amount"),
                                paymentMethod = c.optString("payment_method", "نقداً") ?: "نقداً",
                                payee = c.optString("payee"),
                                reference = c.optString("reference"),
                                expenseDate = c.optString("expense_date") ?: GroceryDomainRules.formatDateOnly(System.currentTimeMillis()),
                                notes = c.optString("notes"),
                            ),
                        )
                    }
                }
            }

            // 7. Custom Subscription Packages
            if (tableExists(legacyDb, "subscription_packages")) {
                legacyDb.rawQuery("SELECT * FROM subscription_packages", null).use { c ->
                    while (c.moveToNext()) {
                        val id = c.optLong("id")
                        if (id <= 0L) continue
                        dao.insertPackage(
                            SubscriptionPackageEntity(
                                id = id,
                                name = c.optString("name", "").orEmpty(),
                                durationDays = c.optInt("duration_days", 30),
                                price = c.optDouble("price", 0.0),
                                description = c.optString("description"),
                                isActive = c.optInt("is_active", 1),
                            ),
                        )
                    }
                }
            }

            prefs.edit().putBoolean(PREF_FLAG, true).apply()
        } catch (_: Exception) {
            // Do not set PREF_FLAG on error so migration can retry safely if needed
        } finally {
            try {
                legacyDb?.close()
            } catch (_: Exception) {
            }
        }
    }
}
