//! Tarama ağacının arayüze gönderilen, sınırlandırılmış görünümleri.
//!
//! Ağacın tamamı Rust tarafında kalır. Arayüz yalnızca o an gösterdiği klasörü,
//! birkaç seviye derinlikte ve en büyük N öğeyle ister.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

use serde::{Deserialize, Serialize};

use crate::category::{self, Category};
use crate::cleanup::Safety;
use crate::scanner::{Kind, Node, ScanResult};

/// Temizlik önerilerinin işaretlediği yollar (küçük harfli tam yol → seviye).
pub type Marks = HashMap<String, Safety>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeView {
    pub name: String,
    /// "dir" | "file" | "small" | "rest"
    pub kind: &'static str,
    pub category: Category,
    pub flags: u8,
    pub size: u64,
    pub alloc: u64,
    pub files: u64,
    pub dirs: u64,
    /// Unix zamanı, milisaniye.
    pub modified: i64,
    /// Üst klasördeki sırası; "rest" için -1.
    pub index: i64,
    pub child_count: usize,
    /// Bir temizlik önerisinin kapsamındaysa seviyesi.
    pub cleanup: Option<Safety>,
    pub children: Vec<NodeView>,
}

/// `node_view` özyinelemesinde değişmeyen parametreler.
struct ViewCtx<'a> {
    limit: usize,
    marks: &'a Marks,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub alloc: u64,
    pub category: Category,
    pub modified: i64,
}

pub fn child_category(node: &Node, parent: Category, level: usize) -> Category {
    match node.kind {
        Kind::Dir => category::classify_dir(&node.name, parent, level),
        Kind::File => category::classify_file(&node.name, parent, level),
        Kind::SmallFiles => parent,
    }
}

fn unix_ms(filetime: u64) -> i64 {
    if filetime == 0 {
        return 0;
    }
    (filetime / 10_000) as i64 - 11_644_473_600_000
}

#[allow(clippy::too_many_arguments)]
fn node_view(
    ctx: &ViewCtx,
    node: &Node,
    index: i64,
    category: Category,
    level: usize,
    depth: u8,
    path: &mut String,
    cleanup: Option<Safety>,
) -> NodeView {
    let limit = ctx.limit;
    let mut children = Vec::new();
    if depth > 0 {
        let mut rest = NodeView {
            name: String::new(),
            kind: "rest",
            category: Category::Other,
            flags: 0,
            size: 0,
            alloc: 0,
            files: 0,
            dirs: 0,
            modified: 0,
            index: -1,
            child_count: 0,
            cleanup: None,
            children: Vec::new(),
        };
        for (i, child) in node.children.iter().enumerate() {
            if child.size == 0 && child.alloc == 0 && child.flags == 0 {
                continue;
            }
            if children.len() < limit {
                let child_cat = child_category(child, category, level + 1);
                let len = path.len();
                path.push('\\');
                path.push_str(&child.name);
                let child_cleanup = mark_for(ctx.marks, path).or(cleanup);
                children.push(node_view(ctx, child, i as i64, child_cat, level + 1, depth - 1, path, child_cleanup));
                path.truncate(len);
            } else {
                rest.size += child.size;
                rest.alloc += child.alloc;
                rest.files += child.files;
                rest.dirs += child.dirs;
                rest.child_count += 1;
            }
        }
        if rest.child_count > 0 {
            children.push(rest);
        }
    }
    NodeView {
        name: node.name.to_string(),
        kind: match node.kind {
            Kind::Dir => "dir",
            Kind::File => "file",
            Kind::SmallFiles => "small",
        },
        category,
        flags: node.flags,
        size: node.size,
        alloc: node.alloc,
        files: node.files,
        dirs: node.dirs,
        modified: unix_ms(node.modified),
        index,
        child_count: node.children.len(),
        cleanup,
        children,
    }
}

fn mark_for(marks: &Marks, path: &str) -> Option<Safety> {
    if marks.is_empty() {
        return None;
    }
    marks.get(&path.to_lowercase()).copied()
}

/// `path`: kökten itibaren çocuk sıra numaraları. Tam yolu ve görünümü döndürür.
pub fn subtree(result: &ScanResult, path: &[u32], depth: u8, limit: usize, marks: &Marks) -> Option<(String, NodeView)> {
    let (mut category, mut level) = category::for_path(&result.root_path);
    let mut node = &result.root;
    let mut full = result.root_path.trim_end_matches('\\').to_string();
    let mut cleanup = mark_for(marks, &full);
    let mut index = 0i64;
    for &i in path {
        node = node.children.get(i as usize)?;
        level += 1;
        category = child_category(node, category, level);
        full.push('\\');
        full.push_str(&node.name);
        cleanup = mark_for(marks, &full).or(cleanup);
        index = i as i64;
    }
    let ctx = ViewCtx { limit, marks };
    let mut walk = full.clone();
    let view = node_view(&ctx, node, index, category, level, depth, &mut walk, cleanup);
    if full.ends_with(':') {
        full.push('\\');
    }
    Some((full, view))
}

/// "En büyük dosyalar" süzgeci. Boş alanlar süzmez. Süzgeç en büyük N seçilmeden önce
/// uygulanır; böylece seçilen türden ya da yaştan N dosya gelir, ilk N'in içinden kalanlar değil.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFilter {
    pub category: Option<Category>,
    /// Bu andan (Unix ms) sonra değiştirilmemiş dosyalar.
    pub modified_before: Option<i64>,
}

impl FileFilter {
    fn accepts(&self, category: Category, modified: i64) -> bool {
        self.category.is_none_or(|c| c == category) && self.modified_before.is_none_or(|t| modified > 0 && modified < t)
    }
}

pub fn largest_files(result: &ScanResult, limit: usize, filter: &FileFilter) -> Vec<FileEntry> {
    let (category, level) = category::for_path(&result.root_path);
    let mut path = result.root_path.trim_end_matches('\\').to_string();
    let mut heap = BinaryHeap::new();
    let mut found = Vec::new();
    let mut walk = Walk { limit, filter, heap: &mut heap, found: &mut found };
    collect_files(&result.root, category, level, &mut path, &mut walk);
    let mut out: Vec<FileEntry> = heap.into_iter().filter_map(|Reverse((_, i))| found[i].take()).collect();
    out.sort_unstable_by_key(|f| Reverse(f.alloc));
    out
}

/// `collect_files` özyinelemesinde taşınan durum.
struct Walk<'a> {
    limit: usize,
    filter: &'a FileFilter,
    heap: &'a mut BinaryHeap<Reverse<(u64, usize)>>,
    found: &'a mut Vec<Option<FileEntry>>,
}

fn collect_files(node: &Node, category: Category, level: usize, path: &mut String, walk: &mut Walk) {
    for child in &node.children {
        let child_cat = child_category(child, category, level + 1);
        // Windows'un kendi dosyaları (hiberfil.sys, pagefile.sys, C:\Windows...) haritada kalır ama
        // listede yer almaz: kullanıcının silebileceği ya da taşıyabileceği şeyler değil.
        if child_cat == Category::System {
            continue;
        }
        match child.kind {
            Kind::File => {
                let modified = unix_ms(child.modified);
                if !walk.filter.accepts(child_cat, modified) {
                    continue;
                }
                let threshold = if walk.heap.len() < walk.limit { 0 } else { walk.heap.peek().map_or(0, |r| r.0 .0) };
                if child.alloc > threshold {
                    walk.found.push(Some(FileEntry {
                        name: child.name.to_string(),
                        path: format!("{path}\\{}", child.name),
                        size: child.size,
                        alloc: child.alloc,
                        category: child_cat,
                        modified,
                    }));
                    walk.heap.push(Reverse((child.alloc, walk.found.len() - 1)));
                    if walk.heap.len() > walk.limit {
                        walk.heap.pop();
                    }
                }
            }
            Kind::Dir if !child.children.is_empty() => {
                let len = path.len();
                path.push('\\');
                path.push_str(&child.name);
                collect_files(child, child_cat, level + 1, path, walk);
                path.truncate(len);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// FILETIME karşılığı verilen Unix ms.
    fn filetime(ms: i64) -> u64 {
        ((ms + 11_644_473_600_000) * 10_000) as u64
    }

    fn file(name: &str, alloc: u64, modified_ms: i64) -> Node {
        Node {
            name: name.into(),
            kind: Kind::File,
            flags: 0,
            size: alloc,
            alloc,
            files: 1,
            dirs: 0,
            modified: filetime(modified_ms),
            children: Vec::new(),
        }
    }

    fn result(children: Vec<Node>) -> ScanResult {
        let root = Node {
            name: "demo".into(),
            kind: Kind::Dir,
            flags: 0,
            size: 0,
            alloc: 0,
            files: children.len() as u64,
            dirs: 0,
            modified: 0,
            children,
        };
        ScanResult { root_path: r"D:\demo".into(), root, elapsed_ms: 0, errors: 0, cancelled: false }
    }

    fn names(files: Vec<FileEntry>) -> Vec<String> {
        files.into_iter().map(|f| f.name).collect()
    }

    const YEAR: i64 = 365 * 24 * 3600 * 1000;
    const NOW: i64 = 1_800_000_000_000;

    fn sample() -> ScanResult {
        result(vec![
            file("big.mkv", 900, NOW),
            file("old.iso", 500, NOW - 2 * YEAR),
            file("old.zip", 300, NOW - 2 * YEAR),
            file("new.zip", 200, NOW),
            file("tiny.iso", 100, NOW - 3 * YEAR),
        ])
    }

    #[test]
    fn filter_applies_before_top_n() {
        let r = sample();
        // Süzgeçsiz ilk ikide hiç arşiv yok; süzgeç yine de iki arşiv döndürmeli.
        assert_eq!(names(largest_files(&r, 2, &FileFilter::default())), ["big.mkv", "old.iso"]);
        let archives = FileFilter { category: Some(Category::Archive), modified_before: None };
        assert_eq!(names(largest_files(&r, 2, &archives)), ["old.iso", "old.zip"]);
    }

    #[test]
    fn age_filter_uses_modified_time() {
        let r = sample();
        let old = FileFilter { category: None, modified_before: Some(NOW - YEAR) };
        assert_eq!(names(largest_files(&r, 10, &old)), ["old.iso", "old.zip", "tiny.iso"]);
        let old_archives = FileFilter { category: Some(Category::Archive), modified_before: Some(NOW - YEAR) };
        assert_eq!(names(largest_files(&r, 1, &old_archives)), ["old.iso"]);
    }
}
