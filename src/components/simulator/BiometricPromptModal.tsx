/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Fingerprint, CheckCircle, X, ShieldAlert } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';

interface BiometricPromptModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  title?: string;
  subtitle?: string;
}

export const BiometricPromptModal: React.FC<BiometricPromptModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  title = 'تأكيد البصمة البيومترية',
  subtitle = 'المس مستشعر البصمة للمتابعة والتحقق',
}) => {
  const { theme } = useTheme();
  const [isScanning, setIsScanning] = useState(false);
  const [success, setSuccess] = useState(false);

  if (!isOpen) return null;

  const handleFingerprintTap = () => {
    setIsScanning(true);
    setTimeout(() => {
      setIsScanning(false);
      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        onSuccess();
      }, 700);
    }, 800);
  };

  return (
    <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-xs overflow-y-auto overscroll-contain">
      <div className={`${theme.cardBg} rounded-t-3xl sm:rounded-3xl w-full max-w-xs max-h-[90dvh] overflow-y-auto shadow-2xl border flex flex-col items-center p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center animate-in zoom-in-95 duration-200`}>
        <h3 className={`font-bold text-sm ${theme.textPrimary}`}>{title}</h3>
        <p className={`text-xs mt-1 ${theme.textSecondary}`}>{subtitle}</p>

        <div className="my-6">
          <button
            onClick={handleFingerprintTap}
            disabled={isScanning || success}
            className={`w-24 h-24 rounded-full flex items-center justify-center transition-all ${
              success
                ? 'bg-emerald-100 text-emerald-600 scale-105'
                : isScanning
                ? 'bg-amber-100 text-[#C9A961] animate-pulse ring-4 ring-[#C9A961]/30'
                : 'bg-emerald-50 text-[#0B3D2E] hover:bg-emerald-100 hover:scale-105 active:scale-95'
            }`}
          >
            {success ? (
              <CheckCircle className="w-12 h-12" />
            ) : (
              <Fingerprint className="w-12 h-12" />
            )}
          </button>
        </div>

        <p className="text-[11px] text-gray-400 mb-4">
          {success
            ? 'تمت المصادقة بنجاح!'
            : isScanning
            ? 'جاري قراءة البصمة...'
            : 'انقر على أيقونة البصمة أعلاه لمحاكاة المسح'}
        </p>

        <button
          onClick={onClose}
          className={`text-xs font-bold px-4 py-1.5 rounded-lg border ${theme.borderColor} ${theme.textPrimary}`}
        >
          إلغاء
        </button>
      </div>
    </div>
  );
};
