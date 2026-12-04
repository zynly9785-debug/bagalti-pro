package com.grocery.pos

import android.graphics.Color
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.cardview.widget.CardView
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.button.MaterialButton
import com.grocery.pos.data.CustomerEntity

class CustomersAdapter(
    private var items: List<CustomerEntity>,
    private var actionsEnabled: Boolean = true,
    private val onPayClick: (CustomerEntity) -> Unit,
    private val onStatementClick: (CustomerEntity) -> Unit,
) : RecyclerView.Adapter<CustomersAdapter.ViewHolder>() {

    fun submitList(newItems: List<CustomerEntity>, enabled: Boolean) {
        items = newItems
        actionsEnabled = enabled
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ViewHolder {
        val ctx = parent.context
        val density = ctx.resources.displayMetrics.density
        fun dp(v: Int) = (v * density + 0.5f).toInt()

        val card = CardView(ctx).apply {
            radius = dp(12).toFloat()
            cardElevation = dp(2).toFloat()
            setCardBackgroundColor(Color.WHITE)
            layoutParams = RecyclerView.LayoutParams(-1, -2).apply {
                bottomMargin = dp(8)
            }
        }
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
        }
        val tvName = TextView(ctx).apply {
            textSize = 15.5f
            setTextColor(Color.rgb(31, 41, 55))
            setTypeface(null, android.graphics.Typeface.BOLD)
        }
        val tvDebt = TextView(ctx).apply {
            textSize = 13.5f
            setPadding(0, dp(4), 0, dp(8))
        }
        val actions = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.START
        }
        val btnPay = MaterialButton(ctx).apply {
            text = "سند قبض (تسديد)"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(11, 61, 46))
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(6) }
        }
        val btnStatement = MaterialButton(ctx).apply {
            text = "كشف الحساب"
            setTextColor(Color.rgb(6, 35, 26))
            setBackgroundColor(Color.rgb(201, 169, 97))
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        }
        actions.addView(btnPay)
        actions.addView(btnStatement)
        body.addView(tvName)
        body.addView(tvDebt)
        body.addView(actions)
        card.addView(body)
        return ViewHolder(card, tvName, tvDebt, btnPay, btnStatement)
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        val item = items[position]
        val phoneText = item.phone?.takeIf { it.isNotBlank() }?.let { " • $it" } ?: ""
        holder.tvName.text = "${item.name}$phoneText"
        holder.tvDebt.text = "إجمالي المديونية: ${BarcodeAndPrinterHelper.formatMoney(item.totalDebt)}"
        holder.tvDebt.setTextColor(if (item.totalDebt > 0) Color.rgb(139, 46, 46) else Color.rgb(11, 61, 46))

        holder.btnPay.isEnabled = actionsEnabled
        holder.btnStatement.isEnabled = actionsEnabled
        holder.btnPay.alpha = if (actionsEnabled) 1f else 0.45f
        holder.btnStatement.alpha = if (actionsEnabled) 1f else 0.45f

        holder.btnPay.setOnClickListener { onPayClick(item) }
        holder.btnStatement.setOnClickListener { onStatementClick(item) }
    }

    override fun getItemCount(): Int = items.size

    class ViewHolder(
        view: CardView,
        val tvName: TextView,
        val tvDebt: TextView,
        val btnPay: MaterialButton,
        val btnStatement: MaterialButton,
    ) : RecyclerView.ViewHolder(view)
}
