package com.grocery.pos

import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.button.MaterialButton
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.ProductEntity
import com.grocery.pos.data.PurchaseEntity
import kotlinx.coroutines.launch
import org.json.JSONObject

class InventoryActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var adapter: ProductsAdapter
    private lateinit var tvInventorySummary: TextView
    private lateinit var etInventorySearch: EditText
    private var allProducts: List<ProductEntity> = emptyList()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_inventory)

        session = GrocerySessionManager(this)
        tvInventorySummary = findViewById(R.id.tvInventorySummary)
        etInventorySearch = findViewById(R.id.etInventorySearch)

        val btnAddProduct = findViewById<MaterialButton>(R.id.btnAddProduct)
        val btnRecordPurchase = findViewById<MaterialButton>(R.id.btnRecordPurchase)
        val rvInventory = findViewById<RecyclerView>(R.id.rvInventory)
        val bottomNav = findViewById<BottomNavigationView>(R.id.bottomNav)

        GrocerySessionManager.bindBottomNavigation(this, bottomNav, R.id.nav_inventory)

        adapter = ProductsAdapter(
            items = emptyList(),
            primaryButtonLabel = "تعديل",
            onProductClick = { showEditProductDialog(it) },
        )
        rvInventory.layoutManager = LinearLayoutManager(this)
        rvInventory.adapter = adapter

        btnAddProduct.setOnClickListener { startActivity(Intent(this, AddProductActivity::class.java)) }
        btnRecordPurchase.setOnClickListener { showRecordPurchaseDialog() }

        etInventorySearch.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = filterProducts(s?.toString().orEmpty())
            override fun afterTextChanged(s: Editable?) = Unit
        })
    }

    override fun onResume() {
        super.onResume()
        loadInventory()
    }

    private fun loadInventory() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@InventoryActivity)
            val storeId = session.getActiveStoreId()
            allProducts = db.groceryDao().getActiveProducts(storeId)
            val totalValue = allProducts.sumOf { it.costPrice * it.quantity }
            tvInventorySummary.text =
                "الأصناف: ${allProducts.size} | قيمة المخزون بالتكلفة: ${BarcodeAndPrinterHelper.formatMoney(totalValue)}"
            filterProducts(etInventorySearch.text.toString())
        }
    }

    private fun filterProducts(query: String) {
        val q = GroceryDomainRules.normalizeBarcode(query).lowercase()
        val raw = query.trim().lowercase()
        val filtered = if (raw.isEmpty()) {
            allProducts
        } else {
            allProducts.filter { p ->
                p.name.lowercase().contains(raw) ||
                    GroceryDomainRules.normalizeBarcode(p.barcode).lowercase().contains(q)
            }
        }
        adapter.submitList(filtered)
    }

    private fun showEditProductDialog(product: ProductEntity) {
        val view = layoutInflater.inflate(R.layout.dialog_edit_product, null)
        val etSale = view.findViewById<EditText>(R.id.etEditSalePrice)
        val etCost = view.findViewById<EditText>(R.id.etEditCostPrice)
        val etQty = view.findViewById<EditText>(R.id.etEditQuantity)

        etSale.setText(product.salePrice.toString())
        etCost.setText(product.costPrice.toString())
        etQty.setText(product.quantity.toString())

        AlertDialog.Builder(this)
            .setTitle(product.name)
            .setView(view)
            .setPositiveButton("حفظ التعديلات") { _, _ ->
                val newSale = etSale.text.toString().toDoubleOrNull() ?: product.salePrice
                val newCost = etCost.text.toString().toDoubleOrNull() ?: product.costPrice
                val newQty = etQty.text.toString().toDoubleOrNull() ?: product.quantity
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@InventoryActivity)
                    db.groceryDao().updateProduct(
                        product.copy(
                            salePrice = newSale,
                            costPrice = newCost,
                            quantity = newQty,
                            updatedAt = session.updateAndGetHighWatermarkMillis(),
                            isSynced = 0,
                        ),
                    )
                    Toast.makeText(this@InventoryActivity, "تم تحديث بيانات الصنف", Toast.LENGTH_SHORT).show()
                    loadInventory()
                }
            }
            .setNeutralButton("حذف الصنف") { _, _ ->
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@InventoryActivity)
                    db.groceryDao().softDeleteProduct(product.storeId, product.id)
                    Toast.makeText(this@InventoryActivity, "تم حذف الصنف", Toast.LENGTH_SHORT).show()
                    loadInventory()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun showRecordPurchaseDialog() {
        if (allProducts.isEmpty()) {
            Toast.makeText(this, "أضف منتجاً أولاً قبل تسجيل فاتورة مشتريات", Toast.LENGTH_SHORT).show()
            return
        }
        val names = allProducts.map { "${it.name} (متوفر: ${it.quantity})" }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 20, 40, 10)
            layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
        }
        val spinner = Spinner(this).apply {
            adapter = ArrayAdapter(this@InventoryActivity, android.R.layout.simple_spinner_item, names).apply {
                setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
            }
        }
        val etSupplier = EditText(this).apply { hint = "اسم المورد (اختياري)" }
        val etQty = EditText(this).apply {
            hint = "الكمية المشتراة"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        }
        val etUnitCost = EditText(this).apply {
            hint = "سعر تكلفة الوحدة"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        }
        container.addView(spinner)
        container.addView(etSupplier)
        container.addView(etQty)
        container.addView(etUnitCost)

        AlertDialog.Builder(this)
            .setTitle("تسجيل فاتورة مشتريات وتوريد مخزون")
            .setView(container)
            .setPositiveButton("حفظ التوريد") { _, _ ->
                val product = allProducts[spinner.selectedItemPosition]
                val qty = etQty.text.toString().toDoubleOrNull() ?: 0.0
                val unitCost = etUnitCost.text.toString().toDoubleOrNull() ?: product.costPrice
                if (qty <= 0.0) {
                    Toast.makeText(this, "أدخل كمية مشتراة صالحة", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@InventoryActivity)
                    val dao = db.groceryDao()
                    val now = session.updateAndGetHighWatermarkMillis()
                    val purchase = PurchaseEntity(
                        storeId = product.storeId,
                        productId = product.id,
                        productName = product.name,
                        supplierName = etSupplier.text.toString().trim().ifBlank { null },
                        quantity = qty,
                        unitCost = unitCost,
                        totalCost = GroceryDomainRules.round2(qty * unitCost),
                        createdAt = GroceryDomainRules.formatDateTime(now),
                        createdAtMillis = now,
                    )
                    val purchaseId = dao.recordPurchaseTransaction(purchase)
                    session.enqueueOfflineSync(
                        dao,
                        product.storeId,
                        "purchase",
                        purchaseId,
                        "upsert",
                        JSONObject().apply {
                            put("product_name", product.name)
                            put("quantity", qty)
                            put("unit_cost", unitCost)
                            put("total_cost", purchase.totalCost)
                        },
                    )
                    Toast.makeText(this@InventoryActivity, "تم تسجيل المشتريات وتحديث المخزون", Toast.LENGTH_SHORT).show()
                    loadInventory()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }
}
