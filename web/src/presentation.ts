/** Keep labels literal: path segments identify a file, never its owner. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
/** The shortest unique local suffix is derived from this snapshot, not ownership or configuration. */
export function repositoryNames(repositories: string[]): Map<string, string> {
  const entries = [...new Set(repositories)].map(repository => ({ repository, parts: repository.split(/[\\/]/).filter(Boolean) }));
  return new Map(entries.map(({ repository, parts }) => {
    for (let depth = 1; depth <= parts.length; depth++) {
      const suffix = parts.slice(-depth).join("/");
      if (entries.every(other => other.repository === repository || other.parts.slice(-depth).join("/") !== suffix)) return [repository, suffix];
    }
    return [repository, repository];
  }));
}
export function nodePresentation(node: { kind: string; label: string; title?: string | null; repository?: string; repositoryLabel?: string }, compact = false): { title: string; subtitle: string } {
  if (node.kind !== "document") return { title: node.label, subtitle: "" };
  const title = node.title?.trim() || fileName(node.label);
  const repository = compact ? node.repositoryLabel ?? node.repository : node.repository;
  return { title, subtitle: repository ? `${repository} · ${node.label}` : title !== node.label ? node.label : "" };
}
/** Omit a duplicate leading Markdown heading; keep the remaining text and line breaks. */
export function searchExcerpt(excerpt: string, title: string): string {
  const heading = excerpt.match(/^((?:…|\.\.\.)?)[ ]{0,3}#{1,6}[ \t]+([^\r\n]+)\r?\n([\s\S]+)$/);
  if (!heading || heading[2].trim().replace(/[ \t]+#+$/, "") !== title.trim() || !heading[3].trim()) return excerpt;
  return heading[1] + heading[3].replace(/^(?:[ \t]*\r?\n)+/, "");
}
export const MAX_VISIBLE_LABELS = 24;
/** Group names lead the overview; individual titles appear through interaction, proximity or disclosure. */
export const MAX_RESTING_STAR_LABELS = 0;
// A star this close reads as an individual body, so its title is not rationed.
const CLOSE_STAR_LABEL_RADIUS = 9;
export type ProjectedLabel = { id: string; kind: string; active: boolean; summary?: boolean; importance?: number; x: number; y: number; depth: number; radius: number; width: number; height: number;
  /** Drawn body radius without selection or change rings; defaults to radius. */
  body?: number };
export type LabelBox = { id: string; left: number; top: number; right: number; bottom: number; guide?: LabelLeader[] };
export type LabelLeader = { x1: number; y1: number; x2: number; y2: number; length: number };
/** Cache only endpoint-based tests; each caller owns its fixed geometry context. */
function cachedSegmentTest(test: (line: LabelLeader) => boolean) {
  const segments = new Map<number, Map<number, Map<number, Map<number, boolean>>>>();
  return (line: LabelLeader) => {
    let byY1 = segments.get(line.x1);
    if (!byY1) { byY1 = new Map(); segments.set(line.x1, byY1); }
    let byX2 = byY1.get(line.y1);
    if (!byX2) { byX2 = new Map(); byY1.set(line.y1, byX2); }
    let byY2 = byX2.get(line.x2);
    if (!byY2) { byY2 = new Map(); byX2.set(line.x2, byY2); }
    const known = byY2.get(line.y2);
    if (known !== undefined) return known;
    const result = test(line); byY2.set(line.y2, result); return result;
  };
}
/** The same visible segment is used by placement and drawing, outside the body's halo. */
export function labelLeader(star: Pick<ProjectedLabel, "x" | "y" | "radius">, box: LabelBox): LabelLeader | null {
  const x = Math.max(box.left, Math.min(box.right, star.x)), y = Math.max(box.top, Math.min(box.bottom, star.y));
  const dx = x - star.x, dy = y - star.y, distance = Math.hypot(dx, dy), length = distance - star.radius - 6;
  if (length <= 14) return null;
  const x1 = star.x + dx / distance * (star.radius + 3), y1 = star.y + dy / distance * (star.radius + 3);
  return { x1, y1, x2: x1 + dx / distance * length, y2: y1 + dy / distance * length, length };
}
export function leaderHitsBox(line: LabelLeader, box: Omit<LabelBox, "id">, gap = 2): boolean {
  let start = 0, end = 1;
  const dx = line.x2 - line.x1, dy = line.y2 - line.y1;
  if (Math.abs(dx) < 1e-8) { if (line.x1 < box.left - gap || line.x1 > box.right + gap) return false; }
  else { const a = (box.left - gap - line.x1) / dx, b = (box.right + gap - line.x1) / dx; start = Math.max(start, Math.min(a, b)); end = Math.min(end, Math.max(a, b)); }
  if (start > end) return false;
  if (Math.abs(dy) < 1e-8) { if (line.y1 < box.top - gap || line.y1 > box.bottom + gap) return false; }
  else { const a = (box.top - gap - line.y1) / dy, b = (box.bottom + gap - line.y1) / dy; start = Math.max(start, Math.min(a, b)); end = Math.min(end, Math.max(a, b)); }
  return !(start > end);
}
export function leadersCross(a: LabelLeader, b: LabelLeader): boolean {
  const cross = (x: number, y: number, u: number, v: number) => x * v - y * u;
  const ax = a.x2 - a.x1, ay = a.y2 - a.y1, bx = b.x2 - b.x1, by = b.y2 - b.y1;
  const denominator = cross(ax, ay, bx, by), dx = b.x1 - a.x1, dy = b.y1 - a.y1;
  if (Math.abs(denominator) < 1e-8) return Math.abs(cross(dx, dy, ax, ay)) < 1e-8 &&
    Math.max(Math.min(a.x1, a.x2), Math.min(b.x1, b.x2)) <= Math.min(Math.max(a.x1, a.x2), Math.max(b.x1, b.x2)) &&
    Math.max(Math.min(a.y1, a.y2), Math.min(b.y1, b.y2)) <= Math.min(Math.max(a.y1, a.y2), Math.max(b.y1, b.y2));
  const t = cross(dx, dy, bx, by) / denominator, u = cross(dx, dy, ax, ay) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}
export type LabelEnvironment = {
  stars?: readonly Pick<ProjectedLabel, "id" | "x" | "y" | "depth" | "radius">[];
  obstacles?: readonly { left: number; top: number; right: number; bottom: number }[];
  previous?: ReadonlyMap<string, LabelBox>;
  /** Resting summary names yield when no free spot is this close to the footprint, in CSS pixels.
   * The selection and hover keep their names; this never moves a star. */
  restingSummaryGap?: number;
  /** Small star titles beyond the limit yield. Group names, the selection, the hovered star and exempt stars are not counted;
   * close stars are not counted unless an exempt set (an opened group) is given. */
  starTitles?: { limit: number; exempt?: ReadonlySet<string>; reach?: number };
};
/** Rank the current projection before bounding the visible set. No ID window excludes later nodes. */
export function visibleLabels(candidates: ProjectedLabel[], width: number, height: number, selected: string | null, hovered: string | null, environment: LabelEnvironment = {}): LabelBox[] {
  const edgeGap = width <= 700 ? 8 : 0;
  const visible = candidates.filter(n => [n.x, n.y, n.depth, n.radius, n.width, n.height].every(Number.isFinite) && n.radius > 0 && n.depth >= -1 && n.depth <= 1 && n.x >= 0 && n.x <= width && n.y >= 0 && n.y <= height);
  const distance = (n: ProjectedLabel) => Math.hypot(n.x - width / 2, n.y - height / 2);
  const nearby = (a: ProjectedLabel, b: ProjectedLabel) => distance(a) - distance(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const priority = visible.filter(n => n.id === selected);
  const ordinary = visible.filter(n => n.id !== selected && !n.summary);
  const disclosed = ordinary.filter(n => environment.starTitles?.exempt?.has(n.id)).sort(nearby);
  const ordered = [...priority, ...disclosed, ...visible.filter(n => n.id !== selected && n.summary).sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) || nearby(a, b))];
  const readable = (a: ProjectedLabel, b: ProjectedLabel) => Number(b.active) - Number(a.active) || nearby(a, b);
  const documents = ordinary.filter(n => n.kind === "document" && !environment.starTitles?.exempt?.has(n.id)).sort(readable);
  const memories = ordinary.filter(n => n.kind === "memory" && !environment.starTitles?.exempt?.has(n.id)).sort(readable);
  // Each kind gets a turn before the other kind can consume the label budget.
  for (let i = 0; i < Math.max(documents.length, memories.length); i++) {
    if (documents[i]) ordered.push(documents[i]);
    if (memories[i]) ordered.push(memories[i]);
  }
  ordered.push(...ordinary.filter(n => n.kind !== "document" && n.kind !== "memory").sort(nearby));
  const fromStar = (node: Pick<ProjectedLabel, "x" | "y">, box: LabelBox) => Math.hypot(node.x - Math.max(box.left, Math.min(box.right, node.x)), node.y - Math.max(box.top, Math.min(box.bottom, node.y)));
  const restingReach = (node: ProjectedLabel) => node.id === selected ? Infinity : environment.starTitles?.exempt?.has(node.id) ? environment.starTitles.reach ?? Infinity :
    node.summary ? environment.restingSummaryGap === undefined ? Infinity : node.radius + environment.restingSummaryGap : node.radius + 18;
  const positionsFor = (node: ProjectedLabel): LabelBox[] => {
    const clearance = node.radius + 5;
    const sides = node.x > width * .66 ? [-1, 1] : [1, -1];
    const positions = sides.map(side => ({ left: node.x + (side === -1 ? -clearance - node.width : clearance), top: node.y - node.height / 2 }));
    const centered = Math.max(edgeGap, Math.min(width - edgeGap - node.width, node.x - node.width / 2));
    positions.push({ left: centered, top: node.y - clearance - node.height }, { left: centered, top: node.y + clearance });
    if (environment.stars || environment.obstacles) {
      // Keep the label near its star, but let it slide along an occupied side.
      const shifts = environment.starTitles?.exempt?.has(node.id) ? [-24, 24, -48, 48, -72, 72, -96, 96, -120, 120, -144, 144, -168, 168] : [-24, 24, -48, 48, -72, 72, -96, 96];
      for (const shift of shifts) {
        for (const side of sides) positions.push({ left: node.x + (side === -1 ? -clearance - node.width : clearance), top: node.y - node.height / 2 + shift });
        positions.push({ left: Math.max(edgeGap, Math.min(width - edgeGap - node.width, centered + shift)), top: node.y - clearance - node.height },
          { left: Math.max(edgeGap, Math.min(width - edgeGap - node.width, centered + shift)), top: node.y + clearance });
      }
    }
    if (node.summary && environment.stars) for (const gap of [24, 48, 72, 96, 128, 160, 208]) {
      for (const side of sides) for (const shift of [0, -gap / 2, gap / 2]) positions.push({ left: node.x + (side === -1 ? -clearance - gap - node.width : clearance + gap), top: node.y - node.height / 2 + shift });
      positions.push({ left: centered, top: node.y - clearance - gap - node.height }, { left: centered, top: node.y + clearance + gap });
    }
    const boxes = positions.map(({ left, top }) => ({ id: node.id, left, top, right: left + node.width, bottom: top + node.height }));
    // A close-up ring can leave only diagonal pockets inside the mobile gutter.
    if (edgeGap) for (const top of [edgeGap, height - edgeGap - node.height])
      for (const left of [edgeGap, width - edgeGap - node.width]) {
        const box = { id: node.id, left, top, right: left + node.width, bottom: top + node.height };
        if (fromStar(node, box) >= clearance) boxes.push(box);
      }
    // A projection has one answer, including its first frame. History-dependent
    // candidate order made a hover commit a different resting arrangement.
    if (node.summary && environment.restingSummaryGap !== undefined)
      boxes.sort((a, b) => {
        const difference = fromStar(node, a) - fromStar(node, b);
        // Equal sides can differ by floating-point roundoff after camera motion.
        // Preserve their authored order below a thousandth of a CSS pixel.
        return Math.abs(difference) < .001 ? 0 : difference;
      });
    return boxes;
  };
  const inBounds = (box: LabelBox) => box.left >= edgeGap && box.top >= edgeGap && box.right <= width - edgeGap && box.bottom <= height - edgeGap;
  const overlaps = (a: LabelBox, b: Omit<LabelBox, "id">) => a.left < b.right + 8 && a.right + 8 > b.left && a.top < b.bottom + 6 && a.bottom + 6 > b.top;
  type Star = NonNullable<LabelEnvironment["stars"]>[number];
  const starCells = new Map<number, Map<number, Star[]>>(), emptyCell: Star[] = [];
  const starsAt = (x: number, y: number) => starCells.get(x)?.get(y) ?? emptyCell;
  let largestStar = 0;
  for (const star of environment.stars ?? []) {
    if (![star.x, star.y, star.depth, star.radius].every(Number.isFinite) || star.depth < -1 || star.depth > 1 || star.radius <= 0) continue;
    largestStar = Math.max(largestStar, star.radius);
    const x = Math.floor(star.x / 64), y = Math.floor(star.y / 64);
    let column = starCells.get(x);
    if (!column) { column = new Map(); starCells.set(x, column); }
    const bucket = column.get(y) ?? []; bucket.push(star); column.set(y, bucket);
  }
  const starReach = largestStar + 4;
  const hitsStar = (box: LabelBox) => {
    const { left, right, top, bottom, id } = box;
    const xEnd = Math.floor((right + starReach) / 64), yEnd = Math.floor((bottom + starReach) / 64);
    for (let x = Math.floor((left - starReach) / 64); x <= xEnd; x++) {
      const column = starCells.get(x);
      if (!column) continue;
      for (let y = Math.floor((top - starReach) / 64); y <= yEnd; y++) {
        const cell = column.get(y);
        if (!cell) continue;
        for (const star of cell) {
          if (star.id === id) continue;
          const dx = star.x - Math.max(left, Math.min(right, star.x)), dy = star.y - Math.max(top, Math.min(bottom, star.y)), radius = star.radius + 4;
          if (Math.abs(dx) <= radius && Math.abs(dy) <= radius && Math.hypot(dx, dy) < radius) return true;
        }
      }
    }
    return false;
  };
  const clear = (box: LabelBox) => inBounds(box) &&
    !(environment.obstacles ?? []).some(other => overlaps(box, other)) &&
    !hitsStar(box);
  const byId = new Map(visible.map(node => [node.id, node]));
  const leaderCache = new Map<LabelBox, LabelLeader | null>();
  const leader = (box: LabelBox) => {
    if (!leaderCache.has(box)) leaderCache.set(box, labelLeader(byId.get(box.id)!, box));
    return leaderCache.get(box)!;
  };
  const guideCache = new Map<LabelBox, LabelLeader[]>();
  const guide = (box: LabelBox) => {
    if (box.guide) return box.guide;
    let lines = guideCache.get(box);
    if (!lines) { lines = leader(box) ? [leader(box)!] : []; guideCache.set(box, lines); }
    return lines;
  };
  const passesStar = (line: LabelLeader, id: string) => {
    const { x1, x2, y1, y2 } = line, dx = x2 - x1, dy = y2 - y1;
    const denominator = Math.max(.001, dx * dx + dy * dy);
    const xEnd = Math.floor((Math.max(x1, x2) + starReach) / 64);
    const lowY = Math.min(y1, y2), highY = Math.max(y1, y2);
    for (let x = Math.floor((Math.min(x1, x2) - starReach) / 64); x <= xEnd; x++) {
      const column = starCells.get(x);
      if (!column) continue;
      // A colliding star's nearest point on the segment must be within
      // starReach of this column. Skip rows outside that strip; retain
      // the original exact collision test and traversal order within it.
      let fromY = lowY, toY = highY;
      if (Math.abs(dx) > 1e-6) {
        const atLeft = Math.max(0, Math.min(1, (x * 64 - starReach - x1) / dx));
        const atRight = Math.max(0, Math.min(1, ((x + 1) * 64 + starReach - x1) / dx));
        const start = y1 + atLeft * dy, end = y1 + atRight * dy;
        fromY = Math.min(start, end) - .000001;
        toY = Math.max(start, end) + .000001;
      }
      const yEnd = Math.floor((toY + starReach) / 64);
      for (let y = Math.floor((fromY - starReach) / 64); y <= yEnd; y++) {
        const cell = column.get(y);
        if (!cell) continue;
        for (const star of cell) {
          if (star.id === id) continue;
          const t = Math.max(0, Math.min(1, ((star.x - x1) * dx + (star.y - y1) * dy) / denominator));
          const sx = star.x - x1 - t * dx, sy = star.y - y1 - t * dy, radius = star.radius + 3;
          if (Math.abs(sx) <= radius && Math.abs(sy) <= radius && Math.hypot(sx, sy) < radius) return true;
        }
      }
    }
    return false;
  };
  // Elbow alternatives share segments, even when their complete routes differ.
  // Keep exact endpoints and the owning star in this projection-only cache.
  const blockedSegments = new Map<string, ReturnType<typeof cachedSegmentTest>>();
  const segmentBlocked = (line: LabelLeader, id: string) => {
    let segments = blockedSegments.get(id);
    if (!segments) {
      const star = byId.get(id)!;
      segments = cachedSegmentTest(line => passesStar(line, id) || (environment.obstacles ?? []).some(other => {
        const coversSource = star.x >= other.left && star.x <= other.right && star.y >= other.top && star.y <= other.bottom;
        return !coversSource && leaderHitsBox(line, other);
      }));
      blockedSegments.set(id, segments);
    }
    return segments(line);
  };
  const clearAssociation = (box: LabelBox) => {
    const lines = guide(box), star = byId.get(box.id)!;
    // Without a guide, proximity is the only visible ownership cue. Clearance
    // alone allowed another (even unlabeled) star to claim the title visually.
    if (!lines.length) {
      const ownGap = fromStar(star, box) - star.radius, reach = largestStar + ownGap;
      for (let x = Math.floor((box.left - reach) / 64); x <= Math.floor((box.right + reach) / 64); x++)
        for (let y = Math.floor((box.top - reach) / 64); y <= Math.floor((box.bottom + reach) / 64); y++)
          if (starsAt(x, y).some(other => other.id !== box.id && fromStar(other, box) - other.radius <= ownGap)) return false;
    }
    // A covered source still needs an accessible name outside the covering control.
    return !lines.some(line => segmentBlocked(line, box.id));
  };
  // Every beam state shares the same immutable candidate projection. Its own
  // star/chrome association need only be checked once, independently of peers.
  const associationCache = new Map<LabelBox, boolean>();
  const reusableBoxes = new Set<LabelBox>();
  const pairCache = new Map<LabelBox, Map<LabelBox, boolean>>();
  const compatible = (box: LabelBox, other: LabelBox) => {
    if (overlaps(box, other)) return false;
    const lines = guide(box), star = byId.get(box.id)!;
    const otherLines = guide(other);
    // Two individually nearest titles can still read as one name column
    // between opposite owners. Try another existing position before accepting
    // that gestalt; a visible guide already makes the association explicit.
    const otherStar = byId.get(other.id)!;
    if (!lines.length && !otherLines.length && !star.summary && !otherStar.summary) {
      const overlap = Math.min(box.right, other.right) - Math.max(box.left, other.left);
      const gap = Math.max(box.top, other.top) - Math.min(box.bottom, other.bottom);
      const inward = (star.x < box.left && otherStar.x > other.right) || (otherStar.x < other.left && star.x > box.right);
      if (inward && overlap >= Math.min(box.right - box.left, other.right - other.left) / 2 &&
        gap <= Math.max(box.bottom - box.top, other.bottom - other.top)) return false;
    }
    return lines.every(line => !leaderHitsBox(line, other)) && otherLines.every(line => !leaderHitsBox(line, box)) &&
      lines.every(line => otherLines.every(otherLine => !leadersCross(line, otherLine)));
  };
  const fitsTogether = (box: LabelBox, placed: readonly LabelBox[]) => {
    let clear = box.guide ? undefined : associationCache.get(box);
    if (clear === undefined) { clear = clearAssociation(box); if (!box.guide) associationCache.set(box, clear); }
    if (!clear) return false;
    if (!placed.length) return true;
    // Beam alternatives revisit these ordered pairs. One-off fallback pockets
    // bypass the pair cache rather than retaining thousands of unused entries.
    let peers = pairCache.get(box);
    if (!peers && reusableBoxes.has(box)) { peers = new Map(); pairCache.set(box, peers); }
    return placed.every(other => {
      const known = peers?.get(other);
      if (known !== undefined) return known;
      const clear = compatible(box, other); peers?.set(other, clear); return clear;
    });
  };
  // Bound geometric work, not elapsed time: identical projections keep identical names.
  // Crowded disclosures may defer a title; keyboard selection and the list remain available.
  let remainingRoutePaths = MAX_VISIBLE_LABELS * 3000;
  type PrefixClearance = { horizontal: Map<number, LabelLeader | boolean>; vertical: Map<number, LabelLeader | boolean>; clearSegment: (line: LabelLeader) => boolean; clearTarget: (box: LabelBox) => boolean; baseXs: readonly number[]; baseYs: readonly number[]; baseXSet: ReadonlySet<number>; baseYSet: ReadonlySet<number> };
  // Only a disclosed title that has no straight association may turn around a name.
  // Small, bounded elbow candidates preserve its title without inventing a graph edge.
  const routed = (node: ProjectedLabel, box: LabelBox, prefixClearance: PrefixClearance): LabelBox | undefined => {
    // arrange() already excluded overlapping peers before reaching this path.
    if (remainingRoutePaths <= 0 || !prefixClearance.clearTarget(box)) return;
    const firstLine: LabelLeader = { x1: 0, y1: 0, x2: 0, y2: 0, length: 0 };
    const secondLine = { ...firstLine }, thirdLine = { ...firstLine };
    const twoLines = [firstLine, secondLine], threeLines = [firstLine, secondLine, thirdLine];
    const clamp = (at: number, min: number, max: number) => Math.max(min, Math.min(max, at));
    const ports = [{ x: box.left - 3, y: clamp(node.y, box.top + 3, box.bottom - 3) },
      { x: box.right + 3, y: clamp(node.y, box.top + 3, box.bottom - 3) },
      { x: clamp(node.x, box.left + 3, box.right - 3), y: box.top - 3 },
      { x: clamp(node.x, box.left + 3, box.right - 3), y: box.bottom + 3 }];
    let best: LabelBox | undefined, shortest = Infinity;
    // Peer barriers are fixed for this search. Copy their ordered prefix,
    // then append only new target/star axes in the original Set order.
    const xs = [...prefixClearance.baseXs], ys = [...prefixClearance.baseYs];
    const extraXs = new Set<number>(), extraYs = new Set<number>();
    const addX = (value: number) => {
      if (!prefixClearance.baseXSet.has(value) && !extraXs.has(value)) {
        extraXs.add(value); xs.push(value === 0 ? 0 : value);
      }
    };
    const addY = (value: number) => {
      if (!prefixClearance.baseYSet.has(value) && !extraYs.has(value)) {
        extraYs.add(value); ys.push(value === 0 ? 0 : value);
      }
    };
    const barrier = (left: number, right: number, top: number, bottom: number) => {
      addX(left - 5); addX(right + 5); addY(top - 5); addY(bottom + 5);
    };
    barrier(box.left, box.right, box.top, box.bottom);
    const left = Math.min(node.x, box.left) - 24, right = Math.max(node.x, box.right) + 24;
    const top = Math.min(node.y, box.top) - 24, bottom = Math.max(node.y, box.bottom) + 24;
    for (const star of environment.stars ?? []) {
      if (star.id !== node.id && star.depth >= -1 && star.depth <= 1 && star.radius > 0 &&
        star.x + star.radius >= left && star.x - star.radius <= right &&
        star.y + star.radius >= top && star.y - star.radius <= bottom)
        barrier(star.x - star.radius, star.x + star.radius, star.y - star.radius, star.y + star.radius);
    }
    // Most elbow alternatives lose on bounds or length. Reuse numeric point
    // storage and create a guide only when that alternative can still win.
    const pointX = [node.x, 0, 0, 0], pointY = [node.y, 0, 0, 0];
    const distance = (dx: number, dy: number) => dx === 0 ? Math.abs(dy) : dy === 0 ? Math.abs(dx) : Math.hypot(dx, dy);
    const reach = Math.min(240, Math.max(width, height), restingReach(node));
    const clearPrefix = (x: number, y: number) => {
      const cache = y === node.y ? prefixClearance.horizontal : prefixClearance.vertical, key = y === node.y ? x : y;
      const known = cache.get(key);
      if (known !== undefined) return known;
      const length = distance(x - node.x, y - node.y);
      // An omitted first bend has no fixed first segment to reject here.
      if (length <= .001) return true;
      let clear = length > node.radius + 3 && node.x >= 2 && node.x <= width - 2 && node.y >= 2 && node.y <= height - 2 &&
        x >= 2 && x <= width - 2 && y >= 2 && y <= height - 2;
      if (clear) {
        firstLine.x1 = node.x + (x - node.x) / length * (node.radius + 3);
        firstLine.y1 = node.y + (y - node.y) / length * (node.radius + 3);
        firstLine.x2 = x; firstLine.y2 = y;
        firstLine.length = distance(x - firstLine.x1, y - firstLine.y1);
        clear = prefixClearance.clearSegment(firstLine);
      }
      // Retain the exact trim and length already computed for this axis.
      // Scratch segments and accepted guides always get their own values.
      const value = clear ? { ...firstLine } : false;
      cache.set(key, value); return value;
    };
    const horizontal: (LabelLeader | boolean | undefined)[] = [], vertical: (LabelLeader | boolean | undefined)[] = [];
    for (const port of ports) {
      const consider = (prefix: LabelLeader | true, bx: number, by: number, cx?: number, cy?: number) => {
        pointX[0] = node.x; pointY[0] = node.y;
        let count = 1;
        if (distance(bx - node.x, by - node.y) > .001) { pointX[count] = bx; pointY[count++] = by; }
        if (cx !== undefined && distance(cx - bx, cy! - by) > .001) { pointX[count] = cx; pointY[count++] = cy!; }
        // Compare original neighbours, including an omitted near-duplicate bend.
        if (distance(port.x - (cx ?? bx), port.y - (cy ?? by)) > .001) { pointX[count] = port.x; pointY[count++] = port.y; }
        if (count < 3) return;
        for (let i = 0; i < count; i++)
          if (pointX[i] < 2 || pointX[i] > width - 2 || pointY[i] < 2 || pointY[i] > height - 2) return;
        if (prefix === true) {
          // An omitted first bend has no cached first segment.
          const firstDistance = distance(pointX[1] - node.x, pointY[1] - node.y);
          if (firstDistance <= node.radius + 3) return;
          pointX[0] = node.x + (pointX[1] - node.x) / firstDistance * (node.radius + 3);
          pointY[0] = node.y + (pointY[1] - node.y) / firstDistance * (node.radius + 3);
        } else {
          pointX[0] = prefix.x1; pointY[0] = prefix.y1;
        }
        let length = prefix === true ? 0 : prefix.length;
        for (let i = prefix === true ? 1 : 2; i < count; i++) length += distance(pointX[i] - pointX[i - 1], pointY[i] - pointY[i - 1]);
        if (length > reach || length >= shortest) return;
        const segments = count === 3 ? twoLines : threeLines;
        for (let i = 1; i < count; i++) {
          const line = segments[i - 1];
          line.x1 = pointX[i - 1]; line.y1 = pointY[i - 1]; line.x2 = pointX[i]; line.y2 = pointY[i];
          line.length = i === 1 && prefix !== true ? prefix.length : distance(line.x2 - line.x1, line.y2 - line.y1);
        }
        // Entry already checked box overlap and peer guides against this box.
        // A nonempty route needs only its own clearance and its new segments.
        if (segments.some(line => leaderHitsBox(line, box, 0)) || segments.some(line => !prefixClearance.clearSegment(line))) return;
        // Only an accepted answer escapes; the next trial reuses the scratch lines.
        best = { ...box, guide: segments.map(line => ({ ...line })) }; shortest = length;
        return;
      };
      if (remainingRoutePaths-- <= 0) return best;
      const verticalPrefix = clearPrefix(node.x, port.y);
      if (verticalPrefix) consider(verticalPrefix, node.x, port.y);
      if (remainingRoutePaths-- <= 0) return best;
      const horizontalPrefix = clearPrefix(port.x, node.y);
      if (horizontalPrefix) consider(horizontalPrefix, port.x, node.y);
      // The first segment is independent of the destination port. Check it
      // once per axis value, but consume every original trial in its order.
      for (let index = 0; index < xs.length; index++) {
        if (remainingRoutePaths-- <= 0) return best;
        const x = xs[index];
        const clear = horizontal[index] ?? (horizontal[index] = clearPrefix(x, node.y));
        if (clear) consider(clear, x, node.y, x, port.y);
      }
      for (let index = 0; index < ys.length; index++) {
        if (remainingRoutePaths-- <= 0) return best;
        const y = ys[index];
        const clear = vertical[index] ?? (vertical[index] = clearPrefix(node.x, y));
        if (clear) consider(clear, node.x, y, port.x, y);
      }
    }
    return best;
  };
  // Resolve constrained summaries first; a flexible earlier label can yield its side.
  const options = new Map<string, LabelBox[]>();
  const optionsFor = (node: ProjectedLabel) => {
    let available = options.get(node.id);
    if (!available) { available = positionsFor(node).filter(box => clear(box) && fromStar(node, box) <= restingReach(node) && fitsTogether(box, [])); available.forEach(box => reusableBoxes.add(box)); options.set(node.id, available); }
    return available;
  };
  if (environment.stars) {
    const summaries = ordered.filter(node => node.summary && node.id !== selected).slice(0, MAX_VISIBLE_LABELS * 2).sort((a, b) =>
      (b.importance ?? 0) - (a.importance ?? 0) || optionsFor(a).length - optionsFor(b).length || nearby(a, b));
    ordered.splice(priority.length + disclosed.length, summaries.length, ...summaries);
  }
  // The fallback keeps the label off its own body, then takes the nearest grid spot within reach.
  // Peer arrangements change, but a star's fallback grid and distance order do not.
  // The object key also keeps distinct candidate geometries with the same id separate.
  const fallbackPositions = new Map<ProjectedLabel, { boxes: LabelBox[]; viable: number[]; next: Generator<LabelBox> }>();
  const nearestFree = (node: ProjectedLabel, placed: readonly LabelBox[], allowTurn = false): LabelBox | undefined => {
    if (allowTurn && remainingRoutePaths <= 0) return;
    // These peers stay fixed while testing target boxes. A later search gets
    // fresh prefix maps even when it reuses the same mutable placed array.
    let prefixClearance: PrefixClearance | undefined;
    if (allowTurn) {
      const peerLines = placed.flatMap(other => guide(other));
      const baseXSet = new Set<number>(), baseYSet = new Set<number>();
      for (const other of placed) {
        baseXSet.add(other.left - 5); baseXSet.add(other.right + 5);
        baseYSet.add(other.top - 5); baseYSet.add(other.bottom + 5);
      }
      prefixClearance = { horizontal: new Map(), vertical: new Map(),
        baseXs: [...baseXSet], baseYs: [...baseYSet], baseXSet, baseYSet,
        clearTarget: box => !peerLines.some(line => leaderHitsBox(line, box)),
        clearSegment: cachedSegmentTest(line => {
        // Only endpoint-based conflicts are shared. Target-box and route
        // structure checks remain with each candidate in routed().
        return !segmentBlocked(line, node.id) && !placed.some(other => leaderHitsBox(line, other)) &&
          !peerLines.some(other => leadersCross(line, other));
      }) };
    }
    // This search visits fixed-size fallback boxes. Every column on the same
    // grid row shares the same vertical peers; a later search starts fresh.
    const rowPeers = new Map<number, readonly LabelBox[]>();
    const usable = (box: LabelBox) => {
      let peers = rowPeers.get(box.top);
      if (!peers) {
        peers = placed.filter(other => box.top < other.bottom + 6 && box.bottom + 6 > other.top);
        rowPeers.set(box.top, peers);
      }
      return !peers.some(other => box.left < other.right + 8 && box.right + 8 > other.left);
    };
    const arrange = (box: LabelBox) => usable(box) ? fitsTogether(box, placed) ? box : allowTurn ? routed(node, box, prefixClearance!) : undefined : undefined;
    let fallback = fallbackPositions.get(node);
    if (!fallback) {
      const reach = Math.min(node.summary && environment.restingSummaryGap === undefined ? Math.hypot(width, height) : 240, Math.max(width, height), restingReach(node));
      const minimum = node.radius + 4;
      // Distance bands retain the full grid's lattice, global distance order
      // and row-major ties, without building far-away pockets we never visit.
      const next = function* (): Generator<LabelBox> {
        if (!Number.isFinite(reach) || reach < minimum) return;
        const topStart = Math.max(edgeGap, Math.floor((node.y - reach - node.height) / 12) * 12);
        const leftStart = Math.max(edgeGap, Math.floor((node.x - reach - node.width) / 12) * 12);
        const topEnd = Math.min(height - edgeGap - node.height, node.y + reach);
        const leftEnd = Math.min(width - edgeGap - node.width, node.x + reach);
        let previous = -1, band = Math.min(reach, Math.max(32, minimum + 12));
        for (;;) {
          const spots: { box: LabelBox; distance: number }[] = [];
          // Include an extra lattice cell around each crop; exact distance
          // decides membership even at fractional bounds or inverted boxes.
          const top = topStart + Math.max(0, Math.floor((node.y - band - Math.max(0, node.height) - topStart) / 12)) * 12;
          const left = leftStart + Math.max(0, Math.floor((node.x - band - Math.max(0, node.width) - leftStart) / 12)) * 12;
          for (let y = top; y <= Math.min(topEnd, node.y + band + Math.max(0, -node.height) + 12); y += 12)
            for (let x = left; x <= Math.min(leftEnd, node.x + band + Math.max(0, -node.width) + 12); x += 12) {
              const box = { id: node.id, left: x, top: y, right: x + node.width, bottom: y + node.height }, distance = fromStar(node, box);
              if (distance >= minimum && distance > previous && distance <= band) spots.push({ box, distance });
            }
          spots.sort((a, b) => a.distance - b.distance);
          for (const spot of spots) yield spot.box;
          if (band >= reach) return;
          previous = band; band = Math.min(reach, band * 2);
        }
      };
      fallback = { boxes: [], viable: [], next: next() }; fallbackPositions.set(node, fallback);
    }
    // Ordinary titles cannot retry with an elbow. After the route budget
    // is exhausted, any new straight search is also one-off. Avoid filling
    // projection-wide Maps with pockets this search never reads again.
    if (!allowTurn && !fallback.boxes.length &&
      (remainingRoutePaths <= 0 || !node.summary && !environment.starTitles?.exempt?.has(node.id))) {
      fallbackPositions.delete(node);
      for (const box of fallback.next) {
        if (!clear(box) || !usable(box)) continue;
        const line = labelLeader(byId.get(box.id)!, box);
        if (line && passesStar(line, node.id)) continue;
        if (fitsTogether(box, placed)) return box;
      }
      return;
    }
    for (let index = 0; ; index++) {
      if (allowTurn && remainingRoutePaths <= 0) break;
      let box = fallback.boxes[index];
      if (!box) {
        const next = fallback.next.next();
        if (next.done) break;
        box = next.value; fallback.boxes.push(box);
      }
      if (!fallback.viable[index]) fallback.viable[index] = clear(box) ? 2 : 1;
      if (fallback.viable[index] !== 2) continue;
      const arranged = arrange(box); if (arranged) return arranged;
    }
  };
  // Keep the base ranking stable; interaction can reveal a deferred name.
  const boxes: LabelBox[] = [];
  const rationed = (node: ProjectedLabel) => !!environment.starTitles && !node.summary && node.id !== selected &&
    !environment.starTitles.exempt?.has(node.id) && (!!environment.starTitles.exempt || (node.body ?? node.radius) < CLOSE_STAR_LABEL_RADIUS);
  let rationedTitles = 0;
  const important = !environment.stars ? [] : disclosed.length
    ? disclosed.slice(0, MAX_VISIBLE_LABELS - priority.length).sort((a, b) => optionsFor(a).length - optionsFor(b).length || nearby(a, b))
    : ordered.filter(node => node.summary && (node.importance ?? 0) > 0 && node.id !== selected).slice(0, 8);
  if (important.length > 1) {
    for (const node of priority) { const box = optionsFor(node)[0]; if (box) boxes.push(box); }
    // Resolve opened titles or prominent group names together, including their leaders.
    let states = [{ boxes: [...boxes], cost: 0 }];
    for (const node of important) {
      const next = states.flatMap(state => [
        ...optionsFor(node).slice(0, 52).flatMap((box, index) => !fitsTogether(box, state.boxes) ? [] : [{ boxes: [...state.boxes, box], cost: state.cost + index + (leader(box)?.length ?? 0) / 12 }]),
        { boxes: state.boxes, cost: state.cost + 10000 },
      ]);
      states = next.sort((a, b) => a.cost - b.cost).slice(0, 24);
    }
    boxes.splice(0, boxes.length, ...states[0].boxes);
  }
  for (const [attempt, node] of ordered.entries()) {
    if (attempt >= MAX_VISIBLE_LABELS * 4) break;
    if (boxes.some(box => box.id === node.id)) continue;
    if (rationed(node) && rationedTitles >= environment.starTitles!.limit) continue;
    let box = optionsFor(node).find(position => fitsTogether(position, boxes));
    if (!box && node.summary && environment.stars) for (const candidate of optionsFor(node)) {
      const collisions = boxes.filter(other => overlaps(candidate, other));
      if (collisions.length > 2 || collisions.some(other => other.id === selected || (visible.find(candidate => candidate.id === other.id)?.importance ?? 0) > (node.importance ?? 0))) continue;
      const shifted: LabelBox[] = [];
      for (const other of collisions) {
        const alternative = options.get(other.id)?.find(position => !overlaps(position, candidate) &&
          !boxes.some(existing => !collisions.includes(existing) && overlaps(position, existing)) && !shifted.some(existing => overlaps(position, existing)));
        if (!alternative) break;
        shifted.push(alternative);
      }
      const next = [...boxes.filter(existing => !collisions.includes(existing)), ...shifted];
      if (shifted.length === collisions.length && fitsTogether(candidate, next) && next.every((box, index) => fitsTogether(box, next.slice(0, index)))) {
        for (const replacement of shifted) boxes[boxes.findIndex(existing => existing.id === replacement.id)] = replacement;
        box = candidate; break;
      }
    }
    // Fill a close diagonal pocket before deferring a title or a prominent group name.
    if (!box && environment.stars && (!node.summary || (node.importance ?? 0) > 0)) box = nearestFree(node, boxes);
    if (!box && (environment.starTitles?.exempt?.has(node.id) || node.summary && environment.restingSummaryGap === undefined)) {
      box = nearestFree(node, boxes, true);
      // A newly constrained guide may need a pocket already taken by another
      // disclosed title. Reconsider one such title before deferring either name.
      if (!box && environment.starTitles?.reach === undefined && remainingRoutePaths > 0) for (const other of boxes.filter(other => other.id !== selected && environment.starTitles?.exempt?.has(other.id))) {
        if (remainingRoutePaths <= 0) break;
        const rest = boxes.filter(existing => existing !== other);
        const candidate = nearestFree(node, rest, true);
        if (!candidate) continue;
        const replacement = nearestFree(byId.get(other.id)!, [...rest, candidate], true);
        if (!replacement) continue;
        boxes[boxes.indexOf(other)] = replacement; box = candidate; break;
      }
    }
    if (box) { boxes.push(box); if (rationed(node)) rationedTitles++; }
    if (boxes.length === MAX_VISIBLE_LABELS) break;
  }
  if (!hovered || boxes.some(box => box.id === hovered)) return boxes;
  const node = visible.find(candidate => candidate.id === hovered);
  if (!node) return boxes;
  let insertion: LabelBox | undefined;
  let fewestCollisions = Infinity;
  for (const position of positionsFor(node)) {
    if (!clear(position) || boxes.some(box => (box.id === selected || byId.get(box.id)?.summary) && overlaps(position, box)) || !fitsTogether(position, boxes.filter(box => !overlaps(position, box)))) continue;
    const collisions = boxes.filter(box => overlaps(position, box)).length;
    if (collisions < fewestCollisions) {
      insertion = position;
      fewestCollisions = collisions;
    }
  }
  if (!insertion) return boxes;
  const survivors = boxes.filter(box => !overlaps(insertion, box));
  if (survivors.length === MAX_VISIBLE_LABELS) {
    const lastOrdinary = survivors.map(box => box.id !== selected && !byId.get(box.id)?.summary).lastIndexOf(true);
    if (lastOrdinary < 0) return boxes;
    survivors.splice(lastOrdinary, 1);
  }
  return [...survivors, insertion];
}
export const memoryKindName: Record<string, string> = { record: "일반 기록", fact: "사실", decision: "결정", preference: "선호", idea: "아이디어" };
/** SpriteMaterial.sizeAttenuation=false projects these local units to CSS pixels. */
export function spriteScale(pixels: number, viewportHeight: number, projectionY: number): number {
  if (![pixels, viewportHeight, projectionY].every(Number.isFinite) || pixels <= 0 || viewportHeight <= 0 || projectionY <= 0) return 0;
  return 2 * pixels / (viewportHeight * projectionY);
}

// Distant stars must be able to shrink with their projected spacing. A fixed
// 26px floor turned a fitted dense constellation into a solid white disc.
export const MIN_KNOWLEDGE_STAR_PIXELS = 4;
export const FOCUSED_KNOWLEDGE_STAR_PIXELS = 72;
/** Count controls one bounded visual scale, shared by glyphs, hit areas and packing. */
export function summaryAppearance(count: number): { pixels: number; samples: number } {
  if (!Number.isFinite(count) || count <= 0) return { pixels: 0, samples: 0 };
  if (count >= 100) return { pixels: 136, samples: 24 };
  if (count >= 50) return { pixels: 92, samples: 20 };
  if (count >= 30) return { pixels: 64, samples: 16 };
  if (count >= 10) return { pixels: 42, samples: 12 };
  return { pixels: 28, samples: 10 };
}
const KNOWLEDGE_STAR_WORLD_SIZE = 14;
/** Unclamped visual diameter; even unresolved stars keep their true depth in the light. */
export function starPerspectiveSize(depth: number, viewportHeight: number, projectionY: number): number {
  if (![depth, viewportHeight, projectionY].every(Number.isFinite) || depth <= 0 || viewportHeight <= 0 || projectionY <= 0) return 0;
  return KNOWLEDGE_STAR_WORLD_SIZE * (viewportHeight / depth) * projectionY / 2;
}
/** Continuous camera-depth contrast, including beyond the distant size floor. */
export function stellarDepth(perspectivePixels: number): number {
  return Number.isFinite(perspectivePixels) && perspectivePixels > 0 ? perspectivePixels / (perspectivePixels + KNOWLEDGE_STAR_WORLD_SIZE) : 0;
}
/** Perspective diameter in CSS pixels, shared by rendering, picking and projected labels. */
export function nodeScreenSize(kind: string, depth: number, viewportHeight: number, projectionY: number): number {
  const perspective = starPerspectiveSize(depth, viewportHeight, projectionY);
  if (perspective <= 0) return 0;
  if (kind !== "document" && kind !== "memory") return 10;
  return Math.min(140, Math.max(MIN_KNOWLEDGE_STAR_PIXELS, perspective));
}
export const LAYOUT_WORLD_SPACING = 31;
export const DEFAULT_LINK_PIXELS = 24;
/** Keep a readable existing zoom; otherwise bound magnification by the ordinary step. Large content still fits. */
export function coreCameraDistance(fitDistance: number, viewportHeight: number, projectionY: number, currentDistance = Infinity): number {
  return Math.max(fitDistance, Math.min(currentDistance, LAYOUT_WORLD_SPACING * viewportHeight * projectionY / (2 * DEFAULT_LINK_PIXELS)));
}
/** Keep an already close camera; otherwise reach the visible surface on selection. */
export function focusedCameraDistance(currentDistance: number, viewportHeight: number, projectionY: number): number {
  if (![currentDistance, viewportHeight, projectionY].every(Number.isFinite) || currentDistance <= 0 || viewportHeight <= 0 || projectionY <= 0) return currentDistance;
  return Math.min(currentDistance, KNOWLEDGE_STAR_WORLD_SIZE * viewportHeight * projectionY / (2 * FOCUSED_KNOWLEDGE_STAR_PIXELS));
}
/** Clear the corona and padded ring textures with one footprint for labels and picking. */
export function nodeScreenMetrics(size: number, selected: boolean, changed: boolean) {
  if (!Number.isFinite(size) || size <= 0) return { body: 0, selection: 0, change: 0, hit: 0, radius: 0 };
  // The ring's 112px circle occupies only part of its 128px texture.
  const selection = Math.max(27, size + 12) * (128 / 112), change = Math.max(36, size + 24) * (128 / 112);
  const extent = changed ? change : selected ? selection : size;
  return { body: size, selection, change, hit: Math.max(36, extent), radius: extent / 2 };
}
/** A summary's body, rings and labels all use its count-based screen footprint. */
export function nodeVisualRadius(size: number, selected: boolean, changed: boolean, summaryCount = 0): number {
  if (!Number.isFinite(size) || size <= 0) return 0;
  return nodeScreenMetrics(summaryCount > 0 ? summaryAppearance(summaryCount).pixels : size, selected, changed).radius;
}
/** A summary's ring responds to a grab and settles after release without moving its stars or hit area. */
export type SummaryHaloMotion = { id: string; startedAt: number; releasedAt: number | null; releaseScale: number };
export function summaryHaloScale(motion: SummaryHaloMotion | null, id: string, now: number, reduced: boolean): number {
  if (!motion || motion.id !== id || reduced || !Number.isFinite(now)) return 1;
  if (motion.releasedAt !== null) {
    const elapsed = Math.max(0, now - motion.releasedAt);
    return elapsed >= 450 ? 1 : 1 + (motion.releaseScale - 1) * Math.exp(-elapsed / 170) * Math.cos(elapsed / 85);
  }
  const elapsed = Math.max(0, now - motion.startedAt);
  return 1 + .08 * (1 - Math.exp(-elapsed / 120)) + .025 * Math.sin(elapsed / 70);
}
/** Cosmetic motion is independent of graph status, identity, layout and hit bounds. */
export function starPhase(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296 * Math.PI * 2;
}
// A bounded spectrum keeps the stars luminous on the dark sky. Identity and
// taxonomy, rather than render timing, choose each color.
const documentStars = ["#8ecbff", "#6cc6ef", "#6bd5be", "#9bcf82", "#a0baff", "#bc9ee9", "#d694d1", "#79cfdb"];
const memoryStars = ["#f2ca79", "#f3ac77", "#e9969f", "#c89bdf", "#96b9e9", "#8ad0a7", "#e7a8b9", "#e4d17d"];
/** Stable variation; an explicit single taxonomy marker gives its members one color. */
export function starColor(node: { id: string; kind: string; taxonomyColor?: string }): string {
  if (node.taxonomyColor) return node.taxonomyColor;
  const palette = node.kind === "memory" ? memoryStars : documentStars;
  return palette[Math.floor(starPhase(node.id) / (Math.PI * 2) * palette.length)];
}
export function starShape(id: string): number {
  return Math.floor(starPhase(`${id}|shape`) / (Math.PI * 2) * 4);
}
export type StarClock = { seconds: number; lastTime: number | null };
/** Use the renderer's clock; discard suspension gaps and freeze at the current surface. */
export function advanceStarClock(clock: StarClock, now: number, reduced: boolean): number {
  if (!Number.isFinite(now)) return clock.seconds;
  const delta = clock.lastTime === null ? 0 : (now - clock.lastTime) / 1000;
  clock.lastTime = now;
  if (!reduced && delta > 0 && delta <= .25) clock.seconds += delta;
  return clock.seconds;
}
/** A smooth size blend moves from a distant core/glint pulse to a resolved stellar surface. */
export function starMotion(pixels: number, phase: number, seconds: number) {
  const t = Number.isFinite(pixels) ? Math.max(0, Math.min(1, (pixels - 36) / 64)) : 0;
  const detail = t * t * (3 - 2 * t);
  const time = Number.isFinite(seconds) ? seconds : 0;
  const initial = Number.isFinite(phase) ? phase : 0;
  const turn = Math.PI * 2;
  const seed = ((initial / turn) % 1 + 1) % 1;
  const period = 32 + 24 * seed;
  // A brief, gently eased crest every 7 seconds, offset independently for each star.
  const pulse = (.5 + .5 * Math.sin((time % 7) * turn / 7 + initial % turn)) ** 4;
  return {
    detail,
    period,
    tilt: Math.sin(seed * turn * 3 + .7) * 32 * Math.PI / 180,
    rotation: ((seed * turn + (time % period) * turn / period) % turn + turn) % turn,
    shimmer: 1 - .3 * (1 - detail) * (1 - pulse),
  };
}

/** Rank already-valid sprite hits in CSS pixels, independent of depth and viewport aspect. */
export function screenPickDistance(center: { x: number; y: number; z: number }, cursor: { x: number; y: number }, width: number, height: number): number {
  if (![center.x, center.y, center.z, cursor.x, cursor.y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || center.z < -1 || center.z > 1) return Infinity;
  return Math.hypot((center.x - cursor.x) * width / 2, (center.y - cursor.y) * height / 2);
}
