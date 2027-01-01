package com.baqalatypro.pos;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private PermissionRequest pendingWebPermissionRequest;
    private ActivityResultLauncher<String[]> webMediaPermissionLauncher;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        webMediaPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestMultiplePermissions(),
            result -> {
                PermissionRequest request = pendingWebPermissionRequest;
                pendingWebPermissionRequest = null;
                if (request == null) {
                    return;
                }
                if (hasAllRequiredPermissions(request)) {
                    runOnUiThread(() -> request.grant(request.getResources()));
                } else {
                    runOnUiThread(request::deny);
                }
            }
        );

        LocalAlertPlugin.ensureNotificationChannel(this);
        registerPlugin(BluetoothPrinterPlugin.class);
        registerPlugin(ContactsPickerPlugin.class);
        registerPlugin(GoogleDriveBackupPlugin.class);
        registerPlugin(LocalAlertPlugin.class);
        registerPlugin(LocalBackupSafPlugin.class);
        super.onCreate(savedInstanceState);

        Bridge activeBridge = getBridge();
        if (activeBridge != null && activeBridge.getWebView() != null) {
            activeBridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(activeBridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    if (request == null) {
                        return;
                    }
                    if (!isSameAppOrigin(activeBridge, request.getOrigin())) {
                        runOnUiThread(request::deny);
                        return;
                    }
                    List<String> missingPermissions = getMissingMediaPermissions(request);
                    if (missingPermissions.isEmpty()) {
                        runOnUiThread(() -> request.grant(request.getResources()));
                        return;
                    }
                    if (pendingWebPermissionRequest != null) {
                        pendingWebPermissionRequest.deny();
                    }
                    pendingWebPermissionRequest = request;
                    webMediaPermissionLauncher.launch(missingPermissions.toArray(new String[0]));
                }

                @Override
                public void onPermissionRequestCanceled(PermissionRequest request) {
                    if (pendingWebPermissionRequest == request) {
                        pendingWebPermissionRequest = null;
                    }
                    super.onPermissionRequestCanceled(request);
                }
            });
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }

    private boolean isSameAppOrigin(Bridge activeBridge, Uri origin) {
        if (origin == null || origin.getHost() == null || origin.getScheme() == null) {
            return false;
        }
        String appUrl = activeBridge.getAppUrl();
        if (appUrl == null) {
            return false;
        }
        Uri appUri = Uri.parse(appUrl);
        return appUri.getScheme() != null
            && appUri.getHost() != null
            && appUri.getScheme().equalsIgnoreCase(origin.getScheme())
            && appUri.getHost().equalsIgnoreCase(origin.getHost())
            && getEffectivePort(appUri) == getEffectivePort(origin);
    }

    private int getEffectivePort(Uri uri) {
        if (uri.getPort() != -1) {
            return uri.getPort();
        }
        return "https".equalsIgnoreCase(uri.getScheme()) ? 443 : "http".equalsIgnoreCase(uri.getScheme()) ? 80 : -1;
    }

    private List<String> getMissingMediaPermissions(PermissionRequest request) {
        List<String> missing = new ArrayList<>();
        String[] resources = request.getResources();
        if (resources == null) {
            return missing;
        }
        for (String resource : resources) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                        != PackageManager.PERMISSION_GRANTED) {
                    missing.add(Manifest.permission.RECORD_AUDIO);
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                        != PackageManager.PERMISSION_GRANTED) {
                    missing.add(Manifest.permission.CAMERA);
                }
            }
        }
        return missing;
    }

    private boolean hasAllRequiredPermissions(PermissionRequest request) {
        return getMissingMediaPermissions(request).isEmpty();
    }
}
