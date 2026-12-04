package com.grocery.pos

import android.app.AlertDialog
import android.app.DatePickerDialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.cardview.widget.CardView
import androidx.lifecycle.lifecycleScope
import com.grocery.pos.data.ExpenseEntity
import com.grocery.pos.data.GroceryDomainRules
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale

class ExpensesActivity : AppCompatActivity() {

    private val green = Color.rgb(11, 61, 46)
    private val ink = Color.rgb(31, 41, 55)
    private val muted = Color.rgb(107, 114, 128)
    private val ivory = Color.rgb(250, 248, 243)

    private lateinit var session: GrocerySessionManager
    private lateinit var listLayout: LinearLayout
    private lateinit var totalView: TextView
    private lateinit var countView: TextView

    companion object {
        private val CATEGORIES = arrayOf(
            "إيجار", "رواتب وأجور", "مشتريات تشغيلية", "كهرباء ومياه",
            "نقل وتوصيل", "صيانة", "اتصالات وإنترنت", "رسوم حكومية", "أخرى",
        )
        private val PAYMENTS = arrayOf("نقداً", "تحويل بنكي", "محفظة إلكترونية", "بطاقة", "آجل")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        session = GrocerySessionManager(this)
        buildScreen()
        loadExpenses()
    }

    private fun buildScreen() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(ivory)
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }
        val title = TextView(this).apply {
            text = "إدارة المصروفات"
            setTextColor(Color.WHITE)
            textSize = 20f
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), 0, dp(18), 0)
            setBackgroundColor(green)
        }
        root.addView(title, LinearLayout.LayoutParams(-1, dp(58)))

        val scroll = ScrollView(this)
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(20))
        }
        scroll.addView(content)
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))

        val summary = CardView(this).apply {
            radius = dp(14).toFloat()
            cardElevation = dp(2).toFloat()
            setCardBackgroundColor(Color.WHITE)
        }
        val summaryBody = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        totalView = label("0 ر.ي", 24, green, true)
        countView = label("عدد العمليات: 0", 13, muted, false)
        summaryBody.addView(label("إجمالي المصروفات المسجلة", 14, muted, true))
        summaryBody.addView(totalView)
        summaryBody.addView(countView)
        summary.addView(summaryBody)
        content.addView(summary, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) })

        val addBtn = Button(this).apply {
            text = "＋  إضافة مصروف"
            setTextColor(Color.WHITE)
            backgroundTintList = ColorStateList.valueOf(green)
            setOnClickListener { showExpenseDialog(null) }
        }
        content.addView(addBtn, LinearLayout.LayoutParams(-1, dp(52)).apply { bottomMargin = dp(14) })

        content.addView(label("سجل المصروفات", 17, ink, true), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
        listLayout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        content.addView(listLayout)
        setContentView(root)
    }

    private fun loadExpenses() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@ExpensesActivity)
            val storeId = session.getActiveStoreId()
            val items = db.groceryDao().getExpenses(storeId)

            listLayout.removeAllViews()
            val total = items.sumOf { it.amount }
            totalView.text = BarcodeAndPrinterHelper.formatMoney(total)
            countView.text = "عدد العمليات: ${items.size}"

            if (items.isEmpty()) {
                val empty = label("لا توجد مصروفات بعد. اضغط «إضافة مصروف» لتسجيل أول عملية.", 14, muted, false).apply {
                    gravity = Gravity.CENTER
                    setPadding(dp(12), dp(28), dp(12), dp(28))
                }
                listLayout.addView(empty)
                return@launch
            }

            items.forEach { addExpenseRow(it) }
        }
    }

    private fun addExpenseRow(exp: ExpenseEntity) {
        val card = CardView(this).apply {
            radius = dp(12).toFloat()
            cardElevation = dp(1).toFloat()
            setCardBackgroundColor(Color.WHITE)
        }
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        top.addView(label(exp.title, 16, ink, true), LinearLayout.LayoutParams(0, -2, 1f))
        top.addView(label(BarcodeAndPrinterHelper.formatMoney(exp.amount), 16, green, true))
        body.addView(top)

        var detail = "${exp.category} • ${exp.expenseDate} • ${exp.paymentMethod}"
        if (!exp.payee.isNullOrBlank()) detail += " • المستفيد: ${exp.payee}"
        body.addView(label(detail, 12, muted, false).apply { setPadding(0, dp(5), 0, dp(2)) })
        if (!exp.reference.isNullOrBlank()) body.addView(label("المرجع: ${exp.reference}", 12, muted, false))
        if (!exp.notes.isNullOrBlank()) body.addView(label("ملاحظات: ${exp.notes}", 12, muted, false))

        val actions = LinearLayout(this).apply { gravity = Gravity.START }
        val edit = Button(this).apply {
            text = "تعديل"
            textSize = 12f
            setOnClickListener { showExpenseDialog(exp) }
        }
        val delete = Button(this).apply {
            text = "حذف"
            textSize = 12f
            setTextColor(Color.rgb(139, 46, 46))
            setOnClickListener {
                AlertDialog.Builder(this@ExpensesActivity)
                    .setTitle("حذف المصروف")
                    .setMessage("هل تريد حذف «${exp.title}»؟")
                    .setNegativeButton("إلغاء", null)
                    .setPositiveButton("حذف") { _, _ ->
                        lifecycleScope.launch {
                            val db = GrocerySessionManager.ensureDatabaseReady(this@ExpensesActivity)
                            db.groceryDao().deleteExpense(exp.storeId, exp.id)
                            loadExpenses()
                            Toast.makeText(this@ExpensesActivity, "تم حذف المصروف", Toast.LENGTH_SHORT).show()
                        }
                    }.show()
            }
        }
        actions.addView(edit)
        actions.addView(delete)
        body.addView(actions)
        card.addView(body)
        listLayout.addView(card, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) })
    }

    private fun showExpenseDialog(existing: ExpenseEntity?) {
        val form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }
        val title = input("اسم المصروف / البيان", InputType.TYPE_CLASS_TEXT)
        val amount = input("المبلغ بالريال اليمني", InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        val category = spinner(CATEGORIES)
        val payment = spinner(PAYMENTS)
        val payee = input("المستفيد أو الجهة (اختياري)", InputType.TYPE_CLASS_TEXT)
        val reference = input("رقم الفاتورة أو المرجع (اختياري)", InputType.TYPE_CLASS_TEXT)
        val date = input("التاريخ (اضغط للاختيار)", InputType.TYPE_CLASS_TEXT).apply { isFocusable = false }
        val notes = input("ملاحظات (اختياري)", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE).apply { minLines = 2 }

        val today = GroceryDomainRules.formatDateOnly(session.updateAndGetHighWatermarkMillis())
        date.setText(existing?.expenseDate ?: today)
        date.setOnClickListener {
            val cal = Calendar.getInstance()
            try {
                val parsed = SimpleDateFormat("yyyy-MM-dd", Locale.US).parse(date.text.toString())
                if (parsed != null) cal.time = parsed
            } catch (_: Exception) {
            }
            DatePickerDialog(
                this,
                { _, y, m, d -> date.setText(String.format(Locale.US, "%04d-%02d-%02d", y, m + 1, d)) },
                cal.get(Calendar.YEAR),
                cal.get(Calendar.MONTH),
                cal.get(Calendar.DAY_OF_MONTH),
            ).show()
        }

        addField(form, "البيان *", title)
        addField(form, "المبلغ *", amount)
        addField(form, "التصنيف *", category)
        addField(form, "طريقة الدفع *", payment)
        addField(form, "المستفيد", payee)
        addField(form, "رقم الفاتورة / المرجع", reference)
        addField(form, "تاريخ المصروف *", date)
        addField(form, "ملاحظات", notes)

        if (existing != null) {
            title.setText(existing.title)
            amount.setText(existing.amount.toString())
            payee.setText(existing.payee.orEmpty())
            reference.setText(existing.reference.orEmpty())
            notes.setText(existing.notes.orEmpty())
            CATEGORIES.indexOf(existing.category).takeIf { it >= 0 }?.let { category.setSelection(it) }
            PAYMENTS.indexOf(existing.paymentMethod).takeIf { it >= 0 }?.let { payment.setSelection(it) }
        }

        val scroll = ScrollView(this).apply { addView(form) }
        val dialog = AlertDialog.Builder(this)
            .setTitle(if (existing == null) "تسجيل مصروف جديد" else "تعديل المصروف")
            .setView(scroll)
            .setNegativeButton("إلغاء", null)
            .setPositiveButton(if (existing == null) "حفظ المصروف" else "حفظ التعديلات", null)
            .create()

        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val n = title.text.toString().trim()
                val valNum = amount.text.toString().trim().replace(',', '.').toDoubleOrNull()
                if (n.isEmpty()) {
                    title.error = "هذا الحقل مطلوب"
                    return@setOnClickListener
                }
                if (valNum == null || valNum <= 0.0) {
                    amount.error = "أدخل مبلغاً أكبر من صفر"
                    return@setOnClickListener
                }
                val storeId = session.getActiveStoreId()
                val now = session.updateAndGetHighWatermarkMillis()
                val entity = ExpenseEntity(
                    id = existing?.id ?: 0L,
                    storeId = storeId,
                    title = n,
                    category = category.selectedItem.toString(),
                    amount = valNum,
                    paymentMethod = payment.selectedItem.toString(),
                    payee = payee.text.toString().trim().ifBlank { null },
                    reference = reference.text.toString().trim().ifBlank { null },
                    expenseDate = date.text.toString().trim().ifBlank { today },
                    notes = notes.text.toString().trim().ifBlank { null },
                    createdAtMillis = existing?.createdAtMillis ?: now,
                )
                lifecycleScope.launch {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@ExpensesActivity)
                    if (existing == null) db.groceryDao().insertExpense(entity)
                    else db.groceryDao().updateExpense(entity)
                    dialog.dismiss()
                    loadExpenses()
                    Toast.makeText(this@ExpensesActivity, "تم حفظ المصروف", Toast.LENGTH_SHORT).show()
                }
            }
        }
        dialog.show()
    }

    private fun input(hint: String, type: Int) = EditText(this).apply {
        this.hint = hint
        inputType = type
        textSize = 14f
    }

    private fun spinner(values: Array<String>) = Spinner(this).apply {
        adapter = ArrayAdapter(this@ExpensesActivity, android.R.layout.simple_spinner_item, values).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
    }

    private fun addField(parent: LinearLayout, caption: String, field: View) {
        parent.addView(label(caption, 12, muted, true), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
        parent.addView(field, LinearLayout.LayoutParams(-1, -2))
    }

    private fun label(text: String, size: Int, color: Int, bold: Boolean) = TextView(this).apply {
        this.text = text
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) setTypeface(null, Typeface.BOLD)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()
}
