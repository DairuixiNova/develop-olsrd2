function toInt(input: string | undefined, fallbackValue: number): number {
  if (!input) return fallbackValue;
  const value = Number(input);
  return Number.isFinite(value) ? value : fallbackValue;
}

export const config = {
  udpHost: process.env.UDP_HOST ?? "0.0.0.0",
  udpPort: toInt(process.env.UDP_PORT, 5000),
  httpHost: process.env.HTTP_HOST ?? "0.0.0.0",
  httpPort: toInt(process.env.HTTP_PORT, 8080),
  historyLimit: toInt(process.env.HISTORY_LIMIT, 5000),
  wsPath: process.env.WS_PATH ?? "/ws/live"
};
