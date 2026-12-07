import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  Input,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import {
  CloudUpload,
  Code2,
  Copy,
  Eye,
  KeyRound,
  Lock,
  Search,
  Table2,
  Unlock,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { useAppStore } from '../../store/appStore';
import { decryptInterResult, extractErrorMessage, queryTable } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import type { JsonRecord, TableKind } from '../../types/ipc';
import { TABLE_SPECS, TableRowDetailDrawer } from './TableRowDetailDrawer';

interface IndexedRow extends JsonRecord {
  _rowIndex: number;
}

function currentYearMonth(): string {
  return dayjs().format('YYYY-MM');
}

export const TableQueryPage: React.FC = () => {
  const {
    tableQueryPreset,
    clearTableQueryPreset,
    sendToWorkQuery,
    sendToReupload,
    refreshLogs,
    showToast,
  } = useAppStore();
  const { showContextMenu } = useContextMenu();

  const [activeTable, setActiveTable] = useState<TableKind>('woinfo');
  const [caseNo, setCaseNo] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [opMonth, setOpMonth] = useState(currentYearMonth);
  const [interUrl, setInterUrl] = useState('');
  const [retCode, setRetCode] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawRows, setRawRows] = useState<JsonRecord[]>([]);
  const [decryptedRows, setDecryptedRows] = useState<JsonRecord[] | null>(null);
  const [decryptFailures, setDecryptFailures] = useState<number>(0);
  const [showDecrypted, setShowDecrypted] = useState<boolean>(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedRowIdx, setSelectedRowIdx] = useState<number>(0);

  const [sm4Key, setSm4Key] = useState('');
  const [decrypting, setDecrypting] = useState(false);

  const querySeqRef = useRef(0);
  const decryptSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      querySeqRef.current += 1;
      decryptSeqRef.current += 1;
    };
  }, []);

  const spec = useMemo(
    () => TABLE_SPECS.find((t) => t.id === activeTable) ?? TABLE_SPECS[0],
    [activeTable]
  );

  const displayRows = useMemo(
    () => (activeTable === 'interResult' && showDecrypted && decryptedRows ? decryptedRows : rawRows),
    [activeTable, decryptedRows, rawRows, showDecrypted]
  );

  const indexedRows = useMemo<IndexedRow[]>(
    () => displayRows.map((row, idx) => ({ ...row, _rowIndex: idx })),
    [displayRows]
  );

  const fieldNames = useMemo(() => {
    if (!displayRows.length) return spec.preferredCols;
    const keySet = new Set<string>();
    const ordered: string[] = [];
    for (const col of spec.preferredCols) {
      if (displayRows.some((r) => col in r)) {
        keySet.add(col);
        ordered.push(col);
      }
    }
    for (const row of displayRows.slice(0, 20)) {
      for (const k of Object.keys(row)) {
        if (!keySet.has(k)) {
          keySet.add(k);
          ordered.push(k);
        }
      }
    }
    return ordered;
  }, [displayRows, spec.preferredCols]);

  const selectedRow = displayRows[selectedRowIdx] ?? null;
  const sm4ByteLen = useMemo(() => new TextEncoder().encode(sm4Key).length, [sm4Key]);

  const handleSwitchTable = (next: TableKind) => {
    querySeqRef.current += 1;
    decryptSeqRef.current += 1;
    setActiveTable(next);
    setLoading(false);
    setDecrypting(false);
    setRawRows([]);
    setDecryptedRows(null);
    setShowDecrypted(false);
    setDecryptFailures(0);
    setSelectedRowIdx(0);
    setDrawerOpen(false);
    setError(null);
  };

  const handleQuery = useCallback(async (override?: {
    table: TableKind;
    caseNo?: string;
    acceptance?: string;
    opMonth?: string;
    interUrl?: string;
    retCode?: string;
  }) => {
    setError(null);
    const targetTable = override?.table ?? activeTable;
    const targetSpec = TABLE_SPECS.find((t) => t.id === targetTable) ?? TABLE_SPECS[0];
    const trimmedCase = (override?.caseNo ?? caseNo).trim();
    const trimmedAccept = (override?.acceptance ?? acceptance).trim();
    const trimmedMonth = (override?.opMonth ?? opMonth).trim();
    const trimmedInterUrl = (override?.interUrl ?? interUrl).trim();
    const trimmedRetCode = (override?.retCode ?? retCode).trim();

    if (targetTable === 'interResult' && !trimmedCase && !trimmedAccept) {
      setError('接口结果表查询请填写单据号或受理流水，避免整月扫描');
      return;
    }
    if (!trimmedCase && !trimmedAccept && !trimmedMonth) {
      setError('请至少填写一个查询条件');
      return;
    }
    if (!trimmedCase && trimmedAccept && !trimmedMonth) {
      setError('按受理流水查询请选择业务月份（YYYY-MM）');
      return;
    }

    const seq = ++querySeqRef.current;
    decryptSeqRef.current += 1;
    setDecrypting(false);
    setLoading(true);
    try {
      const rows = await queryTable({
        table: targetTable,
        caseNo: trimmedCase || undefined,
        sysAccept: targetTable === 'wopicinfo' ? undefined : trimmedAccept || undefined,
        picSeq: targetTable === 'wopicinfo' ? trimmedAccept || undefined : undefined,
        opMonth: trimmedMonth || undefined,
        interUrl: targetTable === 'interResult' ? trimmedInterUrl || undefined : undefined,
        retCode: targetTable === 'interResult' ? trimmedRetCode || undefined : undefined,
      });
      if (!mountedRef.current || seq !== querySeqRef.current) return;
      void refreshLogs();
      setRawRows(rows);
      setDecryptedRows(null);
      setShowDecrypted(false);
      setDecryptFailures(0);
      setSelectedRowIdx(0);
      setDrawerOpen(false);
      showToast(`${targetSpec.tableName} 查询完成 · 共 ${rows.length} 条记录`);
    } catch (err) {
      if (!mountedRef.current || seq !== querySeqRef.current) return;
      const msg = extractErrorMessage(err);
      setError(msg);
      showToast(`表查询失败：${msg}`, true);
    } finally {
      if (mountedRef.current && seq === querySeqRef.current) {
        setLoading(false);
      }
    }
  }, [acceptance, activeTable, caseNo, interUrl, opMonth, refreshLogs, retCode, showToast]);

  useEffect(() => {
    if (!tableQueryPreset) return;
    const preset = tableQueryPreset;
    clearTableQueryPreset();
    setActiveTable(preset.table);
    const nextCase = preset.caseNo ?? '';
    const nextAccept = preset.acceptance ?? '';
    const nextMonth = preset.opMonth ?? currentYearMonth();
    setCaseNo(nextCase);
    setAcceptance(nextAccept);
    setOpMonth(nextMonth);
    setInterUrl('');
    setRetCode('');
    if (preset.autoRun !== false) {
      void handleQuery({
        table: preset.table,
        caseNo: nextCase,
        acceptance: nextAccept,
        opMonth: nextMonth,
        interUrl: '',
        retCode: '',
      });
    }
  }, [tableQueryPreset, clearTableQueryPreset, handleQuery]);

  const handleDecryptSm4 = async () => {
    if (activeTable !== 'interResult') return;
    if (showDecrypted) {
      setShowDecrypted(false);
      showToast('已切回原始密文展示');
      return;
    }
    if (!rawRows.length) {
      showToast('请先查询出 SYS_INTER_RESULT 记录再解密', true);
      return;
    }
    if (sm4ByteLen !== 16) {
      showToast(`SM4 密钥必须为 16 字节 UTF-8（当前 ${sm4ByteLen} 字节）`, true);
      return;
    }

    const dSeq = ++decryptSeqRef.current;
    const qSeq = querySeqRef.current;
    setDecrypting(true);
    setError(null);
    try {
      const res = await decryptInterResult(rawRows, sm4Key);
      if (!mountedRef.current || dSeq !== decryptSeqRef.current || qSeq !== querySeqRef.current) {
        return;
      }
      setDecryptedRows(res.rows);
      setDecryptFailures(res.failures);
      setShowDecrypted(true);
      showToast(
        res.failures > 0
          ? `SM4 解密完成（${res.failures} 个字段未能解密，已保留原文）`
          : '已调用原生 SM4 ECB/PKCS7 解密 retMsg / retDetail / paramInt'
      );
    } catch (err) {
      if (!mountedRef.current || dSeq !== decryptSeqRef.current || qSeq !== querySeqRef.current) {
        return;
      }
      const msg = extractErrorMessage(err);
      setError(msg);
      showToast(`SM4 解密失败：${msg}`, true);
    } finally {
      if (mountedRef.current && dSeq === decryptSeqRef.current) {
        setDecrypting(false);
      }
    }
  };

  const copyText = useCallback(
    (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast('复制失败', true));
    },
    [showToast],
  );

  const copySelectedJson = useCallback(() => {
    if (!selectedRow) return;
    copyText(JSON.stringify(selectedRow, null, 2), '选中行完整 JSON');
  }, [copyText, selectedRow]);

  const handleCloseDrawer = useCallback(() => setDrawerOpen(false), []);

  const tableColumns: TableColumnsType<IndexedRow> = useMemo(
    () => [
      {
        title: '#',
        dataIndex: '_rowIndex',
        key: '_rowIndex',
        width: 56,
        fixed: 'left',
        align: 'center',
        render: (idx: number) => (
          <span className="mono" style={{ color: 'var(--faint)', fontSize: 11.5 }}>
            {idx + 1}
          </span>
        ),
      },
      ...fieldNames.map((field) => ({
        title: <span className="mono">{field}</span>,
        dataIndex: field,
        key: field,
        width: field === 'paramInt' || field === 'retMsg' || field === 'picPath' ? 240 : 170,
        ellipsis: { showTitle: false },
        render: (rawVal: unknown) => {
          const txt =
            rawVal === null || rawVal === undefined
              ? '—'
              : typeof rawVal === 'object'
                ? JSON.stringify(rawVal)
                : String(rawVal);
          return (
            <Tooltip title={txt.length > 24 ? txt.slice(0, 600) : undefined}>
              <span className="mono" style={{ fontSize: 12 }}>
                {txt}
              </span>
            </Tooltip>
          );
        },
      })),
      {
        title: '操作',
        key: '_action',
        width: 96,
        fixed: 'right',
        render: (_, rec) => (
          <Button
            size="small"
            type="link"
            style={{ padding: 0 }}
            icon={<Eye size={13} />}
            onClick={(e) => {
              e.stopPropagation();
              setSelectedRowIdx(rec._rowIndex);
              setDrawerOpen(true);
            }}
          >
            JSON
          </Button>
        ),
      },
    ],
    [fieldNames]
  );

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '14px 20px' }}>
      <div style={{ maxWidth: 1480, width: '100%', flex: 1, minHeight: 0, margin: '0 auto', display: 'flex', flexDirection: 'column' }}>
        <Card
          className="v4-card"
          style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '8px 16px 14px' } }}
        >
          <Tabs
            activeKey={activeTable}
            onChange={(k) => handleSwitchTable(k as TableKind)}
            tabBarExtraContent={
              <Tag color="blue" className="mono" style={{ marginInlineEnd: 0 }}>
                {spec.endpoint}
              </Tag>
            }
            items={TABLE_SPECS.map((t) => ({
              key: t.id,
              label: (
                <Space size={6}>
                  <Table2 size={14} />
                  <span>{t.label}</span>
                </Space>
              ),
            }))}
          />

          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12, overflow: 'hidden' }}>
            <Space size={8} wrap>
              <Input
                className="mono"
                allowClear
                style={{ width: 210 }}
                value={caseNo}
                onChange={(e) => setCaseNo(e.target.value)}
                onPressEnter={() => void handleQuery()}
                placeholder="单据号 caseNo"
              />
              <Input
                className="mono"
                allowClear
                style={{ width: 210 }}
                value={acceptance}
                onChange={(e) => setAcceptance(e.target.value)}
                onPressEnter={() => void handleQuery()}
                placeholder={
                  activeTable === 'wopicinfo' ? '图片流水 picSeq' : '受理流水 sysAccept'
                }
              />
              <DatePicker
                picker="month"
                allowClear
                style={{ width: 150 }}
                placeholder="业务月份"
                value={opMonth ? dayjs(opMonth, 'YYYY-MM') : null}
                onChange={(d: Dayjs | null) => setOpMonth(d ? d.format('YYYY-MM') : '')}
              />

              {activeTable === 'interResult' && (
                <>
                  <Input
                    className="mono"
                    allowClear
                    style={{ width: 200 }}
                    value={interUrl}
                    onChange={(e) => setInterUrl(e.target.value)}
                    onPressEnter={() => void handleQuery()}
                    placeholder="接口标识 interUrl（可选）"
                  />
                  <Input
                    className="mono"
                    allowClear
                    style={{ width: 120 }}
                    value={retCode}
                    onChange={(e) => setRetCode(e.target.value)}
                    onPressEnter={() => void handleQuery()}
                    placeholder="返回码"
                  />
                </>
              )}

              <Button
                type="primary"
                loading={loading}
                icon={<Search size={14} />}
                onClick={() => void handleQuery()}
              >
                执行查询
              </Button>
            </Space>

            {activeTable === 'interResult' && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  padding: '9px 12px',
                  borderRadius: 10,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--line)',
                }}
              >
                <Space size={6}>
                  <KeyRound size={14} style={{ color: 'var(--accent)' }} />
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink)' }}>
                    SM4 解密密钥
                  </span>
                </Space>
                <Input.Password
                  size="small"
                  className="mono"
                  style={{ width: 240 }}
                  value={sm4Key}
                  onChange={(e) => setSm4Key(e.target.value)}
                  placeholder="输入 16 字节 SM4 密钥…"
                />
                <Tag
                  color={sm4ByteLen === 16 ? 'success' : sm4ByteLen > 0 ? 'warning' : 'default'}
                  className="mono"
                  style={{ marginInlineEnd: 0 }}
                >
                  {sm4ByteLen} / 16 字节
                </Tag>
                <Button
                  size="small"
                  type={showDecrypted ? 'primary' : 'default'}
                  loading={decrypting}
                  disabled={rawRows.length === 0}
                  icon={showDecrypted ? <Unlock size={13} /> : <Lock size={13} />}
                  onClick={() => void handleDecryptSm4()}
                >
                  {showDecrypted ? '已解密（点击切回密文）' : '一键 SM4 解密'}
                </Button>
                {showDecrypted && decryptFailures > 0 && (
                  <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                    未解密字段 {decryptFailures} 处
                  </Tag>
                )}
              </div>
            )}

            {error && (
              <Alert
                type="error"
                showIcon
                closable={{ onClose: () => setError(null) }}
                title={error}
              />
            )}

            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
              <Table<IndexedRow>
                size="small"
                loading={loading}
                rowKey="_rowIndex"
                columns={tableColumns}
                dataSource={indexedRows}
                pagination={{
                  defaultPageSize: 50,
                  showSizeChanger: true,
                  pageSizeOptions: [50, 100, 200],
                  showQuickJumper: true,
                  showTotal: (t) => `共 ${t} 条`,
                }}
                scroll={{
                  x: 'max-content',
                  y: activeTable === 'interResult' ? 'max(180px, calc(100vh - 415px))' : 'max(200px, calc(100vh - 340px))',
                }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无查询数据，请填写条件后点击「执行查询」；点击任意行可弹出 Drawer 检视完整 JSON"
                  />
                ),
              }}
              onRow={(rec) => ({
                onClick: () => {
                  setSelectedRowIdx(rec._rowIndex);
                  setDrawerOpen(true);
                },
                onContextMenu: (e) => {
                  const rowObj = displayRows[rec._rowIndex] ?? rec;
                  const rowCaseNo = String(rowObj.caseNo ?? '').trim();
                  const rowAccept = String(rowObj.sysAccept ?? '').trim();
                  const rowPicSeq = String(rowObj.picSeq ?? '').trim();
                  const rowRegion = String(rowObj.regionCode ?? '').trim();
                  const rowCrmId = String(rowObj.crmId ?? rowObj.sysAccept ?? '').trim();
                  const td = (e.target as HTMLElement | null)?.closest('td');
                  const cellText = td?.textContent?.trim() ?? '';

                  setSelectedRowIdx(rec._rowIndex);
                  showContextMenu(e, [
                    { type: 'header', label: `${spec.tableName} · 第 ${rec._rowIndex + 1} 行` },
                    {
                      key: 'open-json',
                      label: '查看完整 JSON 详情',
                      icon: <Eye size={13} />,
                      onClick: () => {
                        setSelectedRowIdx(rec._rowIndex);
                        setDrawerOpen(true);
                      },
                    },
                    {
                      key: 'copy-json',
                      label: '复制本行完整 JSON',
                      icon: <Code2 size={13} />,
                      onClick: () => copyText(JSON.stringify(rowObj, null, 2), '本行完整 JSON'),
                    },
                    cellText && cellText !== '—' && cellText !== 'JSON'
                      ? {
                          key: 'copy-cell',
                          label: `复制单元格内容 (${cellText.length > 16 ? `${cellText.slice(0, 14)}…` : cellText})`,
                          icon: <Copy size={13} />,
                          onClick: () => copyText(cellText, '单元格内容'),
                        }
                      : null,
                    { type: 'divider' },
                    rowCaseNo
                      ? {
                          key: 'copy-case',
                          label: `复制单据号 (${rowCaseNo})`,
                          icon: <Copy size={13} />,
                          onClick: () => copyText(rowCaseNo, '单据号'),
                        }
                      : null,
                    rowAccept
                      ? {
                          key: 'copy-accept',
                          label: '复制受理流水 (sysAccept)',
                          icon: <Copy size={13} />,
                          onClick: () => copyText(rowAccept, '受理流水'),
                        }
                      : null,
                    rowPicSeq
                      ? {
                          key: 'copy-seq',
                          label: '复制图片流水 (picSeq)',
                          icon: <Copy size={13} />,
                          onClick: () => copyText(rowPicSeq, '图片流水'),
                        }
                      : null,
                    { type: 'divider' },
                    rowCaseNo
                      ? {
                          key: 'go-work',
                          label: '在「工单核查」中查看此单',
                          icon: <Search size={13} />,
                          onClick: () => sendToWorkQuery('caseNo', rowCaseNo, true),
                        }
                      : rowAccept
                        ? {
                            key: 'go-work-accept',
                            label: '在「工单核查」按受理流水查',
                            icon: <Search size={13} />,
                            onClick: () => sendToWorkQuery('sysAccept', rowAccept, true),
                          }
                        : null,
                    rowPicSeq || rowCrmId
                      ? {
                          key: 'go-reupload',
                          label: '携参跳转「业务补传中心」',
                          icon: <CloudUpload size={13} />,
                          onClick: () =>
                            sendToReupload({
                              region: rowRegion || undefined,
                              picSeq: rowPicSeq || undefined,
                              crmId: rowCrmId || undefined,
                            }),
                        }
                      : null,
                    activeTable === 'interResult'
                      ? {
                          key: 'sm4-toggle',
                          label: showDecrypted ? '切回 SM4 原始密文' : '一键 SM4 解密结果',
                          icon: showDecrypted ? <Lock size={13} /> : <Unlock size={13} />,
                          onClick: () => void handleDecryptSm4(),
                        }
                      : null,
                  ]);
                },
                style: {
                  cursor: 'pointer',
                  background:
                    drawerOpen && rec._rowIndex === selectedRowIdx
                      ? 'var(--accent-soft)'
                      : undefined,
                },
              })}
            />
            </div>
          </div>
        </Card>
      </div>

      <TableRowDetailDrawer
        open={drawerOpen}
        tableName={spec.tableName}
        rowIndex={selectedRowIdx}
        totalRows={displayRows.length}
        row={selectedRow}
        onClose={handleCloseDrawer}
        onCopy={copySelectedJson}
      />
    </div>
  );
};

export default TableQueryPage;
