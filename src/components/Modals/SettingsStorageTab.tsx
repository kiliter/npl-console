import React from 'react';
import { Alert, Button, Card, Descriptions, Space, Tag } from 'antd';
import { Copy, RefreshCw } from 'lucide-react';
import { copyTextToClipboard } from '../../lib/ipc';
import type { MigrationReport } from '../../types/ipc';

interface SettingsStorageTabProps {
  migration: MigrationReport;
  onReloadBootstrap: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const SettingsStorageTab: React.FC<SettingsStorageTabProps> = React.memo(
  ({ migration, onReloadBootstrap, showToast }) => {
    const copyPath = (text: string) => {
      void copyTextToClipboard(text)
        .then(() => showToast('已复制数据库路径'))
        .catch(() => showToast('复制失败', true));
    };

    return (
      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          title="本地 SQLite 数据库（0600 权限）自动接管全部配置、私钥、查询历史、接口日志与补传/修复记录；启动时自动幂等迁移旧版 Flutter 配置目录并保留原文件。"
        />

        <Card
          size="small"
          className="v4-card"
          title="数据库与旧版配置迁移状态"
          extra={
            <Space size={6}>
              <Button
                size="small"
                icon={<Copy size={12} />}
                onClick={() => copyPath(migration.dbPath)}
              >
                复制库路径
              </Button>
              <Button
                size="small"
                icon={<RefreshCw size={12} />}
                onClick={onReloadBootstrap}
              >
                刷新状态
              </Button>
            </Space>
          }
        >
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="SQLite 数据库路径" span={2}>
              <span className="mono" style={{ wordBreak: 'break-all' }}>
                {migration.dbPath}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="connection.json（环境与连接）">
              <Tag color={migration.migratedConnection ? 'success' : 'default'}>
                {migration.migratedConnection ? '已自动迁移' : '未触发 / 已在库中'}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="signing-key.json（签名私钥）">
              <Tag color={migration.migratedKey ? 'success' : 'default'}>
                {migration.migratedKey ? '已自动迁移' : '未触发 / 已在库中'}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="query_history.json（查询历史）">
              <Tag color={migration.migratedHistoryCount > 0 ? 'success' : 'default'}>
                {migration.migratedHistoryCount > 0
                  ? `已迁移 ${migration.migratedHistoryCount} 条`
                  : '0 条新迁移'}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="github_proxy.json（更新代理）">
              <Tag color={migration.migratedProxy ? 'success' : 'default'}>
                {migration.migratedProxy ? '已自动迁移' : '未触发 / 已在库中'}
              </Tag>
            </Descriptions.Item>
          </Descriptions>
        </Card>
      </Space>
    );
  }
);

SettingsStorageTab.displayName = 'SettingsStorageTab';
