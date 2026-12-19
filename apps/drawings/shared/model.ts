/** What the server and the page both know about drawings and how they differ. */

/** [left, bottom, right, top], in the drawing's own units, y up. */
export type Box = [number, number, number, number];

export type Kind = "line" | "circle" | "arc" | "ellipse" | "poly" | "spline" | "text" | "dim" | "insert" | "hatch" | "solid" | "point";

/** A text to draw. `ax`: 0 start, 1 middle, 2 end. `ay`: 0 baseline, 1 middle, 2 top, 3 bottom. */
export interface Label {
  x: number;
  y: number;
  /** height */
  h: number;
  /** degrees, counter-clockwise */
  r: number;
  s: string;
  ax: 0 | 1 | 2;
  ay: 0 | 1 | 2 | 3;
}

/** One part of a drawing as the page draws it. */
export interface Shape {
  /** its DWG handle, the same in each revision of one file */
  h: string;
  k: Kind;
  layer: string;
  /** an SVG path in drawing units, y up */
  d: string;
  t?: Label[];
  /** filled, such as an arrowhead or a solid hatch */
  fill?: string;
  box: Box;
  /** what it is, such as "Circle Ø12" */
  label: string;
}

/** The same with what is compared, only on the server. */
export interface Part extends Shape {
  /** its geometry as numbers and words */
  g: (number | string)[];
  /** where it is: the centre of a circle, the start of a text, the lower left corner of an outline */
  at: [number, number];
  /** its size or wording, such as "Ø12" or "240 × 140" */
  value: string;
}

/** Goes up when the parser learns more, so old files are read again and the page asks for them anew. */
export const PARSER = 3;

/** A layer of a drawing, as its layer table has it. */
export interface Layer {
  name: string;
  /** the AutoCAD colour number, 1 to 255; 7 is black on white and white on black */
  aci: number;
  /** as #rrggbb */
  color: string;
  /** empty when the file doesn't say, as libredwg reads some DWG files */
  lineType: string;
  /** neither off nor frozen */
  on: boolean;
  /** how many parts of the drawing are on it */
  parts: number;
}

export interface Parsed {
  v: number;
  parts: Part[];
  /** the layers that have parts, and those that don't but are in the table */
  layers: Layer[];
  box: Box;
  /** what wasn't drawn, by DWG type */
  skipped: Record<string, number>;
  /** the drawing has more parts than are shown */
  cut?: number;
  units?: string;
}

/** One uploaded file of a comparison. */
export interface Drawing {
  id: string;
  /** the file name */
  file: string;
  /** what it is called here, such as "Variant A" */
  label: string;
  size: number;
  count: number;
  box: Box;
  skipped: Record<string, number>;
  cut?: number;
  units?: string;
  added: string;
}

export interface Meta {
  id: string;
  name: string;
  created: string;
  updated: string;
  /** the drawing the others are compared with */
  base: string | null;
  drawings: Drawing[];
}

export type ChangeKind = "added" | "removed" | "changed";
export interface Change {
  /** for the page, unique in the comparison */
  key: string;
  kind: ChangeKind;
  text: string;
  layer: string;
  box: Box;
  /** handles in the base */
  base: string[];
  /** handles in the other drawing */
  other: string[];
  /** the layer it was on in the base, when it is on another now */
  fromLayer?: string;
  /** the same for each drawing that changes the same part of the base, or adds the same part */
  row: string;
  /** "layers" for a layer itself: added, removed, turned off, given another colour */
  group: "shapes" | "dims" | "notes" | "layers";
  /** what kind of part, such as Circle */
  part: string;
  /** where it is in the base, or where it was added */
  where: string;
  /** its size or words in the base; empty when it is new */
  before: string;
  /** what this drawing made of it, such as "Ø45" or "Removed" */
  after: string;
  /** lines that go with it, such as centre lines */
  lines?: number;
}
/** One drawing's shapes and layers, for the page. */
export interface Drawn {
  shapes: Shape[];
  layers: Layer[];
}

export interface Compared {
  drawing: string;
  /** how many parts are the same in both */
  same: number;
  changes: Change[];
}

export const COLORS = { added: "#1f6fe0", removed: "#e0362b" } as const;
