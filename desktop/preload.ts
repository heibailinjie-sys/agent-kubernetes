import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("desk", {
  request: (op: string, arg?: unknown) =>
    ipcRenderer.invoke("request", op, arg),
  frames: (callback: (m: unknown) => void) =>
    ipcRenderer.on("frame", (_, message) => callback(message)),
});
