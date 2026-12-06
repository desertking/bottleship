/** Canvas geometry and the guest screen it maps onto, all in client coordinates. */
export interface CursorGeometry {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Containing block of the cursor element — transforms are relative to it. */
  originLeft: number;
  originTop: number;
  /** The part of the guest screen the canvas shows; the SAB position is a screen coordinate. */
  spaceLeft: number;
  spaceTop: number;
  spaceWidth: number;
  spaceHeight: number;
}

/**
 * Where the cursor element goes, relative to its containing block, for a pointer at the
 * guest SCREEN position `pos`: the canvas shows the rectangle of the screen that starts at
 * (spaceLeft, spaceTop), so that origin is taken off before scaling.
 */
export function cursorPlacement(
  geo: CursorGeometry, pos: { x: number; y: number }, hotspotX: number, hotspotY: number,
): { scaleX: number; scaleY: number; x: number; y: number } {
  const scaleX = geo.width / Math.max(1, geo.spaceWidth);
  const scaleY = geo.height / Math.max(1, geo.spaceHeight);
  return {
    scaleX, scaleY,
    x: geo.left - geo.originLeft + (pos.x - geo.spaceLeft - hotspotX) * scaleX,
    y: geo.top - geo.originTop + (pos.y - geo.spaceTop - hotspotY) * scaleY,
  };
}

export interface GuestCursorStatus {
  drawn: boolean;
  /** Guest-space position the pointer was last drawn at. */
  x: number;
  y: number;
  /** On-screen size in CSS pixels. */
  width: number;
  height: number;
  /** Guest pixels → CSS pixels. */
  scale: number;
  shape: "guest" | "fallback" | null;
  /** cursor_image messages seen — 0 with shape "fallback" means the worker sent none. */
  updates: number;
}

interface Shape {
  source: "guest" | "fallback";
  image: HTMLCanvasElement;
  width: number;
  height: number;
  hotspotX: number;
  hotspotY: number;
}

interface CursorPoint { x: number; y: number }

/**
 * IDC_ARROW. The worker resolves the default cursor to a real rasterized user object,
 * so this should never be reached — but a single renderer with a null-shape hole would
 * draw NOTHING where the CSS one silently fell back to the UA arrow, which is strictly
 * worse than what it replaces.
 *
 * 'X' = black outline, '.' = white fill, ' ' = transparent — the SAME convention and
 * the same glyph as user32/system-cursors.ts. It has to be: the two swap in and out
 * depending on whether a shape reached us, and an inverted copy here turned the pointer
 * into a black arrow with a white outline whenever it did not.
 */
const FALLBACK_ARROW = [
  "X           ",
  "XX          ",
  "X.X         ",
  "X..X        ",
  "X...X       ",
  "X....X      ",
  "X.....X     ",
  "X......X    ",
  "X.......X   ",
  "X........X  ",
  "X.....XXXXX ",
  "X..X..X     ",
  "X.X X..X    ",
  "XX  X..X    ",
  "X    X..X   ",
  "     X..X   ",
  "      X..X  ",
  "      X..X  ",
  "       XX   ",
];

function shapeFromPixels(
  pixels: ArrayBuffer,
  width: number,
  height: number,
  hotspotX: number,
  hotspotY: number,
): Shape | null {
  const image = document.createElement("canvas");
  image.width = width;
  image.height = height;
  const ctx = image.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels, 0, width * height * 4), width, height), 0, 0);
  return {
    source: "guest",
    image,
    width,
    height,
    hotspotX: Math.min(Math.max(hotspotX, 0), width - 1),
    hotspotY: Math.min(Math.max(hotspotY, 0), height - 1),
  };
}

function buildFallbackArrow(): Shape | null {
  const width = FALLBACK_ARROW[0]!.length;
  const height = FALLBACK_ARROW.length;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = FALLBACK_ARROW[y]!;
    for (let x = 0; x < width; x++) {
      const c = row[x];
      if (c !== "X" && c !== ".") continue;
      const i = (y * width + x) * 4;
      const v = c === "." ? 255 : 0;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }
  const shape = shapeFromPixels(rgba.buffer, width, height, 0, 0);
  if (shape) shape.source = "fallback";
  return shape;
}

export class GuestCursorRenderer {
  private el: HTMLCanvasElement | null = null;
  private guestShape: Shape | null = null;
  private fallbackShape: Shape | null = null;
  private visible = true;
  private inside = false;
  private locked = false;
  private hostPointer: {
    client: CursorPoint;
    offset: CursorPoint;
    source: "host" | "input" | "device";
    publishedInput: CursorPoint | null;
  } | null = null;
  private devicePosition: CursorPoint | null = null;
  private raf = 0;
  /** What the backing store currently holds, so a still frame re-rasterizes nothing. */
  private drawn: { shape: Shape; width: number; height: number; dpr: number } | null = null;

  readonly status: GuestCursorStatus = {
    drawn: false, x: 0, y: 0, width: 0, height: 0, scale: 1, shape: null, updates: 0,
  };

  constructor(
    private readonly src: {
      getPosition(): CursorPoint | null;
      getGeometry(): CursorGeometry | null;
    },
  ) {}

  attach(el: HTMLCanvasElement | null): void {
    this.el = el;
    this.refresh();
  }

  /** null pixels = the guest asked for a system shape; fall back rather than vanish. */
  setShape(
    pixels: ArrayBuffer | null,
    width: number,
    height: number,
    hotspotX: number,
    hotspotY: number,
  ): void {
    let next: Shape | null = null;
    if (pixels && width > 0 && height > 0 && pixels.byteLength >= width * height * 4) {
      try {
        next = shapeFromPixels(pixels, width, height, hotspotX, hotspotY);
      } catch {
        next = null;
      }
    }
    this.guestShape = next;
    this.status.updates++;
    this.refresh();
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.refresh();
  }

  setPointerInside(inside: boolean): void {
    if (this.inside === inside) return;
    this.inside = inside;
    if (!inside) this.clearHostPosition();
    this.refresh();
  }

  setPointerLocked(locked: boolean): void {
    if (this.locked === locked) return;
    this.locked = locked;
    this.clearHostPosition();
  }

  setHostPosition(client: CursorPoint, offset: CursorPoint): void {
    const previous = this.hostPointer?.client;
    if (this.locked || (previous?.x === client.x && previous.y === client.y)) return;
    this.hostPointer = { client, offset, source: "host", publishedInput: this.src.getPosition() };
  }

  clearHostPosition(): void {
    this.hostPointer = null;
  }

  useGuestPosition(): void {
    if (this.hostPointer) this.hostPointer.source = "input";
  }

  setDevicePosition(pos: CursorPoint | null): void {
    this.devicePosition = pos;
    if (pos && this.hostPointer) this.hostPointer.source = "device";
  }

  syncInputPublication(): void {
    if (this.hostPointer?.source === "host") this.hostPointer.publishedInput = this.src.getPosition();
    this.sync();
  }

  /** Re-place the pointer now — for geometry changes, which the loop cannot observe. */
  sync(): void {
    this.draw();
  }

  dispose(): void {
    this.stop();
    this.hide();
    this.el = null;
  }

  private refresh(): void {
    if (this.visible && this.inside && this.el) this.start();
    else this.stop();
    this.draw();
  }

  private start(): void {
    if (this.raf) return;
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      this.draw();
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stop(): void {
    if (!this.raf) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private hide(): void {
    this.status.drawn = false;
    const el = this.el;
    if (el && el.style.display !== "none") el.style.display = "none";
  }

  private shape(): Shape | null {
    if (this.guestShape) return this.guestShape;
    this.fallbackShape ??= buildFallbackArrow();
    return this.fallbackShape;
  }

  private draw(): void {
    const el = this.el;
    if (!el || !this.visible || !this.inside) {
      this.hide();
      return;
    }
    const shape = this.shape();
    const geo = this.src.getGeometry();
    const pos = geo && this.position(geo);
    if (!shape || !geo || !pos) {
      this.hide();
      return;
    }

    const { scaleX, scaleY, x, y } = cursorPlacement(geo, pos, shape.hotspotX, shape.hotspotY);
    const width = Math.max(1, Math.round(shape.width * scaleX));
    const height = Math.max(1, Math.round(shape.height * scaleY));
    const dpr = window.devicePixelRatio || 1;
    this.rasterize(el, shape, width, height, dpr);

    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (el.style.display !== "block") el.style.display = "block";

    const status = this.status;
    status.drawn = true;
    status.x = pos.x;
    status.y = pos.y;
    status.width = width;
    status.height = height;
    status.scale = scaleX;
    status.shape = shape.source;
  }

  private position(geo: CursorGeometry): CursorPoint | null {
    const host = this.hostPointer;
    const input = this.src.getPosition();
    if (host?.source === "input") return input;
    if (host?.source !== "host") return this.devicePosition ?? input;
    const published = host.publishedInput;
    if (!this.devicePosition && (input?.x !== published?.x || input?.y !== published?.y)) {
      this.useGuestPosition();
      return input;
    }
    return {
      x: geo.spaceLeft + (host.client.x - geo.left) * Math.max(1, geo.spaceWidth) / geo.width + host.offset.x,
      y: geo.spaceTop + (host.client.y - geo.top) * Math.max(1, geo.spaceHeight) / geo.height + host.offset.y,
    };
  }

  /** Rasterize at device resolution with nearest-neighbour — these are pixel-art shapes. */
  private rasterize(
    el: HTMLCanvasElement,
    shape: Shape,
    width: number,
    height: number,
    dpr: number,
  ): void {
    const drawn = this.drawn;
    if (drawn && drawn.shape === shape && drawn.width === width && drawn.height === height && drawn.dpr === dpr) {
      return;
    }
    const backingW = Math.max(1, Math.round(width * dpr));
    const backingH = Math.max(1, Math.round(height * dpr));
    el.width = backingW;
    el.height = backingH;
    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, backingW, backingH);
    ctx.drawImage(shape.image, 0, 0, shape.width, shape.height, 0, 0, backingW, backingH);
    this.drawn = { shape, width, height, dpr };
  }
}
