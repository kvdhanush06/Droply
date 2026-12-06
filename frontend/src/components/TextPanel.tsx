import { useEffect, useRef, useState } from 'react';
import { Send, Copy, ClipboardPaste, Trash2 } from 'lucide-react';
import type { ConversationEntry } from '../types';
import { MAX_TEXT_LENGTH } from '../services/transfer/protocol';
import { clipboardErrorMessage, readClipboardText } from '../services/clipboard/clipboard';
import { copyTextToClipboard } from '../services/clipboard/clipboard';
import { HighlightedText } from './HighlightedText';
import { useToast } from './Toast';

interface Props {
  disabled: boolean;
  conversation: ConversationEntry[];
  onSend: (text: string) => boolean;
  /** Clears the persisted conversation (both sides of this device). */
  onClear: () => boolean | void;
}

/** Keeps its own scroll position: re-rendering the whole panel on every keystroke (a state change) must not reset the history scroll. */
function ConversationList({
  conversation,
  onCopy,
}: {
  conversation: ConversationEntry[];
  onCopy: (text: string) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversation.length]);

  return (
    <div
      className="conversation"
      ref={listRef}"conversation"
      role="log"
      aria-label="Shared text history"
      aria-live="polite"
      aria-relevant="additions"
      tabIndex={0}
    >
      {conversation.map((entry) => (
        <div key={`${entry.id}-${entry.receivedAt}`} className={`message ${entry.direction}`}>
          <HighlightedText text={entry.text} />
          <button
            type="button"
            className="message-copy"
            onClick={() => onCopy(entry.text)}
            aria-label="Copy this message to clipboard"
            title="Copy this message"
          >
            <Copy size={13} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Text panel: a cross-device clipboard with content-aware rendering. */
export function TextPanel({ disabled, conversation, onSend, onClear }: Props) {
  const [draft, setDraft] = useState('');
  const { notify } = useToast();

  const send = () => {
    const text = draft.trimEnd();
    if (text.length === 0 || disabled) return;
    if (onSend(text)) {
      setDraft('');
    } else {
      notify('error', 'No device is connected yet.');
    }
  };

  const pasteAndSend = async () => {
    if (disabled) return;
    const result = await readClipboardText();
    if (!result.ok) {
      notify('error', clipboardErrorMessage(result.reason));
      return;
    }
    const trimmed = result.text.trimEnd();
    if (trimmed.length === 0) {
      notify('error', 'The clipboard is empty.');
      return;
    }
    if (onSend(trimmed)) {
      notify('success', 'Clipboard sent.');
    } else {
      notify('error', 'No device is connected yet.');
    }
  };

  const copyEntry = async (text: string) => {
    const ok = await copyTextToClipboard(text);
    notify(ok ? 'success' : 'error', ok ? 'Copied to clipboard.' : 'Could not copy to clipboard.');
  };

  const onCopy = (text: string) => {
    void copyEntry(text);
  };

  const clearConversation = () => {
    if (onClear() === false) {
      notify('error', 'Could not clear the saved conversation. Your messages are still stored in this browser.');
    }
  };

  return (
    <section className="card" aria-labelledby="text-panel-heading">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <h2 id="text-panel-heading" style={{ margin: 0 }}>
          Send text
        </h2>
        {conversation.length > 0 && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={clearConversation}
            aria-label="Clear the text conversation"
          >
            <Trash2 size={14} aria-hidden /> Clear
          </button>
        )}
      </div>
      <p className="hint">Conversation messages are saved in this browser until cleared. They are not uploaded to Droply.</p>

      {conversation.length > 0 && <ConversationList conversation={conversation} onCopy={onCopy} />}

      <label className="label" htmlFor="text-draft">
        Write something to send…
      </label>
      <textarea
        id="text-draft"
        className="textarea"
        value={draft}
        maxLength={MAX_TEXT_LENGTH}
        placeholder="Paste a link, a note, a snippet — anything text."
        onChange={(e) => setDraft(e.target.value)}
        disabled={disabled}
      />
      {/* Not a live region: this counter changes on every keystroke, and a
          screen reader announcing a number 60 times a minute is unusable.
          The textarea's own character limit is the accessible signal. */}
      <p className="hint">{(MAX_TEXT_LENGTH - draft.length).toLocaleString()} characters remaining</p>

      <div className="share-row" style={{ justifyContent: 'flex-start' }}>
        <button
          type="button"
          className="btn btn-primary"
          onClick={send}
          disabled={disabled || draft.trim().length === 0}
        >
          <Send size={16} aria-hidden /> Send text
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => void pasteAndSend()}
          disabled={disabled}
        >
          <ClipboardPaste size={16} aria-hidden /> Paste &amp; send
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => void copyEntry(draft)}
          disabled={draft.length === 0}
        >
          <Copy size={16} aria-hidden /> Copy draft
        </button>
      </div>
    </section>
  );
}
