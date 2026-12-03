import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import monkey from 'vite-plugin-monkey';
import { PLATFORMS } from './src/platforms.ts';

/**
 * @match 列表由平台注册表推导，避免与 src/platforms.ts 中的域名各自维护。
 *
 * B 站单列：它是唯一按路径限定的站点，只在视频页与番剧页注入。
 */
const matchRules = [
  '*://www.bilibili.com/video/*',
  '*://www.bilibili.com/bangumi/play/*',
  ...Object.values(PLATFORMS).flatMap(def =>
    def.hosts.flatMap(host => [`*://${host}/*`, `*://*.${host}/*`])
  ),
];

/** 发布产物地址，同时用于 @downloadURL 与 @updateURL。 */
const releaseURL =
  'https://github.com/MakotoArai-CN/video-download-helper/releases/latest/download/video-download-helper.user.js';

/**
 * @icon 内容：构建时把 assets/icon.svg 压成单行并转为 base64 data URI。
 *
 * 内联而非引用外站地址，脚本管理器列表与安装页在离线或图床不可达时仍能显示图标。
 */
const iconDataURI = `data:image/svg+xml;base64,${btoa(
  readFileSync(new URL('./assets/icon.svg', import.meta.url), 'utf8')
    .replace(/>\s+</g, '><')
    .trim()
)}`;

export default defineConfig({
  resolve: {
    extensions: ['.ts', '.js'],
  },
  build: {
    // Userscript 的动态分块会让 SystemJS 创建 script 标签，受 YouTube Trusted Types 限制。
    // 把解签器及 QuickJS 装入同一个脚本，仍在独立 WASM VM 内执行播放器算法。
    rolldownOptions: { output: { codeSplitting: false } },
    minify: 'terser',
    terserOptions: {
      compress: {
        // 删除 console
        drop_console: true,
        // 删除 debugger
        drop_debugger: true,
        // 删除无用的代码
        dead_code: true,
        // 优化 if 语句
        conditionals: true,
        // 优化布尔运算
        booleans: true,
        // 移除未使用的变量
        unused: true,
        // 优化 if return 语句
        if_return: true,
        // 合并连续的声明
        join_vars: true,
        // 按变量的赋值情况改写引用
        reduce_vars: true,
        // 内联函数
        inline: 2,
        // 优化循环
        loops: true,
        // 移除顶层未引用的函数与变量
        toplevel: true,
        // 计算常量表达式
        evaluate: true,
        // 压缩轮数
        passes: 3,
        // 不保留未使用的形参
        keep_fargs: false,
        // 不保留函数名
        keep_fnames: false,
        // 不保留类名
        keep_classnames: false,
      },
      mangle: {
        // 混淆顶层作用域的名字
        toplevel: true,
      },
      format: {
        // 删除所有注释
        comments: false,
        // 按需选择引号
        quote_style: 0,
      },
    },
  },
  plugins: [
    monkey({
      entry: 'src/main.ts',
      userscript: {
        name: '视频下载助手 - 多平台',
        namespace: 'https://github.com/MakotoArai-CN/video-download-helper',
        version: '0.2.10',
        description:
          '支持哔哩哔哩、抖音、快手、小红书、YouTube、TikTok、Instagram、X、Reddit 等平台，使用页面数据与原站接口在本地解析、下载及合并媒体。',
        author: 'Makoto',
        license: 'MIT',
        icon: iconDataURI,
        match: matchRules,
        grant: ['GM_xmlhttpRequest', 'GM_addStyle', 'GM_getValue', 'GM_setValue', 'unsafeWindow'],
        connect: [
          'api.bilibili.com',
          'unpkg.com',
          'cdnjs.cloudflare.com',
          'cdn.jsdelivr.net',
          'youtube.com',
          'googlevideo.com',
          'bilivideo.com',
          'bilivideo.cn',
          'bilivideo.net',
          'akamaized.net',
          'x.com',
          'twitter.com',
          'twimg.com',
          'video.twimg.com',
          '*',
        ],
        'run-at': 'document-start',
        downloadURL: releaseURL,
        updateURL: releaseURL,
      },
      build: {
        fileName: 'video-download-helper.user.js',
        metaFileName: true,
      },
    }),
  ],
});
