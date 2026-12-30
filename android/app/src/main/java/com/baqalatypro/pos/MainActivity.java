package com.baqalatypro.pos;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        LocalAlertPlugin.ensureNotificationChannel(this);
        registerPlugin(BluetoothPrinterPlugin.class);
        registerPlugin(ContactsPickerPlugin.class);
        registerPlugin(GoogleDriveBackupPlugin.class);
        registerPlugin(LocalAlertPlugin.class);
        registerPlugin(VoiceLedgerPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }
}
