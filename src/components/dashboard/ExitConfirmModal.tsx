import { LogOut, X } from 'lucide-react';

interface ExitConfirmModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirmExit: () => void;
}

export function ExitConfirmModal({ open, onCancel, onConfirmExit }: ExitConfirmModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tmb-exit-modal-title"
    >
      <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden">
        <div className="bg-[#0F172A] px-5 py-4 flex items-center justify-between">
          <h2 id="tmb-exit-modal-title" className="font-display text-sm font-bold text-white">
            Exit TrackMyBus?
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close exit dialog"
            className="p-1.5 text-slate-300 hover:text-white rounded-lg hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-slate-600 leading-relaxed">
            You are on your home Dashboard. Your login session will stay active if you close the app — use Logout to sign out.
          </p>
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2.5 text-xs font-semibold rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Stay in App
            </button>
            <button
              type="button"
              onClick={onConfirmExit}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-xl bg-[#0F172A] text-amber-400 hover:bg-slate-800 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Exit App
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
