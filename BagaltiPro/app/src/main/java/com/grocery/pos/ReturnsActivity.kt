package com.grocery.pos

import android.app.AlertDialog
import android.os.Bundle
import android.text.InputType
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.ReturnEntity
import kotlinx.coroutines.launch

class ReturnsActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_returns)

        session = GrocerySessionManager(this)
        val btnReturnFromInvoice = findViewById<Button>(R.id.btnReturnFromInvoice)
        val btnCreditReturn = findViewById<Button>(R.id.btnCreditReturn)

        btnReturnFromInvoice.setOnClickListener { showReturnFromInvoiceDialog() }
        btnCreditReturn.setOnClickListener { showCreditReturnDialog() }
    }

    private fun showReturnFromInvoiceDialog() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@ReturnsActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val products = dao.getActiveProducts(storeId)

            val box = LinearLayout(this@ReturnsActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(36, 20, 36, 12)
                layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
            }
            val etSaleId = EditText(this@ReturnsActivity).apply {
                hint = "رقم الفاتورة (#ID)"
                inputType = InputType.TYPE_CLASS_NUMBER
            }
            val spProduct = Spinner(this@ReturnsActivity).apply {
                val labels = if (products.isEmpty()) listOf("صنف عام") else products.map { it.name }
                adapter = ArrayAdapter(this@ReturnsActivity, android.R.layout.simple_spinner_item, labels).apply {
                    setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
                }
            }
            val etQty = EditText(this@ReturnsActivity).apply {
                hint = "الكمية المرتجعة"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
                setText("1")
            }
            val etAmount = EditText(this@ReturnsActivity).apply {
                hint = "المبلغ المرتجع الإجمالي (ر.ي)"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            }
            box.addView(etSaleId)
            box.addView(spProduct)
            box.addView(etQty)
            box.addView(etAmount)

            AlertDialog.Builder(this@ReturnsActivity)
                .setTitle("مرتجع من فاتورة سابقة")
                .setView(box)
                .setPositiveButton("تسجيل الإرجاع") { _, _ ->
                    val saleId = etSaleId.text.toString().toLongOrNull()
                    val qty = etQty.text.toString().toDoubleOrNull() ?: 1.0
                    val amount = etAmount.text.toString().toDoubleOrNull() ?: 0.0
                    if (saleId == null || amount <= 0.0) {
                        Toast.makeText(this@ReturnsActivity, "أدخل رقم الفاتورة والمبلغ المرتجع", Toast.LENGTH_SHORT).show()
                        return@setPositiveButton
                    }
                    val productId = if (products.isNotEmpty()) products[spProduct.selectedItemPosition].id else 0L
                    lifecycleScope.launch {
                        val sale = dao.getSaleById(storeId, saleId)
                        val customerId = if (sale?.paymentType == "آجل") sale.customerId else null
                        val now = session.updateAndGetHighWatermarkMillis()
                        dao.recordReturnTransaction(
                            ReturnEntity(
                                storeId = storeId,
                                saleId = saleId,
                                customerId = customerId,
                                productId = productId,
                                qty = qty,
                                amount = amount,
                                type = "invoice",
                                createdAt = GroceryDomainRules.formatDateTime(now),
                                createdAtMillis = now,
                            ),
                        )
                        Toast.makeText(
                            this@ReturnsActivity,
                            if (customerId != null) "تم إرجاع الصنف وخصم المبلغ من دين العميل" else "تمت إعادة الصنف للمخزون",
                            Toast.LENGTH_LONG,
                        ).show()
                    }
                }
                .setNegativeButton("إلغاء", null)
                .show()
        }
    }

    private fun showCreditReturnDialog() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@ReturnsActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val customers = dao.getCustomers(storeId)
            if (customers.isEmpty()) {
                Toast.makeText(this@ReturnsActivity, "لا يوجد عملاء مسجلون", Toast.LENGTH_SHORT).show()
                return@launch
            }

            val box = LinearLayout(this@ReturnsActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(36, 20, 36, 12)
                layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
            }
            val spCustomer = Spinner(this@ReturnsActivity).apply {
                adapter = ArrayAdapter(
                    this@ReturnsActivity,
                    android.R.layout.simple_spinner_item,
                    customers.map { "${it.name} (${BarcodeAndPrinterHelper.formatMoney(it.totalDebt)})" },
                ).apply { setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item) }
            }
            val etAmount = EditText(this@ReturnsActivity).apply {
                hint = "قيمة المرتجع المراد خصمها من الدين"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            }
            box.addView(spCustomer)
            box.addView(etAmount)

            AlertDialog.Builder(this@ReturnsActivity)
                .setTitle("مرتجع دائن (خصم مباشر من الدين)")
                .setView(box)
                .setPositiveButton("خصم من الدين") { _, _ ->
                    val amount = etAmount.text.toString().toDoubleOrNull() ?: 0.0
                    if (amount <= 0.0) {
                        Toast.makeText(this@ReturnsActivity, "أدخل مبلغاً صحيحاً", Toast.LENGTH_SHORT).show()
                        return@setPositiveButton
                    }
                    val chosen = customers[spCustomer.selectedItemPosition]
                    lifecycleScope.launch {
                        val now = session.updateAndGetHighWatermarkMillis()
                        dao.recordReturnTransaction(
                            ReturnEntity(
                                storeId = storeId,
                                saleId = null,
                                customerId = chosen.id,
                                productId = 0L,
                                qty = 1.0,
                                amount = amount,
                                type = "credit",
                                createdAt = GroceryDomainRules.formatDateTime(now),
                                createdAtMillis = now,
                            ),
                        )
                        Toast.makeText(this@ReturnsActivity, "تم خصم ${BarcodeAndPrinterHelper.formatMoney(amount)} من دين ${chosen.name}", Toast.LENGTH_LONG).show()
                    }
                }
                .setNegativeButton("إلغاء", null)
                .show()
        }
    }
}
