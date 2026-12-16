import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { captureCalls, recallLoad, rememberLoad } from '../api/client';
import type { ApplicationStatus } from '@shared/constants';
import { APP_FULL_NAME, APP_NAME, STATUS_LABELS } from '@shared/constants';
import seal from '../assets/seal.png';

/**
 * A pop-up window. Escape, a click outside it, or its × closes it, but once something has been typed
 * or picked inside, those ask first ("Discard what you entered?"), so a half-filled form isn't lost
 * by accident. The Cancel buttons in a footer still close it straight away. Tab stays inside it.
 */
export function Modal(props: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; footer?: ReactNode; narrow?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const dirty = useRef(false);
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);
  askingRef.current = asking;
  const onCloseRef = useRef(props.onClose);
  onCloseRef.current = props.onClose;
  const tryClose = useCallback(() => {
    if (dirty.current && !askingRef.current) setAsking(true);
    else if (!dirty.current) onCloseRef.current();
  }, []);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (askingRef.current) setAsking(false);
        else tryClose();
      } else if (e.key === 'Tab' && ref.current) {
        // Keep keyboard focus inside the pop-up.
        const items = Array.from(
          ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        ).filter((el) => el.offsetParent !== null);
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus?.();
    };
  }, [tryClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && tryClose()}>
      <div
        className={`modal${props.narrow ? ' narrow' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        tabIndex={-1}
        ref={ref}
        onInput={() => (dirty.current = true)}
        onChange={() => (dirty.current = true)}
        onPointerDown={(e) => {
          // A pick that isn't an input (e.g. a day on the date picker or a signature drawn) also counts.
          if ((e.target as HTMLElement).closest('.modal-body .cal, .modal-body canvas')) dirty.current = true;
        }}
      >
        <div className="modal-head">
          <div>
            <h2>{props.title}</h2>
            {props.subtitle && <p>{props.subtitle}</p>}
          </div>
          <button className="x" onClick={tryClose} aria-label="Close">
            ×
          </button>
        </div>
        {asking && (
          <div className="discard" role="alertdialog" aria-label="Discard changes?">
            <span>Discard what you entered in this window?</span>
            <span className="discard-actions">
              <button className="btn" autoFocus onClick={() => setAsking(false)}>
                Keep editing
              </button>
              <button className="btn danger" onClick={() => props.onClose()}>
                Discard
              </button>
            </span>
          </div>
        )}
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

/** A division in a table: its short code (AFD, ORD…), with the full name on hover, so tables stay narrow. */
export function DivisionTag(props: { code: string; name: string }) {
  return <span title={props.name}>{props.code || props.name}</span>;
}

export function Field(props: { label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="lbl">{props.label}</span>
      {props.children}
      {props.hint && <div className="hint">{props.hint}</div>}
      {props.error && <div className="err">{props.error}</div>}
    </label>
  );
}

export const StatusPill = ({ status }: { status: ApplicationStatus }) => <span className={`pill ${status}`}>{STATUS_LABELS[status]}</span>;

const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = useCallback((m: string) => {
    setMsg(m);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMsg(null), 4000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {msg && (
        <div className="toast" role="status">
          {msg}
        </div>
      )}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/** Loads data with a reload function; keeps the last data while reloading. */
/**
 * Loads a page's data. A page seen before in this tab shows its last data at once (from memory)
 * while the fresh copy loads, so moving between pages doesn't wait on Apps Script each time.
 */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const first = useRef<{ result: Promise<T>; key: string } | null>(null);
  const [data, setData] = useState<T | null>(() => {
    const call = captureCalls(fn);
    call.result.catch(() => undefined); // the effect below reports errors
    first.current = call;
    return call.key ? ((recallLoad(call.key) as T | undefined) ?? null) : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const call = first.current ?? captureCalls(fn);
    first.current = null;
    if (call.key) {
      const seen = recallLoad(call.key) as T | undefined;
      if (seen !== undefined) setData(seen);
    }
    call.result.then(
      (d) => {
        if (call.key) rememberLoad(call.key, d);
        if (live) (setData(d), setError(null));
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : 'Could not load.'),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data, error, reload: () => setN((x) => x + 1), setData };
}

export function Loading({ error }: { error?: string | null }) {
  return <div className="spinner">{error ? <span className="form-err">{error}</span> : 'Loading…'}</div>;
}

/** A single card in the middle of the page under the seal and the app name (sign-in, setup), as in the scheduler. */
export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="centered">
      <div className="centered-brand">
        <img src={seal} alt="" />
        <span>
          {APP_NAME}
          <small>{APP_FULL_NAME}</small>
        </span>
      </div>
      <div className="card centered-card">{children}</div>
    </div>
  );
}
