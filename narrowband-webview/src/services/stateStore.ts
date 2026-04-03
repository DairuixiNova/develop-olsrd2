import type { NormalizedEvent } from "../types.js";

export class EventStore {
  private readonly maxSize: number;
  private readonly buffer: NormalizedEvent[];
  private head = 0;
  private count = 0;

  //20260401新增：清空所有事件缓存
  clear(): void {
    this.buffer.length = 0;
    this.head = 0;
    this.count = 0;
  }

  constructor(maxSize: number) {
    this.maxSize = Math.max(maxSize, 1);
    this.buffer = [];
  }

  push(event: NormalizedEvent): void {
    if (this.count < this.maxSize) {
      const writeIndex = (this.head + this.count) % this.maxSize;
      this.buffer[writeIndex] = event;
      this.count += 1;
      return;
    }

    //20260403新增：环形覆盖最旧元素，避免数组搬移导致的O(n)开销
    this.buffer[this.head] = event;
    this.head = (this.head + 1) % this.maxSize;
  }

  snapshot(limit = 100): NormalizedEvent[] {
    const safeLimit = Math.min(this.count, Math.max(1, limit));
    const result = new Array<NormalizedEvent>(safeLimit);
    const start = (this.head + this.count - safeLimit) % this.maxSize;

    for (let i = 0; i < safeLimit; i += 1) {
      result[i] = this.buffer[(start + i) % this.maxSize];
    }
    return result;
  }

  size(): number {
    return this.count;
  }
}
