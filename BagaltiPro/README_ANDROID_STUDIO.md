# مشروع بقالتي برو - تطبيق أندرويد أصلي (100% Kotlin + Room SQLite Offline-First)

مطور بالكامل بلغة **Kotlin** وواجهات Android XML الأصلية وقاعدة بيانات **Room** (فوق SQLite الأصلي في أندرويد) مع مزامنة سحابية اختيارية عبر **Supabase REST API**.

## البنية التقنية
- **اللغة:** Kotlin 1.9.22 + Coroutines (`lifecycleScope`).
- **قاعدة البيانات المحلية (Offline-First):** Room `2.6.1` (`GroceryDatabase` الإصدار 4) مع ترحيل تلقائي لبيانات `grocery_pos.db` القديمة (`LegacySqliteMigrator`) دون فقدان السجلات.
- **الكيانات الأساسية (`Entities.kt`):**
  - `StoreEntity`, `ProductEntity`, `PurchaseEntity`, `CustomerEntity`, `CustomerPaymentEntity`, `SaleEntity`, `SaleItemEntity`, `ReturnEntity`, `ExpenseEntity`, `StoreNotificationEntity`, `DrawerShiftEntity`, `SubscriptionPackageEntity`, `SyncQueueEntity`.
- **المزامنة والأسرار:** تُحقن قيم `SUPABASE_URL` و `SUPABASE_ANON_KEY` عبر خصائص Gradle أو متغيرات البيئة أثناء البناء دون تضمين أي مفاتيح سرية داخل الشيفرة.

## البناء محلياً (Android Studio / Linux CLI)
```bash
cd BagaltiPro
chmod +x ./gradlew
./gradlew testDebugUnitTest assembleDebug assembleRelease
```
ملف الإصدار الناتج:
- `BagaltiPro/app/build/outputs/apk/release/app-release.apk`
- `BagaltiPro/app/build/outputs/apk/debug/app-debug.apk`
