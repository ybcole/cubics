export interface PreparedPreview {
  url: string;
  bytes: number;
  pixels: number;
  /** Guest body size when this image was captured (CSS pixels); readable
   * even while the guest itself is display:none during movement. */
  containerWidth: number;
  containerHeight: number;
  release(): void;
}
interface PreviewWork {
  enqueue(key: object, run: () => void, priority?: number): void;
  cancel(key: object): void;
}
interface PreviewClock { now(): number; every(callback: () => void, ms: number): number; stop(id: number): void }

const REFRESH_MS = 1500;

/** Local-only bounded LRU; no persistence or workspace metadata. */
export function createPreviewCoordinator(work: PreviewWork, clock: PreviewClock,
  limits = { count: 128, bytes: 128 * 1024 * 1024, pixels: 64_000_000 }) {
  interface Record {
    alive: boolean; visible: boolean; version: number; last: number; publishing: object;
    capture: (signal: AbortSignal, maxPixels: number, immediate?: boolean) => Promise<PreparedPreview>; update: (image: PreparedPreview | null) => void;
    image: PreparedPreview | null; prepared: PreparedPreview | null; controller: AbortController | null;
  }
  const records = new Set<Record>(), pending = new Set<Record>(), cached = new Map<Record, PreparedPreview>();
  const worker = {};
  let active = false, interval: number | null = null, bytes = 0, pixels = 0;
  const drop = (record: Record, notify = true) => {
    const image = cached.get(record);
    if (!image) return;
    cached.delete(record); bytes -= image.bytes; pixels -= image.pixels;
    record.image = null;
    if (record.alive && notify) record.update(null);
    image.release();
  };
  const install = (record: Record, image: PreparedPreview) => {
    if (image.bytes > limits.bytes || image.pixels > limits.pixels) { image.release(); return; }
    drop(record, false);
    cached.set(record, image); bytes += image.bytes; pixels += image.pixels;
    record.image = image;
    record.update(image);
    while (cached.size > limits.count || bytes > limits.bytes || pixels > limits.pixels) drop(cached.keys().next().value!);
  };
  const pump = () => {
    if (active || !pending.size) return;
    work.enqueue(worker, () => {
      if (active) return;
      const eligible = [...pending].filter(record => record.alive && record.visible);
      const record = eligible.find(record => !record.image) ?? eligible[0];
      if (!record) { pending.clear(); return; }
      pending.delete(record);
      active = true;
      const version = record.version, controller = new AbortController();
      record.controller = controller;
      void Promise.resolve().then(() => record.capture(controller.signal, Math.max(1, Math.floor(limits.pixels / Math.max(1, records.size))))).then(image => {
        if (!record.alive || !record.visible || record.version !== version) { image.release(); return; }
        record.prepared?.release();
        record.prepared = image;
        work.enqueue(record.publishing, () => {
          record.prepared = null;
          if (!record.alive || !record.visible || record.version !== version) { image.release(); return; }
          install(record, image);
        }, -0.5);
      }).catch(() => {
        // A transient readback failure must not discard a valid last-good preview.
      }).finally(() => {
        if (record.controller === controller) record.controller = null;
        record.last = clock.now();
        if (record.version === version) pending.delete(record);
        active = false;
        pump();
      });
    }, -0.5);
  };
  const request = (record: Record, force = false) => {
    if (!record.alive || !record.visible || (!force && clock.now() - record.last < REFRESH_MS)) return;
    pending.add(record); pump();
  };
  return {
    register(capture: (signal: AbortSignal, maxPixels: number, immediate?: boolean) => Promise<PreparedPreview>, update: (image: PreparedPreview | null) => void) {
      const record: Record = { alive: true, visible: false, version: 0, last: -Infinity, publishing: {}, capture, update, image: null, prepared: null, controller: null };
      records.add(record);
      interval ??= clock.every(() => { for (const record of records) request(record); }, REFRESH_MS);
      return {
        visible(visible: boolean) { record.visible = visible; if (visible) request(record); else pending.delete(record); },
        invalidate() { record.version++; record.controller?.abort(); work.cancel(record.publishing); record.prepared?.release(); record.prepared = null; drop(record); request(record, true); },
        refresh() { request(record, true); },
        /** Exact input-instant capture that bypasses idle deferral; the caller
         * waits only for its own short budget and may abort the result. */
        instant(signal: AbortSignal, maxPixels: number): Promise<boolean> {
          if (!record.alive || signal.aborted) return Promise.resolve(false);
          record.version++;
          record.controller?.abort();
          work.cancel(record.publishing);
          record.prepared?.release(); record.prepared = null;
          const version = record.version;
          return record.capture(signal, maxPixels, true).then(image => {
            if (!record.alive || record.version !== version || signal.aborted) { image.release(); return false; }
            install(record, image); return true;
          }).finally(() => { record.last = clock.now(); });
        },
        dispose() {
          record.alive = false; record.version++; record.controller?.abort(); record.prepared?.release(); record.prepared = null; pending.delete(record); work.cancel(record.publishing); drop(record); records.delete(record);
          if (!records.size && interval !== null) { clock.stop(interval); interval = null; work.cancel(worker); }
        },
      };
    },
    stats: () => ({ count: cached.size, bytes, pixels, queued: pending.size, capturing: active }),
  };
}
