type WsSocket = {
  OPEN?: number;
  CONNECTING?: number;
  readyState: number;
  send: (data: string) => void;
  on: (event: "close" | "error", cb: () => void) => void;
};

type WsClientLike = WsSocket | { socket?: WsSocket };

export class WsHub {
  private readonly clients = new Set<WsSocket>();

  private resolveSocket(client: WsClientLike): WsSocket | null {
    if (client && typeof (client as WsSocket).send === "function") {
      return client as WsSocket;
    }
    if (client && (client as { socket?: WsSocket }).socket) {
      return (client as { socket?: WsSocket }).socket as WsSocket;
    }
    return null;
  }

  private isSocketActive(socket: WsSocket): boolean {
    const connecting = socket.CONNECTING ?? 0;
    const open = socket.OPEN ?? 1;
    return socket.readyState === open || socket.readyState === connecting;
  }

  private pruneInactiveClients(): void {
    for (const socket of this.clients) {
      if (!this.isSocketActive(socket)) {
        this.clients.delete(socket);
      }
    }
  }

  addClient(client: WsClientLike): void {
    const socket = this.resolveSocket(client);
    if (!socket) return;

    this.clients.add(socket);
    const cleanup = () => {
      this.clients.delete(socket);
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  broadcast(message: unknown): void {
    this.pruneInactiveClients();
    const data = JSON.stringify(message);
    for (const socket of this.clients) {
      if (socket.readyState === (socket.OPEN ?? 1)) {
        try {
          socket.send(data);
        } catch {
          this.clients.delete(socket);
        }
      }
    }
  }

  count(): number {
    this.pruneInactiveClients();
    let active = 0;
    for (const socket of this.clients) {
      if (socket.readyState === (socket.OPEN ?? 1)) {
        active += 1;
      }
    }
    return active;
  }
}
