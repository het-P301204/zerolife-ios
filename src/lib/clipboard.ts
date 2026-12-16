/**
 * Copies the text served at `url` (same origin) to the clipboard.
 *
 * iOS Safari only allows a clipboard write that starts synchronously inside the tap. Awaiting a
 * fetch first loses that permission, so the fetch goes inside the ClipboardItem as a promise,
 * which Safari (and current Chromium) accept. Other browsers fall back to writeText.
 */
export async function copyFromUrl(url: string): Promise<void> {
  const fetchText = async () => {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  };
  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function') {
    try {
      const blob = fetchText().then((text) => new Blob([text], { type: 'text/plain' }));
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      return;
    } catch {
      // Fall through to writeText (browsers without promise support in ClipboardItem).
    }
  }
  await navigator.clipboard.writeText(await fetchText());
}
