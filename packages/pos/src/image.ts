const MAX_IMAGE_DIM = 12000;

interface DrawableImage {
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}

function loadImageFromSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('file read failed'));
    };
    reader.onerror = () => reject(new Error('file read failed'));
    reader.readAsDataURL(file);
  });
}

async function decodeImageFile(file: File): Promise<DrawableImage> {
  // 1. Prefer createImageBitmap (works natively on iOS Safari 15+, respects EXIF orientation, bypasses img-src CSP).
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      if (bmp.width > 0 && bmp.height > 0) {
        return {
          width: bmp.width,
          height: bmp.height,
          draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
          cleanup: () => bmp.close(),
        };
      }
      bmp.close();
    } catch {
      // Fall through to FileReader / ObjectURL
    }
  }

  // 2. Fallback to data: URL via FileReader (immune to blob: CSP restrictions).
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const img = await loadImageFromSrc(dataUrl);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width > 0 && height > 0) {
      return {
        width,
        height,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        cleanup: () => {},
      };
    }
  } catch {
    // Fall through to ObjectURL
  }

  // 3. Final fallback to blob: ObjectURL.
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageFromSrc(objectUrl);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      URL.revokeObjectURL(objectUrl);
      throw new Error('invalid image dimensions');
    }
    return {
      width,
      height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (e) {
    URL.revokeObjectURL(objectUrl);
    throw e;
  }
}

export interface CompressImageOptions {
  maxDim: number;
  mime?: 'image/jpeg' | 'image/png';
  quality?: number;
  fallbackQuality?: number;
  maxDataUrlLength?: number;
  fillBackground?: string;
  errorLabel?: string;
}

export async function compressImageFile(file: File, opts: CompressImageOptions): Promise<string> {
  const label = opts.errorLabel ?? 'รูปภาพ';
  let decoded: DrawableImage;
  try {
    decoded = await decodeImageFile(file);
  } catch {
    throw new Error(`ไม่สามารถอ่านไฟล์${label}ได้`);
  }

  try {
    if (
      decoded.width <= 0 ||
      decoded.height <= 0 ||
      decoded.width > MAX_IMAGE_DIM ||
      decoded.height > MAX_IMAGE_DIM
    ) {
      throw new Error(`ขนาดพิกเซลของ${label}ไม่ถูกต้อง`);
    }
    const scale = Math.min(1, opts.maxDim / Math.max(decoded.width, decoded.height));
    const w = Math.max(1, Math.round(decoded.width * scale));
    const h = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(`ไม่สามารถย่อ${label}ได้`);
    if (opts.fillBackground) {
      ctx.fillStyle = opts.fillBackground;
      ctx.fillRect(0, 0, w, h);
    }
    decoded.draw(ctx, w, h);

    const mime = opts.mime ?? 'image/jpeg';
    let dataUrl = mime === 'image/png' ? canvas.toDataURL('image/png') : canvas.toDataURL(mime, opts.quality ?? 0.78);
    if (opts.maxDataUrlLength && dataUrl.length > opts.maxDataUrlLength) {
      dataUrl = canvas.toDataURL('image/jpeg', opts.fallbackQuality ?? 0.52);
    }
    if (opts.maxDataUrlLength && dataUrl.length > opts.maxDataUrlLength) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.38);
    }
    return dataUrl;
  } finally {
    decoded.cleanup();
  }
}
