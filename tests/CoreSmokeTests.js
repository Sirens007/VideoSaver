'use strict';

const assert = require('assert');
const path = require('path');

const core = require(path.join(__dirname, '..', 'worker', 'downloader.js'));

const requiredExports = [
  'classifyInputUrl',
  'sanitizeFilename',
  'extractAssignedObject',
  'deepFindString',
  'selectHighestVariant',
  'parseMediaPlaylist'
];

for (const name of requiredExports) {
  assert.strictEqual(
    typeof core[name],
    'function',
    `downloader.js 必须导出纯函数 ${name}()`
  );
}

function testUrlClassification() {
  const pageUrl = 'https://www.freeokk.pro/play/53750-3-1.html';
  assert.deepStrictEqual(core.classifyInputUrl(pageUrl), {
    kind: 'page',
    provider: 'freeokk',
    url: pageUrl
  });

  const hlsUrl = 'https://media.example.test/path/master.m3u8?token=test';
  assert.deepStrictEqual(core.classifyInputUrl(hlsUrl), {
    kind: 'hls',
    provider: 'direct',
    url: hlsUrl
  });

  assert.throws(
    () => core.classifyInputUrl('http://media.example.test/video.m3u8'),
    /https/i,
    '首版必须拒绝非 HTTPS 地址'
  );
  assert.throws(
    () => core.classifyInputUrl('https://example.test/watch/123'),
    undefined,
    '首版必须拒绝尚未适配的普通网页'
  );
}

function testFilenameSanitizing() {
  assert.strictEqual(core.sanitizeFilename('a:b/c?'), 'a-b-c-');
  assert.strictEqual(core.sanitizeFilename('  一段标题.  '), '一段标题');
  assert.strictEqual(core.sanitizeFilename('CON'), '_CON');
  assert.strictEqual(core.sanitizeFilename('  ...  '), 'video');
  assert.strictEqual(core.sanitizeFilename('a:::b///c'), 'a-b-c');
}

function testNestedPlayerJson() {
  const source = [
    '<script>',
    'window.ignore_me = {"url":"wrong.m3u8"};',
    'var player_aaaa = {',
    '  "meta": {"title": "示例"},',
    '  "payload": {"sources": [{"url": "https://media.example.test/movie/index.m3u8"}]},',
    '  "security": {"nested": {"encrypt": 0}}',
    '};',
    '</script>'
  ].join('\n');

  const player = core.extractAssignedObject(source, 'player_aaaa');
  assert.strictEqual(
    core.deepFindString(player, 'url'),
    'https://media.example.test/movie/index.m3u8'
  );
  assert.strictEqual(core.deepFindString(player, 'title'), '示例');
  assert.strictEqual(core.deepFindString(player, 'missing'), null);
}

function testHighestMasterVariant() {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    '360p/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720',
    '../720p/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080',
    'https://cdn.example.test/1080p/index.m3u8'
  ].join('\n');

  const selected = core.selectHighestVariant(
    master,
    'https://media.example.test/show/master/index.m3u8'
  );

  assert.ok(selected, '应该识别出主清单中的候选流');
  assert.strictEqual(selected.url, 'https://cdn.example.test/1080p/index.m3u8');
  assert.strictEqual(selected.width, 1920);
  assert.strictEqual(selected.height, 1080);
  assert.strictEqual(selected.bandwidth, 5200000);
}

function testMediaPlaylistAndEncryptionRejection() {
  const validMedia = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXTINF:5.5,',
    'segments/000.ts',
    '#EXTINF:4.5,',
    'https://cdn.example.test/001.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');

  const parsed = core.parseMediaPlaylist(
    validMedia,
    'https://media.example.test/show/media.m3u8'
  );
  assert.strictEqual(parsed.endList, true);
  assert.strictEqual(parsed.duration, 10);
  assert.strictEqual(parsed.segments.length, 2);
  assert.strictEqual(
    parsed.segments[0].url,
    'https://media.example.test/show/segments/000.ts'
  );

  const encryptedMedia = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://media.example.test/key.bin"',
    '#EXTINF:6,',
    '000.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');

  assert.throws(
    () => core.parseMediaPlaylist(
      encryptedMedia,
      'https://media.example.test/show/media.m3u8'
    ),
    undefined,
    '含 EXT-X-KEY 的媒体清单必须被拒绝'
  );

  const finishedEvent = [
    '#EXTM3U',
    '#EXT-X-PLAYLIST-TYPE:EVENT',
    '#EXTINF:6,',
    '000.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');
  assert.strictEqual(
    core.parseMediaPlaylist(finishedEvent, 'https://media.example.test/show/event.m3u8').segments.length,
    1,
    '已经结束的 EVENT 清单应按点播内容处理'
  );
}

function testUnsupportedHlsFeaturesFailEarly() {
  const sessionKeyMaster = [
    '#EXTM3U',
    '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="https://media.example.test/key.bin"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
    'video.m3u8'
  ].join('\n');
  assert.throws(
    () => core.selectHighestVariant(sessionKeyMaster, 'https://media.example.test/master.m3u8'),
    /SESSION-KEY/,
    '主清单中的 SESSION-KEY 必须在下载前被拒绝'
  );

  const externalAudioMaster = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="中文",URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="audio"',
    'video.m3u8'
  ].join('\n');
  assert.throws(
    () => core.selectHighestVariant(externalAudioMaster, 'https://media.example.test/master.m3u8'),
    /独立音轨/,
    '外置音轨必须在下载前被明确拒绝'
  );

  const hevcMaster = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720,CODECS="hvc1.1.6.L93.B0,mp4a.40.2"',
    'video.m3u8'
  ].join('\n');
  assert.throws(
    () => core.selectHighestVariant(hevcMaster, 'https://media.example.test/master.m3u8'),
    /H\.264/,
    '明确标注的非 H.264 变体必须尽早拒绝'
  );

  const variableMaster = [
    '#EXTM3U',
    '#EXT-X-DEFINE:NAME="path",VALUE="video"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720',
    '{$path}.m3u8'
  ].join('\n');
  assert.throws(
    () => core.selectHighestVariant(variableMaster, 'https://media.example.test/master.m3u8'),
    /DEFINE/,
    '主清单变量 URI 必须在请求前被拒绝'
  );

  const gapMedia = [
    '#EXTM3U',
    '#EXTINF:6,',
    '#EXT-X-GAP',
    'missing.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');
  assert.throws(
    () => core.parseMediaPlaylist(gapMedia, 'https://media.example.test/media.m3u8'),
    /GAP/,
    '缺口分片必须明确拒绝，不能当普通分片下载'
  );
}

const tests = [
  ['URL 分类', testUrlClassification],
  ['文件名清理', testFilenameSanitizing],
  ['嵌套 player JSON', testNestedPlayerJson],
  ['主清单最高画质', testHighestMasterVariant],
  ['媒体清单与 KEY 拒绝', testMediaPlaylistAndEncryptionRejection],
  ['不支持 HLS 特性的提前拒绝', testUnsupportedHlsFeaturesFailEarly]
];

for (const [name, run] of tests) {
  run();
  console.log(`通过：${name}`);
}

console.log(`核心冒烟测试全部通过（${tests.length} 组）。`);
