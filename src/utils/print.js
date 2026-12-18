/**
 * Prints the current page. In the desktop app (Electron) a silent print goes
 * straight to the default macOS printer; in a browser it opens the print dialog.
 * @param {{silent?: boolean, copies?: number}} [options]
 */
export async function printPage({ silent = false, copies = 1 } = {}) {
  const desktop = typeof window !== 'undefined' ? window.photoboothDesktop : undefined;
  if (silent && desktop?.print) {
    const result = await desktop.print({ copies });
    if (!result.success) console.warn('Silent print failed:', result.failureReason);
    return result;
  }
  window.print();
  return { success: true, failureReason: null };
}
