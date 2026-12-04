package com.grocery.pos

import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.button.MaterialButton
import com.grocery.pos.data.CustomerEntity
import com.grocery.pos.data.CustomerPaymentEntity
import com.grocery.pos.data.GroceryDomainRules
import kotlinx.coroutines.launch
import org.json.JSONObject

class CustomersActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var adapter: CustomersAdapter
    private lateinit var tvCustomersLockBanner: TextView
    private lateinit var tvCustomersDebtSummary: TextView
    private lateinit var etCustomerSearch: EditText
    private lateinit var btnAddCustomer: MaterialButton

    private var allCustomers: List<CustomerEntity> = emptyList()
    private var isLocked = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_customers)

        session = GrocerySessionManager(this)
        tvCustomersLockBanner = findViewById(R.id.tvCustomersLockBanner)
        tvCustomersDebtSummary = findViewById(R.id.tvCustomersDebtSummary)
        etCustomerSearch = findViewById(R.id.etCustomerSearch)
        btnAddCustomer = findViewById(R.id.btnAddCustomer)

        val rvCustomers = findViewById<RecyclerView>(R.id.rvCustomers)
        val bottomNav = findViewById<BottomNavigationView>(R.id.bottomNav)
        GrocerySessionManager.bindBottomNavigation(this, bottomNav, R.id.nav_customers)

        adapter = CustomersAdapter(
            items = emptyList(),
            actionsEnabled = true,
            onPayClick = { customer ->
                if (!isLocked) showPaymentReceiptDialog(customer)
            },
            onStatementClick = { customer ->
                if (!isLocked) {
                    val intent = Intent(this, StatementActivity::class.java).apply {
                        putExtra("customer_id", customer.id)
                    }
                    startActivity(intent)
                }
            },
        )
        rvCustomers.layoutManager = LinearLayoutManager(this)
        rvCustomers.adapter = adapter

        btnAddCustomer.setOnClickListener {
            if (!isLocked) showAddCustomerDialog()
        }

        etCustomerSearch.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = filterCustomers(s?.toString().orEmpty())
            override fun afterTextChanged(s: Editable?) = Unit
        })
    }

    override fun onResume() {
        super.onResume()
        loadCustomers()
    }

    private fun loadCustomers() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@CustomersActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val sub = session.evaluateCurrentStoreSubscription(dao)
            isLocked = sub.isLocked

            tvCustomersLockBanner.visibility = if (isLocked) View.VISIBLE else View.GONE
            if (isLocked) tvCustomersLockBanner.text = sub.lockReason
            btnAddCustomer.isEnabled = !isLocked
            btnAddCustomer.alpha = if (isLocked) 0.45f else 1f

            allCustomers = dao.getCustomers(storeId)
            val totalDebt = allCustomers.sumOf { it.totalDebt }
            tvCustomersDebtSummary.text =
                "عدد العملاء: ${allCustomers.size} | إجمالي الديون: ${BarcodeAndPrinterHelper.formatMoney(totalDebt)}"
            filterCustomers(etCustomerSearch.text.toString())
        }
    }

    private fun filterCustomers(query: String) {
        val q = query.trim().lowercase()
        val filtered = if (q.isEmpty()) allCustomers else allCustomers.filter {
            it.name.lowercase().contains(q) || (it.phone?.lowercase()?.contains(q) == true)
        }
        adapter.submitList(filtered, !isLocked)
    }

    private fun showAddCustomerDialog() {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 20, 40, 10)
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }
        val etName = EditText(this).apply { hint = "اسم العميل" }
        val etPhone = EditText(this).apply {
            hint = "رقم الهاتف (اختياري)"
            inputType = InputType.TYPE_CLASS_PHONE
        }
        val etInitialDebt = EditText(this).apply {
            hint = "رصيد مديونية افتتاحي (ر.ي)"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            setText("0")
        }
        box.addView(etName)
        box.addView(etPhone)
        box.addView(etInitialDebt)

        AlertDialog.Builder(this)
            .setTitle("إضافة عميل جديد")
            .setView(box)
            .setPositiveButton("حفظ العميل") { _, _ ->
                val name = etName.text.toString().trim()
                if (name.isEmpty()) {
                    Toast.makeText(this, "اسم العميل مطلوب", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val phone = etPhone.text.toString().trim().ifBlank { null }
                val debt = etInitialDebt.text.toString().toDoubleOrNull() ?: 0.0

                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@CustomersActivity)
                    val dao = db.groceryDao()
                    val storeId = session.getActiveStoreId()
                    val newId = dao.insertCustomer(
                        CustomerEntity(
                            storeId = storeId,
                            name = name,
                            phone = phone,
                            totalDebt = debt,
                            updatedAt = session.updateAndGetHighWatermarkMillis(),
                        ),
                    )
                    session.enqueueOfflineSync(
                        dao,
                        storeId,
                        "customer",
                        newId,
                        "upsert",
                        JSONObject().apply {
                            put("name", name)
                            put("phone", phone ?: "")
                            put("total_debt", debt)
                        },
                    )
                    Toast.makeText(this@CustomersActivity, "تمت إضافة العميل بنجاح", Toast.LENGTH_SHORT).show()
                    loadCustomers()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun showPaymentReceiptDialog(customer: CustomerEntity) {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 20, 40, 10)
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }
        val etAmount = EditText(this).apply {
            hint = "المبلغ المدفوع (الدين الحالي: ${BarcodeAndPrinterHelper.formatMoney(customer.totalDebt)})"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        }
        val etNotes = EditText(this).apply { hint = "ملاحظات السند (اختياري)" }
        box.addView(etAmount)
        box.addView(etNotes)

        AlertDialog.Builder(this)
            .setTitle("سند قبض - ${customer.name}")
            .setView(box)
            .setPositiveButton("تسجيل السداد") { _, _ ->
                val amount = etAmount.text.toString().toDoubleOrNull() ?: 0.0
                if (amount <= 0.0) {
                    Toast.makeText(this, "أدخل مبلغاً أكبر من صفر", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@CustomersActivity)
                    val dao = db.groceryDao()
                    val now = session.updateAndGetHighWatermarkMillis()
                    val payment = CustomerPaymentEntity(
                        storeId = customer.storeId,
                        customerId = customer.id,
                        customerName = customer.name,
                        amount = amount,
                        notes = etNotes.text.toString().trim().ifBlank { null },
                        createdAt = GroceryDomainRules.formatDateTime(now),
                        createdAtMillis = now,
                    )
                    val payId = dao.recordCustomerPaymentTransaction(payment)
                    val updated = dao.getCustomerById(customer.storeId, customer.id)
                    session.enqueueOfflineSync(
                        dao,
                        customer.storeId,
                        "customer_payment",
                        payId,
                        "upsert",
                        JSONObject().apply {
                            put("customer_name", customer.name)
                            put("amount", amount)
                            put("created_at", payment.createdAt)
                        },
                    )
                    loadCustomers()
                    val receipt = buildString {
                        appendLine("💵 سند قبض - ${session.getStoreName()}")
                        appendLine("العميل: ${customer.name}")
                        appendLine("التاريخ: ${payment.createdAt}")
                        appendLine("المبلغ المستلم: ${BarcodeAndPrinterHelper.formatMoney(amount)}")
                        appendLine("المديونية المتبقية: ${BarcodeAndPrinterHelper.formatMoney(updated?.totalDebt ?: 0.0)}")
                    }
                    AlertDialog.Builder(this@CustomersActivity)
                        .setTitle("تم حفظ سند القبض")
                        .setMessage(receipt)
                        .setPositiveButton("مشاركة السند") { _, _ ->
                            BarcodeAndPrinterHelper.shareText(this@CustomersActivity, "سند قبض", receipt)
                        }
                        .setNegativeButton("إغلاق", null)
                        .show()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }
}
