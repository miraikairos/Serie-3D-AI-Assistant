const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("serieDesktop", {
  hide: () => ipcRenderer.send("serie:hide"),
  runTask: text => ipcRenderer.invoke("serie:run-task", text),
  cancelDraft: clearPending => ipcRenderer.send("serie:cancel-draft", clearPending === true),
  toggleTop: () => ipcRenderer.send("serie:top"),
  onHidden: callback => {
    const handler = () => callback();
    ipcRenderer.on("serie:hidden", handler);
    return () => ipcRenderer.removeListener("serie:hidden", handler);
  },
});
