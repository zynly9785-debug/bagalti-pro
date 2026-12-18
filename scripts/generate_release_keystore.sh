#!/usr/bin/env bash
set -euo pipefail

# إنشاء مفتاح توقيع Android موثوق للإصدارات الرسمية من بقالتي برو (com.baqalatypro.pos)
# تنبيه أمني: لا ترفع ملف .p12/.jks ولا كلمات المرور إلى مستودع GitHub مطلقاً؛ احفظها في GitHub Secrets فقط.
# ملاحظة: إذا كان لديك مفتاح توقيع منشور مسبقاً على الأجهزة أو المتجر، فحافظ عليه ولا تستبدله حتى لا تنقطع الترقية.

KEYSTORE_FILE="${1:-baqalaty-pro-release.p12}"
KEY_ALIAS="${KEY_ALIAS:-baqalaty_release}"

if ! command -v keytool >/dev/null 2>&1; then
  echo "خطأ: أداة keytool (ضمن JDK 21/17) غير متوفرة في هذا الجهاز."
  exit 1
fi

if [[ -f "$KEYSTORE_FILE" ]]; then
  echo "تنبيه: الملف $KEYSTORE_FILE موجود مسبقاً. احذفه أو مرر اسماً آخر لتجنب استبدال مفتاح قائم."
  exit 1
fi

read -rsp "أدخل كلمة مرور مخزن المفاتيح والمفتاح (6 أحرف على الأقل): " STORE_PASS
echo
KEY_PASS="$STORE_PASS"

keytool -genkeypair -v \
  -storetype PKCS12 \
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
echo "أضف الأسرار التالية في GitHub -> Settings -> Secrets and variables -> Actions (.github/workflows/build.yml):"
echo "  1) RELEASE_KEYSTORE_BASE64    (محتوى الملف المؤقت: $B64_OUT ثم احذفه فوراً)"
echo "  2) RELEASE_KEYSTORE_PASSWORD"
echo "  3) RELEASE_KEY_ALIAS          = $KEY_ALIAS"
echo "  4) RELEASE_KEY_PASSWORD"
