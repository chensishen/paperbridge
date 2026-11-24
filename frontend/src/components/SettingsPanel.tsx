import {
  CheckCircle2,
  Cloud,
  Database,
  HardDrive,
  RefreshCw,
  Shield,
  ShieldOff,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAppStore } from "../store/useAppStore";
import { Dialog } from "./Dialog";

interface DeletionRecord {
  id: string;
  target_label: string;
  local_status: string;
  remote_status: string;
  error_message: string | null;
  created_at: string;
}

const REMOTE_LABELS: Record<string, string> = {
  not_applicable: "无需云端删除",
  pending: "云端删除待确认",
  confirmed: "云端已确认删除",
  failed: "云端删除失败",
};

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const paper = useAppStore((state) => state.paper);
  const provider = useAppStore((state) => state.provider);
  const notes = useAppStore((state) => state.notes);
  const answers = useAppStore((state) => state.answers);
  const hydrate = useAppStore((state) => state.hydrate);
  const clearPaper = useAppStore((state) => state.clearPaper);
  const setStatus = useAppStore((state) => state.setStatus);
  const [deletions, setDeletions] = useState<DeletionRecord[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [singleKey, setSingleKey] = useState(
    () => localStorage.getItem("pb:single-key") !== "false",
  );

  const refreshDeletions = async () => {
    try {
      setDeletions(await api.deletions());
    } catch {
      setDeletions([]);
    }
  };

  useEffect(() => {
    void refreshDeletions();
    const interval = window.setInterval(() => void refreshDeletions(), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  return (
    <>
      <Dialog
        title="设置"
        onClose={onClose}
        wide
        footer={
          <button className="button secondary" type="button" onClick={onClose}>
            关闭
          </button>
        }
      >
        <div className="settings-grid">
          <section className="settings-section">
            <h3>
              <Cloud size={17} aria-hidden="true" />
              模型提供方
            </h3>
            <dl className="settings-list">
              <div>
                <dt>当前提供方</dt>
                <dd>{provider?.name === "mock" ? "演示模式（本机）" : provider?.name ?? "未知"}</dd>
              </div>
              <div>
                <dt>模型</dt>
                <dd>{provider?.model ?? "不适用"}</dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>
                  {provider?.configured ? (
                    <span className="status-chip good">
                      <CheckCircle2 size={13} aria-hidden="true" />
                      已配置
                    </span>
                  ) : (
                    <span className="status-chip warning">尚未配置</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>云授权</dt>
                <dd>
                  {provider?.is_cloud ? (
                    provider.consent ? (
                      <button
                        type="button"
                        className="text-button"
                        onClick={async () => {
                          await api.revokeConsent(provider.name);
                          await hydrate();
                          setStatus("已撤销云调用授权");
                        }}
                      >
                        <ShieldOff size={14} aria-hidden="true" />
                        已授权（{provider.consent === "always" ? "始终" : "本次会话"}），撤销
                      </button>
                    ) : (
                      <span>尚未授权</span>
                    )
                  ) : (
                    <span className="status-chip good">
                      <Shield size={13} aria-hidden="true" />
                      不需要
                    </span>
                  )}
                </dd>
              </div>
            </dl>
            <label className="setting-toggle">
              <input
                type="checkbox"
                checked={singleKey}
                onChange={(event) => {
                  setSingleKey(event.target.checked);
                  localStorage.setItem("pb:single-key", String(event.target.checked));
                }}
              />
              <span>
                启用单键快捷键
                <small>仅在阅读区聚焦时启用 `/`、`J`、`K`</small>
              </span>
            </label>
          </section>

          <section className="settings-section">
            <h3>
              <HardDrive size={17} aria-hidden="true" />
              本地数据
            </h3>
            <p className="settings-copy">
              论文、笔记与回答存放在本机数据目录。删除论文不可恢复；如内容曾发送到支持删除接口的云端提供方，将另记远端删除状态。
            </p>
            {paper ? (
              <div className="delete-paper-box">
                <div>
                  <strong>{paper.title}</strong>
                  <span>
                    {paper.page_count} 页 · {notes.length} 条笔记 · {answers.length} 条回答
                  </span>
                </div>
                <button className="button danger-quiet" type="button" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={15} aria-hidden="true" />
                  删除论文
                </button>
              </div>
            ) : (
              <p className="center-note">当前没有打开的论文。</p>
            )}
          </section>
        </div>

        <section className="deletion-history">
          <div className="section-title-row">
            <h3>
              <Database size={17} aria-hidden="true" />
              删除记录
            </h3>
            <button className="text-button" type="button" onClick={() => void refreshDeletions()}>
              <RefreshCw size={13} aria-hidden="true" />
              刷新状态
            </button>
          </div>
          {!deletions.length ? <p className="center-note">暂无删除记录。</p> : null}
          <div className="deletion-list">
            {deletions.map((record) => (
              <article key={record.id}>
                <div>
                  <strong>{record.target_label}</strong>
                  <span>{new Date(record.created_at).toLocaleString("zh-CN")}</span>
                </div>
                <span className="status-chip good">
                  <CheckCircle2 size={13} aria-hidden="true" />
                  本地已清除
                </span>
                <span
                  className={`status-chip ${
                    record.remote_status === "confirmed" || record.remote_status === "not_applicable"
                      ? "quiet"
                      : record.remote_status === "failed"
                        ? "warning"
                        : "info"
                  }`}
                >
                  {record.remote_status === "failed" ? <XCircle size={13} aria-hidden="true" /> : null}
                  {REMOTE_LABELS[record.remote_status] ?? record.remote_status}
                </span>
                {record.error_message ? <small>{record.error_message}</small> : null}
              </article>
            ))}
          </div>
        </section>
      </Dialog>

      {confirmDelete && paper ? (
        <Dialog
          title="删除论文？"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button className="button secondary" type="button" data-autofocus onClick={() => setConfirmDelete(false)}>
                取消
              </button>
              <button
                className="button danger"
                type="button"
                onClick={async () => {
                  try {
                    const result = await api.deletePaper(paper.id);
                    clearPaper();
                    await refreshDeletions();
                    setConfirmDelete(false);
                    onClose();
                    setStatus(
                      result.remote_status === "not_applicable"
                        ? "论文与本地数据已删除"
                        : "本地数据已删除，云端删除状态已记录",
                    );
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : "删除论文失败");
                  }
                }}
              >
                删除
              </button>
            </>
          }
        >
          <p>
            将清除论文文件、章节与段落、{notes.length} 条笔记、{answers.length} 条回答及阅读位置。
          </p>
          <p>进行中的任务会先取消。删除后无法恢复。</p>
        </Dialog>
      ) : null}
    </>
  );
}
