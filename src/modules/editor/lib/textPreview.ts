/** 文件大小由 Rust 决定；只有记录型数据保留短行摘要，普通文本完整显示。 */
export function previewCharLimit(path: string): number {
  return /\.(?:jsonl?|csv|tsv|log|out|err|trace)$/i.test(path) ? 240 : 0;
}

/** Rust 返回 Unicode 字符列；DOM 中的搜索位置使用 UTF-16 下标。 */
export function columnToIndex(text: string, column: number): number {
  let index = 0;
  for (const char of text) {
    if (--column <= 0) break;
    index += char.length;
  }
  return index;
}
