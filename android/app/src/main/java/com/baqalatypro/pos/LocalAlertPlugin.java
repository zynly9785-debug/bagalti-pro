package com.baqalatypro.pos;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "LocalAlert")
public class LocalAlertPlugin extends Plugin {
    public static final String CHANNEL_ID = "baqalaty_pro_general";
    public static final String CHANNEL_NAME = "إشعارات بقالتي برو";
    public static final String CHANNEL_DESCRIPTION = "رسائل وتنبيهات الإدارة والاشتراك والديون";
    private static final long[] VIBRATION_PATTERN = new long[]{0, 250, 150, 250};

    public static void ensureNotificationChannel(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }
        NotificationChannel existing = manager.getNotificationChannel(CHANNEL_ID);
        if (existing != null && existing.getImportance() >= NotificationManager.IMPORTANCE_HIGH) {
            return;
        }
        Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        AudioAttributes audioAttributes = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            CHANNEL_NAME,
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription(CHANNEL_DESCRIPTION);
        channel.enableLights(true);
        channel.setLightColor(Color.parseColor("#C9A961"));
        channel.enableVibration(true);
        channel.setVibrationPattern(VIBRATION_PATTERN);
        channel.setSound(soundUri, audioAttributes);
        channel.setShowBadge(true);
        channel.setLockscreenVisibility(NotificationCompat.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
    }

    @PluginMethod
    public void showNotification(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("Context unavailable");
            return;
        }
        String title = call.getString("title", "بقالتي برو");
        String body = call.getString("body", "");
        String idKey = call.getString("id", String.valueOf(System.currentTimeMillis()));
        String route = call.getString("route", "notifications");
        if (body == null || body.trim().isEmpty()) {
            call.resolve(new JSObject().put("shown", false).put("reason", "empty_body"));
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            call.resolve(new JSObject().put("shown", false).put("reason", "permission_denied"));
            return;
        }
        try {
            ensureNotificationChannel(context);
            Intent openIntent = new Intent(context, MainActivity.class);
            openIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            openIntent.putExtra("notification_route", route);
            int notifId = Math.abs(idKey.hashCode());
            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent contentIntent = PendingIntent.getActivity(context, notifId, openIntent, pendingFlags);
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setColor(Color.parseColor("#0B3D2E"))
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setSound(soundUri)
                .setVibrate(VIBRATION_PATTERN)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(contentIntent);
            NotificationManagerCompat.from(context).notify(idKey, notifId, builder.build());
            call.resolve(new JSObject().put("shown", true).put("id", notifId));
        } catch (Exception e) {
            call.reject("Failed to show notification: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void getNotificationStatus(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("Context unavailable");
            return;
        }
        ensureNotificationChannel(context);
        boolean enabled = NotificationManagerCompat.from(context).areNotificationsEnabled();
        boolean permissionGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        int importance = -1;
        boolean soundEnabled = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationChannel channel = manager != null ? manager.getNotificationChannel(CHANNEL_ID) : null;
            if (channel != null) {
                importance = channel.getImportance();
                soundEnabled = channel.getSound() != null;
            }
        }
        JSObject result = new JSObject();
        result.put("enabled", enabled && permissionGranted);
        result.put("permissionGranted", permissionGranted);
        result.put("channelImportance", importance);
        result.put("channelEnabled", importance != 0);
        result.put("soundEnabled", soundEnabled);
        call.resolve(result);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Runnable launch = () -> {
            try {
                Context context = getContext();
                Intent intent;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
                } else {
                    intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                        .setData(Uri.fromParts("package", context.getPackageName(), null));
                }
                Activity activity = getActivity();
                if (activity != null) {
                    activity.startActivity(intent);
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(intent);
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("Unable to open notification settings: " + e.getMessage(), e);
            }
        };
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(launch);
        } else {
            launch.run();
        }
    }
}
