package com.grocery.pos

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.SaleEntity
import com.grocery.pos.data.SaleItemEntity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.nio.charset.StandardCharsets
import java.text.DecimalFormat
import java.util.UUID

object BarcodeAndPrinterHelper {

    private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private val money = DecimalFormat("#,##0.##")

    fun resolveBluetoothAdapter(context: Context): BluetoothAdapter? {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return manager?.adapter ?: @Suppress("DEPRECATION") BluetoothAdapter.getDefaultAdapter()
    }

    fun formatMoney(value: Double): String = "${money.format(value)} ر.ي"

    fun buildInvoiceShareText(
        storeName: String,
        sale: SaleEntity,
        items: List<SaleItemEntity>,
        customerName: String? = null,
        customerTotalDebtAfterSale: Double? = null,
    ): String {
        val sb = StringBuilder()
        sb.appendLine("🧾 فاتورة مبيعات - $storeName")
        sb.appendLine("رقم الفاتورة: #${sale.id}")
        sb.appendLine("التاريخ: ${sale.createdAt}")
        if (!customerName.isNullOrBlank()) {
            sb.appendLine("العميل: $customerName")
        }
        sb.appendLine("نوع الدفع: ${sale.paymentType}${if (sale.isFreeInvoice == 1) " (فاتورة حرة)" else ""}")
        sb.appendLine("────────────────────")
        if (items.isNotEmpty()) {
            for (item in items) {
                sb.appendLine("• ${item.productName ?: "صنف"} × ${money.format(item.qty)} = ${formatMoney(item.subtotal)}")
            }
        } else if (!sale.notes.isNullOrBlank()) {
            sb.appendLine("البيان: ${sale.notes}")
        }
        sb.appendLine("────────────────────")
        sb.appendLine("إجمالي الفاتورة: ${formatMoney(sale.totalAmount)}")
        sb.appendLine("المدفوع: ${formatMoney(sale.paidAmount)}")
        if (sale.remainingAmount > 0.0) {
            sb.appendLine("المتبقي من الفاتورة: ${formatMoney(sale.remainingAmount)}")
        }
        if (sale.paymentType.contains("آجل") && customerTotalDebtAfterSale != null) {
            sb.appendLine("إجمالي المديونية الحالية للزبون: ${formatMoney(customerTotalDebtAfterSale)}")
        }
        sb.appendLine("شكراً لتعاملكم مع $storeName")
        return sb.toString()
    }

    fun shareText(context: Context, title: String, content: String) {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, title)
            putExtra(Intent.EXTRA_TEXT, content)
        }
        context.startActivity(Intent.createChooser(intent, title))
    }

    @SuppressLint("MissingPermission")
    suspend fun printThermalReceipt(context: Context, text: String): Pair<Boolean, String> = withContext(Dispatchers.IO) {
        val prefs = context.getSharedPreferences(GrocerySessionManager.PREFS_NAME, Context.MODE_PRIVATE)
        val address = prefs.getString("thermal_printer_address", "").orEmpty()
        if (address.isBlank()) {
            return@withContext false to "لا توجد طابعة مربوطة. اربط طابعة بلوتوث من الإعدادات أولاً."
        }
        val adapter = resolveBluetoothAdapter(context)
            ?: return@withContext false to "الجهاز لا يدعم البلوتوث."
        if (!adapter.isEnabled) {
            return@withContext false to "البلوتوث مغلق. فعّل البلوتوث أولاً."
        }
        return@withContext try {
            val device = adapter.getRemoteDevice(address)
            val socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
            adapter.cancelDiscovery()
            socket.connect()
            socket.outputStream.use { os ->
                // ESC/POS Initialize + Text + Feed
                os.write(byteArrayOf(0x1B, 0x40))
                os.write(text.toByteArray(StandardCharsets.UTF_8))
                os.write("\n\n\n".toByteArray(StandardCharsets.UTF_8))
                os.flush()
            }
            socket.close()
            true to "تمت الطباعة بنجاح على ${device.name ?: address}"
        } catch (ex: Exception) {
            false to "تعذر الاتصال بالطابعة: ${ex.message ?: "خطأ بلوتوث"}"
        }
    }

    fun currentTimeString(nowMillis: Long): String = GroceryDomainRules.formatDateTime(nowMillis)
}
