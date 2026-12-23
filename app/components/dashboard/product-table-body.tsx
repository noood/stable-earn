"use client";

import { Component, createRef, type ReactNode } from "react";
import { readMotionDuration } from "../css-time";

type Props = { children: ReactNode; editing: boolean; motionScope?: string };
type RowPosition = { bounds: DOMRect; opacity?: string };
type TableSnapshot = {
  bounds: DOMRect;
  rows: Map<string, RowPosition>;
  anchorId?: string;
  viewportTop: number;
};

function productRows(body: HTMLTableSectionElement) {
  return Array.from(body.querySelectorAll<HTMLTableRowElement>("tr[data-product-row-id]"));
}

// Measure before and after the same React commit so a user's scroll between
// renders doesn't get mistaken for movement caused by the table update.
export class ProductTableBody extends Component<Props, object, TableSnapshot | null> {
  private readonly bodyRef = createRef<HTMLTableSectionElement>();
  private readonly animations = new Map<HTMLTableRowElement, Animation>();
  private motionPreference?: MediaQueryList;

  componentDidMount() {
    this.motionPreference = window.matchMedia("(prefers-reduced-motion: no-preference)");
    this.motionPreference.addEventListener("change", this.settleRows);
    window.addEventListener("resize", this.settleRows);
  }

  componentWillUnmount() {
    this.motionPreference?.removeEventListener("change", this.settleRows);
    window.removeEventListener("resize", this.settleRows);
    this.settleRows();
  }

  private settleRows = () => {
    for (const animation of this.animations.values()) animation.cancel();
    this.animations.clear();
  };

  getSnapshotBeforeUpdate(previous: Props): TableSnapshot | null {
    const body = this.bodyRef.current;
    if (!body || !this.props.motionScope || previous.motionScope !== this.props.motionScope) return null;

    const bounds = body.getBoundingClientRect();
    const viewportTop = document.querySelector(".top-nav")?.getBoundingClientRect().bottom ?? 0;
    const rows = new Map<string, RowPosition>();
    let anchorId: string | undefined;
    for (const row of productRows(body)) {
      const id = row.dataset.productRowId!;
      const position = row.getBoundingClientRect();
      rows.set(id, {
        bounds: position,
        opacity: this.animations.has(row) ? getComputedStyle(row).opacity : undefined,
      });
      // A row crossing the visible top edge is the first one the user can read.
      // A row starting inside the viewport leaves room for an insertion to animate.
      if (window.scrollY > 0 && position.top < viewportTop && position.bottom > viewportTop) anchorId = id;
    }
    return { bounds, rows, anchorId, viewportTop };
  }

  componentDidUpdate(_previous: Props, _state: object, before: TableSnapshot | null) {
    this.settleRows();
    const body = this.bodyRef.current;
    if (!body || !before) return;

    const bounds = body.getBoundingClientRect();
    if (Math.abs(before.bounds.width - bounds.width) >= .5) return;
    const rows = productRows(body);
    const anchorId = before.anchorId;
    const anchor = anchorId ? rows.find((row) => row.dataset.productRowId === anchorId) : undefined;
    if (anchor && anchorId) {
      const oldTop = before.rows.get(anchorId)!.bounds.top;
      const newTop = anchor.getBoundingClientRect().top;
      // Only compensate for changes within the table above this row, and only
      // for the offset the browser's own scroll anchoring hasn't absorbed.
      if (Math.abs((newTop - bounds.top) - (oldTop - before.bounds.top)) >= .5 && Math.abs(newTop - oldTop) >= .5) {
        window.scrollBy({ top: newTop - oldTop, behavior: "instant" });
      }
    }

    if (!this.motionPreference?.matches) return;
    const duration = readMotionDuration(getComputedStyle(body), "--motion-panel");
    if (!duration) return;

    // Measure all target heights before starting any animation. Animating in
    // normal layout lets the following rows move with the space opening up.
    const targets = rows.map((row) => ({ row, bounds: row.getBoundingClientRect() }));
    for (const { row, bounds: target } of targets) {
      const from = before.rows.get(row.dataset.productRowId!);
      const startHeight = from?.bounds.height ?? 0;
      const visible = target.top < window.innerHeight && target.bottom > before.viewportTop;
      const wasVisible = from
        ? from.bounds.top < window.innerHeight && from.bounds.bottom > before.viewportTop
        : target.top >= before.viewportTop;
      if (!visible || !wasVisible || Math.abs(startHeight - target.height) < .5) continue;
      if (this.props.editing && from && from.opacity === undefined) continue;

      const start: Keyframe = { height: `${startHeight}px`, overflow: "clip" };
      const end: Keyframe = { height: `${target.height}px`, overflow: "clip" };
      if (!from || from.opacity !== undefined) {
        start.opacity = from?.opacity ?? 0;
        end.opacity = getComputedStyle(row).opacity;
      }
      const animation = row.animate([start, end], { duration, easing: "ease-out", fill: "backwards" });
      this.animations.set(row, animation);
      void animation.finished.then(() => {
        if (this.animations.get(row) === animation) this.animations.delete(row);
      }, () => {});
    }
  }

  render() {
    return <tbody ref={this.bodyRef}>{this.props.children}</tbody>;
  }
}
