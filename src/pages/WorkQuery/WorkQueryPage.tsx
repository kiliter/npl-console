import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'antd';
import {
  CloudUpload,
  Code2,
  FileText,
  Image as ImageIcon,
  ImagePlus,
  PenLine,
  Search,
  Upload,
} from 'lucide-react';
import { useAppStore } from '../../store/appStore';
import { validateMonthRange } from '../../components/Query/MonthRangePicker';
import { deleteQueryHistory, extractErrorMessage, queryWorks } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import type { JsonRecord, QueryHistoryEntry } from '../../types/ipc';
import { WorkPdfPanel } from './WorkPdfPanel';
import { WorkMessagePanel } from './WorkMessagePanel';
import { WorkGalleryPanel } from './WorkGalleryPanel';
import {
  currentYearMonth,
  fieldLabel,
  getRecentMonthsRange,
  WorkOrderSidebar,
  type QueryField,
} from './WorkOrderSidebar';
import { WorkOrderDetailTab } from './WorkOrderDetailTab';

type WorkSubTab = 'details' | 'pdf' | 'message' | 'sign' | 'picture' | 'extraPicture';

const SUB_TABS: Array<{ id: WorkSubTab; label: string; icon: React.ReactNode }> = [
  { id: 'details', label: '单据信息', icon: <FileText size={14} /> },
  { id: 'pdf', label: '单据 PDF', icon: <FileText size={14} /> },
  { id: 'message', label: '报文信息', icon: <Code2 size={14} /> },
  { id: 'sign', label: '签字信息', icon: <PenLine size={14} /> },
  { id: 'picture', label: '图片信息', icon: <ImageIcon size={14} /> },
  { id: 'extraPicture', label: '附加图片信息', icon: <ImagePlus size={14} /> },
];

export const WorkQueryPage: React.FC = () => {
  const {
    settings,
    queryHistory,
    workQueryPreset,
    clearWorkQueryPreset,
    refreshQueryHistory,
    refreshLogs,
    sendToEditor,
    sendToReupload,
    sendToTableQuery,
    showToast,
  } = useAppStore();

  const [field, setField] = useState<QueryField>('caseNo');
  const [value, setValue] = useState<string>('');
  const [startMonth, setStartMonth] = useState<string>(currentYearMonth);
  const [endMonth, setEndMonth] = useState<string>(currentYearMonth);
  const [rangeMode, setRangeMode] = useState<boolean>(false);
  const [historyOpen, setHistoryOpen] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(false);
  const [works, setWorks] = useState<JsonRecord[]>([]);
  const [failures, setFailures] = useState<string[]>([]);
  const [selectedCaseNo, setSelectedCaseNo] = useState<string>('');
  const [pickedCases, setPickedCases] = useState<string[]>([]);
  const [subTab, setSubTab] = useState<WorkSubTab>('details');
  const [detailFilter, setDetailFilter] = useState<string>('');
  const [uploadModalOpen, setUploadModalOpen] = useState<boolean>(false);
  // 当前选中工单生命周期内已访问的子 Tab 集合（切换工单即自动重置释放，同单切 Tab 零重载）
  const [visitedByCase, setVisitedByCase] = useState<{
    caseNo: string;
    tabs: Set<WorkSubTab>;
  }>(() => ({
    caseNo: '',
    tabs: new Set<WorkSubTab>(['details']),
  }));

  const querySeqRef = useRef(0);
  const mountedRef = useRef(true);
  const casePicturesCacheRef = useRef<Map<string, JsonRecord[]>>(new Map());

  const getCachedCasePictures = useCallback(
    (targetCaseNo: string) => casePicturesCacheRef.current.get(targetCaseNo),
    [],
  );

  const handleCacheCasePictures = useCallback((targetCaseNo: string, rows: JsonRecord[]) => {
    if (!targetCaseNo) return;
    casePicturesCacheRef.current.set(targetCaseNo, rows);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      querySeqRef.current += 1;
    };
  }, []);

  const activeWork = useMemo<JsonRecord | null>(() => {
    if (!works.length) return null;
    return works.find((w) => String(w.caseNo ?? '').trim() === selectedCaseNo) ?? works[0];
  }, [works, selectedCaseNo]);

  const activeCaseNo = activeWork ? String(activeWork.caseNo ?? '').trim() : '';

  useEffect(() => {
    if (!activeCaseNo) return;
    setVisitedByCase((prev) => {
      if (prev.caseNo !== activeCaseNo) {
        return { caseNo: activeCaseNo, tabs: new Set<WorkSubTab>([subTab]) };
      }
      if (prev.tabs.has(subTab)) return prev;
      const next = new Set(prev.tabs);
      next.add(subTab);
      return { caseNo: activeCaseNo, tabs: next };
    });
  }, [activeCaseNo, subTab]);

  const visitedTabs = useMemo<ReadonlySet<WorkSubTab>>(() => {
    if (visitedByCase.caseNo === activeCaseNo) {
      if (visitedByCase.tabs.has(subTab)) return visitedByCase.tabs;
      const next = new Set(visitedByCase.tabs);
      next.add(subTab);
      return next;
    }
    return new Set<WorkSubTab>([subTab]);
  }, [activeCaseNo, subTab, visitedByCase]);

  const executeQuery = useCallback(
    async (override?: {
      field: QueryField;
      value: string;
      startMonth: string;
      endMonth: string;
      rangeMode: boolean;
    }) => {
      const qField = override?.field ?? field;
      const qVal = (override?.value ?? value).trim();
      const qStart = override?.startMonth ?? startMonth;
      const qEnd = override?.endMonth ?? endMonth;
      const qRange = override?.rangeMode ?? rangeMode;

      if (!qVal) {
        showToast(`请输入${fieldLabel(qField)}后再查询`, true);
        return;
      }

      const isCaseNo = qField === 'caseNo';
      if (!isCaseNo) {
        const rangeErr = validateMonthRange(qStart, qEnd, qRange);
        if (rangeErr) {
          showToast(rangeErr, true);
          return;
        }
      }

      const seq = ++querySeqRef.current;
      setLoading(true);
      setHistoryOpen(false);
      try {
        const res = await queryWorks({
          field: qField,
          value: qVal,
          startMonth: isCaseNo ? '' : qStart,
          endMonth: isCaseNo ? '' : qRange ? qEnd : qStart,
          rangeMode: isCaseNo ? false : qRange,
          recordHistory: true,
        });
        if (!mountedRef.current || seq !== querySeqRef.current) return;
        void refreshLogs();
        void refreshQueryHistory();
        casePicturesCacheRef.current.clear();
        setWorks(res.works);
        setFailures(res.failures);
        setPickedCases([]);
        if (res.works.length > 0) {
          setSelectedCaseNo(String(res.works[0].caseNo ?? '').trim());
          showToast(
            `查询完成 · 共 ${res.works.length} 份工单${res.failures.length ? `（${res.failures.length} 个月份失败）` : ''}`,
          );
        } else {
          setSelectedCaseNo('');
          showToast('未查询到匹配工单', true);
        }
      } catch (err) {
        if (!mountedRef.current || seq !== querySeqRef.current) return;
        showToast(`工单查询失败：${extractErrorMessage(err)}`, true);
      } finally {
        if (mountedRef.current && seq === querySeqRef.current) {
          setLoading(false);
        }
      }
    },
    [endMonth, field, rangeMode, refreshLogs, refreshQueryHistory, showToast, startMonth, value],
  );

  const handleRunQuery = useCallback(() => {
    void executeQuery(undefined);
  }, [executeQuery]);

  useEffect(() => {
    if (!workQueryPreset) return;
    const { field: nextField, value: nextValue, autoRun = true } = workQueryPreset;
    clearWorkQueryPreset();
    setField(nextField);
    setValue(nextValue);
    if (nextField !== 'caseNo') {
      const range = getRecentMonthsRange(3);
      setRangeMode(true);
      setStartMonth(range.startMonth);
      setEndMonth(range.endMonth);
      if (autoRun) {
        void executeQuery({
          field: nextField,
          value: nextValue,
          startMonth: range.startMonth,
          endMonth: range.endMonth,
          rangeMode: true,
        });
      }
    } else if (autoRun) {
      void executeQuery({
        field: nextField,
        value: nextValue,
        startMonth,
        endMonth,
        rangeMode: false,
      });
    }
  }, [workQueryPreset, clearWorkQueryPreset, endMonth, executeQuery, startMonth]);

  const handleApplyHistory = useCallback(
    (entry: QueryHistoryEntry) => {
      const sMonth = entry.startMonth || currentYearMonth();
      const eMonth = entry.endMonth || sMonth;
      setField(entry.field);
      setValue(entry.value);
      setStartMonth(sMonth);
      setEndMonth(eMonth);
      setRangeMode(entry.rangeMode);
      void executeQuery({
        field: entry.field,
        value: entry.value,
        startMonth: sMonth,
        endMonth: eMonth,
        rangeMode: entry.rangeMode,
      });
    },
    [executeQuery],
  );

  const handleDeleteHistory = useCallback(
    (e: React.MouseEvent, id: number) => {
      e.stopPropagation();
      void deleteQueryHistory(id)
        .then(() => refreshQueryHistory())
        .catch((err) => showToast(`删除历史失败：${extractErrorMessage(err)}`, true));
    },
    [refreshQueryHistory, showToast],
  );

  const handleQuickRange = useCallback((months: number) => {
    const range = getRecentMonthsRange(months);
    setRangeMode(true);
    setStartMonth(range.startMonth);
    setEndMonth(range.endMonth);
  }, []);

  const togglePickCase = useCallback(
    (caseNo: string) => {
      if (!caseNo) return;
      setPickedCases((prev) => {
        if (prev.includes(caseNo)) return prev.filter((item) => item !== caseNo);
        if (prev.length >= 2) {
          showToast('最多勾选 2 份工单送入新老单据比对修复', true);
          return prev;
        }
        return [...prev, caseNo];
      });
    },
    [showToast],
  );

  const handleClearPicked = useCallback(() => setPickedCases([]), []);

  const handleSendPickedToEditor = useCallback(() => {
    if (pickedCases.length !== 2) return;
    const [a, b] = pickedCases;
    const [oldCaseNo, newCaseNo] =
      a.length === b.length
        ? a <= b
          ? [a, b]
          : [b, a]
        : a.length < b.length
          ? [a, b]
          : [b, a];
    sendToEditor(oldCaseNo, newCaseNo);
  }, [pickedCases, sendToEditor]);

  const copyField = useCallback(
    (label: string, val: unknown) => {
      const text = String(val ?? '');
      if (!text || text === '—') return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}：${text.slice(0, 42)}`))
        .catch(() => showToast('复制失败', true));
    },
    [showToast],
  );

  const handleQuickQueryFromDetail = useCallback(
    (qField: QueryField, qVal: string) => {
      setField(qField);
      setValue(qVal);
      if (qField === 'caseNo') {
        void executeQuery({ field: qField, value: qVal, startMonth, endMonth, rangeMode: false });
      } else {
        const range = getRecentMonthsRange(3);
        setRangeMode(true);
        setStartMonth(range.startMonth);
        setEndMonth(range.endMonth);
        void executeQuery({
          field: qField,
          value: qVal,
          startMonth: range.startMonth,
          endMonth: range.endMonth,
          rangeMode: true,
        });
      }
    },
    [endMonth, executeQuery, startMonth],
  );

  const handleCloseUploadModal = useCallback(() => setUploadModalOpen(false), []);
  const handleOpenUploadModal = useCallback(() => setUploadModalOpen(true), []);

  const targetBucket = activeWork
    ? settings.bucket.trim() ||
      (activeWork.regionCode ? `receipt${String(activeWork.regionCode)}` : '—')
    : '—';

  return (
    <div className="work-split">
      <WorkOrderSidebar
        field={field}
        value={value}
        startMonth={startMonth}
        endMonth={endMonth}
        rangeMode={rangeMode}
        historyOpen={historyOpen}
        loading={loading}
        works={works}
        failures={failures}
        activeCaseNo={activeCaseNo}
        pickedCases={pickedCases}
        queryHistory={queryHistory}
        onFieldChange={setField}
        onValueChange={setValue}
        onStartMonthChange={setStartMonth}
        onEndMonthChange={setEndMonth}
        onRangeModeChange={setRangeMode}
        onQuickRange={handleQuickRange}
        onHistoryOpenChange={setHistoryOpen}
        onExecuteQuery={handleRunQuery}
        onApplyHistory={handleApplyHistory}
        onDeleteHistory={handleDeleteHistory}
        onSelectCase={setSelectedCaseNo}
        onTogglePickCase={togglePickCase}
        onClearPicked={handleClearPicked}
        onSendPickedToEditor={handleSendPickedToEditor}
        onCopyField={copyField}
        onSendToEditor={sendToEditor}
        onSendToReupload={sendToReupload}
        onSendToTableQuery={sendToTableQuery}
      />

      <section className="work-main">
        <div className="sec-tabs">
          {SUB_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`sec-tab ${subTab === tab.id ? 'active' : ''}`}
              onClick={() => setSubTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}

          {activeWork && (
            <div className="sec-right">
              <Button
                size="small"
                icon={<CloudUpload size={13} />}
                onClick={() =>
                  sendToReupload({
                    region: String(activeWork.regionCode ?? '').trim() || undefined,
                    crmId:
                      String(activeWork.crmId ?? activeWork.sysAccept ?? '').trim() || undefined,
                  })
                }
              >
                甩单补传
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<Upload size={13} />}
                onClick={() => {
                  setSubTab('pdf');
                  setUploadModalOpen(true);
                }}
              >
                上传修复件
              </Button>
            </div>
          )}
        </div>

        {!activeWork ? (
          <div
            className="sec-body"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <div className="glass-card" style={{ maxWidth: 460, textAlign: 'center', padding: 28 }}>
              <div className="tc-ico" style={{ margin: '0 auto 12px' }}>
                <Search size={17} />
              </div>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: 'var(--ink)' }}>
                工单核查与影像报文审验台
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6, lineHeight: 1.7 }}>
                在左侧输入单据号、手机号或受理流水（支持「近 3 个月 / 近 6 个月 / 近 1 年」一键跨月）进行查询，选中工单即可在此查看详情、PDF、逐层专注报文及签字图片。
              </div>
            </div>
          </div>
        ) : (
          <React.Fragment key={activeCaseNo}>
            {visitedTabs.has('details') && (
              <div
                className="sec-fill"
                style={subTab === 'details' ? undefined : { display: 'none' }}
              >
                <WorkOrderDetailTab
                  activeWork={activeWork}
                  activeCaseNo={activeCaseNo}
                  targetBucket={targetBucket}
                  detailFilter={detailFilter}
                  onDetailFilterChange={setDetailFilter}
                  onCopyField={copyField}
                  onQuickQuery={handleQuickQueryFromDetail}
                  onSendToTableQuery={sendToTableQuery}
                />
              </div>
            )}
            {visitedTabs.has('pdf') && (
              <div
                className="sec-fill"
                style={subTab === 'pdf' ? undefined : { display: 'none' }}
              >
                <WorkPdfPanel
                  work={activeWork}
                  isActiveTab={subTab === 'pdf'}
                  uploadModalOpen={uploadModalOpen}
                  onCloseUploadModal={handleCloseUploadModal}
                  onOpenUploadModal={handleOpenUploadModal}
                />
              </div>
            )}
            {visitedTabs.has('message') && (
              <div
                className="sec-fill"
                style={subTab === 'message' ? undefined : { display: 'none' }}
              >
                <WorkMessagePanel work={activeWork} />
              </div>
            )}
            {visitedTabs.has('sign') && (
              <div
                className="sec-fill"
                style={subTab === 'sign' ? undefined : { display: 'none' }}
              >
                <WorkGalleryPanel work={activeWork} category="sign" />
              </div>
            )}
            {visitedTabs.has('picture') && (
              <div
                className="sec-fill"
                style={subTab === 'picture' ? undefined : { display: 'none' }}
              >
                <WorkGalleryPanel
                  work={activeWork}
                  category="picture"
                  getCachedCasePictures={getCachedCasePictures}
                  onCacheCasePictures={handleCacheCasePictures}
                />
              </div>
            )}
            {visitedTabs.has('extraPicture') && (
              <div
                className="sec-fill"
                style={subTab === 'extraPicture' ? undefined : { display: 'none' }}
              >
                <WorkGalleryPanel
                  work={activeWork}
                  category="extraPicture"
                  getCachedCasePictures={getCachedCasePictures}
                  onCacheCasePictures={handleCacheCasePictures}
                />
              </div>
            )}
          </React.Fragment>
        )}
      </section>
    </div>
  );
};

export default WorkQueryPage;
