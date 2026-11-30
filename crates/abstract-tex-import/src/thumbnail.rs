//! The small pictures shown under each `\includegraphics` line (S19.7): which file a line names, found as
//! the engine finds it, and that file made small, kept so a second look costs nothing.
//!
//! A PDF picture is not made small here: the window draws its first page with the preview's pdf.js.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use crate::picture::PictureError;

/// What the engine tries after the name as written, in this order, when it has no ending of its own.
const ENDINGS: [&str; 4] = ["pdf", "png", "jpg", "jpeg"];

/// The file `\includegraphics{written}` shows: in the document's folder, then in each `\graphicspath`
/// folder; the name as written, then with each of [`ENDINGS`]. Never a file outside the document's folder,
/// by `..`, an absolute path or a link.
pub fn find_picture(document_dir: &Path, graphics_paths: &[String], written: &str) -> Option<PathBuf> {
    let root = document_dir.canonicalize().ok()?;
    let written = Path::new(written);
    let folders = std::iter::once("").chain(graphics_paths.iter().map(String::as_str));
    for folder in folders {
        let base = Path::new(folder).join(written);
        let names = std::iter::once(base.clone()).chain(
            ENDINGS
                .iter()
                .filter(|_| written.extension().is_none())
                .map(|ending| base.with_extension(ending)),
        );
        for name in names {
            let Ok(found) = root.join(&name).canonicalize() else {
                continue;
            };
            // Checked on the real path: `..`, an absolute name and a link all end up outside.
            if found.starts_with(&root) && found.is_file() {
                return Some(found);
            }
        }
    }
    None
}

/// `file` made at most `max_height` pixels tall, its shape kept, as PNG bytes. A picture smaller than that
/// is kept as it is.
pub fn thumbnail(file: &Path, max_height: u32) -> Result<Vec<u8>, PictureError> {
    let bytes = fs::read(file).map_err(PictureError::Read)?;
    let undecodable = || PictureError::Kind {
        extension: file
            .extension()
            .map(|ending| ending.to_string_lossy().to_lowercase())
            .unwrap_or_default(),
    };
    let picture = image::load_from_memory(&bytes).map_err(|_| undecodable())?;
    let picture = if picture.height() > max_height {
        let width = (u64::from(picture.width()) * u64::from(max_height) / u64::from(picture.height())).max(1);
        picture.thumbnail(u32::try_from(width).unwrap_or(u32::MAX), max_height)
    } else {
        picture
    };
    let mut out = io::Cursor::new(Vec::new());
    picture
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|_| undecodable())?;
    Ok(out.into_inner())
}

/// What a file was when it was made small: a changed file is made small again.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    file: PathBuf,
    length: u64,
    modified: Option<SystemTime>,
}

/// The small pictures made, and the order they were made in.
type Made = (HashMap<Key, Arc<Vec<u8>>>, VecDeque<Key>);

/// Small pictures already made, the last `capacity` of them.
pub struct Thumbnails {
    capacity: usize,
    max_height: u32,
    made: Mutex<Made>,
}

impl Thumbnails {
    pub fn new(capacity: usize, max_height: u32) -> Self {
        Thumbnails {
            capacity,
            max_height,
            made: Mutex::new((HashMap::new(), VecDeque::new())),
        }
    }

    /// The small picture of `file`, made once for each length and time of change it has.
    pub fn get(&self, file: &Path) -> Result<Arc<Vec<u8>>, PictureError> {
        let meta = fs::metadata(file).map_err(PictureError::Read)?;
        let key = Key {
            file: file.to_path_buf(),
            length: meta.len(),
            modified: meta.modified().ok(),
        };
        if let Some(found) = self.lock().0.get(&key) {
            return Ok(Arc::clone(found));
        }
        let made = Arc::new(thumbnail(file, self.max_height)?);
        let mut guard = self.lock();
        let (entries, order) = &mut *guard;
        if entries.insert(key.clone(), Arc::clone(&made)).is_none() {
            order.push_back(key);
        }
        while order.len() > self.capacity {
            if let Some(oldest) = order.pop_front() {
                entries.remove(&oldest);
            }
        }
        Ok(made)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Made> {
        self.made
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgb, RgbImage};
    use std::time::{Duration, Instant};

    fn file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        path
    }

    fn encoded(width: u32, height: u32, format: ImageFormat) -> Vec<u8> {
        let picture = RgbImage::from_fn(width, height, |x, y| Rgb([(x % 251) as u8, (y % 241) as u8, 90]));
        let mut out = io::Cursor::new(Vec::new());
        picture.write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    fn size_of(png: &[u8]) -> (u32, u32) {
        let picture = image::load_from_memory(png).unwrap();
        (picture.width(), picture.height())
    }

    #[test]
    fn found_as_the_engine_finds_it() {
        let document = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let dir = document.path();
        file(dir, "figures/a.png", b"png");
        file(dir, "figures/a.pdf", b"pdf");
        file(dir, "plots/b.jpg", b"jpg");
        file(outside.path(), "x.png", b"x");
        let root = dir.canonicalize().unwrap();
        assert_eq!(
            find_picture(dir, &[], "figures/a"),
            Some(root.join("figures/a.pdf"))
        );
        assert_eq!(
            find_picture(dir, &[], "figures/a.png"),
            Some(root.join("figures/a.png"))
        );
        assert_eq!(
            find_picture(dir, &["plots/".into()], "b"),
            Some(root.join("plots/b.jpg"))
        );
        assert_eq!(find_picture(dir, &[], "b"), None);
        // A name with an ending of its own is tried with no other.
        file(dir, "figures/c.pdf", b"pdf");
        assert_eq!(find_picture(dir, &[], "figures/c.png"), None);
        let escape = format!(
            "../{}/x.png",
            outside.path().file_name().unwrap().to_string_lossy()
        );
        assert_eq!(find_picture(dir, &[], &escape), None);
        assert_eq!(
            find_picture(dir, &[], outside.path().join("x.png").to_str().unwrap()),
            None
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path().join("x.png"), dir.join("link.png")).unwrap();
            assert_eq!(find_picture(dir, &[], "link.png"), None);
        }
    }

    #[test]
    fn a_small_picture_is_at_most_200_tall_and_keeps_its_shape() {
        let dir = tempfile::tempdir().unwrap();
        let wide = file(dir.path(), "wide.png", &encoded(900, 300, ImageFormat::Png));
        assert_eq!(size_of(&thumbnail(&wide, 200).unwrap()), (600, 200));
        let small = file(dir.path(), "small.jpg", &encoded(40, 30, ImageFormat::Jpeg));
        assert_eq!(size_of(&thumbnail(&small, 200).unwrap()), (40, 30));
    }

    #[test]
    fn a_broken_png_is_an_error_not_a_panic() {
        let dir = tempfile::tempdir().unwrap();
        let mut bytes = encoded(50, 50, ImageFormat::Png);
        bytes.truncate(60);
        let broken = file(dir.path(), "broken.png", &bytes);
        assert!(matches!(thumbnail(&broken, 200), Err(PictureError::Kind { .. })));
        let pdf = file(dir.path(), "a.pdf", b"%PDF-1.4\n");
        assert!(matches!(thumbnail(&pdf, 200), Err(PictureError::Kind { .. })));
        assert!(matches!(
            thumbnail(&dir.path().join("none.png"), 200),
            Err(PictureError::Read(_))
        ));
    }

    #[test]
    fn the_cache_answers_a_second_time_without_reading() {
        let dir = tempfile::tempdir().unwrap();
        let large = file(dir.path(), "large.jpg", &encoded(6000, 4000, ImageFormat::Jpeg));
        let cache = Thumbnails::new(200, 200);
        let started = Instant::now();
        let first = cache.get(&large).unwrap();
        let made = started.elapsed();
        let started = Instant::now();
        let again = cache.get(&large).unwrap();
        let cached = started.elapsed();
        eprintln!("6000x4000 JPEG: made in {made:?}, from the cache in {cached:?}");
        assert!(Arc::ptr_eq(&first, &again));
        assert!(cached < Duration::from_millis(5), "{cached:?}");
    }

    #[test]
    fn a_changed_file_is_read_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = file(dir.path(), "a.png", &encoded(10, 10, ImageFormat::Png));
        let cache = Thumbnails::new(200, 200);
        let first = cache.get(&path).unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, encoded(20, 10, ImageFormat::Png)).unwrap();
        // Even with its time of change put back, its length tells it has changed.
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        let second = cache.get(&path).unwrap();
        assert_eq!(size_of(&first), (10, 10));
        assert_eq!(size_of(&second), (20, 10));
    }

    #[test]
    fn a_file_of_the_same_length_changed_later_is_read_again() {
        let solid = |shade: u8| {
            let mut out = io::Cursor::new(Vec::new());
            RgbImage::from_pixel(10, 10, Rgb([shade, shade, shade]))
                .write_to(&mut out, ImageFormat::Bmp)
                .unwrap();
            out.into_inner()
        };
        let (dark, light) = (solid(10), solid(250));
        assert_eq!(dark.len(), light.len(), "the test needs two of one length");
        let dir = tempfile::tempdir().unwrap();
        let path = file(dir.path(), "a.bmp", &dark);
        let cache = Thumbnails::new(200, 200);
        let first = cache.get(&path).unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, &light).unwrap();
        let later = modified + Duration::from_secs(5);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(later)
            .unwrap();
        let second = cache.get(&path).unwrap();
        let shade = |png: &[u8]| image::load_from_memory(png).unwrap().to_rgb8().get_pixel(0, 0).0[0];
        assert_eq!((shade(&first), shade(&second)), (10, 250));
    }

    #[test]
    fn only_the_last_ones_are_kept() {
        let dir = tempfile::tempdir().unwrap();
        let cache = Thumbnails::new(2, 200);
        let paths: Vec<_> = (0..3)
            .map(|n| {
                file(
                    dir.path(),
                    &format!("{n}.png"),
                    &encoded(5 + n, 5, ImageFormat::Png),
                )
            })
            .collect();
        let first = cache.get(&paths[0]).unwrap();
        cache.get(&paths[1]).unwrap();
        cache.get(&paths[2]).unwrap();
        assert!(
            !Arc::ptr_eq(&first, &cache.get(&paths[0]).unwrap()),
            "the oldest was let go"
        );
        assert_eq!(cache.lock().0.len(), 2);
    }
}
