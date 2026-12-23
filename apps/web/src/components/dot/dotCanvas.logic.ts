import {
  PIP_TOPIC_KEY,
  type Overview,
  type OverviewAsk,
  type OverviewNode,
  type OverviewNodeState,
  type OverviewThread,
  type OverviewTopic,
} from "./dotOverview.logic";

// Fork-only: Pip's canvas. A radial tree in world units: Pip at the origin, one branch per
// topic, its threads and workers growing outward. Positions are pure so the view only paints.

/** Zoom tiers: 0 = topics and what needs me, 1 = every thread, 2 = threads as small cards. */
export type CanvasTier = 0 | 1 | 2;

export const TIER_1_ZOOM = 0.72;
export const TIER_2_ZOOM = 1.3;

export function tierOf(zoom: number): CanvasTier {
  return zoom >= TIER_2_ZOOM ? 2 : zoom >= TIER_1_ZOOM ? 1 : 0;
}

export type CanvasNodeState = OverviewNodeState | "ask";

interface CanvasNodeBase {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** Direction from Pip, in radians: labels and cards sit on its far side. */
  readonly angle: number;
  readonly topicKey: string;
  readonly state: CanvasNodeState;
  /** The lowest tier that shows it. */
  readonly tier: CanvasTier;
}

export type CanvasNode =
  | (CanvasNodeBase & { readonly kind: "pip" })
  | (CanvasNodeBase & { readonly kind: "topic"; readonly topic: OverviewTopic })
  | (CanvasNodeBase & {
      readonly kind: "thread";
      readonly thread: OverviewThread;
      readonly parentId: string;
      readonly depth: number;
    })
  | (CanvasNodeBase & {
      readonly kind: "ask";
      readonly ask: OverviewAsk;
      readonly parentId: string;
    })
  | (CanvasNodeBase & {
      readonly kind: "fold";
      readonly count: number;
      /** What it opens or closes in the canvas's `expanded` set: a topic key, a thread node id. */
      readonly foldKey: string;
      /** `true` once opened: the node then folds the finished work back. */
      readonly open: boolean;
      /** What it folds, for its tooltip. */
      readonly titles: ReadonlyArray<string>;
      readonly parentId: string;
    });

export interface CanvasEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly d: string;
  /** Points along the curve, in world units: what labels keep clear of. */
  readonly points: ReadonlyArray<readonly [number, number]>;
  readonly state: CanvasNodeState;
  readonly tier: CanvasTier;
  /** Something below it is running: the canvas lets the work flow along it. */
  readonly live: boolean;
}

export interface CanvasLayout {
  readonly nodes: ReadonlyArray<CanvasNode>;
  readonly edges: ReadonlyArray<CanvasEdge>;
  readonly byId: ReadonlyMap<string, CanvasNode>;
}

const PIP_NODE_ID = "pip";
const TOPIC_RADIUS = 240;
const WRAPPED_RADIUS = 170;
/** The Today cluster sits closer to Pip than any topic. */
const TODAY_RADIUS = 140;
const TODAY_RING = 290;
const FIRST_RING = 400;
const RING_STEP = 175;
const MAX_FIRST_RING = 2400;
/** Topics that finished today fold into one stub under this key until I open it. */
export const WRAPPED_KEY = "__wrapped";
/** Room each leaf needs along its ring, so cards at tier 2 don't overlap. */
const CARD_W = 208;
const CARD_H = 64;
const GAP = 22;

const topicNodeId = (key: string) => `topic:${key}`;
const threadNodeId = (id: string) => `thread:${id}`;
const askNodeId = (id: string) => `ask:${id}`;

/** A topic's overall state: what it most needs from me, else how its work goes. */
function topicState(topic: OverviewTopic): CanvasNodeState {
  if (topic.asks.length > 0 || topic.counts.needsYou > 0) return "needsYou";
  for (const state of ["failed", "fresh", "running", "queued", "idle"] as const) {
    if (topic.counts[state] > 0) return state;
  }
  return "done";
}

/** What a topic shows me: questions, threads stopped on me, and fresh results. */
export function topicAttention(topic: OverviewTopic) {
  return topic.asks.length + topic.counts.needsYou + topic.counts.fresh;
}

function hash(text: string) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

interface Branch {
  readonly id: string;
  readonly kind: "thread" | "ask" | "fold";
  readonly state: CanvasNodeState;
  readonly node?: OverviewNode;
  readonly ask?: OverviewAsk;
  readonly count?: number;
  readonly foldKey?: string;
  readonly open?: boolean;
  readonly titles?: ReadonlyArray<string>;
  readonly children: ReadonlyArray<Branch>;
  readonly leaves: number;
  /** Something under it waits on me, so tier 0 keeps it. */
  readonly urgent: boolean;
  /** It or something under it is running. */
  readonly live: boolean;
}

function branchOf(
  node: OverviewNode,
  extraChildren: ReadonlyMap<string, ReadonlyArray<OverviewNode>>,
  expanded: ReadonlySet<string>,
): Branch {
  const id = threadNodeId(node.thread.id);
  const open = node.folded.length > 0 && expanded.has(id);
  const childNodes = [
    ...node.children,
    ...(open ? node.folded : []),
    ...(extraChildren.get(node.thread.id) ?? []),
  ];
  const children: Array<Branch> = childNodes.map((child) =>
    branchOf(child, extraChildren, expanded),
  );
  if (node.folded.length > 0) {
    children.push(
      fold(
        `fold:${node.thread.id}`,
        id,
        node.folded.map((child) => child.thread.title),
        open,
      ),
    );
  }
  return {
    id,
    kind: "thread",
    state: node.state,
    node,
    children,
    leaves: Math.max(
      1,
      children.reduce((sum, child) => sum + child.leaves, 0),
    ),
    urgent: node.state === "needsYou" || children.some((child) => child.urgent),
    live: node.state === "running" || children.some((child) => child.live),
  };
}

function fold(id: string, foldKey: string, titles: ReadonlyArray<string>, open: boolean): Branch {
  return {
    id,
    kind: "fold",
    state: "done",
    count: titles.length,
    foldKey,
    open,
    titles,
    children: [],
    leaves: 1,
    urgent: false,
    live: false,
  };
}

/** The room one leaf needs along a ring at `angle`, in world units at the card zoom. */
function leafRoom(angle: number) {
  // Cards grow sideways from their node: along a horizontal arc they still overlap by part of their width.
  const along = Math.abs(Math.sin(angle)) * CARD_W * 0.55 + Math.abs(Math.cos(angle)) * CARD_H;
  return (along + GAP) / TIER_2_ZOOM;
}

const CURVE_SAMPLES = 16;

/** Curve from a parent to a child that leaves and arrives along the radial direction. */
function curve(x1: number, y1: number, a1: number, x2: number, y2: number, a2: number) {
  const reach = Math.hypot(x2 - x1, y2 - y1) * 0.45;
  const c1x = x1 + Math.cos(a1) * reach;
  const c1y = y1 + Math.sin(a1) * reach;
  const c2x = x2 - Math.cos(a2) * reach;
  const c2y = y2 - Math.sin(a2) * reach;
  const r = (value: number) => Math.round(value * 10) / 10;
  const points: Array<readonly [number, number]> = [];
  for (let index = 0; index <= CURVE_SAMPLES; index += 1) {
    const t = index / CURVE_SAMPLES;
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const c = 3 * u * t * t;
    const e = t * t * t;
    points.push([a * x1 + b * c1x + c * c2x + e * x2, a * y1 + b * c1y + c * c2y + e * y2]);
  }
  return {
    d: `M${r(x1)},${r(y1)} C${r(c1x)},${r(c1y)} ${r(c2x)},${r(c2y)} ${r(x2)},${r(y2)}`,
    points,
  };
}

/**
 * The canvas for an overview. `expanded` topics show their finished threads; others fold them into
 * one "+N done" leaf. `branchParents` hangs threads I branched off a node under it.
 */
export function layoutCanvas(input: {
  readonly overview: Overview;
  readonly expanded: ReadonlySet<string>;
  readonly branchParents?: ReadonlyMap<string, string>;
}): CanvasLayout {
  const showWrapped = input.expanded.has(WRAPPED_KEY) || input.overview.wrapped.length < 2;
  const topics = [...input.overview.topics, ...(showWrapped ? input.overview.wrapped : [])];
  const nodes: Array<CanvasNode> = [];
  const edges: Array<CanvasEdge> = [];
  nodes.push({
    id: PIP_NODE_ID,
    kind: "pip",
    x: 0,
    y: 0,
    angle: -Math.PI / 2,
    topicKey: PIP_TOPIC_KEY,
    state: "idle",
    tier: 0,
  });

  // Threads I branched off another node hang under it, wherever their group put them.
  const branchParents = input.branchParents ?? new Map<string, string>();
  const allRoots = new Map<string, OverviewNode>();
  for (const topic of topics) for (const root of topic.roots) allRoots.set(root.thread.id, root);
  const extraChildren = new Map<string, Array<OverviewNode>>();
  const moved = new Set<string>();
  // Only a node the canvas draws can hold a branch: one folded away would hide it too.
  const drawn = new Set<string>();
  const visitDrawn = (node: OverviewNode) => {
    drawn.add(node.thread.id);
    node.children.forEach(visitDrawn);
  };
  for (const topic of topics) {
    const expanded = input.expanded.has(topic.key);
    if (topic.wrapped && !expanded) continue;
    for (const root of topic.roots) if (expanded || root.state !== "done") visitDrawn(root);
  }
  for (const [childId, parentId] of branchParents) {
    const child = allRoots.get(childId);
    if (!child || !drawn.has(parentId) || childId === parentId) continue;
    const list = extraChildren.get(parentId) ?? [];
    list.push(child);
    extraChildren.set(parentId, list);
    moved.add(childId);
  }

  const plans = topics
    .map((topic) => {
      // Pinned threads all show, in the order I pinned them.
      const today = topic.kind === "today";
      const expanded = today || input.expanded.has(topic.key);
      const roots = topic.roots.filter((root) => !moved.has(root.thread.id));
      const open = roots.filter((root) => root.state !== "done");
      const done = roots.filter((root) => root.state === "done");
      const branches: Array<Branch> = [
        ...topic.asks.map((ask): Branch => ({
          id: askNodeId(ask.id),
          kind: "ask",
          state: "ask",
          ask,
          children: [],
          leaves: 1,
          urgent: true,
          live: false,
        })),
        ...(expanded ? roots : open).map((root) => branchOf(root, extraChildren, input.expanded)),
      ];
      if (!today && done.length > 0) {
        const titles = done.map((root) => root.thread.title);
        branches.push(fold(`fold:${topic.key}`, topic.key, titles, expanded));
      }
      if (!today) branches.splice(0, branches.length, ...centreOut(branches));
      const leaves = Math.max(
        1,
        branches.reduce((sum, branch) => sum + branch.leaves, 0),
      );
      return { topic, branches, leaves, wrapped: topic.wrapped && !expanded };
    })
    .filter((plan) => plan.wrapped || plan.branches.length > 0 || plan.topic.kind === "pip");

  // Stable order around Pip by key, each topic's share of the circle by how much it holds.
  // Today keeps the top, straight above Pip, wherever the rest goes.
  const ordered = plans.toSorted(
    (a, b) =>
      Number(b.topic.kind === "today") - Number(a.topic.kind === "today") ||
      hash(a.topic.key) - hash(b.topic.key),
  );
  const weightOf = (plan: (typeof plans)[number]) => (plan.wrapped ? 0.9 : 1.4 + plan.leaves * 0.8);
  const total = ordered.reduce((sum, plan) => sum + weightOf(plan), 0) + (showWrapped ? 0 : 1.2);
  const first = ordered[0];
  let cursor = -Math.PI / 2 - (first ? (Math.PI * 2 * weightOf(first)) / total / 2 : 0);

  for (const plan of ordered) {
    const share = (Math.PI * 2 * weightOf(plan)) / total;
    const angle = cursor + share / 2;
    cursor += share;
    const { topic } = plan;
    const today = topic.kind === "today";
    const radius = plan.wrapped ? WRAPPED_RADIUS : today ? TODAY_RADIUS : TOPIC_RADIUS;
    const topicId = topicNodeId(topic.key);
    const tx = Math.cos(angle) * radius;
    const ty = Math.sin(angle) * radius;
    const state = plan.wrapped ? "done" : topicState(topic);
    // Pip's own questions hang straight off Pip: its plumbing has no branch of its own.
    const own = topic.kind === "pip";
    const anchor = own
      ? { id: PIP_NODE_ID, x: 0, y: 0, angle }
      : { id: topicId, x: tx, y: ty, angle };
    if (!own)
      nodes.push({
        id: topicId,
        kind: "topic",
        topic,
        x: tx,
        y: ty,
        angle,
        topicKey: topic.key,
        state,
        tier: 0,
      });
    if (!own)
      edges.push({
        id: `edge:${topicId}`,
        from: PIP_NODE_ID,
        to: topicId,
        ...curve(0, 0, angle, tx, ty, angle),
        state,
        tier: 0,
        live: !plan.wrapped && plan.branches.some((branch) => branch.live),
      });
    if (plan.wrapped) continue;

    // Leaves spread over the topic's share; a crowded topic grows longer instead of wider.
    const room = leafRoom(angle);
    const usable = share * 0.86;
    const step = Math.min(usable / plan.leaves, room / FIRST_RING);
    const firstRing = own
      ? TOPIC_RADIUS
      : Math.min(MAX_FIRST_RING, Math.max(today ? TODAY_RING : FIRST_RING, room / step));
    let leafCursor = angle - (step * plan.leaves) / 2;

    const place = (
      branch: Branch,
      parent: { id: string; x: number; y: number; angle: number },
      depth: number,
    ) => {
      const span = step * branch.leaves;
      const nodeAngle = leafCursor + span / 2;
      const ring = firstRing + (depth - 1) * RING_STEP;
      const x = Math.cos(nodeAngle) * ring;
      const y = Math.sin(nodeAngle) * ring;
      const base = {
        id: branch.id,
        x,
        y,
        angle: nodeAngle,
        topicKey: topic.key,
        state: branch.state,
        parentId: parent.id,
      };
      const tier: CanvasTier = branch.urgent ? 0 : 1;
      if (branch.kind === "thread") {
        nodes.push({ ...base, kind: "thread", thread: branch.node!.thread, depth, tier });
      } else if (branch.kind === "ask") {
        nodes.push({ ...base, kind: "ask", ask: branch.ask!, tier: 0 });
      } else {
        nodes.push({
          ...base,
          kind: "fold",
          count: branch.count!,
          foldKey: branch.foldKey!,
          open: branch.open!,
          titles: branch.titles!,
          tier: 1,
        });
      }
      // Zoomed out, the path to what waits on me stays; everything else hides.
      edges.push({
        id: `edge:${branch.id}`,
        from: parent.id,
        to: branch.id,
        ...curve(parent.x, parent.y, parent.angle, x, y, nodeAngle),
        state: branch.state,
        tier,
        live: branch.live,
      });
      if (branch.children.length === 0) {
        leafCursor += step;
        return;
      }
      for (const child of branch.children)
        place(child, { id: branch.id, x, y, angle: nodeAngle }, depth + 1);
    };
    for (const branch of plan.branches) place(branch, anchor, 1);
  }

  if (!showWrapped) {
    // Finished topics sit in the last gap, as one faded stub.
    const angle = cursor + (Math.PI * 2 * 1.2) / total / 2;
    const x = Math.cos(angle) * WRAPPED_RADIUS;
    const y = Math.sin(angle) * WRAPPED_RADIUS;
    const id = `fold:${WRAPPED_KEY}`;
    nodes.push({
      id,
      kind: "fold",
      count: input.overview.wrapped.length,
      foldKey: WRAPPED_KEY,
      open: false,
      titles: input.overview.wrapped.map((topic) => topic.name),
      parentId: PIP_NODE_ID,
      x,
      y,
      angle,
      topicKey: WRAPPED_KEY,
      state: "done",
      tier: 0,
    });
    edges.push({
      id: `edge:${id}`,
      from: PIP_NODE_ID,
      to: id,
      ...curve(0, 0, angle, x, y, angle),
      state: "done",
      tier: 0,
      live: false,
    });
  }

  return { nodes, edges, byId: new Map(nodes.map((node) => [node.id, node])) };
}

/**
 * Pip's questions in the middle of a topic's fan, threads alternating out to both sides in an order
 * fixed by id: a thread changing state never reshuffles its siblings.
 */
function centreOut(branches: ReadonlyArray<Branch>) {
  const sorted = branches.toSorted(
    (a, b) => Number(b.kind === "ask") - Number(a.kind === "ask") || hash(a.id) - hash(b.id),
  );
  const out: Array<Branch> = [];
  sorted.forEach((branch, index) => {
    if (index % 2 === 0) out.push(branch);
    else out.unshift(branch);
  });
  return out;
}

const INTRO_LINE = /:\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/**
 * The part of a message a collapsed card shows: from its first line of content, past blank lines
 * and introductions such as "A few ideas, the ones I'd do first at the top:".
 */
export function messagePreview(text: string) {
  const lines = text.split("\n");
  const first = lines.findIndex(
    (line) => line.trim() !== "" && (LIST_ITEM.test(line) || !INTRO_LINE.test(line)),
  );
  return first === -1 ? text.trim() : lines.slice(first).join("\n").trim();
}

/** Whether a collapsed card leaves part of a message out, so it needs a way to show all of it. */
export function messageNeedsExpanding(text: string) {
  const preview = messagePreview(text);
  return preview !== text.trim() || preview.includes("\n") || preview.length > 140;
}

/** Where a label goes: its top-left corner from the glyph's centre, in pixels. */
export interface LabelSpot {
  readonly dx: number;
  readonly dy: number;
}

/** Pixel sizes, which stay the same at every zoom. */
interface PixelSize {
  readonly w: number;
  readonly h: number;
}

export interface LabelItem {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  /** `null` when the node shows no label (or a card in its place). */
  readonly label: PixelSize | null;
  /** The card drawn over the node, which nothing else's label may cover. */
  readonly card: PixelSize | null;
  /** Half the glyph's width. */
  readonly radius: number;
  /** Higher keeps its label first when two want the same room. */
  readonly priority: number;
}

interface Box {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}

/** Room between a label and the glyph it names, and around everything it must not touch. */
const LABEL_GAP = 6;
const LABEL_MARGIN = 3;

const overlaps = (a: Box, b: Box) =>
  a.l < b.r + LABEL_MARGIN &&
  b.l < a.r + LABEL_MARGIN &&
  a.t < b.b + LABEL_MARGIN &&
  b.t < a.b + LABEL_MARGIN;

/** Whether a segment passes through a box (Liang-Barsky clipping). */
function segmentCrosses(
  [x1, y1]: readonly [number, number],
  [x2, y2]: readonly [number, number],
  box: Box,
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let enter = 0;
  let leave = 1;
  for (const [p, q] of [
    [-dx, x1 - box.l],
    [dx, box.r - x1],
    [-dy, y1 - box.t],
    [dy, box.b - y1],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) enter = Math.max(enter, t);
    else leave = Math.min(leave, t);
    if (enter > leave) return false;
  }
  return true;
}

/** Whether the node's label and card grow to its right: they sit on its far side from Pip. */
export const growsRight = (angle: number) => Math.cos(angle) >= -0.05;

/**
 * The spots a label tries, best first: beside the glyph on its far side from Pip, then over or
 * under the branch on that side (where a parent's own branches leave room), straight above or
 * below, and last the near side.
 */
function labelSpots(item: LabelItem, size: PixelSize): ReadonlyArray<LabelSpot> {
  const { w, h } = size;
  const r = item.radius;
  const beside = r + LABEL_GAP;
  const over = -r - 2 - h;
  const under = r + 2;
  const middle = -h / 2;
  const right = { far: beside, flank: -r };
  const left = { far: -beside - w, flank: r - w };
  const [out, back] = growsRight(item.angle) ? [right, left] : [left, right];
  return [
    { dx: out.far, dy: middle },
    { dx: out.flank, dy: over },
    { dx: out.flank, dy: under },
    { dx: -w / 2, dy: over },
    { dx: -w / 2, dy: under },
    { dx: back.flank, dy: over },
    { dx: back.flank, dy: under },
    { dx: back.far, dy: middle },
  ];
}

/**
 * Where each label goes at zoom `k`, or `null` when it hides: labels keep their size while the
 * world scales, so what fits changes with the zoom. Labels go most important first, each to the
 * first spot that touches no other label, glyph or card and no edge. A spot crossed only by edges
 * is the fallback (the label's halo covers them); a label with no free spot hides until zoomed in.
 */
export function placeLabels(
  items: ReadonlyArray<LabelItem>,
  edges: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  k: number,
): Map<string, LabelSpot | null> {
  const solid: Array<Box & { readonly id: string }> = [];
  for (const item of items) {
    const x = item.x * k;
    const y = item.y * k;
    solid.push({
      id: item.id,
      l: x - item.radius,
      r: x + item.radius,
      t: y - item.radius,
      b: y + item.radius,
    });
    if (item.card) {
      const l = growsRight(item.angle) ? x - 13 : x + 13 - item.card.w;
      solid.push({ id: item.id, l, r: l + item.card.w, t: y - 22, b: y - 22 + item.card.h });
    }
  }
  const lines = edges.map((edge) => edge.map(([x, y]) => [x * k, y * k] as const));
  const crossings = (box: Box) => {
    let count = 0;
    for (const line of lines) {
      for (let index = 1; index < line.length; index += 1) {
        if (segmentCrosses(line[index - 1]!, line[index]!, box)) {
          count += 1;
          break;
        }
      }
    }
    return count;
  };
  const placed = new Map<string, LabelSpot | null>();
  const ordered = items
    .filter((item) => item.label !== null)
    .toSorted((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : 1));
  for (const item of ordered) {
    const size = item.label!;
    let best: { spot: LabelSpot; box: Box; crossed: number } | null = null;
    for (const spot of labelSpots(item, size)) {
      const l = item.x * k + spot.dx;
      const t = item.y * k + spot.dy;
      const box = { l, t, r: l + size.w, b: t + size.h };
      if (solid.some((other) => other.id !== item.id && overlaps(box, other))) continue;
      const crossed = crossings(box);
      if (best === null || crossed < best.crossed) best = { spot, box, crossed };
      if (crossed === 0) break;
    }
    placed.set(item.id, best?.spot ?? null);
    if (best) solid.push({ id: item.id, ...best.box });
  }
  return placed;
}

/** A way to look at the canvas: what matches stays lit, everything else dims. */
export type CanvasLens = "waiting" | "red" | "running" | "today";

/** `repo#number` of a pull request, as the lens's failing-CI set holds them. */
export const pullRequestKey = (pr: { readonly repo: string; readonly number: number }) =>
  `${pr.repo}#${pr.number}`;

function lensMatches(
  node: CanvasNode,
  lens: CanvasLens,
  context: { readonly dayStart: number; readonly failingCi: ReadonlySet<string> },
) {
  if (node.kind === "ask")
    return lens === "waiting" || (lens === "today" && node.ask.at >= context.dayStart);
  if (node.kind !== "thread") return false;
  const { thread } = node;
  switch (lens) {
    case "waiting":
      return node.state === "needsYou";
    case "red":
      return (
        node.state === "failed" ||
        thread.pullRequests.some((pr) => context.failingCi.has(pullRequestKey(pr)))
      );
    case "running":
      return node.state === "running";
    case "today":
      return thread.activityAt >= context.dayStart;
  }
}

/**
 * What a lens keeps lit: the nodes it matches and the path from each up to Pip, so I still see
 * where they sit. `count` is the matches alone.
 */
export function lensFocus(
  layout: CanvasLayout,
  lens: CanvasLens,
  context: { readonly dayStart: number; readonly failingCi: ReadonlySet<string> },
) {
  const lit = new Set<string>([PIP_NODE_ID]);
  let count = 0;
  for (const node of layout.nodes) {
    if (!lensMatches(node, lens, context)) continue;
    count += 1;
    let current: CanvasNode | undefined = node;
    while (current && !lit.has(current.id)) {
      lit.add(current.id);
      // A topic hangs off Pip, which is always lit.
      current = "parentId" in current ? layout.byId.get(current.parentId) : undefined;
    }
  }
  return { lit, count };
}

/** World bounds of the nodes a tier shows, for fitting the camera. */
export function canvasBounds(layout: CanvasLayout, tier: CanvasTier) {
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  for (const node of layout.nodes) {
    if (node.tier > tier) continue;
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  return { minX, minY, maxX, maxY };
}

export type RecentKind = "asks" | "needsYou" | "finished" | "failed" | "started";

export interface RecentEvent {
  readonly id: string;
  readonly nodeId: string;
  readonly kind: RecentKind;
  readonly title: string;
  readonly at: number;
}

/** The latest things that happened on the canvas, newest first. */
export function recentEvents(layout: CanvasLayout, limit: number): ReadonlyArray<RecentEvent> {
  const events: Array<RecentEvent> = [];
  for (const node of layout.nodes) {
    if (node.kind === "ask") {
      events.push({
        id: node.id,
        nodeId: node.id,
        kind: "asks",
        title: node.ask.headline,
        at: node.ask.at,
      });
      continue;
    }
    // Pip's own plumbing starts and ends all day; only what it asks me reaches the feed.
    if (node.kind !== "thread" || node.topicKey === PIP_TOPIC_KEY) continue;
    const { thread } = node;
    if (node.state === "needsYou") {
      events.push({
        id: `${node.id}:needs`,
        nodeId: node.id,
        kind: "needsYou",
        title: thread.title,
        at: thread.activityAt,
      });
    } else if (node.state === "running" && thread.runningSince !== null) {
      events.push({
        id: `${node.id}:start`,
        nodeId: node.id,
        kind: "started",
        title: thread.title,
        at: thread.runningSince,
      });
    } else if (thread.completedAt !== null) {
      events.push({
        id: `${node.id}:end`,
        nodeId: node.id,
        kind: thread.failed ? "failed" : "finished",
        title: thread.title,
        at: thread.completedAt,
      });
    }
  }
  return events.toSorted((a, b) => b.at - a.at).slice(0, limit);
}

/** A few words of a title: the canvas labels a node, the card says the rest. */
export function shortTitle(title: string, max = 26) {
  const clean = title.replace(/^(Pip|Re)\s*[·:]\s*/u, "").trim();
  if (clean.length <= max) return clean;
  // One character past the limit tells a word that ends exactly there from one cut in half.
  const space = clean.slice(0, max + 1).lastIndexOf(" ");
  const cut = space > max * 0.6 ? clean.slice(0, space) : clean.slice(0, max);
  return `${cut.replace(/[\s,:;·–-]+$/u, "")}…`;
}
