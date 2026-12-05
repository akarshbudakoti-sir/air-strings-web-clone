export interface Point {
  x: number;
  y: number;
  z?: number;
}
export interface Metric {
  x: number;
  y: number;
}

export const unitMetric: Metric = { x: 1, y: 1 };
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
export const scale = (p: Point, s: number): Point => ({ x: p.x * s, y: p.y * s });
export const toMetric = (p: Point, metric: Metric): Point => ({
  x: p.x * metric.x,
  y: p.y * metric.y,
});
export const distance = (a: Point, b: Point, metric: Metric = unitMetric) =>
  Math.hypot((a.x - b.x) * metric.x, (a.y - b.y) * metric.y);
export const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function viewportMetric(width: number, height: number): Metric {
  const longest = Math.max(width, height, 1);
  return { x: width / longest, y: height / longest };
}

/** Map unmirrored, video-normalized landmarks to a mirrored object-fit:cover viewport. */
export function coverPoint(p: Point, vw: number, vh: number, width: number, height: number): Point {
  if (vw <= 0 || vh <= 0 || width <= 0 || height <= 0) return { x: 1 - p.x, y: p.y };
  const fit = Math.max(width / vw, height / vh);
  return {
    x: 0.5 + (0.5 - p.x) * ((vw * fit) / width),
    y: 0.5 + (p.y - 0.5) * ((vh * fit) / height),
    z: p.z,
  };
}

export function perpendicularSpeed(a: Point, b: Point, v: Point, metric: Metric = unitMetric) {
  const axis = toMetric(sub(b, a), metric);
  const len = Math.hypot(axis.x, axis.y);
  return len > 1e-6 ? Math.abs(cross(axis, toMetric(v, metric))) / len : 0;
}

/** Strict intersection across the center portion of a string, plus a speed for weighting. */
export function crossingSpeed(
  a: Point,
  b: Point,
  from: Point,
  to: Point,
  dt: number,
  metric = unitMetric,
) {
  const segment = sub(b, a);
  const sweep = sub(to, from);
  const denominator = cross(segment, sweep);
  if (Math.abs(denominator) < 1e-7 || dt <= 0) return 0;
  const offset = sub(from, a);
  const atString = cross(offset, sweep) / denominator;
  const atSweep = cross(offset, segment) / denominator;
  return atString >= 0.09 && atString <= 0.91 && atSweep > 0 && atSweep <= 1
    ? perpendicularSpeed(a, b, scale(sweep, 1 / dt), metric)
    : 0;
}
