use crate::editor_attachments::MAX_BYTES;
use std::io::{self, Cursor, Write};

const INVALID: &str = "剪贴板位图的格式或尺寸无效。";
const MAX_PIXELS: u64 = 32 * 1024 * 1024; // includes an 8K desktop
pub(super) const MAX_DIB_BYTES: usize = MAX_PIXELS as usize * 4 + 64 * 1024;

fn dimensions(width: u32, height: u32) -> Result<(), String> {
    if width == 0
        || height == 0
        || width > 32768
        || height > 32768
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        Err(INVALID.into())
    } else {
        Ok(())
    }
}

pub(super) fn validate_png(bytes: &[u8]) -> Result<(), String> {
    let mut decoder =
        png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: MAX_BYTES });
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let info = decoder.read_header_info().map_err(|_| INVALID)?;
    dimensions(info.width, info.height)?;
    // Verify the compressed pixel data one row at a time; the original PNG
    // (including its transparency and color profile) is returned unchanged.
    let mut reader = decoder.read_info().map_err(|_| INVALID)?;
    while reader.next_row().map_err(|_| INVALID)?.is_some() {}
    reader.finish().map_err(|_| INVALID.into())
}

fn dword(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap())
}

// A packed DIB has no BITMAPFILEHEADER. Its header, optional external masks,
// palette and DWORD-aligned scanlines are in the same bounded allocation.
struct Dib<'a> {
    width: usize,
    height: usize,
    bottom_up: bool,
    bits: usize,
    stride: usize,
    masks: [u32; 4],
    palette: &'a [u8],
    pixels: &'a [u8],
}

impl<'a> Dib<'a> {
    fn parse(data: &'a [u8]) -> Result<Self, String> {
        if data.len() < 40 {
            return Err(INVALID.into());
        }
        let header = dword(data, 0) as usize;
        if !matches!(header, 40 | 52 | 56 | 108 | 124) || data.len() < header {
            return Err(INVALID.into());
        }
        let width = dword(data, 4);
        let signed_height = dword(data, 8) as i32;
        let height = signed_height.unsigned_abs();
        dimensions(width, height)?;
        let bits = usize::from(u16::from_le_bytes([data[14], data[15]]));
        let compression = dword(data, 16);
        if data[12..14] != [1, 0]
            || !matches!(bits, 1 | 4 | 8 | 16 | 24 | 32)
            || !(compression == 0 || matches!(compression, 3 | 6) && matches!(bits, 16 | 32))
        {
            return Err(INVALID.into());
        }

        let mut palette_start = header;
        let mut masks = if bits == 16 {
            [0x7c00, 0x03e0, 0x001f, 0]
        } else {
            [0xff0000, 0xff00, 0xff, 0]
        };
        if compression != 0 {
            let n = if compression == 6 || header >= 56 {
                4
            } else {
                3
            };
            let masks_end = 40 + 4 * n;
            if masks_end > data.len() || (header != 40 && masks_end > header) {
                return Err(INVALID.into());
            }
            palette_start = header.max(masks_end);
            let mut used = 0;
            for (channel, dst) in masks.iter_mut().take(n).enumerate() {
                let mask = dword(data, 40 + channel * 4);
                if mask == 0 && channel == 3 {
                    continue;
                }
                if mask == 0 || mask & used != 0 || bits == 16 && mask > 0xffff {
                    return Err(INVALID.into());
                }
                let normalized = mask >> mask.trailing_zeros();
                if normalized & normalized.wrapping_add(1) != 0 {
                    return Err(INVALID.into());
                }
                *dst = mask;
                used |= mask;
            }
        }
        let mut colors = dword(data, 32) as usize;
        if bits <= 8 {
            if colors == 0 {
                colors = 1 << bits;
            }
            if colors > 1 << bits {
                return Err(INVALID.into());
            }
        }
        let offset = colors
            .checked_mul(4)
            .and_then(|n| palette_start.checked_add(n))
            .ok_or(INVALID)?;
        let (width, height) = (width as usize, height as usize);
        let stride = (width * bits).div_ceil(32) * 4;
        let end = offset.checked_add(stride * height).ok_or(INVALID)?;
        let pixels = data.get(offset..end).ok_or(INVALID)?;
        Ok(Self {
            width,
            height,
            bottom_up: signed_height > 0,
            bits,
            stride,
            masks,
            palette: &data[palette_start..offset],
            pixels,
        })
    }

    fn pixel(&self, row: &[u8], x: usize) -> Result<[u8; 4], String> {
        if self.bits <= 8 {
            let bit = x * self.bits;
            let index =
                (row[bit / 8] >> (8 - self.bits - bit % 8)) as usize & ((1 << self.bits) - 1);
            let entry = self.palette.get(index * 4..index * 4 + 4).ok_or(INVALID)?;
            return Ok([entry[2], entry[1], entry[0], 255]);
        }
        let size = self.bits / 8;
        let pixel = &row[x * size..][..size];
        if self.masks == [0xff0000, 0xff00, 0xff, 0] {
            return Ok([pixel[2], pixel[1], pixel[0], 255]);
        }
        let mut raw = [0; 4];
        raw[..size].copy_from_slice(pixel);
        let raw = u32::from_le_bytes(raw);
        Ok(self.masks.map(|m| {
            if m == 0 {
                return 255;
            }
            let shift = m.trailing_zeros();
            let max = u64::from(m >> shift);
            ((u64::from((raw & m) >> shift) * 255 + max / 2) / max) as u8
        }))
    }
}

#[derive(Default)]
struct PngBytes(Vec<u8>);

impl Write for PngBytes {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > MAX_BYTES - self.0.len() {
            return Err(io::Error::other("单个附件最多支持 32 MiB。"));
        }
        self.0.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn dib_to_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let dib = Dib::parse(bytes)?;
    let mut output = PngBytes::default();
    let mut encoder = png::Encoder::new(&mut output, dib.width as u32, dib.height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    let mut stream = writer.stream_writer().map_err(|e| e.to_string())?;
    let mut row = vec![0; dib.width * 4];
    for y in 0..dib.height {
        let scanline = if dib.bottom_up { dib.height - 1 - y } else { y };
        let source = &dib.pixels[scanline * dib.stride..][..dib.stride];
        for (x, dst) in row.chunks_exact_mut(4).enumerate() {
            dst.copy_from_slice(&dib.pixel(source, x)?);
        }
        stream.write_all(&row).map_err(|e| e.to_string())?;
    }
    stream.finish().map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(output.0)
}
