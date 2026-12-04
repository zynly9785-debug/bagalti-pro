package com.grocery.pos

import android.Manifest
import android.app.AlertDialog
import android.content.pm.PackageManager
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.button.MaterialButton
import com.grocery.pos.data.CustomerEntity
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.ProductEntity
import com.grocery.pos.data.SaleEntity
import com.grocery.pos.data.SaleItemEntity
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.launch
import org.json.JSONObject

class PosActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var adapter: ProductsAdapter

    private lateinit var tvPosLockBanner: TextView
    private lateinit var tvCartSummary: TextView
    private lateinit var etPosSearch: EditText
    private lateinit var btnPosScan: MaterialButton
    private lateinit var btnFreeInvoice: MaterialButton
    private lateinit var btnCheckoutCash: MaterialButton
    private lateinit var btnCheckoutCredit: MaterialButton
    private lateinit var btnClearPos: MaterialButton

    private var catalog: List<ProductEntity> = emptyList()
    private val cart = linkedMapOf<Long, CartLine>()
    private var isLocked = false

    private data class CartLine(
        val product: ProductEntity,
        var qty: Double,
    )

    private val barcodeLauncher = registerForActivityResult(ScanContract()) { result ->
        val raw = result.contents ?: return@registerForActivityResult
        val scanned = GroceryDomainRules.normalizeBarcode(raw)
        val matched = catalog.firstOrNull { GroceryDomainRules.areBarcodesEquivalent(it.barcode, scanned) }
        if (matched != null) {
            addToCart(matched)
            Toast.makeText(this, "تمت إضافة ${matched.name} إلى السلة", Toast.LENGTH_SHORT).show()
        } else {
            etPosSearch.setText(scanned)
            Toast.makeText(this, "لم يُعثر على صنف بالباركود $scanned", Toast.LENGTH_LONG).show()
        }
    }

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) startBarcodeScan()
        else Toast.makeText(this, "يرجى منح صلاحية الكاميرا لمسح الباركود", Toast.LENGTH_LONG).show()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_pos)

        session = GrocerySessionManager(this)
        tvPosLockBanner = findViewById(R.id.tvPosLockBanner)
        tvCartSummary = findViewById(R.id.tvCartSummary)
        etPosSearch = findViewById(R.id.etPosSearch)
        btnPosScan = findViewById(R.id.btnPosScan)
        btnFreeInvoice = findViewById(R.id.btnFreeInvoice)
        btnCheckoutCash = findViewById(R.id.btnCheckoutCash)
        btnCheckoutCredit = findViewById(R.id.btnCheckoutCredit)
        btnClearPos = findViewById(R.id.btnClearPos)

        val rvPosProducts = findViewById<RecyclerView>(R.id.rvPosProducts)
        val bottomNav = findViewById<BottomNavigationView>(R.id.bottomNav)
        GrocerySessionManager.bindBottomNavigation(this, bottomNav, R.id.nav_pos)

        adapter = ProductsAdapter(
            items = emptyList(),
            primaryButtonLabel = "+ أضف",
            onProductClick = { product ->
                if (!isLocked) addToCart(product)
                else Toast.makeText(this, "الاشتراك منتهي: عمليات البيع موقوفة", Toast.LENGTH_SHORT).show()
            },
        )
        rvPosProducts.layoutManager = LinearLayoutManager(this)
        rvPosProducts.adapter = adapter

        etPosSearch.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = filterCatalog(s?.toString().orEmpty())
            override fun afterTextChanged(s: Editable?) = Unit
        })

        btnPosScan.setOnClickListener {
            if (isLocked) return@setOnClickListener
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                startBarcodeScan()
            } else {
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
        }

        btnFreeInvoice.setOnClickListener {
            if (!isLocked) showFreeInvoiceDialog()
        }
        btnCheckoutCash.setOnClickListener {
            if (!isLocked) checkoutCart(isCredit = false)
        }
        btnCheckoutCredit.setOnClickListener {
            if (!isLocked) checkoutCart(isCredit = true)
        }
        btnClearPos.setOnClickListener {
            cart.clear()
            updateCartSummary()
        }
    }

    override fun onResume() {
        super.onResume()
        loadPosState()
    }

    private fun loadPosState() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@PosActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val sub = session.evaluateCurrentStoreSubscription(dao)
            isLocked = sub.isLocked

            tvPosLockBanner.visibility = if (isLocked) View.VISIBLE else View.GONE
            if (isLocked) tvPosLockBanner.text = sub.lockReason

            val enabled = !isLocked
            btnPosScan.isEnabled = enabled
            btnFreeInvoice.isEnabled = enabled
            btnCheckoutCash.isEnabled = enabled
            btnCheckoutCredit.isEnabled = enabled
            btnClearPos.isEnabled = enabled
            listOf(btnPosScan, btnFreeInvoice, btnCheckoutCash, btnCheckoutCredit, btnClearPos).forEach {
                it.alpha = if (enabled) 1f else 0.45f
            }

            catalog = dao.getActiveProducts(storeId)
            filterCatalog(etPosSearch.text.toString())
            updateCartSummary()
        }
    }

    private fun filterCatalog(query: String) {
        val raw = query.trim().lowercase()
        val norm = GroceryDomainRules.normalizeBarcode(query).lowercase()
        val filtered = if (raw.isEmpty()) catalog else catalog.filter {
            it.name.lowercase().contains(raw) || GroceryDomainRules.normalizeBarcode(it.barcode).lowercase().contains(norm)
        }
        adapter.submitList(filtered)
    }

    private fun startBarcodeScan() {
        val options = ScanOptions().apply {
            setPrompt("امسح باركود الصنف لإضافته للفاتورة")
            setBeepEnabled(true)
            setOrientationLocked(false)
            setDesiredBarcodeFormats(ScanOptions.ALL_CODE_TYPES)
        }
        barcodeLauncher.launch(options)
    }

    private fun addToCart(product: ProductEntity) {
        val line = cart[product.id]
        if (line == null) {
            cart[product.id] = CartLine(product, 1.0)
        } else {
            line.qty += 1.0
        }
        updateCartSummary()
    }

    private fun updateCartSummary() {
        val count = cart.size
        val total = cart.values.sumOf { it.product.salePrice * it.qty }
        tvCartSummary.text = "السلة: $count صنف | الإجمالي: ${BarcodeAndPrinterHelper.formatMoney(total)}"
    }

    private fun checkoutCart(isCredit: Boolean) {
        if (cart.isEmpty()) {
            Toast.makeText(this, "السلة فارغة؛ اختر أصنافاً أو استخدم الفاتورة الحرة", Toast.LENGTH_SHORT).show()
            return
        }
        val subtotal = cart.values.sumOf { it.product.salePrice * it.qty }
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@PosActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val customers = dao.getCustomers(storeId)

            if (!isCredit) {
                finalizeSale(
                    total = subtotal,
                    paid = subtotal,
                    remaining = 0.0,
                    paymentType = "نقداً",
                    customer = null,
                    isFreeInvoice = false,
                    notes = null,
                    lines = cart.values.toList(),
                )
                return@launch
            }

            if (customers.isEmpty()) {
                Toast.makeText(this@PosActivity, "أضف عميلاً في شاشة العملاء أولاً للبيع الآجل", Toast.LENGTH_LONG).show()
                return@launch
            }

            val box = LinearLayout(this@PosActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(40, 20, 40, 10)
                layoutDirection = View.LAYOUT_DIRECTION_RTL
            }
            val spCustomer = Spinner(this@PosActivity).apply {
                adapter = ArrayAdapter(
                    this@PosActivity,
                    android.R.layout.simple_spinner_item,
                    customers.map { "${it.name} (الدين: ${BarcodeAndPrinterHelper.formatMoney(it.totalDebt)})" },
                ).apply { setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item) }
            }
            val etPaid = EditText(this@PosActivity).apply {
                hint = "المبلغ المدفوع مقدماً (0 إذا آجل بالكامل)"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
                setText("0")
            }
            box.addView(spCustomer)
            box.addView(etPaid)

            AlertDialog.Builder(this@PosActivity)
                .setTitle("تأكيد فاتورة بيع آجل (${BarcodeAndPrinterHelper.formatMoney(subtotal)})")
                .setView(box)
                .setPositiveButton("اعتماد الفاتورة") { _, _ ->
                    val chosenCustomer = customers[spCustomer.selectedItemPosition]
                    val paidInput = etPaid.text.toString().toDoubleOrNull() ?: 0.0
                    val split = GroceryDomainRules.calculateSaleSplit(subtotal, 0.0, paidInput, isCreditSale = true)
                    lifecycleScope.launch {
                        finalizeSale(
                            total = split.totalAmount,
                            paid = split.paidAmount,
                            remaining = split.remainingAmount,
                            paymentType = "آجل",
                            customer = chosenCustomer,
                            isFreeInvoice = false,
                            notes = null,
                            lines = cart.values.toList(),
                        )
                    }
                }
                .setNegativeButton("إلغاء", null)
                .show()
        }
    }

    private fun showFreeInvoiceDialog() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@PosActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val customers = dao.getCustomers(storeId)

            val box = LinearLayout(this@PosActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(40, 20, 40, 10)
                layoutDirection = View.LAYOUT_DIRECTION_RTL
            }
            val etDesc = EditText(this@PosActivity).apply { hint = "وصف / بيان الفاتورة الحرة" }
            val etAmount = EditText(this@PosActivity).apply {
                hint = "إجمالي الفاتورة (ر.ي)"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            }
            val spPayType = Spinner(this@PosActivity).apply {
                adapter = ArrayAdapter(this@PosActivity, android.R.layout.simple_spinner_item, arrayOf("نقداً", "آجل")).apply {
                    setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
                }
            }
            val customerOptions = listOf("بدون عميل (للنقدي)") + customers.map { "${it.name} (${BarcodeAndPrinterHelper.formatMoney(it.totalDebt)})" }
            val spCustomer = Spinner(this@PosActivity).apply {
                adapter = ArrayAdapter(this@PosActivity, android.R.layout.simple_spinner_item, customerOptions).apply {
                    setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
                }
            }
            val etPaid = EditText(this@PosActivity).apply {
                hint = "المبلغ المدفوع (للآجل)"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
                setText("0")
            }
            box.addView(etDesc)
            box.addView(etAmount)
            box.addView(spPayType)
            box.addView(spCustomer)
            box.addView(etPaid)

            AlertDialog.Builder(this@PosActivity)
                .setTitle("إنشاء فاتورة حرة")
                .setView(box)
                .setPositiveButton("حفظ الفاتورة") { _, _ ->
                    val amount = etAmount.text.toString().toDoubleOrNull() ?: 0.0
                    if (amount <= 0.0) {
                        Toast.makeText(this@PosActivity, "أدخل مبلغاً أكبر من صفر", Toast.LENGTH_SHORT).show()
                        return@setPositiveButton
                    }
                    val payType = spPayType.selectedItem.toString()
                    val isCredit = payType == "آجل"
                    val custIndex = spCustomer.selectedItemPosition - 1
                    val customer = if (custIndex >= 0 && custIndex < customers.size) customers[custIndex] else null
                    if (isCredit && customer == null) {
                        Toast.makeText(this@PosActivity, "يرجى اختيار الزبون للفاتورة الآجلة", Toast.LENGTH_LONG).show()
                        return@setPositiveButton
                    }
                    val paidVal = if (isCredit) (etPaid.text.toString().toDoubleOrNull() ?: 0.0) else amount
                    val split = GroceryDomainRules.calculateSaleSplit(amount, 0.0, paidVal, isCreditSale = isCredit)
                    val notes = etDesc.text.toString().trim().ifBlank { "فاتورة حرة" }
                    lifecycleScope.launch {
                        finalizeSale(
                            total = split.totalAmount,
                            paid = split.paidAmount,
                            remaining = split.remainingAmount,
                            paymentType = payType,
                            customer = customer,
                            isFreeInvoice = true,
                            notes = notes,
                            lines = emptyList(),
                        )
                    }
                }
                .setNegativeButton("إلغاء", null)
                .show()
        }
    }

    private suspend fun finalizeSale(
        total: Double,
        paid: Double,
        remaining: Double,
        paymentType: String,
        customer: CustomerEntity?,
        isFreeInvoice: Boolean,
        notes: String?,
        lines: List<CartLine>,
    ) {
        val db = GrocerySessionManager.ensureDatabaseReady(this)
        val dao = db.groceryDao()
        val storeId = session.getActiveStoreId()
        val now = session.updateAndGetHighWatermarkMillis()
        val openShift = dao.getOpenDrawerShift(storeId)

        val sale = SaleEntity(
            storeId = storeId,
            customerId = customer?.id,
            customerName = customer?.name,
            totalAmount = total,
            paidAmount = paid,
            remainingAmount = remaining,
            paymentType = paymentType,
            isFreeInvoice = if (isFreeInvoice) 1 else 0,
            notes = notes,
            drawerShiftId = openShift?.id,
            createdAt = GroceryDomainRules.formatDateTime(now),
            createdAtMillis = now,
        )
        val saleItems = lines.map { line ->
            SaleItemEntity(
                saleId = 0L,
                productId = line.product.id,
                productName = line.product.name,
                qty = line.qty,
                price = line.product.salePrice,
                costPrice = line.product.costPrice,
                subtotal = GroceryDomainRules.round2(line.qty * line.product.salePrice),
            )
        }

        val saleId = dao.completeSaleTransaction(sale, saleItems)
        val savedSale = sale.copy(id = saleId)

        val refreshedCustomer = if (customer != null) dao.getCustomerById(storeId, customer.id) else null
        session.enqueueOfflineSync(
            dao,
            storeId,
            "sale",
            saleId,
            "upsert",
            JSONObject().apply {
                put("total_amount", total)
                put("paid_amount", paid)
                put("remaining_amount", remaining)
                put("payment_type", paymentType)
                put("created_at", savedSale.createdAt)
            },
        )

        if (!isFreeInvoice) {
            cart.clear()
            updateCartSummary()
        }
        loadPosState()

        val receiptText = BarcodeAndPrinterHelper.buildInvoiceShareText(
            storeName = session.getStoreName(),
            sale = savedSale,
            items = saleItems,
            customerName = customer?.name,
            customerTotalDebtAfterSale = refreshedCustomer?.totalDebt,
        )

        AlertDialog.Builder(this)
            .setTitle("تم حفظ الفاتورة #$saleId بنجاح")
            .setMessage(receiptText)
            .setPositiveButton("مشاركة الفاتورة") { _, _ ->
                BarcodeAndPrinterHelper.shareText(this, "مشاركة فاتورة #$saleId", receiptText)
            }
            .setNeutralButton("طباعة حرارية") { _, _ ->
                lifecycleScope.launch {
                    val (_, msg) = BarcodeAndPrinterHelper.printThermalReceipt(this@PosActivity, receiptText)
                    Toast.makeText(this@PosActivity, msg, Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton("إغلاق", null)
            .show()
    }
}
