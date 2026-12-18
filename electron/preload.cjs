// Exposes the few desktop-only features the kiosk page can use.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('photoboothDesktop', {
  isDesktop: true,
  /** Prints the current page to the default printer without a dialog (4x6 in). */
  print: (options) => ipcRenderer.invoke('photobooth:print', options),
});
