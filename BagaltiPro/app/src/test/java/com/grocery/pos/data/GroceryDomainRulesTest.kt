package com.grocery.pos.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GroceryDomainRulesTest {

    @Test
    fun cartonPriceDividesByPieces() {
        val res = GroceryDomainRules.calculateCartonUnitPrices(2400.0, 3000.0, 12.0)
        assertEquals(200.0, res.unitCostPrice, 0.01)
        assertEquals(250.0, res.unitSalePrice, 0.01)
    }

    @Test
    fun creditSaleSplitsRemainingDebtCorrectly() {
        val split = GroceryDomainRules.calculateSaleSplit(1000.0, 100.0, 300.0, isCreditSale = true)
        assertEquals(900.0, split.totalAmount, 0.01)
        assertEquals(300.0, split.paidAmount, 0.01)
        assertEquals(600.0, split.remainingAmount, 0.01)
    }

    @Test
    fun netProfitSubtractsCogsReturnsAndExpenses() {
        val summary = GroceryDomainRules.calculateProfitSummary(
            sales = listOf(SaleEntity(id = 1, storeId = 1, totalAmount = 1000.0, paidAmount = 1000.0, remainingAmount = 0.0, createdAt = "2026-01-01")),
            saleItems = listOf(SaleItemEntity(id = 1, saleId = 1, productId = 1, productName = "أرز", qty = 2.0, price = 500.0, costPrice = 350.0, subtotal = 1000.0)),
            returns = listOf(ReturnEntity(id = 1, storeId = 1, productId = 1, qty = 1.0, amount = 50.0, type = "invoice", createdAt = "2026-01-01")),
            expenses = listOf(ExpenseEntity(id = 1, storeId = 1, title = "كهرباء", category = "كهرباء ومياه", amount = 100.0, paymentMethod = "نقداً", payee = null, reference = null, expenseDate = "2026-01-01", notes = null)),
        )
        assertEquals(1000.0, summary.totalRevenue, 0.01)
        assertEquals(700.0, summary.totalCogs, 0.01)
        assertEquals(50.0, summary.totalReturns, 0.01)
        assertEquals(100.0, summary.totalExpenses, 0.01)
        assertEquals(150.0, summary.netProfit, 0.01)
    }

    @Test
    fun clockRollbackCannotBypassExpiredSubscription() {
        val createdAt = 1_700_000_000_000L
        val expiredEnd = createdAt + 30L * GroceryDomainRules.ONE_DAY_MILLIS
        val store = StoreEntity(
            id = 1,
            storeName = "بقالة",
            ownerName = "محمد أحمد علي صالح",
            phone = "771234567",
            passwordHash = "secret",
            governorate = "صنعاء",
            district = "معين",
            neighborhood = "الرباط",
            subscriptionStart = createdAt,
            subscriptionEnd = expiredEnd,
            createdAt = createdAt,
            lastActiveAt = expiredEnd,
        )
        val highWatermark = expiredEnd + 2L * GroceryDomainRules.ONE_DAY_MILLIS
        val tamperedClock = createdAt + 5L * GroceryDomainRules.ONE_DAY_MILLIS

        val status = GroceryDomainRules.evaluateSubscription(store, tamperedClock, highWatermark)
        assertTrue(status.clockTampered)
        assertTrue(status.isExpired)
        assertTrue(status.isLocked)
        assertEquals(0, status.daysRemaining)
    }

    @Test
    fun arabicDigitsBarcodeNormalizesAndMatchesUpcEan() {
        assertEquals("012345678905", GroceryDomainRules.normalizeBarcode(" ٠١٢٣٤٥٦٧٨٩٠٥ "))
        assertTrue(GroceryDomainRules.areBarcodesEquivalent("١٢٣٤٥٦٧٨٩٠١٢", "0123456789012"))
        assertFalse(GroceryDomainRules.areBarcodesEquivalent("12345", "99999"))
    }

    @Test
    fun inactiveStorePurgeRequiresOneYearAndOwnerConfirmation() {
        val now = 1_750_000_000_000L
        val oldMerchant = StoreEntity(
            id = 2, storeName = "قديم", ownerName = "فلان", phone = "770000001", passwordHash = "123",
            governorate = null, district = null, neighborhood = null,
            subscriptionEnd = now - 1000L, createdAt = now - 400L * GroceryDomainRules.ONE_DAY_MILLIS,
            lastActiveAt = now - 370L * GroceryDomainRules.ONE_DAY_MILLIS,
        )
        assertFalse(GroceryDomainRules.canPurgeStore(oldMerchant, ownerConfirmed = false, nowMillis = now))
        assertTrue(GroceryDomainRules.canPurgeStore(oldMerchant, ownerConfirmed = true, nowMillis = now))

        val ownerAccount = oldMerchant.copy(role = "owner")
        assertFalse(GroceryDomainRules.canPurgeStore(ownerAccount, ownerConfirmed = true, nowMillis = now))
    }

    @Test
    fun secretDoorTriggersOnlyOnTenFastTaps() {
        val fastTaps = (0 until 10).map { 1000L + it * 150L }
        assertTrue(GroceryDomainRules.checkSecretTaps(fastTaps))
        val slowTaps = (0 until 10).map { 1000L + it * 700L }
        assertFalse(GroceryDomainRules.checkSecretTaps(slowTaps))
    }
}
