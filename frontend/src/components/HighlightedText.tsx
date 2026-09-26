import { detectContentType, tokenizeText } from '../utils/textContent';

/**
 * Renders shared text with lightweight highlighting: URLs become links,
 * JSON gains key/string/number colors, code gets basic tokens, markdown
 * gets headers/bold/code-span emphasis. Pure text spans — no HTML.
 */
export function HighlightedText({ text }: { text: string }) {
  const type = detectContentType(text);
  // Plain text still goes through the tokenizer so bare URLs render as links.
  const segments = tokenizeText(text, type);
  return (
    <span className={`message-text text-${type}`}>
      {segments.map((segment, index) => (
        segment.kind === 'plain' ? (
          segment.text
        ) : (
          <span key={index} className={`tok-${segment.kind}`}>
            {segment.text}
          </span>
        )
      ))}
    </span>
  );
}
