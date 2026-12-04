package com.grocery.pos

import android.content.Intent
import android.os.Bundle
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.Spinner
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.StoreEntity
import com.grocery.pos.data.SupabaseSyncRepository
import kotlinx.coroutines.launch

class RegisterActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var syncRepo: SupabaseSyncRepository

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_register)

        session = GrocerySessionManager(this)
        syncRepo = SupabaseSyncRepository(this)

        val etStoreName = findViewById<EditText>(R.id.etStoreName)
        val etOwnerName = findViewById<EditText>(R.id.etOwnerName)
        val etPhone = findViewById<EditText>(R.id.etPhone)
        val etPassword = findViewById<EditText>(R.id.etPassword)
        val spGovernorate = findViewById<Spinner>(R.id.spGovernorate)
        val spDistrict = findViewById<Spinner>(R.id.spDistrict)
        val spNeighborhood = findViewById<Spinner>(R.id.spNeighborhood)
        val btnRegister = findViewById<Button>(R.id.btnRegister)

        setupSpinners(spGovernorate, spDistrict, spNeighborhood)

        btnRegister.setOnClickListener {
            val storeName = etStoreName.text.toString().trim()
            val ownerName = etOwnerName.text.toString().trim()
            val phone = etPhone.text.toString().trim()
            val password = etPassword.text.toString().trim()
            val gov = spGovernorate.selectedItem?.toString().orEmpty()
            val district = spDistrict.selectedItem?.toString().orEmpty()
            val neighborhood = spNeighborhood.selectedItem?.toString().orEmpty()

            if (storeName.isEmpty() || ownerName.isEmpty() || phone.isEmpty() || password.isEmpty()) {
                Toast.makeText(this, "يرجى تعبئة جميع الحقول المطلوبة", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }

            val (nameValid, nameErr) = GroceryDomainRules.validateFourOrFivePartOwnerName(ownerName)
            if (!nameValid) {
                etOwnerName.error = nameErr
                Toast.makeText(this, nameErr, Toast.LENGTH_LONG).show()
                return@setOnClickListener
            }

            btnRegister.isEnabled = false
            lifecycleScope.launch {
                try {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@RegisterActivity)
                    val dao = db.groceryDao()
                    val existing = dao.getStoreByPhone(phone)
                    if (existing != null) {
                        Toast.makeText(this@RegisterActivity, "رقم الهاتف مسجل مسبقاً، يرجى تسجيل الدخول", Toast.LENGTH_LONG).show()
                        return@launch
                    }

                    val now = session.updateAndGetHighWatermarkMillis()
                    val subEnd = now + GroceryDomainRules.DEFAULT_TRIAL_DAYS * GroceryDomainRules.ONE_DAY_MILLIS
                    val newStore = StoreEntity(
                        storeName = storeName,
                        ownerName = ownerName,
                        phone = phone,
                        passwordHash = password,
                        governorate = gov,
                        district = district,
                        neighborhood = neighborhood,
                        subscriptionStart = now,
                        subscriptionEnd = subEnd,
                        createdAt = now,
                        lastActiveAt = now,
                    )
                    val newId = dao.insertStore(newStore)
                    if (newId > 0L) {
                        session.setActiveSession(newId, storeName, phone, "active")
                        syncRepo.synchronizeStoreData(newId, dao)
                        Toast.makeText(this@RegisterActivity, "تم إنشاء الحساب بنجاح", Toast.LENGTH_LONG).show()
                        startActivity(Intent(this@RegisterActivity, DashboardActivity::class.java))
                        finish()
                    } else {
                        Toast.makeText(this@RegisterActivity, "حدث خطأ أثناء إنشاء الحساب", Toast.LENGTH_SHORT).show()
                    }
                } finally {
                    btnRegister.isEnabled = true
                }
            }
        }
    }

    private fun setupSpinners(spGov: Spinner, spDist: Spinner, spNeigh: Spinner) {
        val govs = arrayOf("صنعاء", "عدن", "تعز", "إب", "حضرموت", "الحديدة", "ذمار")
        val districts = arrayOf("معين", "السبعين", "التحرير", "كريتر", "المنصورة", "القاهرة", "المظفر")
        val neighborhoods = arrayOf("شارع الرباط", "حي الأصبحي", "حدة", "المعلا", "حافة القاضي", "المسبح", "شارع جمال")

        spGov.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, govs).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        spDist.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, districts).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        spNeigh.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, neighborhoods).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
    }
}
