import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { BiliAPI } from '../src/api.ts';
import { Downloader } from '../src/downloader.ts';
import { MergeManager } from '../src/merge-manager.ts';
import { ThreadManager } from '../src/thread-manager.ts';
import { UI } from '../src/ui.ts';
import { Utils } from '../src/utils.ts';
import type { UGCEpisode } from '../src/types.ts';

const mocks: Array<{ mockRestore(): void }> = [];
const currentBvid = 'BV1VxYb69E7k';
const episode: UGCEpisode = {
  bvid: 'BV1QnSRBcEUu', cid: 37272422501, title: '《青衣DJ》', arc: { duration: 346 }
};

beforeEach(() => {
  Downloader.videoType = 'video';
  Downloader.selectedQuality = 16;
  Downloader.selectedVideoCodec = null;
  Downloader.selectedAudioCodec = null;
  Downloader.videoInfo = {
    title: '当前稿件', owner: { name: '小芙ProMax' }, desc: '', duration: 233,
    pages: [{ cid: 41740207930, page: 1, part: '当前分P', duration: 233 }]
  };
  mocks.push(
    spyOn(Utils, 'getVideoId').mockReturnValue({ type: 'video', id: currentBvid }),
    spyOn(BiliAPI, 'getPlayUrl').mockResolvedValue({ dash: {
      video: [{ id: 16, codecs: 'avc1.64001e', bandwidth: 100, baseUrl: 'https://cdn.test/video.mp4' }],
      audio: [{ id: 30280, codecs: 'mp4a.40.2', bandwidth: 100, baseUrl: 'https://cdn.test/audio.m4a' }]
    } }),
    spyOn(ThreadManager, 'downloadWithThread').mockResolvedValue({ videoBuffer: new ArrayBuffer(8), audioBuffer: new ArrayBuffer(8) }),
    spyOn(MergeManager, 'merge').mockResolvedValue({ separate: false, data: new ArrayBuffer(16) }),
    spyOn(Downloader, 'saveFile').mockImplementation(() => {}),
    spyOn(UI, 'updateProgress').mockImplementation(() => {}),
    spyOn(UI, 'updateCircleProgress').mockImplementation(() => {}),
    spyOn(UI, 'updateDownloadButtonProgress').mockImplementation(() => {})
  );
});

afterEach(() => {
  mocks.splice(0).forEach(mock => mock.mockRestore());
  Downloader.videoInfo = null;
  Downloader.videoType = 'video';
  Downloader.selectedQuality = 80;
});

test('合集跨稿件下载使用目标条目的 BV/CID，保留各自文件名与时长', async () => {
  await Downloader.downloadSinglePage(episode);
  expect(BiliAPI.getPlayUrl).toHaveBeenCalledWith({ type: 'video', bvid: episode.bvid, cid: episode.cid, qn: 16 });
  expect(MergeManager.merge).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.any(ArrayBuffer), {
    title: episode.title, author: '小芙ProMax', description: '', duration: 346
  });
  expect(Downloader.saveFile).toHaveBeenCalledWith(expect.any(ArrayBuffer), '《青衣DJ》 - 小芙ProMax.mp4');
});

test('普通多分P沿用当前 BV，并保留分P文件名和时长', async () => {
  const page = { cid: 41740207931, page: 2, part: '第二P', duration: 120 };
  Downloader.videoInfo!.pages.push(page);
  await Downloader.downloadSinglePage(page);
  expect(BiliAPI.getPlayUrl).toHaveBeenCalledWith({ type: 'video', bvid: currentBvid, cid: page.cid, qn: 16 });
  expect(MergeManager.merge).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.any(ArrayBuffer), {
    title: '当前稿件 - 第二P', author: '小芙ProMax', description: '', duration: 120
  });
  expect(Downloader.saveFile).toHaveBeenCalledWith(expect.any(ArrayBuffer), '当前稿件 - 第二P - 小芙ProMax.mp4');
});

test('番剧下载继续使用目标集的 ep_id 和 CID', async () => {
  Downloader.videoType = 'bangumi';
  const page = { cid: 123456, page: 2, part: '第二集', duration: 1200, ep_id: 654321, bvid: 'BV1ANDYBoEff' };
  await Downloader.downloadSinglePage(page);
  expect(BiliAPI.getPlayUrl).toHaveBeenCalledWith({ type: 'bangumi', ep_id: page.ep_id, cid: page.cid, qn: 16 });
});
