# syntax=docker/dockerfile:1

# Stage 1: Build static frontend (includes local PDF.js assets via postinstall/build)
FROM node:20-bookworm-slim AS frontend-builder

WORKDIR /build/frontend

ARG VITE_API_BASE_URL=
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}

COPY frontend/package.json frontend/package-lock.json ./
COPY frontend/scripts ./scripts
RUN npm ci

COPY frontend/ ./
RUN npm run build

# Stage 2: Build Python virtual environment for FastAPI + PyMuPDF
FROM python:3.12-slim-bookworm AS backend-builder

WORKDIR /build/backend

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY backend/pyproject.toml ./
COPY backend/app ./app
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir .

# Stage 3: Minimal non-root runtime image (single-process FastAPI + optional static SPA)
FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/opt/venv/bin:$PATH" \
    PB_DATA_DIR="/app/data" \
    PB_SERVE_STATIC="1"

WORKDIR /app

RUN groupadd --gid 10001 --system paperbridge \
    && useradd --uid 10001 --gid 10001 --system --create-home --home-dir /home/paperbridge paperbridge \
    && mkdir -p /app/data \
    && chown -R paperbridge:paperbridge /app

COPY --from=backend-builder /opt/venv /opt/venv
COPY --chown=paperbridge:paperbridge backend/pyproject.toml /app/backend/pyproject.toml
COPY --chown=paperbridge:paperbridge backend/app /app/backend/app
COPY --from=frontend-builder --chown=paperbridge:paperbridge /build/frontend/dist /app/frontend/dist

USER 10001:10001

EXPOSE 8765

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["python", "-c", "import sys, urllib.request; r = urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=3); sys.exit(0 if r.status == 200 else 1)"]

CMD ["uvicorn", "app.main:app", "--app-dir", "/app/backend", "--host", "0.0.0.0", "--port", "8765", "--workers", "1"]
