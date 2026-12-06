/**
 * Text content detection and a small hand-rolled tokenizer for the text
 * panel. Everything produces plain text segments that React renders as
 * spans — no HTML injection surface, no extra dependencies.
 */

export type TextContentType = 'url' | 'json' | 'code' | 'markdown' | 'plain';

export interface TextSegment {
  kind: 'url' | 'key' | 'string' | 'number' | 'keyword' | 'comment' | 'punct' | 'header' | 'bold' | 'code' | 'link' | 'plain';
  text: string;
}

const URL_ONLY = /^https?:\/\/[^\s]+$/i;
const BARE_URL = /https?:\/\/[^\s<>"']+/g;

export function detectContentType(rawText: string): TextContentType {
  const text = rawText.trim();
  if (text.length === 0) return 'plain';
  if (URL_ONLY.test(text)) return 'url';
  if ((text.startsWith('{') || text.startsWith('[')) && text.length <= 100_000) {
    try {
      JSON.parse(text);
      return 'json';
    } catch {
      /* fall through */
    }
  }
  if (/```/.test(text)) return 'code';
  const markdownSignals =
    /^#{1,6}\s/m.test(text) ||
    /\*\*[^*\n]+\*\*/.test(text) ||
    /^\s{0,3}[-*+]\s+\S/m.test(text) ||
    /\[[^\]\n]+\]\([^)\n]+\)/.test(text);
  if (markdownSignals) return 'markdown';
  const lineCount = text.split('\n').length;
  const looksLikeCode =
    lineCount >= 2 &&
    /[;{}]/.test(text) &&
    (/\b(function|const|let|var|return|import|export|class|def|if|else|for|while|switch|case)\b/.test(text) ||
      /=>/.test(text) ||
      /^\s*(import|from|package|using)\s/m.test(text));
  if (looksLikeCode) return 'code';
  return 'plain';
}

function pushPlain(segments: TextSegment[], text: string): void {
  if (text.length > 0) segments.push({ kind: 'plain', text });
}

/** Splits off bare URLs so they render as links; the rest stays plain. */
function tokenizeWithUrls(text: string, inner?: (chunk: string, segments: TextSegment[]) => void): TextSegment[] {
  const segments: TextSegment[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(BARE_URL)) {
    const index = match.index ?? 0;
    const chunk = text.slice(lastIndex, index);
    if (inner) inner(chunk, segments);
    else pushPlain(segments, chunk);
    segments.push({ kind: 'url', text: match[0] });
    lastIndex = index + match[0].length;
  }
  const rest = text.slice(lastIndex);
  if (inner) inner(rest, segments);
  else pushPlain(segments, rest);
  return segments;
}

function tokenizeJson(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const pattern = /("(?:[^"\\]|\\.)*")(\s*:)|("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}\[\],])/g;
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    pushPlain(segments, text.slice(lastIndex, index));
    if (match[1] !== undefined) {
      segments.push({ kind: match[2] ? 'key' : 'string', text: match[1] });
      if (match[2]) segments.push({ kind: 'punct', text: match[2] });
    } else if (match[3] !== undefined) {
      segments.push({ kind: 'string', text: match[3] });
    } else if (match[4] !== undefined) {
      segments.push({ kind: 'number', text: match[4] });
    } else if (match[5] !== undefined) {
      segments.push({ kind: 'keyword', text: match[5] });
    } else if (match[6] !== undefined) {
      segments.push({ kind: 'punct', text: match[6] });
    }
    lastIndex = index + match[0].length;
  }
  pushPlain(segments, text.slice(lastIndex));
  return segments;
}

const CODE_KEYWORDS =
  /\b(function|const|let|var|return|if|else|for|while|switch|case|break|continue|class|new|this|import|export|from|def|lambda|try|except|catch|finally|throw|await|async|yield|public|private|static|void|int|string|bool|true|false|null|None|True|False|nil)\b/;

function tokenizeCodeLine(line: string, segments: TextSegment[]): void {
  const pattern = /(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(-?\d+(?:\.\d+)?)|([A-Za-z_$][\w$]*)|([{}()[\];,.:=+\-*/<>!&|?])/g;
  let lastIndex = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index ?? 0;
    pushPlain(segments, line.slice(lastIndex, index));
    if (match[1] !== undefined) segments.push({ kind: 'comment', text: match[1] });
    else if (match[2] !== undefined) segments.push({ kind: 'string', text: match[2] });
    else if (match[3] !== undefined) segments.push({ kind: 'number', text: match[3] });
    else if (match[4] !== undefined) {
      segments.push(CODE_KEYWORDS.test(match[4]) ? { kind: 'keyword', text: match[4] } : { kind: 'plain', text: match[4] });
    } else if (match[5] !== undefined) {
      segments.push({ kind: 'punct', text: match[5] });
    }
    lastIndex = index + match[0].length;
  }
  pushPlain(segments, line.slice(lastIndex));
  segments.push({ kind: 'plain', text: '\n' });
}

function tokenizeCode(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const fenced = text.split('```');
  // Odd chunks are fenced blocks; even chunks are normal text (URLs inside
  // prose are still linked).
  fenced.forEach((chunk, index) => {
    if (index % 2 === 1) {
      const withoutLanguage = chunk.replace(/^[a-zA-Z0-9+#-]*\n/, '');
      segments.push({ kind: 'comment', text: '```' });
      for (const line of withoutLanguage.split('\n')) tokenizeCodeLine(line, segments);
      segments.push({ kind: 'comment', text: '```' });
      return;
    }
    if (index > 0) {
      // Text right after a closing fence: leading newline belongs outside.
      if (chunk.startsWith('\n')) {
        segments.push({ kind: 'comment', text: '```' });
        tokenizeWithUrls(chunk.slice(1), (textPart, targetSegments) => {
          for (const line of textPart.split('\n')) tokenizeCodeLine(line, targetSegments);
        });
        return;
      }
    }
    tokenizeWithUrls(chunk, (textPart, targetSegments) => {
      for (const line of textPart.split('\n')) tokenizeCodeLine(line, targetSegments);
    });
  });
  return segments;
}

function tokenizeMarkdownInline(line: string, segments: TextSegment[]): void {
  const pattern = /(`[^`]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\([^)\n]+\))|(https?:\/\/[^\s<>"']+)/g;
  let lastIndex = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index ?? 0;
    pushPlain(segments, line.slice(lastIndex, index));
    if (match[1] !== undefined) segments.push({ kind: 'code', text: match[1] });
    else if (match[2] !== undefined) segments.push({ kind: 'bold', text: match[2] });
    else if (match[3] !== undefined) segments.push({ kind: 'link', text: match[3] });
    else if (match[4] !== undefined) segments.push({ kind: 'url', text: match[4] });
    lastIndex = index + match[0].length;
  }
  pushPlain(segments, line.slice(lastIndex));
  segments.push({ kind: 'plain', text: '\n' });
}

function tokenizeMarkdown(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  for (const line of text.split('\n')) {
    const header = /^(#{1,6})\s+(.*)$/.exec(line);
    if (header) {
      segments.push({ kind: 'header', text: `${header[1]} ${header[2] ?? ''}` });
      segments.push({ kind: 'plain', text: '\n' });
      continue;
    }
    tokenizeMarkdownInline(line, segments);
  }
  return segments;
}

function tokenizePlain(text: string): TextSegment[] {
  return tokenizeWithUrls(text);
}

/** Produces styled segments for the given text according to its content type. */
export function tokenizeText(rawText: string, type: TextContentType): TextSegment[] {
  switch (type) {
    case 'url':
      return [{ kind: 'url', text: rawText }];
    case 'json':
      return tokenizeJson(rawText);
    case 'code':
      return tokenizeCode(rawText);
    case 'markdown':
      return tokenizeMarkdown(rawText);
    default:
      return tokenizePlain(rawText);
  }
}
