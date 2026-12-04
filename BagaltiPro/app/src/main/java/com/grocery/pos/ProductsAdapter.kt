package com.grocery.pos

import android.graphics.Color
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.cardview.widget.CardView
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.button.MaterialButton
import com.grocery.pos.data.ProductEntity

class ProductsAdapter(
    private var items: List<ProductEntity>,
    private val primaryButtonLabel: String = "إجراء",
    private val onProductClick: (ProductEntity) -> Unit,
    private val onSecondaryClick: ((ProductEntity) -> Unit)? = null,
) : RecyclerView.Adapter<ProductsAdapter.ViewHolder>() {

    fun submitList(newItems: List<ProductEntity>) {
        items = newItems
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
        val row = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
        }
        val infoCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        }
        val tvName = TextView(ctx).apply {
            textSize = 15f
            setTextColor(Color.rgb(31, 41, 55))
            setTypeface(null, android.graphics.Typeface.BOLD)
        }
        val tvMeta = TextView(ctx).apply {
            textSize = 12.5f
            setTextColor(Color.rgb(107, 114, 128))
        }
        infoCol.addView(tvName)
        infoCol.addView(tvMeta)

        val btnAction = MaterialButton(ctx).apply {
            text = primaryButtonLabel
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(11, 61, 46))
        }

        row.addView(infoCol)
        row.addView(btnAction)
        card.addView(row)
        return ViewHolder(card, tvName, tvMeta, btnAction)
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        val item = items[position]
        holder.tvName.text = item.name
        val stockWarn = if (item.quantity <= item.minStock) " ⚠️ مخزون منخفض" else ""
        holder.tvMeta.text =
            "البيع: ${BarcodeAndPrinterHelper.formatMoney(item.salePrice)} | المتوفر: ${item.quantity} ${item.unitType}$stockWarn"
        holder.tvMeta.setTextColor(
            if (item.quantity <= item.minStock) Color.rgb(139, 46, 46) else Color.rgb(107, 114, 128),
        )
        holder.btnAction.setOnClickListener { onProductClick(item) }
        holder.itemView.setOnClickListener {
            (onSecondaryClick ?: onProductClick).invoke(item)
        }
    }

    override fun getItemCount(): Int = items.size

    class ViewHolder(
        view: CardView,
        val tvName: TextView,
        val tvMeta: TextView,
        val btnAction: MaterialButton,
    ) : RecyclerView.ViewHolder(view)
}
