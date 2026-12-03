use super::*;
use std::io::Cursor;
use windows_sys::Win32::{
    Foundation::GlobalFree,
    System::{
        Memory::{GlobalAlloc, GHND},
        Ole::CF_UNICODETEXT,
    },
};

#[test]
fn text_even_when_a_path_is_not_a_file_and_drops_take_priority() {
    assert!(format(|f| f == u32::from(CF_UNICODETEXT), 60000, 60001).is_none());
    assert!(matches!(
        format(|_| true, 60000, 60001),
        Some((Format::Files, _))
    ));
    assert!(matches!(
        format(|f| f == 60000 || f == u32::from(CF_DIB), 60000, 60001),
        Some((Format::Png, _))
    ));
    assert!(check_sequence(13, 14).is_err());
    assert!(check_sequence(0, 0).is_err());
    assert!(check_sequence(13, 13).is_ok());
}

#[test]
fn shell_reads_multiple_unicode_names_from_a_private_hdrop() {
    let names = ["D:\\资料\\甲.txt", "D:\\二\\示意图.png"];
    let mut drop_files = vec![0u8; 20];
    drop_files[..4].copy_from_slice(&20u32.to_le_bytes());
    drop_files[16..20].copy_from_slice(&1u32.to_le_bytes()); // DROPFILES::fWide
    for name in names {
        for ch in name.encode_utf16().chain([0]) {
            drop_files.extend(ch.to_le_bytes());
        }
    }
    drop_files.extend([0, 0]);
    // Allocate only a private test handle. Nothing is published to the clipboard.
    unsafe {
        let hdrop = GlobalAlloc(GHND, drop_files.len());
        assert!(!hdrop.is_null());
        let dst = GlobalLock(hdrop).cast::<u8>();
        assert!(!dst.is_null());
        ptr::copy_nonoverlapping(drop_files.as_ptr(), dst, drop_files.len());
        GlobalUnlock(hdrop);
        assert_eq!(file_count(hdrop).unwrap(), 2);
        assert_eq!(
            file_name(&dropped_path(hdrop, 0).unwrap()).unwrap(),
            "甲.txt"
        );
        assert_eq!(dropped_path(hdrop, 1).unwrap(), Path::new(names[1]));
        assert!(dropped_path(hdrop, 2).is_err());
        let dst = GlobalLock(hdrop).cast::<u8>();
        ptr::copy_nonoverlapping(u32::MAX.to_le_bytes().as_ptr(), dst, 4);
        GlobalUnlock(hdrop);
        assert!(file_count(hdrop).is_err());
        GlobalFree(hdrop);
    }
}

#[test]
fn disk_members_are_bounded_regular_files_with_verified_image_types() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("中文.txt");
    std::fs::write(&file, b"hello").unwrap();
    assert_eq!(read_file(&file, 5).unwrap(), b"hello");
    assert_eq!(read_file(&file, 4).unwrap_err(), BATCH_LIMIT);
    let png = dir.path().join("假图.PNG");
    std::fs::write(&png, b"hello").unwrap();
    assert!(read_file(&png, MAX_BYTES).is_err());
    assert!(read_file(dir.path(), MAX_BYTES).is_err());
    assert!(file_name(Path::new(r"relative\doc.txt")).is_err());
    assert!(file_name(Path::new(r"\\.\pipe\axis")).is_err());
    assert!(file_name(Path::new(r"\\server\PIPE\axis")).is_err());
    assert!(file_name(Path::new(r"C:\doc.txt:hidden")).is_err());
    let large = dir.path().join("large.bin");
    std::fs::File::create(&large)
        .unwrap()
        .set_len(MAX_BYTES as u64 + 1)
        .unwrap();
    assert!(read_file(&large, MAX_BYTES).unwrap_err().contains("32 MiB"));
}

fn dib_header(header: usize, height: i32, bits: u16, compression: u32) -> Vec<u8> {
    let mut bytes = vec![0; header];
    bytes[0..4].copy_from_slice(&(header as u32).to_le_bytes());
    bytes[4..8].copy_from_slice(&1i32.to_le_bytes());
    bytes[8..12].copy_from_slice(&height.to_le_bytes());
    bytes[12..14].copy_from_slice(&1u16.to_le_bytes());
    bytes[14..16].copy_from_slice(&bits.to_le_bytes());
    bytes[16..20].copy_from_slice(&compression.to_le_bytes());
    bytes
}

fn rgba(dib: &[u8]) -> Vec<u8> {
    let bytes = screenshot::dib_to_png(dib).unwrap();
    screenshot::validate_png(&bytes).unwrap();
    let mut reader = png::Decoder::new(Cursor::new(&bytes)).read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    reader.next_frame(&mut pixels).unwrap();
    pixels
}

#[test]
fn bottom_up_padded_dib_and_top_down_v5_alpha_survive_png_conversion() {
    let mut dib = dib_header(40, 2, 24, 0);
    dib.extend([255, 0, 0, 12, 0, 0, 255, 71]);
    assert_eq!(rgba(&dib), [255, 0, 0, 255, 0, 0, 255, 255]);
    let mut v5 = dib_header(124, -2, 32, 3);
    for (i, mask) in [0xff0000u32, 0xff00, 0xff, 0xff000000].iter().enumerate() {
        v5[40 + 4 * i..44 + 4 * i].copy_from_slice(&mask.to_le_bytes());
    }
    v5.extend([17, 23, 49, 55, 41, 58, 90, 255]);
    assert_eq!(rgba(&v5), [49, 23, 17, 55, 90, 58, 41, 255]);
}

#[test]
fn invalid_images_reject_before_they_can_be_inserted() {
    let png = include_bytes!("../../tests/fixtures/recovery/preview.png");
    screenshot::validate_png(png).unwrap();
    assert!(screenshot::validate_png(&png[..png.len() / 2]).is_err());
    let mut dib = dib_header(40, 2, 24, 0);
    assert!(screenshot::dib_to_png(&dib).is_err());
    dib[4..8].copy_from_slice(&i32::MAX.to_le_bytes());
    assert!(screenshot::dib_to_png(&dib).is_err());
    assert!(screenshot::dib_to_png(&dib_header(40, 1, 32, 3)).is_err());
}

#[test]
fn handles_opaque_bgrx_palette_and_16_bit_external_masks() {
    let mut bgrx = dib_header(40, 1, 32, 0);
    bgrx.extend([9, 10, 11, 0]);
    assert_eq!(rgba(&bgrx), [11, 10, 9, 255]);

    let mut indexed = dib_header(40, 1, 1, 0);
    indexed.extend([0, 0, 0, 0, 10, 50, 100, 0]);
    indexed.extend([0x80, 0, 0, 0]);
    assert_eq!(rgba(&indexed), [100, 50, 10, 255]);

    let mut rgb565 = dib_header(40, 1, 16, 3);
    for mask in [0xf800u32, 0x07e0, 0x001f] {
        rgb565.extend(mask.to_le_bytes());
    }
    rgb565.extend([0xe0, 0x07, 0, 0]);
    assert_eq!(rgba(&rgb565), [0, 255, 0, 255]);
}
