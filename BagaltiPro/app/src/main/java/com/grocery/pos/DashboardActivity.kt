package com.grocery.pos

import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.Toolbar
import androidx.lifecycle.lifecycleScope
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.button.MaterialButton
import com.grocery.pos.data.DrawerShiftEntity
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.SupabaseSyncRepository
import kotlinx.coroutines.launch

class DashboardActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var syncRepo: SupabaseSyncRepository
    private lateinit var backupManager: DailyLocalBackupManager

    private lateinit var toolbar: Toolbar
    private lateinit var tvSuspensionBanner: TextView
    private lateinit var tvTodaySales: TextView
    private lateinit var tvTotalDebt: TextView
    private lateinit var tvInvoiceCount: TextView
    private lateinit var tvNetProfit: TextView
    private lateinit var btnNotifications: MaterialButton
    private lateinit var btnDrawerShift: MaterialButton

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_dashboard)

        session = GrocerySessionManager(this)
        syncRepo = SupabaseSyncRepository(this)
        backupManager = DailyLocalBackupManager(this)

        toolbar = findViewById(R.id.toolbar)
        tvSuspensionBanner = findViewById(R.id.tvSuspensionBanner)
        tvTodaySales = findViewById(R.id.tvTodaySales)
        tvTotalDebt = findViewById(R.id.tvTotalDebt)
        tvInvoiceCount = findViewById(R.id.tvInvoiceCount)
        tvNetProfit = findViewById(R.id.tvNetProfit)
        btnNotifications = findViewById(R.id.btnNotifications)
        btnDrawerShift = findViewById(R.id.btnDrawerShift)

        val btnExpenses = findViewById<MaterialButton>(R.id.btnExpenses)
        val btnReturns = findViewById<MaterialButton>(R.id.btnReturns)
        val bottomNav = findViewById<BottomNavigationView>(R.id.bottomNav)

        GrocerySessionManager.bindBottomNavigation(this, bottomNav, R.id.nav_home)

        btnExpenses.setOnClickListener { startActivity(Intent(this, ExpensesActivity::class.java)) }
        btnReturns.setOnClickListener { startActivity(Intent(this, ReturnsActivity::class.java)) }
        btnNotifications.setOnClickListener { showNotificationsDialog() }
        btnDrawerShift.setOnClickListener { handleDrawerShiftDialog() }

        val activeStoreId = session.getActiveStoreId()
        if (activeStoreId > 0L) {
            backupManager.startMidnightScheduler(activeStoreId)
        }
    }

    override fun onResume() {
        super.onResume()
        refreshDashboard()
    }

    private fun refreshDashboard() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@DashboardActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            if (storeId <= 0L) {
                startActivity(Intent(this@DashboardActivity, LoginActivity::class.java))
                finish()
                return@launch
            }

            val now = session.updateAndGetHighWatermarkMillis()
            dao.touchStoreActivity(storeId, now)
            syncRepo.synchronizeStoreData(storeId, dao)

            val store = dao.getStoreById(storeId)
            toolbar.title = store?.storeName ?: session.getStoreName()

            val sub = session.evaluateCurrentStoreSubscription(dao)
            if (sub.isLocked) {
                tvSuspensionBanner.visibility = View.VISIBLE
                tvSuspensionBanner.text = sub.lockReason ?: "الاشتراك منتهي أو الحساب موقوف"
            } else {
                tvSuspensionBanner.visibility = View.GONE
            }

            val todayPrefix = GroceryDomainRules.formatDateOnly(now)
            val sales = dao.getSalesByStore(storeId)
            val saleItems = dao.getAllSaleItemsForStore(storeId)
            val returns = dao.getReturns(storeId)
            val expenses = dao.getExpenses(storeId)
            val customers = dao.getCustomers(storeId)
            val unread = dao.getUnreadNotificationsCount(storeId)
            val openShift = dao.getOpenDrawerShift(storeId)

            val todaySalesTotal = sales.filter { it.createdAt.startsWith(todayPrefix) }.sumOf { it.totalAmount }
            val totalDebt = customers.sumOf { it.totalDebt }
            val profit = GroceryDomainRules.calculateProfitSummary(sales, saleItems, returns, expenses)

            tvTodaySales.text = BarcodeAndPrinterHelper.formatMoney(todaySalesTotal)
            tvTotalDebt.text = BarcodeAndPrinterHelper.formatMoney(totalDebt)
            tvInvoiceCount.text = sales.size.toString()
            tvNetProfit.text = BarcodeAndPrinterHelper.formatMoney(profit.netProfit)
            btnNotifications.text = "رسائل الإدارة ($unread)"
            btnDrawerShift.text = if (openShift != null) "إغلاق الصندوق" else "فتح صندوق وردية"
        }
    }

    private fun showNotificationsDialog() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@DashboardActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val store = dao.getStoreById(storeId)
            syncRepo.syncStoreNotifications(storeId, store?.cloudStoreId, dao)
            val list = dao.getStoreNotifications(storeId)

            val text = if (list.isEmpty()) {
                "لا توجد رسائل أو إشعارات من إدارة التطبيق حتى الآن."
            } else {
                list.joinToString("\n────────────────────\n") { n ->
                    val status = if (n.isRead == 1) "مقروء" else "جديد •"
                    "$status ${n.title}\n${n.message}\n(${n.sender} • ${n.createdAt})"
                }
            }

            AlertDialog.Builder(this@DashboardActivity)
                .setTitle("رسائل إدارة التطبيق والإشعارات")
                .setMessage(text)
                .setPositiveButton("تحديد الكل كمقروء") { _, _ ->
                    lifecycleScope.launch {
                        dao.markAllNotificationsRead(storeId, GroceryDomainRules.formatDateTime(session.updateAndGetHighWatermarkMillis()))
                        refreshDashboard()
                    }
                }
                .setNegativeButton("إغلاق", null)
                .show()
        }
    }

    private fun handleDrawerShiftDialog() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@DashboardActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val openShift = dao.getOpenDrawerShift(storeId)
            val now = session.updateAndGetHighWatermarkMillis()

            if (openShift == null) {
                val input = EditText(this@DashboardActivity).apply {
                    hint = "الرصيد الافتتاحي بالصندوق (ر.ي)"
                    inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL
                }
                AlertDialog.Builder(this@DashboardActivity)
                    .setTitle("فتح وردية صندوق جديدة")
                    .setView(input)
                    .setPositiveButton("فتح الوردية") { _, _ ->
                        val opening = input.text.toString().toDoubleOrNull() ?: 0.0
                        lifecycleScope.launch {
                            dao.insertDrawerShift(
                                DrawerShiftEntity(
                                    storeId = storeId,
                                    openingCash = opening,
                                    openedAt = GroceryDomainRules.formatDateTime(now),
                                ),
                            )
                            Toast.makeText(this@DashboardActivity, "تم فتح الوردية بنجاح", Toast.LENGTH_SHORT).show()
                            refreshDashboard()
                        }
                    }
                    .setNegativeButton("إلغاء", null)
                    .show()
            } else {
                val shiftSales = dao.getSalesByStore(storeId).filter { it.drawerShiftId == openShift.id }
                val expectedCash = openShift.openingCash + shiftSales.sumOf { it.paidAmount }
                val input = EditText(this@DashboardActivity).apply {
                    hint = "النقد الفعلي في الصندوق (المتوقع: ${BarcodeAndPrinterHelper.formatMoney(expectedCash)})"
                    inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL
                }
                AlertDialog.Builder(this@DashboardActivity)
                    .setTitle("إغلاق الوردية الحالية")
                    .setMessage("الرصيد الافتتاحي: ${BarcodeAndPrinterHelper.formatMoney(openShift.openingCash)}\nالمتحصل نقداً: ${BarcodeAndPrinterHelper.formatMoney(shiftSales.sumOf { it.paidAmount })}\nالإجمالي المتوقع: ${BarcodeAndPrinterHelper.formatMoney(expectedCash)}")
                    .setView(input)
                    .setPositiveButton("إغلاق الوردية") { _, _ ->
                        val closing = input.text.toString().toDoubleOrNull() ?: expectedCash
                        lifecycleScope.launch {
                            dao.updateDrawerShift(
                                openShift.copy(
                                    closingCash = closing,
                                    expectedCash = expectedCash,
                                    status = "closed",
                                    closedAt = GroceryDomainRules.formatDateTime(now),
                                ),
                            )
                            Toast.makeText(this@DashboardActivity, "تم إغلاق الوردية وحفظ التقرير", Toast.LENGTH_SHORT).show()
                            refreshDashboard()
                        }
                    }
                    .setNegativeButton("إلغاء", null)
                    .show()
            }
        }
    }
}
