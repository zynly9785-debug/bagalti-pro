package com.grocery.pos

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        val session = GrocerySessionManager(this)
        val btnOpenPos = findViewById<Button>(R.id.btnOpenPos)
        btnOpenPos?.setOnClickListener {
            val target = if (session.getActiveStoreId() > 0L) DashboardActivity::class.java else LoginActivity::class.java
            startActivity(Intent(this, target))
            finish()
        }
    }
}
