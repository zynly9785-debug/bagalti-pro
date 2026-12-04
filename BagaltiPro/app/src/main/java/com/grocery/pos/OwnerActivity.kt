package com.grocery.pos

import android.app.AlertDialog
import android.os.Bundle
import android.text.InputType
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.StoreEntity
import com.grocery.pos.data.StoreNotificationEntity
import kotlinx.coroutines.launch

class OwnerActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var syncRepo: com.grocery.pos.data.SupabaseSyncRepository
    private lateinit var tvOwnerInactiveSummary: TextView
    private lateinit var containerOwnerStores: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_owner)

        session = GrocerySessionManager(this)
        syncRepo = com.grocery.pos.data.SupabaseSyncRepository(this)
        tvOwnerInactiveSummary = findViewById(R.id.tvOwnerInactiveSummary)
        containerOwnerStores = findViewById(R.id.containerOwnerStores)

        findViewById<Button>(R.id.btnRefreshOwnerStores)?.setOnClickListener { loadStores() }
        findViewById<Button>(R.id.btnBroadcastNotification)?.setOnClickListener { showSendNotificationDialog(null) }

        loadStores()
    }

    private fun loadStores() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@OwnerActivity)
            val dao = db.groceryDao()
            val stores = dao.getAllStores()
            val now = session.updateAndGetHighWatermarkMillis()

            containerOwnerStores.removeAllViews()
            var inactiveCount = 0

            for (store in stores) {
                val reference = if (store.lastActiveAt > 0L) store.lastActiveAt else store.createdAt
                val inactiveDays = if (reference > 0L) maxOf(0L, (now - reference) / GroceryDomainRules.ONE_DAY_MILLIS) else 365L
                val isInactiveOneYear = GroceryDomainRules.isInactiveForOneYear(store.lastActiveAt, store.createdAt, now)
                if (isInactiveOneYear) inactiveCount++

                val card = LinearLayout(this@OwnerActivity).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(24, 20, 24, 20)
                }

                val info = TextView(this@OwnerActivity).apply {
                    val startDate = GroceryDomainRules.formatDateOnly(store.createdAt)
                    val endDate = GroceryDomainRules.formatDateOnly(store.subscriptionEnd)
                    text = "${store.storeName} (${store.ownerName})\n" +
                        "الهاتف: ${store.phone} | الحالة: ${store.status}\n" +
                        "بداية التسجيل: $startDate | الانتهاء: $endDate\n" +
                        "الخمول: $inactiveDays يوم${if (store.deletionWarnedAt > 0L) " | تم إرسال تحذير الحذف ✓" else ""}"
                }
                card.addView(info)

                val btnManageSub = Button(this@OwnerActivity).apply {
                    text = "تعديل الاشتراك / التفعيل / الإيقاف"
                    setOnClickListener { showManageSubscriptionDialog(store) }
                }
                card.addView(btnManageSub)

                val btnSendMsg = Button(this@OwnerActivity).apply {
                    text = "إرسال رسالة / إشعار للمتجر"
                    setOnClickListener { showSendNotificationDialog(store) }
                }
                card.addView(btnSendMsg)

                if (isInactiveOneYear) {
                    val btnWarn = Button(this@OwnerActivity).apply {
                        text = "إرسال إشعار حذف + خيار تجديد الاشتراك"
                        setOnClickListener {
                            lifecycleScope.launch {
                                dao.markStoreDeletionWarned(store.id, now)
                                dao.insertNotification(
                                    StoreNotificationEntity(
                                        storeId = store.id,
                                        title = "تنبيه خمول الحساب",
                                        message = "مرّت سنة بدون استخدام. يرجى تجديد الاشتراك لتجنب حذف بيانات متجرك.",
                                        kind = "reminder",
                                        sender = "إدارة بقالتي برو",
                                        createdAt = GroceryDomainRules.formatDateTime(now),
                                        createdAtMillis = now,
                                    ),
                                )
                                syncRepo.pushOwnerNotification(
                                    store,
                                    "تنبيه خمول الحساب",
                                    "مرّت سنة بدون استخدام. يرجى تجديد الاشتراك لتجنب حذف بيانات متجرك.",
                                    "reminder",
                                )
                                Toast.makeText(this@OwnerActivity, "تم إرسال إشعار التحذير لمتجر ${store.storeName}", Toast.LENGTH_LONG).show()
                                loadStores()
                            }
                        }
                    }
                    card.addView(btnWarn)

                    val btnPurge = Button(this@OwnerActivity).apply {
                        text = "حذف بيانات المتجر الخامل (+سنة) بتأكيد المالك"
                        setOnClickListener { showConfirmPurgeDialog(store, inactiveDays) }
                    }
                    card.addView(btnPurge)
                }

                containerOwnerStores.addView(card)
            }

            tvOwnerInactiveSummary.text = "إجمالي المتاجر: ${stores.size} | الخاملة (+365 يوم): $inactiveCount"
        }
    }

    private fun showManageSubscriptionDialog(store: StoreEntity) {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(36, 20, 36, 12)
            layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
        }
        val etDays = EditText(this).apply {
            hint = "تعيين/تمديد مدة الاشتراك بالأيام (مثلاً 30 أو 365)"
            inputType = InputType.TYPE_CLASS_NUMBER
            setText("30")
        }
        box.addView(etDays)

        AlertDialog.Builder(this)
            .setTitle("إدارة متجر: ${store.storeName}")
            .setView(box)
            .setPositiveButton("تفعيل بالأيام المحددة") { _, _ ->
                val days = etDays.text.toString().toIntOrNull() ?: 30
                val now = session.updateAndGetHighWatermarkMillis()
                val newEnd = now + maxOf(1, days) * GroceryDomainRules.ONE_DAY_MILLIS
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@OwnerActivity)
                    val updated = store.copy(
                        subscriptionEnd = newEnd,
                        status = "active",
                        suspensionReason = null,
                        isSynced = 0,
                    )
                    db.groceryDao().updateStore(updated)
                    syncRepo.pushOwnerStoreUpdate(updated)
                    Toast.makeText(this@OwnerActivity, "تم تفعيل ${store.storeName} لمدة $days يوم", Toast.LENGTH_SHORT).show()
                    loadStores()
                }
            }
            .setNeutralButton(if (store.status == "suspended") "فك الإيقاف" else "إيقاف المتجر") { _, _ ->
                val nextStatus = if (store.status == "suspended") "active" else "suspended"
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@OwnerActivity)
                    val updated = store.copy(
                        status = nextStatus,
                        suspensionReason = if (nextStatus == "suspended") "موقوف من إدارة التطبيق" else null,
                        isSynced = 0,
                    )
                    db.groceryDao().updateStore(updated)
                    syncRepo.pushOwnerStoreUpdate(updated)
                    loadStores()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun showSendNotificationDialog(targetStore: StoreEntity?) {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(36, 20, 36, 12)
            layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
        }
        val etTitle = EditText(this).apply { hint = "عنوان الرسالة" }
        val etBody = EditText(this).apply { hint = "نص الرسالة للمستخدم" }
        box.addView(etTitle)
        box.addView(etBody)

        AlertDialog.Builder(this)
            .setTitle(if (targetStore == null) "إرسال رسالة جماعية لجميع المتاجر" else "إرسال رسالة إلى ${targetStore.storeName}")
            .setView(box)
            .setPositiveButton("إرسال الآن") { _, _ ->
                val title = etTitle.text.toString().trim()
                val body = etBody.text.toString().trim()
                if (title.isEmpty() || body.isEmpty()) {
                    Toast.makeText(this, "العنوان ونص الرسالة مطلوبان", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@OwnerActivity)
                    val dao = db.groceryDao()
                    val now = session.updateAndGetHighWatermarkMillis()
                    val nowStr = GroceryDomainRules.formatDateTime(now)
                    val targets = if (targetStore != null) listOf(targetStore) else dao.getAllStores()
                    for (s in targets) {
                        dao.insertNotification(
                            StoreNotificationEntity(
                                storeId = s.id,
                                title = title,
                                message = body,
                                kind = "message",
                                sender = "إدارة بقالتي برو",
                                createdAt = nowStr,
                                createdAtMillis = now,
                            ),
                        )
                        syncRepo.pushOwnerNotification(s, title, body, "message")
                    }
                    Toast.makeText(this@OwnerActivity, "تم إرسال الرسالة بنجاح (${targets.size})", Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun showConfirmPurgeDialog(store: StoreEntity, inactiveDays: Long) {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(36, 20, 36, 12)
        }
        val msg = TextView(this).apply {
            text = "تحذير نهائي: لم يستخدم متجر \"${store.storeName}\" التطبيق منذ $inactiveDays يوماً.\nسيتم حذف جميع بياناته نهائياً ما لم يجدد الاشتراك."
        }
        val cbConfirm = CheckBox(this).apply {
            text = "أؤكد بصفتي مالك التطبيق حذف جميع بيانات هذا المتجر"
        }
        layout.addView(msg)
        layout.addView(cbConfirm)

        AlertDialog.Builder(this)
            .setTitle("تأكيد المالك قبل الحذف")
            .setView(layout)
            .setPositiveButton("تأكيد الحذف النهائي") { _, _ ->
                if (!cbConfirm.isChecked) {
                    Toast.makeText(this, "يجب وضع علامة التأكيد أولاً", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val now = session.updateAndGetHighWatermarkMillis()
                if (!GroceryDomainRules.canPurgeStore(store, ownerConfirmed = true, nowMillis = now)) {
                    Toast.makeText(this, "لا ينطبق شرط الخمول لسنة كاملة على هذا المتجر", Toast.LENGTH_LONG).show()
                    return@setPositiveButton
                }
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@OwnerActivity)
                    val rows = db.groceryDao().purgeStoreDataTransaction(store.id)
                    Toast.makeText(
                        this@OwnerActivity,
                        if (rows > 0) "تم حذف بيانات المتجر الخامل بنجاح" else "تعذر الحذف",
                        Toast.LENGTH_LONG,
                    ).show()
                    loadStores()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }
}
