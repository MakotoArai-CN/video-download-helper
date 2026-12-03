import { expect, test } from 'bun:test';
import { JSMerger } from '../src/merger.ts';

function track(type: string, offsets: number[], wide = false): Uint8Array {
  const handler = new Uint8Array(16);
  handler.set(new TextEncoder().encode(type), 8);
  const entries = new Uint8Array(8 + offsets.length * (wide ? 8 : 4));
  const view = new DataView(entries.buffer);
  view.setUint32(4, offsets.length);
  offsets.forEach((offset, index) => {
    if (wide) view.setBigUint64(8 + index * 8, BigInt(offset));
    else view.setUint32(8 + index * 4, offset);
  });
  return JSMerger.createBox('trak', JSMerger.createBox('mdia', JSMerger.concat(
    JSMerger.createBox('hdlr', handler),
    JSMerger.createBox('minf', JSMerger.createBox('stbl', JSMerger.createBox(wide ? 'co64' : 'stco', entries)))
  )));
}

function chunkOffsets(moov: Uint8Array): number[][] {
  const result: number[][] = [];
  const walk = (container: Uint8Array) => {
    for (const box of JSMerger.parseContainerBox(container)) {
      if (box.type === 'stco' || box.type === 'co64') {
        const view = new DataView(box.data.buffer, box.data.byteOffset, box.data.byteLength);
        const wide = box.type === 'co64';
        result.push(Array.from({ length: view.getUint32(12) }, (_, i) => wide ? Number(view.getBigUint64(16 + i * 8)) : view.getUint32(16 + i * 4)));
      } else if (['trak', 'mdia', 'minf', 'stbl'].includes(box.type)) walk(box.data);
    }
  };
  walk(moov);
  return result;
}

test('普通 MP4 合并按每个 mdat 的原范围重定位视频 stco 和音频 co64', () => {
  const moov = JSMerger.createBox('moov', JSMerger.concat(track('vide', [108, 124, 316]), track('soun', [28, 42], true)));
  const merged = JSMerger.relocateChunks(moov,
    [{ offset: 100, size: 40, headerSize: 8 }, { offset: 300, size: 32, headerSize: 16 }],
    [{ offset: 20, size: 28, headerSize: 8 }], 1000);
  expect(chunkOffsets(merged)).toEqual([[1000, 1016, 1032], [1048, 1062]]);
  expect(chunkOffsets(moov)).toEqual([[108, 124, 316], [28, 42]]);
});

test('chunk offset 不在媒体数据区时拒绝生成损坏 MP4', () => {
  const moov = JSMerger.createBox('moov', track('vide', [100]));
  expect(() => JSMerger.relocateChunks(moov, [{ offset: 100, size: 40, headerSize: 8 }], [], 1000))
    .toThrow('MP4 chunk offset 超出媒体数据范围');
});
