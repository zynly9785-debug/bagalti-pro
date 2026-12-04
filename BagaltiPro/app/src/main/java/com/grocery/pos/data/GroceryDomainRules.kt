package com.grocery.pos.data

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.roundToLong

data class CartonBreakdown(
    val unitCostPrice: Double,
    val unitSalePrice: Double,
)

data class SaleSplit(
    val totalAmount: Double,
    val paidAmount: Double,
    val remainingAmount: Double,
)

data class ProfitSummary(
    val totalRevenue: Double,
    val totalCogs: Double,
    val totalReturns: Double,
    val totalExpenses: Double,
    val netProfit: Double,
)

data class SubscriptionCheck(
    val effectiveNowMillis: Long,
    val clockTampered: Boolean,
    val isSuspended: Boolean,
    val isExpired: Boolean,
    val isLocked: Boolean,
    val daysRemaining: Int,
    val lockReason: String?,
)

object GroceryDomainRules {
    const val ONE_DAY_MILLIS = 24L * 60L * 60L * 1000L
    const val ONE_YEAR_MILLIS = 365L * ONE_DAY_MILLIS
    const val DEFAULT_TRIAL_DAYS = 60L
    const val SUPPORT_PHONE = "+967778228995"

    fun round2(value: Double): Double = (value * 100.0).roundToLong() / 100.0

    fun normalizeBarcode(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val sb = StringBuilder(raw.length)
        for (ch in raw) {
            when (ch) {
                in '\u0660'..'\u0669' -> sb.append(('0'.code + (ch.code - '\u0660'.code)).toChar())
                in '\u06F0'..'\u06F9' -> sb.append(('0'.code + (ch.code - '\u06F0'.code)).toChar())
                ' ', '\t', '\n', '\r', '\u200B', '\u200C', '\u200D', '\u200E', '\u200F', '\uFEFF' -> Unit
                else -> sb.append(ch)
            }
        }
        return sb.toString().trim()
    }

    fun areBarcodesEquivalent(a: String?, b: String?): Boolean {
        val na = normalizeBarcode(a)
        val nb = normalizeBarcode(b)
        if (na.isEmpty() || nb.isEmpty()) return false
        if (na.equals(nb, ignoreCase = true)) return true
        val digitsOnlyA = na.all { it.isDigit() } && (na.length == 12 || na.length == 13)
        val digitsOnlyB = nb.all { it.isDigit() } && (nb.length == 12 || nb.length == 13)
        if (digitsOnlyA && digitsOnlyB) {
            val eanA = if (na.length == 12) "0$na" else na
            val eanB = if (nb.length == 12) "0$nb" else nb
            return eanA == eanB
        }
        return false
    }

    fun calculateCartonUnitPrices(
        cartonCostPrice: Double,
        cartonSalePrice: Double,
        piecesPerCarton: Double,
    ): CartonBreakdown {
        if (piecesPerCarton <= 0.0) return CartonBreakdown(0.0, 0.0)
        return CartonBreakdown(
            unitCostPrice = round2(max(0.0, cartonCostPrice) / piecesPerCarton),
            unitSalePrice = round2(max(0.0, cartonSalePrice) / piecesPerCarton),
        )
    }

    fun calculateSaleSplit(
        subtotal: Double,
        discount: Double,
        paidInput: Double,
        isCreditSale: Boolean,
    ): SaleSplit {
        val total = max(0.0, round2(subtotal - max(0.0, discount)))
        val boundedPaid = if (isCreditSale) {
            max(0.0, minOf(total, round2(paidInput)))
        } else {
            total
        }
        val remaining = max(0.0, round2(total - boundedPaid))
        return SaleSplit(
            totalAmount = total,
            paidAmount = boundedPaid,
            remainingAmount = remaining,
        )
    }

    fun calculateProfitSummary(
        sales: List<SaleEntity>,
        saleItems: List<SaleItemEntity>,
        returns: List<ReturnEntity>,
        expenses: List<ExpenseEntity>,
    ): ProfitSummary {
        val totalRevenue = round2(sales.sumOf { max(0.0, it.totalAmount) })
        val totalCogs = round2(saleItems.sumOf { max(0.0, it.costPrice * it.qty) })
        val totalReturns = round2(returns.sumOf { max(0.0, it.amount) })
        val totalExpenses = round2(expenses.sumOf { max(0.0, it.amount) })
        val netProfit = round2(totalRevenue - totalCogs - totalReturns - totalExpenses)
        return ProfitSummary(
            totalRevenue = totalRevenue,
            totalCogs = totalCogs,
            totalReturns = totalReturns,
            totalExpenses = totalExpenses,
            netProfit = netProfit,
        )
    }

    /**
     * يحسب بداية الاشتراك من أول تسجيل فعلي للحساب وليس تاريخ إعادة التثبيت،
     * ويمنع تجاوز انتهاء الاشتراك عبر تأخير ساعة الجهاز بفضل highWatermarkMillis.
     */
    fun resolveAnchoredSubscriptionEnd(
        createdAtMillis: Long,
        durationDays: Int,
        existingSubscriptionEnd: Long = 0L,
    ): Long {
        val anchorStart = if (createdAtMillis > 0L) createdAtMillis else System.currentTimeMillis()
        val computedEnd = anchorStart + max(1, durationDays) * ONE_DAY_MILLIS
        return if (existingSubscriptionEnd > 0L) existingSubscriptionEnd else computedEnd
    }

    fun evaluateSubscription(
        store: StoreEntity?,
        deviceNowMillis: Long,
        highWatermarkMillis: Long,
    ): SubscriptionCheck {
        val effectiveNow = max(deviceNowMillis, highWatermarkMillis)
        val clockTampered = highWatermarkMillis > 0L && (deviceNowMillis + 5 * 60 * 1000L < highWatermarkMillis)
        if (store == null) {
            return SubscriptionCheck(
                effectiveNowMillis = effectiveNow,
                clockTampered = clockTampered,
                isSuspended = false,
                isExpired = false,
                isLocked = false,
                daysRemaining = 0,
                lockReason = null,
            )
        }
        val suspended = store.status.equals("suspended", ignoreCase = true)
        val anchorStart = if (store.subscriptionStart > 0L) store.subscriptionStart else store.createdAt
        val effectiveEnd = when {
            store.subscriptionEnd > 0L -> store.subscriptionEnd
            anchorStart > 0L -> anchorStart + DEFAULT_TRIAL_DAYS * ONE_DAY_MILLIS
            else -> 0L
        }
        val expired = effectiveEnd <= effectiveNow
        val remainingDays = if (expired) 0 else max(1, ceil((effectiveEnd - effectiveNow).toDouble() / ONE_DAY_MILLIS.toDouble()).toInt())
        val reason = when {
            suspended -> store.suspensionReason?.takeIf { it.isNotBlank() }
                ?: "تم إيقاف الحساب من الإدارة — تصفح التقارير والنسخ الاحتياطي فقط متاحان."
            expired && clockTampered -> "تم اكتشاف تأخير في تاريخ الجهاز وتم إيقاف العمليات لانتهاء الاشتراك."
            expired -> "انتهت صلاحية الاشتراك — يرجى تجديد الاشتراك مع الإدارة لإعادة تفعيل البيع وديون العملاء."
            else -> null
        }
        return SubscriptionCheck(
            effectiveNowMillis = effectiveNow,
            clockTampered = clockTampered,
            isSuspended = suspended,
            isExpired = expired,
            isLocked = suspended || expired,
            daysRemaining = remainingDays,
            lockReason = reason,
        )
    }

    fun checkSecretTaps(timestamps: List<Long>, thresholdMs: Long = 500L, requiredTaps: Int = 10): Boolean {
        if (timestamps.size < requiredTaps) return false
        val recent = timestamps.takeLast(requiredTaps)
        for (i in 1 until recent.size) {
            if (recent[i] - recent[i - 1] > thresholdMs) return false
        }
        return true
    }

    fun isInactiveForOneYear(lastActiveAt: Long, createdAt: Long, nowMillis: Long): Boolean {
        val reference = if (lastActiveAt > 0L) lastActiveAt else createdAt
        if (reference <= 0L) return true
        return (nowMillis - reference) >= ONE_YEAR_MILLIS
    }

    fun canPurgeStore(store: StoreEntity, ownerConfirmed: Boolean, nowMillis: Long): Boolean {
        if (!ownerConfirmed) return false
        if (store.role.equals("owner", ignoreCase = true)) return false
        return isInactiveForOneYear(store.lastActiveAt, store.createdAt, nowMillis)
    }

    fun validateFourOrFivePartOwnerName(fullName: String): Pair<Boolean, String?> {
        val cleaned = fullName.replace("\u0640", "").trim().replace(Regex("\\s+"), " ")
        val parts = cleaned.split(" ").filter { it.isNotEmpty() }
        if (parts.size < 4) {
            return false to "يرجى إدخال اسم المالك الرباعي أو الخماسي كاملاً (4 أو 5 أسماء)"
        }
        return true to null
    }

    fun formatDateTime(millis: Long): String {
        val safeMillis = if (millis > 0L) millis else System.currentTimeMillis()
        return SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(safeMillis))
    }

    fun formatDateOnly(millis: Long): String {
        val safeMillis = if (millis > 0L) millis else System.currentTimeMillis()
        return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(safeMillis))
    }
}
