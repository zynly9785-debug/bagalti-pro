package com.grocery.pos.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Update

@Dao
interface GroceryDao {

    // Stores & Auth
    @Query("SELECT * FROM stores WHERE phone = :phone AND passwordHash = :password LIMIT 1")
    suspend fun getStoreByPhoneAndPassword(phone: String, password: String): StoreEntity?

    @Query("SELECT * FROM stores WHERE phone = :phone LIMIT 1")
    suspend fun getStoreByPhone(phone: String): StoreEntity?

    @Query("SELECT * FROM stores WHERE id = :storeId LIMIT 1")
    suspend fun getStoreById(storeId: Long): StoreEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertStore(store: StoreEntity): Long

    @Update
    suspend fun updateStore(store: StoreEntity)

    @Query("UPDATE stores SET lastActiveAt = :timestamp, deletionWarnedAt = 0 WHERE id = :storeId")
    suspend fun touchStoreActivity(storeId: Long, timestamp: Long = System.currentTimeMillis())

    @Query("UPDATE stores SET deletionWarnedAt = :timestamp WHERE id = :storeId")
    suspend fun markStoreDeletionWarned(storeId: Long, timestamp: Long = System.currentTimeMillis())

    @Query("SELECT * FROM stores ORDER BY id DESC")
    suspend fun getAllStores(): List<StoreEntity>

    @Query("DELETE FROM stores WHERE id = :storeId")
    suspend fun deleteStoreRecord(storeId: Long): Int

    // Products & Inventory
    @Query("SELECT * FROM products WHERE storeId = :storeId AND isActive = 1 ORDER BY name ASC")
    suspend fun getActiveProducts(storeId: Long): List<ProductEntity>

    @Query("SELECT * FROM products WHERE storeId = :storeId AND id = :productId LIMIT 1")
    suspend fun getProductById(storeId: Long, productId: Long): ProductEntity?

    @Query("SELECT * FROM products WHERE storeId = :storeId AND barcode = :barcode AND isActive = 1 LIMIT 1")
    suspend fun getProductByBarcode(storeId: Long, barcode: String): ProductEntity?

    @Query("SELECT * FROM products WHERE storeId = :storeId AND isActive = 1 AND (name LIKE '%' || :query || '%' OR barcode LIKE '%' || :query || '%') ORDER BY name ASC")
    suspend fun searchProducts(storeId: Long, query: String): List<ProductEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertProduct(product: ProductEntity): Long

    @Update
    suspend fun updateProduct(product: ProductEntity)

    @Query("UPDATE products SET isActive = 0, updatedAt = :updatedAt, isSynced = 0 WHERE id = :productId AND storeId = :storeId")
    suspend fun softDeleteProduct(storeId: Long, productId: Long, updatedAt: Long = System.currentTimeMillis())

    @Query("UPDATE products SET quantity = MAX(0.0, quantity - :qty), updatedAt = :updatedAt, isSynced = 0 WHERE id = :productId")
    suspend fun decrementProductQuantity(productId: Long, qty: Double, updatedAt: Long = System.currentTimeMillis())

    @Query("UPDATE products SET quantity = quantity + :qty, costPrice = :newCostPrice, updatedAt = :updatedAt, isSynced = 0 WHERE id = :productId AND storeId = :storeId")
    suspend fun applyPurchaseToProduct(
        storeId: Long,
        productId: Long,
        qty: Double,
        newCostPrice: Double,
        updatedAt: Long = System.currentTimeMillis(),
    )

    @Query("UPDATE products SET quantity = quantity + :qty, updatedAt = :updatedAt, isSynced = 0 WHERE id = :productId AND storeId = :storeId")
    suspend fun incrementProductQuantity(storeId: Long, productId: Long, qty: Double, updatedAt: Long = System.currentTimeMillis())

    // Purchases
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertPurchase(purchase: PurchaseEntity): Long

    @Query("SELECT * FROM purchases WHERE storeId = :storeId ORDER BY id DESC")
    suspend fun getPurchasesByStore(storeId: Long): List<PurchaseEntity>

    @Transaction
    suspend fun recordPurchaseTransaction(purchase: PurchaseEntity): Long {
        val purchaseId = insertPurchase(purchase)
        if (purchase.productId > 0L && purchase.quantity > 0.0) {
            applyPurchaseToProduct(
                storeId = purchase.storeId,
                productId = purchase.productId,
                qty = purchase.quantity,
                newCostPrice = purchase.unitCost,
                updatedAt = purchase.createdAtMillis,
            )
        }
        return purchaseId
    }

    // Customers, Debt & Payment Receipts
    @Query("SELECT * FROM customers WHERE storeId = :storeId ORDER BY name ASC")
    suspend fun getCustomers(storeId: Long): List<CustomerEntity>

    @Query("SELECT * FROM customers WHERE storeId = :storeId AND id = :customerId LIMIT 1")
    suspend fun getCustomerById(storeId: Long, customerId: Long): CustomerEntity?

    @Query("SELECT * FROM customers WHERE storeId = :storeId AND (name LIKE '%' || :query || '%' OR phone LIKE '%' || :query || '%') ORDER BY name ASC")
    suspend fun searchCustomers(storeId: Long, query: String): List<CustomerEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertCustomer(customer: CustomerEntity): Long

    @Update
    suspend fun updateCustomer(customer: CustomerEntity)

    @Query("UPDATE customers SET totalDebt = MAX(0.0, totalDebt + :delta), updatedAt = :updatedAt, isSynced = 0 WHERE id = :customerId AND storeId = :storeId")
    suspend fun updateCustomerDebt(
        storeId: Long,
        customerId: Long,
        delta: Double,
        updatedAt: Long = System.currentTimeMillis(),
    )

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertCustomerPayment(payment: CustomerPaymentEntity): Long

    @Query("SELECT * FROM customer_payments WHERE storeId = :storeId AND customerId = :customerId ORDER BY id DESC")
    suspend fun getCustomerPayments(storeId: Long, customerId: Long): List<CustomerPaymentEntity>

    @Query("SELECT * FROM customer_payments WHERE storeId = :storeId ORDER BY id DESC")
    suspend fun getAllPaymentsByStore(storeId: Long): List<CustomerPaymentEntity>

    @Transaction
    suspend fun recordCustomerPaymentTransaction(payment: CustomerPaymentEntity): Long {
        val paymentId = insertCustomerPayment(payment)
        updateCustomerDebt(
            storeId = payment.storeId,
            customerId = payment.customerId,
            delta = -kotlin.math.max(0.0, payment.amount),
            updatedAt = payment.createdAtMillis,
        )
        return paymentId
    }

    // Sales & Items
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertSale(sale: SaleEntity): Long

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertSaleItems(items: List<SaleItemEntity>)

    @Query("SELECT * FROM sales WHERE storeId = :storeId ORDER BY id DESC")
    suspend fun getSalesByStore(storeId: Long): List<SaleEntity>

    @Query("SELECT * FROM sales WHERE storeId = :storeId AND id = :saleId LIMIT 1")
    suspend fun getSaleById(storeId: Long, saleId: Long): SaleEntity?

    @Query("SELECT * FROM sales WHERE storeId = :storeId AND customerId = :customerId ORDER BY id DESC")
    suspend fun getCustomerSales(storeId: Long, customerId: Long): List<SaleEntity>

    @Query("SELECT * FROM sale_items WHERE saleId = :saleId")
    suspend fun getSaleItems(saleId: Long): List<SaleItemEntity>

    @Query("SELECT si.* FROM sale_items si INNER JOIN sales s ON si.saleId = s.id WHERE s.storeId = :storeId")
    suspend fun getAllSaleItemsForStore(storeId: Long): List<SaleItemEntity>

    @Transaction
    suspend fun completeSaleTransaction(sale: SaleEntity, items: List<SaleItemEntity>): Long {
        val saleId = insertSale(sale)
        if (items.isNotEmpty()) {
            val attached = items.map { it.copy(saleId = saleId) }
            insertSaleItems(attached)
            for (item in attached) {
                if (item.productId > 0L && item.qty > 0.0) {
                    decrementProductQuantity(item.productId, item.qty, sale.createdAtMillis)
                }
            }
        }
        if (sale.customerId != null && sale.remainingAmount > 0.0) {
            updateCustomerDebt(sale.storeId, sale.customerId, sale.remainingAmount, sale.createdAtMillis)
        }
        touchStoreActivity(sale.storeId, sale.createdAtMillis)
        return saleId
    }

    // Returns
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertReturn(returnEntity: ReturnEntity): Long

    @Query("SELECT * FROM returns WHERE storeId = :storeId ORDER BY id DESC")
    suspend fun getReturns(storeId: Long): List<ReturnEntity>

    @Transaction
    suspend fun recordReturnTransaction(returnEntity: ReturnEntity): Long {
        val returnId = insertReturn(returnEntity)
        if (returnEntity.type == "invoice" && returnEntity.productId > 0L && returnEntity.qty > 0.0) {
            incrementProductQuantity(returnEntity.storeId, returnEntity.productId, returnEntity.qty, returnEntity.createdAtMillis)
        }
        if (returnEntity.customerId != null && returnEntity.amount > 0.0) {
            updateCustomerDebt(returnEntity.storeId, returnEntity.customerId, -returnEntity.amount, returnEntity.createdAtMillis)
        }
        return returnId
    }

    // Expenses
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertExpense(expense: ExpenseEntity): Long

    @Update
    suspend fun updateExpense(expense: ExpenseEntity)

    @Query("SELECT * FROM expenses WHERE storeId = :storeId ORDER BY expenseDate DESC, id DESC")
    suspend fun getExpenses(storeId: Long): List<ExpenseEntity>

    @Query("DELETE FROM expenses WHERE id = :expenseId AND storeId = :storeId")
    suspend fun deleteExpense(storeId: Long, expenseId: Long): Int

    // Store Notifications (Admin <-> Store)
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertNotification(notification: StoreNotificationEntity): Long

    @Query("SELECT * FROM store_notifications WHERE storeId = :storeId ORDER BY createdAtMillis DESC, id DESC")
    suspend fun getStoreNotifications(storeId: Long): List<StoreNotificationEntity>

    @Query("SELECT * FROM store_notifications WHERE storeId = :storeId AND cloudId = :cloudId LIMIT 1")
    suspend fun getNotificationByCloudId(storeId: Long, cloudId: String): StoreNotificationEntity?

    @Query("SELECT COUNT(*) FROM store_notifications WHERE storeId = :storeId AND isRead = 0")
    suspend fun getUnreadNotificationsCount(storeId: Long): Int

    @Query("UPDATE store_notifications SET isRead = 1, readAt = :readAt WHERE storeId = :storeId AND id = :notificationId")
    suspend fun markNotificationRead(storeId: Long, notificationId: Long, readAt: String)

    @Query("UPDATE store_notifications SET isRead = 1, readAt = :readAt WHERE storeId = :storeId AND isRead = 0")
    suspend fun markAllNotificationsRead(storeId: Long, readAt: String)

    // Drawer Shifts
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertDrawerShift(shift: DrawerShiftEntity): Long

    @Update
    suspend fun updateDrawerShift(shift: DrawerShiftEntity)

    @Query("SELECT * FROM drawer_shifts WHERE storeId = :storeId AND status = 'open' ORDER BY id DESC LIMIT 1")
    suspend fun getOpenDrawerShift(storeId: Long): DrawerShiftEntity?

    @Query("SELECT * FROM drawer_shifts WHERE storeId = :storeId ORDER BY id DESC")
    suspend fun getDrawerShifts(storeId: Long): List<DrawerShiftEntity>

    // Subscription Packages
    @Query("SELECT * FROM subscription_packages WHERE isActive = 1 ORDER BY durationDays ASC")
    suspend fun getActivePackages(): List<SubscriptionPackageEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertPackage(pkg: SubscriptionPackageEntity): Long

    @Query("UPDATE subscription_packages SET isActive = 0 WHERE id = :pkgId")
    suspend fun deactivatePackage(pkgId: Long)

    // Offline Sync Queue
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun enqueueSync(item: SyncQueueEntity): Long

    @Query("SELECT * FROM sync_queue WHERE storeId = :storeId ORDER BY id ASC")
    suspend fun getPendingSyncItems(storeId: Long): List<SyncQueueEntity>

    @Query("DELETE FROM sync_queue WHERE id = :id")
    suspend fun deleteSyncItem(id: Long)

    @Query("UPDATE sync_queue SET retryCount = retryCount + 1, lastError = :error WHERE id = :id")
    suspend fun markSyncItemFailed(id: Long, error: String)

    // Owner Store Purge Cleanup
    @Query("DELETE FROM sale_items WHERE saleId IN (SELECT id FROM sales WHERE storeId = :storeId)")
    suspend fun deleteSaleItemsForStore(storeId: Long)

    @Query("DELETE FROM sales WHERE storeId = :storeId")
    suspend fun deleteSalesForStore(storeId: Long)

    @Query("DELETE FROM purchases WHERE storeId = :storeId")
    suspend fun deletePurchasesForStore(storeId: Long)

    @Query("DELETE FROM returns WHERE storeId = :storeId")
    suspend fun deleteReturnsForStore(storeId: Long)

    @Query("DELETE FROM expenses WHERE storeId = :storeId")
    suspend fun deleteExpensesForStore(storeId: Long)

    @Query("DELETE FROM customer_payments WHERE storeId = :storeId")
    suspend fun deletePaymentsForStore(storeId: Long)

    @Query("DELETE FROM products WHERE storeId = :storeId")
    suspend fun deleteProductsForStore(storeId: Long)

    @Query("DELETE FROM customers WHERE storeId = :storeId")
    suspend fun deleteCustomersForStore(storeId: Long)

    @Query("DELETE FROM store_notifications WHERE storeId = :storeId")
    suspend fun deleteNotificationsForStore(storeId: Long)

    @Query("DELETE FROM drawer_shifts WHERE storeId = :storeId")
    suspend fun deleteShiftsForStore(storeId: Long)

    @Query("DELETE FROM sync_queue WHERE storeId = :storeId")
    suspend fun deleteSyncQueueForStore(storeId: Long)

    @Transaction
    suspend fun purgeStoreDataTransaction(storeId: Long): Int {
        deleteSaleItemsForStore(storeId)
        deleteSalesForStore(storeId)
        deletePurchasesForStore(storeId)
        deleteReturnsForStore(storeId)
        deleteExpensesForStore(storeId)
        deletePaymentsForStore(storeId)
        deleteProductsForStore(storeId)
        deleteCustomersForStore(storeId)
        deleteNotificationsForStore(storeId)
        deleteShiftsForStore(storeId)
        deleteSyncQueueForStore(storeId)
        return deleteStoreRecord(storeId)
    }
}
