package com.grocery.pos.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "stores")
data class StoreEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeName: String,
    val ownerName: String,
    val phone: String,
    val passwordHash: String,
    val governorate: String?,
    val district: String?,
    val neighborhood: String?,
    val pinCode: String = "1234",
    val subscriptionStart: Long = System.currentTimeMillis(),
    val subscriptionEnd: Long,
    val createdAt: Long = System.currentTimeMillis(),
    val subscriptionPrice: Double = 0.0,
    val role: String = "merchant",
    val status: String = "active",
    val suspensionReason: String? = null,
    val lastActiveAt: Long = System.currentTimeMillis(),
    val deletionWarnedAt: Long = 0L,
    val cloudStoreId: String? = null,
    val isSynced: Int = 0, // 0 = unsynced, 1 = synced
)

@Entity(tableName = "products")
data class ProductEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val name: String,
    val barcode: String?,
    val unitType: String = "قطعة",
    val costPrice: Double,
    val salePrice: Double,
    val quantity: Double,
    val minStock: Double = 5.0,
    val piecesPerCarton: Int = 1,
    val expiryDate: String? = null,
    val updatedAt: Long = System.currentTimeMillis(),
    val isActive: Int = 1,
    val isSynced: Int = 0,
)

@Entity(tableName = "purchases")
data class PurchaseEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val productId: Long,
    val productName: String,
    val supplierName: String? = null,
    val quantity: Double,
    val unitCost: Double,
    val totalCost: Double,
    val paymentType: String = "نقداً",
    val notes: String? = null,
    val createdAt: String,
    val createdAtMillis: Long = System.currentTimeMillis(),
    val isSynced: Int = 0,
)

@Entity(tableName = "customers")
data class CustomerEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val name: String,
    val phone: String?,
    val totalDebt: Double = 0.0,
    val creditLimit: Double = 100000.0,
    val status: String = "active",
    val nextDueAt: String? = null,
    val updatedAt: Long = System.currentTimeMillis(),
    val isSynced: Int = 0,
)

@Entity(tableName = "customer_payments")
data class CustomerPaymentEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val customerId: Long,
    val customerName: String,
    val amount: Double,
    val paymentMethod: String = "نقداً",
    val notes: String? = null,
    val createdAt: String,
    val createdAtMillis: Long = System.currentTimeMillis(),
    val isSynced: Int = 0,
)

@Entity(tableName = "sales")
data class SaleEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val customerId: Long? = null,
    val customerName: String? = null,
    val totalAmount: Double,
    val paidAmount: Double,
    val remainingAmount: Double,
    val paymentType: String = "نقداً",
    val discount: Double = 0.0,
    val isFreeInvoice: Int = 0,
    val notes: String? = null,
    val drawerShiftId: Long? = null,
    val createdAt: String,
    val createdAtMillis: Long = System.currentTimeMillis(),
    val isSynced: Int = 0,
)

@Entity(tableName = "sale_items")
data class SaleItemEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val saleId: Long,
    val productId: Long,
    val productName: String?,
    val qty: Double,
    val price: Double,
    val costPrice: Double = 0.0,
    val subtotal: Double,
)

@Entity(tableName = "returns")
data class ReturnEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val saleId: Long? = null,
    val customerId: Long? = null,
    val productId: Long,
    val qty: Double,
    val amount: Double,
    val type: String, // 'invoice' or 'credit'
    val createdAt: String,
    val createdAtMillis: Long = System.currentTimeMillis(),
    val isSynced: Int = 0,
)

@Entity(tableName = "expenses")
data class ExpenseEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val title: String,
    val category: String,
    val amount: Double,
    val paymentMethod: String,
    val payee: String?,
    val reference: String?,
    val expenseDate: String,
    val notes: String?,
    val createdAtMillis: Long = System.currentTimeMillis(),
    val isSynced: Int = 0,
)

@Entity(tableName = "store_notifications")
data class StoreNotificationEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val cloudId: String? = null,
    val cloudStoreId: String? = null,
    val title: String,
    val message: String,
    val kind: String = "message", // 'reminder', 'message', 'system'
    val sender: String = "إدارة بقالتي برو",
    val isRead: Int = 0,
    val readAt: String? = null,
    val createdAt: String,
    val createdAtMillis: Long = System.currentTimeMillis(),
)

@Entity(tableName = "drawer_shifts")
data class DrawerShiftEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val openingCash: Double = 0.0,
    val closingCash: Double? = null,
    val expectedCash: Double? = null,
    val status: String = "open", // 'open' or 'closed'
    val openedAt: String,
    val closedAt: String? = null,
    val isSynced: Int = 0,
)

@Entity(tableName = "subscription_packages")
data class SubscriptionPackageEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val name: String,
    val durationDays: Int,
    val price: Double,
    val description: String?,
    val isActive: Int = 1,
)

@Entity(tableName = "sync_queue")
data class SyncQueueEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val storeId: Long,
    val entityType: String, // product, purchase, customer, customer_payment, sale, expense, return, notification
    val entityId: Long,
    val operation: String, // upsert, delete
    val payloadJson: String,
    val createdAtMillis: Long = System.currentTimeMillis(),
    val retryCount: Int = 0,
    val lastError: String? = null,
)
