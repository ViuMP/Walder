/**
 * Drop a leading byte-order mark (U+FEFF) from text read as UTF-8.
 *
 * `readFile(…, 'utf8')` keeps it and `JSON.parse` refuses it, so a JSON file
 * re-saved by a BOM-writing Windows tool (PowerShell 5.1 `-Encoding UTF8`, old
 * Notepad) would read as broken. Every read of a JSON file a person may
 * hand-edit goes through this: the settings file, Claude Code's settings.json
 * and Codex's hooks.json. Imports nothing: `main/language-boot.ts` runs it
 * before anything else is evaluated.
 */
export function withoutBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
