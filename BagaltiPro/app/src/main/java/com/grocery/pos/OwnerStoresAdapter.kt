package com.grocery.pos

import android.graphics.Color
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.cardview.widget.CardView
import androidx.recyclerview.widget.RecyclerView
import com.grocery.pos.data.StoreEntity

class OwnerStoresAdapter(
    private var items: List<StoreEntity>,
    private val onStoreClick: (StoreEntity) -> Unit,
) : RecyclerView.Adapter<OwnerStoresAdapter.ViewHolder>() {

    fun submitList(newItems: List<StoreEntity>) {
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
            layoutParams = RecyclerView.LayoutParams(-1, -2).apply { bottomMargin = dp(8) }
        }
        val box = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
        }
        val tvTitle = TextView(ctx).apply {
            textSize = 15f
            setTextColor(Color.rgb(31, 41, 55))
            setTypeface(null, android.graphics.Typeface.BOLD)
        }
        val tvInfo = TextView(ctx).apply {
            textSize = 12.5f
            setTextColor(Color.rgb(107, 114, 128))
        }
        box.addView(tvTitle)
        box.addView(tvInfo)
        card.addView(box)
        return ViewHolder(card, tvTitle, tvInfo)
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        val store = items[position]
        holder.tvTitle.text = "${store.storeName} (${store.ownerName})"
        holder.tvInfo.text = "الهاتف: ${store.phone} | الحالة: ${store.status}"
        holder.itemView.setOnClickListener { onStoreClick(store) }
    }

    override fun getItemCount(): Int = items.size

    class ViewHolder(view: CardView, val tvTitle: TextView, val tvInfo: TextView) : RecyclerView.ViewHolder(view)
}
