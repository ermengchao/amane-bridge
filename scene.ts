import { createHash } from "node:crypto";

export function numberOf(input: string) {
  const m = /^([a-z]{2,5})[- _.]?(\d{3,5})$/i.exec(input.trim());
  return m ? m[1].toUpperCase() + "-" + m[2] : null;
}
function id(key: string) {
  const bytes = createHash("sha256")
    .update("amane-bridge:v1:" + key)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes
    .toString("hex")
    .replace(/(.{8})(.{4})(.{4})(.{4})(.+)/, "$1-$2-$3-$4-$5");
}
type Entry = {
  number: string;
  studio?: string;
  release: string;
  runtime?: number;
  plot?: string;
  title?: string;
};
export function convert(row: Entry) {
  const code = numberOf(row.number);
  if (!code || !/^\d{4}-\d\d-\d\d$/.test(row.release) || !row.studio?.trim())
    throw Error("Incomplete record");
  const date = new Date(row.release + "T00:00:00Z").toISOString();
  if (!date.startsWith(row.release)) throw Error("Invalid date");
  const studio = {
    title: row.studio,
    foreignIds: { stashId: id("studio:" + row.studio) },
    images: [],
    aliases: [],
  };
  return {
    title: code,
    code,
    itemType: "scene",
    foreignIds: { stashId: id("scene:" + code) },
    studio,
    releaseDateUtc: date,
    releaseDate: row.release,
    year: Number(date.slice(0, 4)),
    duration: row.runtime ?? 0,
    overview: row.plot || row.title || code,
    images: [],
    credits: [],
    genres: [],
    tags: [],
    alternativeTitles: [],
  };
}
