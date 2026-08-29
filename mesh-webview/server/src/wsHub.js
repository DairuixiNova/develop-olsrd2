// wsHub.js — WebSocket 客户端管理 + 广播（参考 narrowband-webview WsHub）

export class WsHub {
  constructor() {
    this.clients = new Set();
  }

  addClient(socket) {
    this.clients.add(socket);
    const cleanup = () => this.clients.delete(socket);
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  broadcast(message) {
    const data = JSON.stringify(message);
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(data);
        } catch {
          this.clients.delete(socket);
        }
      }
    }
  }

  count() {
    let active = 0;
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) active += 1;
    }
    return active;
  }
}
