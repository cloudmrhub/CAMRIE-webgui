import React, { Fragment, useCallback, useEffect, useMemo, useState, useRef } from "react";
import "./Setup.scss";
import { CmrCollapse, CmrPanel, CmrConfirmation, CmrCheckbox } from "cloudmr-ux";
import NiiVue, { nv } from "../../common/components/Niivue";
import {
  removeFovBoundingBoxMesh,
  volumeWorldAabbMm,
  volumePhysicalExtentMm,
  volumeVoxelFrameMm,
  getSliceCenterMmForGeometryExport,
  getVolumeIsocenterMmForExport,
  getVolumeOriginMmForExport,
  resetFovSliceTranslation,
  type FovPlaneOrientation,
  type NiivueFrac2mmHost,
} from "../../common/utilities/fovBoundingBoxMesh";
import {
  buildCamrieBackendPayload,
  parseTimingMs,
  parseUploadedFileLocation,
} from "../../common/utilities/camrieBackendPayload";
import {
  fetchProtocolFile,
  isProtocolFileName,
  protocolFileName,
  protocolJsonToFile,
  protocolNameFromFileName,
  type ProtocolFileJson,
} from "../../common/utilities/protocolFiles";
import {
  resolveBackendWorldFrame,
  sliceCenterNiivueMmToLpsMm,
} from "../../common/utilities/bodyModelIsocenter";
import {
  buildSequenceGeometryJson,
  areEncodingDirectionsOnSameAnatomicalAxis,
  clampEncodingDirectionToOrientation,
  clampSpinFactor,
  DEFAULT_SEQUENCE_GEOMETRY_FORM,
  ENCODING_DIRECTION_OPTIONS,
  formStateToCaptureInput,
  resolveOrthogonalEncodingDirections,
  sequenceGeometryJsonToFormState,
  type EncodingDirectionId,
  type SequenceGeometryFormState,
  type SequenceGeometryJson,
} from "../../common/utilities/sequenceGeometry";
import {
  deleteUploadedData,
  getUploadedData,
  renameUploadedData,
  uploadData,
} from "cloudmr-ux/core/features/data/dataActionCreation";
import { useAppDispatch, useAppSelector } from "../../features/hooks";
import {
  getFiles,
  setupGetters,
  setupSetters,
} from "../../features/setup/setupSlice";
import { CMRSelectUpload } from "cloudmr-ux";
import { CmrLabel } from "cloudmr-ux";
import { Col, Row } from "antd";
import moment from "moment";
import {
  Divider,
  Tooltip,
  Typography,
  Button,
  Box,
  Card,
  CardContent,
  CardHeader,
  CardActions,
  Grid,
  Alert,
  CircularProgress,
  TextField,
  FormControl,
  InputLabel,
  Select as MuiSelect,
  MenuItem,
  FormHelperText,
  Snackbar,
  Slider,
  InputAdornment,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  IconButton,
} from "@mui/material";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";
import { CmrButton } from "cloudmr-ux";
import { AuthenticatedHttpClient, getEndpoints } from "cloudmr-ux/core";
import { UploadedFile } from "cloudmr-ux/core/features/data/dataSlice";
import { formatBytes } from "cloudmr-ux/core/common/utilities/SystemUtilities";
import { jobActions } from "cloudmr-ux/core/features/jobs/jobsSlice";
import EditIcon from "@mui/icons-material/Edit";
import GetAppIcon from "@mui/icons-material/GetApp";
import DeleteIcon from "@mui/icons-material/Delete";
import ClearIcon from "@mui/icons-material/Clear";
import SaveIcon from "@mui/icons-material/Save";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import { store } from "../../features/store";
import { submitJobs } from "cloudmr-ux/core/features/setup/setupActionCreation";
import { downloadStringAsFile } from "cloudmr-ux/core/common/utilities/DownloadFromText";
import { uploadHandlerFactory } from "cloudmr-ux/core/common/utilities/SystemUtilities";
import Select from "react-select";
import { fetchMarieZipManifest } from "../../common/utilities/marieZipManifest";
import { convertGmshEntries } from "../../common/utilities/gmshToVtk";
import { preprocessMarieModelZip } from "../../common/utilities/preprocessMarieModelZip";
import { niivueSafeVolumeName } from "../../common/utilities/niivueVolumeUrl";
import { SetupPreview } from "./SetupPreviewer";
import { CLOUDMR_SERVER } from "../../env";

const APP_NAME = "CAMRIE";

function normalizeUnitsPayload(payload: any, mode?: string): any[] {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.computingUnits)) return payload.computingUnits;
  if (Array.isArray(payload.items)) return payload.items;
  if (Array.isArray(payload.data)) return payload.data;
  if (mode && Array.isArray(payload[mode])) return payload[mode];
  if (Array.isArray(payload.mode_1) || Array.isArray(payload.mode_2)) {
    return Array.isArray(payload[mode ?? "mode_1"]) ? payload[mode ?? "mode_1"] : [];
  }
  return [];
}

async function fetchComputingUnitsForSetup(appName: string, mode: string, token: string, apiServer = CLOUDMR_SERVER) {
  if (!token) throw new Error("Authentication token not found. Please login.");
  const params = new URLSearchParams({ app_name: appName, mode });
  const base = apiServer.replace(/\/$/, "");
  const url = `${base}/computing-unit/list?${params.toString()}`;
  const resp = await fetch(url, {
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`API error: ${resp.status} - ${text}`);
  }
  return resp.json();
}

/** MARIE `.zip` loaded via `/unzip` (volumes keyed by manifest `name`). */
interface SetupModelOption {
  id: string;
  name: string;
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
  image: string;
  volumeMapFromZip?: Record<string, string>;
  meshMapFromZip?: Record<string, string>;
}

/** Pulse sequence row from an uploaded `.seq` or `.mtrk` file in Data storage. */
type SetupSequence = {
  id: string;
  fileName: string;
  alias: string;
  tr: string;
  te: string;
  /** Original Data API TR/TE/FA; used to set payload `edited` (alias changes do not count). */
  sourceTr: string;
  sourceTe: string;
  fa: number[];
  sourceFa: number[];
  type: "pulseq" | "mtrk";
  uploadedFileId?: number;
};

function isSequenceFileName(fileName: string): boolean {
  const n = fileName.toLowerCase();
  return n.endsWith(".seq") || n.endsWith(".mtrk");
}

/** `options` from the Data API (`TR`/`TE` in ms, `FA` in degrees); null for mtrk until the backend fills it. */
type SequenceFileOptions = Record<string, unknown> | null | undefined;

function parseSequenceOptions(raw: unknown): SequenceFileOptions {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

function pickSequenceOption(options: SequenceFileOptions, ...keys: string[]): unknown {
  if (!options) return undefined;
  const found = Object.keys(options).find((k) => keys.includes(k.toLowerCase()));
  return found ? options[found] : undefined;
}

function sequenceParamsFromOptions(
  options: SequenceFileOptions,
): Pick<SetupSequence, "tr" | "te" | "fa"> {
  const ms = (v: unknown) => {
    if (v == null || v === "") return "-";
    if (typeof v === "number") return Number.isFinite(v) ? `${v}ms` : "-";
    return String(v);
  };
  const fa = pickSequenceOption(options, "fa", "flipangle", "flip_angle");
  const faList = (Array.isArray(fa) ? fa : fa == null || fa === "" ? [] : [fa])
    .map(Number)
    .filter(Number.isFinite);
  return {
    tr: ms(pickSequenceOption(options, "tr")),
    te: ms(pickSequenceOption(options, "te")),
    fa: faList,
  };
}

type OptionTriple = [number, number, number];

/** First value is frequency, second is phase, third is slice. */
function optionTriple(options: SequenceFileOptions, ...keys: string[]): OptionTriple | null {
  const raw = pickSequenceOption(options, ...keys);
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const nums = raw.slice(0, 3).map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return [nums[0], nums[1], nums[2]];
}

function formatOptionTriple(nums: OptionTriple | null, unit?: string): string | null {
  if (!nums) return null;
  const text = nums.join(" × ");
  return unit ? `${text} ${unit}` : text;
}

/** Display only. `options.FOV` is millimetres [frequency, phase, slice]. */
function formatSequenceFov(options: SequenceFileOptions): string | null {
  return formatOptionTriple(optionTriple(options, "fov"), "mm");
}

/** Display only. `options.matrixSize` is [frequency pixels, phase pixels, slices]. */
function formatSequenceMatrix(options: SequenceFileOptions): string | null {
  return formatOptionTriple(optionTriple(options, "matrixsize"));
}

/** Display only. `options.resolution` is [frequency mm/px, phase mm/px, slice mm]. */
function formatSequenceResolution(options: SequenceFileOptions): string | null {
  return formatOptionTriple(optionTriple(options, "resolution"), "mm");
}

/**
 * Database supplies `FOV`, `matrixSize`, and `resolution`, with FOV = matrixSize × resolution.
 * The third resolution value is the slice thickness. Gap stays 0 so the stack depth is the slice FOV.
 */
function sequenceAcquisitionFromOptions(options: SequenceFileOptions): {
  fovMm: OptionTriple;
  matrix: OptionTriple;
  resolutionMm: OptionTriple;
} | null {
  const fovMm = optionTriple(options, "fov");
  const matrixRaw = optionTriple(options, "matrixsize");
  const resolutionMm = optionTriple(options, "resolution");
  if (!fovMm || !matrixRaw || !resolutionMm) return null;
  const matrix = matrixRaw.map((n) => Math.round(n)) as OptionTriple;
  if (fovMm.some((n) => n <= 0) || resolutionMm.some((n) => n <= 0) || matrix.some((n) => n < 1)) {
    return null;
  }
  return { fovMm, matrix, resolutionMm };
}

function geometryWithAcquisition(
  form: SequenceGeometryFormState,
  options: SequenceFileOptions,
): SequenceGeometryFormState {
  const acq = sequenceAcquisitionFromOptions(options);
  if (!acq) return form;
  const [px, py, slices] = acq.matrix;
  const [resX, resY, sliceThicknessMm] = acq.resolutionMm;
  const next: SequenceGeometryFormState = {
    ...form,
    fovPixelsX: px,
    fovPixelsY: py,
    fovResXMM: resX,
    fovResYMM: resY,
    sagittalNumSlices: slices,
    sagittalSliceThicknessMm: sliceThicknessMm,
    sagittalSliceGapPct: 0,
  };
  if (
    form.fovPixelsX === next.fovPixelsX &&
    form.fovPixelsY === next.fovPixelsY &&
    form.fovResXMM === next.fovResXMM &&
    form.fovResYMM === next.fovResYMM &&
    form.sagittalNumSlices === next.sagittalNumSlices &&
    form.sagittalSliceThicknessMm === next.sagittalSliceThicknessMm &&
    form.sagittalSliceGapPct === next.sagittalSliceGapPct
  ) {
    return form;
  }
  return next;
}

function uploadedFileToSequence(
  file: UploadedFile,
  options?: SequenceFileOptions,
): SetupSequence {
  const fileName = file.fileName;
  const isMtrk = fileName.toLowerCase().endsWith(".mtrk");
  const stem = fileName.replace(/\.(seq|mtrk)$/i, "");
  const params = sequenceParamsFromOptions(options);
  return {
    id: `seq-${file.id}`,
    fileName,
    alias: stem,
    ...params,
    sourceTr: params.tr,
    sourceTe: params.te,
    sourceFa: params.fa,
    type: isMtrk ? "mtrk" : "pulseq",
    uploadedFileId: file.id,
  };
}

/** Pick proton density / rhoh as Niivue’s initial load when present in the zip manifest. */
function indexOfPreferredMarieVolume(entries: [string, string][]): number {
  const labels = ["Proton Density", "Proton_Density"];
  for (const label of labels) {
    const i = entries.findIndex(([name]) => name === label);
    if (i >= 0) return i;
  }
  const byName = entries.findIndex(([name]) => /rhoh/i.test(name.replace(/\s+/g, "_")));
  if (byName >= 0) return byName;
  const byUrl = entries.findIndex(([, url]) => /rhoh/i.test(url));
  if (byUrl >= 0) return byUrl;
  return 0;
}

/** Space between Field of View geometry sections via `margin-top` (intro sits flush above Orientation). */
const FOV_GEOMETRY_SECTION_MARGIN_TOP = "1rem";

/** Developer switch for the Phase Encoding and Frequency Encoding sections. */
const SHOW_PHASE_FREQUENCY_ENCODING = false;

/** Matches `fovBoundingBoxMesh` rotation clamps (interactive drag + backend). */
const FOV_ANGULATION_DEG_MIN = -89.5;
const FOV_ANGULATION_DEG_MAX = 89.5;

/** Z rotation about slice normal (after LR/AP world tilts). */
const FOV_Z_ANGULATION_DEG_MIN = -180;
const FOV_Z_ANGULATION_DEG_MAX = 180;

/** Slider range for slice offset (mm). Text field still accepts values outside this range. */
const FOV_OFFSET_MM_MIN = -250;
const FOV_OFFSET_MM_MAX = 250;

/** Fixed label column width (`sm+`) so X/Y/Z slider tracks share a common start edge. */
const FOV_ANGLE_LABEL_COL_WIDTH_PX = { sm: 40 };

/** Label column for Translation rows (matches Rotation - both now use single-letter labels). */
const FOV_OFFSET_LABEL_COL_WIDTH_PX = { sm: 40 };

/** Translation + rotation rows: shorter track so inputs stay compact in two-column layout. */
const FOV_ROW_SLIDER_SX = {
  flex: "1 1 88px",
  minWidth: 0,
  maxWidth: "100%",
  width: "100%",
  color: "#1578A1",
  "& .MuiSlider-thumb": { color: "#1578A1" },
  "& .MuiSlider-track": { color: "#1578A1" },
};

/** Stacked Translation/Rotation (phones & smaller laptops): classic full-width rows. */
const FOV_STACKED_SLIDER_SX = {
  flex: "1 1 120px",
  minWidth: 0,
  maxWidth: "100%",
  width: "100%",
  color: "#1578A1",
  "& .MuiSlider-thumb": { color: "#1578A1" },
  "& .MuiSlider-track": { color: "#1578A1" },
};

const FOV_OFFSET_LABEL_COL_STACKED_PX = { sm: 40 };

/** Width for rotation (°) numeric fields. */
const FOV_GEOMETRY_NUMERIC_INPUT_WIDTH_PX = 100;
/** Width for translation (mm) numeric fields - slightly wider to comfortably fit negative values. */
const FOV_GEOMETRY_TRANSLATION_INPUT_WIDTH_PX = 120;

/** Parallel Ranges row - compact fields; thickness label is wider. */
const FOV_PARALLEL_RANGES_FIELD_WIDTH_PX = 132;

/** Phone: each control on its own full-width row. Desktop widths stay on the fields themselves. */
const setupMobileFieldRowSx = {
  display: "flex",
  flexDirection: { xs: "column", sm: "row" },
  flexWrap: "wrap",
  alignItems: { xs: "stretch", sm: "flex-end" },
  gap: 1.5,
  width: "100%",
  minWidth: 0,
  maxWidth: "100%",
  "@media (max-width:599.95px)": {
    "& > .MuiFormControl-root": {
      width: "100%",
      minWidth: 0,
      maxWidth: "100%",
    },
  },
};

/** Encoding rows: keep resolution / pixel / direction widths; FoV is a short numeric field. */
const ENCODING_FOV_FIELD_WIDTH_PX = 120;
const ENCODING_TRIPLET_FIELD_WIDTH_PX = 160;
const ENCODING_DIRECTION_FIELD_WIDTH_PX = 220;
const ENCODING_DIRECTION_FIELD_MIN_WIDTH_PX = 168;

const encodingFieldRowSx = {
  ...setupMobileFieldRowSx,
  flexWrap: { xs: "wrap", lg: "nowrap" },
  gap: { xs: 1.5, lg: 1 },
};

const encodingFovFieldSx = {
  width: { xs: "100%", sm: ENCODING_FOV_FIELD_WIDTH_PX },
  minWidth: { sm: ENCODING_FOV_FIELD_WIDTH_PX },
  maxWidth: { xs: "100%", sm: ENCODING_FOV_FIELD_WIDTH_PX },
  flex: { sm: `0 0 ${ENCODING_FOV_FIELD_WIDTH_PX}px` },
};

const encodingTripletFieldSx = {
  width: { xs: "100%", sm: ENCODING_TRIPLET_FIELD_WIDTH_PX },
  minWidth: { sm: ENCODING_TRIPLET_FIELD_WIDTH_PX },
  maxWidth: { xs: "100%", sm: ENCODING_TRIPLET_FIELD_WIDTH_PX },
  flex: { sm: `0 0 ${ENCODING_TRIPLET_FIELD_WIDTH_PX}px` },
};

const encodingDirectionWrapSx = {
  display: "flex",
  alignItems: "flex-end",
  gap: 0.25,
  width: { xs: "100%", sm: "auto" },
  maxWidth: "100%",
  minWidth: { xs: 0, lg: ENCODING_DIRECTION_FIELD_MIN_WIDTH_PX },
  flex: { xs: "1 1 100%", sm: "0 0 auto", lg: "0 1 auto" },
};

const encodingDirectionControlSx = {
  minWidth: { xs: 0, sm: ENCODING_DIRECTION_FIELD_WIDTH_PX, lg: ENCODING_DIRECTION_FIELD_MIN_WIDTH_PX },
  width: { xs: "100%", sm: ENCODING_DIRECTION_FIELD_WIDTH_PX, lg: ENCODING_DIRECTION_FIELD_WIDTH_PX },
  maxWidth: { xs: "100%", lg: ENCODING_DIRECTION_FIELD_WIDTH_PX },
  flex: { xs: 1, sm: "0 0 auto", lg: "1 1 auto" },
};

const encodingDirectionSelectSx = {
  "& .MuiSelect-select": {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
};
/** Fits full “Slice thickness (mm)” label on small inputs. */
const FOV_PARALLEL_RANGES_THICKNESS_FIELD_WIDTH_PX = 178;

/** FoV (mm) = resolution (mm/pixel) × number of pixels - user may enter any two; the third is derived on blur. */
type FovTripletBlurredField = "fovMm" | "res" | "pixels";

type ParsedFovTriplet = { fovMm?: number; res?: number; px?: number };

function parseFovTripletStrings(rawFov: string, rawRes: string, rawPx: string): ParsedFovTriplet {
  const fovMm = (() => {
    const t = rawFov.trim();
    if (t === "") return undefined;
    const n = parseFloat(t);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  })();
  const res = (() => {
    const t = rawRes.trim();
    if (t === "") return undefined;
    const n = parseFloat(t);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  })();
  const px = (() => {
    const t = rawPx.trim();
    if (t === "") return undefined;
    const n = parseInt(t, 10);
    return Number.isFinite(n) && n >= 1 ? n : undefined;
  })();
  return { fovMm, res, px };
}

function resolveFovTriplet(
  t: ParsedFovTriplet,
  lastField: FovTripletBlurredField,
): { fovPixels: number; fovResMM: number } | null {
  const { fovMm, res, px } = t;
  const hasF = fovMm !== undefined;
  const hasR = res !== undefined;
  const hasP = px !== undefined;
  const count = [hasF, hasR, hasP].filter(Boolean).length;
  if (count < 2) return null;

  if (hasP && hasR && !hasF) {
    return { fovPixels: Math.max(1, Math.round(px!)), fovResMM: Math.max(0.01, res!) };
  }
  if (hasF && hasR && !hasP) {
    return {
      fovPixels: Math.max(1, Math.round(fovMm! / res!)),
      fovResMM: Math.max(0.01, res!),
    };
  }
  if (hasF && hasP && !hasR) {
    const fovPixels = Math.max(1, Math.round(px!));
    return { fovPixels, fovResMM: Math.max(0.01, fovMm! / fovPixels) };
  }
  if (hasF && hasR && hasP) {
    const f = fovMm!;
    const r = Math.max(0.01, res!);
    const pRounded = Math.max(1, Math.round(px!));
    if (lastField === "pixels") {
      return { fovPixels: pRounded, fovResMM: Math.max(0.01, f / pRounded) };
    }
    return { fovPixels: Math.max(1, Math.round(f / r)), fovResMM: r };
  }
  return null;
}

/**
 * Which stored field maps to each LR/AP angle row. Internally `angulationLRdeg` / `angulationAPdeg` are rotations about
 * fixed world +x and +y (see `applyWorldAxisAngulation` in fovBoundingBoxMesh). **Z** is rotation about the slice normal
 * (third row). LR/AP labels describe **obliquity the user sees**, not axis names.
 */
type FovAngulationAxisKey = "lr" | "ap";

type FovAngleRowSpec = { label: string; axisKey: FovAngulationAxisKey };

function fovAngleRowsForOrientation(orientation: FovPlaneOrientation): [FovAngleRowSpec, FovAngleRowSpec] {
  switch (orientation) {
    case "axial":
      return [
        { label: "X", axisKey: "lr" },
        { label: "Y", axisKey: "ap" },
      ];
    case "sagittal":
      return [
        { label: "X", axisKey: "ap" },
        { label: "Y", axisKey: "lr" },
      ];
    case "coronal":
      return [
        { label: "X", axisKey: "lr" },
        { label: "Y", axisKey: "ap" },
      ];
    default:
      return [
        { label: "X", axisKey: "lr" },
        { label: "Y", axisKey: "ap" },
      ];
  }
}

const Setup = ({ visible = true }: { visible?: boolean }) => {
  const dispatch = useAppDispatch();
  const { accessToken, uploadToken, level, isAdmin } = useAppSelector(
    (state) => state.authenticate,
  );
  // Computing unit / counts state (for Setup UI)
  const [cuUnits, setCuUnits] = useState([] as any[]);
  const [cuSelected, setCuSelected] = useState("");
  const [cuLoading, setCuLoading] = useState(true);
  const [cuError, setCuError] = useState<string | null>(null);
  const [hasMode2ComputingUnits, setHasMode2ComputingUnits] = useState<boolean>(false);
  const selectedComputingUnitId = useAppSelector(
    (state) => state.setup.selectedComputingUnitId,
  );
  // Show JSON preview for developers and admins (same rule as MROptimum).
  const developer = Boolean(isAdmin) || level === "developer";
  const dataFiles = useAppSelector((state) => state.data.files);

  const [openModelPanel, setOpenModelPanel] = useState<Array<string | number>>([0]); // open by default
  const [openPulsePanel, setOpenPulsePanel] = useState<Array<string | number>>([]); // closed by default
  const [openFieldofViewPanel, setOpenFieldofViewPanel] = useState<Array<string | number>>([0]); // open by default

  const modelFileSelection = useMemo(
    () => dataFiles.filter((f) => f.fileName.toLowerCase().endsWith(".zip")),
    [dataFiles],
  );

  useEffect(() => {
    dispatch(getUploadedData() as never);
  }, [dispatch]);

  // Load computing units for Setup (mode_1 and mode_2)
  useEffect(() => {
    let cancelled = false;
    async function loadCUs() {
      setCuLoading(true);
      setCuError(null);
      try {
        if (!accessToken) {
          setCuError("No authentication token found. Please login.");
          setHasMode2ComputingUnits(false);
          setCuLoading(false);
          return;
        }
        const [r1, r2] = await Promise.all([
          fetchComputingUnitsForSetup(APP_NAME, "mode_1", accessToken),
          fetchComputingUnitsForSetup(APP_NAME, "mode_2", accessToken),
        ]);
        if (cancelled) return;
        const n1 = normalizeUnitsPayload(r1, "mode_1");
        const n2 = normalizeUnitsPayload(r2, "mode_2");
        setHasMode2ComputingUnits(n2.length > 0);
        // annotate with mode and combine into single list
        const annotated1 = n1.map((x: any) => ({ ...(x || {}), mode: "mode_1" }));
        const annotated2 = n2.map((x: any) => ({ ...(x || {}), mode: "mode_2" }));
        const combined = [...annotated1, ...annotated2];
        setCuUnits(combined);

        const pickValue = (u: any, idx: number) =>
          String(
            u.computingUnitId ?? u.computing_unit_id ?? u.id ?? u.appId ?? u.name ?? idx,
          );

        const first = combined[0];
        const initialId = first ? pickValue(first, 0) : "";
        const initialMode = first?.mode ?? "mode_1";

        // Keep Redux + UI selection in sync so queued jobs always use the right computing unit
        // even if we hide the panel when mode_2 units are unavailable.
        setCuSelected(initialId);
        dispatch(
          // @ts-ignore
          setupSetters.setSelectedComputingUnit({ id: initialId, mode: initialMode }),
        );
      } catch (err: any) {
        if (!cancelled) setCuError(err?.message || String(err));
      } finally {
        if (!cancelled) setCuLoading(false);
      }
    }
    loadCUs();
    return () => { cancelled = true; };
  }, [accessToken, dispatch]);

  // Keep the computing-unit dropdown in sync when a retry restores a previous selection.
  useEffect(() => {
    if (selectedComputingUnitId && selectedComputingUnitId !== cuSelected) {
      setCuSelected(selectedComputingUnitId);
    }
  }, [selectedComputingUnitId]);

  const [selectedModel, setSelectedModel] = useState<SetupModelOption | null>(null);
  const [selectedModelZipFile, setSelectedModelZipFile] = useState<UploadedFile | null>(null);
  const [selectedMarieInfo, setSelectedMarieInfo] = useState<Record<string, unknown> | null>(null);
  const [marieZipLoading, setMarieZipLoading] = useState(false);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueSuccessOpen, setQueueSuccessOpen] = useState(false);
  const [previewContent, setPreviewContent] = useState<string | undefined>(undefined);
  const [jobAlias, setJobAlias] = useState("");

  const availableVolumes = useMemo(
    (): Record<string, string> => selectedModel?.volumeMapFromZip ?? {},
    [selectedModel?.volumeMapFromZip],
  );
  const availableMeshes = useMemo(
    (): Record<string, string> => selectedModel?.meshMapFromZip ?? {},
    [selectedModel?.meshMapFromZip],
  );

  // NiiVue viewer state (matching Results.tsx)
  const [selectedVolume, setSelectedVolume] = useState(0);
  const [warning, setWarning] = useState("");
  const [warningOpen, setWarningOpen] = useState(false);
  /** Toggle scan / slice overlay (bounding box) on the viewer. */
  const [showFieldOfViewOverlay, setShowFieldOfViewOverlay] = useState(true);
  /** Controlled by the "Translate Slice" / "Rotate Slice" dropdown options in the viewer toolbar. */
  const [fovInteractiveMode, setFovInteractiveMode] = useState<"translate" | "angle" | null>(null);
  /** When set, Alt+Ctrl canvas drag does not change that angle (manual text edits still apply). */
  const [fovInteractiveLockLR, setFovInteractiveLockLR] = useState(false);
  const [fovInteractiveLockAP, setFovInteractiveLockAP] = useState(false);
  /** When set, the Z (in-plane rotation) slider and text field are disabled to prevent accidental changes. */
  const [fovInteractiveLockZ, setFovInteractiveLockZ] = useState(false);
  const [fovMeshOpacity, setFovMeshOpacity] = useState(0.8);
  const theme = useTheme();
  const isFovTranslationAngulationDesktop = useMediaQuery(theme.breakpoints.up("lg"));
  /** Per protocol-sequence id: FoV, orientation, slice stack (viewer edits the active row). */
  const [geometryBySequenceId, setGeometryBySequenceId] = useState<
    Record<string, SequenceGeometryFormState>
  >({});
  /** Draft strings while editing so inputs can be cleared and retyped without immediate clamping. */
  const [fovXMMdraft, setFovXMMdraft] = useState<string | null>(null);
  const [fovPixelsXDraft, setFovPixelsXDraft] = useState<string | null>(null);
  const [fovResXMMDraft, setFovResXMMDraft] = useState<string | null>(null);
  const [fovYMMDraft, setFovYMMDraft] = useState<string | null>(null);
  const [fovPixelsYDraft, setFovPixelsYDraft] = useState<string | null>(null);
  const [fovResYMMDraft, setFovResYMMDraft] = useState<string | null>(null);
  const [sagittalNumSlicesDraft, setSagittalNumSlicesDraft] = useState<string | null>(null);
  const [sagittalThicknessDraft, setSagittalThicknessDraft] = useState<string | null>(null);
  const [sagittalGapDraft, setSagittalGapDraft] = useState<string | null>(null);
  const [sliceOffsetXMmDraft, setSliceOffsetXMmDraft] = useState<string | null>(null);
  const [sliceOffsetYMmDraft, setSliceOffsetYMmDraft] = useState<string | null>(null);
  const [sliceOffsetZMmDraft, setSliceOffsetZMmDraft] = useState<string | null>(null);
  const [fovAngulationLRdraft, setFovAngulationLRdraft] = useState<string | null>(null);
  const [fovAngulationAPdraft, setFovAngulationAPdraft] = useState<string | null>(null);
  const [fovAngulationZDraft, setFovAngulationZDraft] = useState<string | null>(null);
  const [spinFactorDraft, setSpinFactorDraft] = useState<string | null>(null);

  const commitFovResMm = (raw: string, fallback: number) => {
    const t = raw.trim();
    if (t === "") return fallback;
    const n = parseFloat(t);
    return Number.isFinite(n) ? Math.max(0.01, n) : fallback;
  };

  const commitSliceCount = (raw: string, fallback: number) => {
    const t = raw.trim();
    if (t === "") return fallback;
    const n = parseInt(t, 10);
    return Number.isFinite(n) ? Math.max(1, n) : fallback;
  };
  const commitNonNegMm = (raw: string, fallback: number) => {
    const t = raw.trim();
    if (t === "") return fallback;
    const n = parseFloat(t);
    return Number.isFinite(n) ? Math.max(0, n) : fallback;
  };

  /** Signed offset in mm (slice group center vs volume isocenter), rounded to 3 decimal places. */
  const commitSignedMm = (raw: string, fallback: number) => {
    const t = raw.trim();
    if (t === "") return fallback;
    const n = parseFloat(t);
    return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : fallback;
  };

  const commitAngulationDeg = (raw: string, fallback: number) => {
    const t = raw.trim();
    if (t === "") return fallback;
    const n = parseFloat(t);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(FOV_ANGULATION_DEG_MIN, Math.min(FOV_ANGULATION_DEG_MAX, n));
  };

  const commitAngulationZDeg = (raw: string, fallback: number) => {
    const t = raw.trim();
    if (t === "") return fallback;
    const n = parseFloat(t);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(FOV_Z_ANGULATION_DEG_MIN, Math.min(FOV_Z_ANGULATION_DEG_MAX, n));
  };

  /** Physical extents of the loaded volume in millimetres along LR / AP / SI axes. */
  const [loadedVolumeExtentMm, setLoadedVolumeExtentMm] = useState<{
    lrMm: number;
    apMm: number;
    siMm: number;
  } | null>(null);

  useEffect(() => {
    if (Object.keys(availableVolumes).length === 0) {
      setLoadedVolumeExtentMm(null);
      return;
    }
    let cancelled = false;
    const readExtent = (): boolean => {
      try {
        if (nv?.volumes?.[0] && nv.gl) {
          const ext = volumePhysicalExtentMm(nv as Parameters<typeof volumePhysicalExtentMm>[0]);
          if (!cancelled) {
            setLoadedVolumeExtentMm(ext);
          }
          return true;
        }
      } catch {
        /* volume not ready */
      }
      return false;
    };
    if (readExtent()) return () => { cancelled = true; };
    const id = window.setInterval(() => {
      if (readExtent()) window.clearInterval(id);
    }, 250);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [availableVolumes, selectedVolume]);

  /**
   * Default geometry form state seeded from the loaded volume's physical extents.
   * Uses the axial orientation (the form default): fovX = LR extent, fovY = AP extent,
   * at 1 mm/px resolution. Falls back to DEFAULT_SEQUENCE_GEOMETRY_FORM when no volume is loaded.
   */
  const defaultGeometryFromVolume = useMemo((): SequenceGeometryFormState => {
    if (!loadedVolumeExtentMm) return { ...DEFAULT_SEQUENCE_GEOMETRY_FORM };
    const { lrMm, apMm } = loadedVolumeExtentMm;
    const fovXMm = Math.round(lrMm);
    const fovYMm = Math.round(apMm);
    const res = 1;
    return {
      ...DEFAULT_SEQUENCE_GEOMETRY_FORM,
      fovResXMM: res,
      fovResYMM: res,
      fovPixelsX: Math.max(1, Math.round(fovXMm / res)),
      fovPixelsY: Math.max(1, Math.round(fovYMm / res)),
    };
  }, [loadedVolumeExtentMm]);

  // Convert availableVolumes to niis format expected by NiiVue
  const setupNiis = Object.entries(availableVolumes).map(([name, url], index) => ({
    id: index,
    dim: 3,
    name,
    filename: niivueSafeVolumeName(url, `${name}.nii.gz`),
    type: "nifti",
    link: url,
  }));

  const [successToastOpen, setSuccessToastOpen] = useState(false);

  const warn = (message: string) => {
    setWarning(message);
    setWarningOpen(true);
    setTimeout(() => {
      setWarningOpen(false);
      setWarning("");
    }, 5000);
  };

  // Load volume into Setup's NiiVue only while this tab is visible.
  // CmrTabs keeps inactive tabs mounted (display:none); loading while hidden can
  // fight the Results viewer for WebGL / window.nv / shared DOM ids.
  // NiiVue is remounted when visible becomes true, so wait for the Setup canvas
  // (and GL context) before loadVolumes — otherwise the first load is a no-op.
  useEffect(() => {
    if (!visible) {
      removeFovBoundingBoxMesh(nv as any);
      return;
    }
    if (Object.keys(availableVolumes).length === 0) {
      removeFovBoundingBoxMesh(nv as any);
      nv.loadVolumes([]);
      return;
    }

    let cancelled = false;
    const entries = Object.entries(availableVolumes);
    const initialIndex = indexOfPreferredMarieVolume(entries);
    const [name, url] = entries[initialIndex];
    const vol = {
      url,
      name: niivueSafeVolumeName(url, `${name}.nii.gz`),
      alias: name,
    };

    const loadWhenReady = async () => {
      for (let i = 0; i < 40 && !cancelled; i++) {
        const canvas = document.getElementById("niiCanvasSetup");
        if (canvas) {
          if (!nv.gl) {
            try {
              nv.attachTo("niiCanvasSetup");
            } catch {
              /* attach may race with NiivuePanel */
            }
          }
          if (nv.gl) break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (cancelled) return;
      try {
        await nv.loadVolumes([vol]);
        if (cancelled) return;
        nv.closeDrawing();
        setSelectedVolume(initialIndex);
        setTimeout(() => {
          if (!cancelled) nv.resizeListener();
        }, 700);
      } catch (err) {
        console.error("Setup NiiVue loadVolumes failed:", err);
      }
    };

    void loadWhenReady();
    return () => {
      cancelled = true;
      removeFovBoundingBoxMesh(nv as any);
    };
  }, [availableVolumes, visible]);

  const handleModelSelected = (file?: UploadedFile) => {
    void (async () => {
      if (!file) {
        setSelectedModel(null);
        setSelectedModelZipFile(null);
        setSelectedMarieInfo(null);
        return;
      }

      if (!file.fileName.toLowerCase().endsWith(".zip")) {
        warn("Select a .zip MARIE model archive from storage.");
        return;
      }

      setMarieZipLoading(true);
      try {
        const locationPayload = JSON.parse(file.location) as unknown;
        const { volumes, meshes, gmshEntries, card, previewImageLink, info } =
          await fetchMarieZipManifest(locationPayload, file.fileName);
        setSelectedModelZipFile(file);
        setSelectedMarieInfo(info ?? null);
        setSelectedModel({
          id: `zip-${file.id}`,
          name: file.fileName,
          objectName: card.objectName,
          b0: card.b0,
          nucleus: card.nucleus,
          frequency: card.frequency,
          resolution: card.resolution,
          numOfTissues: card.numOfTissues,
          coil: card.coil,
          receiveChannels: card.receiveChannels,
          transmitChannels: card.transmitChannels,
          emSimulator: card.emSimulator,
          image: previewImageLink ?? "",
          volumeMapFromZip: volumes,
          meshMapFromZip: meshes,
        });

        // Asynchronously convert any Gmsh meshes to VTK so Niivue can load them.
        if (Object.keys(gmshEntries).length > 0) {
          void convertGmshEntries(gmshEntries).then((vtkMeshes) => {
            if (Object.keys(vtkMeshes).length > 0) {
              setSelectedModel((prev) =>
                prev ? { ...prev, meshMapFromZip: { ...prev.meshMapFromZip, ...vtkMeshes } } : prev,
              );
            }
          });
        }
      } catch (e) {
        console.error(e);
        const detail = e instanceof Error ? e.message : String(e);
        warn(
          detail
            ? `Could not load MARIE zip: ${detail}`
            : "Could not load MARIE zip from the server. The `/unzip` response must include volume links and `info` from info.json (see marieZipManifest.ts).",
        );
        setSelectedModel(null);
        setSelectedModelZipFile(null);
        setSelectedMarieInfo(null);
      } finally {
        setMarieZipLoading(false);
      }
    })();
  };

  const clearSelectedModel = () => {
    setSelectedModel(null);
    setSelectedModelZipFile(null);
    setSelectedMarieInfo(null);
  };
  // end

  const sequenceFileSelection = useMemo(
    () => dataFiles.filter((f) => isSequenceFileName(f.fileName)),
    [dataFiles],
  );

  // Redux data slice drops `options`, so read it from the Data API directly.
  const [sequenceOptionsById, setSequenceOptionsById] = useState<
    Record<number, SequenceFileOptions>
  >({});

  useEffect(() => {
    if (sequenceFileSelection.length === 0) return;
    let cancelled = false;
    AuthenticatedHttpClient.get<{
      id: number;
      filename?: string;
      options?: unknown;
    }[]>(getEndpoints().DATA_API)
      .then((res) => {
        if (cancelled || !Array.isArray(res.data)) return;
        const byId: Record<number, SequenceFileOptions> = {};
        for (const row of res.data) {
          if (isSequenceFileName(String(row?.filename ?? ""))) {
            byId[row.id] = parseSequenceOptions(row.options);
          }
        }
        setSequenceOptionsById(byId);
      })
      .catch((e: unknown) => console.warn("Failed to load sequence options", e));
    return () => {
      cancelled = true;
    };
  }, [sequenceFileSelection]);

  const storageSequences = useMemo(
    () =>
      sequenceFileSelection.map((f) =>
        uploadedFileToSequence(f, sequenceOptionsById[f.id]),
      ),
    [sequenceFileSelection, sequenceOptionsById],
  );

  const [customSequences, setCustomSequences] = useState<SetupSequence[]>([]);

  // Storage sequences are never overridden; edits live on protocol entries only.
  const allSequences = useMemo(() => {
    const storageIds = new Set(storageSequences.map((s) => s.id));
    return [
      ...storageSequences,
      ...customSequences.filter((c) => !storageIds.has(c.id)),
    ];
  }, [storageSequences, customSequences]);

  const [selectedSequence, setSelectedSequence] = useState<SetupSequence | null>(null);

  // true only when user picked from the storage dropdown (not protocol list)
  const [selectedFromLibrary, setSelectedFromLibrary] = useState(false);

  // true when the user clicked a row from the protocol list
  const [selectedFromProtocolList, setSelectedFromProtocolList] = useState(false);

  const handleSequenceSelected = (file?: UploadedFile) => {
    setIsEditingSeq(false);

    if (!file) {
      setSelectedSequence(null);
      setSelectedFromLibrary(false);
      setSelectedFromProtocolList(false);
      return;
    }

    if (!isSequenceFileName(file.fileName)) {
      warn("Select a .seq or .mtrk pulse sequence file from storage.");
      return;
    }

    const match =
      allSequences.find((s) => s.uploadedFileId === file.id) ??
      allSequences.find((s) => s.fileName === file.fileName) ??
      uploadedFileToSequence(file, sequenceOptionsById[file.id]);

    setSelectedSequence(match);
    setSelectedFromLibrary(true);
    setSelectedFromProtocolList(false);
    setSelectedProtocolSeqId(null);
  };

  const clearSelectedSequence = () => {
    setIsEditingSeq(false);
    setSelectedSequence(null);
  };
  //end

  // --- Inline Edit (TR/TE) ---
  const [isEditingSeq, setIsEditingSeq] = useState(false);

  const [editSeqDraft, setEditSeqDraft] = useState<{
    alias: string;
    tr: string;
    te: string;
    fa: string;
  }>({ alias: "", tr: "", te: "", fa: "" });

  const msToDraft = (v: string) => {
    if (!v || v === "-") return "";
    const n = Number(String(v).replace(/[^\d.]/g, ""));
    return Number.isFinite(n) ? String(n) : "";
  };

  const draftFromSequence = (seq: SetupSequence) => ({
    alias: seq.alias ?? "",
    tr: msToDraft(seq.tr),
    te: msToDraft(seq.te),
    fa: seq.fa.join(", "),
  });

  const sameFa = (a: number[], b: number[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);

  // Data API `options` win. The copy on the sequence is only used before that response arrives.
  const databaseOriginals = (seq: SetupSequence) => {
    const fromApi =
      seq.uploadedFileId != null
        ? sequenceParamsFromOptions(sequenceOptionsById[seq.uploadedFileId])
        : { tr: "-", te: "-", fa: [] as number[] };
    return {
      tr: fromApi.tr !== "-" ? fromApi.tr : seq.sourceTr,
      te: fromApi.te !== "-" ? fromApi.te : seq.sourceTe,
      fa: fromApi.fa.length ? fromApi.fa : seq.sourceFa,
    };
  };

  const isSequenceParamsEdited = (seq: SetupSequence) => {
    const source = databaseOriginals(seq);
    return seq.tr !== source.tr || seq.te !== source.te || !sameFa(seq.fa, source.fa);
  };

  // Protocol entries only, and only .mtrk (Pulseq .seq TR/TE/FA stay as stored).
  const canEditSelectedSequence = () =>
    !!selectedSequence &&
    selectedFromProtocolList &&
    selectedProtocolSeqId === selectedSequence.id &&
    selectedSequence.type === "mtrk";

  const startInlineEdit = () => {
    if (!selectedSequence || !canEditSelectedSequence()) return;
    setEditSeqDraft(draftFromSequence(selectedSequence));
    setIsEditingSeq(true);
  };

  const cancelInlineEdit = () => {
    if (selectedSequence) setEditSeqDraft(draftFromSequence(selectedSequence));
    setIsEditingSeq(false);
  };

  const applyProtocolSequenceUpdate = (updated: SetupSequence) => {
    setSelectedSequence(updated);
    const base = protocolSequencesRef.current.length
      ? protocolSequencesRef.current
      : protocolSequences;
    const next = base.map((s) => (s.id === updated.id ? updated : s));
    protocolSequencesRef.current = next;
    setProtocolSequences(next);
    // Duplicates only exist in customSequences, so keep that copy in sync.
    setCustomSequences((prev) =>
      prev.map((s) => (s.id === updated.id ? updated : s)),
    );
  };

  const saveInlineEdit = (): SetupSequence[] | null => {
    if (!selectedSequence || !canEditSelectedSequence()) return null;

    const parseDraftMs = (label: string, v: string): string | null => {
      const t = v.trim();
      if (!t) return "-";
      const n = Number(t);
      if (!Number.isFinite(n) || n < 0) {
        warn(`${label} must be a number of milliseconds (0 or more).`);
        return null;
      }
      return `${n}ms`;
    };

    const tr = parseDraftMs("TR", editSeqDraft.tr);
    if (tr == null) return null;
    const te = parseDraftMs("TE", editSeqDraft.te);
    if (te == null) return null;

    const faParts = editSeqDraft.fa.split(",").map((p) => p.trim()).filter(Boolean);
    const fa = faParts.map(Number);
    if (fa.some((n) => !Number.isFinite(n))) {
      warn("FA must be one or more numbers separated by commas (e.g. 90, 180).");
      return null;
    }

    const updated: SetupSequence = {
      ...selectedSequence,
      alias: editSeqDraft.alias.trim() || selectedSequence.alias,
      tr,
      te,
      fa,
    };
    applyProtocolSequenceUpdate(updated);
    setIsEditingSeq(false);
    return protocolSequencesRef.current;
  };

  const resetSequenceParams = (): SetupSequence[] | null => {
    if (!selectedSequence || !canEditSelectedSequence()) return null;
    const source = databaseOriginals(selectedSequence);
    const updated: SetupSequence = {
      ...selectedSequence,
      tr: source.tr,
      te: source.te,
      fa: source.fa,
      sourceTr: source.tr,
      sourceTe: source.te,
      sourceFa: source.fa,
    };
    applyProtocolSequenceUpdate(updated);
    return protocolSequencesRef.current;
  };

  // -- end inline edit --

  // --- Protocol Dropdown ---
  const [protocol, setProtocol] = useState<string>("");

  // Saved protocols are `.camrieprotocol.json` files in the user's Data (per user, not per browser).
  const protocolFiles = useMemo(
    () => dataFiles.filter((f) => isProtocolFileName(f.fileName)),
    [dataFiles],
  );

  const protocolValue = (fileId: string | number) => `saved-${fileId}`;
  const protocolFileForValue = (value: string) =>
    protocolFiles.find((f) => protocolValue(f.id) === value);
  // Names of just-uploaded protocols; the Data list refresh lags behind the upload.
  const savedProtocolNameRef = useRef<Record<string, string>>({});
  const protocolNameForValue = (value: string) => {
    const file = protocolFileForValue(value);
    return file ? protocolNameFromFileName(file.fileName) : savedProtocolNameRef.current[value];
  };

  type ProtocolOption = { value: string; label: string };

  const protocolOptions: ProtocolOption[] = [
    { value: "", label: "New Protocol" },
    ...protocolFiles.map((f) => ({
      value: protocolValue(f.id),
      label: protocolNameFromFileName(f.fileName),
    })),
    ...(protocol.startsWith("saved-") &&
    !protocolFileForValue(protocol) &&
    savedProtocolNameRef.current[protocol]
      ? [{ value: protocol, label: savedProtocolNameRef.current[protocol] }]
      : []),
  ];

  const protocolLoadRef = useRef(0);

  const sequencesFromProtocolJson = (json: ProtocolFileJson) => {
    const takenIds = new Set<string>();
    const missing: string[] = [];
    const loaded: SetupSequence[] = [];
    const geom: Record<string, SequenceGeometryFormState> = {};
    const fmtMs = (v: number | null | undefined) => (v == null ? "-" : `${v}ms`);
    const faList = (v: unknown) =>
      (Array.isArray(v) ? v : v == null ? [] : [v]).map(Number).filter(Number.isFinite);

    for (const entry of json.sequences) {
      const base =
        storageSequences.find((s) => String(s.uploadedFileId) === String(entry.fileId)) ??
        storageSequences.find((s) => s.fileName === entry.filename);
      if (!base) {
        missing.push(entry.filename);
        continue;
      }
      let id = base.id;
      for (let i = 1; takenIds.has(id); i++) id = `${base.id}__copy${i}`;
      takenIds.add(id);

      const e = entry.seq_edits ?? {};
      loaded.push({
        ...base,
        id,
        alias: entry.alias || base.alias,
        tr: "TR" in e ? fmtMs(e.TR) : base.tr,
        te: "TE" in e ? fmtMs(e.TE) : base.te,
        fa: "FA" in e ? faList(e.FA) : base.fa,
      });
      const options =
        base.uploadedFileId != null ? sequenceOptionsById[base.uploadedFileId] : undefined;
      try {
        geom[id] = geometryWithAcquisition(
          entry.geometry
            ? sequenceGeometryJsonToFormState(entry.geometry)
            : { ...defaultGeometryFromVolume },
          options,
        );
      } catch {
        geom[id] = geometryWithAcquisition({ ...defaultGeometryFromVolume }, options);
      }
    }
    return { loaded, geom, missing };
  };

  const handleProtocolChange = async (opt: ProtocolOption | null) => {
    const value = opt?.value ?? "";
    const loadId = ++protocolLoadRef.current;
    setProtocol(value);

    // Reset check state when switching protocols
    setProtocolChecked({});
    protocolSequencesRef.current = [];
    setProtocolSequences([]);
    setSelectedSequence(null);
    setSelectedProtocolSeqId(null);
    setGeometryBySequenceId({});

    if (value === "") return;

    const file = protocolFileForValue(value);
    if (!file?.link) {
      warn("Could not find a download link for this protocol. Try refreshing the page.");
      return;
    }

    let json: ProtocolFileJson;
    try {
      json = await fetchProtocolFile(file.link);
    } catch (e) {
      if (loadId === protocolLoadRef.current) {
        warn(e instanceof Error ? e.message : "Could not load protocol.");
      }
      return;
    }
    if (loadId !== protocolLoadRef.current) return;

    const { loaded, geom, missing } = sequencesFromProtocolJson(json);
    protocolSequencesRef.current = loaded;
    setProtocolSequences(loaded);
    setGeometryBySequenceId(geom);
    if (loaded.length > 0) handleSelectProtocolSequence(loaded[0]);
    if (missing.length > 0) {
      warn(`These sequences are no longer in your Data and were skipped: ${missing.join(", ")}`);
    }
  };

  const protocolUploadHandler = uploadHandlerFactory(uploadToken, dispatch, uploadData);

  const buildProtocolFileJson = (
    name: string,
    sequences: SetupSequence[],
    geometrySource?: Record<string, SequenceGeometryFormState>,
  ): ProtocolFileJson => {
    const toFaValue = (fa: number[]) => (fa.length === 0 ? null : fa);
    return {
      kind: "camrie-protocol",
      version: 1,
      name,
      sequences: sequences.map((s) => {
        const file =
          s.uploadedFileId != null ? dataFiles.find((f) => f.id === s.uploadedFileId) : undefined;
        const loc = file ? parseUploadedFileLocation(file.location) : null;
        const source = databaseOriginals(s);
        const seq_edits: ProtocolFileJson["sequences"][number]["seq_edits"] = {};
        if (s.tr !== source.tr) seq_edits.TR = parseTimingMs(s.tr);
        if (s.te !== source.te) seq_edits.TE = parseTimingMs(s.te);
        if (!sameFa(s.fa, source.fa)) seq_edits.FA = toFaValue(s.fa);
        return {
          fileId: s.uploadedFileId ?? "",
          filename: s.fileName,
          location: loc,
          alias: s.alias,
          seq_edits,
          geometry: captureSequenceGeometryForId(s.id, geometrySource),
        };
      }),
    };
  };

  /** Uploads the current protocol list as a new Data file; resolves to its file id, or null on failure. */
  const uploadProtocolFile = async (
    name: string,
    sequences: SetupSequence[] = protocolSequencesRef.current.length
      ? protocolSequencesRef.current
      : protocolSequences,
    geometrySource?: Record<string, SequenceGeometryFormState>,
  ): Promise<string | null> => {
    const json = buildProtocolFileJson(name, sequences, geometrySource);

    let newId: string | null = null;
    try {
      const code = await protocolUploadHandler(
        protocolJsonToFile(json),
        protocolFileName(name),
        "s3",
        undefined,
        (res: any) => {
          const id = res?.data?.response?.id;
          if (id != null) newId = String(id);
        },
      );
      if (code !== 200 || !newId) throw new Error(`upload returned ${code}`);
    } catch (e) {
      console.error("Protocol upload failed", e);
      warn("Could not save the protocol to the server. Please try again.");
      return null;
    }
    return newId;
  };

  const [savingProtocol, setSavingProtocol] = useState(false);
  const savingProtocolRef = useRef(false);
  const pendingPersistRef = useRef<{
    sequences: SetupSequence[];
    geometrySource: Record<string, SequenceGeometryFormState>;
  } | null>(null);

  const persistSavedProtocol = async (
    sequences: SetupSequence[] = protocolSequencesRef.current.length
      ? protocolSequencesRef.current
      : protocolSequences,
    geometrySource?: Record<string, SequenceGeometryFormState>,
    value: string = protocol,
  ): Promise<void> => {
    protocolSequencesRef.current = sequences;
    if (!value.startsWith("saved-")) return;
    // Latest edit wins; it is saved once the in-flight save finishes.
    if (savingProtocolRef.current) {
      pendingPersistRef.current = {
        sequences,
        geometrySource: geometrySource ?? geometryBySequenceId,
      };
      return;
    }
    const name = protocolNameForValue(value);
    if (!name) return;

    savingProtocolRef.current = true;
    setSavingProtocol(true);
    const newId = await uploadProtocolFile(name, sequences, geometrySource);
    savingProtocolRef.current = false;
    setSavingProtocol(false);
    if (!newId) {
      pendingPersistRef.current = null;
      return;
    }

    const newValue = protocolValue(newId);
    savedProtocolNameRef.current[newValue] = name;
    protocolLoadRef.current++;
    setProtocol(newValue);
    dispatch(deleteUploadedData({ fileId: value.slice("saved-".length) as never }) as never);
    setSuccessToastOpen(true);

    const pending = pendingPersistRef.current;
    pendingPersistRef.current = null;
    if (pending) await persistSavedProtocol(pending.sequences, pending.geometrySource, newValue);
  };

  const modelZipUploadHandler = uploadHandlerFactory(uploadToken, dispatch, uploadData);
  const sequenceUploadHandler = uploadHandlerFactory(uploadToken, dispatch, uploadData);

  const selectStyles = {
    control: (base: any, state: any) => ({
      ...base,
      borderColor: state.isFocused ? "#1578A1" : base.borderColor,
      boxShadow: state.isFocused ? `0 0 0 1px #1578A1` : base.boxShadow,
      "&:hover": {
        borderColor: "#1578A1",
      },
      fontFamily: "Inter, Roboto, Helvetica, Arial, sans-serif",
      fontWeight: 400,
    }),
    option: (base: any, state: any) => ({
      ...base,
      backgroundColor:
        state.isFocused || state.isSelected ? "#E3F1F6" : "white",
      color: "#000",
      fontFamily: "Inter, Roboto, Helvetica, Arial, sans-serif",
      fontWeight: 400,
    }),
    menuPortal: (base: any) => ({
      ...base,
      zIndex: 2000, // needed for portal target to body
    }),
    menu: (base: any) => ({
      ...base,
      zIndex: 9999, // ensures it renders over dialogs
    }),
    singleValue: (base: any) => ({
      ...base,
      color: "#1578A1",
      fontWeight: 400,
      fontFamily: "Inter, Roboto, Helvetica, Arial, sans-serif",
    }),
  };

  const pulsePanelRef = useRef<HTMLDivElement | null>(null);

  const handleProceedToPulseSequence = () => {
    // open Pulse Sequence panel (matches your other panel key usage)
    setOpenPulsePanel([0]);

    // optional: scroll into view after it opens
    window.setTimeout(() => {
      pulsePanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };

  //  Adding sequences to the protocol
  const [protocolSequences, setProtocolSequences] = useState<SetupSequence[]>([]);
  // Queue preview reads this. Saved-protocol uploads replace the Data file and can
  // refresh options before React state catches up; the ref is the list that was saved.
  const protocolSequencesRef = useRef<SetupSequence[]>([]);

  // Entries added before Data `options` loaded have "-" originals; fill them in once known.
  useEffect(() => {
    const withSources = (s: SetupSequence): SetupSequence => {
      if (s.uploadedFileId == null) return s;
      const p = sequenceParamsFromOptions(sequenceOptionsById[s.uploadedFileId]);
      let next = s;
      if (s.sourceTr === "-" && p.tr !== "-") {
        next = { ...next, sourceTr: p.tr, tr: s.tr === "-" ? p.tr : s.tr };
      }
      if (s.sourceTe === "-" && p.te !== "-") {
        next = { ...next, sourceTe: p.te, te: s.te === "-" ? p.te : s.te };
      }
      if (s.sourceFa.length === 0 && p.fa.length > 0) {
        next = { ...next, sourceFa: p.fa, fa: s.fa.length === 0 ? p.fa : s.fa };
      }
      return next;
    };
    setProtocolSequences((prev) => {
      const base = protocolSequencesRef.current.length ? protocolSequencesRef.current : prev;
      const next = base.map(withSources);
      protocolSequencesRef.current = next;
      return next.some((s, i) => s !== prev[i]) ? next : prev;
    });
    setSelectedSequence((cur) => {
      if (!cur) return cur;
      const fromRef = protocolSequencesRef.current.find((s) => s.id === cur.id);
      const next = withSources(fromRef ?? cur);
      return next === cur ? cur : next;
    });
  }, [sequenceOptionsById]);

  const handleAddSequence = () => {
    if (!selectedSequence || isEditingSeq) return;
    const current = protocolSequencesRef.current.length
      ? protocolSequencesRef.current
      : protocolSequences;
    if (current.some((s) => s.id === selectedSequence.id)) return;

    const seq = { ...selectedSequence };
    const next = [...current, seq];
    protocolSequencesRef.current = next;
    setProtocolSequences(next);

    setGeometryBySequenceId((prev) => ({
      ...prev,
      [seq.id]: geometryWithAcquisition(
        prev[seq.id] ?? { ...defaultGeometryFromVolume },
        seq.uploadedFileId != null ? sequenceOptionsById[seq.uploadedFileId] : undefined,
      ),
    }));

    // default to unchecked (false)
    setProtocolChecked((prev) => ({
      ...prev,
      [seq.id]: prev[seq.id] ?? false,
    }));

    handleSelectProtocolSequence(seq);
  };


  // checkbox for sequence in protocol
  const [protocolChecked, setProtocolChecked] = useState<Record<string, boolean>>({});

  const toggleProtocolChecked = (id: string) => {
    setProtocolChecked((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const handleRemoveSequenceFromProtocol = (id: string) => {
    const next = (protocolSequencesRef.current.length
      ? protocolSequencesRef.current
      : protocolSequences
    ).filter((seq) => seq.id !== id);
    protocolSequencesRef.current = next;
    setProtocolSequences(next);
    setSelectedProtocolSeqId((cur) => (cur === id ? null : cur));

    setGeometryBySequenceId((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

    // clean up checkbox state
    setProtocolChecked((prev) => {
      const nextChecked = { ...prev };
      delete nextChecked[id];
      return nextChecked;
    });
    void persistSavedProtocol(next);
  };

  const handleDeleteCheckedSequences = () => {
    const idsToDelete = Object.entries(protocolChecked)
      .filter(([_, checked]) => checked)
      .map(([id]) => id);

    if (idsToDelete.length === 0) return;

    const next = (protocolSequencesRef.current.length
      ? protocolSequencesRef.current
      : protocolSequences
    ).filter((seq) => !idsToDelete.includes(seq.id));
    protocolSequencesRef.current = next;
    setProtocolSequences(next);
    setSelectedProtocolSeqId((cur) =>
      cur != null && idsToDelete.includes(cur) ? null : cur,
    );

    setGeometryBySequenceId((prev) => {
      const next = { ...prev };
      idsToDelete.forEach((id) => delete next[id]);
      return next;
    });

    // Clean up checkbox state
    setProtocolChecked((prev) => {
      const nextChecked = { ...prev };
      idsToDelete.forEach((id) => delete nextChecked[id]);
      return nextChecked;
    });
    void persistSavedProtocol(next);
  };


  // --- Save Protocol Dialog ---
  const [saveProtocolOpen, setSaveProtocolOpen] = useState(false);
  const [saveProtocolNameDraft, setSaveProtocolNameDraft] = useState("");
  const [saveProtocolError, setSaveProtocolError] = useState("");
  const [saveProtocolResumeQueue, setSaveProtocolResumeQueue] = useState(false);
  const [queueSaveProtocolPromptOpen, setQueueSaveProtocolPromptOpen] = useState(false);

  const handleSaveProtocolClick = async () => {
    // Saved protocol: no update API, so upload a replacement then delete the old file.
    if (protocol.startsWith("saved-")) {
      await persistSavedProtocol();
      return;
    }
    // New Protocol: open dialog to create a saved protocol
    setSaveProtocolError("");
    const currentLabel = protocolOptions.find((o) => o.value === protocol)?.label ?? "";
    setSaveProtocolNameDraft(protocol ? `Copy of ${currentLabel}` : "");
    setSaveProtocolOpen(true);
  };

  // --- Edit Protocol Name (saved protocols only) ---
  const [isEditingProtocolName, setIsEditingProtocolName] = useState(false);
  const [editProtocolNameDraft, setEditProtocolNameDraft] = useState("");
  const [editProtocolNameError, setEditProtocolNameError] = useState("");

  const isSavedProtocol = protocol.startsWith("saved-");

  const startEditProtocolName = () => {
    if (!isSavedProtocol) return;
    const label = protocolOptions.find((o) => o.value === protocol)?.label ?? "";
    setEditProtocolNameDraft(label);
    setEditProtocolNameError("");
    setIsEditingProtocolName(true);
  };

  const saveEditProtocolName = () => {
    const name = editProtocolNameDraft.trim();
    if (!name) return;
    const otherNames = protocolOptions
      .filter((o) => o.value && o.value !== protocol)
      .map((o) => o.label.toLowerCase());
    if (otherNames.includes(name.toLowerCase())) {
      setEditProtocolNameError("A protocol with this name already exists.");
      return;
    }
    if (!protocol.startsWith("saved-")) return;
    setEditProtocolNameError("");
    savedProtocolNameRef.current[protocol] = name;
    dispatch(
      renameUploadedData({
        fileId: protocol.slice("saved-".length) as never,
        newName: protocolFileName(name),
      }) as never,
    );
    setIsEditingProtocolName(false);
  };

  const cancelEditProtocolName = () => {
    setIsEditingProtocolName(false);
    setEditProtocolNameDraft("");
    setEditProtocolNameError("");
  };

  const handleDeleteProtocol = (id: string) => {
    const file = protocolFileForValue(id);
    if (!file) return;
    dispatch(deleteUploadedData({ fileId: file.id }) as never);
    if (protocol === id) {
      protocolLoadRef.current++;
      setProtocol("");
      protocolSequencesRef.current = [];
      setProtocolSequences([]);
      setGeometryBySequenceId({});
      setSelectedSequence(null);
      setSelectedProtocolSeqId(null);
    }
  };

  // -- make list of sequences clickable --
  // which item is "active" in the protocol list UI
  const [selectedProtocolSeqId, setSelectedProtocolSeqId] = useState<string | null>(null);

  const handleSelectProtocolSequence = (seq: SetupSequence) => {
    setSelectedSequence(seq);
    setSelectedProtocolSeqId(seq.id);

    // this is not a "new pick from library"
    setSelectedFromLibrary(false);

    setSelectedFromProtocolList(true);

    setIsEditingSeq(false);

    setEditSeqDraft(draftFromSequence(seq));
  };

  const pendingRerun = useAppSelector((state) => state.setup.pendingRerun);

  // Restore Set Up after Results → Rerun. Runs once, then clears the flag.
  useEffect(() => {
    if (!pendingRerun) return;
    const rerun = pendingRerun;
    dispatch(setupSetters.acknowledgeCamrieRerun());

    const sequences: SetupSequence[] = rerun.sequences.map((seq, index) => {
      const wanted = seq.fileName.replace(/^.*[/\\]/, "").toLowerCase();
      const match = dataFiles.find(
        (file) => file.fileName.replace(/^.*[/\\]/, "").toLowerCase() === wanted,
      );
      if (match) {
        const base = uploadedFileToSequence(match, sequenceOptionsById[match.id]);
        const tr = seq.tr != null ? `${seq.tr}ms` : base.tr;
        const te = seq.te != null ? `${seq.te}ms` : base.te;
        const fa = seq.fa ?? base.fa;
        return { ...base, alias: seq.alias || base.alias, tr, te, fa };
      }
      const tr = seq.tr != null ? `${seq.tr}ms` : "-";
      const te = seq.te != null ? `${seq.te}ms` : "-";
      return {
        id: `rerun-${index}-${seq.fileName}`,
        fileName: seq.fileName,
        alias: seq.alias || seq.fileName,
        tr,
        te,
        sourceTr: "-",
        sourceTe: "-",
        fa: seq.fa ?? [],
        sourceFa: [],
        type: seq.fileName.toLowerCase().endsWith(".mtrk") ? "mtrk" : "pulseq",
      };
    });

    const geom: Record<string, SequenceGeometryFormState> = {};
    rerun.sequences.forEach((seq, index) => {
      const id = sequences[index].id;
      let form = { ...DEFAULT_SEQUENCE_GEOMETRY_FORM };
      if (seq.geometry) {
        try {
          form = sequenceGeometryJsonToFormState(
            seq.geometry as SequenceGeometryJson,
          );
        } catch {
          form = { ...DEFAULT_SEQUENCE_GEOMETRY_FORM };
        }
      }
      if (typeof seq.spinFactor === "number") {
        form.spinFactor = clampSpinFactor(seq.spinFactor);
      }
      if (typeof seq.slicePadding === "number" && Number.isFinite(seq.slicePadding)) {
        form.slicePadding = seq.slicePadding;
      }
      const fileId = sequences[index].uploadedFileId;
      geom[id] = geometryWithAcquisition(
        form,
        fileId != null ? sequenceOptionsById[fileId] : undefined,
      );
    });

    setProtocol("");
    protocolSequencesRef.current = sequences;
    setProtocolSequences(sequences);
    setGeometryBySequenceId(geom);
    setProtocolChecked({});
    setOpenModelPanel([0]);
    setOpenPulsePanel([0]);
    setOpenFieldofViewPanel([0]);
    if (sequences[0]) {
      handleSelectProtocolSequence(sequences[0]);
    } else {
      setSelectedSequence(null);
      setSelectedProtocolSeqId(null);
    }

    if (rerun.bodymodelFilename) {
      const wanted = rerun.bodymodelFilename.replace(/^.*[/\\]/, "").toLowerCase();
      const modelFile = modelFileSelection.find(
        (file) => file.fileName.replace(/^.*[/\\]/, "").toLowerCase() === wanted,
      );
      if (modelFile) {
        handleModelSelected(modelFile);
      } else {
        warn(`Body model "${rerun.bodymodelFilename}" is no longer in your uploads.`);
      }
    }
    // pendingRerun is cleared at the start of this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRerun]);
  // -- end ---

  const viewerSequenceId = selectedProtocolSeqId;

  const activeForm: SequenceGeometryFormState = useMemo(() => {
    if (!viewerSequenceId) return DEFAULT_SEQUENCE_GEOMETRY_FORM;
    return {
      ...DEFAULT_SEQUENCE_GEOMETRY_FORM,
      ...geometryBySequenceId[viewerSequenceId],
    };
  }, [viewerSequenceId, geometryBySequenceId]);

  const fovAngleRows = useMemo(
    () => fovAngleRowsForOrientation(activeForm.orientation),
    [activeForm.orientation],
  );

  const encodingDirectionChoices = useMemo(
    () => ENCODING_DIRECTION_OPTIONS[activeForm.orientation],
    [activeForm.orientation],
  );

  useEffect(() => {
    setFovXMMdraft(null);
    setFovPixelsXDraft(null);
    setFovResXMMDraft(null);
    setFovYMMDraft(null);
    setFovPixelsYDraft(null);
    setFovResYMMDraft(null);
    setSagittalNumSlicesDraft(null);
    setSagittalThicknessDraft(null);
    setSagittalGapDraft(null);
    setSliceOffsetXMmDraft(null);
    setSliceOffsetYMmDraft(null);
    setSliceOffsetZMmDraft(null);
    setFovAngulationLRdraft(null);
    setFovAngulationAPdraft(null);
    setFovAngulationZDraft(null);
    setSpinFactorDraft(null);
  }, [viewerSequenceId]);

  useEffect(() => {
    setGeometryBySequenceId((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const s of protocolSequences) {
        if (next[s.id] === undefined) {
          next[s.id] = geometryWithAcquisition(
            { ...defaultGeometryFromVolume },
            s.uploadedFileId != null ? sequenceOptionsById[s.uploadedFileId] : undefined,
          );
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [protocolSequences, defaultGeometryFromVolume, sequenceOptionsById]);

  // Options can arrive after geometry was seeded from the volume. Keep orientation and position.
  const acquisitionSyncedRef = useRef<Record<string, string>>({});
  useEffect(() => {
    const synced = acquisitionSyncedRef.current;
    const live = new Set(protocolSequences.map((s) => s.id));
    for (const id of Object.keys(synced)) {
      if (!live.has(id)) delete synced[id];
    }
    const pending: { id: string; options: SequenceFileOptions; sig: string }[] = [];
    for (const s of protocolSequences) {
      if (s.uploadedFileId == null) continue;
      const options = sequenceOptionsById[s.uploadedFileId];
      const acq = sequenceAcquisitionFromOptions(options);
      if (!acq) continue;
      const sig = `${acq.fovMm.join(",")}|${acq.matrix.join(",")}|${acq.resolutionMm.join(",")}`;
      if (synced[s.id] === sig) continue;
      pending.push({ id: s.id, options, sig });
    }
    if (pending.length === 0) return;
    setGeometryBySequenceId((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const item of pending) {
        const cur = next[item.id];
        if (!cur) continue;
        const patched = geometryWithAcquisition(cur, item.options);
        if (patched === cur) continue;
        next[item.id] = patched;
        changed = true;
      }
      return changed ? next : prev;
    });
    for (const item of pending) synced[item.id] = item.sig;
  }, [protocolSequences, sequenceOptionsById]);

  const sequenceFovXMM = useMemo(
    () => Math.max(0, Math.round(activeForm.fovPixelsX) * activeForm.fovResXMM),
    [activeForm.fovPixelsX, activeForm.fovResXMM],
  );
  const sequenceFovYMM = useMemo(
    () => Math.max(0, Math.round(activeForm.fovPixelsY) * activeForm.fovResYMM),
    [activeForm.fovPixelsY, activeForm.fovResYMM],
  );

  /**
   * How Setup computes / exports `geometry.isocenter_mm` (frontend only; backend untouched):
   * 1. `getSliceCenterMmForGeometryExport` — FoV slice-group center in Niivue mm
   * 2. `getVolumeIsocenterMmForExport` / `getVolumeOriginMmForExport` — volume center & NIfTI corner
   * 3. `resolveBackendWorldFrame` — SITK-style LPS auto center + Niivue→LPS axis signs
   * 4. `buildSequenceGeometryJson` → `sliceCenterNiivueMmToLpsMm` —
   *    `isocenter_mm = auto_lps + signs * (slice_nv - volume_center_nv)`
   * See `bodyModelIsocenter.ts`.
   */
  const captureSequenceGeometryForId = useCallback(
    (
      sequenceId: string,
      geometrySource?: Record<string, SequenceGeometryFormState>,
    ): SequenceGeometryJson => {
      let isocenter: [number, number, number] | null = null;
      let backendWorld: ReturnType<typeof resolveBackendWorldFrame> | undefined;
      let volumeFrame: ReturnType<typeof volumeVoxelFrameMm> | null = null;
      try {
        const p = getSliceCenterMmForGeometryExport(nv);
        if (p) isocenter = [p[0], p[1], p[2]];
        const volIso = getVolumeIsocenterMmForExport(nv);
        const volOrigin = getVolumeOriginMmForExport(nv);
        const vol = nv?.volumes?.[0];
        const hdr = vol?.hdr;
        backendWorld = resolveBackendWorldFrame(hdr, volIso, volOrigin, vol);
        if (nv?.volumes?.[0]) {
          // Niivue.frac2mm uses gl-matrix vec3; cast via host type (see NiivueFrac2mmHost).
          volumeFrame = volumeVoxelFrameMm(nv as NiivueFrac2mmHost);
        }
        if (import.meta.env.DEV) {
          // eslint-disable-next-line no-console
          console.debug("[CAMRIE] backend world frame", {
            match: backendWorld.match,
            axisSigns: backendWorld.axisSigns,
            autoIsocenterLpsMm: backendWorld.autoIsocenterLpsMm,
            niivueIsocenterMm: backendWorld.niivueIsocenterMm,
            niivueOriginMm: backendWorld.niivueOriginMm,
            sliceCenterNiivueMm: isocenter,
            exportedIsocenterLpsMm: sliceCenterNiivueMmToLpsMm(isocenter, backendWorld),
            volumeFrame,
          });
        }
      } catch {
        /* volume not ready */
      }
      const form =
        (geometrySource ?? geometryBySequenceId)[sequenceId] ?? DEFAULT_SEQUENCE_GEOMETRY_FORM;
      const seq = protocolSequencesRef.current.find((s) => s.id === sequenceId);
      const options =
        seq?.uploadedFileId != null ? sequenceOptionsById[seq.uploadedFileId] : undefined;
      const acq = sequenceAcquisitionFromOptions(options);
      return buildSequenceGeometryJson({
        ...formStateToCaptureInput(form, isocenter, backendWorld, volumeFrame),
        ...(acq ? { acquisition: acq } : {}),
      });
    },
    [geometryBySequenceId, sequenceOptionsById],
  );

  const buildQueuePayload = useCallback(
    (jobName: string) => {
      const sequences = protocolSequencesRef.current.length
        ? protocolSequencesRef.current
        : protocolSequences;
      const geometryById = Object.fromEntries(
        sequences.map((s) => [s.id, captureSequenceGeometryForId(s.id)]),
      );
      const payload = buildCamrieBackendPayload({
        alias: jobName,
        taskAlias: jobName,
        previewMode: false,
        sequences: sequences.map((s) => {
          const opts =
            s.uploadedFileId != null ? sequenceOptionsById[s.uploadedFileId] : undefined;
          const source = databaseOriginals(s);
          const sourceTr = source.tr;
          const sourceTe = source.te;
          const sourceFa = source.fa;
          return {
            id: s.id,
            fileName: s.fileName ?? s.id,
            alias: s.alias,
            uploadedFileId: s.uploadedFileId,
            tr: s.tr === "-" ? sourceTr : s.tr,
            te: s.te === "-" ? sourceTe : s.te,
            fa: s.fa.length === 0 ? sourceFa : s.fa,
            sourceTr,
            sourceTe,
            sourceFa,
            type: pickSequenceOption(opts, "type"),
            version: pickSequenceOption(opts, "version"),
            fileOptions: opts,
          };
        }),
        geometryBySequenceId: geometryById,
        bodymodelFile: selectedModelZipFile,
        marieInfo: selectedMarieInfo,
        dataFiles,
      }) as any;
      const findCU = cuUnits.find((u: any) => {
        const key = String(u.computingUnitId ?? u.computing_unit_id ?? u.id ?? u.appId ?? u.name ?? "");
        return key === cuSelected;
      });
      const selectedMode = findCU?.mode ?? "";
      const computing_unit_id = (findCU?.computingUnitId ?? findCU?.computing_unit_id ?? findCU?.id ?? cuSelected) || "";
      if (computing_unit_id) {
        payload.mode = selectedMode;
        payload.computing_unit_id = String(computing_unit_id);
        if (payload.task) {
          payload.task.mode = selectedMode;
          payload.task.computing_unit_id = String(computing_unit_id);
        }
      }
      return payload;
    },
    [
      protocolSequences,
      captureSequenceGeometryForId,
      selectedModelZipFile,
      selectedMarieInfo,
      dataFiles,
      sequenceOptionsById,
      cuUnits,
      cuSelected,
    ],
  );

  /** Open Setup Preview; actual submit happens from the dialog confirm. */
  const openQueuePreview = useCallback(
    (aliasOverride?: string) => {
    if (
      protocolSequencesRef.current.length === 0 &&
      protocolSequences.length === 0
    ) {
      return;
    }
    try {
        const protocolLabel =
          aliasOverride ??
          protocolOptions.find((o) => o.value === protocol)?.label?.trim() ??
          "camrieJob";
        const suggestedAlias = protocolLabel.replace(/\s+/g, "") || "camrieJob";
        const payload = buildQueuePayload(suggestedAlias);
        setJobAlias(suggestedAlias);
        setPreviewContent(JSON.stringify(payload, null, "\t"));
      } catch (err: unknown) {
        setWarning(err instanceof Error ? err.message : "Failed to build job payload.");
        setWarningOpen(true);
      }
    },
    [protocolSequences.length, protocolOptions, protocol, buildQueuePayload],
  );

  const confirmSaveProtocol = async () => {
    const name = saveProtocolNameDraft.trim();
    if (!name) {
      setSaveProtocolError("Please enter a protocol name.");
      return;
    }
    if (/[\\/]/.test(name)) {
      setSaveProtocolError("Protocol name cannot contain / or \\.");
      return;
    }
    if (protocolOptions.some((o) => o.value && o.label.toLowerCase() === name.toLowerCase())) {
      setSaveProtocolError("A protocol with this name already exists.");
      return;
    }
    if (savingProtocolRef.current) return;

    savingProtocolRef.current = true;
    setSavingProtocol(true);
    const newId = await uploadProtocolFile(name);
    savingProtocolRef.current = false;
    setSavingProtocol(false);
    if (!newId) return;

    savedProtocolNameRef.current[protocolValue(newId)] = name;
    protocolLoadRef.current++;
    setProtocol(protocolValue(newId));
    setSaveProtocolOpen(false);
    setSaveProtocolNameDraft("");
    setSaveProtocolError("");

    if (saveProtocolResumeQueue) {
      setSaveProtocolResumeQueue(false);
      openQueuePreview(name);
    }
  };

  const cancelSaveProtocol = () => {
    const resumeQueue = saveProtocolResumeQueue;
    setSaveProtocolOpen(false);
    setSaveProtocolNameDraft("");
    setSaveProtocolError("");
    setSaveProtocolResumeQueue(false);
    if (resumeQueue) {
      openQueuePreview();
    }
  };

  const handleQueueClick = useCallback(() => {
    if (protocolSequencesRef.current.length === 0 && protocolSequences.length === 0) return;
    if (protocol.startsWith("saved-")) {
      openQueuePreview();
      return;
    }
    setQueueSaveProtocolPromptOpen(true);
  }, [protocolSequences.length, protocol, openQueuePreview]);

  const handleQueueSaveProtocolPromptConfirm = () => {
    setQueueSaveProtocolPromptOpen(false);
    setSaveProtocolError("");
    setSaveProtocolNameDraft("");
    setSaveProtocolResumeQueue(true);
    setSaveProtocolOpen(true);
  };

  const handleQueueSaveProtocolPromptCancel = () => {
    setQueueSaveProtocolPromptOpen(false);
    openQueuePreview();
  };

  const handleConfirmQueueJob = useCallback(
    async (alias: string) => {
      setQueueLoading(true);
      try {
        const payload = buildQueuePayload(alias);
        const job = {
          id: Date.now(),
          alias,
          status: "pending",
          pipeline_id: "",
          createdAt: new Date().toISOString(),
          updatedAt: "",
          setup: payload,
          files: [],
        } as any;
        const findCU = cuUnits.find((u: any) => {
          const key = String(u.computingUnitId ?? u.computing_unit_id ?? u.id ?? u.appId ?? u.name ?? "");
          return key === cuSelected;
        });
        const selectedMode = findCU?.mode ?? "";
        const computing_unit_id = (findCU?.computingUnitId ?? findCU?.computing_unit_id ?? findCU?.id ?? cuSelected) || "";
        if (computing_unit_id) {
          job.mode = selectedMode;
          job.computing_unit_id = String(computing_unit_id);
          job.setup.mode = selectedMode;
          job.setup.computing_unit_id = String(computing_unit_id);
          if (job.setup.task) {
            job.setup.task.mode = selectedMode;
            job.setup.task.computing_unit_id = String(computing_unit_id);
          }
        }
        await (dispatch(submitJobs({ jobQueue: [job] }) as any) as Promise<any>).then(
          (action: any) => {
            if (action?.error || submitJobs.rejected.match(action)) {
              const msg =
                (action.payload as any)?.error ??
                action?.error?.message ??
                "Failed to queue job.";
              throw new Error(msg);
            }
          },
        );
        setQueueSuccessOpen(true);
        setTimeout(() => dispatch(jobActions.resetSubmissionState()), 1000);
      } catch (err: any) {
        setWarning(err?.message ?? "Failed to queue job.");
        setWarningOpen(true);
        throw err;
      } finally {
        setQueueLoading(false);
      }
    },
    [buildQueuePayload, dispatch, cuUnits, cuSelected],
  );

  const patchActiveSequenceGeometry = useCallback(
    (patch: Partial<SequenceGeometryFormState>) => {
      const id = selectedProtocolSeqId;
      if (!id) return;
      setGeometryBySequenceId((prev) => ({
        ...prev,
        [id]: { ...(prev[id] ?? DEFAULT_SEQUENCE_GEOMETRY_FORM), ...patch },
      }));
    },
    [selectedProtocolSeqId],
  );

  const onBlurPhaseEncodingTriplet = useCallback(
    (lastField: FovTripletBlurredField) => {
      const rawFov = fovXMMdraft ?? sequenceFovXMM.toFixed(2);
      const rawRes = fovResXMMDraft ?? String(activeForm.fovResXMM);
      const rawPx = fovPixelsXDraft ?? String(activeForm.fovPixelsX);
      const out = resolveFovTriplet(parseFovTripletStrings(rawFov, rawRes, rawPx), lastField);
      setFovXMMdraft(null);
      setFovResXMMDraft(null);
      setFovPixelsXDraft(null);
      if (out) patchActiveSequenceGeometry({ fovPixelsX: out.fovPixels, fovResXMM: out.fovResMM });
    },
    [
      patchActiveSequenceGeometry,
      fovXMMdraft,
      fovResXMMDraft,
      fovPixelsXDraft,
      sequenceFovXMM,
      activeForm.fovResXMM,
      activeForm.fovPixelsX,
    ],
  );

  const onBlurFrequencyEncodingTriplet = useCallback(
    (lastField: FovTripletBlurredField) => {
      const rawFov = fovYMMDraft ?? sequenceFovYMM.toFixed(2);
      const rawRes = fovResYMMDraft ?? String(activeForm.fovResYMM);
      const rawPx = fovPixelsYDraft ?? String(activeForm.fovPixelsY);
      const out = resolveFovTriplet(parseFovTripletStrings(rawFov, rawRes, rawPx), lastField);
      setFovYMMDraft(null);
      setFovResYMMDraft(null);
      setFovPixelsYDraft(null);
      if (out) patchActiveSequenceGeometry({ fovPixelsY: out.fovPixels, fovResYMM: out.fovResMM });
    },
    [
      patchActiveSequenceGeometry,
      fovYMMDraft,
      fovResYMMDraft,
      fovPixelsYDraft,
      sequenceFovYMM,
      activeForm.fovResYMM,
      activeForm.fovPixelsY,
    ],
  );

  /** Alt+Ctrl+drag on FoV canvas: LR/AP only (±89.5°), about world +x / +y; Z unchanged. */
  const handleFovAngulationSetDeg = useCallback(
    (angulationLRdeg: number, angulationAPdeg: number) => {
      setFovAngulationLRdraft(null);
      setFovAngulationAPdraft(null);
      setFovAngulationZDraft(null);
      patchActiveSequenceGeometry({ angulationLRdeg, angulationAPdeg });
    },
    [patchActiveSequenceGeometry],
  );

  /** Alt+drag translation: keep offset fields in sync with the mesh (mm along +x left, +y posterior, +z head). */
  const handleFovSliceOffsetMmChange = useCallback(
    (offsetWorldMm: [number, number, number]) => {
      setSliceOffsetXMmDraft(null);
      setSliceOffsetYMmDraft(null);
      setSliceOffsetZMmDraft(null);
      const r = (v: number) => Math.round(v * 1000) / 1000;
      patchActiveSequenceGeometry({
        sliceOffsetXMM: r(offsetWorldMm[0]),
        sliceOffsetYMM: r(offsetWorldMm[1]),
        sliceOffsetZMM: r(offsetWorldMm[2]),
      });
    },
    [patchActiveSequenceGeometry],
  );

  const setupFovBoxOptions = useMemo(
    () => ({
      scale: 1,
      axialFovMm: { fovXMm: sequenceFovXMM, fovYMm: sequenceFovYMM },
      imagePrescription: {
        orientation: activeForm.orientation,
        angulationLRdeg: activeForm.angulationLRdeg,
        angulationAPdeg: activeForm.angulationAPdeg,
        angulationZDeg: activeForm.angulationZDeg,
      },
      sliceOffsetWorldMm: [
        activeForm.sliceOffsetXMM,
        activeForm.sliceOffsetYMM,
        activeForm.sliceOffsetZMM,
      ] as [number, number, number],
      axialSliceStack: {
        numSlices: Math.max(1, Math.round(activeForm.sagittalNumSlices)),
        sliceThicknessMm: Math.max(0.01, activeForm.sagittalSliceThicknessMm),
        sliceGapMm: Math.max(0, (activeForm.sagittalSliceGapPct / 100) * activeForm.sagittalSliceThicknessMm),
      },
      rgba255: [57, 255, 20, 255] as [number, number, number, number],
      opacity: fovMeshOpacity,
      name: "Axial FOV",
      fovInteractive: {
        enabled: fovInteractiveMode !== null,
        altFree: fovInteractiveMode !== null,
        onAngulationSetDeg: handleFovAngulationSetDeg,
        onSliceOffsetMmChange: handleFovSliceOffsetMmChange,
        lockAngulationLR: fovInteractiveMode === "translate" || fovInteractiveLockLR,
        lockAngulationAP: fovInteractiveMode === "translate" || fovInteractiveLockAP,
        lockTranslate: fovInteractiveMode === "angle",
      },
    }),
    [
      sequenceFovXMM,
      sequenceFovYMM,
      activeForm.orientation,
      activeForm.angulationLRdeg,
      activeForm.angulationAPdeg,
      activeForm.angulationZDeg,
      activeForm.sliceOffsetXMM,
      activeForm.sliceOffsetYMM,
      activeForm.sliceOffsetZMM,
      activeForm.sagittalNumSlices,
      activeForm.sagittalSliceThicknessMm,
      activeForm.sagittalSliceGapPct,
      fovInteractiveMode,
      fovInteractiveLockLR,
      fovInteractiveLockAP,
      fovMeshOpacity,
      handleFovAngulationSetDeg,
      handleFovSliceOffsetMmChange,
    ],
  );

  const [editingProtocolAliasId, setEditingProtocolAliasId] = useState<string | null>(null);
  const [protocolAliasDraft, setProtocolAliasDraft] = useState("");

  const startEditProtocolSeqAlias = (seq: SetupSequence) => {
    setEditingProtocolAliasId(seq.id);
    setProtocolAliasDraft(seq.alias ?? "");
  };

  const cancelEditProtocolSeqAlias = () => {
    setEditingProtocolAliasId(null);
    setProtocolAliasDraft("");
  };

  const saveProtocolSeqAlias = (seq: SetupSequence) => {
    const name = protocolAliasDraft.trim();
    if (!name) {
      warn("Please enter an alias.");
      return;
    }
    const updated = { ...seq, alias: name };
    applyProtocolSequenceUpdate(updated);
    setEditingProtocolAliasId(null);
    void persistSavedProtocol(protocolSequencesRef.current);
  };

  //-- handler for Duplicating Sequence in Protocol ---
  const handleDuplicateSequenceInProtocol = (seq: SetupSequence) => {
    // build ids that already exist in protocol + customs (avoid collisions)
    const current = protocolSequencesRef.current.length
      ? protocolSequencesRef.current
      : protocolSequences;
    const takenIds = new Set([
      ...current.map((s) => s.id),
      ...customSequences.map((s) => s.id),
      ...storageSequences.map((s) => s.id),
    ]);

    const baseId = `${seq.id}__copy`;
    let newId = baseId;
    let i = 1;
    while (takenIds.has(newId)) newId = `${baseId}${i++}`;

    const takenAliases = new Set([
      ...current.map((s) => s.alias),
      ...customSequences.map((s) => s.alias),
    ]);

    const baseAlias = `${seq.alias}_copy`;
    let newAlias = baseAlias;
    let j = 2;
    while (takenAliases.has(newAlias)) newAlias = `${baseAlias}${j++}`;

    const source = current.find((s) => s.id === seq.id) ?? seq;
    const duplicated = {
      ...source,
      id: newId,
      alias: newAlias,
      fileName: source.fileName, // keep original file name; only alias gets _copy
    };

    const idx = current.findIndex((s) => s.id === seq.id);
    const nextSequences = [...current];
    if (idx === -1) nextSequences.push(duplicated);
    else nextSequences.splice(idx + 1, 0, duplicated);

    const nextGeometry = {
      ...geometryBySequenceId,
      [newId]: { ...(geometryBySequenceId[seq.id] ?? DEFAULT_SEQUENCE_GEOMETRY_FORM) },
    };

    setCustomSequences((prev) => [...prev, duplicated]);
    protocolSequencesRef.current = nextSequences;
    setProtocolSequences(nextSequences);
    setGeometryBySequenceId(nextGeometry);
    handleSelectProtocolSequence(duplicated);
    void persistSavedProtocol(nextSequences, nextGeometry);
  };
  // --end --

  const selectedAlreadyInProtocol =
    !!selectedSequence && protocolSequences.some((s) => s.id === selectedSequence.id);

  // Enable only when selection came from dropdown/master flow AND not already in protocol.
  // (If user is just viewing items in protocol list, it's disabled.)
  const canAddToProtocol =
    !!selectedSequence && !isEditingSeq && selectedFromLibrary && !selectedFromProtocolList && !selectedAlreadyInProtocol;

  return (
    <Fragment>
      <Snackbar
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        open={warningOpen}
        autoHideDuration={7000}
        onClose={() => setWarningOpen(false)}
      >
        <Alert
          onClose={() => setWarningOpen(false)}
          severity="error"
          sx={{ width: "100%" }}
        >
          {warning}
        </Alert>
      </Snackbar>
      <Snackbar
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        open={successToastOpen}
        autoHideDuration={3000}
        onClose={() => setSuccessToastOpen(false)}
      >
        <Alert
          onClose={() => setSuccessToastOpen(false)}
          severity="success"
          sx={{ width: "100%" }}
        >
          Protocol changes saved.
        </Alert>
      </Snackbar>
      <Snackbar
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        open={queueSuccessOpen}
        autoHideDuration={4000}
        onClose={() => setQueueSuccessOpen(false)}
      >
        <Alert
          onClose={() => setQueueSuccessOpen(false)}
          severity="success"
          sx={{ width: "100%" }}
        >
          Job queued successfully.
        </Alert>
      </Snackbar>
      <Grid
        className="setup-page"
        container
        spacing={2}
        sx={{
          alignItems: "stretch",
          width: "100%",
          minWidth: 0,
          "@media (max-width:899.95px)": {
            width: "100% !important",
            marginLeft: "0 !important",
            marginRight: "0 !important",
            "& > .MuiGrid-item": {
              paddingLeft: "0 !important",
              paddingRight: "0 !important",
              maxWidth: "100%",
            },
          },
        }}
      >
      {/* Computing units selectors (Setup) */}
        <Grid item xs={12}>
          <CmrCollapse
            accordion={false}
            defaultActiveKey={[0]}
            expandIconPosition="right"
          >
            <CmrPanel key="0" header="Computing Units" className="mb-2">
            {cuLoading ? (
              <div>Loading computing units...</div>
            ) : cuError ? (
              <div style={{ color: 'red' }}>Error: {cuError}</div>
            ) : (
              <Box
                sx={{
                  maxWidth: { xs: "100%", sm: 600 },
                  width: "100%",
                  display: "flex",
                  flexDirection: { xs: "column", sm: "row" },
                  alignItems: { xs: "stretch", sm: "center" },
                  gap: 2,
                }}
              >
                <CmrLabel style={{ minWidth: 220 }}>
                Select Computing Unit:
                </CmrLabel>

                <FormControl fullWidth size="small">
                  <MuiSelect
                    value={cuSelected || ""}
                    displayEmpty
                    renderValue={(selected) => {
                      if (!selected) {
                        return <span style={{ color: "#999" }}>No computing units</span>;
                      }

                      const found = cuUnits.find((u: any) => {
                        const key = String(
                          u.computingUnitId ??
                          u.computing_unit_id ??
                          u.id ??
                          u.appId ??
                          u.name ??
                          ""
                        );
                        return key === selected;
                      });

                      if (!found) return selected;

                      const modeLabel = found.mode ?? found.mode_1 ?? found.mode_2 ?? "";
                      if (modeLabel === "mode_1") {
                        return "[mode_1] Cloud MR AWS";
                      }

                      return (
                        (modeLabel ? `[${modeLabel}] ` : "") +
                        (found.alias ??
                          found.name ??
                          found.label ??
                          found.computingUnitId ??
                          found.id ??
                          "Unknown")
                      );
                    }}
                    onChange={(e) => {
                      const val = e.target.value as string;
                      setCuSelected(val);

                      try {
                        const found = cuUnits.find((u: any) => {
                          const key = String(
                            u.computingUnitId ??
                            u.computing_unit_id ??
                            u.id ??
                            u.appId ??
                            u.name ??
                            ""
                          );
                          return key === val;
                        });

                        const mode = found?.mode ?? "";

                        dispatch(
                          // @ts-ignore
                          setupSetters.setSelectedComputingUnit({ id: val, mode })
                        );
                      } catch (err) { }
                    }}
                  >
                    {cuUnits.map((u: any, i: number) => {
                      const val = String(
                        u.computingUnitId ??
                        u.computing_unit_id ??
                        u.id ??
                        u.appId ??
                        u.name ??
                        i
                      );

                      const modeLabel = u.mode ?? u.mode_1 ?? u.mode_2 ?? "";

                      let label =
                        modeLabel === "mode_1"
                          ? "[mode_1] Cloud MR AWS"
                          : (modeLabel ? `[${modeLabel}] ` : "") +
                            (u.alias ??
                              u.name ??
                              u.label ??
                              u.computingUnitId ??
                              u.id ??
                              "Unknown");

                      return (
                        <MenuItem key={`s-all-${i}`} value={val}>
                          {label}
                        </MenuItem>
                      );
                    })}
                  </MuiSelect>
                </FormControl>

              </Box>

            )}
            </CmrPanel>

          </CmrCollapse>
        </Grid>
        <Grid item xs={12} md={5} sx={{ minWidth: 0, maxWidth: "100%" }}>
          {/* Model */}
          <CmrCollapse
            accordion={false}
            expandIconPosition="right"
            activeKey={openModelPanel}
            onChange={(keys: any) => setOpenModelPanel(keys)}
          >
            <CmrPanel key="1" header="Model" className="mb-2">
              <Row>
                <Col>
                  <Box display="flex" flexDirection="column">
                    {/* Inline row for label, upload, clear, checkbox */}
                    <Box sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" }, alignItems: { xs: "stretch", sm: "center" }, gap: 1, width: "100%", minWidth: 0 }}>
                      <CmrLabel style={{ marginRight: "10px" }}>
                        Model:
                      </CmrLabel>

                      <Box sx={{ minWidth: 0, maxWidth: "100%", "& .MuiButton-root": { maxWidth: "100%", height: "auto", whiteSpace: "normal", overflowWrap: "anywhere", textAlign: "left" } }}>
                        <CMRSelectUpload
                          fileSelection={modelFileSelection}
                          onSelected={handleModelSelected}
                          onUploaded={() => {
                            dispatch(getUploadedData() as never);
                          }}
                          chosenFile={selectedModel?.name}
                          maxCount={1}
                          preprocess={preprocessMarieModelZip}
                          uploadHandler={modelZipUploadHandler}
                          buttonText="Choose"
                          selectStyles={selectStyles}
                        />
                      </Box>

                      {marieZipLoading && (
                        <CircularProgress size={22} sx={{ color: "#1578a1" }} />
                      )}

                      {/* Clear Button */}
                      {selectedModel && (
                        <Tooltip title="Clear Selected Model">
                          <IconButton size="small" onClick={clearSelectedModel}>
                            <ClearIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </Box>
                  </Box>
                </Col>
              </Row>

              {selectedModel && (
                <Card variant="outlined" sx={{ mt: 2 }}>
                  <CardHeader
                    subheader="Model Details"
                    sx={{
                      backgroundColor: "#F7F7F9",
                      borderBottom: "1px solid #E6E6EA",
                      "& .MuiCardHeader-subheader": {
                        color: "#333"
                      }
                    }}
                  />
                  <CardContent>
                    <Grid container spacing={2} alignItems="center">
                      {/* LEFT: Image (optional preview from zip) */}
                      {selectedModel.image ? (
                        <Grid item xs={12} md={4}>
                          <Box
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              height: "100%",
                              minHeight: 220,
                            }}
                          >
                            <Box
                              component="img"
                              src={selectedModel.image}
                              alt={selectedModel.name}
                              sx={{
                                maxWidth: "100%",
                                maxHeight: 265,
                                objectFit: "contain",
                              }}
                            />
                          </Box>
                        </Grid>
                      ) : null}

                      {/* RIGHT: Details */}
                      <Grid item xs={12} md={selectedModel.image ? 8 : 12} sx={{ minWidth: 0, maxWidth: "100%" }}>
                        {/* <Typography variant="h6" sx={{ mb: 2, fontSize: "16px" }}>
                        {selectedModel.name}
                      </Typography> */}

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Object Name:</strong> {selectedModel.objectName}
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>B<sub>0</sub>:</strong> {selectedModel.b0}
                        </Typography>


                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Nucleus:</strong> {selectedModel.nucleus}
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Frequency:</strong> {selectedModel.frequency} MHz
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Resolution:</strong> {selectedModel.resolution}
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Number of Tissues:</strong> {selectedModel.numOfTissues}
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Coil:</strong> {selectedModel.coil}
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Receive Channels:</strong> {selectedModel.receiveChannels}
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>Transmit Channels:</strong> {selectedModel.transmitChannels}
                        </Typography>

                        <Typography sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
                          <strong>EM Simulator:</strong> {selectedModel.emSimulator}
                        </Typography>
                      </Grid>
                    </Grid>
                  </CardContent>
                </Card>
              )}

              {/* a simple "Proceed" button that opens the pulse sequence panel*/}
              {selectedModel && (
                <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 2 }}>
                  <CmrButton
                    variant="contained"
                    onClick={handleProceedToPulseSequence}
                  >
                    Proceed
                  </CmrButton>
                </Box>
              )}
            </CmrPanel>
          </CmrCollapse>

          <Box sx={{ pt: 2 }}>
          <CmrCollapse
            accordion={false}
            expandIconPosition="right"
            activeKey={openPulsePanel}
            onChange={(keys: any) => setOpenPulsePanel(keys)}
          >
            <CmrPanel header="Pulse Sequence and Protocol" className="mb-2">

              {/* <Typography variant="h6" sx={{ fontSize: "16px", mb: 2, }}> Pulse Sequence Selection</Typography> */}
              <Box sx={{ pt: 3, pb: 3 }}>
                <Box display="flex" flexDirection="column">


                  {/* Inline row for label, upload, clear, checkbox */}
                  <Box sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" }, alignItems: { xs: "stretch", sm: "center" }, gap: 1, width: "100%", minWidth: 0 }}>

                    <CmrLabel style={{ marginRight: "10px" }}>
                      Sequence:
                    </CmrLabel>

                    <CMRSelectUpload
                      fileSelection={sequenceFileSelection}
                      onSelected={handleSequenceSelected}
                      onUploaded={() => {
                        dispatch(getUploadedData() as never);
                      }}
                      chosenFile={selectedSequence?.fileName}
                      maxCount={1}
                      fileExtension={[".seq", ".mtrk"]}
                      uploadHandler={sequenceUploadHandler}
                      buttonText="Choose"
                      selectStyles={selectStyles}
                    />

                    {/* Clear Button */}
                    {selectedSequence && (
                      <Tooltip title="Clear Selected Sequence">
                        <IconButton size="small" onClick={clearSelectedSequence}>
                          <ClearIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}

                  </Box>
                </Box>

                {selectedSequence && (
                  <Card variant="outlined" sx={{ mt: 2 }}>
                    <CardHeader
                      subheader="Sequence Details"
                      sx={{
                        backgroundColor: "#F7F7F9",
                        borderBottom: "1px solid #E6E6EA",
                        "& .MuiCardHeader-subheader": {
                          color: "#333"
                        }
                      }}
                      action={
                        selectedSequence && canEditSelectedSequence() && (
                          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                            {!isEditingSeq ? (
                              <>
                                {isSequenceParamsEdited(selectedSequence) && (
                                  <Tooltip title="Reset TR, TE and FA to original">
                                    <IconButton
                                      aria-label="reset"
                                      disabled={savingProtocol}
                                      onClick={() => {
                                        const next = resetSequenceParams();
                                        if (next && isSavedProtocol) void persistSavedProtocol(next);
                                      }}
                                    >
                                      <RestartAltIcon />
                                    </IconButton>
                                  </Tooltip>
                                )}
                                <Tooltip title="Edit in this protocol">
                                  <IconButton aria-label="edit" onClick={startInlineEdit}>
                                    <EditIcon />
                                  </IconButton>
                                </Tooltip>
                              </>
                            ) : (
                              <>
                                <Tooltip title="Save in this protocol">
                                  <IconButton
                                    aria-label="save"
                                    disabled={savingProtocol}
                                    onClick={() => {
                                      const next = saveInlineEdit();
                                      if (next && isSavedProtocol) void persistSavedProtocol(next);
                                    }}
                                  >
                                    <SaveIcon />
                                  </IconButton>
                                </Tooltip>

                                <Tooltip title="Cancel">
                                  <IconButton aria-label="cancel" onClick={cancelInlineEdit}>
                                    <CloseIcon />
                                  </IconButton>
                                </Tooltip>
                              </>
                            )}
                          </Box>
                        )
                      }
                    />
                    <CardContent>
                      <Box textAlign="left" height="100%">
                        <Typography><strong>File Name:</strong>&nbsp;{selectedSequence.fileName ?? selectedSequence.id}</Typography>
                        {/* Alias */}
                        <Box sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" }, alignItems: { xs: "stretch", sm: "center" }, gap: 1, width: "100%", minWidth: 0 }}>
                          <Typography>
                            <strong>Alias:</strong>
                          </Typography>

                          {isEditingSeq ? (
                            <TextField
                              size="small"
                              value={editSeqDraft.alias}
                              onChange={(e) =>
                                setEditSeqDraft((d) => ({ ...d, alias: e.target.value }))
                              }
                              sx={{ width: { xs: "100%", sm: 300 }, maxWidth: "100%", mt: 1, mb: 0.5 }}
                            />
                          ) : (
                            <Typography>{selectedSequence.alias}</Typography>
                          )}
                        </Box>

                        {/* TR */}
                        <Box sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" }, alignItems: { xs: "stretch", sm: "center" }, gap: 1, width: "100%", minWidth: 0 }}>
                          <Typography>
                            <strong>TR:</strong>
                          </Typography>

                          {isEditingSeq ? (
                            <>
                              <TextField
                                type="number"
                                size="small"
                                value={editSeqDraft.tr}
                                onChange={(e) =>
                                  setEditSeqDraft((d) => ({ ...d, tr: e.target.value }))
                                }
                                inputProps={{ min: 0, step: "any" }}
                                sx={{ width: 140, mt: 1, mb: 0.5 }}
                              />
                              <Typography color="text.secondary">ms</Typography>
                            </>
                          ) : (
                            <Typography>
                              {selectedSequence.tr === "-"
                                ? "-"
                                : selectedSequence.tr.replace(/ms$/i, " ms")}
                            </Typography>
                          )}
                        </Box>

                        {/* TE */}
                        <Box sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" }, alignItems: { xs: "stretch", sm: "center" }, gap: 1, width: "100%", minWidth: 0 }}>
                          <Typography>
                            <strong>TE:</strong>
                          </Typography>

                          {isEditingSeq ? (
                            <>
                              <TextField
                                type="number"
                                size="small"
                                value={editSeqDraft.te}
                                onChange={(e) =>
                                  setEditSeqDraft((d) => ({ ...d, te: e.target.value }))
                                }
                                inputProps={{ min: 0, step: "any" }}
                                sx={{ width: 140, mt: 1, mb: 1 }}
                              />
                              <Typography color="text.secondary">ms</Typography>
                            </>
                          ) : (
                            <Typography>
                              {selectedSequence.te === "-"
                                ? "-"
                                : selectedSequence.te.replace(/ms$/i, " ms")}
                            </Typography>
                          )}
                        </Box>

                        {/* FA */}
                        <Box sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" }, alignItems: { xs: "stretch", sm: "center" }, gap: 1, width: "100%", minWidth: 0 }}>
                          <Typography>
                            <strong>FA:</strong>
                          </Typography>

                          {isEditingSeq ? (
                            <>
                              <TextField
                                size="small"
                                value={editSeqDraft.fa}
                                placeholder="e.g. 90, 180"
                                onChange={(e) =>
                                  setEditSeqDraft((d) => ({ ...d, fa: e.target.value }))
                                }
                                sx={{ width: 140, mt: 1, mb: 1 }}
                              />
                              <Typography color="text.secondary">°</Typography>
                            </>
                          ) : (
                            <Typography>
                              {selectedSequence.fa.length
                                ? `${selectedSequence.fa.join(" - ")} °`
                                : "-"}
                            </Typography>
                          )}
                        </Box>

                        <Typography>
                          <strong>FoV:</strong>&nbsp;
                          {formatSequenceFov(
                            selectedSequence.uploadedFileId != null
                              ? sequenceOptionsById[selectedSequence.uploadedFileId]
                              : undefined,
                          ) ?? "-"}
                        </Typography>
                        <Typography>
                          <strong>Matrix:</strong>&nbsp;
                          {formatSequenceMatrix(
                            selectedSequence.uploadedFileId != null
                              ? sequenceOptionsById[selectedSequence.uploadedFileId]
                              : undefined,
                          ) ?? "-"}
                        </Typography>
                        <Typography>
                          <strong>Resolution:</strong>&nbsp;
                          {formatSequenceResolution(
                            selectedSequence.uploadedFileId != null
                              ? sequenceOptionsById[selectedSequence.uploadedFileId]
                              : undefined,
                          ) ?? "-"}
                        </Typography>
                      </Box>
                    </CardContent>
                  </Card>
                )}

                {/* "Add Sequence" button (display only when selectedSequence is not null) */}
                {selectedSequence && (
                  <Box sx={{ mt: "auto", display: "flex", justifyContent: "flex-end", pt: 2 }}>
                    <CmrButton
                      variant="contained"
                      onClick={handleAddSequence}
                      disabled={!canAddToProtocol}
                    >
                      Add Sequence to Protocol
                    </CmrButton>
                  </Box>
                )}

              </Box>

              <Divider orientation="horizontal" flexItem sx={{
                mx: 0, borderColor: "rgba(0, 0, 0, 0.35)",
                borderRightWidth: 1.5,
              }} />

              <Box sx={{ pt: 3, pb: 3 }}>
                {/* Inline row for label, upload, clear, checkbox */}
                <Box
                  sx={{
                    display: "flex",
                    flexDirection: { xs: "column", sm: "row" },
                    alignItems: { xs: "stretch", sm: "center" },
                    gap: 1,
                    pb: 2,
                    width: "100%",
                    minWidth: 0,
                  }}
                >

                  <CmrLabel style={{ marginRight: "10px" }}>
                    Protocol:
                  </CmrLabel>

                  <Box sx={{ width: { xs: "100%", sm: 364 }, minWidth: 0, maxWidth: "100%" }}>
                    <Select
                      value={protocolOptions.find((o) => o.value === protocol) ?? protocolOptions[0]}
                      onChange={handleProtocolChange}
                      options={protocolOptions}
                      isSearchable={true}
                      formatOptionLabel={(option: ProtocolOption) => (
                        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                          <span>{option.label}</span>
                          {option.value.startsWith("saved-") && (
                            <Tooltip title="Delete protocol">
                              <IconButton
                                size="small"
                                onClick={(e: React.MouseEvent) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  handleDeleteProtocol(option.value);
                                }}
                                sx={{ p: 0.25, "&:hover": { backgroundColor: "rgba(0,0,0,0.04)" } }}
                              >
                                <DeleteIcon sx={{ fontSize: 16 }} />
                              </IconButton>
                            </Tooltip>
                          )}
                        </Box>
                      )}
                      styles={{
                        ...selectStyles,
                        container: (base: any) => ({ ...base, width: "100%" }),
                        singleValue: (base: any) => ({
                          ...base,
                          color: "rgba(0, 0, 0, 0.87)",
                          fontWeight: 400,
                          fontFamily: "Inter, Roboto, Helvetica, Arial, sans-serif",
                        }),
                        input: (base: any) => ({
                          ...base,
                          color: "rgba(0, 0, 0, 0.87)",
                        }),
                        placeholder: (base: any) => ({
                          ...base,
                          color: "#999",
                        }),
                      }}
                      menuPortalTarget={document.body}
                      menuPosition="fixed"
                    />
                  </Box>

                </Box>

                {protocolSequences.length === 0 ? (
                  <Typography color="text.secondary" sx={{ pt: 2 }}>
                    Add pulse sequence(s) to the protocol
                  </Typography>
                ) : (
                  <Card variant="outlined" sx={{ mt: 2 }}>
                    <CardHeader
                      subheader={
                        isEditingProtocolName ? (
                          <TextField
                            size="small"
                            value={editProtocolNameDraft}
                            onChange={(e) => {
                              setEditProtocolNameDraft(e.target.value);
                              setEditProtocolNameError("");
                            }}
                            error={!!editProtocolNameError}
                            helperText={editProtocolNameError}
                            sx={{ width: 220 }}
                            autoFocus
                          />
                        ) : (
                          protocolOptions.find((o) => o.value === protocol)?.label ?? "New Protocol"
                        )
                      }
                      action={
                        isSavedProtocol && (
                          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                            {!isEditingProtocolName ? (
                              <Tooltip title="Edit">
                                <IconButton aria-label="edit protocol" size="small" onClick={startEditProtocolName}>
                                  <EditIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            ) : (
                              <>
                                <Tooltip title="Save">
                                  <IconButton aria-label="save" size="small" onClick={saveEditProtocolName}>
                                    <SaveIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                                <Tooltip title="Cancel">
                                  <IconButton aria-label="cancel" size="small" onClick={cancelEditProtocolName}>
                                    <CloseIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                              </>
                            )}
                          </Box>
                        )
                      }
                      sx={{
                        backgroundColor: "#F7F7F9",
                        borderBottom: "1px solid #E6E6EA",
                        "& .MuiCardHeader-subheader": {
                          color: "#333"
                        }
                      }}
                    />
                    <CardContent>
                      <Box display="flex" flexDirection="column" gap={1}>
                        {
                          protocolSequences.map((seq) => {
                            const isActive = selectedProtocolSeqId === seq.id;

                            return (
                              <Box
                                key={seq.id}
                                onClick={() => handleSelectProtocolSequence(seq)}
                                sx={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 1,
                                  px: 1,
                                  py: 0.75,
                                  borderRadius: 1,
                                  cursor: "pointer",
                                  border: isActive ? "1px solid #1578A1" : "1px solid transparent",
                                  backgroundColor: isActive ? "#E3F1F6" : "transparent",
                                  "&:hover": {
                                    backgroundColor: isActive ? "#E3F1F6" : "rgba(0,0,0,0.04)",
                                  },
                                }}
                              >
                                {/* <Checkbox
                                size="small"
                                checked={!!protocolChecked[seq.id]}
                                onChange={(e) => {
                                  e.stopPropagation(); // don't select row when checking
                                  toggleProtocolChecked(seq.id);
                                }}
                                sx={{
                                  p: 0,
                                  mr: 0.5,
                                  "&.Mui-checked": { color: "#1578A1 !important" },
                                }}
                              /> */}

                                {editingProtocolAliasId === seq.id ? (
                                  <TextField
                                    size="small"
                                    value={protocolAliasDraft}
                                    autoFocus
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => setProtocolAliasDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        saveProtocolSeqAlias(seq);
                                      }
                                      if (e.key === "Escape") {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        cancelEditProtocolSeqAlias();
                                      }
                                    }}
                                    sx={{ flex: 1, minWidth: 0 }}
                                  />
                                ) : (
                                  <Typography sx={{ flex: 1, minWidth: 0 }} noWrap>
                                    {seq.alias}
                                  </Typography>
                                )}

                                {editingProtocolAliasId === seq.id ? (
                                  <>
                                    <Tooltip title="Save alias">
                                      <IconButton
                                        size="small"
                                        disabled={savingProtocol}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          saveProtocolSeqAlias(seq);
                                        }}
                                        sx={{ ml: 0.5 }}
                                      >
                                        <SaveIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                    <Tooltip title="Cancel">
                                      <IconButton
                                        size="small"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          cancelEditProtocolSeqAlias();
                                        }}
                                      >
                                        <CloseIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                  </>
                                ) : (
                                  <Tooltip title="Edit alias">
                                    <IconButton
                                      size="small"
                                      disabled={savingProtocol}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        startEditProtocolSeqAlias(seq);
                                      }}
                                      sx={{ ml: 0.5 }}
                                    >
                                      <EditIcon fontSize="small" />
                                    </IconButton>
                                  </Tooltip>
                                )}

                                <Tooltip title="Duplicate">
                                  <IconButton
                                    size="small"
                                    disabled={savingProtocol}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDuplicateSequenceInProtocol(seq);
                                    }}
                                    sx={{ ml: 0.5 }}
                                  >
                                    <ContentCopyIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>

                                <IconButton
                                  size="small"
                                  disabled={savingProtocol}
                                  onClick={(e) => {
                                    e.stopPropagation(); // don't select row when deleting
                                    handleRemoveSequenceFromProtocol(seq.id);
                                  }}
                                  sx={{ ml: 0.5 }}
                                >
                                  <DeleteIcon fontSize="small" />
                                </IconButton>

                              </Box>
                            );
                          })
                        }
                      </Box>
                    </CardContent>
                    <CardActions sx={{
                      borderTop: "1px solid #E6E6EA",
                      px: 2,
                      py: 2,
                    }}>
                      <Box
                        sx={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 1.5,
                          width: "100%",
                        }}
                      >
                        <Box
                          sx={{
                            display: "flex",
                            flexDirection: { xs: "column", sm: "row" },
                            gap: 1.5,
                            width: "100%",
                          }}
                        >
                          <CmrButton
                            variant="contained"
                            color="error"
                            onClick={handleDeleteCheckedSequences}
                            disabled={protocolSequences.length === 0}
                            sx={{ flex: 1, width: "100%" }}
                          >
                            Delete
                          </CmrButton>

                          <CmrButton
                            variant="contained"
                            onClick={handleSaveProtocolClick}
                            sx={{ flex: 1, width: "100%" }}
                            disabled={protocolSequences.length === 0}
                            aria-label="Save protocol"
                          >
                            Save Protocol
                          </CmrButton>

                          <CmrButton
                            variant="contained"
                            onClick={handleQueueClick}
                            sx={{ flex: 1, width: "100%", }}
                            disabled={protocolSequences.length === 0 || queueLoading}
                          >
                            {queueLoading ? "Queuing…" : "Queue Job"}
                          </CmrButton>
                        </Box>
                        {previewContent && (
                          <SetupPreview
                            previewContent={previewContent}
                            alias={jobAlias}
                            developer={developer}
                            setAlias={(event) => {
                              setJobAlias((event.target as HTMLInputElement).value);
                            }}
                            edit={() => {}}
                            handleClose={() => setPreviewContent(undefined)}
                            queue={handleConfirmQueueJob}
                          />
                        )}
                      </Box>
                    </CardActions>
                  </Card>
                )}
              </Box>

            </CmrPanel>

          </CmrCollapse>
          </Box>
        </Grid>

        <Grid item xs={12} md={7} sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, maxWidth: '100%' }}>
          {/* Field of View - NiiVue viewer (same as Results) */}
          {Object.keys(availableVolumes).length > 0 ? (
            <CmrCollapse activeKey={openFieldofViewPanel}>
              <CmrPanel header="Field of View">
                <Box
                  sx={{
                    pb: 2,
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.25,
                    width: "100%",
                    maxWidth: "100%",
                    minWidth: 0,
                    boxSizing: "border-box",
                    px: 1,
                  }}
                >
                  <Box
                    sx={{
                      display: "flex",
                      flexDirection: "column",
                      width: "100%",
                      maxWidth: "100%",
                      minWidth: 0,
                      boxSizing: "border-box",
                    }}
                  >
                    {protocolSequences.length === 0 ? (
                      <Typography variant="body2" color="text.secondary">
                        Add sequences to the protocol to set slice selection and FoV per sequence
                      </Typography>
                    ) : !selectedProtocolSeqId ? (
                      <Typography variant="body2" color="text.secondary">
                        Select a sequence in the protocol to set slice selection and FoV per sequence
                      </Typography>
                    ) : (
                      <>
                        <Typography variant="body2" color="text.secondary">
                          Editing:{" "}
                          <strong>
                            {protocolSequences.find((s) => s.id === viewerSequenceId)?.alias ?? "-"}
                          </strong>
                        </Typography>
                        <Box sx={{ marginTop: 1 }}>
                      <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                       Slice Orientation 
                      </Typography>
                      <Box sx={{ ...setupMobileFieldRowSx, gap: 1 }}>
                        <FormControl size="small" sx={{ minWidth: { xs: 0, sm: 220 }, width: { xs: "100%", sm: "auto" }, maxWidth: "100%", flex: { xs: 1, sm: "0 0 auto" } }} disabled={protocolSequences.length === 0}>
                          <InputLabel id="fov-orientation-label">Slice Orientation</InputLabel>
                          <MuiSelect
                            labelId="fov-orientation-label"
                            label="Slice Orientation"
                            value={activeForm.orientation}
                            onChange={(e) => {
                              const next = e.target.value as FovPlaneOrientation;
                              patchActiveSequenceGeometry({
                                orientation: next,
                                phaseEncodingDirection: activeForm.phaseEncodingDirection
                                  ? clampEncodingDirectionToOrientation(next, activeForm.phaseEncodingDirection)
                                  : null,
                                frequencyEncodingDirection: activeForm.frequencyEncodingDirection
                                  ? clampEncodingDirectionToOrientation(next, activeForm.frequencyEncodingDirection)
                                  : null,
                              });
                            }}
                          >
                            <MenuItem value="axial">Axial</MenuItem>
                            <MenuItem value="sagittal">Sagittal</MenuItem>
                            <MenuItem value="coronal">Coronal</MenuItem>
                          </MuiSelect>
                        </FormControl>
                      </Box>
                    </Box>
                    <Box sx={{ marginTop: FOV_GEOMETRY_SECTION_MARGIN_TOP }}>
                      <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                        Spin Factor
                      </Typography>
                      <Box sx={{ ...setupMobileFieldRowSx }}>
                        <TextField
                          label="Spin Factor"
                          type="text"
                          size="small"
                          disabled={protocolSequences.length === 0}
                          value={spinFactorDraft !== null ? spinFactorDraft : String(activeForm.spinFactor)}
                          onFocus={() => setSpinFactorDraft(String(activeForm.spinFactor))}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, "");
                            if (digits === "") {
                              setSpinFactorDraft("");
                              return;
                            }
                            const n = parseInt(digits, 10);
                            if (!Number.isFinite(n)) return;
                            // Allow typing toward a valid 1–10 value (e.g. clear then "10").
                            if (n > 10) {
                              setSpinFactorDraft("10");
                              return;
                            }
                            setSpinFactorDraft(String(n));
                          }}
                          onBlur={() => {
                            const raw = spinFactorDraft ?? String(activeForm.spinFactor);
                            const n = parseInt(raw, 10);
                            patchActiveSequenceGeometry({
                              spinFactor: clampSpinFactor(Number.isFinite(n) ? n : activeForm.spinFactor),
                            });
                            setSpinFactorDraft(null);
                          }}
                          inputProps={{
                            inputMode: "numeric",
                            pattern: "[0-9]*",
                            maxLength: 2,
                          }}
                          sx={{ minWidth: 220 }}
                        />
                      </Box>
                    </Box>
                    {SHOW_PHASE_FREQUENCY_ENCODING && (
                    <Box
                      sx={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "0.75rem",
                        marginTop: FOV_GEOMETRY_SECTION_MARGIN_TOP,
                      }}
                    >
                      <Box>
                        <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                          Phase Encoding
                        </Typography>
                        <Box sx={encodingFieldRowSx}>
                          <TextField
                            label="FoV (mm)"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={fovXMMdraft !== null ? fovXMMdraft : sequenceFovXMM}
                            onFocus={() => setFovXMMdraft((d) => d ?? String(sequenceFovXMM))}
                            onChange={(e) => setFovXMMdraft(e.target.value)}
                            onBlur={() => onBlurPhaseEncodingTriplet("fovMm")}
                            inputProps={{ step: "any" }}
                            sx={encodingFovFieldSx}
                          />
                          <TextField
                            label="Resolution (mm/pixel)"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={fovResXMMDraft !== null ? fovResXMMDraft : activeForm.fovResXMM}
                            onFocus={() => setFovResXMMDraft((d) => d ?? String(activeForm.fovResXMM))}
                            onChange={(e) => setFovResXMMDraft(e.target.value)}
                            onBlur={() => onBlurPhaseEncodingTriplet("res")}
                            inputProps={{ step: "any" }}
                            sx={encodingTripletFieldSx}
                          />
                          <TextField
                            label="Number of pixels"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={fovPixelsXDraft !== null ? fovPixelsXDraft : activeForm.fovPixelsX}
                            onFocus={() => setFovPixelsXDraft((d) => d ?? String(activeForm.fovPixelsX))}
                            onChange={(e) => setFovPixelsXDraft(e.target.value)}
                            onBlur={() => onBlurPhaseEncodingTriplet("pixels")}
                            inputProps={{ step: "any" }}
                            sx={encodingTripletFieldSx}
                          />
                          <Box sx={encodingDirectionWrapSx}>
                            <FormControl size="small" sx={encodingDirectionControlSx} disabled={protocolSequences.length === 0}>
                              <InputLabel id="fov-phase-encoding-direction-label" shrink>Direction</InputLabel>
                              <MuiSelect
                                labelId="fov-phase-encoding-direction-label"
                                label="Direction"
                                displayEmpty
                                sx={encodingDirectionSelectSx}
                                value={activeForm.phaseEncodingDirection ?? ""}
                                onChange={(e) => {
                                  const next = e.target.value as EncodingDirectionId;
                                  const conflictsWithFreq =
                                    activeForm.frequencyEncodingDirection !== null &&
                                    areEncodingDirectionsOnSameAnatomicalAxis(next, activeForm.frequencyEncodingDirection);
                                  patchActiveSequenceGeometry({
                                    phaseEncodingDirection: next,
                                    ...(conflictsWithFreq ? { frequencyEncodingDirection: null } : {}),
                                  });
                                }}
                              >
                                <MenuItem value="" disabled sx={{ fontStyle: "italic", color: "text.secondary" }}>
                                  Select
                                </MenuItem>
                                {encodingDirectionChoices.map((opt) => (
                                  <MenuItem key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </MenuItem>
                                ))}
                              </MuiSelect>
                            </FormControl>
                            <Tooltip title="Phase encoding axis">
                              <span>
                                <IconButton
                                  size="small"
                                  aria-label="About phase encoding direction"
                                  disabled={protocolSequences.length === 0}
                                  tabIndex={protocolSequences.length === 0 ? -1 : 0}
                                  sx={{ color: "text.secondary", mb: 0.25, flexShrink: 0 }}
                                >
                                  <InfoOutlinedIcon fontSize="small" />
                                </IconButton>
                              </span>
                            </Tooltip>
                          </Box>
                        </Box>
                      </Box>
                      <Box>
                        <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                          Frequency Encoding
                        </Typography>
                        <Box sx={encodingFieldRowSx}>
                          <TextField
                            label="FoV (mm)"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={fovYMMDraft !== null ? fovYMMDraft : sequenceFovYMM}
                            onFocus={() => setFovYMMDraft((d) => d ?? String(sequenceFovYMM))}
                            onChange={(e) => setFovYMMDraft(e.target.value)}
                            onBlur={() => onBlurFrequencyEncodingTriplet("fovMm")}
                            inputProps={{ step: "any" }}
                            sx={encodingFovFieldSx}
                          />
                          <TextField
                            label="Resolution (mm/pixel)"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={fovResYMMDraft !== null ? fovResYMMDraft : activeForm.fovResYMM}
                            onFocus={() => setFovResYMMDraft((d) => d ?? String(activeForm.fovResYMM))}
                            onChange={(e) => setFovResYMMDraft(e.target.value)}
                            onBlur={() => onBlurFrequencyEncodingTriplet("res")}
                            inputProps={{ step: "any" }}
                            sx={encodingTripletFieldSx}
                          />
                          <TextField
                            label="Number of pixels"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={fovPixelsYDraft !== null ? fovPixelsYDraft : activeForm.fovPixelsY}
                            onFocus={() => setFovPixelsYDraft((d) => d ?? String(activeForm.fovPixelsY))}
                            onChange={(e) => setFovPixelsYDraft(e.target.value)}
                            onBlur={() => onBlurFrequencyEncodingTriplet("pixels")}
                            inputProps={{ step: "any" }}
                            sx={encodingTripletFieldSx}
                          />
                          <Box sx={encodingDirectionWrapSx}>
                            <FormControl size="small" sx={encodingDirectionControlSx} disabled={protocolSequences.length === 0}>
                              <InputLabel id="fov-frequency-encoding-direction-label" shrink>Direction</InputLabel>
                              <MuiSelect
                                labelId="fov-frequency-encoding-direction-label"
                                label="Direction"
                                displayEmpty
                                sx={encodingDirectionSelectSx}
                                value={activeForm.frequencyEncodingDirection ?? ""}
                                onChange={(e) => {
                                  const next = e.target.value as EncodingDirectionId;
                                  const conflictsWithPhase =
                                    activeForm.phaseEncodingDirection !== null &&
                                    areEncodingDirectionsOnSameAnatomicalAxis(next, activeForm.phaseEncodingDirection);
                                  patchActiveSequenceGeometry({
                                    frequencyEncodingDirection: next,
                                    ...(conflictsWithPhase ? { phaseEncodingDirection: null } : {}),
                                  });
                                }}
                              >
                                <MenuItem value="" disabled sx={{ fontStyle: "italic", color: "text.secondary" }}>
                                  Select
                                </MenuItem>
                                {encodingDirectionChoices.map((opt) => (
                                  <MenuItem key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </MenuItem>
                                ))}
                              </MuiSelect>
                            </FormControl>
                            <Tooltip title="Frequency encoding axis">
                              <span>
                                <IconButton
                                  size="small"
                                  aria-label="About frequency encoding direction"
                                  disabled={protocolSequences.length === 0}
                                  tabIndex={protocolSequences.length === 0 ? -1 : 0}
                                  sx={{ color: "text.secondary", mb: 0.25, flexShrink: 0 }}
                                >
                                  <InfoOutlinedIcon fontSize="small" />
                                </IconButton>
                              </span>
                            </Tooltip>
                          </Box>
                        </Box>
                      </Box>
                    </Box>
                    )}
                    {isFovTranslationAngulationDesktop ? (
                    <Box
                      sx={{
                        marginTop: FOV_GEOMETRY_SECTION_MARGIN_TOP,
                        display: "flex",
                        flexDirection: "row",
                        gap: 0,
                        alignItems: "flex-start",
                        width: "100%",
                      }}
                    >
                      <Box sx={{ flex: "1 1 0", minWidth: 0 }}>
                      <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                        Translation
                      </Typography>
                      <Box
                        sx={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 1.5,
                          width: "100%",
                          maxWidth: "100%",
                          minWidth: 0,
                          boxSizing: "border-box",
                          mb: 2,
                        }}
                      >
                        {(
                          [
                            { label: "X", draft: sliceOffsetXMmDraft, setDraft: setSliceOffsetXMmDraft, committed: activeForm.sliceOffsetXMM, field: "sliceOffsetXMM" as const },
                            { label: "Y", draft: sliceOffsetYMmDraft, setDraft: setSliceOffsetYMmDraft, committed: activeForm.sliceOffsetYMM, field: "sliceOffsetYMM" as const },
                            { label: "Z", draft: sliceOffsetZMmDraft, setDraft: setSliceOffsetZMmDraft, committed: activeForm.sliceOffsetZMM, field: "sliceOffsetZMM" as const },
                          ] as const
                        ).map(({ label, draft, setDraft, committed, field }) => (
                          <Box
                            key={label}
                            sx={{
                              display: "flex",
                              flexDirection: { xs: "column", sm: "row" },
                              alignItems: { xs: "stretch", sm: "center" },
                              flexWrap: "nowrap",
                              gap: 1.5,
                              width: "100%",
                              maxWidth: "100%",
                              minWidth: 0,
                              boxSizing: "border-box",
                            }}
                          >
                            <Typography
                              variant="body2"
                              component="div"
                              sx={{
                                flexShrink: 0,
                                boxSizing: "border-box",
                                width: { xs: "100%", ...FOV_OFFSET_LABEL_COL_WIDTH_PX },
                                minWidth: { xs: 0, ...FOV_OFFSET_LABEL_COL_WIDTH_PX },
                                maxWidth: { xs: "100%", ...FOV_OFFSET_LABEL_COL_WIDTH_PX },
                                pr: { sm: 0.5 },
                                lineHeight: 1.35,
                              }}
                            >
                              {label}:
                            </Typography>
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: { xs: "flex-start", sm: "space-between" },
                                gap: { xs: 1.5, sm: 2 },
                                flex: "1 1 0",
                                flexWrap: "wrap",
                                minWidth: 0,
                                width: { xs: "100%", sm: "auto" },
                                maxWidth: "100%",
                                boxSizing: "border-box",
                              }}
                            >
                              <Slider
                                size="medium"
                                disabled={protocolSequences.length === 0}
                                value={committed}
                                min={FOV_OFFSET_MM_MIN}
                                max={FOV_OFFSET_MM_MAX}
                                step={0.5}
                                valueLabelDisplay="auto"
                                valueLabelFormat={(v) => `${v} mm`}
                                getAriaValueText={(v) => `${v} mm`}
                                onChange={(_, v) => {
                                  const num = typeof v === "number" ? v : v[0];
                                  setDraft(null);
                                  patchActiveSequenceGeometry({ [field]: num });
                                }}
                                sx={FOV_ROW_SLIDER_SX}
                              />
                              <Box
                                sx={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 1.5,
                                  flexShrink: 0,
                                  flexWrap: "wrap",
                                  minWidth: 0,
                                }}
                              >
                                <TextField
                                  type="text"
                                  inputMode="decimal"
                                  size="small"
                                  disabled={protocolSequences.length === 0}
                                  value={draft !== null ? draft : String(committed)}
                                  onFocus={() => setDraft(String(committed))}
                                  onChange={(e) => setDraft(e.target.value)}
                                  onBlur={() => {
                                    patchActiveSequenceGeometry({
                                      [field]: commitSignedMm(draft ?? "", committed),
                                    });
                                    setDraft(null);
                                  }}
                                  sx={{ width: FOV_GEOMETRY_TRANSLATION_INPUT_WIDTH_PX, flexShrink: 0, mr: 0 }}
                                  InputProps={{
                                    endAdornment: (
                                      <InputAdornment position="end" sx={{ ml: 0.5 }}>
                                        mm
                                      </InputAdornment>
                                    ),
                                  }}
                                />
                              </Box>
                            </Box>
                          </Box>
                        ))}
                      </Box>
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "flex-start",
                          alignItems: "center",
                          gap: 1,
                          width: "100%",
                          mt: 1,
                        }}
                      >
                        <Tooltip title="Place the slice group center back on the volume isocenter">
                          <span>
                            <CmrButton
                              variant="outlined"
                              size="small"
                              disabled={!nv?.volumes?.[0]}
                              onClick={() => {
                                patchActiveSequenceGeometry({
                                  sliceOffsetXMM: 0,
                                  sliceOffsetYMM: 0,
                                  sliceOffsetZMM: 0,
                                });
                                try {
                                  resetFovSliceTranslation(nv);
                                } catch {
                                  /* volume not ready */
                                }
                              }}
                              sx={{ whiteSpace: "nowrap" }}
                            >
                              Reset Translation
                            </CmrButton>
                          </span>
                        </Tooltip>
                        <Tooltip
                          title="Slice offset from volume isocenter (mm) for the central slice of the stack. LR (left-right): +x toward left. AP (anterior-posterior): +y toward posterior. FH (foot-head): +z toward head. Patient-fixed frame, head-first."
                          placement="bottom"
                        >
                          <span>
                            <IconButton
                              size="small"
                              aria-label="About slice offset from isocenter"
                              disabled={protocolSequences.length === 0}
                              tabIndex={protocolSequences.length === 0 ? -1 : 0}
                              sx={{ color: "text.secondary" }}
                            >
                              <InfoOutlinedIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </Box>
                      </Box>
                      <Divider
                        orientation="vertical"
                        flexItem
                        sx={{
                          display: { xs: "none", lg: "block" },
                          mx: 3,
                          borderColor: "rgba(0, 0, 0, 0.35)",
                          borderRightWidth: 1.5,
                        }}
                      />
                      <Divider
                        sx={{
                          display: { xs: "block", lg: "none" },
                          width: "100%",
                          my: 2,
                          borderColor: "rgba(0, 0, 0, 0.35)",
                          borderBottomWidth: 1.5,
                        }}
                      />
                      <Box sx={{ flex: "1 1 0", minWidth: 0 }}>
                      <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                        Rotation
                      </Typography>
                      <Box
                        sx={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 1.5,
                          width: "100%",
                          maxWidth: "100%",
                          minWidth: 0,
                          boxSizing: "border-box",
                        }}
                      >
                        {fovAngleRows.map((row, index) => {
                          const isLr = row.axisKey === "lr";
                          const committedDeg = isLr
                            ? activeForm.angulationLRdeg
                            : activeForm.angulationAPdeg;
                          return (
                            <Box
                              key={`${row.axisKey}-${index}`}
                              sx={{
                                display: "flex",
                                flexDirection: { xs: "column", sm: "row" },
                                alignItems: { xs: "stretch", sm: "center" },
                                flexWrap: "nowrap",
                                gap: 1.5,
                                width: "100%",
                                maxWidth: "100%",
                                minWidth: 0,
                                boxSizing: "border-box",
                              }}
                            >
                              <Typography
                                variant="body2"
                                component="div"
                                sx={{
                                  flexShrink: 0,
                                  boxSizing: "border-box",
                                  width: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                  minWidth: { xs: 0, ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                  maxWidth: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                  pr: { sm: 0.5 },
                                  lineHeight: 1.35,
                                }}
                              >
                                {row.label}:
                              </Typography>
                              <Box
                                sx={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: { xs: "flex-start", sm: "space-between" },
                                  gap: { xs: 1.5, sm: 2 },
                                  flex: "1 1 0",
                                  flexWrap: "wrap",
                                  minWidth: 0,
                                  width: { xs: "100%", sm: "auto" },
                                  maxWidth: "100%",
                                  boxSizing: "border-box",
                                }}
                              >
                                <Slider
                                  size="medium"
                                  disabled={protocolSequences.length === 0}
                                  value={committedDeg}
                                  min={FOV_ANGULATION_DEG_MIN}
                                  max={FOV_ANGULATION_DEG_MAX}
                                  step={0.1}
                                  valueLabelDisplay="auto"
                                  valueLabelFormat={(v) => `${v}°`}
                                  getAriaValueText={(v) => `${v} degrees`}
                                  onChange={(_, v) => {
                                    const num = typeof v === "number" ? v : v[0];
                                    if (isLr) {
                                      setFovAngulationLRdraft(null);
                                      patchActiveSequenceGeometry({ angulationLRdeg: num });
                                    } else {
                                      setFovAngulationAPdraft(null);
                                      patchActiveSequenceGeometry({ angulationAPdeg: num });
                                    }
                                  }}
                                  sx={FOV_ROW_SLIDER_SX}
                                />
                                <Box
                                  sx={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 1.5,
                                    flexShrink: 0,
                                    flexWrap: "wrap",
                                    minWidth: 0,
                                  }}
                                >
                                  <TextField
                                    type="text"
                                    inputMode="decimal"
                                    size="small"
                                    disabled={protocolSequences.length === 0}
                                    value={
                                      isLr
                                        ? fovAngulationLRdraft !== null
                                          ? fovAngulationLRdraft
                                          : String(committedDeg)
                                        : fovAngulationAPdraft !== null
                                          ? fovAngulationAPdraft
                                          : String(committedDeg)
                                    }
                                    onFocus={() =>
                                      isLr
                                        ? setFovAngulationLRdraft(String(activeForm.angulationLRdeg))
                                        : setFovAngulationAPdraft(String(activeForm.angulationAPdeg))
                                    }
                                    onChange={(e) =>
                                      isLr
                                        ? setFovAngulationLRdraft(e.target.value)
                                        : setFovAngulationAPdraft(e.target.value)
                                    }
                                    onBlur={() => {
                                      if (isLr) {
                                        patchActiveSequenceGeometry({
                                          angulationLRdeg: commitAngulationDeg(
                                            fovAngulationLRdraft ?? "",
                                            activeForm.angulationLRdeg,
                                          ),
                                        });
                                        setFovAngulationLRdraft(null);
                                      } else {
                                        patchActiveSequenceGeometry({
                                          angulationAPdeg: commitAngulationDeg(
                                            fovAngulationAPdraft ?? "",
                                            activeForm.angulationAPdeg,
                                          ),
                                        });
                                        setFovAngulationAPdraft(null);
                                      }
                                    }}
                                    sx={{ width: FOV_GEOMETRY_NUMERIC_INPUT_WIDTH_PX, flexShrink: 0 }}
                                    InputProps={{
                                      endAdornment: (
                                        <InputAdornment position="end">°</InputAdornment>
                                      ),
                                    }}
                                  />
                                  {/* TEMP: rotation Lock checkboxes - restore when needed
                                  <Box sx={{ "& .MuiFormControlLabel-root": { margin: 0 } }}>
                                    <CmrCheckbox
                                      id={isLr ? "fov-lock-lr-angulation" : "fov-lock-ap-angulation"}
                                      checked={isLr ? fovInteractiveLockLR : fovInteractiveLockAP}
                                      checkedColor="#1578A1"
                                      disabled={protocolSequences.length === 0}
                                      onChange={(e) =>
                                        isLr
                                          ? setFovInteractiveLockLR(e.target.checked)
                                          : setFovInteractiveLockAP(e.target.checked)
                                      }
                                    >
                                      Lock
                                    </CmrCheckbox>
                                  </Box>
                                  */}
                                </Box>
                              </Box>
                            </Box>
                          );
                        })}
                        <Box
                          sx={{
                            display: "flex",
                            flexDirection: { xs: "column", sm: "row" },
                            alignItems: { xs: "stretch", sm: "center" },
                            flexWrap: "nowrap",
                            gap: 1.5,
                            width: "100%",
                            maxWidth: "100%",
                            minWidth: 0,
                            boxSizing: "border-box",
                          }}
                        >
                          <Box
                            sx={{
                              flexShrink: 0,
                              boxSizing: "border-box",
                              width: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                              minWidth: { xs: 0, ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                              maxWidth: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                              pr: { sm: 0.5 },
                              lineHeight: 1.35,
                              display: "flex",
                              alignItems: "center",
                              alignSelf: { xs: "stretch", sm: "center" },
                              gap: 0.5,
                            }}
                          >
                            <Typography variant="body2" component="div">
                              Z:
                            </Typography>
                          </Box>
                          <Box
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: { xs: "flex-start", sm: "space-between" },
                              gap: { xs: 1.5, sm: 2 },
                              flex: "1 1 0",
                              flexWrap: "wrap",
                              minWidth: 0,
                              width: { xs: "100%", sm: "auto" },
                              maxWidth: "100%",
                              boxSizing: "border-box",
                            }}
                          >
                            <Slider
                              size="medium"
                              disabled={protocolSequences.length === 0 || fovInteractiveLockZ}
                              value={activeForm.angulationZDeg}
                              min={FOV_Z_ANGULATION_DEG_MIN}
                              max={FOV_Z_ANGULATION_DEG_MAX}
                              step={0.1}
                              valueLabelDisplay="auto"
                              valueLabelFormat={(v) => `${v}°`}
                              getAriaValueText={(v) => `${v} degrees`}
                              onChange={(_, v) => {
                                const num = typeof v === "number" ? v : v[0];
                                setFovAngulationZDraft(null);
                                patchActiveSequenceGeometry({ angulationZDeg: num });
                              }}
                              sx={FOV_ROW_SLIDER_SX}
                            />
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                gap: 1.5,
                                flexShrink: 0,
                                flexWrap: "wrap",
                                minWidth: 0,
                              }}
                            >
                              <TextField
                                type="text"
                                inputMode="decimal"
                                size="small"
                                disabled={protocolSequences.length === 0 || fovInteractiveLockZ}
                                value={
                                  fovAngulationZDraft !== null
                                    ? fovAngulationZDraft
                                    : String(activeForm.angulationZDeg)
                                }
                                onFocus={() =>
                                  setFovAngulationZDraft(String(activeForm.angulationZDeg))
                                }
                                onChange={(e) => setFovAngulationZDraft(e.target.value)}
                                onBlur={() => {
                                  patchActiveSequenceGeometry({
                                    angulationZDeg: commitAngulationZDeg(
                                      fovAngulationZDraft ?? "",
                                      activeForm.angulationZDeg,
                                    ),
                                  });
                                  setFovAngulationZDraft(null);
                                }}
                                sx={{ width: FOV_GEOMETRY_NUMERIC_INPUT_WIDTH_PX, flexShrink: 0 }}
                                InputProps={{
                                  endAdornment: (
                                    <InputAdornment position="end">°</InputAdornment>
                                  ),
                                }}
                              />
                              {/* TEMP: rotation Z Lock - restore when needed
                              <Box sx={{ "& .MuiFormControlLabel-root": { margin: 0 } }}>
                                <CmrCheckbox
                                  id="fov-lock-z-angulation"
                                  checked={fovInteractiveLockZ}
                                  checkedColor="#1578A1"
                                  disabled={protocolSequences.length === 0}
                                  onChange={(e) => setFovInteractiveLockZ(e.target.checked)}
                                >
                                  Lock
                                </CmrCheckbox>
                              </Box>
                              */}
                            </Box>
                          </Box>
                        </Box>
                      </Box>
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "flex-start",
                          alignItems: "center",
                          gap: 1,
                          width: "100%",
                          mt: 1,
                        }}
                      >
                        <Tooltip title="Set rotation angles back to zero">
                          <span>
                            <CmrButton
                              variant="outlined"
                              size="small"
                              disabled={!nv?.volumes?.[0]}
                              onClick={() => {
                                setFovAngulationLRdraft(null);
                                setFovAngulationAPdraft(null);
                                setFovAngulationZDraft(null);
                                patchActiveSequenceGeometry({
                                  angulationLRdeg: 0,
                                  angulationAPdeg: 0,
                                  angulationZDeg: 0,
                                });
                              }}
                              sx={{ whiteSpace: "nowrap" }}
                            >
                              Reset Rotation
                            </CmrButton>
                          </span>
                        </Tooltip>
                      </Box>
                      </Box>
                    </Box>
                    ) : (
                    <Box
                      sx={{
                        marginTop: FOV_GEOMETRY_SECTION_MARGIN_TOP,
                        width: "100%",
                        maxWidth: "100%",
                        minWidth: 0,
                        boxSizing: "border-box",
                      }}
                    >
                      <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                        Translation
                      </Typography>
                      <Box
                        sx={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 1.5,
                          width: "100%",
                          maxWidth: "100%",
                          minWidth: 0,
                          boxSizing: "border-box",
                          mb: 2,
                        }}
                      >
                        {(
                          [
                            { label: "X", draft: sliceOffsetXMmDraft, setDraft: setSliceOffsetXMmDraft, committed: activeForm.sliceOffsetXMM, field: "sliceOffsetXMM" as const },
                            { label: "Y", draft: sliceOffsetYMmDraft, setDraft: setSliceOffsetYMmDraft, committed: activeForm.sliceOffsetYMM, field: "sliceOffsetYMM" as const },
                            { label: "Z", draft: sliceOffsetZMmDraft, setDraft: setSliceOffsetZMmDraft, committed: activeForm.sliceOffsetZMM, field: "sliceOffsetZMM" as const },
                          ] as const
                        ).map(({ label, draft, setDraft, committed, field }) => (
                          <Box
                            key={label}
                            sx={{
                              display: "flex",
                              flexDirection: { xs: "column", sm: "row" },
                              alignItems: { xs: "stretch", sm: "center" },
                              flexWrap: "nowrap",
                              gap: 1.5,
                              width: "100%",
                              maxWidth: "100%",
                              minWidth: 0,
                              boxSizing: "border-box",
                            }}
                          >
                            <Typography
                              variant="body2"
                              component="div"
                              sx={{
                                flexShrink: 0,
                                boxSizing: "border-box",
                                width: { xs: "100%", ...FOV_OFFSET_LABEL_COL_STACKED_PX },
                                minWidth: { xs: 0, ...FOV_OFFSET_LABEL_COL_STACKED_PX },
                                maxWidth: { xs: "100%", ...FOV_OFFSET_LABEL_COL_STACKED_PX },
                                pr: { sm: 0.5 },
                                lineHeight: 1.35,
                              }}
                            >
                              {label}:
                            </Typography>
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: { xs: "flex-start", sm: "space-between" },
                                gap: { xs: 1.5, sm: 2 },
                                flex: "1 1 0",
                                flexWrap: "wrap",
                                minWidth: 0,
                                width: { xs: "100%", sm: "auto" },
                                maxWidth: "100%",
                                boxSizing: "border-box",
                              }}
                            >
                              <Slider
                                size="medium"
                                disabled={protocolSequences.length === 0}
                                value={committed}
                                min={FOV_OFFSET_MM_MIN}
                                max={FOV_OFFSET_MM_MAX}
                                step={0.5}
                                valueLabelDisplay="auto"
                                valueLabelFormat={(v) => `${v} mm`}
                                getAriaValueText={(v) => `${v} mm`}
                                onChange={(_, v) => {
                                  const num = typeof v === "number" ? v : v[0];
                                  setDraft(null);
                                  patchActiveSequenceGeometry({ [field]: num });
                                }}
                                sx={FOV_STACKED_SLIDER_SX}
                              />
                              <Box
                                sx={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 1.5,
                                  flexShrink: 0,
                                  flexWrap: "wrap",
                                  minWidth: 0,
                                }}
                              >
                                <TextField
                                  type="text"
                                  inputMode="decimal"
                                  size="small"
                                  disabled={protocolSequences.length === 0}
                                  value={draft !== null ? draft : String(committed)}
                                  onFocus={() => setDraft(String(committed))}
                                  onChange={(e) => setDraft(e.target.value)}
                                  onBlur={() => {
                                    patchActiveSequenceGeometry({
                                      [field]: commitSignedMm(draft ?? "", committed),
                                    });
                                    setDraft(null);
                                  }}
                                  sx={{ width: FOV_GEOMETRY_TRANSLATION_INPUT_WIDTH_PX, flexShrink: 0 }}
                                  InputProps={{
                                    endAdornment: (
                                      <InputAdornment position="end">mm</InputAdornment>
                                    ),
                                  }}
                                />
                              </Box>
                            </Box>
                          </Box>
                        ))}
                      </Box>
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "flex-start",
                          alignItems: "center",
                          gap: 1,
                          width: "100%",
                          mt: 1,
                        }}
                      >
                        <Tooltip title="Place the slice group center back on the volume isocenter">
                          <span>
                            <CmrButton
                              variant="outlined"
                              size="small"
                              disabled={!nv?.volumes?.[0]}
                              onClick={() => {
                                patchActiveSequenceGeometry({
                                  sliceOffsetXMM: 0,
                                  sliceOffsetYMM: 0,
                                  sliceOffsetZMM: 0,
                                });
                                try {
                                  resetFovSliceTranslation(nv);
                                } catch {
                                  /* volume not ready */
                                }
                              }}
                              sx={{ whiteSpace: "nowrap" }}
                            >
                              Reset Translation
                            </CmrButton>
                          </span>
                        </Tooltip>
                        <Tooltip
                          title="Slice offset from volume isocenter (mm) for the central slice of the stack. LR (left-right): +x toward left. AP (anterior-posterior): +y toward posterior. FH (foot-head): +z toward head. Patient-fixed frame, head-first."
                          placement="bottom"
                        >
                          <span>
                            <IconButton
                              size="small"
                              aria-label="About slice offset from isocenter"
                              disabled={protocolSequences.length === 0}
                              tabIndex={protocolSequences.length === 0 ? -1 : 0}
                              sx={{ color: "text.secondary" }}
                            >
                              <InfoOutlinedIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </Box>
                      <Box
                        sx={{
                          marginTop: FOV_GEOMETRY_SECTION_MARGIN_TOP,
                          width: "100%",
                          maxWidth: "100%",
                          minWidth: 0,
                          boxSizing: "border-box",
                        }}
                      >
                        <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                          Rotation
                        </Typography>
                        <Box
                          sx={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 1.5,
                            width: "100%",
                            maxWidth: "100%",
                            minWidth: 0,
                            boxSizing: "border-box",
                          }}
                        >
                          {fovAngleRows.map((row, index) => {
                            const isLr = row.axisKey === "lr";
                            const committedDeg = isLr
                              ? activeForm.angulationLRdeg
                              : activeForm.angulationAPdeg;
                            return (
                              <Box
                                key={`${row.axisKey}-${index}`}
                                sx={{
                                  display: "flex",
                                  flexDirection: { xs: "column", sm: "row" },
                                  alignItems: { xs: "stretch", sm: "center" },
                                  flexWrap: "nowrap",
                                  gap: 1.5,
                                  width: "100%",
                                  maxWidth: "100%",
                                  minWidth: 0,
                                  boxSizing: "border-box",
                                }}
                              >
                                <Typography
                                  variant="body2"
                                  component="div"
                                  sx={{
                                    flexShrink: 0,
                                    boxSizing: "border-box",
                                    width: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                    minWidth: { xs: 0, ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                    maxWidth: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                    pr: { sm: 0.5 },
                                    lineHeight: 1.35,
                                  }}
                                >
                                  {row.label}:
                                </Typography>
                                <Box
                                  sx={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: { xs: "flex-start", sm: "space-between" },
                                    gap: { xs: 1.5, sm: 2 },
                                    flex: "1 1 0",
                                    flexWrap: "wrap",
                                    minWidth: 0,
                                    width: { xs: "100%", sm: "auto" },
                                    maxWidth: "100%",
                                    boxSizing: "border-box",
                                  }}
                                >
                                  <Slider
                                    size="medium"
                                    disabled={protocolSequences.length === 0}
                                    value={committedDeg}
                                    min={FOV_ANGULATION_DEG_MIN}
                                    max={FOV_ANGULATION_DEG_MAX}
                                    step={0.1}
                                    valueLabelDisplay="auto"
                                    valueLabelFormat={(v) => `${v}°`}
                                    getAriaValueText={(v) => `${v} degrees`}
                                    onChange={(_, v) => {
                                      const num = typeof v === "number" ? v : v[0];
                                      if (isLr) {
                                        setFovAngulationLRdraft(null);
                                        patchActiveSequenceGeometry({ angulationLRdeg: num });
                                      } else {
                                        setFovAngulationAPdraft(null);
                                        patchActiveSequenceGeometry({ angulationAPdeg: num });
                                      }
                                    }}
                                    sx={FOV_STACKED_SLIDER_SX}
                                  />
                                  <Box
                                    sx={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 1.5,
                                      flexShrink: 0,
                                      flexWrap: "wrap",
                                      minWidth: 0,
                                    }}
                                  >
                                    <TextField
                                      type="text"
                                      inputMode="decimal"
                                      size="small"
                                      disabled={protocolSequences.length === 0}
                                      value={
                                        isLr
                                          ? fovAngulationLRdraft !== null
                                            ? fovAngulationLRdraft
                                            : String(committedDeg)
                                          : fovAngulationAPdraft !== null
                                            ? fovAngulationAPdraft
                                            : String(committedDeg)
                                      }
                                      onFocus={() =>
                                        isLr
                                          ? setFovAngulationLRdraft(String(activeForm.angulationLRdeg))
                                          : setFovAngulationAPdraft(String(activeForm.angulationAPdeg))
                                      }
                                      onChange={(e) =>
                                        isLr
                                          ? setFovAngulationLRdraft(e.target.value)
                                          : setFovAngulationAPdraft(e.target.value)
                                      }
                                      onBlur={() => {
                                        if (isLr) {
                                          patchActiveSequenceGeometry({
                                            angulationLRdeg: commitAngulationDeg(
                                              fovAngulationLRdraft ?? "",
                                              activeForm.angulationLRdeg,
                                            ),
                                          });
                                          setFovAngulationLRdraft(null);
                                        } else {
                                          patchActiveSequenceGeometry({
                                            angulationAPdeg: commitAngulationDeg(
                                              fovAngulationAPdraft ?? "",
                                              activeForm.angulationAPdeg,
                                            ),
                                          });
                                          setFovAngulationAPdraft(null);
                                        }
                                      }}
                                      sx={{ width: FOV_GEOMETRY_NUMERIC_INPUT_WIDTH_PX, flexShrink: 0 }}
                                      InputProps={{
                                        endAdornment: (
                                          <InputAdornment position="end">°</InputAdornment>
                                        ),
                                      }}
                                    />
                                    {/* TEMP: rotation Lock checkboxes (stacked) - restore when needed
                                    <Box sx={{ "& .MuiFormControlLabel-root": { margin: 0 } }}>
                                      <CmrCheckbox
                                        id={isLr ? "fov-lock-lr-angulation" : "fov-lock-ap-angulation"}
                                        checked={isLr ? fovInteractiveLockLR : fovInteractiveLockAP}
                                        checkedColor="#1578A1"
                                        disabled={protocolSequences.length === 0}
                                        onChange={(e) =>
                                          isLr
                                            ? setFovInteractiveLockLR(e.target.checked)
                                            : setFovInteractiveLockAP(e.target.checked)
                                        }
                                      >
                                        Lock
                                      </CmrCheckbox>
                                    </Box>
                                    */}
                                  </Box>
                                </Box>
                              </Box>
                            );
                          })}
                          <Box
                            sx={{
                              display: "flex",
                              flexDirection: { xs: "column", sm: "row" },
                              alignItems: { xs: "stretch", sm: "center" },
                              flexWrap: "nowrap",
                              gap: 1.5,
                              width: "100%",
                              maxWidth: "100%",
                              minWidth: 0,
                              boxSizing: "border-box",
                            }}
                          >
                            <Box
                              sx={{
                                flexShrink: 0,
                                boxSizing: "border-box",
                                width: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                minWidth: { xs: 0, ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                maxWidth: { xs: "100%", ...FOV_ANGLE_LABEL_COL_WIDTH_PX },
                                pr: { sm: 0.5 },
                                lineHeight: 1.35,
                                display: "flex",
                                alignItems: "center",
                                gap: 0.5,
                              }}
                            >
                              <Typography variant="body2" component="div">
                                Z:
                              </Typography>
                            </Box>
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: { xs: "flex-start", sm: "space-between" },
                                gap: { xs: 1.5, sm: 2 },
                                flex: "1 1 0",
                                flexWrap: "wrap",
                                minWidth: 0,
                                width: { xs: "100%", sm: "auto" },
                                maxWidth: "100%",
                                boxSizing: "border-box",
                              }}
                            >
                              <Slider
                                size="medium"
                                disabled={protocolSequences.length === 0 || fovInteractiveLockZ}
                                value={activeForm.angulationZDeg}
                                min={FOV_Z_ANGULATION_DEG_MIN}
                                max={FOV_Z_ANGULATION_DEG_MAX}
                                step={0.1}
                                valueLabelDisplay="auto"
                                valueLabelFormat={(v) => `${v}°`}
                                getAriaValueText={(v) => `${v} degrees`}
                                onChange={(_, v) => {
                                  const num = typeof v === "number" ? v : v[0];
                                  setFovAngulationZDraft(null);
                                  patchActiveSequenceGeometry({ angulationZDeg: num });
                                }}
                                sx={FOV_STACKED_SLIDER_SX}
                              />
                              <Box
                                sx={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 1.5,
                                  flexShrink: 0,
                                  flexWrap: "wrap",
                                  minWidth: 0,
                                }}
                              >
                                <TextField
                                  type="text"
                                  inputMode="decimal"
                                  size="small"
                                  disabled={protocolSequences.length === 0 || fovInteractiveLockZ}
                                  value={
                                    fovAngulationZDraft !== null
                                      ? fovAngulationZDraft
                                      : String(activeForm.angulationZDeg)
                                  }
                                  onFocus={() =>
                                    setFovAngulationZDraft(String(activeForm.angulationZDeg))
                                  }
                                  onChange={(e) => setFovAngulationZDraft(e.target.value)}
                                  onBlur={() => {
                                    patchActiveSequenceGeometry({
                                      angulationZDeg: commitAngulationZDeg(
                                        fovAngulationZDraft ?? "",
                                        activeForm.angulationZDeg,
                                      ),
                                    });
                                    setFovAngulationZDraft(null);
                                  }}
                                  sx={{ width: FOV_GEOMETRY_NUMERIC_INPUT_WIDTH_PX, flexShrink: 0 }}
                                  InputProps={{
                                    endAdornment: (
                                      <InputAdornment position="end">°</InputAdornment>
                                    ),
                                  }}
                                />
                                {/* TEMP: rotation Z Lock (stacked) - restore when needed
                                <Box sx={{ "& .MuiFormControlLabel-root": { margin: 0 } }}>
                                  <CmrCheckbox
                                    id="fov-lock-z-angulation"
                                    checked={fovInteractiveLockZ}
                                    checkedColor="#1578A1"
                                    disabled={protocolSequences.length === 0}
                                    onChange={(e) => setFovInteractiveLockZ(e.target.checked)}
                                  >
                                    Lock
                                  </CmrCheckbox>
                                </Box>
                                */}
                              </Box>
                            </Box>
                          </Box>
                        </Box>
                      </Box>
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "flex-start",
                          alignItems: "center",
                          gap: 1,
                          width: "100%",
                          mt: 1,
                        }}
                      >
                        <Tooltip title="Set LR, AP, and Z rotation angles back to zero">
                          <span>
                            <CmrButton
                              variant="outlined"
                              size="small"
                              disabled={!nv?.volumes?.[0]}
                              onClick={() => {
                                setFovAngulationLRdraft(null);
                                setFovAngulationAPdraft(null);
                                setFovAngulationZDraft(null);
                                patchActiveSequenceGeometry({
                                  angulationLRdeg: 0,
                                  angulationAPdeg: 0,
                                  angulationZDeg: 0,
                                });
                              }}
                              sx={{ whiteSpace: "nowrap" }}
                            >
                              Reset Rotation
                            </CmrButton>
                          </span>
                        </Tooltip>
                      </Box>
                    </Box>
                    )}
                    <Box
                      sx={{
                        marginTop: FOV_GEOMETRY_SECTION_MARGIN_TOP,
                        display: "flex",
                        flexDirection: { xs: "column", sm: "row" },
                        flexWrap: "wrap",
                        alignItems: { xs: "stretch", sm: "flex-end" },
                        gap: { xs: 2, sm: 2 },
                        columnGap: { sm: 2 },
                        rowGap: 1.5,
                        width: "100%",
                      }}
                    >
                      <Box sx={{ flex: { xs: "1 1 100%", sm: "0 1 auto" }, minWidth: 0 }}>
                        <Box sx={{ ...setupMobileFieldRowSx, gap: 1 }}>
                          <TextField
                            label="Number of slices"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={
                              sagittalNumSlicesDraft !== null
                                ? sagittalNumSlicesDraft
                                : activeForm.sagittalNumSlices
                            }
                            onFocus={() => setSagittalNumSlicesDraft(String(activeForm.sagittalNumSlices))}
                            onChange={(e) => setSagittalNumSlicesDraft(e.target.value)}
                            onBlur={() => {
                              patchActiveSequenceGeometry({
                                sagittalNumSlices: commitSliceCount(
                                  sagittalNumSlicesDraft ?? "",
                                  activeForm.sagittalNumSlices,
                                ),
                              });
                              setSagittalNumSlicesDraft(null);
                            }}
                            inputProps={{ step: "any" }}
                            sx={{ width: FOV_PARALLEL_RANGES_FIELD_WIDTH_PX }}
                          />
                          <TextField
                            label="Slice thickness (mm)"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={
                              sagittalThicknessDraft !== null
                                ? sagittalThicknessDraft
                                : activeForm.sagittalSliceThicknessMm
                            }
                            onFocus={() => setSagittalThicknessDraft(String(activeForm.sagittalSliceThicknessMm))}
                            onChange={(e) => setSagittalThicknessDraft(e.target.value)}
                            onBlur={() => {
                              patchActiveSequenceGeometry({
                                sagittalSliceThicknessMm: commitFovResMm(
                                  sagittalThicknessDraft ?? "",
                                  activeForm.sagittalSliceThicknessMm,
                                ),
                              });
                              setSagittalThicknessDraft(null);
                            }}
                            inputProps={{ step: "any" }}
                            sx={{ width: FOV_PARALLEL_RANGES_THICKNESS_FIELD_WIDTH_PX }}
                          />
                          <TextField
                            label="Slice gap (%)"
                            type="number"
                            size="small"
                            disabled={protocolSequences.length === 0}
                            value={sagittalGapDraft !== null ? sagittalGapDraft : activeForm.sagittalSliceGapPct}
                            onFocus={() => setSagittalGapDraft(String(activeForm.sagittalSliceGapPct))}
                            onChange={(e) => setSagittalGapDraft(e.target.value)}
                            onBlur={() => {
                              patchActiveSequenceGeometry({
                                sagittalSliceGapPct: commitNonNegMm(
                                  sagittalGapDraft ?? "",
                                  activeForm.sagittalSliceGapPct,
                                ),
                              });
                              setSagittalGapDraft(null);
                            }}
                            inputProps={{ step: "any" }}
                            sx={{ width: FOV_PARALLEL_RANGES_FIELD_WIDTH_PX }}
                          />
                        </Box>
                      </Box>
                      <Box
                        sx={{
                          flex: { xs: "1 1 100%", sm: "1 1 0" },
                          minWidth: { xs: 0, sm: 120 },
                          width: { xs: "100%", sm: "auto" },
                        }}
                      >
                        <Typography variant="subtitle2" sx={{ mb: 0.75, fontWeight: 600 }}>
                          Opacity
                        </Typography>
                        <Box
                          sx={{
                            display: "flex",
                            alignItems: "center",
                            gap: 1,
                            width: "100%",
                            minWidth: 0,
                          }}
                        >
                          <Slider
                            size="medium"
                            value={fovMeshOpacity}
                            min={0}
                            max={1}
                            step={0.01}
                            valueLabelDisplay="auto"
                            valueLabelFormat={(v) => `${Math.round(v * 100)}%`}
                            getAriaValueText={(v) => `${Math.round(v * 100)}%`}
                            onChange={(_, v) => setFovMeshOpacity(typeof v === "number" ? v : v[0])}
                            sx={{
                              flex: "1 1 0",
                              minWidth: 0,
                              color: "#1578A1",
                              mx: 0,
                              "& .MuiSlider-thumb": { color: "#1578A1" },
                              "& .MuiSlider-track": { color: "#1578A1" },
                            }}
                          />
                          <Typography
                            variant="body2"
                            sx={{ flexShrink: 0, minWidth: "2.5rem", color: "text.secondary", textAlign: "right" }}
                          >
                            {Math.round(fovMeshOpacity * 100)}%
                          </Typography>
                        </Box>
                      </Box>
                    </Box>
                      </>
                    )}
                  </Box>
                  {selectedProtocolSeqId ? (
                <Divider orientation="horizontal" flexItem sx={{
                  mx: 0, mb: 1, mt: 4, borderColor: "rgba(0, 0, 0, 0.35)",
                  borderRightWidth: 1.5,
                }} />
                  ) : null}
                </Box>

                {visible ? (
                <NiiVue
                  niis={setupNiis}
                  availableMeshes={availableMeshes}
                  warn={warn}
                  setWarning={setWarning}
                  setWarningOpen={setWarningOpen}
                  setSelectedVolume={setSelectedVolume}
                  selectedVolume={selectedVolume}
                  key="setup-niivue"
                  rois={[]}
                  pipelineID="setup"
                  saveROICallback={() => { }}
                  accessToken={accessToken ?? ""}
                  showFovBoundingBox={Boolean(selectedProtocolSeqId) && showFieldOfViewOverlay}
                  showFovSlicesToggle={Boolean(selectedProtocolSeqId)}
                  showFovSlices={showFieldOfViewOverlay}
                  onShowFovSlicesChange={setShowFieldOfViewOverlay}
                  fovBoxOptions={setupFovBoxOptions}
                  onDragModeChange={(mode: string) => {
                    if (mode === "translate-slice") setFovInteractiveMode("translate");
                    else if (mode === "angle-slice") setFovInteractiveMode("angle");
                    else setFovInteractiveMode(null);
                  }}
                // initialSliceType="sagittal"
                />
                ) : null}
              </CmrPanel>
            </CmrCollapse>
          ) : (
            <Box
              sx={{
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                color: "rgba(0,0,0,0.4)",
                minHeight: 200,
                fontStyle: "italic",
              }}
            >
              Select model to display
            </Box>
          )}
        </Grid>
      </Grid>

      {/* Save Protocol Dialog */}
      <Dialog
        open={saveProtocolOpen}
        onClose={cancelSaveProtocol}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Save Protocol</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            label="Protocol name"
            fullWidth
            variant="outlined"
            value={saveProtocolNameDraft}
            onChange={(e) => setSaveProtocolNameDraft(e.target.value)}
            error={!!saveProtocolError}
            helperText={saveProtocolError}
            onKeyDown={(e) => {
              if (e.key === "Enter") confirmSaveProtocol();
            }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <CmrButton variant="outlined" onClick={cancelSaveProtocol}>
            Do Not Save
          </CmrButton>
          <CmrButton variant="contained" onClick={confirmSaveProtocol}>
            Save
          </CmrButton>
        </DialogActions>
      </Dialog>

      <CmrConfirmation
        name="Save Protocol Before Queuing?"
        message="Would you like to save this protocol before queuing the job?"
        color="primary"
        open={queueSaveProtocolPromptOpen}
        setOpen={setQueueSaveProtocolPromptOpen}
        confirmCallback={handleQueueSaveProtocolPromptConfirm}
        cancelCallback={handleQueueSaveProtocolPromptCancel}
        cancellable={true}
        width={450}
      />
    </Fragment>
  );
};

export default Setup;
