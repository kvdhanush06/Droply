import { useEffect, useRef, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';

interface PasswordDialogProps {
  /** Number of files waiting for the password (shown for context). */
  fileCount: number;
  onConfirm: (password: string) => void;
  onCancel: () => void;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Custom modal for choosing a transfer password — replaces the browser's
 * window.prompt so the flow looks and behaves consistently.
 *
 * It behaves like a real modal dialog: focus moves in, Tab is trapped
 * inside, Escape and an overlay click dismiss it, and focus goes back to
 * whatever opened it. Without the trap, Tab walked straight out into the
 * page behind and a screen reader was left reading an invisible dialog.
 */
export function PasswordDialog({ fileCount, onConfirm, onCancel }: PasswordDialogProps) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const openerElement = useRef<Element | null>(null);

  useEffect(() => {
    openerElement.current = document.activeElement;
    inputRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCancel();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      // Wrap at both ends instead of letting focus escape to the page behind.
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      (openerElement.current as HTMLElement | null)?.focus?.();
    };
  }, [onCancel]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const value = password.trim();
    if (!value) {
      setError('Enter a password.');
      return;
    }
    if (value !== confirmation) {
      setError('The two passwords do not match.');
      return;
    }
    onConfirm(value);
  };

  return (
    <div
      className="modal-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="modal card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="password-dialog-heading"
        aria-describedby="password-dialog-description"
      >
        <h2 id="password-dialog-heading" style={{ fontSize: '1.1rem' }}>
          <KeyRound size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
          Password-protect this transfer
        </h2>
        <p id="password-dialog-description" className="hint" style={{ marginTop: 0 }}>
          The receiving device must enter the same password to unlock {fileCount === 1 ? 'the file' : `the ${fileCount} files`}.
          The password never leaves your devices. Use a long, unique, randomly generated passphrase; a captured
          password handshake can be guessed offline, so short or reused passwords are unsafe.
        </p>
        <form onSubmit={handleSubmit} className="password-form">
          <label className="label" htmlFor="transfer-password">
            Password
          </label>
          <input
            id="transfer-password"
            ref={inputRef}
            type="password"
            className="input"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (error) setError(null);
            }}
          />
          <label className="label" htmlFor="transfer-password-confirm">
            Confirm password
          </label>
          <input
            id="transfer-password-confirm"
            type="password"
            className="input"
            autoComplete="new-password"
            value={confirmation}
            onChange={(event) => {
              setConfirmation(event.target.value);
              if (error) setError(null);
            }}
          />
          {error && (
            <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>
              {error}
            </p>
          )}
          <div className="share-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-outline" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!password.trim() || !confirmation}>
              Protect &amp; send
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
