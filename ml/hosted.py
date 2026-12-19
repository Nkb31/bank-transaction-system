"""Hosted entry point. Only the readiness check is anonymous."""
import os
import secrets
from fastapi.responses import JSONResponse
from api import app

token = os.environ["BTS_ML_TOKEN"]
if len(token) < 32 or not token.isascii():
    raise RuntimeError("Set a strong BTS_ML_TOKEN before starting hosted inference")


@app.middleware("http")
async def authenticate(request, call_next):
    if request.url.path == "/ready" and request.method == "GET":
        return JSONResponse({"ready": True})
    supplied = request.headers.get("authorization", "").encode()
    if not secrets.compare_digest(supplied, ("Bearer " + token).encode()):
        return JSONResponse({"detail": "Unauthorized"}, status_code=401)
    return await call_next(request)
