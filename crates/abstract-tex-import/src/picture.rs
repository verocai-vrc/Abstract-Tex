//! A picture coming into a document (S19.2): chosen, pasted or dropped. It is copied into the document's
//! folder under a name every engine can read, or used where it is when it already lives there with such a
//! name. A kind the engines cannot read (GIF, WebP, BMP, TIFF) becomes a PNG on the way in.
//!
//! **What it must never do:** rename, move, change or overwrite anything that was there; leave half a file
//! behind; or trust a file's extension to say what it is. The bytes say.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Component, Path, PathBuf};

use icu_normalizer::DecomposingNormalizerBorrowed;

/// GitHub refuses a file over 100 MiB, and `abstract-tex-git::push` stops one before it is sent: a picture
/// that size could never be shared, so it is not taken in.
pub const LARGEST: u64 = 100 * 1024 * 1024;

/// What a picture is, read from its first bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Png,
    Jpeg,
    Pdf,
    Gif,
    Webp,
    Bmp,
    Tiff,
}

impl Kind {
    /// Whether the engines read it as it is, or it has to become a PNG first.
    pub fn is_read_as_it_is(self) -> bool {
        matches!(self, Kind::Png | Kind::Jpeg | Kind::Pdf)
    }

    /// The extension it is written with once it is in the document.
    fn extension(self, original: Option<&str>) -> &'static str {
        match self {
            Kind::Jpeg if original == Some("jpeg") => "jpeg",
            Kind::Jpeg => "jpg",
            Kind::Pdf => "pdf",
            _ => "png",
        }
    }
}

/// What the first bytes say a file is; `None` for anything else (an SVG, an iPhone's HEIC, a text).
pub fn kind_of(bytes: &[u8]) -> Option<Kind> {
    let starts = |sign: &[u8]| bytes.starts_with(sign);
    if starts(b"\x89PNG\r\n\x1a\n") {
        Some(Kind::Png)
    } else if starts(&[0xFF, 0xD8, 0xFF]) {
        Some(Kind::Jpeg)
    } else if starts(b"%PDF-") {
        Some(Kind::Pdf)
    } else if starts(b"GIF87a") || starts(b"GIF89a") {
        Some(Kind::Gif)
    } else if bytes.len() >= 12 && starts(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some(Kind::Webp)
    } else if starts(b"BM") {
        Some(Kind::Bmp)
    } else if starts(b"II*\0") || starts(b"MM\0*") {
        Some(Kind::Tiff)
    } else {
        None
    }
}

/// A name made of small ASCII letters, digits and hyphens, with its extension in small letters:
/// `Foto do Campo (2).JPG` becomes `foto-do-campo-2.jpg`. Spaces, accents and a second dot each break
/// `\includegraphics` on some engine.
pub fn safe_name(original: &str) -> String {
    let (stem, extension) = split_extension(original);
    let stem = safe_part(stem);
    let stem = if stem.is_empty() {
        "picture".to_string()
    } else {
        stem
    };
    match extension.map(|e| e.to_ascii_lowercase()) {
        Some(extension) if !extension.is_empty() && extension.chars().all(|c| c.is_ascii_alphanumeric()) => {
            format!("{stem}.{extension}")
        }
        _ => stem,
    }
}

fn split_extension(name: &str) -> (&str, Option<&str>) {
    match name.rfind('.') {
        Some(dot) => (&name[..dot], Some(&name[dot + 1..])),
        None => (name, None),
    }
}

/// Letters with accents lose them (decomposed, then the marks dropped), every other run of signs becomes
/// one hyphen, and none is left at either end.
fn safe_part(text: &str) -> String {
    let decomposed = DecomposingNormalizerBorrowed::new_nfd().normalize(text);
    let mut out = String::new();
    for c in decomposed.chars() {
        // U+0300..U+036F: the accents that a decomposed Latin letter carries after it.
        if ('\u{300}'..='\u{36F}').contains(&c) {
            continue;
        }
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

/// Where a picture comes from.
pub enum Source<'a> {
    File(&'a Path),
    /// A paste: its bytes, and a name when the clipboard had one.
    Bytes {
        bytes: &'a [u8],
        name: Option<&'a str>,
    },
}

/// A picture in the document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed {
    /// What goes in `\includegraphics{…}`: forward slashes, with its extension (graphicx tries `.pdf` first,
    /// so a name without one would show a same-named PDF instead).
    pub written: String,
    /// The file itself.
    pub file: PathBuf,
    /// It became a PNG on the way in.
    pub converted: bool,
    /// A file was written; `false` when one already there was used.
    pub copied: bool,
}

/// Why a picture was not taken in.
#[derive(Debug, thiserror::Error)]
pub enum PictureError {
    /// Not a kind any engine reads, nor one that can be made a PNG; `extension` is the file's own.
    #[error("a .{extension} picture cannot be used")]
    Kind { extension: String },
    #[error("the picture is {bytes} bytes, over the limit")]
    TooLarge { bytes: u64 },
    #[error("the picture could not be read")]
    Read(#[source] io::Error),
    #[error("the picture could not be written")]
    Write(#[source] io::Error),
}

/// Brings a picture into `folder` of `document_dir` (made if missing), and says how to name it:
/// `prefix` and the file's name. `prefix` is `"figures/"` for `figures`, and `""` for a folder that the
/// document names in `\graphicspath`.
pub fn place_picture(
    document_dir: &Path,
    folder: &str,
    prefix: &str,
    source: Source,
) -> Result<Placed, PictureError> {
    if let Source::File(path) = source {
        let length = fs::metadata(path).map_err(PictureError::Read)?.len();
        if length > LARGEST {
            return Err(PictureError::TooLarge { bytes: length });
        }
    }
    let read;
    let (bytes, name) = match source {
        Source::File(path) => {
            read = fs::read(path).map_err(PictureError::Read)?;
            let name = path.file_name().and_then(|n| n.to_str());
            (read.as_slice(), name)
        }
        Source::Bytes { bytes, name } => (bytes, name),
    };
    if bytes.len() as u64 > LARGEST {
        return Err(PictureError::TooLarge {
            bytes: bytes.len() as u64,
        });
    }
    let original_extension = name
        .and_then(|n| split_extension(n).1)
        .map(|e| e.to_ascii_lowercase());
    let Some(kind) = kind_of(bytes) else {
        return Err(PictureError::Kind {
            extension: original_extension.unwrap_or_else(|| "unknown".to_string()),
        });
    };
    if let Source::File(path) = source {
        if let Some(placed) = already_inside(document_dir, path, kind) {
            return Ok(placed);
        }
    }
    let converted;
    let bytes: std::borrow::Cow<[u8]> = if kind.is_read_as_it_is() {
        converted = false;
        bytes.into()
    } else {
        converted = true;
        as_png(bytes)
            .ok_or(PictureError::Kind {
                extension: original_extension
                    .clone()
                    .unwrap_or_else(|| "unknown".to_string()),
            })?
            .into()
    };
    let extension = kind.extension(original_extension.as_deref());
    let stem = match name {
        Some(name) => {
            let safe = safe_name(name);
            split_extension(&safe).0.to_string()
        }
        None => "picture".to_string(),
    };
    let target = folder_in(document_dir, folder);
    fs::create_dir_all(&target).map_err(PictureError::Write)?;
    // A paste has no name: `picture-1`, `picture-2`, ... A named file is tried bare first.
    let numbered_from = if name.is_none() { 1 } else { 0 };
    for number in numbered_from.. {
        let file_name = match number {
            0 => format!("{stem}.{extension}"),
            1 if name.is_some() => continue, // `field-site`, then `field-site-2`
            n => format!("{stem}-{n}.{extension}"),
        };
        let file = target.join(&file_name);
        let written = format!("{prefix}{file_name}");
        match fs::symlink_metadata(&file) {
            Ok(_) => {
                if fs::read(&file).is_ok_and(|there| there == *bytes) {
                    return Ok(Placed {
                        written,
                        file,
                        converted,
                        copied: false,
                    });
                }
            }
            Err(_) => {
                return match write_new(&target, &file, &bytes) {
                    Ok(()) => Ok(Placed {
                        written,
                        file,
                        converted,
                        copied: true,
                    }),
                    // Taken in the moment between looking and writing: the next name.
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(error) => Err(PictureError::Write(error)),
                };
            }
        }
    }
    unreachable!("the numbers do not run out")
}

/// `folder` under `document_dir`, with no way out of it: `..` and roots are dropped.
fn folder_in(document_dir: &Path, folder: &str) -> PathBuf {
    let inside: PathBuf = Path::new(folder)
        .components()
        .filter(|c| matches!(c, Component::Normal(_)))
        .collect();
    document_dir.join(inside)
}

/// A picture already in the document's folder, of a kind read as it is, under names every engine reads,
/// is used where it is.
fn already_inside(document_dir: &Path, path: &Path, kind: Kind) -> Option<Placed> {
    let folder = document_dir.canonicalize().ok()?;
    let file = path.canonicalize().ok()?;
    let relative = file.strip_prefix(&folder).ok()?;
    let parts: Vec<&str> = relative.iter().map(|p| p.to_str()).collect::<Option<_>>()?;
    let (last, folders) = parts.split_last()?;
    let (stem, extension) = split_extension(last);
    let is_safe = |part: &str| {
        !part.is_empty()
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    let extension_fits = match kind {
        Kind::Png => extension == Some("png"),
        Kind::Jpeg => matches!(extension, Some("jpg" | "jpeg")),
        Kind::Pdf => extension == Some("pdf"),
        _ => false,
    };
    if !extension_fits || !is_safe(stem) || !folders.iter().all(|f| is_safe(f)) {
        return None;
    }
    Some(Placed {
        written: parts.join("/"),
        file: path.to_path_buf(),
        converted: false,
        copied: false,
    })
}

/// A picture held on the clipboard as raw pixels (red, green, blue, alpha; rows from the top), as a PNG.
/// `None` when the bytes are not `width × height × 4`.
pub fn png_from_rgba(width: u32, height: u32, rgba: Vec<u8>) -> Option<Vec<u8>> {
    let picture = image::RgbaImage::from_raw(width, height, rgba)?;
    let mut out = io::Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// The first frame of a picture, as a PNG; `None` if it cannot be decoded.
fn as_png(bytes: &[u8]) -> Option<Vec<u8>> {
    let picture = image::load_from_memory(bytes).ok()?;
    let mut out = io::Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// Written whole under a temporary name in the same folder, then given its name only if nothing has it:
/// a picture is never half there, and nothing is overwritten.
fn write_new(folder: &Path, file: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut temporary = tempfile::NamedTempFile::new_in(folder)?;
    temporary.write_all(bytes)?;
    temporary.as_file().sync_all()?;
    temporary.persist_noclobber(file).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::time::SystemTime;

    /// A small picture with a colour, so that two pictures differ.
    fn picture(format: ImageFormat, colour: u8) -> Vec<u8> {
        let image = RgbaImage::from_pixel(4, 3, Rgba([colour, 10, 200, 255]));
        let mut out = io::Cursor::new(Vec::new());
        let image = image::DynamicImage::ImageRgba8(image);
        let image = if format == ImageFormat::Jpeg {
            image::DynamicImage::ImageRgb8(image.to_rgb8())
        } else {
            image
        };
        image.write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    const PDF: &[u8] = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
    const HEIC: &[u8] = b"\0\0\0\x18ftypheic\0\0\0\0mif1heic";
    const SVG: &[u8] = b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>";

    fn file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        path
    }

    fn place(document: &Path, path: &Path) -> Result<Placed, PictureError> {
        place_picture(document, "figures", "figures/", Source::File(path))
    }

    #[test]
    fn rgba_from_a_clipboard_becomes_a_png() {
        let png = png_from_rgba(2, 1, vec![255, 0, 0, 255, 0, 0, 255, 255]).unwrap();
        assert_eq!(kind_of(&png), Some(Kind::Png));
        let back = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!(back.get_pixel(1, 0).0, [0, 0, 255, 255]);
        assert_eq!(
            png_from_rgba(2, 2, vec![0; 4]),
            None,
            "too few bytes for its size"
        );
    }

    #[test]
    fn names_are_made_safe() {
        assert_eq!(safe_name("Foto do Campo (2).JPG"), "foto-do-campo-2.jpg");
        assert_eq!(safe_name("Foto final.v2.JPG"), "foto-final-v2.jpg");
        assert_eq!(safe_name("ação.png"), "acao.png");
        assert_eq!(safe_name("#1 result.png"), "1-result.png");
        assert_eq!(safe_name("..png"), "picture.png");
        assert_eq!(safe_name("Größe"), "gro-e");
    }

    #[test]
    fn the_kind_is_read_from_the_bytes() {
        assert_eq!(kind_of(&picture(ImageFormat::Png, 1)), Some(Kind::Png));
        assert_eq!(kind_of(&picture(ImageFormat::Jpeg, 1)), Some(Kind::Jpeg));
        assert_eq!(kind_of(&picture(ImageFormat::Gif, 1)), Some(Kind::Gif));
        assert_eq!(kind_of(&picture(ImageFormat::WebP, 1)), Some(Kind::Webp));
        assert_eq!(kind_of(&picture(ImageFormat::Bmp, 1)), Some(Kind::Bmp));
        assert_eq!(kind_of(&picture(ImageFormat::Tiff, 1)), Some(Kind::Tiff));
        assert_eq!(kind_of(PDF), Some(Kind::Pdf));
        assert_eq!(kind_of(SVG), None);
        assert_eq!(kind_of(HEIC), None);
    }

    #[test]
    fn a_png_named_jpg_is_a_png_and_written_as_one() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        let png = picture(ImageFormat::Png, 1);
        let placed = place(document.path(), &file(outside.path(), "Shot.jpg", &png)).unwrap();
        assert_eq!(placed.written, "figures/shot.png");
    }

    #[test]
    fn a_png_is_copied_into_figures_as_it_is() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        let png = picture(ImageFormat::Png, 1);
        let placed = place(document.path(), &file(outside.path(), "Field Site.PNG", &png)).unwrap();
        assert_eq!(placed.written, "figures/field-site.png");
        assert!(placed.copied && !placed.converted);
        assert_eq!(
            fs::read(document.path().join("figures/field-site.png")).unwrap(),
            png
        );
    }

    #[test]
    fn a_jpg_and_a_pdf_keep_their_kind() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        let jpg = place(
            document.path(),
            &file(outside.path(), "a.JPEG", &picture(ImageFormat::Jpeg, 1)),
        )
        .unwrap();
        let pdf = place(document.path(), &file(outside.path(), "plot.pdf", PDF)).unwrap();
        assert_eq!(
            (jpg.written.as_str(), pdf.written.as_str()),
            ("figures/a.jpeg", "figures/plot.pdf")
        );
    }

    #[test]
    fn webp_gif_bmp_and_tiff_become_png() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        for (format, name) in [
            (ImageFormat::WebP, "a.webp"),
            (ImageFormat::Gif, "b.gif"),
            (ImageFormat::Bmp, "c.bmp"),
            (ImageFormat::Tiff, "d.tif"),
        ] {
            let placed = place(document.path(), &file(outside.path(), name, &picture(format, 1))).unwrap();
            assert!(placed.written.ends_with(".png"), "{name}: {}", placed.written);
            assert!(placed.converted && placed.copied);
            assert_eq!(kind_of(&fs::read(&placed.file).unwrap()), Some(Kind::Png));
        }
    }

    #[test]
    fn heic_and_svg_are_refused_with_their_extension() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        for (name, bytes, extension) in [("IMG_1.HEIC", HEIC, "heic"), ("logo.svg", SVG, "svg")] {
            match place(document.path(), &file(outside.path(), name, bytes)) {
                Err(PictureError::Kind { extension: said }) => assert_eq!(said, extension),
                other => panic!("{name}: {other:?}"),
            }
        }
        assert!(
            !document.path().join("figures").exists()
                || fs::read_dir(document.path().join("figures")).unwrap().count() == 0
        );
    }

    #[test]
    fn a_broken_gif_is_refused() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        let result = place(document.path(), &file(outside.path(), "x.gif", b"GIF89a\x01\x00"));
        assert!(matches!(result, Err(PictureError::Kind { .. })), "{result:?}");
    }

    #[test]
    fn the_same_bytes_are_used_again_and_other_bytes_get_a_number() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        let one = picture(ImageFormat::Png, 1);
        let first = place(document.path(), &file(outside.path(), "a.png", &one)).unwrap();
        let again = place(document.path(), &file(outside.path(), "again/a.png", &one)).unwrap();
        assert_eq!(again.written, "figures/a.png");
        assert!(first.copied && !again.copied);
        let other = place(
            document.path(),
            &file(outside.path(), "b/a.png", &picture(ImageFormat::Png, 2)),
        )
        .unwrap();
        let third = place(
            document.path(),
            &file(outside.path(), "c/a.png", &picture(ImageFormat::Png, 3)),
        )
        .unwrap();
        assert_eq!(
            (other.written.as_str(), third.written.as_str()),
            ("figures/a-2.png", "figures/a-3.png")
        );
        assert_eq!(
            fs::read(document.path().join("figures/a.png")).unwrap(),
            one,
            "never overwritten"
        );
    }

    #[test]
    fn a_paste_is_picture_1_then_picture_2() {
        let document = tempfile::tempdir().unwrap();
        let paste = |colour| {
            let bytes = picture(ImageFormat::Png, colour);
            place_picture(
                document.path(),
                "figures",
                "figures/",
                Source::Bytes {
                    bytes: &bytes,
                    name: None,
                },
            )
            .unwrap()
        };
        assert_eq!(paste(1).written, "figures/picture-1.png");
        assert_eq!(paste(2).written, "figures/picture-2.png");
        assert_eq!(paste(1).written, "figures/picture-1.png");
    }

    #[test]
    fn a_picture_inside_the_folder_is_used_where_it_is() {
        let document = tempfile::tempdir().unwrap();
        let path = file(document.path(), "results/plot.png", &picture(ImageFormat::Png, 1));
        let placed = place(document.path(), &path).unwrap();
        assert_eq!(placed.written, "results/plot.png");
        assert!(!placed.copied);
        assert!(!document.path().join("figures").exists());
    }

    #[test]
    fn one_inside_the_folder_with_an_unsafe_name_is_copied() {
        let document = tempfile::tempdir().unwrap();
        let png = picture(ImageFormat::Png, 1);
        let path = file(document.path(), "results/my plot.png", &png);
        let placed = place(document.path(), &path).unwrap();
        assert_eq!(placed.written, "figures/my-plot.png");
        assert_eq!(fs::read(&path).unwrap(), png, "the original stays");
    }

    #[test]
    fn the_original_is_never_changed() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        for (name, bytes) in [
            ("a.png", picture(ImageFormat::Png, 1)),
            ("b.webp", picture(ImageFormat::WebP, 1)),
            ("c.heic", HEIC.to_vec()),
        ] {
            let path = file(outside.path(), name, &bytes);
            let before: SystemTime = fs::metadata(&path).unwrap().modified().unwrap();
            let _ = place(document.path(), &path);
            assert_eq!(fs::read(&path).unwrap(), bytes, "{name}");
            assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), before, "{name}");
        }
    }

    #[test]
    fn a_graphicspath_folder_is_written_without_it() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        let path = file(outside.path(), "a.png", &picture(ImageFormat::Png, 1));
        let placed = place_picture(document.path(), "images/", "", Source::File(&path)).unwrap();
        assert_eq!(placed.written, "a.png");
        assert!(document.path().join("images/a.png").is_file());
    }

    #[test]
    fn a_folder_never_leads_out() {
        let outside = tempfile::tempdir().unwrap();
        let document = tempfile::tempdir().unwrap();
        let path = file(outside.path(), "a.png", &picture(ImageFormat::Png, 1));
        let placed = place_picture(document.path(), "../../x", "", Source::File(&path)).unwrap();
        assert!(placed.file.starts_with(document.path()), "{:?}", placed.file);
    }

    #[test]
    fn a_picture_over_the_limit_is_refused() {
        let document = tempfile::tempdir().unwrap();
        let big = vec![0u8; (LARGEST + 1) as usize];
        let result = place_picture(
            document.path(),
            "figures",
            "figures/",
            Source::Bytes {
                bytes: &big,
                name: None,
            },
        );
        assert!(matches!(result, Err(PictureError::TooLarge { .. })));
    }
}
