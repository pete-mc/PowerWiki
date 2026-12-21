// Test fixture: PNGs carrying draw.io XML the way draw.io stores it.

import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A 1x1 PNG carrying `text` the way draw.io stores it. */
export function pngWith(type: "tEXt" | "zTXt", text: string): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  const keyword = Buffer.from("mxfile\0", "latin1");
  const data =
    type === "tEXt"
      ? Buffer.concat([keyword, Buffer.from(text, "latin1")])
      : Buffer.concat([keyword, Buffer.from([0]), deflateSync(Buffer.from(text, "utf8"))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk(type, data),
    chunk("IDAT", deflateSync(Buffer.from([0, 255, 255, 255]))),
    chunk("IEND", Buffer.alloc(0))
  ]);
}
