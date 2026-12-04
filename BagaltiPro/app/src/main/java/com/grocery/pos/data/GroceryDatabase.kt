package com.grocery.pos.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

@Database(
    entities = [
        StoreEntity::class,
        ProductEntity::class,
        PurchaseEntity::class,
        CustomerEntity::class,
        CustomerPaymentEntity::class,
        SaleEntity::class,
        SaleItemEntity::class,
        ReturnEntity::class,
        ExpenseEntity::class,
        StoreNotificationEntity::class,
        DrawerShiftEntity::class,
        SubscriptionPackageEntity::class,
        SyncQueueEntity::class,
    ],
    version = 4,
    exportSchema = false,
)
abstract class GroceryDatabase : RoomDatabase() {

    abstract fun groceryDao(): GroceryDao

    companion object {
        @Volatile
        private var INSTANCE: GroceryDatabase? = null

        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL(
                    "CREATE TABLE IF NOT EXISTS expenses (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "storeId INTEGER NOT NULL, " +
                        "title TEXT NOT NULL, " +
                        "category TEXT NOT NULL, " +
                        "amount REAL NOT NULL, " +
                        "paymentMethod TEXT NOT NULL, " +
                        "payee TEXT, " +
                        "reference TEXT, " +
                        "expenseDate TEXT NOT NULL, " +
                        "notes TEXT, " +
                        "isSynced INTEGER NOT NULL DEFAULT 0)",
                )
            }
        }

        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL("ALTER TABLE stores ADD COLUMN lastActiveAt INTEGER NOT NULL DEFAULT 0")
                database.execSQL("ALTER TABLE stores ADD COLUMN deletionWarnedAt INTEGER NOT NULL DEFAULT 0")
            }
        }

        val MIGRATION_3_4 = object : Migration(3, 4) {
            override fun migrate(database: SupportSQLiteDatabase) {
                // Upgrade existing tables with verified Room column types and defaults
                database.execSQL("ALTER TABLE stores ADD COLUMN subscriptionStart INTEGER NOT NULL DEFAULT 0")
                database.execSQL("ALTER TABLE stores ADD COLUMN createdAt INTEGER NOT NULL DEFAULT 0")
                database.execSQL("ALTER TABLE stores ADD COLUMN subscriptionPrice REAL NOT NULL DEFAULT 0.0")
                database.execSQL("ALTER TABLE stores ADD COLUMN cloudStoreId TEXT")
                database.execSQL("UPDATE stores SET subscriptionStart = CASE WHEN lastActiveAt > 0 THEN lastActiveAt ELSE subscriptionEnd - (60 * 86400000) END, createdAt = CASE WHEN lastActiveAt > 0 THEN lastActiveAt ELSE subscriptionEnd - (60 * 86400000) END WHERE createdAt = 0")

                database.execSQL("ALTER TABLE products ADD COLUMN piecesPerCarton INTEGER NOT NULL DEFAULT 1")
                database.execSQL("ALTER TABLE products ADD COLUMN expiryDate TEXT")
                database.execSQL("ALTER TABLE products ADD COLUMN updatedAt INTEGER NOT NULL DEFAULT 0")

                database.execSQL("ALTER TABLE customers ADD COLUMN updatedAt INTEGER NOT NULL DEFAULT 0")

                database.execSQL("ALTER TABLE sales ADD COLUMN customerName TEXT")
                database.execSQL("ALTER TABLE sales ADD COLUMN isFreeInvoice INTEGER NOT NULL DEFAULT 0")
                database.execSQL("ALTER TABLE sales ADD COLUMN notes TEXT")
                database.execSQL("ALTER TABLE sales ADD COLUMN drawerShiftId INTEGER")

                database.execSQL("ALTER TABLE sale_items ADD COLUMN costPrice REAL NOT NULL DEFAULT 0.0")

                database.execSQL("ALTER TABLE returns ADD COLUMN createdAtMillis INTEGER NOT NULL DEFAULT 0")
                database.execSQL("ALTER TABLE expenses ADD COLUMN createdAtMillis INTEGER NOT NULL DEFAULT 0")

                // Create new tables introduced in v4
                database.execSQL(
                    "CREATE TABLE IF NOT EXISTS purchases (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "storeId INTEGER NOT NULL, " +
                        "productId INTEGER NOT NULL, " +
                        "productName TEXT NOT NULL, " +
                        "supplierName TEXT, " +
                        "quantity REAL NOT NULL, " +
                        "unitCost REAL NOT NULL, " +
                        "totalCost REAL NOT NULL, " +
                        "paymentType TEXT NOT NULL, " +
                        "notes TEXT, " +
                        "createdAt TEXT NOT NULL, " +
                        "createdAtMillis INTEGER NOT NULL, " +
                        "isSynced INTEGER NOT NULL)",
                )

                database.execSQL(
                    "CREATE TABLE IF NOT EXISTS customer_payments (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "storeId INTEGER NOT NULL, " +
                        "customerId INTEGER NOT NULL, " +
                        "customerName TEXT NOT NULL, " +
                        "amount REAL NOT NULL, " +
                        "paymentMethod TEXT NOT NULL, " +
                        "notes TEXT, " +
                        "createdAt TEXT NOT NULL, " +
                        "createdAtMillis INTEGER NOT NULL, " +
                        "isSynced INTEGER NOT NULL)",
                )

                database.execSQL(
                    "CREATE TABLE IF NOT EXISTS store_notifications (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "storeId INTEGER NOT NULL, " +
                        "cloudId TEXT, " +
                        "cloudStoreId TEXT, " +
                        "title TEXT NOT NULL, " +
                        "message TEXT NOT NULL, " +
                        "kind TEXT NOT NULL, " +
                        "sender TEXT NOT NULL, " +
                        "isRead INTEGER NOT NULL, " +
                        "readAt TEXT, " +
                        "createdAt TEXT NOT NULL, " +
                        "createdAtMillis INTEGER NOT NULL)",
                )

                database.execSQL(
                    "CREATE TABLE IF NOT EXISTS drawer_shifts (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "storeId INTEGER NOT NULL, " +
                        "openingCash REAL NOT NULL, " +
                        "closingCash REAL, " +
                        "expectedCash REAL, " +
                        "status TEXT NOT NULL, " +
                        "openedAt TEXT NOT NULL, " +
                        "closedAt TEXT, " +
                        "isSynced INTEGER NOT NULL)",
                )

                database.execSQL(
                    "CREATE TABLE IF NOT EXISTS sync_queue (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "storeId INTEGER NOT NULL, " +
                        "entityType TEXT NOT NULL, " +
                        "entityId INTEGER NOT NULL, " +
                        "operation TEXT NOT NULL, " +
                        "payloadJson TEXT NOT NULL, " +
                        "createdAtMillis INTEGER NOT NULL, " +
                        "retryCount INTEGER NOT NULL, " +
                        "lastError TEXT)",
                )
            }
        }

        private val SEED_CALLBACK = object : Callback() {
            override fun onCreate(db: SupportSQLiteDatabase) {
                super.onCreate(db)
                // Seed default subscription packages only on fresh database creation
                db.execSQL("INSERT INTO subscription_packages (name, durationDays, price, description, isActive) VALUES ('باقة شهرية أساسية', 30, 5000.0, 'اشتراك كامل لمدة 30 يوم', 1)")
                db.execSQL("INSERT INTO subscription_packages (name, durationDays, price, description, isActive) VALUES ('باقة 3 أشهر الفضية', 90, 13500.0, 'اشتراك ربع سنوي مخفض', 1)")
                db.execSQL("INSERT INTO subscription_packages (name, durationDays, price, description, isActive) VALUES ('باقة سنوية ذهبية', 365, 45000.0, 'اشتراك سنوي كامل ومميز', 1)")
            }
        }

        fun getDatabase(context: Context): GroceryDatabase {
            return INSTANCE ?: synchronized(this) {
                val instance = Room.databaseBuilder(
                    context.applicationContext,
                    GroceryDatabase::class.java,
                    "grocery_pos_room.db",
                )
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4)
                    .addCallback(SEED_CALLBACK)
                    .build()
                INSTANCE = instance
                instance
            }
        }
    }
}
