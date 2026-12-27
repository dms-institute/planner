import {
  DAY_HOURS as DAY,
  STEPS_COLUMN,
  privateRoadmapBlocks,
  roadmapBlockStatus,
  roadmapBlockTitle,
  roadmapStatusLabel,
  type RoadmapBlock,
  type RoadmapColor,
  type RoadmapColumn,
  type RoadmapDoc,
  type RoadmapTask,
} from "@dms/shared";
import { hoursLabel, lastDayLabel, lengthLabel, timeLabel } from "./dates";

/**
 * The roadmap itself, drawn as text and shapes on a canvas so that hundreds of
 * blocks scroll, zoom and drag smoothly. A transparent scrolling element on top
 * takes the pointer; the column headings are ordinary buttons.
 *
 * It never saves anything: every edit goes to `host.change` as a new document.
 */
export type TimelineHost = {
  change(doc: RoadmapDoc): void;
  select(ids: string[]): void;
  /** Zoom or layout changed, for the toolbar. */
  view(view: TimelineView): void;
  /** Put the cursor in the text of the selected block. */
  writeText(): void;
  openColumn(id: string, at: DOMRect): void;
  undo(): void;
  redo(): void;
  save(): void;
  message(text: string): void;
  newId(): string;
};

export type TimelineView = {
  /** Pixels per day. */
  px: number;
  /** All columns share the width of the screen. */
  fitWidth: boolean;
  hiddenColumns: string[];
  hiddenStages: string[];
};

type StoredView = Omit<TimelineView, "px"> & {
  px: number;
  widen: number;
  /** All of time is squeezed into the height. */
  fitHeight: boolean;
  time: number;
  left: number;
};

type Placed = {
  block: RoadmapBlock;
  column: string;
  /** Number of the step it belongs to, such as "2.1". */
  stepNo: string;
  barX: number;
  barW: number;
  /** Label beside the bar, in the fit width view. */
  labelX: number;
  labelW: number;
  labelTop: number;
  labelLines: number;
  wantTop: number;
  startY: number;
  text?: Wrapped;
};

type Run = { text: string; font: string; ink: Ink; bg?: Ink; x: number; w: number };
type Line = { runs: Run[]; w: number; y: number };
type Wrapped = { lines: Line[]; titleLines: number };
type Hit = { block?: string; edge?: "top" | "end" | ""; stage?: string };
type StageBar = { id: string; title: string; start: number; end: number; x: number; w: number };
type ColumnBox = { id: string; x: number; w: number; column: RoadmapColumn };

type Drag = {
  mode: "move" | "top" | "end" | "width" | "tap" | "pan";
  pointer: number;
  fromX: number;
  fromY: number;
  x: number;
  y: number;
  scrollX: number;
  scrollY: number;
  /** Past the first few pixels. */
  on: boolean;
  block?: RoadmapBlock;
  stage?: string;
  many?: boolean;
  span: [number, number];
  now: [number, number];
  by: number;
  moving: RoadmapBlock[];
  preview: Map<string, RoadmapBlock> | null;
  column?: string;
  shiftX: number;
  resize?: { column: RoadmapColumn; element: HTMLElement; width: number };
};

const MIN_PX = 0.3;
const MAX_PX = 1200;
/** Browsers stop laying out elements much taller than this. */
const MAX_HEIGHT = 15_000_000;

/** Colours come from CSS (--rm-*), so every Planner theme works. */
const INKS = [
  "paper", "weekend", "grid", "grid-strong", "axis", "ink", "dim", "faint", "accent",
  "accent-ink", "accent-soft", "today", "today-ink", "stage", "stage-hot", "link", "found",
  "label", "hot", "tag", "tag-doing", "tag-done", "tag-stuck", "private", "private-ink",
  "fill-none", "fill-blue", "fill-gray", "fill-heading", "fill-green", "fill-yellow", "fill-red",
  "bar-none", "bar-blue", "bar-gray", "bar-heading", "bar-green", "bar-yellow", "bar-red",
] as const;
type Ink = (typeof INKS)[number];

const hourOf = (year: number, month: number, day = 1) => Date.UTC(year, month, day) / 3_600_000;
const dateOf = (hour: number) => new Date(hour * 3_600_000);

export type RoadmapTimeline = ReturnType<typeof createRoadmapTimeline>;

export function createRoadmapTimeline(
  root: HTMLElement,
  host: TimelineHost,
  options: { viewKey: string; readOnly?: boolean },
) {
  const { viewKey, readOnly = false } = options;
  const gone = new AbortController();
  const { signal } = gone;

  /* ---------- page parts ---------- */
  const make = (className: string, ...children: Node[]) => {
    const e = document.createElement("div");
    e.className = className;
    e.append(...children);
    return e;
  };
  const head = make("rm-head");
  const plot = make("rm-plot");
  const board = make("rm-board", make("rm-axis"), plot);
  const scroller = make("rm-scroll", make("rm-content", head, board));
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "application");
  scroller.setAttribute("aria-label", "Roadmap timeline");
  const canvas = document.createElement("canvas");
  canvas.className = "rm-canvas";
  canvas.setAttribute("aria-hidden", "true");
  const tip = make("rm-tip");
  tip.hidden = true;
  const probe = make("rm-probe");
  root.append(scroller, canvas, tip, probe);
  const g = canvas.getContext("2d", { alpha: false })!;
  const ruler = document.createElement("canvas").getContext("2d")!;

  /* ---------- state ---------- */
  let doc: RoadmapDoc = { columns: [], stages: [], blocks: [] };
  let byId = new Map<string, RoadmapBlock>();
  let hiddenBlocks = new Set<string>();
  let tasks = new Map<string, RoadmapTask>();
  let family = "sans-serif";
  let ink = {} as Record<Ink, string>;

  let px = 5;
  let widen = 1;
  let fitWidth = true;
  let fitHeight = false;
  let hideColumns = new Set<string>();
  let hideStages = new Set<string>();

  let origin = 0;
  let until = 0;
  let axisW = 112;
  /** Height of the headings, which grows when a long one wraps. */
  let headH = 34;
  let placed = new Map<string, Placed>();
  let columns: ColumnBox[] = [];
  let stageBars: StageBar[] = [];
  let headKey = "";

  let selected = new Set<string>();
  let hovered: Hit | null = null;
  let found: Set<string> | null = null;
  let query = "";
  let drag: Drag | null = null;
  let touch = false;
  let started = false;
  let frame = 0;
  let viewTimer = 0;

  const narrow = () => (root.parentElement ?? root).clientWidth <= 640;
  const yOf = (hour: number) => ((hour - origin) / DAY) * px;
  const hourAt = (y: number) => origin + (y / px) * DAY;
  const unit = () => (px >= 240 ? 1 : DAY);
  const snap = (hour: number) => Math.round(hour / unit()) * unit();
  const taskOf = (b: RoadmapBlock) => (b.taskId ? tasks.get(b.taskId) : undefined);
  const stageOf = (b: RoadmapBlock) =>
    b.column === STEPS_COLUMN ? b.stage : b.step ? byId.get(b.step)?.stage : undefined;
  const stepNumber = (b?: RoadmapBlock) =>
    (b && /^\d+(\.\d+)*/.exec(roadmapBlockTitle(b))?.[0]) || "";
  const heightOf = (b: Pick<RoadmapBlock, "start" | "end">) =>
    Math.max(18, yOf(b.end) - yOf(b.start) - 2);

  function setLocal(next: RoadmapDoc) {
    doc = next;
    byId = new Map(doc.blocks.map((b) => [b.id, b]));
    hiddenBlocks = privateRoadmapBlocks(doc);
    for (const id of selected) if (!byId.has(id)) selected.delete(id);
  }

  /** An edit made here: shown at once, then handed over to be saved. */
  function commit(change: Partial<RoadmapDoc>) {
    setLocal({ ...doc, ...change });
    refresh();
    host.change(doc);
    tellSelection();
  }

  const tellSelection = () => host.select([...selected]);
  const currentView = (): TimelineView => ({
    px,
    fitWidth,
    hiddenColumns: [...hideColumns],
    hiddenStages: [...hideStages],
  });

  function storeView() {
    clearTimeout(viewTimer);
    viewTimer = window.setTimeout(writeView, 250);
  }
  function writeView() {
    clearTimeout(viewTimer);
    if (!started) return;
    const v: StoredView = {
      ...currentView(),
      widen,
      fitHeight,
      time: hourAt(scroller.scrollTop),
      left: scroller.scrollLeft,
    };
    try {
      localStorage.setItem(viewKey, JSON.stringify(v));
    } catch {
      /* storage full or blocked: the view just starts fresh next time */
    }
  }
  function readView(): Partial<StoredView> | null {
    try {
      return JSON.parse(localStorage.getItem(viewKey) ?? "null") as Partial<StoredView> | null;
    } catch {
      return null;
    }
  }

  /* ---------- where things go ---------- */
  function setBounds() {
    let a = Infinity;
    let b = -Infinity;
    for (const x of doc.blocks) {
      a = Math.min(a, x.start);
      b = Math.max(b, x.end);
    }
    if (a === Infinity) {
      a = Date.now() / 3_600_000;
      b = a + 365 * DAY;
    }
    const s = dateOf(a);
    const e = dateOf(b);
    origin = hourOf(s.getUTCFullYear(), s.getUTCMonth() - 6);
    until = hourOf(e.getUTCFullYear() + 1, e.getUTCMonth() + 1);
  }
  const limitPx = (v: number) =>
    Math.max(MIN_PX, Math.min(MAX_PX, MAX_HEIGHT / ((until - origin) / DAY), v));

  /** Puts blocks that share time side by side; each uses the free space to its right. */
  function pack(blocks: RoadmapBlock[]) {
    type Slot = { id: string; start: number; end: number; col: number };
    const out = new Map<string, { left: number; width: number; col: number; of: number }>();
    const least = (20 / px) * DAY;
    const list: Slot[] = blocks
      .map((b) => ({ id: b.id, start: b.start, end: Math.max(b.end, b.start + least), col: 0 }))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    let group: Slot[] = [];
    let groupEnd = -Infinity;
    const close = () => {
      const n = Math.max(0, ...group.map((x) => x.col + 1));
      for (const x of group) {
        let w = 1;
        const taken = (col: number) =>
          group.some((z) => z.col === col && z.start < x.end && z.end > x.start);
        while (x.col + w < n && !taken(x.col + w)) w++;
        out.set(x.id, { left: x.col / n, width: w / n, col: x.col, of: n });
      }
      group = [];
    };
    for (const x of list) {
      if (x.start >= groupEnd) {
        close();
        groupEnd = x.end;
      }
      const used = new Set(group.filter((z) => z.end > x.start).map((z) => z.col));
      while (used.has(x.col)) x.col++;
      group.push(x);
      groupEnd = Math.max(groupEnd, x.end);
    }
    close();
    return out;
  }

  /** Works out where every block goes. Only numbers: render() does the drawing. */
  function layout() {
    const shown = doc.blocks.filter((b) => !hideStages.has(stageOf(b) ?? ""));
    const stages = doc.stages.flatMap((s) => {
      const steps = hideStages.has(s.id)
        ? []
        : doc.blocks.filter((b) => b.column === STEPS_COLUMN && b.stage === s.id);
      if (!steps.length) return [];
      return [{
        ...s,
        start: Math.min(...steps.map((b) => b.start)),
        end: Math.max(...steps.map((b) => b.end)),
      }];
    });
    root.classList.toggle("rm-fit", fitWidth);
    const visible = doc.columns.filter((c) => !hideColumns.has(c.id));
    const barStep = fitWidth ? 15 : 24;
    const stageW = stages.length ? stages.length * barStep + 6 : 0;
    stageBars = stages.map((s, n) => ({ ...s, x: 3 + n * barStep, w: fitWidth ? 13 : 20 }));
    axisW = fitWidth || narrow() ? 84 : 112;
    root.style.setProperty("--rm-axis-w", `${axisW}px`);

    const share = (c: RoadmapColumn) => (c.id === STEPS_COLUMN ? 0.8 : 1);
    const room = scroller.clientWidth - axisW - stageW;
    const shares = visible.reduce((n, c) => n + share(c), 0) || 1;
    placed = new Map();
    columns = [];
    let x0 = stageW;
    for (const column of visible) {
      const w = fitWidth
        ? Math.max(110, Math.floor((room / shares) * share(column)))
        : Math.round(column.width * widen);
      columns.push({ id: column.id, x: x0, w, column });
      const mine = shown.filter((b) => b.column === column.id);
      const slots = pack(mine);
      let deep = 1;
      for (const s of slots.values()) deep = Math.max(deep, s.of);
      const thin = Math.max(4, Math.min(7, Math.floor(26 / deep)));
      for (const block of mine) {
        const s = slots.get(block.id)!;
        placed.set(block.id, {
          block,
          column: column.id,
          stepNo: block.step ? stepNumber(byId.get(block.step)) : "",
          barX: fitWidth ? x0 + 3 + s.col * thin : x0 + 3 + s.left * (w - 5),
          barW: fitWidth ? thin - 1 : Math.max(8, s.width * (w - 5) - 3),
          labelX: x0 + 3 + deep * thin + 9,
          labelW: w - deep * thin - 14,
          labelTop: 0,
          labelLines: 0,
          wantTop: 0,
          startY: 0,
        });
      }
      x0 += w;
    }
    drawHeadings(stageW);
    headH = head.offsetHeight || headH;
    canvas.style.top = `${headH}px`;
    plot.style.width = `${x0 + (fitWidth ? 0 : 40)}px`;
    plot.style.height = `${yOf(until)}px`;
    host.view(currentView());
    paint();
  }

  /** Rebuilt only when a heading changed. */
  function drawHeadings(stageW: number) {
    const key = JSON.stringify([
      stageW,
      axisW,
      columns.map((c) => [c.id, c.w, c.column.title, c.column.private]),
    ]);
    if (key === headKey) return;
    headKey = key;
    const corner = make("rm-corner");
    corner.textContent = "Time";
    const parts = [corner];
    if (stageW) {
      const stage = make("rm-col rm-col-stage");
      stage.textContent = "Stage";
      if (!readOnly) stage.title = "Drag a stage to move everything in it";
      stage.style.width = `${stageW}px`;
      parts.push(stage);
    }
    for (const { id, w, column } of columns) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = column.title || "Untitled";
      button.title = column.title;
      button.dataset.column = id;
      button.disabled = readOnly;
      button.addEventListener("click", () => host.openColumn(id, button.getBoundingClientRect()));
      const heading = make("rm-col", button);
      heading.style.width = `${w}px`;
      if (column.private) {
        const badge = document.createElement("small");
        badge.textContent = "Private";
        heading.append(badge);
      }
      if (!readOnly) {
        const grip = make("rm-grip");
        grip.title = "Drag to change the width";
        grip.dataset.grip = id;
        heading.append(grip);
      }
      parts.push(heading);
    }
    head.replaceChildren(...parts);
  }

  /** Shows the document as it is now, keeping the same time in view. */
  function refresh() {
    const time = hourAt(scroller.scrollTop);
    const was = origin;
    setBounds();
    px = limitPx(px);
    layout();
    if (was !== origin) scroller.scrollTop = yOf(time);
    findAll();
  }

  function start() {
    started = true;
    const v = readView();
    fitWidth = v?.fitWidth ?? !narrow();
    fitHeight = v?.fitHeight ?? false;
    widen = v?.widen || 1;
    hideColumns = new Set(v?.hiddenColumns);
    hideStages = new Set(v?.hiddenStages);
    setBounds();
    px = limitPx(v?.px || (narrow() ? 4 : 5));
    layout();
    if (fitWidth && fitHeight && doc.blocks.length) return fit();
    const first = Math.min(...doc.blocks.map((b) => b.start));
    if (v?.time !== undefined) scroller.scrollTop = yOf(v.time);
    else if (Number.isFinite(first)) scroller.scrollTop = yOf(first) - 24;
    else scroller.scrollTop = yOf(Date.now() / 3_600_000) - 200;
    scroller.scrollLeft = v?.left ?? 0;
  }

  /* ---------- text ---------- */
  const widths = new Map<string, number>();
  const wraps = new Map<string, Wrapped>();
  function textWidth(font: string, text: string): number {
    const key = `${font}|${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      if (widths.size > 20_000) widths.clear();
      if (ruler.font !== font) ruler.font = font;
      w = ruler.measureText(text).width;
      widths.set(key, w);
    }
    return w;
  }

  /** Breaks a block's text into lines. Remembered, so it is measured once per width. */
  function wrap(p: Placed, room: number): Wrapped {
    const b = p.block;
    const task = taskOf(b);
    const label = roadmapStatusLabel(b, task);
    const status = roadmapBlockStatus(b, task);
    const step = b.column === STEPS_COLUMN;
    const width = Math.max(20, room | 0);
    const key = [width, fitWidth, p.stepNo, label, b.private, step, b.text].join("|");
    const known = wraps.get(key);
    if (known) return known;

    const size = fitWidth ? 11 : 12;
    const fonts = {
      title: `${fitWidth ? 500 : step ? 700 : 600} ${size}px ${family}`,
      number: `11px ${family}`,
      body: `${size}px ${family}`,
      tag: `600 10px ${family}`,
    };
    const lines: Line[] = [];
    let line: Line = { runs: [], w: 0, y: 0 };
    let space = 0;
    const endLine = (gap = 0) => {
      lines.push(line);
      line = { runs: [], w: 0, y: line.y + (fitWidth ? 13 : 16) + gap };
      space = 0;
    };
    const add = (text: string, font: string, color: Ink, bg?: Ink, gap = 0) => {
      const w = textWidth(font, text) + (bg ? 6 : 0);
      if (line.w && line.w + space + w > width) endLine();
      const last = line.runs.at(-1);
      if (last && !bg && !last.bg && last.font === font && last.ink === color) {
        last.text += (space ? " " : "") + text;
        last.w += space + w;
      } else {
        line.runs.push({ text, font, ink: color, bg, x: line.w + space, w });
      }
      line.w += space + w;
      space = gap;
    };
    const say = (text: string, font: string, color: Ink) => {
      const gap = textWidth(font, " ");
      for (let word of text.match(/\S+/g) ?? []) {
        while (textWidth(font, word) > width && word.length > 1) {
          let n = word.length - 1;
          while (n > 1 && textWidth(font, word.slice(0, n)) > width) n--;
          add(word.slice(0, n), font, color);
          endLine();
          word = word.slice(n);
        }
        add(word, font, color, undefined, gap);
      }
    };

    if (b.private) add("Private", fonts.tag, "private-ink", "private", 4);
    if (label) add(label, fonts.tag, status ? `tag-${status}` : "dim", "tag", 4);
    if (p.stepNo) say(p.stepNo, fonts.number, "faint");
    const [title, ...rest] = b.text.split("\n");
    say(title?.trim() || "Untitled", fonts.title, "ink");
    const titleLines = lines.length + 1;
    for (const paragraph of rest) {
      endLine(fitWidth ? 0 : 3);
      say(paragraph, fonts.body, "dim");
    }
    endLine();
    const out = { lines, titleLines };
    if (wraps.size > 3000) wraps.clear();
    wraps.set(key, out);
    return out;
  }

  type Batch = Map<string, { font: string; ink: Ink; at: [string, number, number][] }>;
  /**
   * Draws up to `max` lines, ending in dots if there is more. With a batch the
   * words wait there, sorted by font, because changing fonts is the slow part.
   */
  function write(text: Wrapped, x: number, top: number, max: number, w: number, batch?: Batch) {
    const h = fitWidth ? 13 : 16;
    const n = Math.min(max, text.lines.length);
    for (let i = 0; i < n; i++) {
      const line = text.lines[i]!;
      const more = i === n - 1 ? text.lines[n]?.runs[0] : undefined;
      const cut = i === n - 1 && n < text.lines.length;
      const base = top + line.y + h - (fitWidth ? 3 : 4);
      line.runs.forEach((run, k) => {
        if (run.bg) rect(run.bg, x + run.x, top + line.y + 1, run.w, h - 2);
        let s = run.text;
        if (cut && k === line.runs.length - 1) {
          if (more && more.font === run.font && more.ink === run.ink) s += ` ${more.text}`;
          while (s && run.x + textWidth(run.font, `${s}…`) > w) s = s.slice(0, -1);
          s = `${s.trimEnd()}…`;
        }
        const at: [string, number, number] = [s, x + run.x + (run.bg ? 3 : 0), base];
        if (batch) {
          const key = `${run.font}|${run.ink}`;
          const group = batch.get(key);
          if (group) group.at.push(at);
          else batch.set(key, { font: run.font, ink: run.ink, at: [at] });
        } else {
          g.font = run.font;
          g.fillStyle = ink[run.ink];
          g.fillText(...at);
        }
      });
    }
  }
  function flush(batch: Batch) {
    for (const group of batch.values()) {
      g.font = group.font;
      g.fillStyle = ink[group.ink];
      for (const at of group.at) g.fillText(...at);
    }
  }

  /**
   * Fit width view: a label sits where its bar starts, or as near below as there
   * is room. Labels of bars already running stay in sight.
   */
  function placeLabels() {
    const top = scroller.scrollTop;
    const byColumn = new Map<string, Placed[]>();
    let floor = -Infinity;
    for (const p of placed.values()) {
      const a = yOf(p.block.start);
      const b = yOf(p.block.end);
      p.text = wrap(p, p.labelW - 6);
      floor = Math.max(floor, b + 5);
      p.startY = a;
      p.wantTop = fitHeight || a >= top || b < top + 16 ? a : top + 2;
      const list = byColumn.get(p.column);
      if (list) list.push(p);
      else byColumn.set(p.column, [p]);
    }
    const least = (p: Placed) => (fitHeight ? 1 : p.text!.titleLines);
    for (const list of byColumn.values()) {
      list.sort(
        (p, q) =>
          p.wantTop - q.wantTop || p.block.start - q.block.start || p.block.end - q.block.end,
      );
      let free = -Infinity;
      list.forEach((p, i) => {
        // The title always shows in full unless all of time is squeezed onto the
        // screen. Labels starting together share the room before the next one.
        const t = Math.max(p.wantTop, free);
        let j = i + 1;
        let kept = 0;
        while (j < list.length && list[j]!.wantTop < p.wantTop + 1) kept += least(list[j++]!) * 13 + 3;
        const gap = (list[j]?.wantTop ?? (fitHeight ? floor : Infinity)) - t - kept;
        p.labelTop = t;
        p.labelLines = Math.max(
          least(p),
          Math.min(p.text!.lines.length, Math.floor((gap - 3) / 13)),
        );
        free = t + p.labelLines * 13 + 3;
      });
    }
  }

  /* ---------- drawing ---------- */
  /** Any number of changes before the next screen refresh cost one drawing. */
  function paint() {
    frame ||= requestAnimationFrame(render);
  }
  const rect = (color: Ink, x: number, y: number, w: number, h: number) => {
    g.fillStyle = ink[color];
    g.fillRect(x, y, w, h);
  };
  const outline = (color: Ink, n: number, x: number, y: number, w: number, h: number) => {
    g.strokeStyle = ink[color];
    g.lineWidth = n;
    g.strokeRect(x + n / 2, y + n / 2, w - n, h - n);
  };
  const clip = (x: number, y: number, w: number, h: number, draw: () => void) => {
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    draw();
    g.restore();
  };

  function render() {
    frame = 0;
    const W = scroller.clientWidth;
    const V = scroller.clientHeight - headH;
    const k = window.devicePixelRatio || 1;
    if (W <= 0 || V <= 0) return;
    if (canvas.width !== Math.round(W * k) || canvas.height !== Math.round(V * k)) {
      canvas.width = Math.round(W * k);
      canvas.height = Math.round(V * k);
      canvas.style.width = `${W}px`;
      canvas.style.height = `${V}px`;
    }
    const T = Math.round(scroller.scrollTop);
    const X = Math.round(scroller.scrollLeft);
    const active = drag?.on && drag.preview ? drag : null;
    const at = (hour: number) => Math.round(yOf(hour) - T);
    if (fitWidth) placeLabels();
    g.setTransform(k, 0, 0, k, 0, 0);
    rect("paper", 0, 0, W, V);
    const drawAxis = drawTicks(W, V, at);
    const left = axisW - X;

    clip(axisW, 0, W - axisW, V, () => {
      for (const c of columns) {
        if (active?.column === c.id && active.column !== active.block?.column) {
          rect("accent-soft", left + c.x, 0, c.w, V);
        }
        rect("grid", left + c.x + c.w - 1, 0, 1, V);
      }
      for (const s of stageBars) {
        const by = active?.stage === s.id ? active.by : 0;
        const t = at(s.start + by);
        const h = at(s.end + by) - t - 1;
        if (t > V || t + h < 0) continue;
        rect(hovered?.stage === s.id ? "stage-hot" : "stage", left + s.x, t, s.w, h);
        clip(left + s.x, t, s.w, h, () => {
          g.translate(left + s.x + s.w / 2, Math.max(t, 0) + 6);
          g.rotate(Math.PI / 2);
          g.font = `600 ${fitWidth ? 10 : 11}px ${family}`;
          g.fillStyle = ink.ink;
          g.textBaseline = "middle";
          g.fillText(s.title, 0, 1);
        });
      }
      if (fitWidth && !active) {
        g.beginPath();
        g.strokeStyle = ink.link;
        g.lineWidth = 1;
        for (const p of placed.values()) {
          if (p.labelTop - T > V || p.labelTop + 20 < T) continue;
          const from = Math.max(p.startY, p.wantTop) + 1.5 - T;
          const to = p.labelTop + 7.5 - T;
          g.moveTo(left + p.barX + p.barW + 1, from);
          g.lineTo(left + p.labelX - 4, to);
          g.lineTo(left + p.labelX, to);
        }
        g.stroke();
      }
      const onTop: Placed[] = [];
      const batch: Batch | undefined = fitWidth && !found ? new Map() : undefined;
      g.textBaseline = "alphabetic";
      const view = { left, T, V, at, active };
      for (const p of placed.values()) {
        const { id } = p.block;
        if (selected.has(id) || hovered?.block === id || active?.preview?.has(id)) onTop.push(p);
        else drawBlock(p, view, batch);
      }
      if (batch) flush(batch);
      onTop.sort((p, q) => Number(active?.preview?.has(p.block.id)) - Number(active?.preview?.has(q.block.id)));
      for (const p of onTop) drawBlock(p, view);
      if (active) {
        g.strokeStyle = ink.accent;
        g.lineWidth = 1;
        g.setLineDash([4, 3]);
        g.beginPath();
        for (const y of [at(active.now[0]), at(active.now[1])]) {
          g.moveTo(axisW, y + 0.5);
          g.lineTo(W, y + 0.5);
        }
        g.stroke();
        g.setLineDash([]);
      }
    });
    drawAxis();
    if (active) {
      const a = at(active.now[0]);
      const b = at(active.now[1]);
      const thin = b - a < 36;
      rect("accent-soft", 0, a, axisW - 1, Math.max(4, b - a));
      rect("accent", 0, a, axisW - 1, 2);
      rect("accent", 0, b - 2, axisW - 1, 2);
      const marks: [string, number][] = [
        [timeLabel(active.now[0]), thin ? a - 16 : a],
        [lastDayLabel(active.now[1]), thin ? b : b - 16],
      ];
      for (const [text, t] of marks) {
        g.font = `11px ${family}`;
        rect("accent", 0, t, g.measureText(text).width + 10, 16);
        g.fillStyle = ink["accent-ink"];
        g.textBaseline = "middle";
        g.fillText(text, 5, t + 8.5);
      }
    }
  }

  type Viewport = {
    left: number;
    T: number;
    V: number;
    at: (hour: number) => number;
    active: Drag | null;
  };
  function drawBlock(p: Placed, view: Viewport, batch?: Batch) {
    const { left, T, V, at, active } = view;
    const b = p.block;
    const now = active?.preview?.get(b.id) ?? b;
    const color: RoadmapColor | "none" = b.color ?? "none";
    const t = at(now.start);
    const h = Math.round(heightOf(now));
    const on = selected.has(b.id);
    const hot = hovered?.block === b.id;
    const isFound = found?.has(b.id) ?? false;
    const shift = active?.block?.id === b.id && active.column !== b.column ? active.shiftX : 0;
    const x = left + p.barX + shift;
    const barShows = t <= V && t + h >= 0;
    const labelY = Math.round(p.labelTop - T + (now === b ? 0 : yOf(now.start) - yOf(b.start)));
    const labelH = p.labelLines * 13 + 2;
    if (!barShows && !(fitWidth && labelY <= V && labelY + labelH >= 0)) return;

    g.globalAlpha = found && !isFound ? 0.25 : now !== b ? 0.92 : 1;
    const grip = h < 38 ? 4 : 7;
    const drawGrips = () => {
      if (!on || readOnly) return;
      g.globalAlpha = 0.45;
      rect("accent", x, t, p.barW, grip);
      rect("accent", x, t + h - grip, p.barW, grip);
      g.globalAlpha = 1;
    };
    if (fitWidth) {
      if (barShows) {
        rect(on || hot ? "ink" : isFound ? "found" : `bar-${color}`, x, t, p.barW, h);
        drawGrips();
      }
      const lx = left + p.labelX + shift;
      rect(b.color ? `fill-${b.color}` : "label", lx, labelY, p.labelW, labelH);
      if (hot) rect("hot", lx, labelY, p.labelW, labelH);
      write(p.text!, lx + 3, labelY + 1, p.labelLines, p.labelW - 6, batch);
      if (on || isFound) {
        outline(on ? "accent" : "found", 2, lx - 1, labelY - 1, p.labelW + 2, labelH + 2);
      }
    } else {
      rect(`fill-${color}`, x, t, p.barW, h);
      if (hot) rect("hot", x, t, p.barW, h);
      if (p.barW > 20) {
        const text = wrap(p, p.barW - 14);
        const tiny = h < 38;
        // The text stays in sight while any of its block is.
        const top = tiny ? t : Math.max(t, Math.min(0, t + h - 8 - 16 * text.lines.length));
        clip(x, t, p.barW, h, () =>
          write(text, x + 7, top + (tiny ? 1 : 4), tiny ? 1 : 1000, p.barW - 14),
        );
      }
      drawGrips();
      outline(on ? "accent" : isFound ? "found" : `bar-${color}`, on || isFound ? 2 : 1, x, t, p.barW, h);
      if (b.note) {
        g.fillStyle = ink.found;
        g.beginPath();
        g.moveTo(x + p.barW - 10, t);
        g.lineTo(x + p.barW, t);
        g.lineTo(x + p.barW, t + 10);
        g.fill();
      }
    }
    g.globalAlpha = 1;
  }

  type Tick = "year" | "quarter" | "month" | "week" | "day" | number;
  /** Draws the date lines now, and returns what draws the date column over the blocks. */
  function drawTicks(W: number, V: number, at: (hour: number) => number): () => void {
    const from = Math.max(origin, hourAt(scroller.scrollTop - 20));
    const to = Math.min(until, hourAt(scroller.scrollTop + V));
    const each = (kind: Tick, fn: (hour: number, next: number) => void) => {
      const months = kind === "year" ? 12 : kind === "quarter" ? 3 : kind === "month" ? 1 : 0;
      if (months) {
        const s = dateOf(from);
        let m = Math.floor((s.getUTCFullYear() * 12 + s.getUTCMonth()) / months) * months;
        const hour = () => hourOf(Math.floor(m / 12), m % 12);
        for (let h = hour(); h < to; h = hour()) {
          m += months;
          fn(h, hour());
        }
        return;
      }
      const n = kind === "week" ? 7 * DAY : typeof kind === "number" ? kind : DAY;
      const shift = kind === "week" ? 4 * DAY : 0; // weeks start on Monday
      for (let h = Math.floor((from - shift) / n) * n + shift; h < to; h += n) fn(h, h + n);
    };
    const hourStep = [1, 2, 3, 6, 12].find((n) => (px / 24) * n >= 20) ?? 12;
    const [big, few]: [Tick, Tick] =
      px < 0.6 ? ["year", "quarter"]
      : px < 3 ? ["year", "month"]
      : px < 16 ? ["month", "week"]
      : px < 200 ? ["month", "day"]
      : ["day", hourStep];
    const name = (kind: Tick, h: number): string => {
      const f = (o: Intl.DateTimeFormatOptions) => hoursLabel(h, o);
      if (kind === "year") return f({ year: "numeric" });
      if (kind === "quarter") return `Q${dateOf(h).getUTCMonth() / 3 + 1}`;
      if (kind === "month") return f({ month: "short", ...(big === "year" ? {} : { year: "numeric" }) });
      if (kind === "week") return f({ day: "numeric" });
      if (kind !== "day") return f({ hour: "2-digit", minute: "2-digit" });
      if (big !== "day") return f({ weekday: "short", day: "numeric" });
      return f({
        weekday: "short",
        day: "numeric",
        month: "short",
        ...(axisW < 100 ? {} : { year: "numeric" }),
      });
    };
    const small: [number, string][] = [];
    const large: [number, number, string][] = [];
    each(few, (h, next) => {
      if (few === "day" && [6, 0].includes(dateOf(h).getUTCDay())) {
        rect("weekend", axisW, at(h), W - axisW, at(next) - at(h));
      }
      if (h < origin) return;
      rect("grid", axisW, at(h), W - axisW, 1);
      small.push([at(h), name(few, h)]);
    });
    each(big, (h, next) => {
      const t = at(Math.max(h, origin));
      rect("grid-strong", axisW, t, W - axisW, 1);
      large.push([t, at(Math.min(next, until)), name(big, h)]);
    });
    const d = new Date();
    const now =
      Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) / 3_600_000;
    const nowY = now > origin && now < until ? at(now) : null;
    if (nowY !== null) rect("today", axisW, nowY, W - axisW, 2);

    return () =>
      clip(0, 0, axisW, V, () => {
        rect("axis", 0, 0, axisW, V);
        rect("grid-strong", axisW - 1, 0, 1, V);
        g.textBaseline = "alphabetic";
        g.textAlign = "right";
        g.font = `11px ${family}`;
        g.fillStyle = ink.dim;
        for (const [t, text] of small) g.fillText(text, axisW - 7, t + 13);
        g.textAlign = "left";
        g.font = `600 ${axisW < 100 ? 11 : 12}px ${family}`;
        for (const [t, end, text] of large) {
          rect("grid-strong", 0, t, axisW - 1, 1);
          const y = Math.min(Math.max(t + 1, 0), end - 21);
          rect("axis", 0, y, g.measureText(text).width + 12, 20);
          g.fillStyle = ink.ink;
          g.fillText(text, 6, y + 15);
        }
        if (nowY === null) return;
        rect("today", axisW - 39, nowY - 7, 38, 14);
        g.font = `10px ${family}`;
        g.fillStyle = ink["today-ink"];
        g.textAlign = "center";
        g.fillText("Today", axisW - 20, nowY + 3.5);
        g.textAlign = "left";
      });
  }

  function readTheme() {
    for (const name of INKS) {
      probe.style.color = `var(--rm-${name})`;
      ink[name] = getComputedStyle(probe).color;
    }
    ink = { ...ink };
    family = getComputedStyle(root).fontFamily;
    widths.clear();
    wraps.clear();
    paint();
  }

  /* ---------- what is under the pointer ---------- */
  function spot(clientX: number, clientY: number) {
    const r = scroller.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    return {
      x: x - axisW + scroller.scrollLeft,
      y: y - headH + scroller.scrollTop,
      inside: x >= axisW && y >= headH && x < scroller.clientWidth && y < scroller.clientHeight,
    };
  }
  function hitAt(clientX: number, clientY: number): Hit | null {
    const p = spot(clientX, clientY);
    if (!p.inside) return null;
    const all = [...placed.values()].reverse();
    const first = all.filter((o) => selected.has(o.block.id));
    for (const o of [...first, ...all]) {
      const { id } = o.block;
      if (
        fitWidth &&
        p.x >= o.labelX && p.x < o.labelX + o.labelW &&
        p.y >= o.labelTop && p.y < o.labelTop + o.labelLines * 13 + 2
      ) {
        return { block: id, edge: "" };
      }
      const t = yOf(o.block.start);
      const h = heightOf(o.block);
      const right = o.barX + o.barW + (fitWidth ? 1 : 0);
      if (p.x < o.barX || p.x >= right || p.y < t || p.y >= t + h) continue;
      const grip = touch && selected.has(id) ? Math.min(14, h / 3) : h < 38 ? 4 : 7;
      return { block: id, edge: p.y < t + grip ? "top" : p.y >= t + h - grip ? "end" : "" };
    }
    const s = stageBars.find(
      (z) => p.x >= z.x && p.x < z.x + z.w && p.y >= yOf(z.start) && p.y < yOf(z.end),
    );
    return s ? { stage: s.id } : null;
  }
  function hover(next: Hit | null) {
    board.style.cursor = readOnly ? (next?.block ? "pointer" : "") : next?.edge ? "ns-resize" : "grab";
    if (next?.block === hovered?.block && next?.stage === hovered?.stage) return;
    hovered = next;
    paint();
    const b = next?.block ? byId.get(next.block) : undefined;
    const s = next?.stage ? stageBars.find((z) => z.id === next.stage) : undefined;
    const dates = (start: number, end: number) => `${timeLabel(start)} to ${lastDayLabel(end)}`;
    board.title = b
      ? [
          b.text || "Untitled",
          "",
          dates(b.start, b.end),
          ...(hiddenBlocks.has(b.id) ? ["Private"] : []),
          ...(b.note ? ["", `Note: ${b.note}`] : []),
        ].join("\n")
      : s
        ? `${s.title}\n${dates(s.start, s.end)}`
        : "";
  }

  /** Scrolls just far enough to show a block, or puts it in the middle. */
  function reveal(id: string | undefined = [...selected][0], middle = false) {
    const p = id ? placed.get(id) : undefined;
    if (!p) return;
    const near = (lo: number, hi: number, at: number, room: number) => {
      const size = hi - lo;
      if (middle) return size > room ? lo - 12 : (lo + hi - room) / 2;
      if ((lo >= at && hi <= at + room) || (lo <= at && hi >= at + room)) return at;
      return lo < at === size <= room ? lo - 12 : hi - room + 12;
    };
    const t = yOf(p.block.start);
    scroller.scrollTop = near(t, t + heightOf(p.block), scroller.scrollTop, scroller.clientHeight - headH);
    if (!fitWidth) {
      scroller.scrollLeft = near(
        p.barX, p.barX + p.barW, scroller.scrollLeft, scroller.clientWidth - axisW,
      );
    }
  }

  function zoom(to: number, clientY?: number) {
    if (drag) return;
    const r = scroller.getBoundingClientRect();
    const one = selected.size === 1 ? byId.get([...selected][0]!) : undefined;
    let offset = clientY === undefined ? r.height / 2 : clientY - r.top;
    let time = hourAt(scroller.scrollTop + offset - headH);
    if (clientY === undefined && one) {
      const y = yOf(one.start) - scroller.scrollTop + headH;
      time = one.start;
      offset = y > headH && y < r.height ? y : 120;
    }
    fitHeight = false;
    px = limitPx(to);
    layout();
    scroller.scrollTop = yOf(time) - offset + headH;
    storeView();
  }

  /** Squeezes all of time into the height of the screen. */
  function fit() {
    const shown = doc.blocks.filter((b) => !hideStages.has(stageOf(b) ?? ""));
    if (!shown.length) return layout();
    const a = Math.min(...shown.map((b) => b.start));
    const b = Math.max(...shown.map((x) => x.end));
    px = limitPx(((scroller.clientHeight - headH - 14) / (b - a)) * DAY);
    fitHeight = true;
    layout();
    scroller.scrollTop = yOf(a) - 6;
    storeView();
  }

  /* ---------- dragging ---------- */
  /** The given blocks plus everything that moves with the steps among them. */
  const withFollowers = (ids: Set<string>) =>
    new Set(
      doc.blocks.filter((b) => ids.has(b.id) || (b.step && ids.has(b.step))).map((b) => b.id),
    );

  function onDown(e: PointerEvent) {
    if (e.button || !e.isPrimary || drag) return;
    touch = e.pointerType === "touch";
    const target = e.target as Element;
    if (target.closest("button")) return;
    const grip = target.closest<HTMLElement>("[data-grip]");
    const onBoard = target.closest(".rm-board");
    const h = onBoard ? hitAt(e.clientX, e.clientY) : null;
    if (document.activeElement !== scroller) scroller.focus({ preventScroll: true });
    const base: Drag = {
      mode: "pan",
      pointer: e.pointerId,
      fromX: e.clientX,
      fromY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      scrollX: scroller.scrollLeft,
      scrollY: scroller.scrollTop,
      on: false,
      span: [0, 0],
      now: [0, 0],
      by: 0,
      moving: [],
      preview: null,
      shiftX: 0,
    };
    if (grip) {
      const column = doc.columns.find((c) => c.id === grip.dataset.grip);
      if (!column) return;
      drag = {
        ...base,
        mode: "width",
        resize: { column, element: grip.parentElement!, width: column.width },
      };
    } else if (h?.block) {
      const block = byId.get(h.block)!;
      // The first tap selects, so a finger can still scroll.
      if (readOnly || (touch && !selected.has(block.id))) {
        drag = { ...base, mode: "tap", block };
        return;
      }
      const mode = h.edge || "move";
      const many = selected.has(block.id) && selected.size > 1 && mode === "move";
      const ids = withFollowers(many ? selected : new Set([block.id]));
      drag = {
        ...base,
        mode,
        block,
        many,
        span: [block.start, block.end],
        now: [block.start, block.end],
        // Dragging a step's edge takes along the blocks that share that edge.
        moving: doc.blocks.filter(
          (b) =>
            ids.has(b.id) &&
            (mode === "move" ||
              b.id === block.id ||
              (mode === "top" ? b.start === block.start : b.end === block.end)),
        ),
        ...(mode === "move" ? { column: block.column } : {}),
      };
    } else if (h?.stage && !touch && !readOnly) {
      const bar = stageBars.find((s) => s.id === h.stage)!;
      const ids = withFollowers(
        new Set(
          doc.blocks
            .filter((b) => b.column === STEPS_COLUMN && b.stage === h.stage)
            .map((b) => b.id),
        ),
      );
      drag = {
        ...base,
        mode: "move",
        stage: h.stage,
        span: [bar.start, bar.end],
        now: [bar.start, bar.end],
        moving: doc.blocks.filter((b) => ids.has(b.id)),
      };
    } else if (onBoard) {
      drag = base;
      if (touch) return;
    } else return;
    if (drag.mode !== "pan") e.preventDefault();
  }

  function onMove(e: PointerEvent) {
    if (!drag) {
      if (e.pointerType === "touch") return;
      hover((e.target as Element).closest(".rm-board") ? hitAt(e.clientX, e.clientY) : null);
      return;
    }
    if (e.pointerId !== drag.pointer) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.on) return follow();
    if (Math.hypot(drag.x - drag.fromX, drag.y - drag.fromY) < 4) return;
    drag.on = true;
    try {
      scroller.setPointerCapture(e.pointerId); // not earlier, or it would swallow double-clicks
    } catch {
      /* the pointer is already gone */
    }
    follow();
    requestAnimationFrame(scrollAtEdge);
  }

  function follow() {
    const d = drag;
    if (!d?.on) return;
    const dy = d.y - d.fromY + scroller.scrollTop - d.scrollY;
    if (d.mode === "tap") return;
    if (d.mode === "pan") {
      if (touch) return;
      scroller.scrollLeft = d.scrollX - (d.x - d.fromX);
      scroller.scrollTop = d.scrollY - (d.y - d.fromY);
      return;
    }
    if (d.resize) {
      const w = Math.round((d.resize.column.width * widen + d.x - d.fromX) / widen);
      d.resize.width = Math.max(80, Math.min(1600, w));
      d.resize.element.style.width = `${d.resize.width * widen}px`;
      return;
    }
    /** Whole days (hours when zoomed far in), and month starts when zoomed out. */
    const near = (hour: number) => {
      if (px >= 4) return snap(hour);
      const q = dateOf(hour);
      const months = [0, 1].map((n) => hourOf(q.getUTCFullYear(), q.getUTCMonth() + n));
      return months.find((m) => Math.abs(yOf(m) - yOf(hour)) < 5) ?? snap(hour);
    };
    const dh = (dy / px) * DAY;
    const [start, end] = d.span;
    if (d.mode === "move") {
      d.by = Math.abs(dy) < 3 ? 0 : near(start + dh) - start;
      d.now = [start + d.by, end + d.by];
    } else if (d.mode === "top") d.now = [Math.min(near(start + dh), end - unit()), end];
    else d.now = [start, Math.max(near(end + dh), start + unit())];
    if (d.mode === "move" && d.block && !d.many && d.block.column !== STEPS_COLUMN) {
      const { x } = spot(d.x, d.y);
      const over = columns.find((c) => x >= c.x && x < c.x + c.w && c.id !== STEPS_COLUMN);
      d.column = over?.id ?? d.block.column;
      d.shiftX = d.x - d.fromX + scroller.scrollLeft - d.scrollX;
    }
    d.preview = new Map(d.moving.map((b) => [b.id, dragged(d, b)]));
    paint();
    tip.textContent = `${timeLabel(d.now[0])} to ${lastDayLabel(d.now[1])}, ${lengthLabel(...d.now)}`;
    tip.hidden = false;
    const r = root.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(d.x - r.left + 14, r.width - tip.offsetWidth - 4))}px`;
    tip.style.top = `${Math.min(d.y - r.top + 14, r.height - 30)}px`;
  }

  function dragged(d: Drag, b: RoadmapBlock): RoadmapBlock {
    if (d.mode === "top") return { ...b, start: Math.min(d.now[0], b.end - 1) };
    if (d.mode === "end") return { ...b, end: Math.max(d.now[1], b.start + 1) };
    const moved = { ...b, start: b.start + d.by, end: b.end + d.by };
    return b.id === d.block?.id && d.column ? { ...moved, column: d.column } : moved;
  }

  /** Keeps scrolling while something is held near an edge, toward that side only. */
  function scrollAtEdge() {
    const d = drag;
    if (!d?.on || !d.preview) return;
    const r = scroller.getBoundingClientRect();
    const push = (v: number, lo: number, hi: number) =>
      v < lo + 36 ? -Math.min(16, (lo + 36 - v) / 2)
      : v > hi - 36 ? Math.min(16, (v - hi + 36) / 2)
      : 0;
    let down = push(d.y, r.top + headH, r.bottom);
    let right = d.mode === "move" && !d.stage ? push(d.x, r.left + 60, r.right) : 0;
    if (down * (d.y - d.fromY) <= 0) down = 0;
    if (right * (d.x - d.fromX) <= 0 || Math.abs(d.x - d.fromX) < 40) right = 0;
    if (down || right) {
      scroller.scrollTop += down;
      scroller.scrollLeft += right;
      follow();
    }
    requestAnimationFrame(scrollAtEdge);
  }

  function endDrag() {
    drag = null;
    tip.hidden = true;
    paint();
  }

  function onUp(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    if (!d.on) {
      endDrag();
      if (d.resize || d.stage) return;
      if (d.block) {
        const { id } = d.block;
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          if (!selected.delete(id)) selected.add(id);
        } else selected = new Set([id]);
      } else if (selected.size) selected.clear();
      else return;
      paint();
      return tellSelection();
    }
    if (d.mode === "pan" || d.mode === "tap") return endDrag();
    if (d.resize) {
      const { column, width } = d.resize;
      endDrag();
      if (width !== column.width) {
        commit({ columns: doc.columns.map((c) => (c.id === column.id ? { ...c, width } : c)) });
      }
      return;
    }
    const next = d.preview ?? new Map<string, RoadmapBlock>();
    const changed = d.moving.some((b) => {
      const n = next.get(b.id);
      return n && (n.start !== b.start || n.end !== b.end || n.column !== b.column);
    });
    endDrag();
    if (d.block && !d.many) selected = new Set([d.block.id]);
    if (changed) commit({ blocks: doc.blocks.map((b) => next.get(b.id) ?? b) });
    else tellSelection();
  }
  function cancelDrag() {
    if (!drag) return;
    headKey = "";
    endDrag();
    layout();
  }

  /* ---------- making and changing ---------- */
  function add(column?: string, at?: number) {
    if (readOnly) return;
    const projects = columns.filter((c) => c.id !== STEPS_COLUMN);
    const middle = scroller.scrollLeft + scroller.clientWidth / 2;
    const current = [...selected][0];
    const into =
      column ??
      (current ? byId.get(current)?.column : undefined) ??
      (projects.find((c) => middle < c.x + c.w) ?? projects[0] ?? columns[0])?.id;
    if (!into) return host.message("Add or show a column first");
    const u = unit();
    const start =
      at === undefined
        ? snap(hourAt(scroller.scrollTop + scroller.clientHeight / 3))
        : Math.floor(at / u) * u;
    const block: RoadmapBlock = {
      id: host.newId(),
      column: into,
      start,
      end: start + Math.max(u, snap((90 / px) * DAY)),
      text: "",
    };
    selected = new Set([block.id]);
    commit({ blocks: [...doc.blocks, block] });
    reveal(block.id);
    host.writeText();
  }

  function onDoubleClick(e: MouseEvent) {
    if (readOnly || !(e.target as Element).closest(".rm-board")) return;
    const h = hitAt(e.clientX, e.clientY);
    if (h?.block) return host.writeText();
    const p = spot(e.clientX, e.clientY);
    if (!p.inside || h) return;
    const c = columns.find((z) => p.x >= z.x && p.x < z.x + z.w);
    if (c) add(c.id, hourAt(p.y));
  }

  function removeSelected() {
    if (!selected.size || readOnly) return;
    const away = selected;
    selected = new Set();
    commit({
      blocks: doc.blocks
        .filter((b) => !away.has(b.id))
        .map((b) => (b.step && away.has(b.step) ? { ...b, step: undefined } : b)),
    });
  }

  /** Copies the selected blocks to right after themselves. */
  function duplicateSelected() {
    if (!selected.size || readOnly) return;
    const copies = doc.blocks
      .filter((b) => selected.has(b.id))
      .map((b) => {
        const { taskId: _taskId, ...rest } = b;
        const length = b.end - b.start;
        return { ...rest, id: host.newId(), start: b.end, end: b.end + length };
      });
    selected = new Set(copies.map((b) => b.id));
    commit({ blocks: [...doc.blocks, ...copies] });
    reveal();
  }

  function nudge(hours: number) {
    if (readOnly) return;
    const ids = withFollowers(selected);
    commit({
      blocks: doc.blocks.map((b) =>
        ids.has(b.id) ? { ...b, start: b.start + hours, end: b.end + hours } : b,
      ),
    });
    reveal();
  }

  /** Sets a start or end typed in the panel. Followers sharing that edge come along. */
  function setEdge(id: string, edge: "start" | "end", hour: number): boolean {
    const block = byId.get(id);
    if (!block) return false;
    if (edge === "start" ? hour >= block.end : hour <= block.start) return false;
    commit({
      blocks: doc.blocks.map((b) => {
        const follows =
          b.step === id &&
          b[edge] === block[edge] &&
          (edge === "start" ? hour < b.end : hour > b.start);
        return b.id === id || follows ? { ...b, [edge]: hour } : b;
      }),
    });
    reveal(id);
    return true;
  }

  function onKey(e: KeyboardEvent) {
    if ((e.target as Element).closest("button")) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const by = unit() * (e.shiftKey ? 7 : 1);
    const actions: Record<string, (() => void) | undefined> = mod
      ? {
          z: e.shiftKey ? host.redo : host.undo,
          y: host.redo,
          s: host.save,
          d: duplicateSelected,
          a: () => select(doc.blocks.filter((b) => placed.has(b.id)).map((b) => b.id)),
        }
      : {
          Escape: drag ? cancelDrag : () => select([]),
          "+": () => zoom(px * 1.4),
          "=": () => zoom(px * 1.4),
          "-": () => zoom(px / 1.4),
          "0": fit,
          ...(selected.size && {
            Delete: removeSelected,
            Backspace: removeSelected,
            ArrowUp: () => nudge(-by),
            ArrowDown: () => nudge(by),
            Enter: host.writeText,
            F2: host.writeText,
          }),
        };
    const action = Object.hasOwn(actions, key) ? actions[key] : undefined;
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  }

  function select(ids: string[]) {
    selected = new Set(ids.filter((id) => byId.has(id)));
    paint();
    tellSelection();
  }

  /* ---------- finding ---------- */
  function matches(): RoadmapBlock[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return doc.blocks
      .filter((b) => placed.has(b.id) && `${b.text}\n${b.note ?? ""}`.toLowerCase().includes(q))
      .sort((a, b) => a.start - b.start);
  }
  function findAll(): number {
    const list = matches();
    found = query.trim() ? new Set(list.map((b) => b.id)) : null;
    paint();
    return list.length;
  }
  function findNext(back = false) {
    const list = matches();
    if (!list.length) return;
    const at = list.findIndex((b) => selected.has(b.id));
    const next = at < 0 ? (back ? list.length - 1 : 0) : at + (back ? -1 : 1);
    const b = list[(next + list.length) % list.length]!;
    select([b.id]);
    reveal(b.id, true);
  }

  /* ---------- wiring ---------- */
  const on = <K extends keyof HTMLElementEventMap>(
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
    passive?: boolean,
  ) => scroller.addEventListener(type, fn, { signal, passive });
  on("scroll", () => {
    paint();
    storeView();
  }, true);
  on("wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const by = Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 20 : 1)));
    zoom(px * Math.exp(-by * 0.008), e.clientY);
  }, false);
  let pinch = 0;
  const fingers = (e: TouchEvent) => {
    const [a, b] = [e.touches[0]!, e.touches[1]!];
    return {
      gap: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      y: (a.clientY + b.clientY) / 2,
    };
  };
  on("touchstart", (e) => {
    if (e.touches.length === 2) {
      cancelDrag();
      pinch = fingers(e).gap;
      return;
    }
    if (!(e.target as Element).closest(".rm-board") || readOnly) return;
    const t = e.touches[0]!;
    const h = hitAt(t.clientX, t.clientY);
    // A selected block is dragged; anywhere else a finger scrolls.
    if (h?.block && selected.has(h.block)) e.preventDefault();
  }, false);
  on("touchmove", (e) => {
    if (e.touches.length !== 2 || !pinch) return;
    e.preventDefault();
    const { gap, y } = fingers(e);
    zoom(px * (gap / pinch), y);
    pinch = gap;
  }, false);
  on("touchend", () => {
    pinch = 0;
  });
  on("pointerdown", onDown);
  on("pointermove", onMove);
  on("pointerup", onUp);
  on("pointercancel", cancelDrag);
  on("pointerleave", () => hover(null));
  on("dblclick", onDoubleClick);
  on("keydown", onKey);

  const sizes = new ResizeObserver(() => {
    if (!started || !scroller.clientWidth) return;
    if (drag) paint();
    else if (fitWidth && fitHeight) fit();
    else layout();
  });
  sizes.observe(scroller);
  sizes.observe(head);
  const themes = new MutationObserver(readTheme);
  themes.observe(document.documentElement, { attributeFilter: ["data-theme", "style", "class"] });
  const clock = window.setInterval(paint, 60_000);
  readTheme();
  void document.fonts?.ready.then(() => {
    if (!signal.aborted) readTheme();
  });

  const flip = (set: Set<string>, id: string) => {
    if (!set.delete(id)) set.add(id);
    refresh();
    storeView();
  };

  return {
    /** Shows a document, unless it is the one already shown. */
    setDoc(next: RoadmapDoc, nextTasks: RoadmapTask[]) {
      tasks = new Map(nextTasks.map((t) => [t.id, t]));
      if (next === doc && started) return paint();
      if (drag) cancelDrag();
      const before = selected.size;
      setLocal(next);
      if (started) refresh();
      else start();
      if (selected.size !== before) tellSelection();
    },
    commit,
    select,
    add,
    removeSelected,
    duplicateSelected,
    setEdge,
    reveal,
    zoom,
    zoomBy: (k: number) => zoom(px * k),
    fitAll() {
      fitWidth = !narrow();
      fit();
    },
    toggleFitWidth() {
      fitWidth = !fitWidth;
      refresh();
      storeView();
    },
    /** Makes columns wider or narrower; the first press leaves the fit width view. */
    widenBy(k: number) {
      if (fitWidth) fitWidth = false;
      else widen = Math.max(0.3, Math.min(4, widen * k));
      refresh();
      storeView();
    },
    toggleColumn: (id: string) => flip(hideColumns, id),
    toggleStage: (id: string) => flip(hideStages, id),
    showStages(ids: string[] | null) {
      hideStages = new Set(ids ? doc.stages.map((s) => s.id).filter((id) => !ids.includes(id)) : []);
      refresh();
      storeView();
    },
    showAllColumns() {
      hideColumns.clear();
      refresh();
      storeView();
    },
    find(text: string) {
      query = text;
      return findAll();
    },
    findNext,
    /** Whether a selected block sits on the right half, so a panel can go left. */
    selectionOnRight() {
      const p = placed.get([...selected][0] ?? "");
      return Boolean(p && axisW + p.barX - scroller.scrollLeft > scroller.clientWidth / 2);
    },
    focus: () => scroller.focus({ preventScroll: true }),
    /** Everything as drawn, in page coordinates, for browser tests. */
    inspect() {
      if (fitWidth) placeLabels();
      const r = scroller.getBoundingClientRect();
      const X = r.left + axisW - scroller.scrollLeft;
      const Y = r.top + headH - scroller.scrollTop;
      return {
        view: currentView(),
        blocks: [...placed.values()].map((p) => ({
          id: p.block.id,
          column: p.column,
          selected: selected.has(p.block.id),
          found: found?.has(p.block.id) ?? false,
          x: X + p.barX,
          y: Y + yOf(p.block.start),
          width: p.barW,
          height: heightOf(p.block),
          label: fitWidth
            ? { x: X + p.labelX, y: Y + p.labelTop, width: p.labelW, height: p.labelLines * 13 + 2 }
            : null,
        })),
        columns: columns.map((c) => ({ id: c.id, x: X + c.x, width: c.w })),
        stages: stageBars.map((s) => ({ id: s.id, x: X + s.x, y: Y + yOf(s.start), width: s.w })),
      };
    },
    destroy() {
      writeView();
      gone.abort();
      sizes.disconnect();
      themes.disconnect();
      clearInterval(clock);
      cancelAnimationFrame(frame);
      drag = null;
      root.replaceChildren();
    },
  };
}
