// Inti pencocokan DatDetDot dalam Rust, dikompilasi ke WebAssembly.
// Menggantikan perhitungan similarity JavaScript yang paling berat.
use std::alloc::{alloc, dealloc, Layout};
use std::slice;
use std::str;

#[no_mangle]
pub extern "C" fn alloc_bytes(len: usize) -> *mut u8 {
    unsafe { alloc(Layout::from_size_align(len.max(1), 1).unwrap()) }
}
#[no_mangle]
pub extern "C" fn free_bytes(ptr: *mut u8, len: usize) {
    unsafe { dealloc(ptr, Layout::from_size_align(len.max(1), 1).unwrap()) }
}
fn lev(a: &[char], b: &[char]) -> usize {
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for i in 1..=a.len() {
        cur[0] = i;
        for j in 1..=b.len() {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}
#[no_mangle]
pub extern "C" fn similarity(ap: *const u8, al: usize, bp: *const u8, bl: usize) -> f64 {
    let a = unsafe { str::from_utf8_unchecked(slice::from_raw_parts(ap, al)) };
    let b = unsafe { str::from_utf8_unchecked(slice::from_raw_parts(bp, bl)) };
    if a.is_empty() || b.is_empty() { return 0.0; }
    if a == b { return 1.0; }
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let mx = ac.len().max(bc.len()) as f64;
    let diff = (ac.len() as f64 - bc.len() as f64).abs();
    let mut score = if diff > mx * 0.45 { 0.0 } else { 1.0 - lev(&ac, &bc) as f64 / mx };
    let ta: Vec<&str> = a.split(' ').collect();
    let tb: Vec<&str> = b.split(' ').collect();
    let (small, big) = if ta.len() <= tb.len() { (&ta, &tb) } else { (&tb, &ta) };
    if small.len() >= 2 && small.iter().all(|t| big.contains(t)) {
        score = score.max(if ta.len() == tb.len() { 0.92 } else { 0.86 });
    }
    score
}
