import { afterEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { parseYouTubePlayer, getYouTubeQualities, selectYouTubeFormats } from '../src/youtube-api.ts';
import { Downloader } from '../src/downloader.ts';
import { MergeManager } from '../src/merge-manager.ts';
import { ShortVideoAPI } from '../src/short-video-api.ts';
import { UI } from '../src/ui.ts';
import { JSMerger, FFmpegMerger } from '../src/merger.ts';
import { CONFIG } from '../src/config.ts';
import type { YouTubeFormats } from '../src/types.ts';

const url = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const mocks: Array<{ mockRestore(): void }> = [];
const player = (streamingData: any) => ({ videoDetails: { videoId: 'jNQXAC9IVRw', title: 'Video' }, streamingData });
const streams = {
  formats: [{ itag: 18, height: 360, mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', url: 'https://cdn.test/360.mp4' }],
  adaptiveFormats: [
    { itag: 137, height: 1080, fps: 30, mimeType: 'video/mp4; codecs="avc1.640028"', url: 'https://cdn.test/1080.mp4' },
    { itag: 399, height: 1080, fps: 30, mimeType: 'video/mp4; codecs="av01.0.08M.08"', url: 'https://cdn.test/1080-av1.mp4' },
    { itag: 313, height: 2160, fps: 60, mimeType: 'video/webm; codecs="vp09.00.51.08"', url: 'https://cdn.test/2160.webm' },
    { itag: 134, height: 360, mimeType: 'video/mp4; codecs="avc1.42001E"', url: 'https://cdn.test/360-video.mp4' },
    { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000, url: 'https://cdn.test/a.m4a' },
    { itag: 251, mimeType: 'audio/webm; codecs="opus"', bitrate: 160000, url: 'https://cdn.test/a.webm' }
  ]
};

async function formats(): Promise<YouTubeFormats> {
  return (await parseYouTubePlayer(player(streams), url, async f => f.url))!.youtubeFormats!;
}

afterEach(() => {
  mocks.splice(0).forEach(mock => mock.mockRestore());
  MergeManager.setMethod('js-merge');
  Downloader.selectedQuality = 80;
  Downloader.selectedVideoCodec = null;
  Downloader.selectedAudioCodec = null;
});

test('googlevideo 下载显式请求完整范围，保留原有签名参数', async () => {
  const result = await parseYouTubePlayer(player({ formats: [{ ...streams.formats[0], contentLength: '12345',
    url: 'https://rr1.googlevideo.com/videoplayback?sig=original&range=0-100'
  }] }), url, async f => f.url);
  const address = new URL(result!.youtubeFormats!.videos[0].url);
  expect(address.searchParams.get('range')).toBe('0-12344');
  expect(address.searchParams.get('sig')).toBe('original');
});

test('超过所选合并器的内存预算时保留两条原始轨道', async () => {
  const all = await formats();
  const video = all.videos.find(item => item.itag === 313)!;
  Downloader.selectedQuality = video.quality;
  for (const [method, limit] of [['ffmpeg-merge', CONFIG.MAX_FFMPEG_MERGE_BYTES], ['js-merge', CONFIG.MAX_MERGE_BYTES]] as const) {
    video.contentLength = limit + 1;
    MergeManager.setMethod(method);
    const units = Downloader.buildItemUnits({ youtubeFormats: all }, 'large');
    expect(units).toHaveLength(2);
    expect(units.every(unit => unit.separatedForSize && !unit.processing && !unit.audioCandidates)).toBe(true);
    expect(units.map(unit => unit.outputExt)).toEqual(['webm', 'webm']);
  }
});

test('完整单文件下载流程只取一次媒体且不调用合并器', async () => {
  const all = await formats();
  Downloader.selectedQuality = 360000;
  MergeManager.setMethod('ffmpeg-merge');
  const units = Downloader.buildItemUnits({ youtubeFormats: all }, 'complete');
  const file = new Blob(['complete video and audio']);
  const fetch = spyOn(Downloader, 'fetchBlobCandidates').mockResolvedValue(file);
  const save = spyOn(Downloader, 'saveFile').mockImplementation(() => {});
  const js = spyOn(JSMerger, 'merge');
  const wasm = spyOn(FFmpegMerger, 'init');
  mocks.push(fetch, save, js, wasm,
    spyOn(UI, 'updateCircleProgress').mockImplementation(() => {}),
    spyOn(Downloader, 'updateShortVideoDownloadProgress').mockImplementation(() => {}));
  await Downloader.downloadUnits(units, 'youtube', 'complete');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(file, 'complete_360p.mp4');
  expect(js).not.toHaveBeenCalled();
  expect(wasm).not.toHaveBeenCalled();
});

test('同视频后台刷新保留清晰度、视频编码和音轨，切换视频后重置', async () => {
  const win = new Window({ url });
  const previous = { window: globalThis.window, document: globalThis.document, location: globalThis.location };
  Object.assign(globalThis, { window: win, document: win.document, location: win.location });
  const all = await formats();
  const selectedAudio = all.audios.find(item => item.itag === 251)!;
  Downloader.shortVideoPageUrl = url;
  Downloader.shortVideoInfo = { video_id: 'jNQXAC9IVRw', youtubeFormats: all };
  Downloader.selectedQuality = 1080000;
  Downloader.selectedVideoCodec = 'av01';
  Downloader.selectedAudioCodec = selectedAudio.id;
  const refreshed = structuredClone(all);
  refreshed.audios.forEach(item => { item.id += 100; });
  const parse = spyOn(ShortVideoAPI, 'parseUrl').mockResolvedValue({ video_id: 'jNQXAC9IVRw', youtubeFormats: refreshed });
  mocks.push(parse, spyOn(Downloader, 'renderShortVideoInfo').mockImplementation(() => {}),
    spyOn(UI, 'hideAlert').mockImplementation(() => {}), spyOn(UI, 'positionPopup').mockImplementation(() => {}));
  try {
    expect(await Downloader.refreshShortVideoInfo('youtube')).toBe(true);
    expect(Downloader.selectedQuality).toBe(1080000);
    expect(Downloader.selectedVideoCodec).toBe('av01');
    expect(Downloader.selectedAudioCodec).toBe(selectedAudio.id + 100);
    win.history.pushState({}, '', '/watch?v=dQw4w9WgXcQ');
    parse.mockResolvedValue({ video_id: 'dQw4w9WgXcQ', youtubeFormats: refreshed });
    expect(await Downloader.refreshShortVideoInfo('youtube')).toBe(true);
    expect(Downloader.selectedQuality).toBe(0);
    expect(Downloader.selectedVideoCodec).toBeNull();
    expect(Downloader.selectedAudioCodec).toBeNull();
  } finally {
    Object.assign(globalThis, previous);
    Downloader.shortVideoPageUrl = null;
    Downloader.shortVideoInfo = null;
    win.happyDOM.abort();
  }
});

test('YouTube 保留全部实际清晰度与编码，默认不被 360p 单文件截断', async () => {
  const all = await formats();
  expect(getYouTubeQualities(all).map(q => q.desc)).toEqual(['2160p60', '1080p', '360p']);
  const selected = selectYouTubeFormats(all);
  expect(selected.video?.itag).toBe(313);
  expect(selected.audio?.itag).toBe(251);
  expect(selected.audio?.container).toBe('webm');
  const hd = selectYouTubeFormats(all, 1080000);
  expect(hd.videoCodecs.map(c => c.type)).toEqual(['avc1', 'av01']);
  expect(hd.video?.itag).toBe(137);
  expect(hd.audio?.itag).toBe(140);
});

test('同一清晰度与编码有完整音视频时直接下载，不附加独立音轨或合并步骤', async () => {
  const all = await formats();
  const selected = selectYouTubeFormats(all, 360000, 'avc1');
  expect(selected.video?.itag).toBe(18);
  expect(selected.audio).toBeUndefined();
  Downloader.selectedQuality = 360000;
  MergeManager.setMethod('ffmpeg-merge');
  const units = Downloader.buildItemUnits({ youtubeFormats: all }, 'video');
  expect(units).toHaveLength(1);
  expect(units[0].candidates).toEqual(['https://cdn.test/360.mp4']);
  expect(units[0].processing).toBeUndefined();
  expect(units[0].audioCandidates).toBeUndefined();
});

test('更换清晰度会移除该档不存在的编码，选中的音轨不会丢失', async () => {
  const all = await formats();
  const av1 = selectYouTubeFormats(all, 1080000, 'av01');
  expect(av1.video?.itag).toBe(399);
  const opus = all.audios.find(f => f.itag === 251)!;
  expect(selectYouTubeFormats(all, 1080000, 'avc1', opus.id).audio?.itag).toBe(251);
  expect(selectYouTubeFormats(all, 2160600, 'avc1').video?.codec).toBe('vp9');
});

test('分离下载使用对应容器，队列中的高清合并方式不会随面板变动', async () => {
  const all = await formats();
  Downloader.selectedQuality = 2160600;
  MergeManager.setMethod('ffmpeg-merge');
  const merged = Downloader.buildItemUnits({ youtubeFormats: all }, 'video');
  expect(merged[0].outputExt).toBe('webm');
  expect(merged[0].mergeMethod).toBe('ffmpeg-merge');
  MergeManager.setMethod('separate');
  const separated = Downloader.buildItemUnits({ youtubeFormats: all }, 'video');
  expect(separated.map(unit => unit.filename)).toEqual(['video_2160p60_video.webm', 'video_2160p60_audio.webm']);
  expect(separated.every(unit => !unit.audioCandidates && !unit.processing)).toBe(true);
  expect(merged[0].mergeMethod).toBe('ffmpeg-merge');
});

test('竖屏清晰度依据短边，HDR 和高帧率分别保留', async () => {
  const result = await parseYouTubePlayer(player({ adaptiveFormats: [
    { itag: 1, width: 1080, height: 1920, fps: 60, qualityLabel: '1080p60 HDR', mimeType: 'video/mp4', url: 'https://cdn.test/portrait' },
    { itag: 2, mimeType: 'audio/mp4', url: 'https://cdn.test/audio' }
  ] }), url, async f => f.url);
  expect(getYouTubeQualities(result!.youtubeFormats!)[0].desc).toBe('1080p60 HDR');
});
