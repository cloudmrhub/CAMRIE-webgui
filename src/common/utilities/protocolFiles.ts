import type { SequenceGeometryJson } from "./sequenceGeometry";

/** Saved protocols are uploaded as Data files with this suffix (filename = `<name>` + suffix). */
export const PROTOCOL_FILE_SUFFIX = ".camrieprotocol.json";

export type ProtocolSeqEdits = {
  TR?: number | null;
  TE?: number | null;
  FA?: number | number[] | null;
};

export type ProtocolFileSequence = {
  fileId: string | number;
  filename: string;
  location: { bucket: string; key: string } | null;
  alias: string;
  /** Only values changed from the database `options`. */
  seq_edits: ProtocolSeqEdits;
  geometry?: SequenceGeometryJson;
};

export type ProtocolFileJson = {
  kind: "camrie-protocol";
  version: 1;
  name: string;
  sequences: ProtocolFileSequence[];
};

export function isProtocolFileName(fileName: string | undefined): boolean {
  return !!fileName && fileName.toLowerCase().endsWith(PROTOCOL_FILE_SUFFIX);
}

export function protocolNameFromFileName(fileName: string): string {
  return isProtocolFileName(fileName)
    ? fileName.slice(0, -PROTOCOL_FILE_SUFFIX.length)
    : fileName;
}

export function protocolFileName(name: string): string {
  return `${name}${PROTOCOL_FILE_SUFFIX}`;
}

export function protocolJsonToFile(protocol: ProtocolFileJson): File {
  return new File([JSON.stringify(protocol, null, 2)], protocolFileName(protocol.name), {
    type: "application/json",
  });
}

/** Download and validate a protocol file from its presigned Data `link`. */
export async function fetchProtocolFile(link: string): Promise<ProtocolFileJson> {
  const res = await fetch(link, { cache: "no-store", credentials: "omit" });
  if (!res.ok) throw new Error(`Could not download protocol (HTTP ${res.status}).`);
  const parsed = JSON.parse(await res.text());
  if (parsed?.kind !== "camrie-protocol" || !Array.isArray(parsed.sequences)) {
    throw new Error("This file is not a CAMRIE protocol.");
  }
  return parsed as ProtocolFileJson;
}
