import { Download, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { applyOtaBundleNow, type OtaUpdateStatus } from '../lib/otaUpdater.ts';

interface UpdateNoticeBannerProps {
  status: OtaUpdateStatus;
}

export function UpdateNoticeBanner({ status }: UpdateNoticeBannerProps) {
  const [dismissed, setDismissed] = useState(false);
  const [applying, setApplying] = useState(false);

  if (dismissed || status.kind === 'idle') return null;

  if (status.kind === 'ota_ready') {
    return (
      <div className="bg-[#1E3A8A] text-white px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RefreshCw className={`w-3.5 h-3.5 text-[#FACC15] ${applying ? 'animate-spin' : ''}`} />
          <span>
            TrackMyBus v{status.versionName} update ready (verified). Applies on next restart or tap now.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={applying}
            onClick={async () => {
              setApplying(true);
              try {
                await applyOtaBundleNow(status.bundleId);
              } finally {
                setApplying(false);
              }
            }}
            className="px-3 py-1 rounded-md bg-[#FACC15] text-[#1E3A8A] font-bold hover:bg-yellow-300 cursor-pointer disabled:opacity-60"
          >
            {applying ? 'Applying...' : 'Restart & Update'}
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss update notice"
            className="p-1 text-blue-200 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <Download className="w-3.5 h-3.5 text-amber-700" />
        <span>
          New TrackMyBus Android APK v{status.versionName} required for native improvements.
        </span>
      </div>
      <div className="flex items-center gap-2">
        {status.apkDownloadUrl && (
          <a
            href={status.apkDownloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1 rounded-md bg-[#1D4ED8] text-white font-semibold hover:bg-[#1E40AF]"
          >
            Get APK
          </a>
        )}
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss APK update notice"
          className="p-1 text-amber-700 hover:text-amber-900 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
