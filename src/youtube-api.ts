import { getMediaContext } from './media-context.ts';
import { assignedJSON, httpUrl, mediaJSON, mediaRequest } from './media-http.ts';
import { Diagnostics } from './diagnostics.ts';
import type { QualityItem, ShortVideoData, YouTubeFormat, YouTubeFormats } from './types.ts';

declare const unsafeWindow: any;
type Decipher = (format: any) => Promise<string>;

function describeFormat(format: any, url: string, id: number, hasAudio: boolean): YouTubeFormat {
  const mimeType = format.mimeType || 'video/mp4';
  const codec = mimeType.match(/codecs="([^"]+)"/)?.[1]?.split(',')[0].trim().split('.')[0] || (/^audio/.test(mimeType) ? 'mp4a' : 'avc1');
  const names: Record<string, string> = { avc1: 'H.264/AVC', av01: 'AV1', vp9: 'VP9', vp09: 'VP9', hvc1: 'H.265/HEVC', hev1: 'H.265/HEVC', mp4a: 'AAC', opus: 'Opus' };
  const height = parseInt(format.qualityLabel) || (format.width && format.height ? Math.min(format.width, format.height) : format.height) || 0;
  const fps = format.fps > 30 ? Math.round(format.fps) : 0;
  const hdr = /HDR/i.test(format.qualityLabel || '') || /SMPTE2084|HLG|ARIB_STD_B67/i.test(format.colorInfo?.transferCharacteristics || '');
  const address = new URL(url);
  const length = Number(format.contentLength || address.searchParams.get('clen'));
  // googlevideo 的移动客户端地址需要显式范围，整文件仍只请求一次。
  if (/(^|\.)googlevideo\.com$/i.test(address.hostname) && length > 0) {
    address.searchParams.set('range', `0-${length - 1}`);
  }
  return {
    id, itag: format.itag || id, url: address.href, mimeType, container: /webm/.test(mimeType) ? 'webm' : 'mp4',
    codec: codec === 'vp09' ? 'vp9' : codec, codecName: names[codec] || codec,
    bitrate: Number(format.bitrate) || 0, contentLength: length || undefined,
    quality: height * 1000 + fps * 10 + (hdr ? 1 : 0) || 1,
    qualityLabel: height ? `${height}p${fps || ''}${hdr ? ' HDR' : ''}` : '原画',
    hasAudio, audioTrack: format.audioTrack?.displayName, audioDefault: format.audioTrack?.audioIsDefault
  };
}

export function getYouTubeQualities(formats: YouTubeFormats): QualityItem[] {
  return [...new Map(formats.videos.map(video => [video.quality, {
    qn: video.quality, desc: video.qualityLabel, available: true
  }])).values()].sort((a, b) => b.qn - a.qn);
}

/** 按清晰度筛选视频编码；更换清晰度不会沿用该档不存在的编码。 */
export function selectYouTubeFormats(formats: YouTubeFormats, quality?: number, videoCodec?: string | null, audioId?: number | null) {
  const qn = formats.videos.some(video => video.quality === quality) ? quality! : getYouTubeQualities(formats)[0]?.qn;
  const videos = formats.videos.filter(video => video.quality === qn);
  const rank = (codec: string) => ['avc1', 'hvc1', 'hev1', 'av01', 'vp9'].indexOf(codec);
  const videoCodecs = [...new Map(videos.map(video => [video.codec, { type: video.codec, name: video.codecName }])).values()]
    .sort((a, b) => rank(a.type) - rank(b.type));
  const codec = videoCodecs.some(item => item.type === videoCodec) ? videoCodec! : videoCodecs[0]?.type;
  const video = videos.filter(item => item.codec === codec).sort((a, b) => Number(b.hasAudio) - Number(a.hasAudio) || b.bitrate - a.bitrate)[0];
  const audios = [...formats.audios].sort((a, b) => Number(!!b.audioDefault) - Number(!!a.audioDefault)
    || Number(b.container === video?.container) - Number(a.container === video?.container) || b.bitrate - a.bitrate);
  const audio = video?.hasAudio ? undefined : audios.find(item => item.id === audioId) || audios[0];
  const audioCodecs = video?.hasAudio ? [{ id: -1, name: '内置音轨' }] : audios.map(item => ({
    id: item.id, name: `${item.codecName}${item.bitrate ? ` ${Math.round(item.bitrate / 1000)}K` : ''}${item.audioTrack ? ` · ${item.audioTrack}` : ''}`
  }));
  return { quality: qn, video, audio, videoCodecs, audioCodecs };
}

function withFormats(base: ShortVideoData, formats: YouTubeFormats): ShortVideoData {
  // 各客户端的格式序号是本次响应内的，合并后重新编号，避免音轨选错。
  const unique = (items: YouTubeFormat[]) => [...new Map(items.map(item => [`${item.itag}:${item.audioTrack || ''}`, item])).values()];
  formats = { videos: unique(formats.videos), audios: unique(formats.audios) };
  [...formats.videos, ...formats.audios].forEach((item, index) => { item.id = index + 1; });
  const { video, audio } = selectYouTubeFormats(formats);
  return {
    ...base, youtubeFormats: formats, url: video.url, audio_url: audio?.url,
    processing: audio ? { kind: 'remux' } : undefined,
    output_ext: video.container === 'webm' && (!audio || audio.container === 'webm') ? 'webm' : 'mp4'
  };
}

/** 只有同时有音视频的格式，或者完整的音视频配对，才作为成功结果。 */
export async function parseYouTubePlayer(response: any, url: string, decipher: Decipher): Promise<ShortVideoData | null> {
  const context = getMediaContext(url, 'youtube');
  if (!context || response?.videoDetails?.videoId !== context.videoId) return null;
  if (response.playabilityStatus?.status && response.playabilityStatus.status !== 'OK') {
    throw new Error(response.playabilityStatus.reason || 'YouTube 当前账号无法播放此视频');
  }
  const streams = response.streamingData;
  if (!streams) return null;
  const base: ShortVideoData = {
    type: 'video', platform: 'youtube', sourceUrl: url, video_id: context.videoId,
    title: response.videoDetails.title, author: { name: response.videoDetails.author },
    duration: Number(response.videoDetails.lengthSeconds) || null,
    cover: response.videoDetails.thumbnail?.thumbnails?.at(-1)?.url
  };
  const formats: YouTubeFormats = { videos: [], audios: [] };
  // 解签共享一个播放器实例；失败或加密的单个格式不影响其他格式。
  const candidates = [
    ...(streams.formats || []).filter((f: any) => f.audioQuality || f.audioChannels || [18, 22, 37, 38, 59, 78].includes(f.itag)).map((f: any) => ({ f, progressive: true })),
    ...(streams.adaptiveFormats || []).map((f: any) => ({ f, progressive: false }))
  ];
  for (const [index, { f, progressive }] of candidates.entries()) {
    if (f.drmFamilies?.length || f.drmTrackType || !(f.url || f.signatureCipher || f.cipher)) continue;
    try {
      const media = httpUrl(await decipher(f));
      if (!media) continue;
      const format = describeFormat(f, media, index + 1, progressive);
      if (progressive || /^video\//.test(f.mimeType)) formats.videos.push(format);
      else if (/^audio\//.test(f.mimeType)) formats.audios.push(format);
    } catch (error) {
      Diagnostics.warn('youtube', `格式 ${f.itag} 解签失败，继续尝试其他格式`, error);
    }
  }
  formats.videos = formats.videos.filter(video => video.hasAudio || formats.audios.length > 0);
  const selected = selectYouTubeFormats(formats);
  if (selected.video) return withFormats(base, formats);
  const hls = httpUrl(streams.hlsManifestUrl);
  if (hls) return { ...base, url: hls, processing: { kind: 'hls' }, output_ext: 'mp4' };
  const dash = httpUrl(streams.dashManifestUrl);
  if (dash) return { ...base, url: dash, processing: { kind: 'dash' }, output_ext: 'mp4' };
  return null;
}

let playerPromise: Promise<any> | null = null;
let loadedPlayerId = '';

/** 网页仅返回 SABR 时，请求原站移动播放器提供的普通媒体格式。 */
export async function parseYouTubeFallback(url: string, decipher: Decipher): Promise<ShortVideoData | null> {
  const context = getMediaContext(url, 'youtube');
  if (!context) return null;
  const clients = [
    { clientName: 'ANDROID', clientVersion: '21.02.35', androidSdkVersion: 30 },
    { clientName: 'IOS', clientVersion: '21.02.3', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2' }
  ];
  let lastError: unknown;
  let fallback: ShortVideoData | null = null;
  for (const client of clients) {
    try {
      const endpoint = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
      const options = {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: { client: { ...client, hl: 'en' } }, videoId: context.videoId })
      };
      const win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : typeof window !== 'undefined' ? window : undefined;
      let response: any;
      // 同源播放器请求继承当前页面的会话与网络上下文；扩展请求可能只返回 SABR。
      if (win?.location?.origin === new URL(endpoint).origin && typeof win.fetch === 'function') {
        try {
          const result = await win.fetch(endpoint, { ...options, credentials: 'same-origin', signal: AbortSignal.timeout(30000) });
          if (!result.ok) throw new Error(`YouTube 播放器请求失败（HTTP ${result.status}）`);
          response = await result.json();
        } catch (error) { Diagnostics.debug('youtube', '页面播放器请求失败，尝试脚本管理器', error); }
      }
      response ??= await mediaJSON(endpoint, options);
      const result = await parseYouTubePlayer(response, url, decipher);
      // ANDROID 可能仅有 360p 单文件；继续请求下一客户端的高清独立轨道。
      if (result?.youtubeFormats?.videos.some(video => !video.hasAudio)) return result;
      if (result) fallback = result;
    } catch (error) { lastError = error; }
  }
  if (fallback) return fallback;
  if (lastError) throw lastError;
  return null;
}

export async function parseYouTube(url: string): Promise<ShortVideoData | null> {
  const context = getMediaContext(url, 'youtube');
  if (!context) throw new Error('请打开 YouTube 视频、Shorts 或已结束的直播页面');
  const win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  let response: any;
  try { response = (document.getElementById('movie_player') as any)?.getPlayerResponse?.(); } catch {}
  if (response?.videoDetails?.videoId !== context.videoId) response = win.ytInitialPlayerResponse;
  if (response?.videoDetails?.videoId !== context.videoId) {
    const html = (await mediaRequest(context.pageUrl)).data;
    response = assignedJSON(html, 'ytInitialPlayerResponse =') || assignedJSON(html, 'ytInitialPlayerResponse=');
  }
  const decipher: Decipher = async format => {
    const cipher = new URLSearchParams(format.signatureCipher || format.cipher || '');
    const direct = httpUrl(format.url || cipher.get('url'));
    if (!direct) throw new Error('YouTube 未提供媒体地址');
    if (!cipher.has('s') && !new URL(direct).searchParams.has('n')) {
      const parsed = new URL(direct);
      if (cipher.get('sig')) parsed.searchParams.set(cipher.get('sp') || 'signature', cipher.get('sig')!);
      return parsed.href;
    }
    const { Player, Platform } = await import('youtubei.js/web');
    const { evaluatePlayerScript } = await import('./player-sandbox.ts');
    Platform.shim.eval = data => evaluatePlayerScript(data.output);
    const source = Array.from(document.scripts).map(script => script.src).find(src => /\/s\/player\/[^/]+\/.*base\.js/.test(src));
    const playerId = source?.match(/\/s\/player\/([^/]+)\//)?.[1] || '';
    if (!playerPromise || loadedPlayerId !== playerId) {
      loadedPlayerId = playerId;
      const playerFetch = (async (input: RequestInfo | URL) => {
        const address = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!/^https:\/\/(?:www\.)?youtube\.com\//.test(address)) throw new Error('播放器请求不是 YouTube 原站');
        const result = await mediaRequest(address);
        return new Response(result.data, { status: result.status });
      }) as typeof fetch;
      playerPromise = Player.create(undefined, playerFetch, undefined, playerId || undefined).catch(error => { playerPromise = null; throw error; });
    }
    return (await playerPromise).decipher(format.url, format.signatureCipher, format.cipher);
  };
  // 原页面的登录/权限错误由 parseYouTubePlayer 直接抛出，不用其他客户端覆盖。
  let result = await parseYouTubePlayer(response, url, decipher);
  const hasAdaptive = result?.youtubeFormats?.videos.some(video => !video.hasAudio);
  const missingAdaptive = response?.streamingData?.adaptiveFormats?.some((format: any) => !format.url && !format.signatureCipher && !format.cipher);
  if (!hasAdaptive || missingAdaptive) {
    try {
      const fallback = await parseYouTubeFallback(url, decipher);
      if (fallback?.youtubeFormats && result?.youtubeFormats) result = withFormats(result, {
        videos: [...result.youtubeFormats.videos, ...fallback.youtubeFormats.videos],
        audios: [...result.youtubeFormats.audios, ...fallback.youtubeFormats.audios]
      });
      else if (fallback && !result) result = fallback;
    } catch (error) { if (!result) throw error; }
  }
  if (!result) throw new Error('YouTube 未提供可用的完整音视频源；播放器签名、登录要求或 SABR 格式可能暂不受支持');
  return result;
}
