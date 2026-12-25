import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Download, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';
import type { Bus, QrToken, Student } from '../types/models.ts';

interface QrCodeModalProps {
  student: Student;
  bus?: Bus;
  token?: QrToken;
  onClose: () => void;
  onRegenerate: (student: Student) => Promise<void>;
  onRevoke: (token: QrToken, reason: string) => Promise<void>;
}

export function QrCodeModal({
  student,
  bus,
  token,
  onClose,
  onRegenerate,
  onRevoke,
}: QrCodeModalProps) {
  const [dataUrl, setDataUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [revokeReason, setRevokeReason] = useState('');

  useEffect(() => {
    if (!token?.tokenCode) {
      setDataUrl('');
      return;
    }
    // Zero-PII rule: QR encodes ONLY the opaque tokenCode string
    QRCode.toDataURL(token.tokenCode, {
      width: 280,
      margin: 2,
      color: { dark: '#0F172A', light: '#FFFFFF' },
      errorCorrectionLevel: 'M',
    })
      .then(setDataUrl)
      .catch(() => setDataUrl(''));
  }, [token?.tokenCode]);

  const handleDownload = () => {
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `TrackMyBus-${student.admissionNo}-QR.png`;
    link.click();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <TrackMyBusLogo size={36} />
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-slate-900">Student Safety QR Pass</h2>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                {student.fullName} · {student.admissionNo} · {bus?.busNumber || 'Unassigned'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-5 flex flex-col items-center bg-slate-50 border border-slate-200 rounded-xl p-5">
          {dataUrl ? (
            <img src={dataUrl} alt={`QR code for ${student.fullName}`} className="w-52 h-52 rounded-lg bg-white p-2 border border-slate-200" />
          ) : (
            <div className="w-52 h-52 flex items-center justify-center text-xs text-slate-500 bg-white rounded-lg border border-slate-200">
              No active QR token
            </div>
          )}
          <div className="mt-3 text-xs font-mono text-slate-900 tracking-wide">
            {token?.tokenCode || '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Status: <span className={token?.status === 'active' ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>{token?.status || 'missing'}</span> · Contains opaque token only (zero personal data)
          </div>
        </div>

        <div className="mt-5 flex items-center gap-2">
          <button
            type="button"
            onClick={handleDownload}
            disabled={!dataUrl}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download QR
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onRegenerate(student);
              } finally {
                setBusy(false);
              }
            }}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-800 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Rotate Token
          </button>
        </div>

        {token?.status === 'active' && (
          <div className="mt-4 pt-4 border-t border-slate-200">
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Revoke lost or damaged pass</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="Reason (e.g., ID card misplaced)"
                className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onRevoke(token, revokeReason.trim() || 'Revoked by administrator');
                    setRevokeReason('');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-40 cursor-pointer shrink-0"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Revoke
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
