FROM node:24-bookworm-slim AS frontend

ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /frontend
COPY frontend/ ./
RUN if [ -f app/page.tsx ]; then \
        npm ci --no-audit --no-fund && npm run build; \
    else \
        mkdir -p out; \
    fi

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MODEL_DIR=/models HOME=/tmp
WORKDIR /app

COPY requirements.txt requirements-models.txt ./
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu \
    torch==2.8.0 torchaudio==2.8.0 \
    && pip install --no-cache-dir -r requirements.txt -r requirements-models.txt

RUN groupadd --gid 10001 voiceapp && useradd --uid 10001 --gid voiceapp --no-create-home voiceapp \
    && mkdir /models && chown voiceapp:voiceapp /models
COPY app/ app/
COPY scripts/ scripts/
COPY tests/ tests/
COPY pytest.ini .
COPY --from=frontend /frontend/out/ frontend/out/

USER voiceapp
EXPOSE 8000
CMD ["sh", "-c", "python -m scripts.prepare_models && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --ws websockets --ws-max-size 32768 --ws-max-queue 4 --no-access-log"]
