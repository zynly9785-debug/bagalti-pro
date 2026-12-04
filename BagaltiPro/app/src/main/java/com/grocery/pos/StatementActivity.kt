package com.grocery.pos

import android.graphics.Color
import android.os.Bundle
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.cardview.widget.CardView
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.launch

class StatementActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private var shareStatementText: String = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_statement)

        session = GrocerySessionManager(this)
        val customerId = intent.getLongExtra("customer_id", 0L)

        val tvCustomerTitle = findViewById<TextView>(R.id.tvCustomerTitle)
        val tvTotalDebt = findViewById<TextView>(R.id.tvStatementTotalDebt)
        val rvInvoices = findViewById<RecyclerView>(R.id.rvInvoices)
        val btnShareStatement = findViewById<Button>(R.id.btnShareStatement)

        rvInvoices.layoutManager = LinearLayoutManager(this)

        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@StatementActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val customer = dao.getCustomerById(storeId, customerId)
            if (customer == null) {
                tvCustomerTitle.text = "لم يتم العثور على بيانات العميل"
                return@launch
            }

            tvCustomerTitle.text = "العميل: ${customer.name} ${customer.phone?.let { "($it)" }.orEmpty()}"
            tvTotalDebt.text = "إجمالي المديونية الحالية: ${BarcodeAndPrinterHelper.formatMoney(customer.totalDebt)}"

            val sales = dao.getCustomerSales(storeId, customerId)
            val payments = dao.getCustomerPayments(storeId, customerId)

            val entries = mutableListOf<Pair<String, String>>()
            sales.forEach { s ->
                entries.add(
                    s.createdAt to "فاتورة #${s.id} (${s.paymentType}) | الإجمالي: ${BarcodeAndPrinterHelper.formatMoney(s.totalAmount)} | المدفوع: ${BarcodeAndPrinterHelper.formatMoney(s.paidAmount)} | الآجل: ${BarcodeAndPrinterHelper.formatMoney(s.remainingAmount)}",
                )
            }
            payments.forEach { p ->
                entries.add(
                    p.createdAt to "سند قبض #${p.id} | سداد: ${BarcodeAndPrinterHelper.formatMoney(p.amount)}",
                )
            }
            entries.sortByDescending { it.first }

            rvInvoices.adapter = StatementAdapter(entries)

            shareStatementText = buildString {
                appendLine("📒 كشف حساب العميل - ${session.getStoreName()}")
                appendLine("العميل: ${customer.name}")
                appendLine("إجمالي المديونية الحالية: ${BarcodeAndPrinterHelper.formatMoney(customer.totalDebt)}")
                appendLine("────────────────────")
                if (entries.isEmpty()) {
                    appendLine("لا توجد حركات مسجلة حتى الآن.")
                } else {
                    entries.forEach { (date, desc) ->
                        appendLine("• $date : $desc")
                    }
                }
            }
        }

        btnShareStatement.setOnClickListener {
            if (shareStatementText.isNotBlank()) {
                BarcodeAndPrinterHelper.shareText(this, "مشاركة كشف حساب العميل", shareStatementText)
            }
        }
    }

    private class StatementAdapter(
        private val rows: List<Pair<String, String>>,
    ) : RecyclerView.Adapter<StatementAdapter.VH>() {

        class VH(card: CardView, val tvDate: TextView, val tvDesc: TextView) : RecyclerView.ViewHolder(card)

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
            val ctx = parent.context
            val density = ctx.resources.displayMetrics.density
            fun dp(v: Int) = (v * density + 0.5f).toInt()
            val card = CardView(ctx).apply {
                radius = dp(10).toFloat()
                cardElevation = dp(1).toFloat()
                setCardBackgroundColor(Color.WHITE)
                layoutParams = RecyclerView.LayoutParams(-1, -2).apply { bottomMargin = dp(8) }
            }
            val box = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(8), dp(12), dp(8))
                layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
            }
            val tvDate = TextView(ctx).apply { textSize = 11.5f; setTextColor(Color.GRAY) }
            val tvDesc = TextView(ctx).apply { textSize = 13.5f; setTextColor(Color.rgb(31, 41, 55)) }
            box.addView(tvDate)
            box.addView(tvDesc)
            card.addView(box)
            return VH(card, tvDate, tvDesc)
        }

        override fun onBindViewHolder(holder: VH, position: Int) {
            holder.tvDate.text = rows[position].first
            holder.tvDesc.text = rows[position].second
        }

        override fun getItemCount(): Int = rows.size
    }
}
