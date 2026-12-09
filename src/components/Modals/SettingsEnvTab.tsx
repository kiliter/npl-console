import React, { useCallback, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Col,
  Form,
  Input,
  Popconfirm,
  Row,
  Space,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import { CheckCircle2, Copy, CopyPlus, Edit3, Palette, Plus, Trash2 } from 'lucide-react';
import { inferEnvRiskLevel } from '../../store/appStore';
import { APP_THEMES, getEnvRiskTagColor } from '../../constants/theme';
import { copyTextToClipboard } from '../../lib/ipc';
import { useContextMenu } from '../ContextMenu';
import { AppDataTable } from '../Table/AppDataTable';
import type { ConnectionSettings, EnvironmentConfig, ThemeId } from '../../types/ipc';
import { SettingsEnvFormModal } from './SettingsEnvFormModal';

interface EnvTableRow extends EnvironmentConfig {
  _idx: number;
}

const THEME_META = APP_THEMES.map((t) => ({
  id: t.id,
  name: t.name.split(' · ')[1] ?? t.name,
  desc: t.desc,
  bg: t.colors?.[0] ?? '#f4f7fb',
  accent: t.swatch,
  accent2: t.id === 'swiss-archival' ? '#c8372d' : '#06b6d4',
}));

interface SettingsEnvTabProps {
  draft: ConnectionSettings;
  setDraft: React.Dispatch<React.SetStateAction<ConnectionSettings>>;
  onSelectTheme: (theme: ThemeId) => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const SettingsEnvTab: React.FC<SettingsEnvTabProps> = React.memo(
  ({ draft, setDraft, onSelectTheme, showToast }) => {
    const [envModalOpen, setEnvModalOpen] = useState(false);
    const [editingEnvIdx, setEditingEnvIdx] = useState<number | null>(null);
    const [envModalInitial, setEnvModalInitial] = useState<EnvironmentConfig>({
      name: '',
      baseUrl: 'http://',
      webBaseUrl: '',
    });
    const [envForm] = Form.useForm<EnvironmentConfig>();
    const { showContextMenu } = useContextMenu();

    const copyText = useCallback(
      (text: string, label: string) => {
        if (!text) return;
        void copyTextToClipboard(text)
          .then(() => showToast(`已复制${label}`))
          .catch(() => showToast(`复制${label}失败`, true));
      },
      [showToast]
    );

    const handleCloneEnv = useCallback(
      (row: EnvTableRow) => {
        setDraft((prev) => {
          let candidate = `${row.name} 副本`;
          let n = 2;
          while (prev.environments.some((item) => item.name.trim() === candidate)) {
            candidate = `${row.name} 副本 ${n++}`;
          }
          return {
            ...prev,
            environments: [
              ...prev.environments,
              { name: candidate, baseUrl: row.baseUrl, webBaseUrl: row.webBaseUrl },
            ],
          };
        });
        showToast(`已克隆环境「${row.name}」`);
      },
      [setDraft, showToast]
    );

    const envRows: EnvTableRow[] = useMemo(
      () => draft.environments.map((e, idx) => ({ ...e, _idx: idx })),
      [draft.environments]
    );

    const openAddEnvModal = useCallback(() => {
      setEditingEnvIdx(null);
      setEnvModalInitial({
        name: `新环境 ${draft.environments.length + 1}`,
        baseUrl: 'http://',
        webBaseUrl: '',
      });
      setEnvModalOpen(true);
    }, [draft.environments.length]);

    const openEditEnvModal = useCallback((row: EnvTableRow) => {
      setEditingEnvIdx(row._idx);
      setEnvModalInitial({
        name: row.name,
        baseUrl: row.baseUrl,
        webBaseUrl: row.webBaseUrl,
      });
      setEnvModalOpen(true);
    }, []);

    const handleConfirmEnvModal = async () => {
      try {
        const values = await envForm.validateFields();
        const cleanName = values.name.trim();
        const cleanBase = values.baseUrl.trim().replace(/\/+$/, '');
        const cleanWeb = (values.webBaseUrl || '').trim().replace(/\/+$/, '');

        const duplicate = draft.environments.some(
          (item, idx) => item.name.trim() === cleanName && idx !== editingEnvIdx
        );
        if (duplicate) {
          envForm.setFields([{ name: 'name', errors: [`环境名称「${cleanName}」已存在`] }]);
          return;
        }

        setDraft((prev) => {
          if (editingEnvIdx === null) {
            return {
              ...prev,
              environments: [
                ...prev.environments,
                { name: cleanName, baseUrl: cleanBase, webBaseUrl: cleanWeb },
              ],
            };
          }
          return {
            ...prev,
            environments: prev.environments.map((item, idx) =>
              idx === editingEnvIdx
                ? { ...item, name: cleanName, baseUrl: cleanBase, webBaseUrl: cleanWeb }
                : item
            ),
          };
        });
        setEnvModalOpen(false);
      } catch {
        // Form 校验提示已展示
      }
    };

    const handleRemoveEnv = useCallback(
      (idx: number) => {
        if (draft.environments.length <= 1) {
          showToast('至少保留一个后台环境配置', true);
          return;
        }
        setDraft((prev) => {
          const nextEnvs = prev.environments.filter((_, i) => i !== idx);
          let nextActive = prev.active;
          if (idx === prev.active) {
            nextActive = Math.max(0, idx - 1);
          } else if (idx < prev.active) {
            nextActive = Math.max(0, prev.active - 1);
          }
          return {
            ...prev,
            environments: nextEnvs,
            active: Math.min(nextActive, nextEnvs.length - 1),
          };
        });
      },
      [draft.environments.length, setDraft, showToast]
    );

    const envColumns: TableColumnsType<EnvTableRow> = useMemo(
      () => [
        {
          title: '状态',
          key: 'status',
          width: 92,
          render: (_, row) => {
            const isActive = draft.active === row._idx;
            return isActive ? (
              <Tag color="blue" style={{ marginInlineEnd: 0, fontWeight: 700 }}>
                当前环境
              </Tag>
            ) : (
              <Button
                size="small"
                type="link"
                style={{ padding: 0, fontSize: 12 }}
                onClick={() => setDraft((prev) => ({ ...prev, active: row._idx }))}
              >
                设为当前
              </Button>
            );
          },
        },
        {
          title: '环境名称',
          dataIndex: 'name',
          key: 'name',
          width: 158,
          ellipsis: { showTitle: false },
          render: (val: string, row) => {
            const lvl = inferEnvRiskLevel(row);
            const tagColor = getEnvRiskTagColor(lvl);
            const tagTxt = lvl === 'test' ? '测试' : lvl === 'gray' ? '灰度' : '生产';
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <Tag color={tagColor} style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                  {tagTxt}
                </Tag>
                <Tooltip title={val}>
                  <span
                    style={{
                      fontWeight: 700,
                      color: 'var(--ink)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {val}
                  </span>
                </Tooltip>
              </div>
            );
          },
        },
        {
          title: '服务基址 (baseUrl)',
          dataIndex: 'baseUrl',
          key: 'baseUrl',
          ellipsis: { showTitle: false },
          render: (val: string) => (
            <Tooltip title={val}>
              <span className="mono" style={{ fontSize: 12 }}>
                {val}
              </span>
            </Tooltip>
          ),
        },
        {
          title: 'Web 地址 (日志用)',
          dataIndex: 'webBaseUrl',
          key: 'webBaseUrl',
          width: 148,
          ellipsis: { showTitle: false },
          render: (val: string) =>
            val ? (
              <Tooltip title={val}>
                <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {val}
                </span>
              </Tooltip>
            ) : (
              <span style={{ color: 'var(--faint)' }}>—</span>
            ),
        },
        {
          title: '操作',
          key: 'actions',
          width: 106,
          render: (_, row) => (
            <Space size={2}>
              <Button
                size="small"
                type="text"
                icon={<Edit3 size={13} />}
                onClick={() => openEditEnvModal(row)}
              >
                编辑
              </Button>
              <Popconfirm
                title="确认删除该环境？"
                okText="删除"
                cancelText="取消"
                onConfirm={() => handleRemoveEnv(row._idx)}
                disabled={draft.environments.length <= 1}
              >
                <Button
                  size="small"
                  type="text"
                  danger
                  disabled={draft.environments.length <= 1}
                  icon={<Trash2 size={13} />}
                />
              </Popconfirm>
            </Space>
          ),
        },
      ],
      [draft.active, draft.environments.length, handleRemoveEnv, openEditEnvModal, setDraft]
    );

    const handleRowContextMenu = useCallback(
      (row: EnvTableRow, _idx: number, e: React.MouseEvent<HTMLElement>) => {
        const isActive = draft.active === row._idx;
        showContextMenu(e, [
          { type: 'header', label: row.name },
          {
            key: 'activate',
            label: isActive ? '已是当前环境' : '设为当前环境',
            icon: <CheckCircle2 size={13} />,
            disabled: isActive,
            onClick: () => setDraft((prev) => ({ ...prev, active: row._idx })),
          },
          {
            key: 'edit',
            label: '编辑环境配置',
            icon: <Edit3 size={13} />,
            onClick: () => openEditEnvModal(row),
          },
          {
            key: 'clone',
            label: '克隆为新环境',
            icon: <CopyPlus size={13} />,
            onClick: () => handleCloneEnv(row),
          },
          { type: 'divider' },
          {
            key: 'copy-base',
            label: '复制服务基址 (baseUrl)',
            icon: <Copy size={13} />,
            disabled: !row.baseUrl,
            onClick: () => copyText(row.baseUrl, '服务基址'),
          },
          {
            key: 'copy-web',
            label: '复制 Web 地址 (webBaseUrl)',
            icon: <Copy size={13} />,
            disabled: !row.webBaseUrl,
            onClick: () => copyText(row.webBaseUrl, 'Web 地址'),
          },
          { type: 'divider' },
          {
            key: 'delete',
            label: '删除该环境',
            icon: <Trash2 size={13} />,
            danger: true,
            disabled: draft.environments.length <= 1,
            onClick: () => handleRemoveEnv(row._idx),
          },
        ]);
      },
      [
        copyText,
        draft.active,
        draft.environments.length,
        handleCloneEnv,
        handleRemoveEnv,
        openEditEnvModal,
        setDraft,
        showContextMenu,
      ],
    );

    return (
      <>
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          <Card
            size="small"
            className="v4-card"
            title="后台环境列表"
            extra={
              <Button
                size="small"
                type="primary"
                icon={<Plus size={13} />}
                onClick={openAddEnvModal}
              >
                新增环境
              </Button>
            }
          >
            <AppDataTable<EnvTableRow>
              rowKey="_idx"
              tableLayout="fixed"
              columns={envColumns}
              dataSource={envRows}
              pagination={false}
              selectedRowKey={draft.active}
              onRowContextMenu={handleRowContextMenu}
            />
          </Card>

          <Card size="small" className="v4-card" title="JWT 身份与 OBS 全局参数">
            <Form layout="vertical" size="middle">
              <Row gutter={12}>
                <Col span={12}>
                  <Form.Item label="JWT 工号 (loginNo)" required style={{ marginBottom: 10 }}>
                    <Input
                      className="mono"
                      value={draft.loginNo}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, loginNo: e.target.value }))
                      }
                      placeholder="例如 nj_ops_admin"
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item label="JWT 渠道 (channel)" required style={{ marginBottom: 10 }}>
                    <Input
                      className="mono"
                      value={draft.channel}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, channel: e.target.value }))
                      }
                      placeholder="例如 NPL_MAINT"
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    label="OBS 桶覆盖（留空按 receipt{regionCode}）"
                    style={{ marginBottom: 0 }}
                  >
                    <Input
                      className="mono"
                      value={draft.bucket}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, bucket: e.target.value }))
                      }
                      placeholder="留空按 receipt{regionCode} 自动推导"
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item label="GitHub 更新代理（可选）" style={{ marginBottom: 0 }}>
                    <Input
                      className="mono"
                      value={draft.githubProxy}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, githubProxy: e.target.value }))
                      }
                      placeholder="https://mirror.example.com/"
                    />
                  </Form.Item>
                </Col>
              </Row>
            </Form>
          </Card>

          <Card
            size="small"
            className="v4-card"
            title={
              <Space size={6}>
                <Palette size={14} style={{ color: 'var(--accent)' }} />
                <span>亮色系视觉主题（全亮色高对比体系）</span>
              </Space>
            }
          >
            <Row gutter={10}>
              {THEME_META.map((item) => {
                const active = draft.theme === item.id;
                return (
                  <Col span={8} key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft((prev) => ({ ...prev, theme: item.id }));
                        onSelectTheme(item.id);
                      }}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: 11,
                        borderRadius: 10,
                        border: `1.5px solid ${active ? 'var(--accent)' : 'var(--line)'}`,
                        background: active ? 'var(--accent-soft)' : 'var(--bg-panel-solid)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: 6,
                            background: item.bg,
                            border: '1px solid var(--line-strong)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: item.accent,
                            }}
                          />
                        </span>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: '50%',
                            background: item.accent2,
                          }}
                        />
                        <span style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--ink)' }}>
                          {item.name}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>
                        {item.desc}
                      </div>
                    </button>
                  </Col>
                );
              })}
            </Row>
          </Card>
        </Space>

        <SettingsEnvFormModal
          open={envModalOpen}
          isEdit={editingEnvIdx !== null}
          form={envForm}
          initialValues={envModalInitial}
          onCancel={() => setEnvModalOpen(false)}
          onConfirm={() => void handleConfirmEnvModal()}
        />
      </>
    );
  }
);

SettingsEnvTab.displayName = 'SettingsEnvTab';
