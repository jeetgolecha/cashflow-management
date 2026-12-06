/**
 * Looks inside an .xlsx (a zip archive) WITHOUT unpacking it, to refuse files that are not workbooks or that would expand
 * to an unreasonable size (a "zip bomb": a few kilobytes that inflate to gigabytes and exhaust memory). Reads only the
 * zip's central directory at the end of the file.
 */
import fs from "node:fs";

/** Largest uncompressed size we accept for the whole workbook and for any one part. A real 600,000-row report is well under this. */
export const MAX_TOTAL_BYTES = 1_200_000_000, MAX_PART_BYTES = 800_000_000, MAX_PARTS = 500;

export type ZipVerdict = { ok: true; total: number } | { ok: false; why: "not-zip" | "not-xlsx" | "too-big" | "unreadable" };

export function inspectXlsx(file: string): ZipVerdict {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (size < 22) return { ok: false, why: "not-zip" };
    const tailLen = Math.min(size, 65557), tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let e = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) return { ok: false, why: "not-zip" };
    const entries = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    if (entries === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return { ok: false, why: "too-big" };   // zip64: far beyond a normal report
    if (entries > MAX_PARTS || cdOff + cdSize > size) return { ok: false, why: entries > MAX_PARTS ? "too-big" : "unreadable" };
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOff);
    let p = 0, total = 0, sawWorkbook = false;
    for (let n = 0; n < entries; n++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) return { ok: false, why: "unreadable" };
      const usize = cd.readUInt32LE(p + 24), nameLen = cd.readUInt16LE(p + 28), extra = cd.readUInt16LE(p + 30), cmt = cd.readUInt16LE(p + 32);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
      if (name === "xl/workbook.xml") sawWorkbook = true;
      if (usize === 0xffffffff || usize > MAX_PART_BYTES) return { ok: false, why: "too-big" };
      total += usize;
      if (total > MAX_TOTAL_BYTES) return { ok: false, why: "too-big" };
      p += 46 + nameLen + extra + cmt;
    }
    return sawWorkbook ? { ok: true, total } : { ok: false, why: "not-xlsx" };
  } catch {
    return { ok: false, why: "unreadable" };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
