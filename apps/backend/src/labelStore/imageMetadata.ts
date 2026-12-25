/**
 * RafSkoru — Yüklenen fotoğraftan konum ve cihaz bilgisini siler (ADR-012)
 * apps/backend/src/labelStore/imageMetadata.ts
 *
 * Görüntü baytlarına dokunmaz; yalnız üst veri bölümlerini atar (JPEG: EXIF/XMP/IPTC
 * ve yorumlar; PNG: eXIf, metin ve zaman parçaları). Yeni paket gerekmez. Yapısı
 * bozuk dosyada null döner: üst verisi silinemeyen fotoğraf kaydedilmez.
 */
import type { IntakeImageType } from '../intake/photoValidation.js';

const PNG_DROPPED = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

function stripJpeg(input: Buffer): Buffer | null {
  const parts: Buffer[] = [input.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= input.length) {
    if (input[at] !== 0xff) return null;
    const marker = input[at + 1]!;
    if (marker === 0xff) { at += 1; continue; } // dolgu baytı
    const end = at + 2 + input.readUInt16BE(at + 2);
    if (end > input.length || end < at + 4) return null;
    if (marker === 0xda) {
      // Görüntü verisi başlar. Bitiş işaretinden sonrası (ör. gömülü ikinci resim) atılır.
      parts.push(input.subarray(at, scanEnd(input, end) ?? input.length));
      return Buffer.concat(parts);
    }
    // APP0 (JFIF), APP2 yalnız renk profili ve APP14 (Adobe renk dönüşümü) görüntü için gereklidir.
    const app = marker >= 0xe0 && marker <= 0xef;
    const isIcc = marker === 0xe2 && input.subarray(at + 4, at + 15).toString('latin1') === 'ICC_PROFILE';
    const keep = app ? marker === 0xe0 || marker === 0xee || isIcc : marker !== 0xfe;
    if (keep) parts.push(input.subarray(at, end));
    at = end;
  }
  return null;
}

/** Taranan görüntünün gerçek bitişi (EOI): 0xFF00 ve RSTn atlanır; ara tablolar ve yeni taramalar izlenir. */
function scanEnd(input: Buffer, start: number): number | null {
  for (let at = start; at + 1 < input.length; at += 1) {
    if (input[at] !== 0xff) continue;
    const next = input[at + 1]!;
    if (next === 0xd9) return at + 2;
    if (next === 0x00 || next === 0xff || (next >= 0xd0 && next <= 0xd7)) continue;
    if (at + 4 > input.length) return null;
    at += 1 + input.readUInt16BE(at + 2);
  }
  return null;
}

function stripPng(input: Buffer): Buffer | null {
  const parts: Buffer[] = [input.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= input.length) {
    const end = at + 12 + input.readUInt32BE(at);
    if (end > input.length) return null;
    const type = input.subarray(at + 4, at + 8).toString('latin1');
    if (!PNG_DROPPED.has(type)) parts.push(input.subarray(at, end));
    if (type === 'IEND') return Buffer.concat(parts);
    at = end;
  }
  return null;
}

export function stripImageMetadata(input: Buffer, type: IntakeImageType): Buffer | null {
  return type === 'jpeg' ? stripJpeg(input) : stripPng(input);
}
