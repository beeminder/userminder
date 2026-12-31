const { contextBridge, ipcRenderer } = require('electron')

// Determine mode
if (process.argv.includes('--userminder-origin=' + location.origin)) {
  contextBridge.exposeInMainWorld('desktop', {
    readClipboard: () => ipcRenderer.invoke('read-clipboard')
  })
}
