

import type { NormalizedEvent } from "../types.js";

export class EventStore {

    // 20260401新增：清空所有事件缓存
    clear(): void {
      this.events.length = 0;
    }
  private readonly maxSize: number;
  private readonly events: NormalizedEvent[];

  constructor(maxSize: number) {
    this.maxSize = Math.max(maxSize, 100);
    this.events = [];
  }

  push(event: NormalizedEvent): void {
    this.events.push(event);
    if (this.events.length > this.maxSize) {
      this.events.splice(0, this.events.length - this.maxSize);
    }
  }

  snapshot(limit = 100): NormalizedEvent[] {
    const safeLimit = Math.max(1, limit);
    return this.events.slice(-safeLimit);
  }

  size(): number {
    return this.events.length;
  }
}
