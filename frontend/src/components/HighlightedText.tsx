import { useMemo } from 'react';
import { detectContentType, tokenizeText } from '../utils/textContent';

/** Schemes safe to make clickable in text a peer sent us. */
const LINKABLE = /^(https?:\/\/|mailto:)/i;

const isLink = (text: string): boolean => LINKABLE.test(text);

/**
 * Renders shared text with lightweight highlighting: bare URLs become real
 * links, JSON gains key/string/number colors, code gets basic tokens,
 * markdown gets headers/bold/code-span emphasis.
 *
 * Everything is built from text nodes and anchors - no HTML is ever
 * constructed, so a peer cannot inject markup. Detection and tokenization
 * run on every render otherwise, and JSON detection parses the whole string,
 * so the result is memoized on the text itself.
 */
export function HighlightedText({ text }: { text: string }) {
  const type = useMemo(() => detectContentType(text), [text]);
  const segments = useMemo(() => tokenizeText(text, type), [text, type]);

  return (
    <span className={`message-text text-${type}`}>
      {segments.map((segment, index) => {
        if (segment.kind === 'plain') return segment.text;
        const common = { className: `tok-${segment.kind}` };
        if (segment.kind === 'url' && isLink(segment.text)) {
          return (
            <a key={index} {...common} href={segment.text} target="_blank" rel="noopener noreferrer nofollow">
              {segment.text}
            </a>
          );
        }
        return (
          <span key={index} {...common}>
            {segment.text}
          </span>
        );
      })}
    </span>
  );
}