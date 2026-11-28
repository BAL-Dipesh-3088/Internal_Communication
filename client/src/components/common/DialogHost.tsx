// In-app replacement for the browser's alert()/confirm() pop-ups.
//
//   await showAlert('Saved');
//   if (!(await showConfirm('Delete this?', { danger: true }))) return;
//
// One dialog is shown at a time; further requests queue up behind it.
import { useEffect, useRef } from 'react';
import { create } from 'zustand';

interface DialogRequest {
  id: number;
  kind: 'alert' | 'confirm';
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

interface DialogState {
  queue: DialogRequest[];
  push: (r: DialogRequest) => void;
  close: (ok: boolean) => void;
}

let nextId = 1;

const useDialogStore = create<DialogState>((set, get) => ({
  queue: [],
  push: (r) => set({ queue: [...get().queue, r] }),
  close: (ok) => {
    const [current, ...rest] = get().queue;
    if (!current) return;
    set({ queue: rest });
    current.resolve(ok);
  },
}));

export interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for destructive actions. */
  danger?: boolean;
}

export function showConfirm(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    useDialogStore.getState().push({ id: nextId++, kind: 'confirm', message, resolve, ...opts });
  });
}

export function showAlert(message: string, opts: { title?: string } = {}): Promise<void> {
  return new Promise((resolve) => {
    useDialogStore.getState().push({ id: nextId++, kind: 'alert', message, resolve: () => resolve(), ...opts });
  });
}

export default function DialogHost() {
  const current = useDialogStore((s) => s.queue[0]);
  const close = useDialogStore((s) => s.close);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!current) return;
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, close]);

  if (!current) return null;
  const isConfirm = current.kind === 'confirm';
  const accent = current.danger ? '#C4314B' : '#6264A7';

  return (
    <div
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(false); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(0,0,0,0.35)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
      }}
    >
      <div
        role={isConfirm ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={`dlg-title-${current.id}`}
        aria-describedby={`dlg-msg-${current.id}`}
        style={{
          width: '100%', maxWidth: 420, background: '#fff', borderRadius: 8,
          boxShadow: '0 12px 40px rgba(0,0,0,0.25)', padding: '20px 24px',
          fontFamily: 'inherit',
        }}
      >
        <div id={`dlg-title-${current.id}`} style={{ fontSize: 16, fontWeight: 600, color: '#242424', marginBottom: 8 }}>
          {current.title || (isConfirm ? 'Please confirm' : 'BAL Connect')}
        </div>
        <div id={`dlg-msg-${current.id}`} style={{ fontSize: 14, color: '#424242', lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {current.message}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
          {isConfirm && (
            <button
              onClick={() => close(false)}
              style={{ padding: '7px 16px', borderRadius: 4, border: '1px solid #D1D1D1', background: '#fff', color: '#242424', fontSize: 14, cursor: 'pointer' }}
            >
              {current.cancelLabel || 'Cancel'}
            </button>
          )}
          <button
            ref={okRef}
            onClick={() => close(true)}
            style={{ padding: '7px 16px', borderRadius: 4, border: 'none', background: accent, color: '#fff', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {current.confirmLabel || 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
}
