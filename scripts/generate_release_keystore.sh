#!/usr/bin/env bash
set -euo pipefail

# إنشاء مفتاح توقيع Android جديد ومستقل للإطلاق الرسمي 1.0.0 وما بعده
# تنبيه أمني: لا ترفع ملف .jks ولا كلمات المرور إلى مستودع GitHub مطلقاً؛ احفظها في GitHub Secrets فقط.

KEYSTORE_FILE="${1:-baqalaty-release.jks}"
KEY_ALIAS="${KEY_ALIAS:-baqalaty_release}"

if ! command -v keytool >/dev/null 2>&1; then
  echo "خطأ: أداة keytool (ضمن JDK 17) غير متوفرة في هذا الجهاز."
  exit 1
fi

if [[ -f "$KEYSTORE_FILE" ]]; then
  echo "تنبيه: الملف $KEYSTORE_FILE موجود مسبقاً. احذفه أو مرر اسماً آخر لتجنب استبدال مفتاح قائم."
  exit 1
fi

read -rsp "أدخل كلمة مرور مخزن المفاتيح (ANDROID_KEYSTORE_PASSWORD - 6 أحرف على الأقل): " STORE_PASS
echo
read -rsp "أدخل كلمة مرور المفتاح (ANDROID_KEY_PASSWORD - اضغط Enter لاستخدام نفس الكلمة): " KEY_PASS
echo
KEY_PASS="${KEY_PASS:-$STORE_PASS}"

keytool -genkeypair -v \
  -keystore "$KEYSTORE_FILE" \
  -alias "$KEY_ALIAS" \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -storepass "$STORE_PASS" \
  -keypass "$KEY_PASS" \
  -dname "CN=Baqalaty Pro, OU=Mobile Engineering, O=Baqalaty Pro, L=Sanaa, C=YE"

echo ""
echo "=== بصمة الشهادة العامة (SHA-256) ==="
keytool -list -v -keystore "$KEYSTORE_FILE" -alias "$KEY_ALIAS" -storepass "$STORE_PASS" | grep -E "SHA1:|SHA256:"

B64_OUT="${KEYSTORE_FILE}.base64.txt"
base64 -w 0 "$KEYSTORE_FILE" > "$B64_OUT" 2>/dev/null || base64 "$KEYSTORE_FILE" | tr -d '\n' > "$B64_OUT"
echo ""
echo "✅ تم إنشاء مفتاح التوقيع بنجاح."
echo "أضف الأسرار التالية في GitHub -> Settings -> Secrets and variables -> Actions:"
echo "  1) ANDROID_KEYSTORE_BASE64  (محتوى الملف المؤقت: $B64_OUT ثم احذفه)"
echo "  2) ANDROID_KEYSTORE_PASSWORD"
echo "  3) ANDROID_KEY_ALIAS        = $KEY_ALIAS"
echo "  4) ANDROID_KEY_PASSWORD"
