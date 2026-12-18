package com.baqalatypro.pos;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.ContactsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ContactsPicker")
public class ContactsPickerPlugin extends Plugin {

    @PluginMethod
    public void pickContact(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI);
            startActivityForResult(call, intent, "handlePickContactResult");
        } catch (ActivityNotFoundException e) {
            call.reject("لا يوجد تطبيق جهات اتصال متاح على هذا الجهاز.", e);
        } catch (Exception e) {
            call.reject("تعذر فتح جهات الاتصال.", e);
        }
    }

    @ActivityCallback
    private void handlePickContactResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        Uri contactUri = result.getData().getData();
        String[] projection = new String[] {
            ContactsContract.CommonDataKinds.Phone.NUMBER,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME
        };

        try (Cursor cursor = getContext().getContentResolver().query(contactUri, projection, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int numberIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                int nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);

                String phone = numberIdx >= 0 ? cursor.getString(numberIdx) : "";
                String name = nameIdx >= 0 ? cursor.getString(nameIdx) : "";

                JSObject payload = new JSObject();
                payload.put("cancelled", false);
                payload.put("phone", phone != null ? phone : "");
                payload.put("name", name != null ? name : "");
                call.resolve(payload);
                return;
            }
            JSObject empty = new JSObject();
            empty.put("cancelled", false);
            empty.put("phone", "");
            empty.put("name", "");
            call.resolve(empty);
        } catch (Exception e) {
            call.reject("تعذر قراءة رقم الهاتف من جهة الاتصال المختارة.", e);
        }
    }
}
