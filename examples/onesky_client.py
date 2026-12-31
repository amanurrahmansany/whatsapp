"""Zero-dependency Python client for the OneSky WhatsApp HTTP Gateway."""

from __future__ import annotations

import base64
import json
import mimetypes
from pathlib import Path
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


def _build_media_payload(
    *,
    file_path: str | Path | None = None,
    url: str | None = None,
    media_type: str | None = None,
    mimetype: str | None = None,
    file_name: str | None = None,
    ptt: bool = False,
) -> dict[str, Any]:
    media: dict[str, Any] = {}
    if file_path is not None:
        path = Path(file_path)
        raw_bytes = path.read_bytes()
        media["base64"] = base64.b64encode(raw_bytes).decode("ascii")
        media["fileName"] = file_name or path.name
        guessed = mimetype or mimetypes.guess_type(path.name)[0]
        if guessed:
            media["mimetype"] = guessed
    elif url is not None:
        media["url"] = url
        if file_name:
            media["fileName"] = file_name
        if mimetype:
            media["mimetype"] = mimetype
    else:
        raise ValueError("Provide either file_path or url for media attachments.")

    if media_type:
        media["type"] = media_type
    if ptt:
        media["ptt"] = True
    return media


class GatewayError(RuntimeError):
    """Raised when the WhatsApp gateway returns an HTTP or connection error."""

    def __init__(self, message: str, status_code: int | None = None, payload: Any = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.payload = payload


class OneSkyWhatsAppClient:
    """HTTP client for sending OneSky ISP notifications and Local AI replies."""

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:3847",
        api_key: str | None = None,
        timeout: float = 15.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout

    def _request(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        url = f"{self.base_url}{path}"
        headers = {"Accept": "application/json"}
        data: bytes | None = None

        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")

        if self.api_key:
            headers["x-api-key"] = self.api_key

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                payload = {"raw": raw}
            msg = payload.get("error") if isinstance(payload, dict) else None
            raise GatewayError(msg or f"HTTP {exc.code} from {path}", exc.code, payload) from exc
        except urllib.error.URLError as exc:
            raise GatewayError(f"Cannot reach WhatsApp gateway at {self.base_url}: {exc.reason}") from exc

    def status(self) -> dict[str, Any]:
        """Return gateway connection state, linked account, and queue statistics."""
        return self._request("GET", "/api/status")

    def get_qr(self) -> dict[str, Any]:
        """Return the active QR code string and data URL if awaiting login."""
        return self._request("GET", "/api/qr")

    def send_message(
        self,
        phone: str,
        message: str,
        *,
        immediate: bool = False,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Queue a single WhatsApp text message (or send immediately if immediate=True)."""
        payload: dict[str, Any] = {
            "phone": phone,
            "message": message,
            "immediate": immediate,
        }
        if metadata is not None:
            payload["metadata"] = metadata
        return self._request("POST", "/api/send", payload)

    def send_media(
        self,
        phone: str,
        *,
        file_path: str | Path | None = None,
        file_paths: list[str | Path] | None = None,
        url: str | None = None,
        urls: list[str] | None = None,
        media_type: str | None = None,
        caption: str = "",
        mimetype: str | None = None,
        file_name: str | None = None,
        ptt: bool = False,
        immediate: bool = False,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Send one or multiple images, videos, documents (PDF/XLSX/etc.), or audio files."""
        media_list: list[dict[str, Any]] = []
        for fp in file_paths or []:
            media_list.append(_build_media_payload(file_path=fp, media_type=media_type, ptt=ptt))
        for u in urls or []:
            media_list.append(_build_media_payload(url=u, media_type=media_type, ptt=ptt))
        if not media_list:
            media_list.append(
                _build_media_payload(
                    file_path=file_path,
                    url=url,
                    media_type=media_type,
                    mimetype=mimetype,
                    file_name=file_name,
                    ptt=ptt,
                )
            )

        payload: dict[str, Any] = {
            "phone": phone,
            "message": caption,
            "media": media_list if len(media_list) > 1 else media_list[0],
            "immediate": immediate,
        }
        if metadata is not None:
            payload["metadata"] = metadata
        return self._request("POST", "/api/send", payload)

    def send_bulk(self, messages: list[dict[str, Any]]) -> dict[str, Any]:
        """Queue multiple personalized messages with anti-ban rate limiting."""
        return self._request("POST", "/api/send-bulk", {"messages": messages})

    def get_job(self, job_id: str) -> dict[str, Any]:
        """Fetch status of a queued or completed message job."""
        return self._request("GET", f"/api/jobs/{urllib.parse.quote(job_id)}")

    def list_jobs(
        self,
        *,
        status: str | None = None,
        batch_id: str | None = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        """List recent queued/sent/failed jobs."""
        params: dict[str, str] = {"limit": str(limit)}
        if status:
            params["status"] = status
        if batch_id:
            params["batch_id"] = batch_id
        query = urllib.parse.urlencode(params)
        return self._request("GET", f"/api/jobs?{query}")

    def check_number(self, phone: str) -> dict[str, Any]:
        """Check if a phone number is registered on WhatsApp."""
        return self._request("POST", "/api/check-number", {"phone": phone})

    def list_groups(self) -> dict[str, Any]:
        """List all WhatsApp groups the connected account participates in."""
        return self._request("GET", "/api/groups")

    def _collect_media_list(
        self,
        *,
        file_path: str | Path | None = None,
        file_paths: list[str | Path] | None = None,
        url: str | None = None,
        urls: list[str] | None = None,
        media_type: str | None = None,
        mimetype: str | None = None,
        file_name: str | None = None,
        ptt: bool = False,
    ) -> list[dict[str, Any]]:
        media_list: list[dict[str, Any]] = []
        for fp in file_paths or []:
            media_list.append(_build_media_payload(file_path=fp, media_type=media_type, ptt=ptt))
        for u in urls or []:
            media_list.append(_build_media_payload(url=u, media_type=media_type, ptt=ptt))
        if not media_list and (file_path is not None or url is not None):
            media_list.append(
                _build_media_payload(
                    file_path=file_path,
                    url=url,
                    media_type=media_type,
                    mimetype=mimetype,
                    file_name=file_name,
                    ptt=ptt,
                )
            )
        return media_list

    def send_to_groups(
        self,
        group_ids: list[str],
        message: str = "",
        *,
        file_path: str | Path | None = None,
        file_paths: list[str | Path] | None = None,
        url: str | None = None,
        urls: list[str] | None = None,
        media_type: str | None = None,
        mimetype: str | None = None,
        file_name: str | None = None,
        ptt: bool = False,
        min_delay_seconds: float | None = None,
        max_delay_seconds: float | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Queue text and/or one or multiple media files to WhatsApp groups."""
        payload: dict[str, Any] = {"groupIds": group_ids, "message": message}
        media_list = self._collect_media_list(
            file_path=file_path,
            file_paths=file_paths,
            url=url,
            urls=urls,
            media_type=media_type,
            mimetype=mimetype,
            file_name=file_name,
            ptt=ptt,
        )
        if media_list:
            payload["media"] = media_list if len(media_list) > 1 else media_list[0]
        if min_delay_seconds is not None:
            payload["minDelaySeconds"] = min_delay_seconds
        if max_delay_seconds is not None:
            payload["maxDelaySeconds"] = max_delay_seconds
        if metadata is not None:
            payload["metadata"] = metadata
        return self._request("POST", "/api/send-groups", payload)

    def get_inbox(self, limit: int = 30) -> dict[str, Any]:
        """Return recent incoming WhatsApp messages received while gateway is online."""
        return self._request("GET", f"/api/inbox?limit={int(limit)}")

    def add_group_members(
        self,
        group_ids: list[str] | str,
        phones: list[str] | str,
        *,
        min_delay_seconds: float | None = None,
        max_delay_seconds: float | None = None,
        cooldown_every: int | None = None,
        cooldown_seconds: float | None = None,
        send_invite_on_403: bool = False,
        async_queue: bool = False,
    ) -> dict[str, Any]:
        """Add phone numbers to WhatsApp groups safely one by one."""
        target_groups = [group_ids] if isinstance(group_ids, str) else list(group_ids)
        payload: dict[str, Any] = {
            "groupIds": target_groups,
            "phones": phones,
            "sendInviteOn403": send_invite_on_403,
        }
        if min_delay_seconds is not None:
            payload["minDelaySeconds"] = min_delay_seconds
        if max_delay_seconds is not None:
            payload["maxDelaySeconds"] = max_delay_seconds
        if cooldown_every is not None:
            payload["cooldownEvery"] = cooldown_every
        if cooldown_seconds is not None:
            payload["cooldownSeconds"] = cooldown_seconds
        if async_queue:
            return self._request("POST", "/api/groups/add-members/start", payload)
        return self._request("POST", "/api/groups/add-members", payload)

    def update_member_add_settings(
        self,
        *,
        min_delay_seconds: float | None = None,
        max_delay_seconds: float | None = None,
        daily_limit: int | None = None,
        cooldown_every: int | None = None,
        cooldown_seconds: float | None = None,
    ) -> dict[str, Any]:
        """Update safe member-add daily limit, per-add delay, and cooldown settings."""
        payload: dict[str, Any] = {}
        if min_delay_seconds is not None:
            payload["minDelaySeconds"] = min_delay_seconds
        if max_delay_seconds is not None:
            payload["maxDelaySeconds"] = max_delay_seconds
        if daily_limit is not None:
            payload["dailyLimit"] = daily_limit
        if cooldown_every is not None:
            payload["cooldownEvery"] = cooldown_every
        if cooldown_seconds is not None:
            payload["cooldownSeconds"] = cooldown_seconds
        return self._request("POST", "/api/groups/add-members/settings", payload)

    def get_add_members_status(self) -> dict[str, Any]:
        """Get progress, daily quota, and per-number results for safe member-add batches."""
        return self._request("GET", "/api/groups/add-members/status")

    def stop_add_members(self) -> dict[str, Any]:
        """Safely stop a running member-add batch."""
        return self._request("POST", "/api/groups/add-members/stop")

    def get_group_invite_link(self, group_id: str) -> dict[str, Any]:
        """Fetch the WhatsApp invite URL for a group."""
        return self._request("GET", f"/api/groups/{urllib.parse.quote(group_id)}/invite")

    def get_settings(self) -> dict[str, Any]:
        """Get current message delay (in seconds) and daily limit settings."""
        return self._request("GET", "/api/settings")

    def update_settings(
        self,
        *,
        min_delay_seconds: float | None = None,
        max_delay_seconds: float | None = None,
        daily_limit: int | None = None,
    ) -> dict[str, Any]:
        """Update message delay (in seconds) and/or daily limit at runtime."""
        payload: dict[str, Any] = {}
        if min_delay_seconds is not None:
            payload["minDelaySeconds"] = min_delay_seconds
        if max_delay_seconds is not None:
            payload["maxDelaySeconds"] = max_delay_seconds
        if daily_limit is not None:
            payload["dailyLimit"] = daily_limit
        return self._request("POST", "/api/settings", payload)

    def list_schedules(self) -> dict[str, Any]:
        """List all scheduled WhatsApp broadcasts and single messages."""
        return self._request("GET", "/api/schedules")

    def create_schedule(
        self,
        *,
        scheduled_at: str,
        message: str = "",
        group_ids: list[str] | None = None,
        phone: str | None = None,
        repeat: str = "once",
        target_labels: dict[str, str] | None = None,
        file_path: str | Path | None = None,
        file_paths: list[str | Path] | None = None,
        url: str | None = None,
        urls: list[str] | None = None,
        media_type: str | None = None,
        mimetype: str | None = None,
        file_name: str | None = None,
        ptt: bool = False,
        min_delay_seconds: float | None = None,
        max_delay_seconds: float | None = None,
    ) -> dict[str, Any]:
        """Schedule a text and/or media message for a future time."""
        payload: dict[str, Any] = {
            "scheduledAt": scheduled_at,
            "repeat": repeat,
            "message": message,
        }
        if group_ids:
            payload["targetType"] = "groups"
            payload["groupIds"] = list(group_ids)
        elif phone:
            payload["targetType"] = "single"
            payload["phone"] = phone
        else:
            raise ValueError("Provide either group_ids or phone when scheduling a message.")
        if target_labels is not None:
            payload["targetLabels"] = target_labels
        media_list = self._collect_media_list(
            file_path=file_path,
            file_paths=file_paths,
            url=url,
            urls=urls,
            media_type=media_type,
            mimetype=mimetype,
            file_name=file_name,
            ptt=ptt,
        )
        if media_list:
            payload["media"] = media_list if len(media_list) > 1 else media_list[0]
        if min_delay_seconds is not None:
            payload["minDelaySeconds"] = min_delay_seconds
        if max_delay_seconds is not None:
            payload["maxDelaySeconds"] = max_delay_seconds
        return self._request("POST", "/api/schedules", payload)

    def run_schedule_now(self, schedule_id: str) -> dict[str, Any]:
        """Trigger a scheduled message immediately into the send queue."""
        return self._request("POST", f"/api/schedules/{urllib.parse.quote(schedule_id)}/run")

    def delete_schedule(self, schedule_id: str) -> dict[str, Any]:
        """Delete a scheduled message by ID."""
        return self._request("DELETE", f"/api/schedules/{urllib.parse.quote(schedule_id)}")
