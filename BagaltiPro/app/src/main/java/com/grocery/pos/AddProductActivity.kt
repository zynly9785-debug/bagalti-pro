package com.grocery.pos

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.ProductEntity
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.launch
import org.json.JSONObject

class AddProductActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var etName: EditText
    private lateinit var etBarcode: EditText
    private lateinit var etCostPrice: EditText
    private lateinit var etSalePrice: EditText
    private lateinit var etQuantity: EditText
    private lateinit var spUnitType: Spinner
    private lateinit var layoutCartonFields: LinearLayout
    private lateinit var etCartonPrice: EditText
    private lateinit var etPiecesInCarton: EditText

    private val barcodeLauncher = registerForActivityResult(ScanContract()) { result ->
        val raw = result.contents ?: return@registerForActivityResult
        val scanned = GroceryDomainRules.normalizeBarcode(raw)
        etBarcode.setText(scanned)
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@AddProductActivity)
            val storeId = session.getActiveStoreId()
            val existing = db.groceryDao().getProductByBarcode(storeId, scanned)
            if (existing != null) {
                Toast.makeText(
                    this@AddProductActivity,
                    "تنبيه: الباركود مسجل مسبقاً للمنتج: ${existing.name}",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            startBarcodeScan()
        } else {
            Toast.makeText(this, "يرجى منح صلاحية الكاميرا لمسح الباركود", Toast.LENGTH_LONG).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_add_product)

        session = GrocerySessionManager(this)

        etName = findViewById(R.id.etName)
        etBarcode = findViewById(R.id.etBarcode)
        etCostPrice = findViewById(R.id.etCostPrice)
        etSalePrice = findViewById(R.id.etSalePrice)
        etQuantity = findViewById(R.id.etQuantity)
        spUnitType = findViewById(R.id.spUnitType)
        layoutCartonFields = findViewById(R.id.layoutCartonFields)
        etCartonPrice = findViewById(R.id.etCartonPrice)
        etPiecesInCarton = findViewById(R.id.etPiecesInCarton)

        val btnScanBarcode = findViewById<Button>(R.id.btnScanBarcode)
        val btnSaveProduct = findViewById<Button>(R.id.btnSaveProduct)

        val units = arrayOf("قطعة", "كرتون", "كيلو")
        spUnitType.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, units).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        spUnitType.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                layoutCartonFields.visibility = if (units[position] == "كرتون") View.VISIBLE else View.GONE
            }

            override fun onNothingSelected(parent: AdapterView<*>?) = Unit
        }

        btnScanBarcode.setOnClickListener {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                startBarcodeScan()
            } else {
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
        }

        btnSaveProduct.setOnClickListener { saveProduct() }
    }

    private fun startBarcodeScan() {
        val options = ScanOptions().apply {
            setPrompt("وجّه الكاميرا نحو باركود الصنف")
            setBeepEnabled(true)
            setOrientationLocked(false)
            setDesiredBarcodeFormats(ScanOptions.ALL_CODE_TYPES)
        }
        barcodeLauncher.launch(options)
    }

    private fun saveProduct() {
        val name = etName.text.toString().trim()
        val barcode = GroceryDomainRules.normalizeBarcode(etBarcode.text.toString()).ifBlank { null }
        val unitType = spUnitType.selectedItem?.toString() ?: "قطعة"
        val costStr = etCostPrice.text.toString().trim()
        val saleStr = etSalePrice.text.toString().trim()
        val qtyStr = etQuantity.text.toString().trim()

        if (name.isEmpty() || saleStr.isEmpty() || qtyStr.isEmpty()) {
            Toast.makeText(this, "يرجى تعبئة الحقول الأساسية: الاسم، سعر البيع، الكمية", Toast.LENGTH_SHORT).show()
            return
        }

        var costPrice = costStr.toDoubleOrNull() ?: 0.0
        val salePrice = saleStr.toDoubleOrNull()
        val quantity = qtyStr.toDoubleOrNull()
        if (salePrice == null || quantity == null) {
            Toast.makeText(this, "يرجى إدخال أرقام صحيحة للأسعار والكمية", Toast.LENGTH_SHORT).show()
            return
        }

        var piecesPerCarton = 1
        if (unitType == "كرتون") {
            val cartonPrice = etCartonPrice.text.toString().trim().toDoubleOrNull() ?: 0.0
            val piecesCount = etPiecesInCarton.text.toString().trim().toDoubleOrNull() ?: 0.0
            if (cartonPrice > 0.0 && piecesCount > 0.0) {
                val breakdown = GroceryDomainRules.calculateCartonUnitPrices(cartonPrice, salePrice * piecesCount, piecesCount)
                costPrice = breakdown.unitCostPrice
                piecesPerCarton = piecesCount.toInt().coerceAtLeast(1)
            }
        }

        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@AddProductActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            if (barcode != null) {
                val existing = dao.getProductByBarcode(storeId, barcode)
                if (existing != null) {
                    Toast.makeText(this@AddProductActivity, "الباركود مسجل مسبقاً للمنتج: ${existing.name}", Toast.LENGTH_LONG).show()
                    return@launch
                }
            }

            val now = session.updateAndGetHighWatermarkMillis()
            val product = ProductEntity(
                storeId = storeId,
                name = name,
                barcode = barcode,
                unitType = unitType,
                costPrice = costPrice,
                salePrice = salePrice,
                quantity = quantity,
                minStock = 5.0,
                piecesPerCarton = piecesPerCarton,
                updatedAt = now,
                isActive = 1,
            )
            val insertedId = dao.insertProduct(product)
            if (insertedId > 0L) {
                session.enqueueOfflineSync(
                    dao,
                    storeId,
                    "product",
                    insertedId,
                    "upsert",
                    JSONObject().apply {
                        put("name", name)
                        put("barcode", barcode ?: "")
                        put("unit_type", unitType)
                        put("cost_price", costPrice)
                        put("sale_price", salePrice)
                        put("quantity", quantity)
                    },
                )
                Toast.makeText(this@AddProductActivity, "تم إضافة المنتج بنجاح!", Toast.LENGTH_SHORT).show()
                finish()
            } else {
                Toast.makeText(this@AddProductActivity, "فشل حفظ المنتج", Toast.LENGTH_SHORT).show()
            }
        }
    }
}
