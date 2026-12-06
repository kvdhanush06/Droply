/**
 * Shared text hygiene for the two places a remote peer gets to put a string in
 * front of a human: device names and file names. Both need the same treatment,
 * and keeping them apart previously let a spoofing trick through in one and
 * not the other.
 */

/**
 * Characters that carry no meaning but plenty of visual payload. C0/C1
 * controls mangle terminals and logs; `Cf` format characters are the
 * dangerous ones for files — U+202E RIGHT-TO-LEFT OVERRIDE makes
 * "invoice\u202Etxt.exe" render as "txt.exe" with the extension in the wrong
 * place, and zero-width characters hide text entirely. `Zl`/`Zp` let a name
 * fake a second line.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Removes every code point in the classes above. */
export function stripInvisible(input: string): string {
  let cleanedText = '';
  for (const character of input) {
    if (INVISIBLE.test(character)) continue;
    cleanedText += character;
  }
  return cleanedText;
}

/**
 * Windows refuses to create files under these names whatever the extension,
 * so a transfer named `CON.txt` lands on disk as something the user did not
 * ask for. Prefixed with an underscore they save normally.
 */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** True for a name Windows will not create on disk, extension or not. */
export function isReservedFileName(name: string): boolean {
  return WINDOWS_RESERVED.test(name);
}
