// 频带与混叠分析。
// 采样率 fs 下，任何离散频率都可折叠进基带 [0, fs/2]：fold(f) = |((f + fs/2) mod fs) - fs/2|。
// 降采样到 fsOut 时，源频谱以 fsOut 为周期镜像折叠（第 k 个混叠区）。

export function foldFrequency(f, fs) {
  const half = fs / 2;
  return Math.abs(((f + half) % fs) - half);
}

// 频带在输出采样率 fsOut 下的全部镜像（zones 含 0 表示基带像）。
// 只合并“区间相交且分区集合相同”的镜像，避免宽频带在 0Hz 处首尾相接时把基带与异区混成一条。
export function aliasImages(band, fsOut, maxZone = 16) {
  const [lo, hi] = band;
  const zones = [];
  for (let k = 0; k <= maxZone; k++) {
    for (const base of [2 * k * fsOut, -2 * k * fsOut]) {
      const a = lo + base;
      const b = hi + base;
      for (const shifted of [
        [a, b],
        [a - fsOut, b - fsOut],
      ]) {
        const image = [
          foldFrequency(shifted[0], 2 * fsOut),
          foldFrequency(shifted[1], 2 * fsOut),
        ].sort((x, y) => x - y);
        if (image[1] > 0) zones.push({ lo: Math.max(0, image[0]), hi: image[1], zone: k });
      }
    }
  }
  zones.sort((a, b) => a.lo - b.lo || a.zone - b.zone);
  const merged = [];
  for (const z of zones) {
    const last = merged[merged.length - 1];
    if (last && z.lo <= last.hi && last.zones.length === 1 && last.zones[0] === z.zone) {
      last.hi = Math.max(last.hi, z.hi);
    } else if (last && z.lo <= last.hi && last.zones.includes(z.zone)) {
      last.hi = Math.max(last.hi, z.hi);
    } else {
      merged.push({ lo: z.lo, hi: z.hi, zones: [z.zone] });
    }
  }
  return merged.map((m) => ({
    band: [round(m.lo), round(m.hi)],
    zones: [...new Set(m.zones)].sort((a, b) => a - b),
  }));
}

// 输出基带内，被“异区”镜像覆盖的片段（基带自身的像不算污染），标注来源分区。
// 源频带完全落在输出奈奎斯特以内时，任何折叠都只是基带内容本身，必无污染。
export function contamination(sourceBand, targetBand, fsOut) {
  if (sourceBand[1] <= fsOut / 2 + 1e-9) return [];
  const hits = [];
  for (const image of aliasImages(sourceBand, fsOut)) {
    if (image.zones.every((z) => z === 0)) continue;
    const overlap = intersect(image.band, targetBand);
    if (overlap) hits.push({ image: overlap, zones: image.zones });
  }
  return mergeHits(hits);
}

export function intersect(a, b) {
  const lo = Math.max(a[0], b[0]);
  const hi = Math.min(a[1], b[1]);
  return hi > lo ? [round(lo), round(hi)] : null;
}

function mergeHits(hits) {
  const sorted = hits.sort((a, b) => a.image[0] - b.image[0]);
  const out = [];
  for (const hit of sorted) {
    const last = out[out.length - 1];
    if (last && hit.image[0] <= last.image[1]) {
      last.image[1] = Math.max(last.image[1], hit.image[1]);
      for (const z of hit.zones) if (!last.zones.includes(z)) last.zones.push(z);
    } else {
      out.push({ image: [...hit.image], zones: [...hit.zones] });
    }
  }
  return out.map((h) => ({ image: h.image, zones: h.zones }));
}

// 滤波器频响实测：freqs 处的复数响应与幅度（线性，非 dB）。
function round(x) {
  return Math.round(x * 1e10) / 1e10;
}
