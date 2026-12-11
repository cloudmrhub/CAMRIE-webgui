import React from "react";
import {
  Box,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Typography,
} from "@mui/material";
import ArrowRightIcon from "@mui/icons-material/ArrowRight";
import { useAppSelector } from "../../features/hooks";
import {
  ENCODING_DIRECTION_OPTIONS,
  type EncodingDirectionId,
  type SequenceGeometryJson,
} from "../../common/utilities/sequenceGeometry";
import type { FovPlaneOrientation } from "../../common/utilities/fovBoundingBoxMesh";

type CamrieSimulation = {
  b0?: number;
  n_threads?: number;
  parallel_slices?: number;
  use_gpu?: boolean;
  apply_hamming?: boolean;
  isochromat_method?: string[] | string;
};

type CamrieOptionsBlob = {
  sequences?: Array<{
    alias?: string;
    file?: { options?: { filename?: string } };
    geometry?: SequenceGeometryJson;
  }>;
  bodymodel?: { options?: { filename?: string } };
  simulation?: CamrieSimulation;
  /** Older jobs. Used only when `simulation` is absent. */
  marie_inputs?: { b0?: number };
  output?: {
    matlab?: boolean;
  };
};

const ACCENT = "#1578A1";

const DIRECTION_FALLBACK_LABELS: Record<EncodingDirectionId, string> = {
  left: "Right - Left",
  right: "Left - Right",
  posterior: "Anterior - Posterior",
  anterior: "Posterior - Anterior",
  down: "Head - Feet",
  up: "Feet - Head",
};

function formatValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

function capitalize(text: string): string {
  return text.length ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function directionLabel(
  orientation: FovPlaneOrientation | undefined,
  direction: EncodingDirectionId | undefined,
): string {
  if (!direction) return "—";
  if (orientation && ENCODING_DIRECTION_OPTIONS[orientation]) {
    const match = ENCODING_DIRECTION_OPTIONS[orientation].find(
      (opt) => opt.value === direction,
    );
    if (match) return match.label;
  }
  return DIRECTION_FALLBACK_LABELS[direction] ?? direction;
}

/**
 * `loadResult` stores UNZIP `headers.options` on `activeJob.setup.task`.
 * CAMRIE result zips put sequences/bodymodel/simulation at that level;
 * submitted jobs may nest them under `task.options`. Normalize both.
 */
function getCamrieOptions(task: any): CamrieOptionsBlob | null {
  if (!task || typeof task !== "object") return null;
  if (Array.isArray(task.sequences)) return task as CamrieOptionsBlob;
  if (task.options && Array.isArray(task.options.sequences)) {
    return task.options as CamrieOptionsBlob;
  }
  return null;
}

function getOutputSettings(task: any, options: CamrieOptionsBlob | null) {
  return (
    options?.output ??
    task?.output ??
    (task?.options && !Array.isArray(task.options.sequences)
      ? task.options.output
      : undefined)
  );
}

const label = (text: string) => (
  <Box component="span" sx={{ color: ACCENT, fontWeight: 600 }}>
    {text}
  </Box>
);

const Item = ({ children, nested = false }: { children: React.ReactNode; nested?: boolean }) => (
  <ListItem sx={{ py: 0.25, px: 0, pl: nested ? 4 : 0 }}>
    <ListItemIcon sx={{ minWidth: 28 }}>
      <ArrowRightIcon sx={{ color: ACCENT }} />
    </ListItemIcon>
    <ListItemText
      primary={<Typography sx={{ fontSize: 16 }}>{children}</Typography>}
    />
  </ListItem>
);

const SectionTitle = ({ children }: { children: React.ReactNode }) => (
  <Typography
    sx={{
      mt: 3,
      mb: 0.75,
      pt: 1,
      fontWeight: 600,
      fontSize: "16px",
      color: ACCENT,
    }}
  >
    {children}
  </Typography>
);

export const SetupInspection = () => {
  const activeJob = useAppSelector((state) => state.result.activeJob);
  const task = activeJob?.setup?.task;
  const options = getCamrieOptions(task);
  const output = getOutputSettings(task, options);
  const sequences = options?.sequences ?? [];
  const simulation = options?.simulation;
  const b0 = simulation?.b0 ?? options?.marie_inputs?.b0;
  const bodymodelFilename = options?.bodymodel?.options?.filename;
  const jobAlias =
    activeJob?.alias ||
    task?.alias ||
    (typeof task?.options?.alias === "string" ? task.options.alias : undefined);

  if (!options) {
    return (
      <Box
        sx={{
          display: "flex",
          justifyContent: "center",
          color: "rgba(0,0,0,0.4)",
        }}
      >
        No job settings found in this result
      </Box>
    );
  }

  return (
    <Box>
      <List sx={{ py: 0 }}>
        <Item>
          {label("Job Alias:")} {formatValue(jobAlias)}
        </Item>
        {output?.matlab != null && (
          <Item>
            {label("MATLAB Output:")} {formatValue(output.matlab)}
          </Item>
        )}

        <SectionTitle>Body Model</SectionTitle>
        <Item>
          {label("Body Model File:")} {formatValue(bodymodelFilename)}
        </Item>

        {(simulation || b0 != null) && (
          <>
            <SectionTitle>Simulation</SectionTitle>
            <Item>
              <Box component="span" sx={{ color: ACCENT, fontWeight: 600 }}>
                B<sub>0</sub>:
              </Box>{" "}
              {b0 == null ? "—" : <>{formatValue(b0)} T</>}
            </Item>
          </>
        )}

        <SectionTitle>
          Pulse Sequences ({sequences.length})
        </SectionTitle>
        {sequences.length === 0 && (
          <Item>{label("Sequences:")} None</Item>
        )}
        {sequences.map((seq, index) => {
          const geometry = seq.geometry;
          const ui = geometry?.ui;
          const orientation = ui?.orientation;
          const matrix = geometry?.matrix;
          const fovMm = geometry?.fov_mm;
          const slice = geometry?.slice;
          const offset = ui?.slice_offset_mm ?? ui?.prescription_offset_mm;
          const zRot = ui?.angulation_z_deg ?? ui?.angulation_slice_deg;
          const resX =
            matrix?.[0] && fovMm?.[0] != null
              ? Number((fovMm[0] / matrix[0]).toFixed(4))
              : undefined;
          const resY =
            matrix?.[1] && fovMm?.[1] != null
              ? Number((fovMm[1] / matrix[1]).toFixed(4))
              : undefined;

          return (
            <Box key={`${seq.alias ?? "seq"}-${index}`} sx={{ mb: 1 }}>
              <Item>
                {label(`Sequence ${index + 1}:`)}{" "}
                {formatValue(seq.alias || `Sequence ${index + 1}`)}
              </Item>
              <Item nested>
                {label("Sequence File:")}{" "}
                {formatValue(seq.file?.options?.filename)}
              </Item>
              {ui && (
                <>
                  <Item nested>
                    {label("Slice Orientation:")}{" "}
                    {orientation ? capitalize(orientation) : "—"}
                  </Item>
                  <Item nested>
                    {label("Phase Encoding Direction:")}{" "}
                    {directionLabel(orientation, ui.phase_encoding_direction)}
                  </Item>
                  <Item nested>
                    {label("Frequency Encoding Direction:")}{" "}
                    {directionLabel(orientation, ui.frequency_encoding_direction)}
                  </Item>
                </>
              )}
              <Item nested>
                {label("FoV:")}{" "}
                {fovMm?.[0] != null && fovMm?.[1] != null ? (
                  <>
                    {fovMm[0]} × {fovMm[1]} mm<sup>2</sup>
                  </>
                ) : (
                  "—"
                )}
              </Item>
              <Item nested>
                {label("Matrix:")}{" "}
                {matrix?.[0] != null && matrix?.[1] != null
                  ? `${matrix[0]} × ${matrix[1]}`
                  : "—"}
              </Item>
              <Item nested>
                {label("Resolution:")}{" "}
                {resX != null && resY != null ? (
                  <>
                    {resX} × {resY} mm<sup>2</sup>
                  </>
                ) : (
                  "—"
                )}
              </Item>
              <Item nested>
                {label("Number of Slices:")} {formatValue(slice?.num_slices)}
              </Item>
              <Item nested>
                {label("Slice Thickness:")}{" "}
                {slice?.thickness_mm == null ? "—" : <>{formatValue(slice.thickness_mm)} mm</>}
              </Item>
              <Item nested>
                {label("Slice Gap:")}{" "}
                {slice?.gap_mm == null ? "—" : <>{formatValue(slice.gap_mm)} mm</>}
              </Item>
              {ui && (
                <>
                  <Item nested>
                    {label("Translation Offset X / Y / Z (mm):")}{" "}
                    {formatValue(offset)}
                  </Item>
                  <Item nested>
                    {label("Angulation LR / AP / Z (deg):")}{" "}
                    {formatValue(ui.angulation_lr_deg)} /{" "}
                    {formatValue(ui.angulation_ap_deg)} / {formatValue(zRot)}
                  </Item>
                </>
              )}
              {geometry?.isocenter_mm != null && (
                <Item nested>
                  {label("Isocenter (mm):")} {formatValue(geometry.isocenter_mm)}
                </Item>
              )}
            </Box>
          );
        })}
      </List>
    </Box>
  );
};
