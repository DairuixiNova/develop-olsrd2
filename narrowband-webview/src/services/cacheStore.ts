import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import type { CameraStatusEntry, CommandRecord, HandheldTerminal, NormalizedEvent, TopologyDelta, TopologySnapshot } from "../types.js";

const TELEMETRY_FILE = "telemetry_nb.json";
const COMMAND_LOG_FILE = "cmd_log_nb.json";
const COMMAND_PENDING_FILE = "cmd_pending_nb.json";
const NODE_SNAPSHOT_FILE = "node_snapshot_nb.json";
const CAMERA_STATUS_FILE = "camera_status_nb.json";
const TOPOLOGY_FILE = "topology_nb.json";
const HANDHELD_FILE = "handhelds_nb.json";
const CAMERA_ID_PATTERN = /^\d{5}$/;

type DirtyFlag = "telemetry" | "commandLogs" | "commandPending" | "nodeSnapshot" | "cameraStatus" | "topology" | "handhelds";

interface NodeSnapshotEntry {
  node: string;
  updatedAt: number;
  event: NormalizedEvent;
}

function normalizeTargetType(input: unknown): "narrowband" | "camera" {
  return String(input ?? "").trim() === "camera" ? "camera" : "narrowband";
}

function sameCommandIdentity(a: CommandRecord, b: CommandRecord): boolean {
  return a.reqId === b.reqId && normalizeTargetType(a.targetType) === normalizeTargetType(b.targetType);
}

function isRootSelfEvent(event: NormalizedEvent): boolean {
  if (event.telemetryType === "camera") {
    return false;
  }

  const node = String(event.node ?? "").trim();
  const root = String(event.root ?? "").trim();
  return node.length > 0 && root.length > 0 && node === root;
}

function hasTelemetryMetrics(event: NormalizedEvent): boolean {
  return Number.isFinite(event.metrics?.temp)
    || Number.isFinite(event.metrics?.humi)
    || Number.isFinite(event.metrics?.light);
}

function isNarrowbandTelemetryEvent(event: NormalizedEvent): boolean {
  if (event.telemetryType === "camera") {
    return false;
  }

  return event.source === "json" && hasTelemetryMetrics(event) && !isRootSelfEvent(event);
}

function isCameraTelemetryEvent(event: NormalizedEvent): boolean {
  if (event.telemetryType !== "camera") {
    return false;
  }

  const region = String(event.region ?? "").trim();
  const cameraId = String(event.cameraId ?? "").trim();
  return event.source === "json"
    && hasTelemetryMetrics(event)
    && /^\d+$/.test(region)
    && CAMERA_ID_PATTERN.test(cameraId);
}

function isStorableTelemetryEvent(event: NormalizedEvent): boolean {
  return isNarrowbandTelemetryEvent(event) || isCameraTelemetryEvent(event);
}

function snapshotKeyForEvent(event: NormalizedEvent): string {
  if (event.telemetryType === "camera") {
    return `camera:${String(event.region ?? "").trim()}|${String(event.cameraId ?? "").trim()}`;
  }
  return `node:${String(event.node ?? "").trim()}`;
}

function parseArrayOrFallback<T>(input: unknown, fallback: T[]): T[] {
  if (!Array.isArray(input)) {
    return fallback;
  }
  return input as T[];
}

export class NarrowbandCacheStore {
  private readonly dataDir = config.cacheDataDir;
  private telemetry: NormalizedEvent[] = [];
  private commandLogs: CommandRecord[] = [];
  private commandPending: CommandRecord[] = [];
  private nodeSnapshot = new Map<string, NodeSnapshotEntry>();
  private cameraStatus = new Map<string, CameraStatusEntry>();
  private topologySnapshot: TopologySnapshot | null = null;
  private topologyVersion = 0;
  private handhelds = new Map<string, HandheldTerminal>();
  private flushTimer: NodeJS.Timeout | null = null;
  private cleanerTimer: NodeJS.Timeout | null = null;
  private readonly dirty: Record<DirtyFlag, boolean> = {
    telemetry: false,
    commandLogs: false,
    commandPending: false,
    nodeSnapshot: false,
    cameraStatus: false,
    topology: false,
    handhelds: false
  };

  constructor() {
    this.ensureDir();
    this.loadFromDisk();
    this.pruneExpired();
  }

  startCleaner(): void {
    if (this.cleanerTimer) {
      return;
    }

    this.cleanerTimer = setInterval(() => {
      this.pruneExpired();
      this.flushNow();
    }, config.cacheCleanIntervalMs);
  }

  stopCleaner(): void {
    if (this.cleanerTimer) {
      clearInterval(this.cleanerTimer);
      this.cleanerTimer = null;
    }
  }

  close(): void {
    this.stopCleaner();
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushNow();
  }

  //20260409新增：清空遥测侧缓存时保留命令流水，便于链路排障追溯
  clearTelemetryOnly(): void {
    this.telemetry = [];
    this.nodeSnapshot.clear();
    this.markDirty("telemetry", "nodeSnapshot");
  }

  //20260409新增：清空全部缓存（遥测+命令），供前端”清空缓存”按钮一键重置
  clearAll(): void {
    this.telemetry = [];
    this.nodeSnapshot.clear();
    this.commandLogs = [];
    this.commandPending = [];
    this.cameraStatus.clear();
    this.topologySnapshot = null;
    this.topologyVersion = 0;
    this.handhelds.clear();
    this.markDirty("telemetry", "nodeSnapshot", "commandLogs", "commandPending", "cameraStatus", "topology", "handhelds");
  }

  recordTelemetry(event: NormalizedEvent): void {
    if (!isStorableTelemetryEvent(event)) {
      //20260409新增：仅缓存有效传感器遥测，过滤根节点自环与unknown控制类事件
      return;
    }

    this.telemetry.push(event);
    this.nodeSnapshot.set(snapshotKeyForEvent(event), {
      node: snapshotKeyForEvent(event),
      updatedAt: Date.now(),
      event
    });
    this.pruneForMaxRecords();
    this.markDirty("telemetry", "nodeSnapshot");
  }

  saveCameraStatus(entry: CameraStatusEntry): void {
    this.cameraStatus.set(entry.cameraKey, entry);
    this.pruneForMaxRecords();
    this.markDirty("cameraStatus");
  }

  markCameraQueried(region: string, cameraId: string): void {
    const cleanRegion = String(region ?? "").trim();
    const cleanCameraId = String(cameraId ?? "").trim();
    if (!/^\d+$/.test(cleanRegion) || !CAMERA_ID_PATTERN.test(cleanCameraId)) {
      return;
    }

    const key = `${cleanRegion}|${cleanCameraId}`;
    const current = this.cameraStatus.get(key);
    const next: CameraStatusEntry = {
      cameraKey: key,
      region: cleanRegion,
      cameraId: cleanCameraId,
      state: current?.state,
      rateSec: current?.rateSec,
      hasQueried: true,
      updatedAt: Date.now(),
      raw: current?.raw
    };

    this.cameraStatus.set(key, next);
    this.markDirty("cameraStatus");
  }

  listCameraStatus(limit = 200, region?: string, cameraId?: string): CameraStatusEntry[] {
    const safeLimit = Math.max(1, Math.min(config.cacheMaxRecords, limit));
    const regionFilter = String(region ?? "").trim();
    const cameraFilter = String(cameraId ?? "").trim();

    return Array.from(this.cameraStatus.values())
      .filter((item) => {
        if (regionFilter && item.region !== regionFilter) {
          return false;
        }
        if (cameraFilter && item.cameraId !== cameraFilter) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, safeLimit);
  }

  getCameraStatus(region: string, cameraId: string): CameraStatusEntry | undefined {
    const key = `${String(region ?? "").trim()}|${String(cameraId ?? "").trim()}`;
    return this.cameraStatus.get(key);
  }

  saveCommand(record: CommandRecord): void {
    const index = this.commandLogs.findIndex((item) => sameCommandIdentity(item, record));
    if (index >= 0) {
      this.commandLogs[index] = record;
    } else {
      this.commandLogs.push(record);
    }

    const pendingIndex = this.commandPending.findIndex((item) => sameCommandIdentity(item, record));
    const shouldKeepPending = record.status === "pending" || record.status === "sent" || record.status === "received";

    if (shouldKeepPending) {
      if (pendingIndex >= 0) {
        this.commandPending[pendingIndex] = record;
      } else {
        this.commandPending.push(record);
      }
    } else if (pendingIndex >= 0) {
      this.commandPending.splice(pendingIndex, 1);
    }

    this.pruneForMaxRecords();
    this.markDirty("commandLogs", "commandPending");
  }

  getCommand(reqId: string, targetType: "narrowband" | "camera" = "narrowband"): CommandRecord | undefined {
    return this.commandLogs.find((item) => item.reqId === reqId && normalizeTargetType(item.targetType) === targetType);
  }

  listCommands(limit = 50): CommandRecord[] {
    const safeLimit = Math.max(1, Math.min(config.commandHistoryLimit, limit));
    return this.commandLogs
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, safeLimit);
  }

  listPendingCommands(): CommandRecord[] {
    return this.commandPending.slice();
  }

  listTelemetry(limit = 200): NormalizedEvent[] {
    const safeLimit = Math.max(1, Math.min(config.cacheMaxRecords, limit));
    const filteredTelemetry = this.telemetry.filter((item) => isStorableTelemetryEvent(item));
    if (filteredTelemetry.length <= safeLimit) {
      return filteredTelemetry.slice();
    }
    return filteredTelemetry.slice(filteredTelemetry.length - safeLimit);
  }

  getNodeSnapshot(limit = 100): NormalizedEvent[] {
    const safeLimit = Math.max(1, Math.min(config.cacheMaxRecords, limit));
    return Array.from(this.nodeSnapshot.values())
      .filter((entry) => isStorableTelemetryEvent(entry.event))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, safeLimit)
      .map((entry) => entry.event);
  }

  //20260618新增：拓扑快照持久化，解决页面刷新后拓扑图清空问题
  saveTopologySnapshot(snapshot: TopologySnapshot): void {
    this.topologyVersion++;
    this.topologySnapshot = snapshot;
    this.markDirty("topology");
  }

  //20260618新增：在缓存快照上应用delta增量，保持磁盘快照与最新状态一致
  saveTopologyDelta(delta: TopologyDelta): void {
    if (!this.topologySnapshot || this.topologySnapshot.type !== "snapshot") {
      return;
    }

    this.topologyVersion++;
    const snap = this.topologySnapshot;
    if (delta.op === "add" || delta.op === "update") {
      const linkIdx = snap.links.findIndex((l) => l.target === delta.dest);
      const linkEntry = { source: delta.nexthop, target: delta.dest, cost: delta.cost, valid: delta.valid };
      if (linkIdx >= 0) {
        snap.links[linkIdx] = linkEntry;
      } else {
        snap.links.push(linkEntry);
      }
      if (!snap.nodes.find((n) => n.id === delta.nexthop)) {
        snap.nodes.push({ id: delta.nexthop, valid: delta.valid });
      }
      const existingDest = snap.nodes.find((n) => n.id === delta.dest);
      if (!existingDest) {
        snap.nodes.push({ id: delta.dest, valid: delta.valid, node_type: delta.node_type });
      } else if (delta.node_type !== undefined) {
        existingDest.node_type = delta.node_type;
      }
    } else if (delta.op === "remove") {
      snap.links = snap.links.filter((l) => l.target !== delta.dest);
      snap.nodes = snap.nodes.filter((n) => n.id !== delta.dest);
    }
    this.markDirty("topology");
  }

  //20260618新增：获取最新拓扑快照，供WebSocket握手和REST API恢复
  getLatestTopologySnapshot(): TopologySnapshot | null {
    return this.topologySnapshot;
  }

  //20260618新增：获取拓扑版本号，解决页面刷新后版本计数器回退问题
  getTopologyVersion(): number {
    return this.topologyVersion;
  }

  /** Update or insert a handheld terminal entry (from topology delta with node_type). */
  upsertHandheld(addr: string, opts: { mod?: string; nodeType?: number; online?: boolean }): void {
    const existing = this.handhelds.get(addr);
    const now = Date.now();
    const entry: HandheldTerminal = {
      addr,
      mod: opts.mod ?? existing?.mod,
      nodeType: opts.nodeType ?? existing?.nodeType ?? 3,
      online: opts.online ?? true,
      lastSeen: now
    };
    this.handhelds.set(addr, entry);
    this.markDirty("handhelds");
  }

  /** Mark a handheld offline (route removed). */
  markHandheldOffline(addr: string): void {
    const existing = this.handhelds.get(addr);
    if (existing) {
      existing.online = false;
      existing.lastSeen = Date.now();
      this.markDirty("handhelds");
    }
  }

  /** List all known handheld terminals. */
  listHandhelds(): HandheldTerminal[] {
    return Array.from(this.handhelds.values())
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  private ensureDir(): void {
    if (!existsSync(this.dataDir)) {
      mkdirSync(this.dataDir, { recursive: true });
    }
  }

  private filePath(fileName: string): string {
    return path.join(this.dataDir, fileName);
  }

  private safeLoad(fileName: string): unknown {
    const file = this.filePath(fileName);
    if (!existsSync(file)) {
      return [];
    }

    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return [];
    }
  }

  private safeSave(fileName: string, data: unknown): void {
    const file = this.filePath(fileName);
    try {
      writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
    } catch {
      //20260409新增：缓存写入失败不阻断主流程，避免影响在线采集与命令下发
    }
  }

  private loadFromDisk(): void {
    const telemetryRaw = parseArrayOrFallback<NormalizedEvent>(this.safeLoad(TELEMETRY_FILE), []);
    this.telemetry = telemetryRaw.filter((item) => isStorableTelemetryEvent(item));
    this.commandLogs = parseArrayOrFallback<CommandRecord>(this.safeLoad(COMMAND_LOG_FILE), []);
    this.commandPending = parseArrayOrFallback<CommandRecord>(this.safeLoad(COMMAND_PENDING_FILE), []);
    const cameraStatusEntries = parseArrayOrFallback<CameraStatusEntry>(this.safeLoad(CAMERA_STATUS_FILE), []);
    this.cameraStatus = new Map(
      cameraStatusEntries
        .filter((entry) => /^\d+$/.test(String(entry.region ?? "").trim()) && CAMERA_ID_PATTERN.test(String(entry.cameraId ?? "").trim()))
        .map((entry) => [entry.cameraKey, entry])
    );

    const snapshotEntries = parseArrayOrFallback<NodeSnapshotEntry>(this.safeLoad(NODE_SNAPSHOT_FILE), []);
    this.nodeSnapshot = new Map(
      snapshotEntries
        .filter((entry) => isStorableTelemetryEvent(entry.event))
        .map((entry) => [entry.node, entry])
    );

    const handheldEntries = parseArrayOrFallback<HandheldTerminal>(this.safeLoad(HANDHELD_FILE), []);
    this.handhelds = new Map(
      handheldEntries
        .filter((entry) => typeof entry.addr === "string" && entry.addr.length > 0)
        .map((entry) => [entry.addr, { ...entry, online: false }])  // force offline on reload
    );

    const topologyRaw = this.safeLoad(TOPOLOGY_FILE);
    if (topologyRaw && typeof topologyRaw === "object" && (topologyRaw as Record<string, unknown>).type === "snapshot") {
      const raw = topologyRaw as Record<string, unknown>;
      //20260618新增：从磁盘恢复拓扑版本号，兼容无version字段的旧缓存
      if (typeof raw.version === "number" && Number.isFinite(raw.version)) {
        this.topologyVersion = Math.max(1, Math.floor(raw.version));
      } else {
        this.topologyVersion = 1;
      }
      this.topologySnapshot = topologyRaw as TopologySnapshot;
    }

    if (telemetryRaw.length !== this.telemetry.length || snapshotEntries.length !== this.nodeSnapshot.size || cameraStatusEntries.length !== this.cameraStatus.size) {
      //20260409新增：启动时自动清理历史中的根节点自环脏数据并回写缓存
      this.dirty.telemetry = true;
      this.dirty.nodeSnapshot = true;
      this.dirty.cameraStatus = true;
      this.flushNow();
    }
  }

  private markDirty(...keys: DirtyFlag[]): void {
    for (const key of keys) {
      this.dirty[key] = true;
    }

    if (this.flushTimer) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, 800);
  }

  private flushNow(): void {
    if (this.dirty.telemetry) {
      this.safeSave(TELEMETRY_FILE, this.telemetry);
      this.dirty.telemetry = false;
    }

    if (this.dirty.commandLogs) {
      this.safeSave(COMMAND_LOG_FILE, this.commandLogs);
      this.dirty.commandLogs = false;
    }

    if (this.dirty.commandPending) {
      this.safeSave(COMMAND_PENDING_FILE, this.commandPending);
      this.dirty.commandPending = false;
    }

    if (this.dirty.nodeSnapshot) {
      this.safeSave(NODE_SNAPSHOT_FILE, Array.from(this.nodeSnapshot.values()));
      this.dirty.nodeSnapshot = false;
    }

    if (this.dirty.cameraStatus) {
      this.safeSave(CAMERA_STATUS_FILE, Array.from(this.cameraStatus.values()));
      this.dirty.cameraStatus = false;
    }

    if (this.dirty.topology) {
      if (this.topologySnapshot) {
        this.safeSave(TOPOLOGY_FILE, { ...this.topologySnapshot, version: this.topologyVersion });
      } else {
        this.safeSave(TOPOLOGY_FILE, null);
      }
      this.dirty.topology = false;
    }

    if (this.dirty.handhelds) {
      this.safeSave(HANDHELD_FILE, Array.from(this.handhelds.values()));
      this.dirty.handhelds = false;
    }
  }

  private pruneForMaxRecords(): void {
    if (this.telemetry.length > config.cacheMaxRecords) {
      this.telemetry = this.telemetry.slice(-config.cacheMaxRecords);
      this.dirty.telemetry = true;
    }

    if (this.commandLogs.length > config.cacheMaxRecords) {
      this.commandLogs = this.commandLogs.slice(-config.cacheMaxRecords);
      this.dirty.commandLogs = true;
    }

    if (this.commandPending.length > config.cacheMaxRecords) {
      this.commandPending = this.commandPending.slice(-config.cacheMaxRecords);
      this.dirty.commandPending = true;
    }

    if (this.cameraStatus.size > config.cacheMaxRecords) {
      const dropCount = this.cameraStatus.size - config.cacheMaxRecords;
      const staleKeys = Array.from(this.cameraStatus.values())
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, dropCount)
        .map((item) => item.cameraKey);

      staleKeys.forEach((key) => {
        this.cameraStatus.delete(key);
      });
      this.dirty.cameraStatus = true;
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    const telemetryCutoff = now - config.cacheRetentionDays * 24 * 60 * 60 * 1000;
    const commandCutoff = telemetryCutoff;
    const pendingCutoff = now - config.cachePendingRetentionHours * 60 * 60 * 1000;
    const snapshotCutoff = now - config.cacheSnapshotRetentionHours * 60 * 60 * 1000;

    const telemetryBefore = this.telemetry.length;
    this.telemetry = this.telemetry.filter((item) => item.recvTs >= telemetryCutoff);
    if (telemetryBefore !== this.telemetry.length) {
      this.dirty.telemetry = true;
    }

    const logsBefore = this.commandLogs.length;
    this.commandLogs = this.commandLogs.filter((item) => item.updatedAt >= commandCutoff);
    if (logsBefore !== this.commandLogs.length) {
      this.dirty.commandLogs = true;
    }

    const pendingBefore = this.commandPending.length;
    this.commandPending = this.commandPending.filter((item) => item.updatedAt >= pendingCutoff);
    if (pendingBefore !== this.commandPending.length) {
      this.dirty.commandPending = true;
    }

    let snapshotChanged = false;
    for (const [node, entry] of this.nodeSnapshot.entries()) {
      if (entry.updatedAt < snapshotCutoff) {
        this.nodeSnapshot.delete(node);
        snapshotChanged = true;
      }
    }
    if (snapshotChanged) {
      this.dirty.nodeSnapshot = true;
    }

    let cameraStatusChanged = false;
    for (const [cameraKey, entry] of this.cameraStatus.entries()) {
      if (entry.updatedAt < snapshotCutoff) {
        this.cameraStatus.delete(cameraKey);
        cameraStatusChanged = true;
      }
    }
    if (cameraStatusChanged) {
      this.dirty.cameraStatus = true;
    }

    this.pruneForMaxRecords();
  }
}
