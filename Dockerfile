FROM node:22.12.0-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 RACKCRAFT_PROJECT_DB=/var/lib/rackcraft/projects.sqlite3
COPY backend/requirements.txt ./backend/requirements.txt
RUN python -m pip install --no-cache-dir -r backend/requirements.txt \
    && useradd --uid 10001 --create-home rackcraft \
    && install -d -o rackcraft -g rackcraft /var/lib/rackcraft
COPY backend ./backend
COPY data ./data
COPY evaluation ./evaluation
COPY --from=frontend /app/frontend/dist ./frontend/dist
USER rackcraft
EXPOSE 8768
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "from urllib.request import urlopen; urlopen('http://127.0.0.1:8768/api/health', timeout=3).close()"
CMD ["python", "-m", "uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8768"]
