"""Bound upload bodies and concurrent multipart parsers before routing."""
import asyncio

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

BODY_LIMIT = 8 * 1024 * 1024
RETRY = {"Retry-After": "1"}


class UploadIntake:
    def __init__(self, app: ASGIApp, capacity: int, timeout: float):
        self.app = app
        self.capacity = capacity
        self.timeout = timeout
        self.active = 0

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST" or scope["path"] != "/analyze":
            await self.app(scope, receive, send)
            return

        async def reject(status: int, detail: str, headers: dict[str, str] | None = None) -> None:
            await JSONResponse({"detail": detail}, status_code=status, headers=headers)(scope, receive, send)

        content_length = dict(scope["headers"]).get(b"content-length")
        if content_length is not None:
            try:
                length = int(content_length)
                if length < 0:
                    raise ValueError
            except ValueError:
                await reject(400, "Invalid Content-Length")
                return
            if length > BODY_LIMIT:
                await reject(413, "Audio request exceeds 8 MiB")
                return
        if self.active >= self.capacity:
            await reject(503, "Analysis capacity is busy", RETRY)
            return
        self.active += 1
        try:
            # Read and count before entering the multipart parser.
            body = bytearray()
            try:
                async with asyncio.timeout(self.timeout):
                    while True:
                        message = await receive()
                        if message["type"] == "http.disconnect":
                            return
                        chunk = message.get("body", b"")
                        if len(body) + len(chunk) > BODY_LIMIT:
                            await reject(413, "Audio request exceeds 8 MiB")
                            return
                        body.extend(chunk)
                        if not message.get("more_body", False):
                            break
            except TimeoutError:
                await reject(408, "Audio upload timed out")
                return

            offset = 0

            async def replay():
                nonlocal offset
                end = min(offset + 65_536, len(body))
                chunk = bytes(body[offset:end])
                offset = end
                return {"type": "http.request", "body": chunk, "more_body": end < len(body)}

            await self.app(scope, replay, send)
        finally:
            self.active -= 1
