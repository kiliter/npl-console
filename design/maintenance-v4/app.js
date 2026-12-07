/* ==========================================================================
   无纸化维护中心 · NPL Workbench v4.0 高保真 1:1 全功能交互原型
   完整覆盖 v1.8.0+ 所有真实模块与弹窗交互，零占位文案、精密 SVG 图标。
   ========================================================================== */

const ICONS = {
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  table: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></svg>`,
  logs: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  batch: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2"/><path d="M12 12v9M8.5 15.5 12 12l3.5 3.5"/></svg>`,
  terminal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>`,
  globe: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`,
  doc: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  pdf: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 15h2a1 1 0 0 0 0-2H8v4"/></svg>`,
  code: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
  sign: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17c3-4 5-9 7-9s1 6 3 6 3-4 5-4 2 3 3 3"/><line x1="3" y1="20" x2="21" y2="20"/></svg>`,
  image: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  key: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6M15.5 7.5 18 10"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  chevronDown: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  undo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>`,
};

const ENVS = [
  { id: 'prod', name: '生产环境 · 江苏主中心', baseUrl: 'http://10.32.18.10/js/nplmgr', webBaseUrl: 'http://10.32.18.11/npl-web', badge: '写操作警示', level: 'danger' },
  { id: 'gray', name: '灰度环境 · 江苏灰度', baseUrl: 'http://10.32.18.25/js/nplmgr', webBaseUrl: 'http://10.32.18.26/npl-web', badge: '灰度验证', level: 'warn' },
  { id: 'test', name: '测试环境 · 联调集群', baseUrl: 'http://10.32.99.8/js/nplmgr', webBaseUrl: 'http://10.32.99.9/npl-web', badge: '测试安全', level: 'ok' },
];

const WORKS = [
  {
    caseNo: '993581123835666432',
    sysAccept: '20261204009812736',
    phoneNo: '13813809527',
    custName: '张 * 林',
    regionCode: '14',
    regionName: '南京',
    opMonth: '202612',
    opTime: '2026-12-04 14:22:09',
    bizName: '千兆宽带融合新装（甩单签字）',
    channelId: 'BSAC_HALL_14',
    loginNo: 'nj_op0921',
    ext8: '0',
    ext7: 'ARCH_202612_01',
    status: '已归档',
    statusLevel: 'ok',
    pics: [
      { picSeq: '202612049981201', picTypeName: '客户手写签字', picPath: '/besdate/ngpdf/image/14/202612049981201.jpg', ext7: 'SIGN_01' },
      { picSeq: '202612049981202', picTypeName: '身份证正面', picPath: 'receipt14&202612049981202_front.jpg', ext7: 'CERT_F' },
      { picSeq: '202612049981203', picTypeName: '经办人现场照', picPath: '/besdate/ngpdf/image/14/202612049981203.jpg', ext7: 'SCENE_01' },
    ],
  },
  {
    caseNo: '993581123835611028',
    sysAccept: '20261204009812736',
    phoneNo: '13813809527',
    custName: '张 * 林',
    regionCode: '14',
    regionName: '南京',
    opMonth: '202612',
    opTime: '2026-12-03 11:05:44',
    bizName: '千兆宽带融合新装（历史原单）',
    channelId: 'BSAC_HALL_14',
    loginNo: 'nj_op0921',
    ext8: '0',
    ext7: 'ARCH_202612_01',
    status: '缺签字图',
    statusLevel: 'warn',
    pics: [
      { picSeq: '202612037712001', picTypeName: '客户手写签字', picPath: '/besdate/ngpdf/image/14/202612037712001.jpg', ext7: 'SIGN_01' },
    ],
  },
  {
    caseNo: '993581123835509814',
    sysAccept: '20261129004519822',
    phoneNo: '13951720419',
    custName: '陈 * 宇',
    regionCode: '11',
    regionName: '苏州',
    opMonth: '202611',
    opTime: '2026-11-29 17:48:12',
    bizName: '5G 畅享套餐变更协议',
    channelId: 'APP_SELF_11',
    loginNo: 'sz_web018',
    ext8: '2',
    ext7: 'ARCH_202611_09',
    status: '已归档',
    statusLevel: 'ok',
    pics: [
      { picSeq: '202611298831004', picTypeName: '电子签名影像', picPath: '/besdate/ngpdf/image/11/202611298831004.jpg', ext7: 'SIGN_02' },
    ],
  },
];

const MESSAGES = [
  {
    id: 'orig',
    name: '原始报文',
    file: '993581123835666432_CMDJS00301.txt',
    tag: 'JSON',
    raw: {
      caseNo: '993581123835666432',
      cmdCode: 'CMDJS00301',
      regionCode: '14',
      sysAccept: '20261204009812736',
      reqData: {
        crmId: 'CRM2026120401',
        custName: '张*林',
        phoneNo: '13813809527',
        offerList: [{ offerId: 'OF_1000M_FTTR', offerName: '千兆全光组网融合包', fee: '199元/月' }],
        woSignList: [{ picSeq: '202612049981201', custType: '3', signType: '1', picMD5: '9f86d081884c7d659a2feaa0c55ad015' }],
      },
    },
  },
  {
    id: 'opr',
    name: '受理内容',
    file: '993581123835666432_CMDJS00301_oprInfo.txt',
    tag: 'XML→JSON',
    raw: {
      oprInfo: {
        channelId: 'BSAC_HALL_14',
        loginNo: 'nj_op0921',
        acceptTime: '2026-12-04 14:22:09',
        remarks: '甩单模式采集电子签字，签字图回传 OBS receipt14',
      },
    },
  },
  {
    id: 'h5',
    name: 'H5 报文',
    file: '993581123835666432_CMDJS00301_h5.txt',
    tag: 'H5',
    raw: {
      templateId: 'TPL_JS_BROADBAND_V3',
      pageCount: 2,
      signAnchors: [{ page: 1, x: 0.14, y: 0.72, role: 'CUSTOMER' }, { page: 2, x: 0.62, y: 0.81, role: 'SEAL' }],
    },
  },
  {
    id: 'full',
    name: '全量报文',
    file: '993581123835666432_全量报文.json',
    tag: 'downloadBiz',
    raw: {
      result: 0,
      desc: 'success',
      data: {
        caseNo: '993581123835666432',
        source: '/agapi/biz/downloadBiz (已递归解包 2 层信封)',
        archiveBucket: 'receipt14',
        pdfObject: '993581123835666432.pdf',
      },
    },
  },
];

const TABLE_DATA = {
  woinfo: {
    label: 'WO_INFO 工单表',
    endpoint: '/api/wo/queryList',
    cols: ['caseNo', 'sysAccept', 'phoneNo', 'regionCode', 'ext8', 'opTime'],
    rows: WORKS.map((w) => ({
      caseNo: w.caseNo, sysAccept: w.sysAccept, phoneNo: w.phoneNo, regionCode: w.regionCode, ext8: w.ext8, opTime: w.opTime,
    })),
  },
  wopicinfo: {
    label: 'WO_PIC_INFO 图片表',
    endpoint: '/api/wopic/queryList',
    cols: ['picSeq', 'caseNo', 'picTypeName', 'picPath', 'ext7'],
    rows: WORKS[0].pics.map((p) => ({ ...p, caseNo: WORKS[0].caseNo })),
  },
  wosigninfo: {
    label: 'WO_SIGN_INFO 签字表',
    endpoint: '/api/wosign/queryList',
    cols: ['caseNo', 'signTypeName', 'signPath', 'custType', 'opTime'],
    rows: [
      { caseNo: '993581123835666432', signTypeName: '客户主签字', signPath: '/besdate/ngpdf/image/14/202612049981201.jpg', custType: '3', opTime: '2026-12-04 14:22:09' },
      { caseNo: '993581123835509814', signTypeName: '电子手写签字', signPath: '/besdate/ngpdf/image/11/202611298831004.jpg', custType: '1', opTime: '2026-11-29 17:48:12' },
    ],
  },
  wobizinfo: {
    label: 'WO_BIZ_INFO 报文表',
    endpoint: '/api/wobiz/queryList',
    cols: ['caseNo', 'cmdCode', 'sysAccept', 'opMonth'],
    rows: [
      { caseNo: '993581123835666432', cmdCode: 'CMDJS00301', sysAccept: '20261204009812736', opMonth: '202612' },
      { caseNo: '993581123835509814', cmdCode: 'CMDJS00108', sysAccept: '20261129004519822', opMonth: '202611' },
    ],
  },
  interResult: {
    label: 'SYS_INTER_RESULT 接口结果表',
    endpoint: '/api/inter/result/queryList',
    cols: ['caseNo', 'interUrl', 'retCode', 'reqData', 'opTime'],
    rows: [
      {
        caseNo: '993581123835666432',
        interUrl: '/cmdjs00301/agapi/pic/save',
        retCode: '0',
        reqDataCipher: 'SM4_ENC::7A91F0C3E4B822D019A44F1E8B32C091D48F221A...',
        reqDataPlain: '{"crmId":"CRM2026120401","picSeq":"202612049981201","region":"14","woSignList":[{"custType":"3","signType":"1"}]}',
        opTime: '2026-12-04 14:22:11',
      },
      {
        caseNo: '993581123835611028',
        interUrl: '/agapi/biz/createPdf',
        retCode: '2001',
        reqDataCipher: 'SM4_ENC::1E5C09B822F740A6C83D1190F3E8A421B70D19E2...',
        reqDataPlain: '{"caseNo":"993581123835611028","error":"缺失客户手写签字图片"}',
        opTime: '2026-12-03 11:05:49',
      },
    ],
  },
};

const POD_LOGS = [
  { center: 'A', app: 'server', pod: 'npl-service-dc1-6f9c8b7d4-x9k2p', file: 'npl-service-2026-12-04.log', size: '48.6 MB', updated: '16:36:12' },
  { center: 'A', app: 'server', pod: 'npl-service-dc1-6f9c8b7d4-m4r8t', file: 'npl-service-error-2026-12-04.log', size: '3.2 MB', updated: '16:35:04' },
  { center: 'B', app: 'server', pod: 'npl-service-dc2-5b8d7c6a1-q7w3v', file: 'npl-service-2026-12-04.log', size: '51.4 MB', updated: '16:36:18' },
  { center: 'A', app: 'web', pod: 'npl-web-dc1-7d4f5a9c2-k2l9n', file: 'npl-web-access-2026-12-04.log', size: '18.9 MB', updated: '16:35:50' },
  { center: 'B', app: 'web', pod: 'npl-web-dc2-7d4f5a9c2-z8p1c', file: 'npl-web-access-2026-12-04.log', size: '19.3 MB', updated: '16:36:01' },
];

const state = {
  theme: 'crystal-aurora',
  viewport: 'desktop',
  envId: 'prod',
  envMenuOpen: false,
  railCollapsed: false,
  nav: 'work',           // work | tables | logs | editor | batch | reupload
  workSec: 'details',    // details | pdf | message | sign | picture
  selectedCaseNo: WORKS[0].caseNo,
  pickedCases: [],
  detailFilter: '',
  pdfPage: 1,
  pdfZoom: 100,
  pdfSelectedObj: 'sign', // null | 'sign' | 'cert'
  activeMsgId: 'orig',
  msgSearch: '',
  // 单据修复状态
  repairInserted: true,
  repairDirty: true,
  // 批量修复状态
  batchOrders: [
    { order: '20261204009812736', status: 'repaired', label: '已修补', oldCase: '993581123835611028', newCase: '993581123835666432', items: [{ id: 's1', name: '第 1 页 · 客户手写签字', checked: true, fixable: true }, { id: 'c1', name: '第 2 页 · 经办人证件照', checked: true, fixable: true }] },
    { order: '20261129004519822', status: 'ok', label: '无需修补', oldCase: '—', newCase: '993581123835509814', items: [] },
    { order: '20261128003190011', status: 'unresolved', label: '无法补齐', oldCase: '993581123835401209', newCase: '993581123835499102', items: [{ id: 's2', name: '地市协议页 · 历史单据亦缺签字', checked: false, fixable: false }] },
  ],
  batchSelected: '20261204009812736',
  // 补传流水
  reuploadRecords: [
    { time: '16:12:08', crmId: 'CRM2026120401', picSeq: '202612049981201', region: '14', source: 'OBS · receipt14/202612049981201.jpg', md5: '9f86d081884c7d659a2feaa0c55ad015', ok: true, msg: '补传成功（返回码 0）· 142ms' },
  ],
  // 五表查
  activeTable: 'interResult',
  sm4Decrypted: false,
  selectedTableRow: 0,
  // 双中心日志
  logApp: 'server',
  logCenter: 'ALL',
  logKeyword: '',
  // 底部接口监视器
  inspectorOpen: false,
  activeLogIdx: 0,
  cacheHits: 6,
  apiLogs: [
    { time: '16:12:08', method: 'POST', label: '甩单签字图片补传', path: '/cmdjs00301/agapi/pic/save', status: 200, ms: 142, req: { crmId: 'CRM2026120401', picSeq: '202612049981201', region: '14', woSignList: [{ picMD5: '9f86d081884c7d659a2feaa0c55ad015', custType: '3', picContent: '<base64 省略，共 54820 字符>', signType: '1' }] }, res: { result: 0, desc: '保存成功' } },
    { time: '16:11:51', method: 'POST', label: 'OBS 文件读取', path: '/test/un_look', status: 200, ms: 78, req: 'bucketName=receipt14&objectName=202612049981201.jpg&ext8=0', res: '二进制图片 · 41.2 KB · image/jpeg' },
    { time: '16:08:15', method: 'POST', label: '工单信息查询', path: '/api/wo/queryList', status: 200, ms: 62, req: { caseNo: '993581123835666432' }, res: [{ caseNo: '993581123835666432', regionCode: '14', ext8: '0' }] },
  ],
};

function currentEnv() { return ENVS.find((e) => e.id === state.envId) || ENVS[0]; }
function currentWork() { return WORKS.find((w) => w.caseNo === state.selectedCaseNo) || WORKS[0]; }

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function syntaxJson(obj) {
  const raw = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
  const safe = escHtml(raw);
  return safe.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, (m) => {
    let cls = 'jn';
    if (/^"/.test(m)) cls = /:$/.test(m) ? 'jk' : 'js';
    else if (/true|false|null/.test(m)) cls = 'jb';
    return `<span class="${cls}">${m}</span>`;
  });
}

function highlight(text, q) {
  const safe = escHtml(text);
  if (!q) return safe;
  const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return safe.replace(re, '<mark class="hl">$1</mark>');
}

let toastTimer;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

function copyText(text, label = '内容') {
  navigator.clipboard?.writeText(String(text)).catch(() => {});
  showToast(`已复制${label}：${String(text).slice(0, 36)}`);
}

function pushApiLog(label, path, status, ms, req, res) {
  const d = new Date();
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  state.apiLogs.unshift({ time, method: 'POST', label, path, status, ms, req, res });
  state.activeLogIdx = 0;
}

/* ==================== 渲染主应用 ==================== */
function renderApp() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.body.setAttribute('data-env', state.envId);
  const env = currentEnv();
  const navMeta = {
    work: ['工单核查', '只读查询 · 单据影像与报文审计'],
    tables: ['五表数据查', 'WO_INFO / BIZ / SIGN / PIC / INTER_RESULT · SM4 解密'],
    logs: ['双中心服务日志', 'npl-service / npl-web · 1.5MB 分片下载'],
    editor: ['单据图片修复', '新老单据双栏比对 · 实时流光连线'],
    batch: ['批量修复工作台', '订单号批量诊断 · 多级安全覆盖上传'],
    reupload: ['业务补传中心', '两步 JSON 审验推送 · 实时响应审计'],
  }[state.nav];

  document.getElementById('app').innerHTML = `
    <div class="env-rail-line" title="当前环境：${env.name}"></div>
    <div class="app-frame">
      ${renderRail()}
      <div class="content-col">
        ${renderTopbar(navMeta, env)}
        <main class="workspace">${renderWorkspace()}</main>
        ${renderInspector()}
        ${renderMobileNav()}
      </div>
    </div>
  `;

  if (state.nav === 'editor') {
    requestAnimationFrame(drawFlowLines);
  }
  syncDualIframe();
}

function renderRail() {
  const item = (id, icon, label, pill = '') => `
    <button class="nav-btn ${state.nav === id ? 'active' : ''}" onclick="setNav('${id}')">
      ${ICONS[icon]}<span class="nav-txt">${label}</span>${pill}
    </button>
  `;
  return `
    <aside class="rail ${state.railCollapsed ? 'collapsed' : ''}">
      <div class="rail-brand">
        <img class="brand-logo" src="app-icon.png" alt="NPL" />
        <div class="brand-meta">
          <div class="brand-name">无纸化维护中心</div>
          <div class="brand-ver">NPL CONSOLE · v1.8.0</div>
        </div>
      </div>
      <div class="rail-body">
        <div>
          <div class="nav-section-title">核查诊断</div>
          <div class="nav-group">
            ${item('work', 'search', '工单核查')}
            ${item('tables', 'table', '五表数据查')}
            ${item('logs', 'logs', '双中心日志')}
          </div>
        </div>
        <div>
          <div class="nav-section-title">修复与补传</div>
          <div class="nav-group">
            ${item('editor', 'edit', '单据修复', state.repairDirty ? '<span class="nav-pill dirty" title="未保存修改"></span>' : '')}
            ${item('batch', 'batch', '批量修复', `<span class="nav-pill">${state.batchOrders.length}</span>`)}
            ${item('reupload', 'upload', '业务补传', '<span class="nav-pill hot">NEW</span>')}
          </div>
        </div>
      </div>
      <div class="rail-foot">
        <button class="nav-btn" onclick="toggleInspector()">
          ${ICONS.terminal}<span class="nav-txt">接口监视器</span>
          <span class="nav-pill">${state.apiLogs.length}</span>
        </button>
        <button class="nav-btn" onclick="openPortalToast()">
          ${ICONS.globe}<span class="nav-txt">内/外网门户</span>
        </button>
        <button class="nav-btn" onclick="openSettingsModal()">
          ${ICONS.settings}<span class="nav-txt">连接与密钥</span>
        </button>
      </div>
    </aside>
  `;
}

function renderTopbar(navMeta, env) {
  return `
    <header class="topbar">
      <button class="icon-btn" title="折叠/展开导航轨" onclick="toggleRail()">${ICONS.menu}</button>
      <div class="crumb-box">
        <span class="crumb-title">${navMeta[0]}</span>
        <span class="crumb-sub">${navMeta[1]}</span>
      </div>

      <div class="cmd-box" onclick="openCmdPalette()" title="快捷键 ⌘K / Ctrl+K">
        ${ICONS.search}
        <span class="cmd-hint">搜索单据号、直达五表查或发起补传…</span>
        <span class="kbd">⌘K</span>
      </div>

      <div class="top-actions">
        <div class="stat-chip" onclick="clearCache()" title="点击清空会话缓存">
          ${ICONS.refresh}<span>缓存命中 ${state.cacheHits}</span>
        </div>
        <div class="stat-chip" onclick="openSettingsModal()" title="已安全加载 JKS 签名证书">
          <span class="pulse-dot ok"></span><span>JWT 就绪</span>
        </div>
        <div class="env-dropdown">
          <button class="env-btn" onclick="toggleEnvMenu(event)">
            <span class="pulse-dot env"></span>
            <span>${env.name.split(' · ')[0]}</span>
            ${ICONS.chevronDown}
          </button>
          <div class="env-pop ${state.envMenuOpen ? 'open' : ''}">
            ${ENVS.map((e) => `
              <div class="env-item ${e.id === state.envId ? 'active' : ''}" onclick="switchEnv('${e.id}')">
                <div>
                  <div class="env-item-name">${e.name}</div>
                  <div class="env-item-url">${e.baseUrl}</div>
                </div>
                <span class="badge ${e.level}">${e.badge}</span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    </header>
  `;
}

function renderMobileNav() {
  const btn = (id, icon, label) => `
    <button class="m-nav-btn ${state.nav === id ? 'active' : ''}" onclick="setNav('${id}')">
      ${ICONS[icon]}<span>${label}</span>
    </button>
  `;
  return `
    <nav class="mobile-nav">
      ${btn('work', 'search', '核查')}
      ${btn('editor', 'edit', '修复')}
      ${btn('reupload', 'upload', '补传')}
      ${btn('tables', 'table', '数据表')}
    </nav>
  `;
}

function renderWorkspace() {
  if (state.nav === 'work') return renderWorkView();
  if (state.nav === 'editor') return renderEditorView();
  if (state.nav === 'batch') return renderBatchView();
  if (state.nav === 'reupload') return renderReuploadView();
  if (state.nav === 'tables') return renderTablesView();
  return renderLogsView();
}

/* ==================== 1. 工单核查（含 5 子视图） ==================== */
function renderWorkView() {
  const work = currentWork();
  const secs = [
    ['details', 'doc', '单据信息'],
    ['pdf', 'pdf', '单据 PDF'],
    ['message', 'code', '报文信息 (4)'],
    ['sign', 'sign', '签字信息 (1)'],
    ['picture', 'image', `图片信息 (${work.pics.length})`],
  ];

  return `
    <div class="work-split">
      <div class="work-sidebar">
        <div class="side-search">
          <div class="side-row">
            <input class="input mono" id="quickCaseInput" value="${work.caseNo}" placeholder="单据号 / 手机号 / 受理流水" />
            <button class="btn btn-primary" onclick="runQuickSearch()">查询</button>
          </div>
          <div class="pill-row">
            <span class="mini-pill active">单据号</span>
            <span class="mini-pill">手机号</span>
            <span class="mini-pill">受理流水</span>
            <span class="mini-pill" style="margin-left:auto" onclick="openAdvancedSearchModal()">高级筛选 ▾</span>
          </div>
        </div>
        <div class="work-list">
          ${WORKS.map((w) => {
            const checked = state.pickedCases.includes(w.caseNo);
            return `
              <div class="w-card ${w.caseNo === work.caseNo ? 'active' : ''}" onclick="selectWork('${w.caseNo}')">
                <div class="w-card-hd">
                  <input type="checkbox" class="w-check" ${checked ? 'checked' : ''} onclick="event.stopPropagation(); togglePickCase('${w.caseNo}')" title="勾选两份工单送入双单据修复" />
                  <span class="w-case">${w.caseNo}</span>
                </div>
                <div class="w-meta"><span>地市 ${w.regionCode} · ${w.regionName}</span><span class="mono">${w.opTime.slice(5, 16)}</span></div>
                <div class="w-tags">
                  <span class="badge ${w.statusLevel}">${w.status}</span>
                  <span class="badge mono">ext8=${w.ext8}</span>
                  <span class="badge">${w.bizName.slice(0, 8)}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        ${state.pickedCases.length === 2 ? `
          <div class="pair-dock">
            <span style="font-size:11.5px; font-weight:700">已双选新老单据</span>
            <button class="btn btn-primary btn-sm" onclick="sendPickedToEditor()">送入双单据修复 →</button>
          </div>
        ` : ''}
      </div>

      <div class="work-main">
        <div class="sec-tabs">
          ${secs.map(([id, ico, label]) => `
            <button class="sec-tab ${state.workSec === id ? 'active' : ''}" onclick="setWorkSec('${id}')">
              ${ICONS[ico]}<span>${label}</span>
            </button>
          `).join('')}
          <div class="sec-right">
            <button class="btn btn-sm" onclick="setNav('reupload'); openSignReuploadModal('${work.regionCode}', '${work.pics[0]?.picSeq || ''}')">甩单补传</button>
            <button class="btn btn-soft btn-sm" onclick="openUploadRepairModal()">上传修复件</button>
          </div>
        </div>
        ${renderWorkSubBody(work)}
      </div>
    </div>
  `;
}

function renderWorkSubBody(w) {
  if (state.workSec === 'details') {
    const q = state.detailFilter.trim();
    const kv = (k, v, mono = false) => `
      <div class="kv-k">${k}</div>
      <div class="kv-v ${mono ? 'mono' : ''}" onclick="copyText('${escHtml(v)}', '${k}')">${highlight(v, q)}</div>
    `;
    return `
      <div class="sec-body">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:14px; flex-wrap:wrap">
          <div style="display:flex; align-items:center; gap:8px">
            <span class="mono" style="font-size:15px; font-weight:800">${w.caseNo}</span>
            <span class="badge ${w.statusLevel}">${w.status}</span>
            <span class="badge accent">${w.regionName} (${w.regionCode})</span>
          </div>
          <input class="input" id="detailFilterInput" style="max-width:240px" value="${escHtml(state.detailFilter)}" placeholder="筛选当前工单字段并高亮…" oninput="state.detailFilter=this.value; renderAppPreserveFocus('detailFilterInput', this.selectionStart)" />
        </div>
        <div class="detail-grid">
          <div class="glass-card">
            <div class="card-hd"><span class="card-title">${ICONS.doc}核心单据标识</span><span class="badge">点击字段即复制</span></div>
            <div class="kv-table">
              ${kv('单据号', w.caseNo, true)}
              ${kv('受理流水', w.sysAccept, true)}
              ${kv('手机号码', w.phoneNo, true)}
              ${kv('客户姓名', w.custName)}
              ${kv('业务月份', w.opMonth, true)}
              ${kv('受理时间', w.opTime, true)}
            </div>
          </div>
          <div class="glass-card">
            <div class="card-hd"><span class="card-title">${ICONS.shield}业务与渠道上下文</span></div>
            <div class="kv-table">
              ${kv('业务名称', w.bizName)}
              ${kv('地市编码', `${w.regionCode}（${w.regionName}）`, true)}
              ${kv('受理渠道', w.channelId, true)}
              ${kv('受理员工号', w.loginNo, true)}
              ${kv('关联图片数', `${w.pics.length} 张`)}
            </div>
          </div>
          <div class="glass-card">
            <div class="card-hd"><span class="card-title">${ICONS.upload}OBS 归档存储定位</span></div>
            <div class="kv-table">
              ${kv('默认桶名', `receipt${w.regionCode}`, true)}
              ${kv('PDF 对象名', `${w.caseNo}.pdf`, true)}
              ${kv('加密标识 ext8', w.ext8, true)}
              ${kv('归档索引 ext7', w.ext7, true)}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (state.workSec === 'pdf') {
    const sel = state.pdfSelectedObj;
    return `
      <div class="pdf-layout">
        <div class="pdf-bar">
          <div style="display:flex; align-items:center; gap:8px">
            <span class="badge accent mono">receipt${w.regionCode} / ${w.caseNo}.pdf</span>
            <button class="btn btn-sm" onclick="state.pdfPage=state.pdfPage===1?2:1; renderApp()">第 ${state.pdfPage} / 2 页 ▾</button>
            <button class="btn btn-sm" onclick="state.pdfZoom=Math.max(70,state.pdfZoom-10); renderApp()">－</button>
            <span class="mono" style="font-size:11.5px; color:var(--muted)">${state.pdfZoom}%</span>
            <button class="btn btn-sm" onclick="state.pdfZoom=Math.min(130,state.pdfZoom+10); renderApp()">＋</button>
          </div>
          <div style="display:flex; align-items:center; gap:7px">
            <span style="font-size:11.5px; color:var(--muted)">${sel ? `已选中第 ${state.pdfPage} 页${sel === 'sign' ? '签字' : '证件'}图片` : '点击纸面图片对象可选中'}</span>
            <button class="btn btn-primary btn-sm" ${sel ? '' : 'disabled'} onclick="openPdfImageObsModal()">${ICONS.upload}上传选中图片到 OBS</button>
            <button class="btn btn-sm" onclick="showToast('已导出 ${w.caseNo}.pdf 到本地')">${ICONS.download}下载 PDF</button>
          </div>
        </div>
        <div class="pdf-well">
          <div class="a4-paper" style="transform:scale(${state.pdfZoom / 100})">
            <div class="a4-header">
              <div>
                <div class="a4-title">中国移动江苏公司无纸化业务受理单</div>
                <div style="font-size:11px; color:#64748b; margin-top:2px">第 ${state.pdfPage} 页 · ${state.pdfPage === 1 ? '业务受理主单' : '地市入网服务协议页'}</div>
              </div>
              <div class="a4-code">CASE_NO: ${w.caseNo}<br/>BUCKET: receipt${w.regionCode} · EXT8=${w.ext8}</div>
            </div>
            <table class="a4-tbl">
              <tr><td class="k">客户姓名</td><td>${w.custName}</td><td class="k">手机号码</td><td class="mono">${w.phoneNo}</td></tr>
              <tr><td class="k">受理流水</td><td class="mono">${w.sysAccept}</td><td class="k">地市/渠道</td><td>${w.regionName} (${w.regionCode}) · ${w.channelId}</td></tr>
              <tr><td class="k">办理业务</td><td colspan="3">${w.bizName}</td></tr>
            </table>
            <div class="a4-clause">
              本人已完整阅读并确认本业务受理单与入网协议全部条款，同意采用电子手写签名归档留存。点击下方图片框可选中 PDF 内嵌图片对象并直接执行「PDF 图片补传 OBS」。
            </div>
            <div class="a4-objects">
              <div class="pdf-img-obj ${sel === 'sign' ? 'selected' : ''}" onclick="state.pdfSelectedObj=state.pdfSelectedObj==='sign'?null:'sign'; renderApp()">
                <span class="pdf-obj-tag">已选图片 · 420×180</span>
                <span style="font-size:11px; color:#64748b">客户手写签字影像（点击选中）</span>
                <svg viewBox="0 0 220 60" style="width:180px; height:48px">
                  <path d="M12 42 C28 12, 42 52, 58 24 C70 6, 82 48, 102 28 C118 14, 134 44, 152 22 C166 10, 180 38, 204 26" fill="none" stroke="#0f172a" stroke-width="2.6" stroke-linecap="round"/>
                </svg>
              </div>
              <div class="pdf-img-obj ${sel === 'cert' ? 'selected' : ''}" onclick="state.pdfSelectedObj=state.pdfSelectedObj==='cert'?null:'cert'; renderApp()">
                <span class="pdf-obj-tag">已选图片 · 640×400</span>
                <span style="font-size:11px; color:#64748b">证件核验留存图 & 业务专用章</span>
                <div style="font-size:11px; color:#475569; font-family:var(--font-mono)">ID_CARD_VERIFIED · OK</div>
                <div class="seal-ring">江苏移动<br/>电子业务章</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (state.workSec === 'message') {
    const cur = MESSAGES.find((m) => m.id === state.activeMsgId) || MESSAGES[0];
    return `
      <div class="msg-split">
        <div class="msg-list">
          ${MESSAGES.map((m) => `
            <div class="msg-item ${m.id === cur.id ? 'active' : ''}" onclick="state.activeMsgId='${m.id}'; renderApp()">
              <div style="display:flex; justify-content:space-between; align-items:center">
                <span style="font-weight:700; font-size:12.5px">${m.name}</span>
                <span class="badge accent">${m.tag}</span>
              </div>
              <div class="mono" style="font-size:10.5px; color:var(--muted); margin-top:4px; word-break:break-all">${m.file}</div>
            </div>
          `).join('')}
        </div>
        <div class="msg-viewer">
          <div class="pdf-bar">
            <span class="mono" style="font-size:12px; font-weight:700">${cur.file}</span>
            <div style="display:flex; gap:7px; align-items:center">
              <input class="input" id="msgSearchInput" style="width:190px; height:28px" value="${escHtml(state.msgSearch)}" placeholder="报文关键词搜索…" oninput="state.msgSearch=this.value; renderAppPreserveFocus('msgSearchInput', this.selectionStart)" />
              <button class="btn btn-sm" onclick="copyText(JSON.stringify(MESSAGES.find(x=>x.id==='${cur.id}').raw, null, 2), '报文 JSON')">${ICONS.copy}复制</button>
              <button class="btn btn-soft btn-sm" onclick="showToast('已保存 ${cur.file}')">${ICONS.download}保存</button>
            </div>
          </div>
          <pre class="msg-code">${state.msgSearch ? highlight(JSON.stringify(cur.raw, null, 2), state.msgSearch) : syntaxJson(cur.raw)}</pre>
        </div>
      </div>
    `;
  }

  // sign / picture 画廊
  const isSign = state.workSec === 'sign';
  const items = isSign ? [w.pics[0]] : w.pics;
  return `
    <div class="sec-body">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px">
        <span style="font-weight:700">${isSign ? '签字影像画廊' : '工单关联图片画廊'} · 共 ${items.length} 份</span>
        <button class="btn btn-sm" onclick="pushApiLog('OBS 文件读取', '/test/un_look', 200, 66, 'bucketName=receipt${w.regionCode}', '刷新全部画廊图片完成'); showToast('已强制刷新画廊图片'); renderApp()">${ICONS.refresh}全部刷新</button>
      </div>
      <div class="gallery-grid">
        ${items.map((p) => `
          <div class="gal-card">
            <div class="gal-stage">
              <svg viewBox="0 0 220 70" style="width:180px; height:60px">
                <path d="M16 48 C34 10, 48 56, 68 24 C84 8, 96 52, 118 28 C138 14, 154 44, 174 20 C186 10, 196 36, 208 26" fill="none" stroke="#0f172a" stroke-width="2.6" stroke-linecap="round"/>
              </svg>
              <span class="badge ok" style="position:absolute; top:8px; right:8px">JPG · 41 KB</span>
            </div>
            <div class="gal-meta">
              <div style="font-weight:700; font-size:12.5px">${p.picTypeName}</div>
              <div class="mono" style="font-size:11px; color:var(--muted)">picSeq: ${p.picSeq}</div>
              <div class="mono" style="font-size:10.5px; color:var(--faint); word-break:break-all">${p.picPath}</div>
              <div style="display:flex; gap:6px; margin-top:6px">
                <button class="btn btn-sm" style="flex:1" onclick="showToast('已下载 ${p.picSeq}.jpg')">${ICONS.download}下载</button>
                <button class="btn btn-soft btn-sm" style="flex:1" onclick="setNav('reupload'); openSignReuploadModal('${w.regionCode}', '${p.picSeq}')">用于补传</button>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

/* ==================== 2. 单据修复（流光贝塞尔连线） ==================== */
function renderEditorView() {
  return `
    <div class="repair-wrap">
      <div class="repair-toolbar">
        <span class="badge accent">双单据比对模式</span>
        <span class="mono" style="font-size:11.5px; color:var(--muted)">老单 993581123835611028 → 新单 993581123835666432</span>
        <div style="margin-left:auto; display:flex; gap:7px; align-items:center">
          <button class="btn btn-sm" onclick="state.repairInserted=!state.repairInserted; state.repairDirty=true; showToast(state.repairInserted?'已自动补齐签字页并重绘连线':'已撤销签字补入'); renderApp()">${ICONS.undo}${state.repairInserted ? '撤销补入' : '一键签字页自动补齐'}</button>
          <button class="btn btn-sm" onclick="state.repairDirty=false; showToast('已导出修复后的本地 PDF 副本'); renderApp()">${ICONS.download}保存本地副本</button>
          <button class="btn btn-danger btn-sm" onclick="openUploadRepairModal()">${ICONS.upload}覆盖上传生产 OBS</button>
        </div>
      </div>

      <div class="repair-stage" id="repairStage">
        <svg class="flow-svg" id="flowSvg"></svg>

        <div class="repair-col">
          <div class="repair-col-hd">
            <span style="font-weight:700; font-size:12px">来源老单据 <span class="mono" style="color:var(--muted)">...611028</span></span>
            <span class="badge ok">识别：主单签字页</span>
          </div>
          <div class="repair-col-body">
            <div class="mini-paper">
              <div style="font-weight:700; font-size:13px; border-bottom:1.5px solid #0f172a; padding-bottom:6px">历史业务受理单 · 第 1 页</div>
              <div style="font-size:11px; color:#64748b; margin-top:8px">点击下方已识别签字提取到中间共享素材区</div>
              <div class="mini-slot linked" id="srcSlot" onclick="showToast('已提取高清透明通道 PNG 至共享区')">
                <div>
                  <div style="font-size:10.5px; color:#2563eb; font-weight:700">来源签字对象 #1</div>
                  <svg viewBox="0 0 180 46" style="width:140px; height:36px"><path d="M10 32 C26 8, 40 40, 58 18 C74 4, 88 38, 110 20 C128 8, 146 32, 168 18" fill="none" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round"/></svg>
                </div>
                <span class="badge accent">已提取</span>
              </div>
            </div>
          </div>
        </div>

        <div class="repair-shared">
          <div style="font-size:12px; font-weight:800; display:flex; justify-content:space-between">
            <span>共享素材区</span><span class="badge accent">1 项</span>
          </div>
          <div class="shared-asset" id="midSlot" onclick="state.repairInserted=true; state.repairDirty=true; showToast('已将签字素材注入目标单据'); renderApp()">
            <div style="display:flex; justify-content:space-between; align-items:center">
              <span style="font-weight:700; font-size:12px">客户手写签字</span>
              <span class="badge ok">PNG Alpha</span>
            </div>
            <div style="background:#fff; border-radius:6px; padding:6px; margin-top:8px; text-align:center">
              <svg viewBox="0 0 180 46" style="width:130px; height:34px"><path d="M10 32 C26 8, 40 40, 58 18 C74 4, 88 38, 110 20 C128 8, 146 32, 168 18" fill="none" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round"/></svg>
            </div>
            <div style="font-size:10.5px; color:var(--muted); margin-top:6px">实时流光连线锚定中 · 点击重新注入</div>
          </div>
          <div style="margin-top:auto; font-size:11px; color:var(--muted); line-height:1.55; padding:9px; border-radius:9px; background:var(--bg-subtle); border:1px solid var(--line)">
            所有 PDF 编辑均在本地内存合成，绝不自动覆盖线上 OBS，需经多级安全确认后才执行写入。
          </div>
        </div>

        <div class="repair-col">
          <div class="repair-col-hd">
            <span style="font-weight:700; font-size:12px">目标新单据 <span class="mono" style="color:var(--muted)">...666432</span></span>
            <span class="badge ${state.repairDirty ? 'warn' : 'ok'}">${state.repairDirty ? '未保存更改' : '已保存副本'}</span>
          </div>
          <div class="repair-col-body">
            <div class="mini-paper">
              <div style="font-weight:700; font-size:13px; border-bottom:1.5px solid #0f172a; padding-bottom:6px">最新业务受理单 · 第 1 页</div>
              <div style="font-size:11px; color:#64748b; margin-top:8px">${state.repairInserted ? '已补齐客户手写签字，可微调位置或覆盖上传' : '检测到签字区域缺失，请点击中间素材补入'}</div>
              <div class="mini-slot ${state.repairInserted ? 'linked' : 'missing'}" id="dstSlot">
                ${state.repairInserted ? `
                  <div>
                    <div style="font-size:10.5px; color:#059669; font-weight:700">已补入签字 · 位置已对齐</div>
                    <svg viewBox="0 0 180 46" style="width:140px; height:36px"><path d="M10 32 C26 8, 40 40, 58 18 C74 4, 88 38, 110 20 C128 8, 146 32, 168 18" fill="none" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round"/></svg>
                  </div>
                  <span class="badge ok">已补齐</span>
                ` : `
                  <div style="color:#e11d48; font-weight:700; font-size:12px">签字位置空缺 · 等待注入</div>
                  <span class="badge danger">缺失</span>
                `}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function drawFlowLines() {
  const stage = document.getElementById('repairStage');
  const svg = document.getElementById('flowSvg');
  const src = document.getElementById('srcSlot');
  const mid = document.getElementById('midSlot');
  const dst = document.getElementById('dstSlot');
  if (!stage || !svg || !src || !mid || !dst) return;
  const r = stage.getBoundingClientRect();
  const pt = (el, side) => {
    const b = el.getBoundingClientRect();
    return { x: (side === 'right' ? b.right : b.left) - r.left, y: b.top + b.height / 2 - r.top };
  };
  const curve = (a, b) => {
    const dx = Math.max(40, Math.abs(b.x - a.x) * 0.45);
    return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
  };
  const d1 = curve(pt(src, 'right'), pt(mid, 'left'));
  const d2 = state.repairInserted ? curve(pt(mid, 'right'), pt(dst, 'left')) : '';
  svg.innerHTML = `
    <path class="flow-path-glow" d="${d1}" />
    <path class="flow-path-base" d="${d1}" />
    ${d2 ? `<path class="flow-path-glow" d="${d2}" /><path class="flow-path-base" d="${d2}" />` : ''}
  `;
}

/* ==================== 3. 批量修复工作台 ==================== */
function renderBatchView() {
  const cur = state.batchOrders.find((o) => o.order === state.batchSelected) || state.batchOrders[0];
  return `
    <div class="batch-split">
      <div class="batch-side">
        <div class="side-search">
          <div style="font-size:12px; font-weight:800">批量订单号输入（支持粘贴自动拆行）</div>
          <textarea class="batch-textarea" id="batchInput">20261204009812736
20261129004519822
20261128003190011</textarea>
          <div style="display:flex; gap:6px">
            <button class="btn btn-primary" style="flex:1" onclick="pushApiLog('工单信息查询', '/api/wo/queryList', 200, 188, {batch:3}, '完成 3 笔订单近三月单据分析'); showToast('已完成 3 笔订单自动诊断与本地修补'); renderApp()">开始批量分析</button>
            <button class="btn btn-danger" onclick="openBatchUploadModal()">上传修复件 (1)</button>
          </div>
        </div>
        <div class="work-list">
          ${state.batchOrders.map((o) => {
            const cls = o.status === 'repaired' ? 'danger' : o.status === 'ok' ? 'ok' : 'warn';
            return `
              <div class="w-card ${o.order === cur.order ? 'active' : ''}" onclick="state.batchSelected='${o.order}'; renderApp()">
                <div style="display:flex; justify-content:space-between; align-items:center">
                  <span class="mono" style="font-weight:700; font-size:12px">${o.order}</span>
                  <span class="badge ${cls}">${o.label}</span>
                </div>
                <div class="mono" style="font-size:11px; color:var(--muted); margin-top:5px">最新单据：${o.newCase}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="batch-main">
        <div class="hero-banner">
          <div>
            <div style="font-size:15px; font-weight:800">订单 <span class="mono">${cur.order}</span> · 自动诊断报告</div>
            <div style="font-size:12px; color:var(--muted); margin-top:3px">历史源单：${cur.oldCase} &nbsp;→&nbsp; 最新目标单：${cur.newCase} · 已优先回溯更早历史单据比对地市协议页</div>
          </div>
          <span class="badge ${cur.status === 'repaired' ? 'danger' : cur.status === 'ok' ? 'ok' : 'warn'}">${cur.label}</span>
        </div>

        <div class="glass-card">
          <div class="card-hd"><span class="card-title">${ICONS.batch}检测到的补齐项目</span><span style="font-size:11.5px; color:var(--muted)">取消勾选将自动重新合成局部修复件</span></div>
          ${cur.items.length === 0 ? `<div style="color:var(--ok); font-weight:600">✓ 最新单据签字与证件完整，无需修补。</div>` : cur.items.map((it) => `
            <label style="display:flex; align-items:center; gap:9px; padding:9px 10px; border-radius:9px; background:var(--bg-subtle); border:1px solid var(--line); margin-bottom:7px; cursor:pointer">
              <input type="checkbox" ${it.checked ? 'checked' : ''} ${it.fixable ? '' : 'disabled'} style="accent-color:var(--accent)" onchange="showToast('已更新补齐项，正在防抖重新合成 PDF…')" />
              <span style="font-weight:600; flex:1">${it.name}</span>
              <span class="badge ${it.fixable ? 'ok' : 'warn'}">${it.fixable ? '已从历史单补入' : '无法补齐'}</span>
            </label>
          `).join('')}
        </div>

        <div class="glass-card">
          <div class="card-hd"><span class="card-title">${ICONS.shield}生产写入安全护栏</span></div>
          <div style="display:flex; gap:10px; flex-wrap:wrap; font-size:12px; color:var(--ink-2)">
            <span class="badge ok">① 线上原件自动备份至 下载/单据批量修复/</span>
            <span class="badge warn">② 强制人工核对桶名与对象名</span>
            <span class="badge danger">③ 手动输入确认口令后逐个覆盖</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ==================== 4. 业务补传中心 ==================== */
function renderReuploadView() {
  const env = currentEnv();
  return `
    <div class="full-scroll">
      <div class="full-container">
        <div class="hero-banner">
          <div>
            <div style="font-size:16px; font-weight:800">业务补传中心</div>
            <div style="font-size:12px; color:var(--muted); margin-top:3px">所有补传动作均执行「参数加载 → JSON 请求体审验确认 → 推送并记录全量日志」，当前环境：<strong style="color:var(--env-color)">${env.name}</strong></div>
          </div>
          <button class="btn btn-primary" onclick="openSignReuploadModal()">${ICONS.upload}甩单签字图片补传</button>
        </div>

        <div class="tool-cards">
          <div class="tool-card">
            <div style="display:flex; align-items:center; gap:11px">
              <div class="tc-ico">${ICONS.sign}</div>
              <div>
                <div style="font-weight:800; font-size:14px">甩单签字图片补传</div>
                <div class="mono" style="font-size:11px; color:var(--muted); margin-top:2px">POST /cmdjs00301/agapi/pic/save</div>
              </div>
            </div>
            <div style="font-size:12px; color:var(--ink-2); line-height:1.6">
              支持本地选择图片或从 OBS（<span class="mono">receipt{region} / {picSeq}.jpg</span>）拉取到内存转 Base64，自动计算 32 位小写 <span class="mono">picMD5</span>，推送前展示格式化 JSON 确认，失败时完整打印 HTTP 状态码、Location 与响应原文。
            </div>
            <div style="display:flex; align-items:center; justify-content:space-between; margin-top:auto; padding-top:6px">
              <span class="badge accent">两步审验 · JSON 预览</span>
              <button class="btn btn-primary btn-sm" onclick="openSignReuploadModal()">立即发起 →</button>
            </div>
          </div>

          <div class="tool-card dashed">
            <div style="display:flex; align-items:center; gap:11px">
              <div class="tc-ico" style="background:var(--bg-subtle); color:var(--muted); box-shadow:none; border:1px solid var(--line)">${ICONS.upload}</div>
              <div>
                <div style="font-weight:800; font-size:14px; color:var(--muted)">后续补传能力扩展位</div>
                <div class="mono" style="font-size:11px; color:var(--faint); margin-top:2px">模块化卡片接入 · 不占用顶栏</div>
              </div>
            </div>
            <div style="font-size:12px; color:var(--muted); line-height:1.6">
              后续如需新增证件照补传、电子单据重推、异常报文重发等功能，直接以标准卡片接入此矩阵即可。
            </div>
          </div>
        </div>

        <div class="glass-card">
          <div class="card-hd">
            <span class="card-title">${ICONS.logs}本次会话补传流水</span>
            <span class="badge mono">共 ${state.reuploadRecords.length} 条</span>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead>
                <tr><th>状态</th><th>时间</th><th>crmId</th><th>picSeq</th><th>地市</th><th>图片来源</th><th>picMD5</th><th>响应结果</th><th>操作</th></tr>
              </thead>
              <tbody>
                ${state.reuploadRecords.map((r) => `
                  <tr>
                    <td><span class="badge ${r.ok ? 'ok' : 'danger'}">${r.ok ? '成功' : '失败'}</span></td>
                    <td class="mono">${r.time}</td>
                    <td class="mono">${r.crmId}</td>
                    <td class="mono">${r.picSeq}</td>
                    <td class="mono">${r.region}</td>
                    <td class="mono">${r.source}</td>
                    <td class="mono" title="${r.md5}">${r.md5.slice(0, 14)}…</td>
                    <td>${r.msg}</td>
                    <td><button class="btn btn-sm" onclick="openSignReuploadModal('${r.region}', '${r.picSeq}', '${r.crmId}')">复用重试</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ==================== 5. 五表数据查（含 SM4 解密） ==================== */
function renderTablesView() {
  const tbl = TABLE_DATA[state.activeTable];
  const row = tbl.rows[state.selectedTableRow] || tbl.rows[0];
  return `
    <div class="full-scroll">
      <div class="full-container">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap">
          <div class="pill-row">
            ${Object.entries(TABLE_DATA).map(([k, v]) => `
              <button class="btn btn-sm ${state.activeTable === k ? 'btn-primary' : ''}" onclick="state.activeTable='${k}'; state.selectedTableRow=0; renderApp()">${v.label}</button>
            `).join('')}
          </div>
          ${state.activeTable === 'interResult' ? `
            <button class="btn btn-sm ${state.sm4Decrypted ? 'btn-primary' : 'btn-soft'}" onclick="state.sm4Decrypted=!state.sm4Decrypted; showToast(state.sm4Decrypted?'已调用内置 SM4 密钥解密 reqData':'已切回原始密文展示'); renderApp()">
              ${ICONS.lock}${state.sm4Decrypted ? 'SM4 已解密（点击恢复密文）' : '一键 SM4 解密'}
            </button>
          ` : ''}
        </div>

        <div class="glass-card">
          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px">
            <input class="input mono" style="max-width:210px" placeholder="单据号 caseNo" value="${currentWork().caseNo}" />
            <input class="input mono" style="max-width:210px" placeholder="${state.activeTable === 'wopicinfo' ? '图片流水 picSeq' : '受理流水 sysAccept'}" />
            <input class="input mono" style="max-width:110px" value="2026-12" />
            <button class="btn btn-primary" onclick="pushApiLog('${tbl.label}查询', '${tbl.endpoint}', 200, 74, {caseNo:'${currentWork().caseNo}',opMonth:'202612'}, '返回 ${tbl.rows.length} 条记录'); showToast('查询成功 · 共 ${tbl.rows.length} 条'); renderApp()">${ICONS.search}执行查询</button>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr>${tbl.cols.map((c) => `<th class="mono">${c}</th>`).join('')}</tr></thead>
              <tbody>
                ${tbl.rows.map((r, i) => `
                  <tr class="${i === state.selectedTableRow ? 'selected' : ''}" onclick="state.selectedTableRow=${i}; renderApp()">
                    ${tbl.cols.map((c) => {
                      let val = r[c];
                      if (c === 'reqData') val = state.sm4Decrypted ? r.reqDataPlain : r.reqDataCipher;
                      return `<td class="mono" style="max-width:300px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">${escHtml(val ?? '—')}</td>`;
                    }).join('')}
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="glass-card">
          <div class="card-hd">
            <span class="card-title">${ICONS.code}选中行完整 JSON 检视</span>
            <button class="btn btn-sm" onclick="copyText(JSON.stringify(TABLE_DATA[state.activeTable].rows[state.selectedTableRow], null, 2), '行数据')">${ICONS.copy}复制 JSON</button>
          </div>
          <pre class="code-box">${syntaxJson(state.activeTable === 'interResult' ? { ...row, reqData: state.sm4Decrypted ? JSON.parse(row.reqDataPlain) : row.reqDataCipher } : row)}</pre>
        </div>
      </div>
    </div>
  `;
}

/* ==================== 6. 双中心服务日志 ==================== */
function renderLogsView() {
  const rows = POD_LOGS.filter((r) => r.app === state.logApp && (state.logCenter === 'ALL' || r.center === state.logCenter) && (!state.logKeyword || r.pod.includes(state.logKeyword) || r.file.includes(state.logKeyword)));
  return `
    <div class="full-scroll">
      <div class="full-container">
        <div class="glass-card">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:14px">
            <div class="studio-seg">
              <button class="seg-btn ${state.logApp === 'server' ? 'active' : ''}" onclick="state.logApp='server'; renderApp()">服务 (npl-service)</button>
              <button class="seg-btn ${state.logApp === 'web' ? 'active' : ''}" onclick="state.logApp='web'; renderApp()">前端 (npl-web)</button>
            </div>
            <div class="studio-seg">
              <button class="seg-btn ${state.logCenter === 'ALL' ? 'active' : ''}" onclick="state.logCenter='ALL'; renderApp()">全部中心</button>
              <button class="seg-btn ${state.logCenter === 'A' ? 'active' : ''}" onclick="state.logCenter='A'; renderApp()">中心 A (DC1)</button>
              <button class="seg-btn ${state.logCenter === 'B' ? 'active' : ''}" onclick="state.logCenter='B'; renderApp()">中心 B (DC2)</button>
            </div>
            <input class="input mono" id="logKeywordInput" style="max-width:240px; margin-left:auto" value="${escHtml(state.logKeyword)}" placeholder="按 Pod 或日志名过滤…" oninput="state.logKeyword=this.value; renderAppPreserveFocus('logKeywordInput', this.selectionStart)" />
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr><th>中心</th><th>Pod 节点</th><th>日志文件名</th><th>体积</th><th>最后更新</th><th>操作</th></tr></thead>
              <tbody>
                ${rows.map((r) => `
                  <tr>
                    <td><span class="badge ${r.center === 'A' ? 'accent' : 'purple'}">中心 ${r.center}</span></td>
                    <td class="mono">${r.pod}</td>
                    <td class="mono" style="font-weight:700">${r.file}</td>
                    <td class="mono">${r.size}</td>
                    <td class="mono">${r.updated}</td>
                    <td><button class="btn btn-soft btn-sm" onclick="pushApiLog('日志文件分片下载', '/log-file/download', 200, 312, {pod:'${r.pod}',file:'${r.file}',chunk:'1.5MB'}, '分片下载完成'); showToast('开始 1.5MB 分片下载：${r.file}'); renderApp()">${ICONS.download}分片下载</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ==================== 底部可停靠实时接口监视器 ==================== */
function renderInspector() {
  const latest = state.apiLogs[0];
  const cur = state.apiLogs[state.activeLogIdx] || latest;
  const env = currentEnv();
  return `
    <section class="inspector ${state.inspectorOpen ? 'open' : ''}">
      <div class="insp-head" onclick="toggleInspector()">
        <span style="font-weight:800; font-size:12px; display:flex; align-items:center; gap:6px">
          ${ICONS.terminal} 实时接口监视器 <span class="badge mono">${state.apiLogs.length}</span>
        </span>
        <span class="mono" style="font-size:11.5px; color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1">
          最近：${latest.method} ${latest.path} · HTTP ${latest.status} · ${latest.ms}ms
        </span>
        <span class="badge">${state.inspectorOpen ? '收起 ▾' : '展开检视 ▴'}</span>
      </div>
      <div class="insp-body">
        <div class="insp-stream">
          ${state.apiLogs.map((l, i) => `
            <div class="insp-item ${i === state.activeLogIdx ? 'active' : ''}" onclick="state.activeLogIdx=${i}; renderApp()">
              <span class="badge ${l.status >= 200 && l.status < 300 ? 'ok' : 'danger'} mono">${l.status}</span>
              <span style="font-weight:600">${l.label}</span>
              <span class="mono" style="color:var(--muted); flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">${l.path}</span>
              <span class="mono" style="color:var(--faint)">${l.ms}ms</span>
            </div>
          `).join('')}
        </div>
        <div class="insp-code">[${cur.time}] ${cur.method} ${env.baseUrl}${cur.path}
HTTP ${cur.status} · ${cur.ms}ms · 认证：kkk / agAuthorization（已脱敏）

── 请求体 ──
${typeof cur.req === 'string' ? cur.req : JSON.stringify(cur.req, null, 2)}

── 响应体 ──
${typeof cur.res === 'string' ? cur.res : JSON.stringify(cur.res, null, 2)}</div>
      </div>
    </section>
  `;
}

/* ==================== 弹窗体系 ==================== */
function openModal(html, wide = false) {
  document.getElementById('overlay').innerHTML = `
    <div class="modal-backdrop" onclick="if(event.target===this) closeModal()">
      <div class="modal-box ${wide ? 'wide' : ''}">${html}</div>
    </div>
  `;
}
function closeModal() { document.getElementById('overlay').innerHTML = ''; }

/* 弹窗 1：甩单签字图片补传（两步审验 + 302 失败打印详情演示） */
let signDraft = {
  step: 1, crmId: 'CRM2026120499', region: '14', picSeq: '202612049981201', custType: '3', signType: '1', ext8: '0',
  mode: 'obs', loaded: false, source: '', md5: '', base64: '', fullBase64: false, mock302: false, err: null,
};

function openSignReuploadModal(region = '14', picSeq = '202612049981201', crmId = 'CRM2026120499') {
  signDraft = {
    step: 1, crmId, region, picSeq, custType: '3', signType: '1', ext8: '0',
    mode: 'obs', loaded: false, source: '', md5: '', base64: '', fullBase64: false, mock302: false, err: null,
  };
  renderSignModal();
}

function renderSignModal() {
  const d = signDraft;
  const env = currentEnv();
  const fullUrl = `${env.baseUrl}/cmdjs00301/agapi/pic/save`;
  const bucket = `receipt${d.region || '<地市>'}`;
  const obj = d.picSeq ? (d.picSeq.endsWith('.jpg') ? d.picSeq : `${d.picSeq}.jpg`) : '<picSeq>.jpg';

  const payloadObj = {
    crmId: d.crmId,
    picSeq: d.picSeq,
    woSignList: [{
      picMD5: d.md5,
      custType: d.custType,
      picContent: d.fullBase64 ? d.base64 : `${d.base64.slice(0, 96)}...（共 54820 字符，可点击展开完整 Base64）`,
      signType: d.signType,
    }],
    region: d.region,
  };

  openModal(`
    <div class="modal-hd">
      <div class="tc-ico">${ICONS.sign}</div>
      <div style="flex:1; min-width:0">
        <div style="font-weight:800; font-size:15px">${d.step === 1 ? '甩单签字图片补传（1 / 2 填写参数）' : '确认请求体 JSON（2 / 2 正式推送前审验）'}</div>
        <div class="mono" style="font-size:11px; color:var(--muted); margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">POST ${fullUrl}</div>
      </div>
      <button class="icon-btn" onclick="closeModal()">${ICONS.close}</button>
    </div>

    <div class="modal-bd">
      ${d.step === 1 ? `
        <div class="form-section">
          <div class="form-2col">
            <div><label class="f-label">crmId *</label><input class="input mono" value="${escHtml(d.crmId)}" oninput="signDraft.crmId=this.value" /></div>
            <div><label class="f-label">地市编码 (region) *</label><input class="input mono" value="${escHtml(d.region)}" oninput="signDraft.region=this.value; updateSignObsLabels()" /></div>
          </div>
          <div><label class="f-label">图片流水 (picSeq) *</label><input class="input mono" value="${escHtml(d.picSeq)}" oninput="signDraft.picSeq=this.value; updateSignObsLabels()" /></div>
          <div class="form-2col">
            <div><label class="f-label">custType</label><input class="input mono" value="${escHtml(d.custType)}" oninput="signDraft.custType=this.value" /></div>
            <div><label class="f-label">signType</label><input class="input mono" value="${escHtml(d.signType)}" oninput="signDraft.signType=this.value" /></div>
          </div>
        </div>

        <div class="form-section">
          <div style="display:flex; align-items:center; justify-content:space-between">
            <span style="font-weight:800; font-size:12.5px">签字图片</span>
            <div class="studio-seg">
              <button class="seg-btn ${d.mode === 'obs' ? 'active' : ''}" onclick="signDraft.mode='obs'; renderSignModal()">加载 OBS</button>
              <button class="seg-btn ${d.mode === 'local' ? 'active' : ''}" onclick="signDraft.mode='local'; renderSignModal()">本地图片</button>
            </div>
          </div>

          ${d.mode === 'obs' ? `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; border-radius:9px; background:var(--bg-card); border:1px solid var(--line)">
              <div class="mono" style="font-size:11.5px; color:var(--ink-2)">桶名：<strong id="obsBucketTxt">${bucket}</strong> &nbsp;·&nbsp; 文件名：<strong id="obsObjTxt">${obj}</strong></div>
              <button class="btn btn-soft btn-sm" onclick="loadSignImg('obs')">${ICONS.download}从 OBS 加载</button>
            </div>
          ` : `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; border-radius:9px; background:var(--bg-card); border:1px solid var(--line)">
              <span style="font-size:12px; color:var(--muted)">读取本地 JPG / PNG 到内存并转 Base64</span>
              <button class="btn btn-soft btn-sm" onclick="loadSignImg('local')">${ICONS.upload}选择本地图片</button>
            </div>
          `}

          ${d.loaded ? `
            <div style="display:flex; align-items:center; gap:12px; padding:10px 12px; border-radius:9px; background:var(--ok-soft); border:1px solid var(--ok-border)">
              <div style="width:78px; height:48px; border-radius:6px; background:#fff; display:flex; align-items:center; justify-content:center">
                <svg viewBox="0 0 180 46" style="width:70px; height:32px"><path d="M10 32 C26 8, 40 40, 58 18 C74 4, 88 38, 110 20 C128 8, 146 32, 168 18" fill="none" stroke="#0f172a" stroke-width="3" stroke-linecap="round"/></svg>
              </div>
              <div style="flex:1; min-width:0">
                <div style="font-weight:700; font-size:12px; color:var(--ok)">✓ ${d.source} · 41.2 KB</div>
                <div class="mono" style="font-size:11px; color:var(--ink-2); margin-top:3px">picMD5: ${d.md5}</div>
              </div>
            </div>
          ` : ''}
        </div>
      ` : `
        <div class="form-section">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap">
            <span style="font-weight:800; font-size:12.5px">待推送请求体 JSON</span>
            <div style="display:flex; gap:8px; align-items:center">
              <label style="font-size:11.5px; color:var(--muted); display:flex; align-items:center; gap:5px; cursor:pointer">
                <input type="checkbox" ${d.mock302 ? 'checked' : ''} onchange="signDraft.mock302=this.checked" /> 模拟 HTTP 302 失败
              </label>
              <button class="btn btn-sm" onclick="signDraft.fullBase64=!signDraft.fullBase64; renderSignModal()">${d.fullBase64 ? '折叠 Base64' : '展开 Base64'}</button>
              <button class="btn btn-sm" onclick="copySignPayloadJson()">${ICONS.copy}复制</button>
            </div>
          </div>
          <div class="mono" style="padding:8px 10px; border-radius:8px; background:var(--accent-soft); border:1px solid var(--accent-border); color:var(--accent); font-size:11.5px; font-weight:700">
            POST ${fullUrl}
          </div>
          <pre class="code-box">${syntaxJson(payloadObj)}</pre>
        </div>
      `}

      ${d.err ? `
        <div class="err-panel">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px">
            <span style="font-weight:700; font-size:12px">${escHtml(d.err.summary)}</span>
            <button class="btn btn-sm" onclick="copyText(signDraft.err.summary + '\\n' + signDraft.err.detail, '错误详情')">${ICONS.copy}复制错误</button>
          </div>
          <pre class="err-pre">${escHtml(d.err.detail)}</pre>
        </div>
      ` : ''}
    </div>

    <div class="modal-ft">
      ${d.step === 1 ? `
        <button class="btn" onclick="closeModal()">取消</button>
        <button class="btn btn-primary" onclick="enterSignPreview()">${ICONS.code}预览请求体 JSON →</button>
      ` : `
        <button class="btn" onclick="signDraft.step=1; signDraft.err=null; renderSignModal()">← 返回修改</button>
        <button class="btn btn-danger" onclick="submitSignReupload()">${ICONS.upload}确认推送至「${env.name.split(' · ')[0]}」</button>
      `}
    </div>
  `);
}

function renderAppPreserveFocus(id, pos) {
  renderApp();
  const el = document.getElementById(id);
  if (el) {
    el.focus();
    if (typeof pos === 'number') el.setSelectionRange(pos, pos);
  }
}

function updateSignObsLabels() {
  const b = document.getElementById('obsBucketTxt');
  const o = document.getElementById('obsObjTxt');
  if (b) b.textContent = `receipt${signDraft.region.trim() || '<地市>'}`;
  if (o) {
    const seq = signDraft.picSeq.trim();
    o.textContent = seq ? (seq.endsWith('.jpg') ? seq : `${seq}.jpg`) : '<picSeq>.jpg';
  }
}

function copySignPayloadJson() {
  const fullPayload = {
    crmId: signDraft.crmId,
    picSeq: signDraft.picSeq,
    woSignList: [{
      picMD5: signDraft.md5,
      custType: signDraft.custType,
      picContent: signDraft.base64,
      signType: signDraft.signType,
    }],
    region: signDraft.region,
  };
  copyText(JSON.stringify(fullPayload, null, 2), '完整请求体 JSON');
}

function loadSignImg(mode) {
  const bucket = `receipt${signDraft.region || '14'}`;
  const obj = signDraft.picSeq.endsWith('.jpg') ? signDraft.picSeq : `${signDraft.picSeq}.jpg`;
  signDraft.loaded = true;
  signDraft.source = mode === 'obs' ? `OBS · ${bucket}/${obj}` : '本地 · customer_sign.jpg';
  signDraft.md5 = 'e10adc3949ba59abbe56e057f20f883e';
  signDraft.base64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCA==';
  signDraft.err = null;
  if (mode === 'obs') {
    pushApiLog('OBS 文件读取', '/test/un_look', 200, 72, `bucketName=${bucket}&objectName=${obj}&ext8=${signDraft.ext8}`, '二进制图片 · 41.2 KB · image/jpeg');
    renderApp();
  }
  renderSignModal();
  showToast('已拉取图片到内存并计算 picMD5');
}

function enterSignPreview() {
  if (!signDraft.loaded) {
    signDraft.err = { summary: '请先选择本地图片或从 OBS 加载图片', detail: 'picContent 不能为空，无法计算 picMD5。' };
    renderSignModal();
    return;
  }
  signDraft.err = null;
  signDraft.step = 2;
  renderSignModal();
}

function submitSignReupload() {
  const reqLog = {
    crmId: signDraft.crmId, picSeq: signDraft.picSeq, region: signDraft.region,
    woSignList: [{ picMD5: signDraft.md5, custType: signDraft.custType, picContent: '<base64 省略，共 54820 字符>', signType: signDraft.signType }],
  };
  if (signDraft.mock302) {
    const detail = 'HTTP 302 · 114ms\nLocation: http://sso.js.cmcc/login?service=/cmdjs00301/agapi/pic/save\n\n<html><body>302 Found · Redirect to SSO</body></html>';
    signDraft.err = { summary: 'HTTP 302（重定向至 http://sso.js.cmcc/login?service=/cmdjs00301/agapi/pic/save）', detail };
    pushApiLog('甩单签字图片补传', '/cmdjs00301/agapi/pic/save', 302, 114, reqLog, detail);
    renderApp();
    renderSignModal();
    return;
  }
  const d = new Date();
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  state.reuploadRecords.unshift({
    time, crmId: signDraft.crmId, picSeq: signDraft.picSeq, region: signDraft.region,
    source: signDraft.source, md5: signDraft.md5, ok: true, msg: '补传成功（返回码 0）· 134ms',
  });
  pushApiLog('甩单签字图片补传', '/cmdjs00301/agapi/pic/save', 200, 134, reqLog, { result: 0, desc: '保存成功' });
  closeModal();
  renderApp();
  showToast(`甩单签字图片补传成功 · crmId=${signDraft.crmId}`);
}

/* 弹窗 2：PDF 选图补传 OBS */
function openPdfImageObsModal() {
  const w = currentWork();
  openModal(`
    <div class="modal-hd">
      <div class="tc-ico">${ICONS.upload}</div>
      <div style="flex:1">
        <div style="font-weight:800; font-size:15px">PDF 图片补传 OBS（关联 WO_PIC_INFO）</div>
        <div class="mono" style="font-size:11px; color:var(--muted)">单据 ${w.caseNo} · POST /test/look</div>
      </div>
      <button class="icon-btn" onclick="closeModal()">${ICONS.close}</button>
    </div>
    <div class="modal-bd">
      <div class="form-section">
        <div style="font-weight:700; font-size:12px">已按 npl-js 规则解析目标 OBS 位置</div>
        ${w.pics.map((p, idx) => `
          <div style="padding:9px 11px; border-radius:9px; border:1px solid ${idx === 0 ? 'var(--accent-border)' : 'var(--line)'}; background:${idx === 0 ? 'var(--accent-soft)' : 'var(--bg-card)'}">
            <div style="display:flex; justify-content:space-between; font-weight:700; font-size:12px">
              <span>${p.picTypeName}</span><span class="badge accent mono">receipt${w.regionCode}</span>
            </div>
            <div class="mono" style="font-size:11px; color:var(--muted); margin-top:3px">${p.picPath}</div>
          </div>
        `).join('')}
      </div>
    </div>
    <div class="modal-ft">
      <button class="btn" onclick="closeModal()">取消</button>
      <button class="btn btn-danger" onclick="pushApiLog('OBS 文件上传', '/test/look', 200, 162, {bucketName:'receipt${w.regionCode}',objectName:'${w.pics[0].picSeq}.jpg'}, 'true'); closeModal(); renderApp(); showToast('已覆盖上传选中图片至 OBS receipt${w.regionCode}')">确认覆盖上传 OBS</button>
    </div>
  `);
}

/* 弹窗 3：上传修复件 / 批量多级确认 */
function openUploadRepairModal() {
  const w = currentWork();
  openModal(`
    <div class="modal-hd">
      <div class="tc-ico" style="background:var(--danger-solid)">${ICONS.shield}</div>
      <div style="flex:1">
        <div style="font-weight:800; font-size:15px">生产写操作确认：覆盖上传单据 PDF</div>
        <div class="mono" style="font-size:11px; color:var(--muted)">目标：receipt${w.regionCode} / ${w.caseNo}.pdf · ext8=${w.ext8}</div>
      </div>
      <button class="icon-btn" onclick="closeModal()">${ICONS.close}</button>
    </div>
    <div class="modal-bd">
      <div class="err-panel">
        <div style="font-weight:700; font-size:12.5px">危险写操作护栏：即将覆盖生产 OBS 原件</div>
        <div style="font-size:12px; color:var(--ink-2)">已自动完成线上原件本地备份，请核对目标单据号与当前环境无误后再执行写入。</div>
      </div>
    </div>
    <div class="modal-ft">
      <button class="btn" onclick="closeModal()">取消</button>
      <button class="btn btn-danger" onclick="pushApiLog('OBS 文件上传', '/test/look', 200, 218, {bucketName:'receipt${w.regionCode}',objectName:'${w.caseNo}.pdf'}, 'true'); state.repairDirty=false; closeModal(); renderApp(); showToast('单据 PDF 已覆盖上传至 OBS')">确认覆盖上传</button>
    </div>
  `);
}

function openBatchUploadModal() {
  openModal(`
    <div class="modal-hd">
      <div class="tc-ico" style="background:var(--danger-solid)">${ICONS.batch}</div>
      <div style="flex:1">
        <div style="font-weight:800; font-size:15px">批量修复件覆盖上传（3 级安全确认）</div>
        <div style="font-size:11.5px; color:var(--muted)">1 份待上传 · 自动原件备份已校验</div>
      </div>
      <button class="icon-btn" onclick="closeModal()">${ICONS.close}</button>
    </div>
    <div class="modal-bd">
      <div class="form-section">
        <div class="mono" style="font-size:12px">receipt14 / 993581123835666432.pdf · 补齐 2 处（签字 + 证件）</div>
        <div><label class="f-label">请输入确认口令（演示默认已填）：上传生产</label><input class="input" value="上传生产" /></div>
      </div>
    </div>
    <div class="modal-ft">
      <button class="btn" onclick="closeModal()">取消</button>
      <button class="btn btn-danger" onclick="pushApiLog('OBS 文件上传', '/test/look', 200, 205, {batch:1,object:'993581123835666432.pdf'}, 'true'); closeModal(); renderApp(); showToast('批量上传完成 · 成功 1 / 1')">开始逐个上传</button>
    </div>
  `);
}

/* 弹窗 4：连接与密钥设置 */
function openSettingsModal() {
  openModal(`
    <div class="modal-hd">
      <div class="tc-ico">${ICONS.key}</div>
      <div style="flex:1">
        <div style="font-weight:800; font-size:15px">连接环境与密钥设置</div>
        <div style="font-size:11.5px; color:var(--muted)">多环境隔离 · 私钥仅存于本地安全配置目录</div>
      </div>
      <button class="icon-btn" onclick="closeModal()">${ICONS.close}</button>
    </div>
    <div class="modal-bd">
      <div class="form-section">
        <div style="font-weight:700; font-size:12px">已配置环境（点击即可切换）</div>
        ${ENVS.map((e) => `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 10px; border-radius:8px; background:var(--bg-card); border:1px solid ${e.id === state.envId ? 'var(--accent-border)' : 'var(--line)'}">
            <div><div style="font-weight:700; font-size:12.5px">${e.name}</div><div class="mono" style="font-size:11px; color:var(--muted)">${e.baseUrl}</div></div>
            <button class="btn btn-sm ${e.id === state.envId ? 'btn-primary' : ''}" onclick="switchEnv('${e.id}'); closeModal()">${e.id === state.envId ? '当前环境' : '切换'}</button>
          </div>
        `).join('')}
      </div>
      <div class="form-section">
        <div class="form-2col">
          <div><label class="f-label">JWT 工号</label><input class="input mono" value="nj_ops_admin" /></div>
          <div><label class="f-label">JWT 渠道</label><input class="input mono" value="NPL_MAINT" /></div>
        </div>
        <div><label class="f-label">OBS 桶覆盖（可选，留空按 receipt + regionCode）</label><input class="input mono" placeholder="留空按 receipt + regionCode" /></div>
      </div>
    </div>
    <div class="modal-ft">
      <button class="btn" onclick="closeModal()">关闭</button>
      <button class="btn btn-primary" onclick="closeModal(); showToast('连接与密钥设置已保存')">保存配置</button>
    </div>
  `);
}

/* 弹窗 5：⌘K 全局命令面板 */
function openCmdPalette() {
  const cmds = [
    ['发起：甩单签字图片补传（/cmdjs00301/agapi/pic/save）', '补传', () => { setNav('reupload'); openSignReuploadModal(); }],
    ['查看：PDF 单据并选图补传 OBS', '核查', () => { state.nav = 'work'; state.workSec = 'pdf'; renderApp(); }],
    ['打开：单据修复（双栏流光连线）', '修复', () => setNav('editor')],
    ['打开：批量修复工作台', '修复', () => setNav('batch')],
    ['打开：五表数据查（含 SM4 一键解密）', '核查', () => setNav('tables')],
    ['打开：双中心服务日志', '核查', () => setNav('logs')],
    ['切换：底部实时接口监视器', '工具', () => toggleInspector()],
    ['切换亮色主题：晶透极光 / 冰川青釉 / 瑞士朱印', '视觉', () => {
      const order = ['crystal-aurora', 'glacier-mint', 'swiss-archival'];
      setTheme(order[(order.indexOf(state.theme) + 1) % order.length]);
    }],
  ];
  window.__cmdRun = (i) => { closeModal(); cmds[i][2](); };
  openModal(`
    <div style="padding:12px 16px; border-bottom:1px solid var(--line); display:flex; align-items:center; gap:10px">
      ${ICONS.search}
      <input class="input" id="cmdFilterInput" style="border:none; background:transparent; box-shadow:none; padding:0" placeholder="输入模块名、动作或单据号直达…" autofocus oninput="filterCmdItems(this.value)" />
      <span class="kbd">ESC</span>
    </div>
    <div class="modal-bd" id="cmdItemsBox" style="gap:4px; padding:8px">
      ${cmds.map((c, i) => `
        <div class="env-item" data-cmd-label="${c[0]}" onclick="window.__cmdRun(${i})">
          <span style="font-weight:600; font-size:12.5px">${c[0]}</span>
          <span class="badge accent">${c[1]}</span>
        </div>
      `).join('')}
    </div>
  `);
}
function filterCmdItems(q) {
  document.querySelectorAll('#cmdItemsBox [data-cmd-label]').forEach((el) => {
    el.style.display = el.dataset.cmdLabel.toLowerCase().includes(q.toLowerCase()) ? 'flex' : 'none';
  });
}

function openAdvancedSearchModal() {
  openModal(`
    <div class="modal-hd"><div class="tc-ico">${ICONS.search}</div><div style="flex:1"><div style="font-weight:800">高级工单条件查询</div></div><button class="icon-btn" onclick="closeModal()">${ICONS.close}</button></div>
    <div class="modal-bd">
      <div class="form-section">
        <div class="form-2col">
          <div><label class="f-label">查询字段</label><select class="select"><option>手机号码 phoneNo</option><option>受理流水 sysAccept</option><option>单据号 caseNo</option></select></div>
          <div><label class="f-label">查询值</label><input class="input mono" value="13813809527" /></div>
        </div>
        <div class="form-2col">
          <div><label class="f-label">起始月份</label><input class="input mono" value="2026-10" /></div>
          <div><label class="f-label">结束月份（最多 12 个月）</label><input class="input mono" value="2026-12" /></div>
        </div>
      </div>
    </div>
    <div class="modal-ft"><button class="btn" onclick="closeModal()">取消</button><button class="btn btn-primary" onclick="closeModal(); runQuickSearch()">开始逐月查询</button></div>
  `);
}

/* ==================== 交互动作 ==================== */
function setNav(id) { state.nav = id; state.envMenuOpen = false; renderApp(); }
function setWorkSec(sec) { state.workSec = sec; renderApp(); }
function selectWork(caseNo) { state.selectedCaseNo = caseNo; renderApp(); }
function togglePickCase(caseNo) {
  if (state.pickedCases.includes(caseNo)) state.pickedCases = state.pickedCases.filter((c) => c !== caseNo);
  else if (state.pickedCases.length < 2) state.pickedCases.push(caseNo);
  else showToast('最多选择两份工单进行新老比对');
  renderApp();
}
function sendPickedToEditor() { state.pickedCases = []; setNav('editor'); showToast('已按单据号大小自动判定新老单据并载入修复画布'); }
function runQuickSearch() {
  const v = document.getElementById('quickCaseInput')?.value.trim() || currentWork().caseNo;
  pushApiLog('工单信息查询', '/api/wo/queryList', 200, 56, { caseNo: v }, `返回 ${WORKS.length} 份工单`);
  showToast(`查询完成 · 共 ${WORKS.length} 份工单`);
  renderApp();
}
function toggleRail() { state.railCollapsed = !state.railCollapsed; renderApp(); }
function toggleInspector() { state.inspectorOpen = !state.inspectorOpen; renderApp(); }
function toggleEnvMenu(e) { e.stopPropagation(); state.envMenuOpen = !state.envMenuOpen; renderApp(); }
function switchEnv(id) { state.envId = id; state.envMenuOpen = false; showToast(`已切换至「${currentEnv().name}」`); renderApp(); }
function clearCache() { state.cacheHits = 0; showToast('会话查询缓存已清空'); renderApp(); }
function openPortalToast() { showToast('门户网页将经私钥解密后在应用内 WebView 打开'); }

/* ==================== 顶部实验室控制与双端同步 ==================== */
function setTheme(t) {
  state.theme = t;
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.classList.toggle('active', b.dataset.themeSet === t));
  renderApp();
}
function setViewport(v) {
  state.viewport = v;
  document.body.setAttribute('data-viewport', v);
  document.querySelectorAll('[data-viewport-set]').forEach((b) => b.classList.toggle('active', b.dataset.viewportSet === v));
  if (v === 'dual') {
    const iframe = document.getElementById('dual-iframe');
    if (!iframe.src) iframe.src = `${location.pathname}?embed=mobile`;
  }
  renderApp();
}
function applyScene(scene) {
  document.querySelectorAll('[data-scene]').forEach((b) => b.classList.toggle('active', b.dataset.scene === scene));
  closeModal();
  if (scene === 'details') { state.nav = 'work'; state.workSec = 'details'; }
  else if (scene === 'pdf') { state.nav = 'work'; state.workSec = 'pdf'; state.pdfSelectedObj = 'sign'; }
  else if (scene === 'message') { state.nav = 'work'; state.workSec = 'message'; }
  else if (scene === 'gallery') { state.nav = 'work'; state.workSec = 'picture'; }
  else if (scene === 'editor') { state.nav = 'editor'; }
  else if (scene === 'batch') { state.nav = 'batch'; }
  else if (scene === 'reupload') { state.nav = 'reupload'; renderApp(); openSignReuploadModal(); return; }
  else if (scene === 'tables') { state.nav = 'tables'; state.activeTable = 'interResult'; }
  else if (scene === 'logs') { state.nav = 'logs'; }
  renderApp();
}

function syncDualIframe() {
  if (state.viewport !== 'dual') return;
  const iframe = document.getElementById('dual-iframe');
  iframe?.contentWindow?.postMessage({ type: 'npl-sync', theme: state.theme, envId: state.envId, nav: state.nav }, '*');
}

function bindStudioControls() {
  const params = new URLSearchParams(location.search);
  if (params.get('embed') === 'mobile') {
    document.getElementById('studio-bar').classList.add('hidden');
    document.body.setAttribute('data-viewport', 'mobile');
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'npl-sync') {
        state.theme = e.data.theme; state.envId = e.data.envId; state.nav = e.data.nav;
        renderApp();
      }
    });
  }
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.themeSet)));
  document.querySelectorAll('[data-viewport-set]').forEach((b) => b.addEventListener('click', () => setViewport(b.dataset.viewportSet)));
  document.querySelectorAll('[data-scene]').forEach((b) => b.addEventListener('click', () => applyScene(b.dataset.scene)));
  document.querySelector('[data-action="collapse-studio"]').addEventListener('click', () => {
    document.getElementById('studio-bar').classList.add('hidden');
    document.querySelector('.studio-fab').classList.add('show');
  });
  document.querySelector('[data-action="expand-studio"]').addEventListener('click', () => {
    document.getElementById('studio-bar').classList.remove('hidden');
    document.querySelector('.studio-fab').classList.remove('show');
  });
  document.addEventListener('click', () => { if (state.envMenuOpen) { state.envMenuOpen = false; renderApp(); } });
  window.addEventListener('resize', () => { if (state.nav === 'editor') drawFlowLines(); });
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdPalette(); }
    if (e.key === 'Escape') { closeModal(); if (state.envMenuOpen) { state.envMenuOpen = false; renderApp(); } }
    if (e.key === '\\' && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      const bar = document.getElementById('studio-bar');
      const hidden = bar.classList.toggle('hidden');
      document.querySelector('.studio-fab').classList.toggle('show', hidden);
    }
  });
}

bindStudioControls();
renderApp();
