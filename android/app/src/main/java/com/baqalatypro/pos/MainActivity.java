package com.baqalatypro.pos;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(BluetoothPrinterPlugin.class);
        registerPlugin(ContactsPickerPlugin.class);
        registerPlugin(GoogleDriveBackupPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
