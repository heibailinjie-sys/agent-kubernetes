import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("desk", {
  sessionReady: (ok: boolean) => ipcRenderer.send("session-ready", ok),
  request: (op: string, arg?: unknown) =>
    ipcRenderer.invoke("request", op, arg),
  frames: (callback: (m: unknown) => void) =>
    ipcRenderer.on("frame", (_, message) => callback(message)),
});
