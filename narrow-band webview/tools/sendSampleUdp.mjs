import dgram from "node:dgram";

const mode = (process.argv[2] ?? "json").toLowerCase();
const host = process.env.UDP_HOST ?? "127.0.0.1";
const port = Number(process.env.UDP_PORT ?? 5000);

function buildRootFrame({
  functionCode = 0,
  rootAddr = [0x01, 0x30],
  nodeAddr = [0x31, 0x02],
  payload
}) {
  const header = Buffer.alloc(7);
  header[0] = functionCode;
  header[1] = rootAddr[0];
  header[2] = rootAddr[1];
  header[3] = nodeAddr[0];
  header[4] = nodeAddr[1];
  header.writeUInt16LE(payload.length, 5);
  return Buffer.concat([header, payload, Buffer.from([0x0a, 0x0d])]);
}

function buildPayload(currentMode) {
  if (currentMode === "legacy") {
    const sid = Buffer.from([0x30]);
    const text = Buffer.from("temp:25,humi:60%RH", "utf8");
    return Buffer.concat([sid, text]);
  }

  if (currentMode === "invalid") {
    return Buffer.from([0xff, 0x00, 0x01, 0x02, 0x03]);
  }

  const jsonObj = {
    ts: Math.floor(Date.now() / 1000),
    fc: 0,
    node_addr: "49.2",
    sid: 48,
    metrics: { temp: 25, humi: 60 }
  };
  return Buffer.from(JSON.stringify(jsonObj), "utf8");
}

const payload = buildPayload(mode);
const packet = mode === "json" ? payload : buildRootFrame({ payload });

const client = dgram.createSocket("udp4");
client.send(packet, port, host, (error) => {
  if (error) {
    console.error("send failed:", error.message);
    process.exitCode = 1;
  } else {
    console.log(`sent mode=${mode} host=${host} port=${port} bytes=${packet.length}`);
    console.log(`hex=${packet.toString("hex")}`);
  }
  client.close();
});
