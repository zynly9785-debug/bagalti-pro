package com.grocery.pos

import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ImageButton
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.SupabaseSyncRepository
import kotlinx.coroutines.launch

class LoginActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var syncRepo: SupabaseSyncRepository
    private val logoTaps = mutableListOf<Long>()
    private var passwordVisible = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)

        session = GrocerySessionManager(this)
        syncRepo = SupabaseSyncRepository(this)
        session.updateAndGetHighWatermarkMillis()

        val imgLogo = findViewById<View>(R.id.imgLogo)
        val etPhone = findViewById<EditText>(R.id.etPhone)
        val etPassword = findViewById<EditText>(R.id.etPassword)
        val btnTogglePassword = findViewById<ImageButton>(R.id.btnTogglePassword)
        val btnLogin = findViewById<Button>(R.id.btnLogin)
        val btnBiometricLogin = findViewById<Button>(R.id.btnBiometricLogin)
        val tvForgotPassword = findViewById<TextView>(R.id.tvForgotPassword)
        val tvRegister = findViewById<TextView>(R.id.tvRegister)
        val btnContactWhatsapp = findViewById<Button>(R.id.btnContactWhatsapp)

        val savedPhone = session.getLastPhone()
        if (savedPhone.isNotBlank()) {
            etPhone.setText(savedPhone)
        }

        // الباب السري للمالك العام عبر 10 نقرات سريعة صامتة فوق شعار التطبيق
        imgLogo?.setOnClickListener {
            logoTaps.add(System.currentTimeMillis())
            if (GroceryDomainRules.checkSecretTaps(logoTaps, thresholdMs = 500L, requiredTaps = 10)) {
                logoTaps.clear()
                showOwnerGateDialog()
            }
        }

        btnTogglePassword?.setOnClickListener {
            passwordVisible = !passwordVisible
            etPassword.inputType = if (passwordVisible) {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            } else {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            }
            etPassword.setSelection(etPassword.text?.length ?: 0)
        }

        btnLogin?.setOnClickListener {
            val phone = etPhone.text.toString().trim()
            val password = etPassword.text.toString().trim()
            if (phone.isEmpty() || password.isEmpty()) {
                Toast.makeText(this, "يرجى إدخال رقم الهاتف وكلمة المرور", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }

            btnLogin.isEnabled = false
            lifecycleScope.launch {
                try {
                    val db = GrocerySessionManager.ensureDatabaseReady(this@LoginActivity)
                    val dao = db.groceryDao()
                    val matchedStore = dao.getStoreByPhoneAndPassword(phone, password)
                        ?: syncRepo.loginOrRecoverStoreFromCloud(phone, password, dao)
                    if (matchedStore == null) {
                        Toast.makeText(
                            this@LoginActivity,
                            "بيانات الدخول غير صحيحة أو الحساب غير مسجل على هذا الجهاز.",
                            Toast.LENGTH_LONG,
                        ).show()
                        return@launch
                    }

                    val now = session.updateAndGetHighWatermarkMillis()
                    dao.touchStoreActivity(matchedStore.id, now)
                    session.setActiveSession(
                        storeId = matchedStore.id,
                        storeName = matchedStore.storeName,
                        phone = matchedStore.phone,
                        status = matchedStore.status,
                    )
                    // مزامنة صامتة مع Supabase لتثبيت تاريخ الاشتراك وسحب رسائل الإدارة
                    syncRepo.synchronizeStoreData(matchedStore.id, dao)
                    val refreshed = dao.getStoreById(matchedStore.id) ?: matchedStore
                    val sub = GroceryDomainRules.evaluateSubscription(refreshed, System.currentTimeMillis(), session.updateAndGetHighWatermarkMillis())

                    val intent = Intent(this@LoginActivity, DashboardActivity::class.java).apply {
                        putExtra("isSuspended", sub.isLocked)
                    }
                    startActivity(intent)
                    finish()
                } finally {
                    btnLogin.isEnabled = true
                }
            }
        }

        btnBiometricLogin?.setOnClickListener {
            if (!session.isBiometricEnabled() || session.getActiveStoreId() <= 0L) {
                Toast.makeText(this, "سجّل الدخول بكلمة المرور أولاً ثم فعّل الدخول بالبصمة من الإعدادات", Toast.LENGTH_LONG).show()
                return@setOnClickListener
            }
            launchBiometricPrompt()
        }

        tvForgotPassword?.setOnClickListener {
            showForgotPasswordDialog(etPhone.text.toString().trim())
        }

        tvRegister?.setOnClickListener {
            startActivity(Intent(this, RegisterActivity::class.java))
        }

        btnContactWhatsapp?.setOnClickListener {
            val url = "https://wa.me/967778228995"
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        }
    }

    private fun launchBiometricPrompt() {
        val executor = ContextCompat.getMainExecutor(this)
        val prompt = BiometricPrompt(
            this,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    super.onAuthenticationSucceeded(result)
                    lifecycleScope.launch {
                        val db = GrocerySessionManager.ensureDatabaseReady(this@LoginActivity)
                        val storeId = session.getActiveStoreId()
                        val store = db.groceryDao().getStoreById(storeId)
                        if (store != null) {
                            session.setActiveSession(store.id, store.storeName, store.phone, store.status)
                            startActivity(Intent(this@LoginActivity, DashboardActivity::class.java))
                            finish()
                        } else {
                            Toast.makeText(this@LoginActivity, "يرجى الدخول برقم الهاتف وكلمة المرور", Toast.LENGTH_SHORT).show()
                        }
                    }
                }

                override fun onAuthenticationFailed() {
                    super.onAuthenticationFailed()
                    Toast.makeText(this@LoginActivity, "فشل التحقق من البصمة", Toast.LENGTH_SHORT).show()
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("الدخول ببصمة الهاتف")
            .setSubtitle("ضع إصبعك للتحقق والدخول إلى متجرك")
            .setNegativeButtonText("إلغاء")
            .build()
        prompt.authenticate(info)
    }

    private fun showForgotPasswordDialog(phoneHint: String) {
        val message = "لإعادة تعيين كلمة مرور متجرك تواصل مع إدارة بقالتي برو على الرقم ${GroceryDomainRules.SUPPORT_PHONE}."
        val encoded = Uri.encode("أحتاج إلى إعادة تعيين كلمة مرور حساب بقالتي برو. رقم هاتفي: $phoneHint")
        AlertDialog.Builder(this)
            .setTitle("نسيت كلمة المرور؟")
            .setMessage(message)
            .setPositiveButton("واتساب الإدارة") { _, _ ->
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/967778228995?text=$encoded")))
            }
            .setNeutralButton("اتصال") { _, _ ->
                startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:${GroceryDomainRules.SUPPORT_PHONE}")))
            }
            .setNegativeButton("إغلاق", null)
            .show()
    }

    private fun showOwnerGateDialog() {
        val prefs = getSharedPreferences(GrocerySessionManager.PREFS_NAME, MODE_PRIVATE)
        val savedOwnerPin = prefs.getString("owner_local_secret_pin", "").orEmpty()
        val view = layoutInflater.inflate(R.layout.dialog_owner_auth, null)
        val etSecret = view.findViewById<EditText>(R.id.etOwnerSecret)
        val btnForgot = view.findViewById<Button>(R.id.btnForgotSecret)

        if (savedOwnerPin.isEmpty()) {
            etSecret.hint = "عيّن رمز المالك السري لهذا الجهاز (6 أحرف على الأقل)"
        }
        btnForgot?.setOnClickListener {
            Toast.makeText(this, "لإعادة تعيين بوابة المالك استخدم حسابك في Supabase أو أعد تهيئة التطبيق", Toast.LENGTH_LONG).show()
        }

        AlertDialog.Builder(this)
            .setView(view)
            .setPositiveButton("دخول المالك") { _, _ ->
                val entered = etSecret.text.toString().trim()
                if (savedOwnerPin.isEmpty()) {
                    if (entered.length < 6) {
                        Toast.makeText(this, "يجب أن يكون رمز المالك 6 أحرف على الأقل", Toast.LENGTH_SHORT).show()
                        return@setPositiveButton
                    }
                    prefs.edit().putString("owner_local_secret_pin", entered).apply()
                    startActivity(Intent(this, OwnerActivity::class.java))
                } else if (entered == savedOwnerPin) {
                    startActivity(Intent(this, OwnerActivity::class.java))
                } else {
                    Toast.makeText(this, "رمز المالك غير صحيح", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }
}
