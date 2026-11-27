"""Breezeload Python SDK (standard library only).

Usage:
    from breezeload import BreezeloadClient

    client = BreezeloadClient("http://127.0.0.1:8787", "bl_...")
    task = client.add("https://example.com/ubuntu.iso", connections=8)
    task = client.wait(task["id"], on_progress=lambda t: print(t["progress"]))
    print(task["path"])
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Iterator, List, Optional, Union

__all__ = ["BreezeloadClient", "BreezeloadError"]
__version__ = "1.0.0"


class BreezeloadError(Exception):
    """An API or network error returned by Breezeload."""

    def __init__(
        self,
        message: str,
        *,
        status: int = 0,
        code: str = "error",
        details: Any = None,
        body: Any = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.details = details
        self.body = body


class BreezeloadClient:
    """Small, dependency-free client for the Breezeload REST API."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout: float = 30.0,
    ) -> None:
        base = (base_url or os.environ.get("BREEZELOAD_URL") or "http://127.0.0.1:8787").rstrip("/")
        self.base_url = base
        self.root = base if base.endswith("/api/v1") else f"{base}/api/v1"
        self.api_key = api_key or os.environ.get("BREEZELOAD_API_KEY") or ""
        self.timeout = timeout

    # ------------------------------------------------------------------ core

    def _url(self, path: str, query: Optional[Dict[str, Any]] = None) -> str:
        url = f"{self.root}/{path.lstrip('/')}"
        if query:
            clean = {k: v for k, v in query.items() if v is not None and v != ""}
            if clean:
                url += "?" + urllib.parse.urlencode(clean)
        return url

    def _request(
        self,
        method: str,
        path: str,
        body: Any = None,
        query: Optional[Dict[str, Any]] = None,
    ) -> Any:
        data = None
        headers = {"Accept": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"

        request = urllib.request.Request(
            self._url(path, query), data=data, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            payload: Any = None
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else None
            except (ValueError, UnicodeDecodeError):
                payload = raw.decode("utf-8", "replace") if raw else None
            error = (payload or {}).get("error", {}) if isinstance(payload, dict) else {}
            raise BreezeloadError(
                error.get("message") or f"HTTP {exc.code}",
                status=exc.code,
                code=error.get("code", "http_error"),
                details=error.get("details"),
                body=payload,
            ) from None
        except urllib.error.URLError as exc:
            raise BreezeloadError(
                f"Could not reach Breezeload: {exc.reason}", code="network_error"
            ) from None

        if not raw:
            return None
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return raw.decode("utf-8", "replace")

    # -------------------------------------------------------------- downloads

    def add(self, url: Union[str, Dict[str, Any]], **options: Any) -> Dict[str, Any]:
        """Create a download and return the task."""
        body = {"url": url, **options} if isinstance(url, str) else dict(url)
        result = self._request("POST", "tasks", body=body)
        if isinstance(result, dict):
            return result.get("task") or (result.get("tasks") or [None])[0] or result
        return result

    create = add

    def add_many(
        self, urls: List[Union[str, Dict[str, Any]]], **options: Any
    ) -> Dict[str, Any]:
        """Create several downloads. Returns {"tasks": [...], "errors": [...]}."""
        result = self._request("POST", "tasks", body={"urls": urls, **options})
        return {
            "tasks": (result or {}).get("tasks", []),
            "errors": (result or {}).get("errors", []),
        }

    def list_tasks(
        self,
        status: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        order: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._request(
            "GET",
            "tasks",
            query={"status": status, "q": q, "limit": limit, "offset": offset, "order": order},
        )

    def get(self, task_id: str) -> Dict[str, Any]:
        return self._request("GET", f"tasks/{urllib.parse.quote(task_id)}")["task"]

    def pause(self, task_id: str) -> Dict[str, Any]:
        return self._request("POST", f"tasks/{urllib.parse.quote(task_id)}/pause")["task"]

    def resume(self, task_id: str) -> Dict[str, Any]:
        return self._request("POST", f"tasks/{urllib.parse.quote(task_id)}/resume")["task"]

    def cancel(self, task_id: str) -> Dict[str, Any]:
        return self._request("POST", f"tasks/{urllib.parse.quote(task_id)}/cancel")["task"]

    def retry(self, task_id: str, fresh: bool = False) -> Dict[str, Any]:
        return self._request(
            "POST",
            f"tasks/{urllib.parse.quote(task_id)}/retry",
            body={"fresh": True} if fresh else {},
        )["task"]

    def remove(self, task_id: str, delete_file: bool = False) -> Dict[str, Any]:
        return self._request(
            "DELETE",
            f"tasks/{urllib.parse.quote(task_id)}",
            query={"deleteFile": "1" if delete_file else "0"},
        )

    def wait(
        self,
        task_id: str,
        timeout: Optional[float] = None,
        interval: float = 0.5,
        on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
        throw_on_error: bool = True,
    ) -> Dict[str, Any]:
        """Poll until the task finishes. Returns the final task."""
        deadline = time.monotonic() + timeout if timeout else None
        while True:
            if deadline is not None and time.monotonic() > deadline:
                raise BreezeloadError(
                    f"Timed out waiting for download {task_id}", code="wait_timeout"
                )
            task = self.get(task_id)
            if on_progress:
                on_progress(task)
            if task["status"] == "completed":
                return task
            if task["status"] in ("failed", "canceled"):
                if not throw_on_error:
                    return task
                raise BreezeloadError(
                    task.get("error") or f"Download {task['status']}",
                    code=task.get("errorCode") or task["status"],
                    details=task,
                )
            time.sleep(interval)

    def download(
        self, url: Union[str, Dict[str, Any]], timeout: Optional[float] = None, **options: Any
    ) -> Dict[str, Any]:
        """Add a download and wait for it to complete."""
        task = self.add(url, **options)
        return self.wait(task["id"], timeout=timeout)

    # ----------------------------------------------------------------- system

    def stats(self) -> Dict[str, Any]:
        return self._request("GET", "stats")

    def config(self) -> Dict[str, Any]:
        return self._request("GET", "config")

    def update_config(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        return self._request("PATCH", "config", body=patch)

    def verify(self) -> Dict[str, Any]:
        return self._request("GET", "auth/verify")

    # ------------------------------------------------------------------ events

    def events(self) -> Iterator[Dict[str, Any]]:
        """Yield SSE events as {"event": ..., "data": ...} dictionaries."""
        url = self._url("events")
        headers = {"Accept": "text/event-stream"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(url, headers=headers, method="GET")
        try:
            response = urllib.request.urlopen(request, timeout=None)
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            raise BreezeloadError(f"HTTP {exc.code}", status=exc.code, body=raw) from None
        except urllib.error.URLError as exc:
            raise BreezeloadError(
                f"Could not reach Breezeload: {exc.reason}", code="network_error"
            ) from None

        event = "message"
        data_lines: List[str] = []
        try:
            for raw_line in response:
                line = raw_line.decode("utf-8", "replace").rstrip("\r\n")
                if not line:
                    if data_lines:
                        payload: Any
                        try:
                            payload = json.loads("\n".join(data_lines))
                        except ValueError:
                            payload = "\n".join(data_lines)
                        yield {"event": event, "data": payload}
                    event = "message"
                    data_lines = []
                    continue
                if line.startswith(":"):
                    continue
                field, _, value = line.partition(":")
                if value.startswith(" "):
                    value = value[1:]
                if field == "event":
                    event = value
                elif field == "data":
                    data_lines.append(value)
        finally:
            response.close()
