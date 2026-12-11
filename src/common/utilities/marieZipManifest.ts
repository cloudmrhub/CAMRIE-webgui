import { AuthenticatedHttpClient, getEndpoints } from "cloudmr-ux/core";

/**
 * CAMRIE MARIE input zips are expanded on the cloud (same pattern as MROptimum Results):
 * POST `/unzip` with the uploaded file's `location` JSON payload.
 *
 * The backend should open the zip on S3 (or equivalent), read `info.json`, and respond with:
 * - `data`: array of entries Niivue can load (`name`, `link`, optional `filename`, `id`, `type`)
 * - `info`: optional wrapper around parsed `info.json`; alternatively the API may return the manifest root (`headers` + `data`) like MARIE’s file.
 * - `previewImageLink` (optional): HTTPS URL for an image extracted from the zip (e.g. first `other/*.jpg`)
 *
 * If your API nests metadata differently, adapt the server response or extend `resolveMarieInfoDocument` below.
 */
export type MarieZipVolumeEntry = {
  filename?: string;
  name: string;
  /** Present after `/unzip` hydrates paths to signed GET URLs. */
  link?: string;
  id?: number | string;
  type?: string;
  dim?: number | null;
  description?: string;
};

export type MarieZipUnzipApiBody = {
  data?: MarieZipVolumeEntry[];
  info?: Record<string, unknown>;
  previewImageLink?: string;
  /** Some deployments return a structured failure in the body instead of HTTP errors. */
  success?: boolean;
  message?: string;
  error?: string;
};

export type MarieSetupModelFields = {
  objectName: string;
  b0: string;
  nucleus: string;
  frequency: string;
  resolution: string;
  numOfTissues: string;
  coil: string;
  receiveChannels: number;
  transmitChannels: number;
  emSimulator: string;
};

const MARIE_ZIP_NUCLEUS_LABEL = "1H";

function unwrapAxiosResponseBodyError(e: unknown): Error {
  if (typeof e === "object" && e !== null && "response" in e) {
    const data = (e as { response?: { data?: unknown } }).response?.data;
    if (data && typeof data === "object") {
      const o = data as Record<string, unknown>;
      const err = o.error;
      const msg = o.message;
      const piece =
        typeof err === "string"
          ? err
          : typeof msg === "string"
            ? msg
            : undefined;
      if (piece) {
        return new Error(piece);
      }
    }
  }
  return e instanceof Error ? e : new Error(String(e));
}

function resolveMarieInfoDocument(body: MarieZipUnzipApiBody): Record<string, unknown> | undefined {
  if (body.info && typeof body.info === "object") return body.info as Record<string, unknown>;
  const raw = body as Record<string, unknown>;
  if (raw.headers && typeof raw.headers === "object") return raw;
  return undefined;
}

/**
 * MARIE `info.json` nests scan inputs under `headers.Inputs` (capital I). Fall back to `inputs` / top-level.
 */
export function getMarieInputsSection(info: Record<string, unknown>): Record<string, unknown> {
  const headers = info.headers as Record<string, unknown> | undefined;
  const fromHeaders = headers?.Inputs ?? headers?.inputs;
  if (fromHeaders && typeof fromHeaders === "object" && !Array.isArray(fromHeaders)) {
    return fromHeaders as Record<string, unknown>;
  }
  const direct = info.Inputs ?? info.inputs;
  if (direct && typeof direct === "object" && !Array.isArray(direct)) {
    return direct as Record<string, unknown>;
  }
  return info;
}

function formatB0FromInputs(inputs: Record<string, unknown>): string {
  const raw = inputs.b0 ?? inputs.B0;
  if (raw === undefined || raw === null) return "-";
  const n = Number(raw);
  if (Number.isFinite(n)) return `${n} T`;
  const s = String(raw).trim();
  if (/t$/i.test(s)) return /\sT$/i.test(s) ? s : s.replace(/t$/i, " T");
  return s;
}

/** `freq` is treated as Hz when magnitude is large (e.g. 127e6); otherwise assumed already MHz. */
function freqToMhzTwoDecimals(freq: unknown): string {
  if (freq === undefined || freq === null) return "-";
  const n = Number(freq);
  if (!Number.isFinite(n)) return String(freq);
  const mhz = Math.abs(n) >= 1e4 ? n / 1e6 : n;
  return mhz.toFixed(2);
}

/** Single spacing in m (<1) → mm; otherwise treat as mm. */
function spacingMetersToMm(spacing: number): number {
  return spacing > 0 && spacing < 1 ? spacing * 1000 : spacing;
}

/** Scalar or `[dx,dy,dz]` in meters (MARIE) → isotropic mm label. */
function resolutionToMmIsotropicLabel(resolution: unknown): string {
  if (resolution === undefined || resolution === null) return "-";
  if (Array.isArray(resolution)) {
    const mmVals = resolution.map((v) => spacingMetersToMm(Number(v))).filter((v) => Number.isFinite(v));
    if (mmVals.length === 0) return "-";
    const avg = mmVals.reduce((a, b) => a + b, 0) / mmVals.length;
    const spread = Math.max(...mmVals) - Math.min(...mmVals);
    const rounded =
      spread > 1e-6 * Math.max(...mmVals.map(Math.abs))
        ? Number(avg.toFixed(4))
        : Number.isInteger(avg)
          ? avg
          : Number(avg.toFixed(4));
    return `${rounded} mm isotropic`;
  }
  const n = Number(resolution);
  if (!Number.isFinite(n)) return String(resolution);
  const mm = spacingMetersToMm(n);
  const rounded = Number.isInteger(mm) ? mm : Number(mm.toFixed(4));
  return `${rounded} mm isotropic`;
}

function intField(info: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    const v = info[k];
    if (v === undefined || v === null) continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function stringField(info: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = info[k];
    if (v === undefined || v === null) continue;
    return String(v);
  }
  return "-";
}

function optionalStringField(info: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = info[k];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s !== "") return s;
  }
  return "";
}

/**
 * Fixed Model Details coil labels for the three built-in head EM zips (legacy `CAMRIE_PRESET_MODELS`).
 * All other models use the `coil` / `Coil` value from `info.json` (or "-" when absent).
 */
const MARIE_HEAD_SURFACE_COIL_LABEL = "16-Ch 3T Head Surface Coil";
const MARIE_HEAD_BIRDCAGE_COIL_LABEL = "3T Head Birdcage Coil";
const MARIE_HEAD_TRIANGULAR_COIL_LABEL = "8-Ch 7T Head Triangular Coil";

function resolveMarieKnownHeadEmCoilLabel(
  displayFileName: string,
  rawCoil: string,
): string | undefined {
  const haystack = `${displayFileName} ${rawCoil}`.toLowerCase();

  if (
    /head.?triangular|7t-head-triangular|7t_head_triangular|8-ch.*7t.*head.*triangular/.test(
      haystack,
    )
  ) {
    return MARIE_HEAD_TRIANGULAR_COIL_LABEL;
  }

  // Patient/anatomy zips (e.g. Duke Brain Birdcage) are not the 3T head EM birdcage model.
  if (/brain.*birdcage|duke_brain|ixi.*patient/.test(haystack)) {
    return undefined;
  }

  if (/head.?birdcage|3t-head-birdcage|3t_head_birdcage|3t head birdcage/.test(haystack)) {
    return MARIE_HEAD_BIRDCAGE_COIL_LABEL;
  }

  if (
    /headoverlap|head_overlap|3t-head-surface|3t_head_surface|overlapcoil|16-ch.*3t.*head.*surface/.test(
      haystack,
    )
  ) {
    return MARIE_HEAD_SURFACE_COIL_LABEL;
  }

  return undefined;
}

function resolveMarieCoilDisplayLabel(
  inputs: Record<string, unknown>,
  displayFileName: string,
): string {
  const rawCoil = optionalStringField(inputs, "coil", "Coil");
  const knownLabel = resolveMarieKnownHeadEmCoilLabel(displayFileName, rawCoil);
  if (knownLabel) {
    return knownLabel;
  }
  return stringField(inputs, "coil", "Coil");
}

export function marieInfoJsonToModelFields(
  info: Record<string, unknown>,
  displayFileName: string,
): MarieSetupModelFields {
  const baseName = displayFileName.replace(/\.zip$/i, "");
  const inputs = getMarieInputsSection(info);

  const phantom =
    inputs.phantom != null && String(inputs.phantom).trim() !== ""
      ? String(inputs.phantom)
      : undefined;

  const objectFromLegacy =
    stringField(info, "Object_Name", "object_name", "objectName") !== "-"
      ? stringField(info, "Object_Name", "object_name", "objectName")
      : undefined;

  const nucleusRaw = inputs.nucleus ?? inputs.Nucleus;
  const nucleus =
    nucleusRaw != null && String(nucleusRaw).trim() !== ""
      ? String(nucleusRaw).trim()
      : MARIE_ZIP_NUCLEUS_LABEL;

  return {
    objectName: phantom ?? objectFromLegacy ?? baseName,
    b0: formatB0FromInputs(inputs),
    nucleus,
    frequency: freqToMhzTwoDecimals(inputs.freq ?? inputs.Freq),
    resolution: resolutionToMmIsotropicLabel(inputs.resolution ?? inputs.Resolution),
    numOfTissues: stringField(
      inputs,
      "Number_of_tissues",
      "number_of_tissues",
      "Number_of_Tissues",
    ),
    coil: resolveMarieCoilDisplayLabel(inputs, displayFileName),
    receiveChannels: intField(inputs, "Number_of_Rx_channels", "number_of_rx_channels"),
    transmitChannels: intField(
      inputs,
      "number_of_Tx_channels",
      "Number_of_Tx_channels",
      "number_of_tx_channels",
    ),
    emSimulator: stringField(inputs, "EM_Simulator", "em_simulator"),
  };
}

const NII_PATTERN = /\.nii(\.gz)?$/i;

/** Niivue mesh formats — not Gmsh `.msh` (handled separately via gmshToVtk). */
const NIIVUE_MESH_PATTERN = /\.(obj|mz3|stl|vtk|ply|gii|off)(\.gz)?$/i;

/** Gmsh mesh files that need frontend conversion before Niivue can load them. */
const GMSH_PATTERN = /\.msh$/i;

function entryLabel(e: MarieZipVolumeEntry, fallback: string): string {
  const path = e.filename || "";
  return (e.name && String(e.name).trim()) || path.split("/").pop() || fallback;
}

function entryPathForExt(e: MarieZipVolumeEntry): string {
  const path = e.filename || "";
  if (path) return path;
  const url = e.link || "";
  return url.split(/[?#]/)[0];
}

function tissueMapKind(raw: string): "rho" | "t1" | "t2" | null {
  const stem = raw
    .trim()
    .toLowerCase()
    .replace(/\\/g, "/")
    .split("/")
    .pop()!
    .replace(/\.nii(\.gz)?$/i, "")
    .replace(/[^a-z0-9]+/g, "");
  if (!stem || stem === "t2star" || stem === "t2s") return null;
  if (stem === "rho" || stem === "rhoh" || stem === "protondensity") return "rho";
  if (stem === "t1") return "t1";
  if (stem === "t2") return "t2";
  return null;
}

/** True when info.json entries or volume names include rho, T1, and T2. */
export function marieZipResolvesTissueMaps(
  info: Record<string, unknown> | null | undefined,
  volumeNames: string[] = [],
): boolean {
  const found = new Set<"rho" | "t1" | "t2">();
  const consider = (value: unknown) => {
    if (typeof value !== "string") return;
    const kind = tissueMapKind(value);
    if (kind) found.add(kind);
  };
  for (const name of volumeNames) consider(name);
  const data = info?.data;
  if (Array.isArray(data)) {
    for (const entry of data) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      consider(row.name);
      consider(row.description);
      consider(row.filename);
    }
  }
  return found.has("rho") && found.has("t1") && found.has("t2");
}

/** Niivue loads only remote NIfTI URLs; skip meshes, JSON, folders, and preview images. */
export function marieVolumeEntriesToMap(entries: MarieZipVolumeEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of entries) {
    const url = e.link;
    if (!url || typeof url !== "string") continue;

    const path = entryPathForExt(e);
    if (!NII_PATTERN.test(path)) continue;

    out[entryLabel(e, "volume")] = url;
  }
  return out;
}

/** Coil / wire / shield meshes Niivue can display (converted `.obj` etc., not `.msh`). */
export function marieMeshEntriesToMap(entries: MarieZipVolumeEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of entries) {
    const url = e.link;
    if (!url || typeof url !== "string") continue;

    const path = entryPathForExt(e);
    if (!NIIVUE_MESH_PATTERN.test(path)) continue;

    out[entryLabel(e, "mesh")] = url;
  }
  return out;
}

/**
 * Gmsh `.msh` entries from the unzip response.
 * These are not directly loadable by Niivue — use `convertGmshEntries` from
 * `gmshToVtk.ts` to convert them to VTK blob URLs first.
 */
export function marieGmshEntriesToMap(entries: MarieZipVolumeEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of entries) {
    const url = e.link;
    if (!url || typeof url !== "string") continue;

    const path = entryPathForExt(e);
    if (!GMSH_PATTERN.test(path)) continue;

    out[entryLabel(e, "mesh")] = url;
  }
  return out;
}

/** Prefer a coil mesh over ports / extras when auto-selecting. */
export function preferredMarieMeshUrl(meshes: Record<string, string>): string {
  const entries = Object.entries(meshes);
  if (entries.length === 0) return "";
  const coil = entries.find(([name]) => /coil/i.test(name) && !/port/i.test(name));
  return (coil ?? entries[0])[1];
}

function inferPreviewImageLink(entries: MarieZipVolumeEntry[]): string | undefined {
  const preview =
    entries.find(
      (e) =>
        e.link &&
        (/other\//i.test(e.filename || "") || /geometry/i.test(e.filename || "")) &&
        /\.(jpe?g|png|webp)$/i.test(e.filename || ""),
    ) ||
    entries.find((e) => e.description === "model_preview" || e.name === "Geometry preview");
  return preview?.link;
}

/** `task.options.marie_inputs` in CAMRIE backend JSON (see `public/examplePayload.json`). */
export type MarieBackendInputs = {
  b0: number;
  nucleus: string;
  freq: number;
  basis_vie: string;
  basis_sie: string;
  basis_wie: string;
  phantom: string;
  Number_of_tissues: number;
  resolution: [number, number, number];
  coil: string;
  wire: string;
  shield: string;
  basis_support: string;
  basis_file: string;
  Number_of_Rx_channels: number;
  Number_of_Tx_channels: number;
  co_simulation: string;
  EM_Simulator: string;
};

function marieStringField(inputs: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = inputs[k];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s !== "") return s;
  }
  return "";
}

function marieNumberField(inputs: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    const v = inputs[k];
    if (v === undefined || v === null) continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function marieB0Tesla(inputs: Record<string, unknown>): number {
  const raw = inputs.b0 ?? inputs.B0;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const m = raw.match(/[\d.]+/);
    if (m) return Number(m[0]);
  }
  return 3;
}

function marieFreqHz(inputs: Record<string, unknown>): number {
  const raw = inputs.freq ?? inputs.Freq;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n) >= 1e4 ? n : n * 1e6;
}

function marieResolutionMeters(inputs: Record<string, unknown>): [number, number, number] {
  const raw = inputs.resolution ?? inputs.Resolution;
  if (Array.isArray(raw) && raw.length >= 3) {
    return [Number(raw[0]), Number(raw[1]), Number(raw[2])];
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return [raw, raw, raw];
  }
  return [0.002, 0.002, 0.002];
}

/** Build `marie_inputs` for the backend from parsed MARIE `info.json`. */
export function buildMarieInputsFromInfo(info: Record<string, unknown>): MarieBackendInputs {
  const inputs = getMarieInputsSection(info);
  return {
    b0: marieB0Tesla(inputs),
    nucleus: marieStringField(inputs, "nucleus", "Nucleus") || "1H",
    freq: marieFreqHz(inputs),
    basis_vie: marieStringField(inputs, "basis_vie", "Basis_VIE") || "PWC",
    basis_sie: marieStringField(inputs, "basis_sie", "Basis_SIE") || "RWG",
    basis_wie: marieStringField(inputs, "basis_wie", "Basis_WIE") || "Triangle",
    phantom: marieStringField(inputs, "phantom", "Phantom") || marieStringField(info, "Object_Name", "object_name"),
    Number_of_tissues: marieNumberField(
      inputs,
      "Number_of_tissues",
      "number_of_tissues",
      "Number_of_Tissues",
    ),
    resolution: marieResolutionMeters(inputs),
    coil: marieStringField(inputs, "coil", "Coil"),
    wire: marieStringField(inputs, "wire", "Wire"),
    shield: marieStringField(inputs, "shield", "Shield"),
    basis_support: marieStringField(inputs, "basis_support", "Basis_support"),
    basis_file: marieStringField(inputs, "basis_file", "Basis_file"),
    Number_of_Rx_channels: marieNumberField(
      inputs,
      "Number_of_Rx_channels",
      "number_of_rx_channels",
    ),
    Number_of_Tx_channels: marieNumberField(
      inputs,
      "number_of_Tx_channels",
      "Number_of_Tx_channels",
      "number_of_tx_channels",
    ),
    co_simulation: marieStringField(inputs, "co_simulation", "Co_simulation") || "YES",
    EM_Simulator: marieStringField(inputs, "EM_Simulator", "em_simulator"),
  };
}

export type MarieZipManifestResult = {
  volumes: Record<string, string>;
  /** Niivue-loadable meshes from the zip (obj/mz3/stl/…). Empty when none. */
  meshes: Record<string, string>;
  /**
   * Gmsh `.msh` entries that need frontend conversion before Niivue can load them.
   * Pass this map to `convertGmshEntries` from `gmshToVtk.ts`; the returned VTK
   * blob URLs can then be merged into `meshMapFromZip` for the viewer.
   */
  gmshEntries: Record<string, string>;
  card: MarieSetupModelFields;
  previewImageLink?: string;
  /** Parsed MARIE `info.json` root (for backend `marie_inputs`). */
  info?: Record<string, unknown>;
};

/**
 * Calls the shared CloudMR `/unzip` endpoint with the storage descriptor for an uploaded zip.
 */
export async function fetchMarieZipManifest(
  locationPayload: unknown,
  displayFileName: string,
): Promise<MarieZipManifestResult> {
  const endpoints = getEndpoints();
  let res;
  try {
    res = await AuthenticatedHttpClient.post(endpoints.UNZIP, locationPayload, {
      timeout: 120_000,
    });
  } catch (e) {
    throw unwrapAxiosResponseBodyError(e);
  }

  const body = res.data as MarieZipUnzipApiBody;
  if (body && typeof body === "object" && body.success === false) {
    const detail =
      typeof body.error === "string"
        ? body.error
        : typeof body.message === "string"
          ? body.message
          : JSON.stringify(body.error ?? body.message ?? body);
    throw new Error(detail);
  }

  const entries = Array.isArray(body.data) ? body.data : [];
  const volumes = marieVolumeEntriesToMap(entries);
  const meshes = marieMeshEntriesToMap(entries);
  const gmshEntries = marieGmshEntriesToMap(entries);

  const info = resolveMarieInfoDocument(body);
  const card = info
    ? marieInfoJsonToModelFields(info, displayFileName)
    : {
        objectName: displayFileName.replace(/\.zip$/i, ""),
        b0: "-",
        nucleus: MARIE_ZIP_NUCLEUS_LABEL,
        frequency: "-",
        resolution: "-",
        numOfTissues: "-",
        coil: "-",
        receiveChannels: 0,
        transmitChannels: 0,
        emSimulator: "-",
      };

  return {
    volumes,
    meshes,
    gmshEntries,
    card,
    previewImageLink: body.previewImageLink ?? inferPreviewImageLink(entries),
    info,
  };
}
