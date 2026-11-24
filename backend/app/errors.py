from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException


@dataclass
class AppError(Exception):
    code: str
    message: str
    status_code: int = 422
    details: Any = None

    def to_http(self) -> HTTPException:
        return HTTPException(
            status_code=self.status_code,
            detail={"error": {"code": self.code, "message": self.message, "details": self.details}},
        )


ERROR_MESSAGES = {
    "FILE_TOO_LARGE": "PDF 文件超过大小上限，请压缩或选择更小的文件。",
    "NOT_A_PDF": "文件不是有效的 PDF，请重新选择。",
    "PDF_CORRUPT": "PDF 文件已损坏，请尝试重新下载或导出。",
    "PDF_ENCRYPTED": "PDF 已加密，请先移除密码后重新导入。",
    "TOO_MANY_PAGES": "PDF 页数超过上限，请选择页数更少的文件。",
    "SCANNED_PDF_UNSUPPORTED": "该 PDF 可能是扫描件，当前版本需要可选择文本的 PDF。",
    "NO_TEXT_EXTRACTED": "未能从 PDF 中提取正文，请选择文本型 PDF。",
    "PAPER_FILE_MISSING": "原始 PDF 文件已丢失，重新导入同一文件即可恢复。",
    "SCOPE_UNAVAILABLE": "所选范围没有可用正文。",
    "ANCHOR_NOT_FOUND": "无法定位所选文本，请重新选择。",
    "PAPER_NOT_FOUND": "论文不存在或已被删除。",
    "DELETION_NOT_FOUND": "删除记录不存在。",
    "JOB_ALREADY_FINISHED": "任务已经结束。",
    "PROVIDER_NOT_CONFIGURED": "尚未配置模型，见设置。",
    "CONSENT_DENIED": "需要授权后才能将内容发送到云端提供方。",
    "MODEL_ERROR": "模型调用失败，请稍后重试。",
    "MODEL_TIMEOUT": "模型调用超时，请稍后重试。",
    "SERVER_RESTARTED": "本地服务重启，任务已停止，请重试。",
}
