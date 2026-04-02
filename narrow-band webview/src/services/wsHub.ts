type WsClient = {
  socket: {
    OPEN: number;
    readyState: number;
    send: (data: string) => void;
    on: (event: "close", cb: () => void) => void;
  };
};

export class WsHub {
  private readonly clients = new Set<WsClient>();

  addClient(client: WsClient): void {
    this.clients.add(client);
    client.socket.on("close", () => {
      this.clients.delete(client);
    });
  }

  broadcast(message: unknown): void {
    const data = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.socket.readyState === client.socket.OPEN) {
        client.socket.send(data);
      }
    }
  }

  count(): number {
    return this.clients.size;
  }
}
