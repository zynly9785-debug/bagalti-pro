#!/usr/bin/env bash
set -euo pipefail

# سكربت النشر الرسمي المحلي للإصدار 1.0.0 وما بعده:
# يبني APK الأصلي (Kotlin + Room) ويوقّعه ويستبدل baqalaty.apk في Supabase Storage لمشروع unylexdkocktkzwvawsu مع الحفاظ على الرابط الدائم.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export ANDROID_VERSION_NAME="${ANDROID_VERSION_NAME:-1.0.0}"
export ANDROID_VERSION_CODE="${ANDROID_VERSION_CODE:-100}"
export SUPABASE_URL="${SUPABASE_URL:-${VITE_SUPABASE_URL:-https://unylexdkocktkzwvawsu.supabase.co}}"
export SUPABASE_ANON_KEY="${SUPABASE_ANON_KEY:-${VITE_SUPABASE_PUBLISHABLE_KEY:-}}"

echo "=== 1) فحص خلو الكود من أي أسرار مكشوفة ==="
command -v java >/dev/null 2>&1 || { echo "خطأ: JDK 17 غير مثبت."; exit 1; }
if grep -rnE "sb_secret_|service_role|eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" "$ROOT_DIR/BagaltiPro/app/src"; then
  echo "خطأ: تم العثور على مفتاح سري داخل شيفرة الأندرويد!"
  exit 1
fi

echo "=== 2) تشغيل الاختبارات وبناء APK الإصدار ${ANDROID_VERSION_NAME} ==="
cd "$ROOT_DIR/BagaltiPro"
chmod +x ./gradlew
./gradlew testDebugUnitTest assembleRelease

APK_RELEASE="$ROOT_DIR/BagaltiPro/app/build/outputs/apk/release/app-release.apk"
test -f "$APK_RELEASE"

SDK_DIR="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
if [[ -n "$SDK_DIR" && -x "$SDK_DIR/build-tools/34.0.0/apksigner" ]]; then
  echo "=== 3) التحقق من التوقيع والمعرف (com.grocery.pos / v${ANDROID_VERSION_NAME}) ==="
  "$SDK_DIR/build-tools/34.0.0/aapt2" dump badging "$APK_RELEASE" | head -n 5
  "$SDK_DIR/build-tools/34.0.0/apksigner" verify --verbose --print-certs "$APK_RELEASE"
fi

if [[ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]]; then
  echo "=== 4) استبدال baqalaty.apk في Supabase Storage (APK bucket) ==="
  BASE_URL="${SUPABASE_URL%/}/storage/v1/object/APK"
  for TARGET_NAME in "baqalaty.apk" "baqalaty-pro-v${ANDROID_VERSION_NAME}.apk"; do
    curl -fsSL -X POST \
      -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
      -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
      -H "Content-Type: application/vnd.android.package-archive" \
      -H "x-upsert: true" \
      --data-binary "@$APK_RELEASE" \
      "$BASE_URL/$TARGET_NAME"
  done
  echo "✅ رابط التحميل الدائم: ${SUPABASE_URL%/}/storage/v1/object/public/APK/baqalaty.apk"
else
  echo "تنبيه: SUPABASE_SERVICE_ROLE_KEY غير مضبوط؛ تم تخطي الرفع إلى Supabase Storage."
fi
