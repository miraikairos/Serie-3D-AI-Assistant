const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("serieDesktop", {
  liveAvailable: () => ipcRenderer.invoke("serie:live-available"),
  liveOpen: request => ipcRenderer.invoke("serie:live-open", request),
  liveAudio: (id, data) => ipcRenderer.send("serie:live-audio", id, data),
  liveEnd: id => ipcRenderer.send("serie:live-end", id),
  liveClose: id => ipcRenderer.send("serie:live-close", id),
  onLiveEvent: callback => {
    const handler = (_event, id, data) => callback(id, data);
    ipcRenderer.on("serie:live-event", handler);
    return () => ipcRenderer.removeListener("serie:live-event", handler);
  },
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
