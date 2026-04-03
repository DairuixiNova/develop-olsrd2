import type { FrameParseResult, RootUdpFrame } from "../types.js";

export function formatAddr(addr: [number, number]): string {
  return `${addr[0]}.${addr[1]}`;
}

export function parseRootUdpFrame(packet: Buffer): FrameParseResult {
  if (packet.length < 9) {
    return { ok: false, reason: `packet too short: ${packet.length}` };
  }

  const functionCode = packet[0];
  const rootAddr: [number, number] = [packet[1], packet[2]];
  const nodeAddr: [number, number] = [packet[3], packet[4]];
  const declaredPayloadLen = packet.readUInt16LE(5);
  const expectedPacketLength = 9 + declaredPayloadLen;

  if (packet.length < expectedPacketLength) {
    return {
      ok: false,
      reason: `truncated packet: got=${packet.length}, expected=${expectedPacketLength}`
    };
  }

  const payloadStart = 7;
  const payloadEnd = payloadStart + declaredPayloadLen;
  const payload = packet.subarray(payloadStart, payloadEnd);
  //20260403新增：先校验尾字节可读，再比较0x0a 0x0d，避免payloadEnd+1越界读取
  const hasTail = payloadEnd + 1 < packet.length;
  const tailValid = hasTail && packet[payloadEnd] === 0x0a && packet[payloadEnd + 1] === 0x0d;

  const frame: RootUdpFrame = {
    functionCode,
    rootAddr,
    nodeAddr,
    declaredPayloadLen,
    payload,
    tailValid,
    packetLength: packet.length
  };

  return { ok: true, frame };
}
