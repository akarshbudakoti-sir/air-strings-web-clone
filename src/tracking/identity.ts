import { coverPoint, distance, mix } from '../core/geometry';
import type { HandFrame } from '../core/strings';
import type { RawHand } from './types';

type Slot = { id: string; hand?: RawHand; seen: number };
const holdMs = 185;

/** Resolve result ordering by wrist motion first; handedness is only a soft tie-breaker. */
export class HandIdentity {
  private slots: Slot[] = [
    { id: 'a', seen: -Infinity },
    { id: 'b', seen: -Infinity },
  ];

  reset() {
    for (const slot of this.slots) {
      slot.hand = undefined;
      slot.seen = -Infinity;
    }
  }

  resolve(
    raw: readonly RawHand[],
    time: number,
    limit: number,
    shape: { vw: number; vh: number; width: number; height: number },
  ): HandFrame[] {
    const hands = raw
      .filter(
        ({ points }) =>
          points.length === 21 &&
          points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)),
      )
      .slice(0, 2);
    const cost = (hand: RawHand | undefined, slot: Slot) => {
      if (!hand) return 0;
      if (!slot.hand || time - slot.seen > holdMs) {
        return hand.handedness === (slot.id === 'a' ? 'Left' : 'Right') ? 0.105 : 0.125;
      }
      return (
        distance(hand.points[0]!, slot.hand.points[0]!) +
        (hand.handedness && slot.hand.handedness && hand.handedness !== slot.hand.handedness
          ? 0.085
          : 0)
      );
    };
    const [first, second] = hands;
    const s0 = this.slots[0]!;
    const s1 = this.slots[1]!;
    const normal = cost(first, s0) + cost(second, s1) <= cost(second, s0) + cost(first, s1);
    const assigned = normal ? [first, second] : [second, first];
    const result: HandFrame[] = [];
    for (let i = 0; i < this.slots.length; i++) {
      const hand = assigned[i];
      const slot = this.slots[i]!;
      if (!hand) continue;
      const previous = slot.hand;
      const gap = time - slot.seen;
      let points = hand.points;
      if (
        previous &&
        gap > 0 &&
        gap < 110 &&
        distance(hand.points[0]!, previous.points[0]!) < 0.17
      ) {
        points = hand.points.map((p, j) => {
          const before = previous.points[j]!;
          const factor = Math.min(1, Math.max(0.63, distance(p, before) * 18));
          return { x: mix(before.x, p.x, factor), y: mix(before.y, p.y, factor), z: p.z };
        });
      }
      slot.hand = { ...hand, points };
      slot.seen = time;
      result.push({
        id: slot.id,
        points: points.map((p) => coverPoint(p, shape.vw, shape.vh, shape.width, shape.height)),
      });
    }
    return result.slice(0, limit);
  }
}
